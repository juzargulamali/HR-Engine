import { beforeEach, describe, expect, it, vi } from "vitest";

// The checklist actions only carry the row's id and the revision the screen showed; the database decides. A refused (stale or removed) change refreshes the page so the latest record is shown.
const state = vi.hoisted(() => ({ rpc: vi.fn(), revalidated: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { state.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: state.rpc }) }));
import { addFileRequest, removeFileRequest, saveFileRequest, setFileRequestOwner } from "./fileRequests";

const O = "00000000-0000-4000-8000-000000000001", R = "00000000-0000-4000-8000-000000000002", F = "00000000-0000-4000-8000-000000000003", P = "00000000-0000-4000-8000-000000000004";
beforeEach(() => { state.rpc.mockReset(); state.revalidated = []; });

describe("checklist actions", () => {
  it("save sends the row id, the revision and the new state and file, and nothing about who chases, the name or the kind", async () => {
    state.rpc.mockResolvedValue({ error: null });
    expect(await saveFileRequest({ opportunityId: O, requestId: R, expectedRevision: 3, state: "received", fileId: F })).toEqual({ error: null });
    expect(state.rpc).toHaveBeenCalledWith("crm_file_request_save", { p_request_id: R, p_expected_revision: 3, p_state: "received", p_next_action: null, p_file_id: F });
    expect(state.revalidated).toEqual([`/sales/opportunities/${O}`]);
  });
  it("received without a file is refused before the database is called", async () => {
    expect((await saveFileRequest({ opportunityId: O, requestId: R, expectedRevision: 1, state: "received" })).error).toMatch(/Choose the file/);
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("owner change sends only the row id and the person", async () => {
    state.rpc.mockResolvedValue({ error: null });
    await setFileRequestOwner({ opportunityId: O, requestId: R, ownerId: P });
    expect(state.rpc).toHaveBeenCalledWith("crm_file_request_set_owner", { p_request_id: R, p_owner: P });
  });
  it("a stale or removed row is shown as the database says it, and the page is refreshed to the latest", async () => {
    state.rpc.mockResolvedValueOnce({ error: { code: "23514", message: "This document was changed by someone else. The latest version is shown; check it and try again." } });
    expect((await saveFileRequest({ opportunityId: O, requestId: R, expectedRevision: 1, state: "not_needed" })).error).toMatch(/changed by someone else/);
    state.rpc.mockResolvedValueOnce({ error: { code: "23514", message: "This document was removed from the list by someone else. The latest list is shown." } });
    expect((await setFileRequestOwner({ opportunityId: O, requestId: R, ownerId: P })).error).toMatch(/removed from the list/);
    state.rpc.mockResolvedValueOnce({ error: { code: "23514", message: "This document was changed by someone else. The latest version is shown; check it and try again." } });
    expect((await removeFileRequest(O, R, 2)).error).toMatch(/changed by someone else/);
    expect(state.revalidated).toHaveLength(3);
  });
  it("an ordinary refusal (permission, duplicate) is shown without a needless refresh", async () => {
    state.rpc.mockResolvedValueOnce({ error: { code: "23505", message: "This document is already on the list" } });
    expect((await addFileRequest({ opportunityId: O, label: "Client brief", kind: "client_brief" })).error).toBe("This document is already on the list");
    expect(state.revalidated).toEqual([]);
  });
  it("remove needs the revision", async () => {
    expect((await removeFileRequest(O, R, 0)).error).toMatch(/Missing item/);
    state.rpc.mockResolvedValue({ error: null });
    await removeFileRequest(O, R, 5);
    expect(state.rpc).toHaveBeenCalledWith("crm_file_request_remove", { p_request_id: R, p_expected_revision: 5 });
  });
});
