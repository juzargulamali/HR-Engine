// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const save = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/actions/fileRequests", () => ({ saveFileRequest: (...a: unknown[]) => save(...(a as [])), removeFileRequest: vi.fn(async () => ({ error: null })) }));
vi.mock("./use-crm-upload", () => ({ CRM_FILE_ACCEPT: ".pdf", useCrmUpload: () => ({ upload: vi.fn(async () => ({ error: null, fileId: "new" })), busy: false }) }));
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
});
