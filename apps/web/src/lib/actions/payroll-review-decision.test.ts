import { beforeEach, describe, expect, it, vi } from "vitest";

// recordPayrollReviewDecision: validates what was typed, hands it back when refused, sends one call, and never reports a guess.
const state = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[], answer: { data: "recorded" as unknown, error: null as null | { code?: string; message: string } }, throws: false }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("./approvals", () => ({ resolveInitialApprover: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc: async (_name: string, args: Record<string, unknown>) => { state.calls.push(args); if (state.throws) throw new Error("network"); return state.answer; } }),
}));

import { recordPayrollReviewDecision } from "./payroll";

const RUN = "11111111-1111-4111-8111-111111111111";
const EMP = "22222222-2222-4222-8222-222222222222";
const form = (over: Record<string, string> = {}) => { const f = new FormData(); for (const [k, v] of Object.entries({ runId: RUN, employeeId: EMP, decision: "pay_amount", amount: "1900.50", reason: "Fictional: agreed part month", ...over })) f.set(k, v); return f; };

beforeEach(() => { state.calls = []; state.answer = { data: "recorded", error: null }; state.throws = false; });

describe("recordPayrollReviewDecision", () => {
  it("sends the amount and the reason once; a repeat answered 'already' is a success too", async () => {
    expect(await recordPayrollReviewDecision({ error: null }, form())).toEqual({ error: null, saved: true });
    expect(state.calls).toEqual([{ p_run_id: RUN, p_employee_id: EMP, p_decision: "pay_amount", p_amount: 1900.5, p_reason: "Fictional: agreed part month" }]);
    state.answer = { data: "already", error: null };
    expect(await recordPayrollReviewDecision({ error: null }, form())).toEqual({ error: null, saved: true });
  });

  it("'no salary line' sends no amount", async () => {
    await recordPayrollReviewDecision({ error: null }, form({ decision: "no_salary_line", amount: "" }));
    expect(state.calls[0]).toMatchObject({ p_decision: "no_salary_line", p_amount: null });
  });

  it("refuses a missing reason, a missing choice and a bad amount before any call, and hands back what was typed", async () => {
    const refused: Record<string, string>[] = [{ reason: " " }, { decision: "" }, { amount: "0" }, { amount: "abc" }, { amount: "" }];
    for (const over of refused) {
      const res = await recordPayrollReviewDecision({ error: null }, form(over));
      expect(res.error, JSON.stringify(over)).toBeTruthy();
      expect(res.values).toEqual({ decision: over.decision ?? "pay_amount", amount: over.amount ?? "1900.50", reason: over.reason ?? "Fictional: agreed part month" });
    }
    expect(state.calls).toEqual([]);
  });

  it("shows the database's refusal in plain words and keeps the typed values; 'own pay' is said as such", async () => {
    state.answer = { data: null, error: { code: "42501", message: "You cannot decide your own pay on a payroll run. Another authorised Finance person for this company must record this decision." } };
    let res = await recordPayrollReviewDecision({ error: null }, form());
    expect(res.error).toBe("You cannot decide your own pay on a payroll run. Another authorised Finance person for this company must record this decision. Nothing was changed.");
    expect(res.values?.amount).toBe("1900.50");
    state.answer = { data: null, error: { code: "42501", message: "Not allowed" } };
    res = await recordPayrollReviewDecision({ error: null }, form());
    expect(res.error).toMatch(/do not have access/);
  });

  it("no answer: it does not claim success or failure, and asks the person to look before trying again", async () => {
    state.throws = true;
    const res = await recordPayrollReviewDecision({ error: null }, form());
    expect(res.saved).toBeUndefined();
    expect(res.error).toMatch(/could not be confirmed/);
  });
});
