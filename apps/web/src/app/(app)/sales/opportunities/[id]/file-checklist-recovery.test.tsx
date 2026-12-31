// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

// Batch 4 / R3 corrections: an interrupted checklist save keeps the typed name and type (P4), and the row's file history is shown, or said to be unreadable (O3).
const add = vi.fn(async (_a?: unknown): Promise<{ error: string | null }> => { throw new TypeError("Failed to fetch"); });
vi.mock("@/lib/actions/fileRequests", () => ({ saveFileRequest: vi.fn(), addFileRequest: (a: unknown) => add(a), setFileRequestOwner: vi.fn(), removeFileRequest: vi.fn() }));
vi.mock("./use-crm-upload", () => ({ CRM_FILE_ACCEPT: ".pdf", useCrmUpload: () => ({ upload: vi.fn(), busy: false }) }));
vi.mock("@/lib/actions/fileWorkspace", () => ({ listEnquiryCloudFiles: vi.fn(), attachCloudFile: vi.fn() }));
vi.mock("@/lib/actions/crmCloudFiles", () => ({ getEnquiryCloudMode: vi.fn(), openEnquiryMicrosoftFile: vi.fn(), openEnquiryMicrosoftFolder: vi.fn() }));
vi.mock("./quick-actions", () => ({ OpenFileButton: () => null }));
import { FileChecklistList } from "./file-checklist-list";

const req = { id: "r1", label: "Client brief", kind: "client_brief", state: "needs_revision", ownerId: "u1", nextAction: null, fileId: null, revision: 4 } as never;
const props = { opportunityId: "o", requests: [req], files: [], people: [{ id: "u1", name: "Omar" }], personName: { u1: "Omar" }, currentUserId: "u2", canEdit: true };

describe("checklist: interrupted add", () => {
  it("keeps the typed name and type, stays on the list and says the result is not confirmed", async () => {
    render(<FileChecklistList {...props} />);
    fireEvent.change(screen.getByLabelText("Document name"), { target: { value: "Final drawing" } });
    fireEvent.change(screen.getByLabelText("Document type"), { target: { value: "technical_drawing" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to checklist" }));
    expect((await screen.findByTestId("checklist-unconfirmed")).textContent).toMatch(/couldn’t confirm.*Final drawing|Final drawing.*(checking|couldn’t confirm)/);
    expect((screen.getByLabelText("Document name") as HTMLInputElement).value).toBe("Final drawing");
    expect((screen.getByLabelText("Document type") as HTMLSelectElement).value).toBe("technical_drawing");
    expect(add).toHaveBeenCalledTimes(1);
  });
});

describe("checklist: file history", () => {
  const entry = { id: 1, requestId: "r1", action: "linked" as const, fileName: "a.pdf", previousFileName: null, actorId: "u1", at: "2027-01-02T08:00:00Z" };
  it("lists what was linked and taken off, by whom, newest first", () => {
    render(<FileChecklistList {...props} history={[entry, { ...entry, id: 2, action: "unlinked", fileName: null, previousFileName: "a.pdf", actorId: "u2" }]} />);
    const lines = [...screen.getByTestId("file-history").querySelectorAll("li")].map((l) => l.textContent);
    expect(lines[0]).toMatch(/^a\.pdf taken off this row by you · /);
    expect(lines[1]).toMatch(/^a\.pdf linked by Omar · /);
  });
  it("shows nothing for a row with no recorded history, and says so when the history could not be loaded", () => {
    render(<FileChecklistList {...props} history={[]} />);
    expect(screen.queryByTestId("file-history")).toBeNull();
    expect(screen.queryByTestId("file-history-failed")).toBeNull();
    cleanup(); render(<FileChecklistList {...props} history={null} />);
    expect(screen.getByTestId("file-history-failed").textContent).toMatch(/could not be loaded/);
  });
});
