// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

// Round 4 FM1 on the checklist row: a COMPLETED upload whose signed attempt or completion cTag cannot be proved is answered "unconfirmed" with candidates; the row must show them (initial registration and Check again)
// and only an explicit choice attaches it (selectEnquiryMicrosoftFile), never an automatic Received.
vi.mock("@/lib/actions/fileRequests", () => ({ saveFileRequest: vi.fn(), addFileRequest: vi.fn(), setFileRequestOwner: vi.fn(), removeFileRequest: vi.fn() }));
vi.mock("./use-crm-upload", () => ({ CRM_FILE_ACCEPT: ".pdf", useCrmUpload: () => ({ upload: vi.fn(), busy: false }) }));
vi.mock("@/lib/actions/fileWorkspace", () => ({ listEnquiryCloudFiles: vi.fn(async () => ({ ok: true, message: "", items: [] })), attachCloudFile: vi.fn() }));
const startUp = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", session: { address: "https://upload.example/session", expiresAt: null }, name: "plan.pdf", startedAt: "t0", attempt: "ATT.1.2" }));
const regUp = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true }));
const selMs = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", fileId: "cf1" }));
vi.mock("@/lib/actions/crmCloudFiles", () => ({
  getEnquiryCloudMode: async () => ({ mode: "reference", canAdd: true }), startEnquiryUpload: (a: unknown) => startUp(a), registerEnquiryUpload: (a: unknown) => regUp(a), selectEnquiryMicrosoftFile: (a: unknown) => selMs(a),
  listEnquiryMicrosoftFiles: async () => ({ ok: true, message: "", registered: [], available: [], incomplete: false }), openEnquiryMicrosoftFile: vi.fn(), openEnquiryMicrosoftFolder: vi.fn(),
}));
const direct = vi.fn(async (_f: unknown, _s: unknown, _o?: unknown) => ({ id: "ms-1", name: "plan.pdf", size: 4, etag: "E1", ctag: null as string | null }));
vi.mock("@/lib/m365/upload-client", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/upload-client")>()), uploadFileToSession: (f: unknown, s: unknown, o: unknown) => direct(f, s, o) }));
vi.mock("./quick-actions", () => ({ OpenFileButton: ({ name }: { name: string }) => <button type="button">{`Open ${name}`}</button> }));
import { FileChecklistList } from "./file-checklist-list";

const req = { id: "r1", label: "Client brief", kind: "client_brief", state: "awaiting_client", ownerId: "u1", nextAction: null, fileId: null, revision: 4 } as never;
const props = { opportunityId: "o", requests: [req], files: [], people: [{ id: "u1", name: "Omar" }], personName: { u1: "Omar" }, currentUserId: "u2" };
const unproven = { ok: false, code: "unconfirmed", message: "The upload could not be confirmed automatically.", candidates: [{ id: "ms-1", name: "plan.pdf", sizeBytes: 4, versionId: "v1" }] };

describe("checklist row: completed upload that cannot be proved automatically", () => {
  it("shows the candidate on the initial registration, Check again lists the folder (no item id), and only 'This is my file' attaches it", async () => {
    regUp.mockResolvedValue(unproven);
    render(<FileChecklistList {...props} canEdit cloudReady />);
    fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["data"], "plan.pdf", { type: "application/pdf" })] } });
    expect((await screen.findByTestId("upload-candidates")).textContent).toMatch(/plan\.pdf/);
    expect(screen.queryByTestId("upload-unrecorded")).toBeNull(); expect(selMs).not.toHaveBeenCalled();                  // nothing automatic: the row is not Received
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(regUp).toHaveBeenCalledTimes(2));
    expect((regUp.mock.calls[1]![0] as { itemId?: string }).itemId).toBeUndefined();
    expect(await screen.findByTestId("upload-candidates")).toBeTruthy(); expect(direct).toHaveBeenCalledTimes(1); expect(startUp).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "This is my file" }));
    await waitFor(() => expect(selMs).toHaveBeenCalledWith({ opportunityId: "o", requestId: "r1", expectedRevision: 4, replace: false, itemId: "ms-1", versionId: "v1", upload: { name: "plan.pdf", sizeBytes: 4, attempt: "ATT.1.2" } }));
  });
});
