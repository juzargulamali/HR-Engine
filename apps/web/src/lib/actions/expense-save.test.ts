import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/expenses/data", () => ({ expenseRpc: (_s: unknown, fn: string, args: unknown) => rpc(fn, args) }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/hr-upload-server", () => ({ evidenceOf: vi.fn(), readBackHrUpload: vi.fn(), removeHrFile: vi.fn(), signHrUpload: vi.fn() }));

import { saveExpense } from "./expenses";

const CLAIM = "33333333-3333-4333-8333-333333333333";
const input = { clientKey: "k1", employeeId: "11111111-1111-4111-8111-111111111111", kind: "internal" as const, expenseDate: "2026-12-12", amount: 25, currency: "AED", purpose: "Fictional", category: "travel", paidBy: "employee" as const };
const ok = (data: unknown) => ({ data, error: null });
beforeEach(() => rpc.mockReset());

describe("saveExpense after a lost answer", () => {
  const found = (stage: string, same: boolean) => ok({ claim_id: CLAIM, version: 4, stage, replayed: true, same, saved: { amount: 55, currency: "AED", expense_date: "2026-12-12", purpose: "Fictional changed" } });
  it("sends the stored draft only when it is exactly what is on screen", async () => {
    rpc.mockResolvedValueOnce(found("draft", true)).mockResolvedValueOnce(ok({ stage: "waiting_finance" }));
    expect((await saveExpense(input)).stage).toBe("waiting_finance");
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(["expense_save", "expense_submit"]);
  });
  it("writes and sends nothing when the stored draft differs, and adopts neither its id nor its version", async () => {
    rpc.mockResolvedValueOnce(found("draft", false));
    const out = await saveExpense(input);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ claimId: null, version: null, conflict: CLAIM });
    expect(out.error).toContain("AED 55");
  });
  it("never sends a returned expense again by itself, even when nothing differs", async () => {
    rpc.mockResolvedValueOnce(found("returned", true));
    const out = await saveExpense(input);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ claimId: null, conflict: CLAIM });
    expect(out.error).toContain("returned");
  });
  it("reports a completed send as what it is, and says so when the screen differs", async () => {
    rpc.mockResolvedValueOnce(found("waiting_finance", true));
    expect(await saveExpense(input)).toMatchObject({ error: null, stage: "waiting_finance", claimId: CLAIM });
    rpc.mockResolvedValueOnce(found("waiting_finance", false));
    expect((await saveExpense(input)).error).toContain("already sent with different details");
  });
  it("points to the current version when an edit is out of date", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "This expense was returned after you opened it.", code: "P0001" } });
    expect(await saveExpense({ ...input, claimId: CLAIM, version: 1 })).toMatchObject({ conflict: CLAIM, uncertain: false });
  });
  it("says the save is unknown only when the database did not answer", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "" } });
    expect((await saveExpense(input)).uncertain).toBe(true);
    rpc.mockResolvedValueOnce({ data: null, error: { message: "Choose who paid.", code: "22023" } });
    expect((await saveExpense(input)).uncertain).toBe(false);
  });
});
