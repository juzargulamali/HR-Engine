// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

// Round 4 D5b on the checklist: the screen reacts only to the database's `changed` / `missing` (and says "not checked" for `unknown`, never offering Add latest file),
// a failed state read says it could not load, refusal codes reach the upload component, and Add latest file replaces with the exact revision.
vi.mock("@/lib/actions/fileRequests", () => ({ saveFileRequest: vi.fn(), addFileRequest: vi.fn(), setFileRequestOwner: vi.fn(), removeFileRequest: vi.fn() }));
vi.mock("./use-crm-upload", () => ({ CRM_FILE_ACCEPT: ".pdf", useCrmUpload: () => ({ upload: vi.fn(), busy: false }) }));
vi.mock("@/lib/actions/fileWorkspace", () => ({ listEnquiryCloudFiles: vi.fn(), attachCloudFile: vi.fn() }));
const startUp = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", session: { address: "https://upload.example/session", expiresAt: null }, name: "plan.pdf", startedAt: "t0", attempt: "ATT.1.2" }));
const regUp = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true }));
const selMs = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", fileId: "cf2" }));
const listMs = vi.fn(async (_id?: string): Promise<unknown> => ({ ok: true, message: "", registered: [], available: [{ id: "ms-1", name: "brief.pdf", sizeBytes: 9, versionId: "v2" }], incomplete: false }));
vi.mock("@/lib/actions/crmCloudFiles", () => ({
  getEnquiryCloudMode: async () => ({ mode: "reference", canAdd: true }), startEnquiryUpload: (a: unknown) => startUp(a), registerEnquiryUpload: (a: unknown) => regUp(a), selectEnquiryMicrosoftFile: (a: unknown) => selMs(a),
  listEnquiryMicrosoftFiles: (a: string) => listMs(a), openEnquiryMicrosoftFile: vi.fn(), openEnquiryMicrosoftFolder: vi.fn(),
}));
const direct = vi.fn(async (_f: unknown, _s: unknown, _o?: unknown) => ({ id: "ms-1", name: "plan.pdf", size: 4, etag: "E1", ctag: "C1" }));
vi.mock("@/lib/m365/upload-client", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/upload-client")>()), uploadFileToSession: (f: unknown, s: unknown, o: unknown) => direct(f, s, o) }));
vi.mock("./quick-actions", () => ({ OpenFileButton: ({ name }: { name: string }) => <button type="button">{`Open ${name}`}</button> }));
import { FileChecklistList } from "./file-checklist-list";

const received = { id: "r1", label: "Client brief", kind: "client_brief", state: "received", ownerId: "u1", nextAction: null, fileId: "f1", revision: 7 } as never;
const base = { opportunityId: "o", requests: [received], files: [{ id: "f1", name: "brief.pdf", cloud: true }], people: [{ id: "u1", name: "Omar" }], personName: { u1: "Omar" }, currentUserId: "u2", cloudReady: true };

describe("D5b checklist cloud state", () => {
  it("unknown is neither Changed nor Missing: no Add latest file, a plain 'not checked yet' line", () => {
    render(<FileChecklistList {...base} canEdit cloud={{ f1: "unknown" }} />);
    expect(screen.queryByRole("button", { name: "Add latest file" })).toBeNull();
    expect(screen.queryByText(/Changed in Microsoft|Missing in Microsoft/)).toBeNull();
    expect(screen.getByText(/not been checked in Microsoft yet/i)).toBeTruthy();
  });
  it("a failed state read says it could not load and offers no replacement (never an empty or 'current' look)", () => {
    render(<FileChecklistList {...base} canEdit cloud={{}} cloudFailed />);
    expect(screen.getByText(/could not be loaded/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add latest file" })).toBeNull();
  });
  it("current shows nothing extra and no Add latest file; legacy rows (changed/missing) still offer it", () => {
    const { rerender } = render(<FileChecklistList {...base} canEdit cloud={{ f1: "current" }} />);
    expect(screen.queryByRole("button", { name: "Add latest file" })).toBeNull(); expect(screen.queryByText(/not been checked/i)).toBeNull();
    rerender(<FileChecklistList {...base} canEdit cloud={{ f1: "changed" }} />);
    expect(screen.getByRole("button", { name: "Add latest file" })).toBeTruthy();
    rerender(<FileChecklistList {...base} canEdit cloud={{ f1: "missing" }} />);
    expect(screen.getByRole("button", { name: "Add latest file" })).toBeTruthy();
  });
  it("Add latest file replaces with the exact v2 revision on the Received row (replace:true, expected revision)", async () => {
    render(<FileChecklistList {...base} canEdit cloud={{ f1: "changed" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Add latest file" }));
    fireEvent.click(await screen.findByRole("button", { name: /Choose a file from the Microsoft folder/ }));
    fireEvent.change(await screen.findByLabelText("Microsoft folder file for Client brief"), { target: { value: "ms-1" } });
    await waitFor(() => expect(selMs).toHaveBeenCalledWith({ opportunityId: "o", requestId: "r1", expectedRevision: 7, replace: true, itemId: "ms-1", versionId: "v2" }));
  });
  it("a refused selection after a race shows the server's sentence (recorded, not deleted, not linked to this row)", async () => {
    selMs.mockResolvedValueOnce({ ok: false, code: "row_changed", message: "This document was changed by someone else. b.pdf was recorded in this enquiry's file list and was not deleted, but it is not linked to this row." });
    render(<FileChecklistList {...base} canEdit cloud={{ f1: "changed" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Add latest file" }));
    fireEvent.click(await screen.findByRole("button", { name: /Choose a file from the Microsoft folder/ }));
    fireEvent.change(await screen.findByLabelText("Microsoft folder file for Client brief"), { target: { value: "ms-1" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/not deleted[\s\S]*not linked to this row/);
  });
  it("the registration refusal code reaches the upload component: a definitive 'changed' is not re-asked as the same claim", async () => {
    regUp.mockResolvedValue({ ok: false, code: "changed", message: "The file in the folder is not the revision that finished uploading." });
    const open = { id: "r2", label: "Client brief", kind: "client_brief", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null, revision: 2 } as never;
    render(<FileChecklistList {...base} requests={[open]} files={[]} canEdit cloud={{}} />);
    fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["data"], "plan.pdf", { type: "application/pdf" })] } });
    expect(await screen.findByRole("button", { name: "See the files in the folder" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });
  it("version guidance, inline note on the checklist row: the label only where the person can act on a Received row; a reader is told whom to ask; a row that is not Received and a closed enquiry name no control", () => {
    const note = () => screen.getByText(/Changed in Microsoft since it was attached/).textContent ?? "";
    const { unmount: u1 } = render(<FileChecklistList {...base} canEdit cloud={{ f1: "changed" }} />); expect(note()).toBe("Changed in Microsoft since it was attached. Add the latest file again to use it."); expect(screen.getByRole("button", { name: "Add latest file" })).toBeTruthy(); u1();
    const { unmount: u2 } = render(<FileChecklistList {...base} canEdit={false} cloud={{ f1: "changed" }} />); expect(note()).toBe("Changed in Microsoft since it was attached. It opens only as recorded. Ask the enquiry owner or a founder to review the change."); expect(screen.queryByRole("button", { name: "Add latest file" })).toBeNull(); u2();
    const { unmount: u3 } = render(<FileChecklistList {...base} canEdit={false} closed cloud={{ f1: "changed" }} />); expect(note()).toBe("Changed in Microsoft since it was attached. It opens only as recorded."); u3();
    const notReceived = { ...(received as object), state: "needs_revision" } as never;
    render(<FileChecklistList {...base} requests={[notReceived]} canEdit cloud={{ f1: "changed" }} />); expect(note()).toBe("Changed in Microsoft since it was attached. It opens only as recorded."); expect(note()).not.toMatch(/Add latest file/);
  });
});
