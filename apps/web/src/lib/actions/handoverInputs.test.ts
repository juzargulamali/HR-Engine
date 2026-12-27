import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/m365/commercial-private", () => ({ storedLookup: async () => "none", storedOpen: async () => ({ url: null, error: "x" }), storedEnd: async () => true, storedPictureAddress: async () => ({ state: "none" }), readStoredBytes: async (_b: string, _p: string, legacy: () => Promise<Uint8Array | null>) => legacy() }));
const rpc = vi.fn(); const sign = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: sign }) } }) }));

import { getHandoverInputUrl, receiveHandoverInput, selectHandoverInput, withdrawHandoverInput } from "./handoverInputs";

const ID = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { rpc.mockReset(); sign.mockReset(); });

describe("handover input actions (fictional ids; the database makes every decision)", () => {
  it("refuses an unconfirmed audience before calling the database", async () => {
    expect((await selectHandoverInput(ID, ID, ID, false)).error).toMatch(/Confirm that everyone/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("rejects malformed ids without a call", async () => {
    expect((await selectHandoverInput("x", ID, ID, true)).error).toBe("Missing file.");
    expect((await getHandoverInputUrl("x")).url).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });
  it("passes the confirmation to the database and shows its refusal in words", async () => {
    rpc.mockResolvedValueOnce({ data: ID, error: null }).mockResolvedValueOnce({ data: ID, error: null });
    expect(await selectHandoverInput(ID, ID, ID, true)).toEqual({ error: null });
    expect(rpc).toHaveBeenNthCalledWith(1, "crm_file_clear_for_project", { p_file_id: ID, p_audience_confirmed: true });
    expect(rpc).toHaveBeenNthCalledWith(2, "crm_handover_select_input", { p_handover_id: ID, p_file_id: ID, p_audience_confirmed: true, p_language: "both", p_replaces: null });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "A priced or authorising document stays on the enquiry." } });
    expect((await selectHandoverInput(ID, ID, ID, true)).error).toMatch(/priced or authorising/);
    rpc.mockResolvedValueOnce({ data: null, error: { message: "permission denied for function" } });
    expect((await withdrawHandoverInput(ID, ID)).error).toBe("You are not allowed to do that.");
  });
  it("issues a 60-second link only after the database allowed that exact input, and never when it refused", async () => {
    rpc.mockResolvedValueOnce({ data: { storage_path: "a/b/c.pdf", name: "drawing.pdf" }, error: null });
    sign.mockResolvedValueOnce({ data: { signedUrl: "https://files.example.test/signed" }, error: null });
    expect(await getHandoverInputUrl(ID)).toEqual({ url: "https://files.example.test/signed", error: null });
    expect(sign).toHaveBeenCalledWith("a/b/c.pdf", 60, { download: "drawing.pdf" });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "This input was withdrawn" } });
    expect((await getHandoverInputUrl(ID)).url).toBeNull();
    expect(sign).toHaveBeenCalledTimes(1);
  });
  it("records receipt through the database", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await receiveHandoverInput(ID, "  ok  ")).toEqual({ error: null });
    expect(rpc).toHaveBeenCalledWith("proj_handover_receive_input", { p_input_id: ID, p_note: "ok" });
  });
});
