import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
const createUser = vi.fn(); const deleteUser = vi.fn(); const updateUserById = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ auth: { admin: { createUser, deleteUser, updateUserById } } }) }));

import { createDisplayAccount, revokeDisplayAccount } from "./operationsTv";

const CO = "11111111-1111-4111-8111-111111111111";
const U = "22222222-2222-4222-8222-222222222222";
const D = "33333333-3333-4333-8333-333333333333";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const form = { companyId: CO, label: "Office TV", email: " Office.TV@Example.AE ", officeTz: "Asia/Dubai" };

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: [], error: null });
  createUser.mockReset().mockResolvedValue({ data: { user: { id: U } }, error: null });
  deleteUser.mockReset().mockResolvedValue({ error: null });
  updateUserById.mockReset().mockResolvedValue({ error: null });
});

describe("createDisplayAccount", () => {
  it("checks the caller's access first, creates a flagged account with a generated password, registers it for the company, and returns the password once", async () => {
    const r = await createDisplayAccount({ error: null }, fd(form));
    expect(r.error).toBeNull();
    expect(rpc.mock.calls[0]).toEqual(["ops_tv_list_displays", { p_company_id: CO }]);
    const arg = createUser.mock.calls[0]![0];
    expect(arg).toMatchObject({ email: "office.tv@example.ae", email_confirm: true, app_metadata: { ops_tv: true }, user_metadata: { full_name: "Office board: Office TV" } });
    expect(arg.password.length).toBeGreaterThanOrEqual(24);
    expect(rpc).toHaveBeenLastCalledWith("ops_tv_register_display", { p_user_id: U, p_company_id: CO, p_label: "Office TV", p_office_tz: "Asia/Dubai" });
    expect(r.created).toEqual({ email: "office.tv@example.ae", password: arg.password, label: "Office TV" });
    expect(deleteUser).not.toHaveBeenCalled();
  });
  it("creates nothing for someone who is not this company's Operations Manager", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "not allowed" } });
    const r = await createDisplayAccount({ error: null }, fd(form));
    expect(r.error).toMatch(/Operations Manager/); expect(createUser).not.toHaveBeenCalled(); expect(r.created).toBeUndefined();
  });
  it("rejects a bad e-mail, an empty name and an unknown zone before touching anything", async () => {
    for (const bad of [{ email: "nope" }, { label: "  " }, { officeTz: "Mars/Base" }]) {
      const r = await createDisplayAccount({ error: null }, fd({ ...form, ...bad }));
      expect(r.error).toBeTruthy();
    }
    expect(rpc).not.toHaveBeenCalled(); expect(createUser).not.toHaveBeenCalled();
  });
  it("deletes the new sign-in again when registering fails, so no orphan account is left", async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: { code: "42883", message: "function does not exist" } });
    const r = await createDisplayAccount({ error: null }, fd(form));
    expect(deleteUser).toHaveBeenCalledWith(U);
    expect(r.error).toMatch(/not installed/); expect(r.warning ?? null).toBeNull(); expect(r.created).toBeUndefined();
  });
  it("tells the operator to remove the account by hand when even the clean-up fails", async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    deleteUser.mockResolvedValue({ error: { message: "nope" } });
    const r = await createDisplayAccount({ error: null }, fd(form));
    expect(r.error).toBeTruthy(); expect(r.warning).toMatch(/Supabase dashboard/);
  });
  it("does not echo the Auth service's own message and never creates a registry row when sign-in creation fails", async () => {
    createUser.mockResolvedValue({ data: { user: null }, error: { message: "secret internal detail" } });
    const r = await createDisplayAccount({ error: null }, fd(form));
    expect(r.error).not.toMatch(/secret internal/); expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("revokeDisplayAccount", () => {
  // An inert stand-in for the Auth Admin service: every account starts unblocked, and the only way one changes is a call the action makes. No real Auth service is ever called.
  const STAFF = "44444444-4444-4444-8444-444444444444"; // a member of staff
  const OTHER_DISPLAY = "55555555-5555-4555-8555-555555555555"; // another company's display
  let accounts: Record<string, { banned: boolean }>;
  beforeEach(() => {
    accounts = { [U]: { banned: false }, [STAFF]: { banned: false }, [OTHER_DISPLAY]: { banned: false } };
    updateUserById.mockImplementation(async (id: string, attrs: { ban_duration?: string }) => { if (!accounts[id]) return { error: { message: "user not found" } }; if (attrs.ban_duration) accounts[id]!.banned = true; return { error: null }; });
    rpc.mockResolvedValue({ data: U, error: null }); // what ops_tv_revoke_display returns: the account registered for this display
  });
  const untouched = () => { expect(updateUserById).not.toHaveBeenCalled(); expect(Object.values(accounts).every((a) => !a.banned)).toBe(true); };

  it("revokes in the database first, then blocks the account the DATABASE named", async () => {
    const order: string[] = [];
    rpc.mockImplementation(async (fn: string) => { order.push(fn); return { data: U, error: null }; });
    const ban = updateUserById.getMockImplementation()!;
    updateUserById.mockImplementation(async (...a: Parameters<typeof ban>) => { order.push("ban"); return ban(...a); });
    const r = await revokeDisplayAccount({ error: null }, fd({ displayId: D }));
    expect(r).toEqual({ error: null }); expect(order).toEqual(["ops_tv_revoke_display", "ban"]);
    expect(rpc).toHaveBeenCalledWith("ops_tv_revoke_display", { p_display_id: D });
    expect(updateUserById).toHaveBeenCalledTimes(1); expect(updateUserById).toHaveBeenCalledWith(U, { ban_duration: "876600h" });
    expect(accounts).toEqual({ [U]: { banned: true }, [STAFF]: { banned: false }, [OTHER_DISPLAY]: { banned: false } });
  });
  it("ignores an account id sent with the form: a changed request cannot switch off a member of staff or another display", async () => {
    for (const forged of [STAFF, OTHER_DISPLAY]) {
      const r = await revokeDisplayAccount({ error: null }, fd({ displayId: D, userId: forged, user_id: forged, p_user_id: forged }));
      expect(r).toEqual({ error: null });
    }
    expect(updateUserById.mock.calls.map((c) => c[0])).toEqual([U, U]);
    expect(accounts[STAFF]).toEqual({ banned: false }); expect(accounts[OTHER_DISPLAY]).toEqual({ banned: false }); expect(accounts[U]).toEqual({ banned: true });
  });
  it("touches no account when the database refuses (not this company's Operations Manager, unknown display, any other error), whatever the form says", async () => {
    for (const error of [{ code: "42501", message: "not allowed" }, { code: "P0002", message: "Display not found" }, { code: "P0001", message: "display already revoked" }, { code: "57014", message: "timeout" }]) {
      rpc.mockResolvedValueOnce({ data: U, error }); // even if a body came with the error, it is not trusted
      const r = await revokeDisplayAccount({ error: null }, fd({ displayId: D, userId: STAFF }));
      expect(r.error).toBeTruthy();
    }
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "x" } });
    expect((await revokeDisplayAccount({ error: null }, fd({ displayId: D }))).error).toMatch(/Operations Manager/);
    untouched();
  });
  it("touches no account when the answer does not name exactly one account, or the call fails outright, and says the sign-in is not blocked", async () => {
    for (const data of [null, undefined, "", "not-an-id", [], [U], { user_id: U }, `${U},${STAFF}`, 7, true]) {
      rpc.mockResolvedValueOnce({ data, error: null });
      const r = await revokeDisplayAccount({ error: null }, fd({ displayId: D, userId: STAFF }));
      expect(r.error).toBeNull(); expect(r.warning).toMatch(/could not be blocked/);
    }
    rpc.mockRejectedValueOnce(new Error("network"));
    const lost = await revokeDisplayAccount({ error: null }, fd({ displayId: D, userId: STAFF }));
    expect(lost.error).toMatch(/Couldn’t revoke/); expect(lost.warning).toBeUndefined();
    untouched();
  });
  it("reports a failed block as a warning, the display being revoked already, and pressing Revoke again re-blocks the same verified account", async () => {
    updateUserById.mockResolvedValueOnce({ error: { message: "x" } });
    const r = await revokeDisplayAccount({ error: null }, fd({ displayId: D }));
    expect(r.error).toBeNull(); expect(r.warning).toMatch(/revoked/); expect(accounts[U]).toEqual({ banned: false });
    const again = await revokeDisplayAccount({ error: null }, fd({ displayId: D })); // the database function is idempotent: it answers the same account for a display already revoked
    expect(again).toEqual({ error: null }); expect(updateUserById).toHaveBeenCalledTimes(2); expect(updateUserById.mock.calls.every((c) => c[0] === U)).toBe(true);
    expect(accounts).toEqual({ [U]: { banned: true }, [STAFF]: { banned: false }, [OTHER_DISPLAY]: { banned: false } });
    updateUserById.mockRejectedValueOnce(new Error("auth down"));
    expect((await revokeDisplayAccount({ error: null }, fd({ displayId: D }))).warning).toMatch(/could not be blocked/);
  });
  it("rejects a display id that is not an id before touching anything", async () => {
    const r = await revokeDisplayAccount({ error: null }, fd({ displayId: "x", userId: U }));
    expect(r.error).toBeTruthy(); expect(rpc).not.toHaveBeenCalled(); untouched();
  });
});
