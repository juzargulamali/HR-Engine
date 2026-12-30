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
  it("writes what is on screen to the draft the key found, then sends that version", async () => {
    rpc.mockResolvedValueOnce(ok({ claim_id: CLAIM, version: 1, stage: "draft", replayed: true }))
      .mockResolvedValueOnce(ok({ claim_id: CLAIM, version: 2, stage: "draft", replayed: false }))
      .mockResolvedValueOnce(ok({ stage: "waiting_confirmation" }));
    expect((await saveExpense(input)).stage).toBe("waiting_confirmation");
    const calls = rpc.mock.calls as [string, Record<string, never>][];
    expect(calls.map((c) => c[0])).toEqual(["expense_save", "expense_save", "expense_submit"]);
    expect(calls[1]![1].p).toMatchObject({ claim_id: CLAIM, version: 1, amount: 25 });
    expect(calls[2]![1]).toMatchObject({ p_claim: CLAIM, p_version: 2 });
  });
  it("leaves an expense that was already sent as it is", async () => {
    rpc.mockResolvedValueOnce(ok({ claim_id: CLAIM, version: 1, stage: "waiting_finance", replayed: true }));
    expect((await saveExpense(input)).stage).toBe("waiting_finance");
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("says the save is unknown only when the database did not answer", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "" } });
    expect((await saveExpense(input)).uncertain).toBe(true);
    rpc.mockResolvedValueOnce({ data: null, error: { message: "Choose who paid.", code: "22023" } });
    expect((await saveExpense(input)).uncertain).toBe(false);
  });
});
