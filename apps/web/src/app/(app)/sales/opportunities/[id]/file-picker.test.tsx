// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/actions/fileRequests", () => ({ saveFileRequest: vi.fn(async () => ({ error: null })), addFileRequest: vi.fn(async () => ({ error: null })), setFileRequestOwner: vi.fn(), removeFileRequest: vi.fn() }));
vi.mock("./use-crm-upload", () => ({ CRM_FILE_ACCEPT: ".pdf", FILE_RULES_HELP: "rules", useCrmUpload: () => ({ upload: vi.fn(async () => ({ error: null, fileId: "new" })), busy: false, phaseText: "" }) }));
vi.mock("@/lib/actions/fileWorkspace", () => ({ listEnquiryCloudFiles: vi.fn(), attachCloudFile: vi.fn() }));
vi.mock("@/lib/actions/crm", () => ({ addLink: vi.fn() }));
vi.mock("@/lib/actions/crmFiles", () => ({ getEnquiryUploadRoute: vi.fn(async () => ({ route: "legacy" })) }));
vi.mock("@/lib/actions/crmCloudFiles", () => ({
  getEnquiryCloudMode: vi.fn(async () => ({ mode: "off", reason: "off" })), startEnquiryUpload: vi.fn(), registerEnquiryUpload: vi.fn(), selectEnquiryMicrosoftFile: vi.fn(), listEnquiryMicrosoftFiles: vi.fn(),
  selectEnquiryFileReference: vi.fn(), cancelEnquiryUpload: vi.fn(), openEnquiryMicrosoftFile: vi.fn(), openEnquiryMicrosoftFolder: vi.fn(),
}));
vi.mock("./quick-actions", () => ({ OpenFileButton: ({ name }: { name: string }) => <button type="button">{`Open ${name}`}</button> }));
import { FileChecklistList } from "./file-checklist-list";
import { AddFileEntry } from "./add-file-entry";
import { markPickerBusy, pickerHolder } from "./file-picker-slot";

afterEach(cleanup);
const r = (id: string, label: string, over: object = {}) => ({ id, label, kind: "other", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null, revision: 1, ...over }) as never;
const base = { opportunityId: "o", people: [{ id: "u1", name: "Omar" }], personName: { u1: "Omar" }, currentUserId: "u2", canEdit: true, files: [] as { id: string; name: string }[] };
const Page = (p: Partial<React.ComponentProps<typeof FileChecklistList>> = {}) => (<><FileChecklistList {...base} requests={[r("r1", "Client brief"), r("r2", "Site photos")]} {...p} /><AddFileEntry opportunityId="o" /></>);

describe("one active file picker, one 'Add file' entry", () => {
  it("opening a second row moves the single picker; two rows never show two pickers", async () => {
    render(<Page />);
    const attach = screen.getAllByRole("button", { name: "Attach file" });
    fireEvent.click(attach[0]!);
    await screen.findByTestId("add-file-to-row");
    fireEvent.click(screen.getAllByRole("button", { name: "Attach file" })[0]!);          // the second row (the first now says Cancel)
    await waitFor(() => expect(screen.getAllByTestId("add-file-to-row")).toHaveLength(1));
  });
  it("the general Add file entry and a row's Attach file close each other", async () => {
    render(<Page />);
    fireEvent.click(screen.getAllByRole("button", { name: "Attach file" })[0]!);
    await screen.findByTestId("add-file-to-row");
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    expect(screen.queryByTestId("add-file-to-row")).toBeNull();
    expect(screen.getByLabelText("File")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Attach file" })[0]!);
    await screen.findByTestId("add-file-to-row");
    expect(screen.queryByLabelText("File")).toBeNull();
    expect(pickerHolder()).toBe("row");
  });
  it("a file in flight is never swapped out: the other picker is refused with a reason, and Cancel does nothing until it ends", async () => {
    render(<Page />);
    fireEvent.click(screen.getAllByRole("button", { name: "Attach file" })[0]!);
    await screen.findByTestId("add-file-to-row");
    markPickerBusy("row", true);
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    expect(screen.getByTestId("picker-busy").textContent).toMatch(/still being added/);
    expect(screen.getByTestId("add-file-to-row")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]!);
    expect(screen.getByTestId("add-file-to-row")).toBeTruthy();
  });
  it("Cancel closes an idle picker and nothing was sent", async () => {
    render(<Page />);
    fireEvent.click(screen.getAllByRole("button", { name: "Attach file" })[0]!);
    await screen.findByTestId("add-file-to-row");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("add-file-to-row")).toBeNull();
    expect(pickerHolder()).toBeNull();
  });
});

describe("checklist wording and recovery", () => {
  it("'Add to checklist' says it only records the need and sends no message to the client", () => {
    render(<Page />);
    expect(screen.getByRole("button", { name: "Add to checklist" })).toBeTruthy();
    expect(screen.getByTestId("checklist-no-message").textContent).toMatch(/does not send the client a message/);
  });
  it("a failed files read is 'could not be loaded', never 'removed from the enquiry'", () => {
    render(<Page requests={[r("r1", "Client brief", { state: "received", fileId: "f1" })]} filesFailed />);
    expect(screen.getByTestId("files-read-failed")).toBeTruthy();
    expect(screen.getByText(/file: could not be loaded/)).toBeTruthy();
    expect(screen.queryByText(/removed from the enquiry/)).toBeNull();
  });
  it("a really removed file is still 'removed from the enquiry' when the read worked", () => {
    render(<Page requests={[r("r1", "Client brief", { state: "received", fileId: "f1" })]} />);
    expect(screen.getByText(/removed from the enquiry/)).toBeTruthy();
    expect(screen.queryByTestId("files-read-failed")).toBeNull();
  });
  it("a received row with a private file offers Open on the row itself", () => {
    render(<Page requests={[r("r1", "Client brief", { state: "received", fileId: "f1" })]} files={[{ id: "f1", name: "brief.pdf", kind: "file" } as never]} />);
    expect(screen.getByRole("button", { name: "Open brief.pdf" })).toBeTruthy();
  });
  it("two rows holding the same file name keep their own records (nothing is merged by name)", () => {
    render(<Page requests={[r("r1", "Brief A", { state: "received", fileId: "f1" }), r("r2", "Brief B", { state: "received", fileId: "f2" })]} files={[{ id: "f1", name: "brief.pdf", kind: "file" } as never, { id: "f2", name: "brief.pdf", kind: "file" } as never]} />);
    expect(screen.getAllByRole("button", { name: "Open brief.pdf" })).toHaveLength(2);
  });
});
