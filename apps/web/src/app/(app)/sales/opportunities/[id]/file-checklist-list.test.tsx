// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const save = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/actions/fileRequests", () => ({ saveFileRequest: (...a: unknown[]) => save(...(a as [])), removeFileRequest: vi.fn(async () => ({ error: null })) }));
import { FileChecklistList } from "./file-checklist-list";

const req = { id: "r1", label: "Client brief", kind: "client_brief", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null } as never;
const props = { opportunityId: "o", requests: [req], files: [{ id: "f1", name: "brief.pdf" }], people: [{ id: "u1", name: "Omar" }], personName: { u1: "Omar" }, currentUserId: "u2" };

describe("FileChecklistList", () => {
  it("shows state, owner and next action, and lets the owner mark it received from a file already uploaded", () => {
    render(<FileChecklistList {...props} canEdit />);
    expect(screen.getByText(/Owner: Omar/)).toBeTruthy(); expect(screen.getByText(/Next:/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("File received for Client brief"), { target: { value: "f1" } });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ opportunityId: "o", state: "received", fileId: "f1" }));
  });
  it("is read only for a colleague: no buttons, no selects", () => {
    render(<FileChecklistList {...props} canEdit={false} />);
    expect(screen.queryByRole("button")).toBeNull(); expect(screen.queryByLabelText("File received for Client brief")).toBeNull();
  });
});
