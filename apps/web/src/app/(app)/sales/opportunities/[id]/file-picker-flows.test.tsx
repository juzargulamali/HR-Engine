// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/actions/fileRequests", () => ({ saveFileRequest: vi.fn(async () => ({ error: null })), addFileRequest: vi.fn(), setFileRequestOwner: vi.fn(), removeFileRequest: vi.fn() }));
vi.mock("./use-crm-upload", () => ({ CRM_FILE_ACCEPT: ".pdf", FILE_RULES_HELP: "rules", useCrmUpload: () => ({ upload: vi.fn(), busy: false, phaseText: "" }) }));
vi.mock("@/lib/actions/fileWorkspace", () => ({ listEnquiryCloudFiles: vi.fn(), attachCloudFile: vi.fn() }));
vi.mock("@/lib/actions/crm", () => ({ addLink: vi.fn() }));
vi.mock("@/lib/actions/crmFiles", () => ({ getEnquiryUploadRoute: vi.fn(async () => ({ route: "legacy" })) }));
const startUp = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", session: { address: "https://up.example/s", expiresAt: null }, attempt: "A.1" }));
vi.mock("@/lib/actions/crmCloudFiles", () => ({
  getEnquiryCloudMode: vi.fn(async () => ({ mode: "reference", canAdd: true })), startEnquiryUpload: (a: unknown) => startUp(a), registerEnquiryUpload: vi.fn(async () => ({ ok: true, itemId: "i", versionId: "v" })),
  selectEnquiryMicrosoftFile: vi.fn(async () => ({ ok: true })), listEnquiryMicrosoftFiles: vi.fn(), selectEnquiryFileReference: vi.fn(), cancelEnquiryUpload: vi.fn(async () => undefined),
  openEnquiryMicrosoftFile: vi.fn(), openEnquiryMicrosoftFolder: vi.fn(),
}));
const direct = vi.fn(async (_f: unknown, _s: unknown, _o?: unknown): Promise<unknown> => ({ id: "i", name: "x", size: 3, etag: "E", ctag: "C" }));
vi.mock("@/lib/m365/upload-client", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/upload-client")>()), uploadFileToSession: (f: unknown, s: unknown, o: unknown) => direct(f, s, o) }));
vi.mock("./quick-actions", () => ({ OpenFileButton: () => null }));
import { FileChecklistList } from "./file-checklist-list";
import { AddFileEntry } from "./add-file-entry";

afterEach(cleanup);
beforeEach(() => { startUp.mockClear(); direct.mockClear(); });
const req = { id: "r1", label: "Client brief", kind: "client_brief", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null, revision: 1 } as never;
const Page = () => (<><FileChecklistList opportunityId="o" requests={[req]} canEdit files={[]} people={[{ id: "u1", name: "Omar" }]} personName={{ u1: "Omar" }} currentUserId="u2" /><AddFileEntry opportunityId="o" /></>);
const choose = async (name: string) => { fireEvent.click(screen.getByRole("button", { name: "Attach file" })); const input = await screen.findByTestId("upload-input"); fireEvent.change(input, { target: { files: [new File(["abc"], name, { type: "application/pdf" })] } }); };

describe("Attach file on a row: long names, retry, switching destinations", () => {
  it("a LONG file name that is allowed wraps instead of overflowing the row (320 px), and one over the limit is refused before any request", async () => {
    direct.mockImplementationOnce(() => new Promise(() => undefined));                                     // stays in flight so the row stays on screen
    render(<Page />);
    const ok = `${"Fictional-very-long-site-survey-".repeat(5)}.pdf`;
    await choose(ok);
    await waitFor(() => expect(startUp).toHaveBeenCalled());
    const name = await screen.findByTestId("upload-name");
    expect(name.textContent).toContain(ok); expect(name.className).toMatch(/break-words/); expect(name.className).toMatch(/overflow-wrap:anywhere/);
    cleanup(); startUp.mockClear(); render(<Page />);
    await choose(`${"x".repeat(210)}.pdf`);
    expect((await screen.findByRole("alert")).textContent).toMatch(/file name is too long/);
    expect(startUp).not.toHaveBeenCalled();
  });
  it("a failed upload offers Try again for the SAME file and the retry is one new attempt (no second row, destination unchanged)", async () => {
    render(<Page />);
    startUp.mockResolvedValueOnce({ ok: false, message: "The upload address could not be created. Nothing was uploaded." });
    await choose("brief.pdf");
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getAllByTestId("upload-name")).toHaveLength(1);
    fireEvent.click(again);
    await waitFor(() => expect(startUp).toHaveBeenCalledTimes(2));
    expect(startUp.mock.calls.every((c) => (c[0] as { opportunityId: string; purpose: string }).opportunityId === "o" && (c[0] as { purpose: string }).purpose === "brief")).toBe(true);
  });
  it("switching destination during an upload is refused: the row picker keeps the file, the general Add file says to wait, and Cancel on the row does not close it", async () => {
    let release: (v: unknown) => void = () => undefined;
    direct.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    render(<Page />);
    await choose("brief.pdf");
    await waitFor(() => expect(direct).toHaveBeenCalled());                                                // bytes are in flight
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    expect(screen.getByTestId("picker-busy").textContent).toMatch(/still being added/);
    expect(screen.queryByLabelText("File")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]!);                                // the row's Cancel is inert while the file is in flight
    expect(screen.getByTestId("add-file-microsoft")).toBeTruthy();
    release({ id: "i", name: "brief.pdf", size: 3, etag: "E", ctag: "C" });
    await waitFor(() => expect(screen.queryByTestId("add-file-microsoft")).toBeNull());                   // finished: the row saved and closed
  });
});
