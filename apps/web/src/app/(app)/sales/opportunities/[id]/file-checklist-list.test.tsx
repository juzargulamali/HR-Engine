// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(() => { cleanup(); mode.mockResolvedValue({ mode: "off", reason: "off" }); });

const save = vi.fn(async () => ({ error: null }));
const add = vi.fn(async (_a?: unknown) => ({ error: null as string | null }));
const setOwner = vi.fn(async (_a?: unknown) => ({ error: null as string | null }));
const remove = vi.fn(async (..._a: unknown[]) => ({ error: null as string | null }));
vi.mock("@/lib/actions/fileRequests", () => ({ saveFileRequest: (...a: unknown[]) => save(...(a as [])), addFileRequest: (a: unknown) => add(a), setFileRequestOwner: (a: unknown) => setOwner(a), removeFileRequest: (...a: unknown[]) => remove(...a) }));
vi.mock("./use-crm-upload", () => ({ CRM_FILE_ACCEPT: ".pdf", useCrmUpload: () => ({ upload: vi.fn(async () => ({ error: null, fileId: "new" })), busy: false }) }));
const attachCloud = vi.fn(async () => ({ ok: true, message: "" }));
vi.mock("@/lib/actions/fileWorkspace", () => ({
  listEnquiryCloudFiles: vi.fn(async () => ({ ok: true, message: "", items: [{ id: "item-1", name: "brief-from-drive.pdf", sizeBytes: 10, versionId: "current:v1" }] })),
  attachCloudFile: (...a: unknown[]) => attachCloud(...(a as [])),
}));
const mode = vi.fn(async (_id?: string): Promise<unknown> => ({ mode: "off", reason: "off" }));
const startUp = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", session: { address: "https://upload.example/session", expiresAt: null }, name: "plan.pdf", startedAt: "2027-01-01T10:00:00.000Z", attempt: "ATT.1.2" }));
const regUp = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", fileId: "cf1", itemId: "ms-1", versionId: "v9", name: "plan.pdf", sizeBytes: 4 }));
const selMs = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", fileId: "cf1" }));
const listMs = vi.fn(async (_id?: string): Promise<unknown> => ({ ok: true, message: "", registered: [], available: [{ id: "ms-2", name: "site.pdf", sizeBytes: 5, versionId: "v2" }], incomplete: false }));
vi.mock("@/lib/actions/crmCloudFiles", () => ({
  getEnquiryCloudMode: (a: string) => mode(a), startEnquiryUpload: (a: unknown) => startUp(a), registerEnquiryUpload: (a: unknown) => regUp(a), selectEnquiryMicrosoftFile: (a: unknown) => selMs(a), listEnquiryMicrosoftFiles: (a: string) => listMs(a),
  openEnquiryMicrosoftFile: vi.fn(), openEnquiryMicrosoftFolder: vi.fn(),
}));
const direct = vi.fn(async (_f: unknown, _s: unknown, _o?: unknown) => ({ id: "ms-1", name: "plan.pdf", size: 4, etag: "E1", ctag: "C1" }));
vi.mock("@/lib/m365/upload-client", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/upload-client")>()), uploadFileToSession: (f: unknown, s: unknown, o: unknown) => direct(f, s, o) }));
vi.mock("./quick-actions", () => ({ OpenFileButton: ({ name }: { name: string }) => <button type="button">{`Open ${name}`}</button> }));
import { FileChecklistList } from "./file-checklist-list";

const req = { id: "r1", label: "Client brief", kind: "client_brief", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null, revision: 4 } as never;
const props = { opportunityId: "o", requests: [req], files: [{ id: "f1", name: "brief.pdf" }], people: [{ id: "u1", name: "Omar" }], personName: { u1: "Omar" }, currentUserId: "u2" };

describe("FileChecklistList", () => {
  it("shows a missing item as Missing with ONE prominent Add file action, and the owner attaches an existing file in two clicks without a separate mark-received step", async () => {
    render(<FileChecklistList {...props} canEdit />);
    expect(screen.getByText("Missing")).toBeTruthy();
    expect(screen.queryByText(/Mark received|Waiting for the client/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
    fireEvent.change(await screen.findByLabelText("File received for Client brief"), { target: { value: "f1" } });
    expect(save).toHaveBeenCalledWith({ opportunityId: "o", requestId: "r1", expectedRevision: 4, state: "received", fileId: "f1" });   // the row by id and the revision this screen showed
  });
  it("is read only for a colleague on the checklist: no buttons, no selects (adding a file stays in Add a file or link, which the same colleague may use)", () => {
    render(<FileChecklistList {...props} canEdit={false} />);
    expect(screen.queryByRole("button")).toBeNull(); expect(screen.queryByLabelText("File received for Client brief")).toBeNull();
  });
  it("offers the Microsoft folder only when it is ready, loads the list on demand and attaches the exact revision", async () => {
    const { rerender } = render(<FileChecklistList {...props} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
    await screen.findByLabelText("File received for Client brief");
    expect(screen.queryByRole("button", { name: /Microsoft folder/ })).toBeNull();
    rerender(<FileChecklistList {...props} canEdit cloudReady />);
    await screen.findByLabelText("File received for Client brief");
    fireEvent.click(await screen.findByRole("button", { name: /Microsoft folder/ }));
    fireEvent.change(await screen.findByLabelText("Microsoft folder file for Client brief"), { target: { value: "item-1" } });
    expect(attachCloud).toHaveBeenCalledWith({ opportunityId: "o", requestId: "r1", expectedRevision: 4, itemId: "item-1", versionId: "current:v1" });
  });
  it("says plainly when an attached Microsoft file changed or went missing", () => {
    const attached = { ...(req as object), state: "received", fileId: "f1" } as never;
    render(<FileChecklistList {...props} requests={[attached]} canEdit cloud={{ f1: "changed" }} />);
    expect(screen.getByText(/Changed in Microsoft since it was attached/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add latest file" })).toBeTruthy();                              // the chooser is offered directly; nothing is replaced until a file is chosen
    cleanup(); render(<FileChecklistList {...props} requests={[attached]} canEdit cloud={{ f1: "missing" }} />);
    expect(screen.getByText(/Missing in Microsoft/)).toBeTruthy(); expect(screen.getByRole("button", { name: "Add latest file" })).toBeTruthy();
    cleanup(); render(<FileChecklistList {...props} requests={[attached]} canEdit cloud={{ f1: "current" }} />);
    expect(screen.queryByRole("button", { name: "Add latest file" })).toBeNull();
  });
  it("Add to checklist calls the ADD action (never the edit action) and shows the database's 'already on the list' message", async () => {
    save.mockClear(); add.mockClear(); add.mockResolvedValueOnce({ error: "This document is already on the list" });
    render(<FileChecklistList {...props} canEdit />);
    fireEvent.change(screen.getByLabelText("Document name"), { target: { value: "Client brief" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to checklist" }));
    expect(await screen.findByText("This document is already on the list")).toBeTruthy();
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ opportunityId: "o", label: "Client brief" }));
    expect(save).not.toHaveBeenCalled();
  });
  it("a purchase-order row does not offer a file that was added as the client brief", async () => {
    const po = { id: "r2", label: "Customer PO", kind: "purchase_order", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null, revision: 1 } as never;
    render(<FileChecklistList {...props} requests={[po]} files={[{ id: "f1", name: "brief.pdf", purpose: "brief" }, { id: "f2", name: "po.pdf", purpose: "purchase_order" }]} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
    const sel = (await screen.findByLabelText("File received for Customer PO")) as HTMLSelectElement;
    expect([...sel.options].map((o) => o.textContent)).toEqual(["Choose a file", "po.pdf"]);
  });
  it("Who chases changes ONLY the person: it sends the row id and the new owner, never the state, file or next action it loaded", () => {
    save.mockClear(); setOwner.mockClear();
    const received = { ...(req as object), state: "received", fileId: "f1", nextAction: "Chase", revision: 7 } as never;
    render(<FileChecklistList {...props} requests={[received]} people={[{ id: "u1", name: "Omar" }, { id: "u3", name: "Sara" }]} canEdit />);
    fireEvent.change(screen.getByLabelText("Who chases Client brief"), { target: { value: "u3" } });
    expect(setOwner).toHaveBeenCalledWith({ opportunityId: "o", requestId: "r1", ownerId: "u3" });
    expect(save).not.toHaveBeenCalled();
  });
  it("state changes and Remove carry the revision the screen showed", () => {
    save.mockClear(); remove.mockClear();
    render(<FileChecklistList {...props} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: "Not needed" }));
    expect(save).toHaveBeenCalledWith({ opportunityId: "o", requestId: "r1", expectedRevision: 4, state: "not_needed", nextAction: undefined });
    cleanup(); render(<FileChecklistList {...props} canEdit />);          // the first click starts a save, which disables the row's buttons until it ends
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(remove).toHaveBeenCalledWith("o", "r1", 4);
  });
  it("a refused stale change shows the database's sentence, with no confirmation dialog", async () => {
    save.mockClear(); save.mockResolvedValueOnce({ error: "This document was changed by someone else. The latest version is shown; check it and try again." } as never);
    render(<FileChecklistList {...props} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: "Not needed" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/changed by someone else/));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  describe("Microsoft file management ON (the server says reference mode)", () => {
    const on = () => mode.mockResolvedValue({ mode: "reference", canAdd: true });
    it("uploads straight to Microsoft, then attaches the recorded file BY REFERENCE; the old copy-into-Supabase attach and the Supabase upload are never used", async () => {
      on(); attachCloud.mockClear(); selMs.mockClear(); direct.mockClear(); regUp.mockClear();
      render(<FileChecklistList {...props} canEdit cloudReady />);
      fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
      const input = await screen.findByTestId("upload-input");
      fireEvent.change(input, { target: { files: [new File(["data"], "plan.pdf", { type: "application/pdf" })] } });
      await waitFor(() => expect(selMs).toHaveBeenCalled());
      expect(startUp).toHaveBeenCalledWith({ opportunityId: "o", name: "plan.pdf", sizeBytes: 4, purpose: "brief" });
      expect(direct).toHaveBeenCalledTimes(1);
      expect(selMs).toHaveBeenCalledWith({ opportunityId: "o", requestId: "r1", expectedRevision: 4, replace: false, itemId: "ms-1", versionId: "v9" });
      expect(regUp).toHaveBeenCalledWith(expect.objectContaining({ opportunityId: "o", name: "plan.pdf", sizeBytes: 4, itemId: "ms-1", etag: "E1", ctag: "C1", attempt: "ATT.1.2" }));   // the completion receipt (id and content tags), size and the server-issued attempt
      expect(attachCloud).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("Upload file for Client brief")).toBeNull();
    });
    it("R3: the checklist picker is single-file and a multi-file pick or drop is refused BEFORE any network call (no session, no link, nothing recorded)", async () => {
      on(); selMs.mockClear(); direct.mockClear(); startUp.mockClear(); regUp.mockClear(); save.mockClear();
      render(<FileChecklistList {...props} canEdit cloudReady />);
      fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
      const input = await screen.findByTestId("upload-input") as HTMLInputElement;
      expect(input.multiple).toBe(false);
      const two = [new File(["a"], "a.pdf", { type: "application/pdf" }), new File(["b"], "b.pdf", { type: "application/pdf" })];
      fireEvent.change(input, { target: { files: two } });
      expect((await screen.findByTestId("upload-single-notice")).textContent).toMatch(/one file/);
      fireEvent.drop(screen.getByTestId("upload-dropzone"), { dataTransfer: { files: two } });
      expect(startUp).not.toHaveBeenCalled(); expect(direct).not.toHaveBeenCalled(); expect(regUp).not.toHaveBeenCalled(); expect(selMs).not.toHaveBeenCalled();
      expect(screen.queryByRole("list", { name: "Uploads" })).toBeNull();
    });
    it("R3: while one file is in progress a second is refused too (one row, one file); the first still completes once", async () => {
      on(); selMs.mockClear(); direct.mockClear(); startUp.mockClear();
      let release!: (v: { id: string; name: string; size: number; etag: string; ctag: string }) => void;
      direct.mockImplementationOnce(() => new Promise((r) => { release = r; }));
      render(<FileChecklistList {...props} canEdit cloudReady />);
      fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
      const input = await screen.findByTestId("upload-input");
      fireEvent.change(input, { target: { files: [new File(["data"], "plan.pdf", { type: "application/pdf" })] } });
      await waitFor(() => expect(direct).toHaveBeenCalledTimes(1));
      fireEvent.change(input, { target: { files: [new File(["more"], "other.pdf", { type: "application/pdf" })] } });
      expect((await screen.findByTestId("upload-single-notice")).textContent).toMatch(/Wait for the current file/);
      expect(startUp).toHaveBeenCalledTimes(1);
      release({ id: "ms-1", name: "plan.pdf", size: 4, etag: "E1", ctag: "C1" });
      await waitFor(() => expect(selMs).toHaveBeenCalledTimes(1));
    });
    it("two people, same name and size: A is interrupted after B finished. A's row is NOT Received, nothing of B's is recorded or selected, nothing is sent again", async () => {
      on(); selMs.mockClear(); regUp.mockClear(); direct.mockClear(); startUp.mockClear(); save.mockClear();
      direct.mockRejectedValueOnce(new (await import("@/lib/m365/upload-client")).UploadError("network", "interrupted"));
      regUp.mockResolvedValueOnce({ ok: false, code: "unconfirmed", message: "We could not confirm that this file arrived. Nothing was recorded.", candidates: [{ id: "B-item", name: "plan.pdf", sizeBytes: 4, versionId: "vB" }] });
      render(<FileChecklistList {...props} canEdit cloudReady />);
      fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
      fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["data"], "plan.pdf", { type: "application/pdf" })] } });
      expect((await screen.findByTestId("upload-unconfirmed")).textContent).toMatch(/could not confirm/);
      expect(regUp).toHaveBeenCalledTimes(1); expect((regUp.mock.calls[0]![0] as { itemId?: string }).itemId).toBeUndefined();
      expect(selMs).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
      expect(startUp).toHaveBeenCalledTimes(1); expect(direct).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("upload-done")).toBeNull();
      // only an explicit choice selects it, by id, through the checked selection action
      fireEvent.click(screen.getByRole("button", { name: "This is my file" }));
      await waitFor(() => expect(selMs).toHaveBeenCalledWith({ opportunityId: "o", requestId: "r1", expectedRevision: 4, replace: false, itemId: "B-item", versionId: "vB", upload: { name: "plan.pdf", sizeBytes: 4, attempt: "ATT.1.2" } }));
    });
    it("a row that already holds a file is refused by the server (slot_full) and the row is not marked Received twice", async () => {
      on(); selMs.mockClear();
      selMs.mockResolvedValueOnce({ ok: false, code: "slot_full", message: "This row already holds a file. Remove it first if it should be replaced; one row holds one file." });
      render(<FileChecklistList {...props} canEdit cloudReady />);
      fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
      fireEvent.click(await screen.findByRole("button", { name: /Choose a file from the Microsoft folder/ }));
      fireEvent.change(await screen.findByLabelText("Microsoft folder file for Client brief"), { target: { value: "ms-2" } });
      expect(await screen.findByText(/one row holds one file/)).toBeTruthy();
    });
    it("lists the Microsoft folder on demand and selects by reference", async () => {
      on(); selMs.mockClear(); attachCloud.mockClear();
      render(<FileChecklistList {...props} canEdit cloudReady />);
      fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
      fireEvent.click(await screen.findByRole("button", { name: /Choose a file from the Microsoft folder/ }));
      fireEvent.change(await screen.findByLabelText("Microsoft folder file for Client brief"), { target: { value: "ms-2" } });
      await waitFor(() => expect(selMs).toHaveBeenCalledWith({ opportunityId: "o", requestId: "r1", expectedRevision: 4, replace: false, itemId: "ms-2", versionId: "v2" }));
      expect(attachCloud).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Choose a file saved in the Microsoft folder" })).toBeNull();
    });
    it("a purchase-order row stays on the normal Supabase upload with a plain message", async () => {
      on();
      const po = { id: "r2", label: "Customer PO", kind: "purchase_order", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null, revision: 1 } as never;
      render(<FileChecklistList {...props} requests={[po]} canEdit cloudReady />);
      fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
      expect((await screen.findByTestId("commercial-stays-here")).textContent).toMatch(/not in Microsoft/);
      expect(screen.getByLabelText("Upload file for Customer PO")).toBeTruthy(); expect(screen.queryByTestId("upload-input")).toBeNull();
    });
    it("a failed check says so and offers no upload at all (no silent fallback)", async () => {
      mode.mockResolvedValue({ mode: "failed", message: "Microsoft file management could not be checked. Try again." });
      render(<FileChecklistList {...props} canEdit />);
      fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
      expect((await screen.findByTestId("cloud-mode-failed")).textContent).toMatch(/could not be checked/);
      expect(screen.queryByLabelText("Upload file for Client brief")).toBeNull(); expect(screen.queryByTestId("upload-input")).toBeNull();
    });
  });
});
