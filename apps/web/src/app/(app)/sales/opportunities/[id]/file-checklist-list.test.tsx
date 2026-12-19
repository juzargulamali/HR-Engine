// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const save = vi.fn(async () => ({ error: null }));
const add = vi.fn(async (_a?: unknown) => ({ error: null as string | null }));
vi.mock("@/lib/actions/fileRequests", () => ({ saveFileRequest: (...a: unknown[]) => save(...(a as [])), addFileRequest: (a: unknown) => add(a), removeFileRequest: vi.fn(async () => ({ error: null })) }));
vi.mock("./use-crm-upload", () => ({ CRM_FILE_ACCEPT: ".pdf", useCrmUpload: () => ({ upload: vi.fn(async () => ({ error: null, fileId: "new" })), busy: false }) }));
const attachCloud = vi.fn(async () => ({ ok: true, message: "" }));
vi.mock("@/lib/actions/fileWorkspace", () => ({
  listEnquiryCloudFiles: vi.fn(async () => ({ ok: true, message: "", items: [{ id: "item-1", name: "brief-from-drive.pdf", sizeBytes: 10, versionId: "current:v1" }] })),
  attachCloudFile: (...a: unknown[]) => attachCloud(...(a as [])),
}));
import { FileChecklistList } from "./file-checklist-list";

const req = { id: "r1", label: "Client brief", kind: "client_brief", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null } as never;
const props = { opportunityId: "o", requests: [req], files: [{ id: "f1", name: "brief.pdf" }], people: [{ id: "u1", name: "Omar" }], personName: { u1: "Omar" }, currentUserId: "u2" };

describe("FileChecklistList", () => {
  it("shows a missing item as Missing with ONE prominent Add file action, and the owner attaches an existing file in two clicks without a separate mark-received step", () => {
    render(<FileChecklistList {...props} canEdit />);
    expect(screen.getByText("Missing")).toBeTruthy();
    expect(screen.queryByText(/Mark received|Waiting for the client/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    fireEvent.change(screen.getByLabelText("File received for Client brief"), { target: { value: "f1" } });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ opportunityId: "o", state: "received", fileId: "f1" }));
  });
  it("is read only for a colleague on the checklist: no buttons, no selects (adding a file stays in Add a file or link, which the same colleague may use)", () => {
    render(<FileChecklistList {...props} canEdit={false} />);
    expect(screen.queryByRole("button")).toBeNull(); expect(screen.queryByLabelText("File received for Client brief")).toBeNull();
  });
  it("offers the Microsoft folder only when it is ready, loads the list on demand and attaches the exact revision", async () => {
    const { rerender } = render(<FileChecklistList {...props} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    expect(screen.queryByRole("button", { name: /Microsoft folder/ })).toBeNull();
    rerender(<FileChecklistList {...props} canEdit cloudReady />);
    fireEvent.click(await screen.findByRole("button", { name: /Microsoft folder/ }));
    fireEvent.change(await screen.findByLabelText("Microsoft folder file for Client brief"), { target: { value: "item-1" } });
    expect(attachCloud).toHaveBeenCalledWith(expect.objectContaining({ opportunityId: "o", itemId: "item-1", versionId: "current:v1", kind: "client_brief" }));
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
  it("Add to the list calls the ADD action (never the edit action) and shows the database's 'already on the list' message", async () => {
    save.mockClear(); add.mockClear(); add.mockResolvedValueOnce({ error: "This document is already on the list" });
    render(<FileChecklistList {...props} canEdit />);
    fireEvent.change(screen.getByLabelText("Document name"), { target: { value: "Client brief" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to the list" }));
    expect(await screen.findByText("This document is already on the list")).toBeTruthy();
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ opportunityId: "o", label: "Client brief" }));
    expect(save).not.toHaveBeenCalled();
  });
  it("a purchase-order row does not offer a file that was added as the client brief", () => {
    const po = { id: "r2", label: "Customer PO", kind: "purchase_order", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null } as never;
    render(<FileChecklistList {...props} requests={[po]} files={[{ id: "f1", name: "brief.pdf", purpose: "brief" }, { id: "f2", name: "po.pdf", purpose: "purchase_order" }]} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    const sel = screen.getByLabelText("File received for Customer PO") as HTMLSelectElement;
    expect([...sel.options].map((o) => o.textContent)).toEqual(["Choose a file", "po.pdf"]);
  });
});
