import { beforeEach, describe, expect, it, vi } from "vitest";

// Late leave payroll corrections: the three actions under "Leave pay differences". The database decides who may do each and checks every
// figure (packages/rls-tests/test/payroll_carried_corrections.rls.test.ts); this proves what is sent, and what the person is then told.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const redirects: string[] = [];
vi.mock("next/navigation", () => ({ redirect: (to: string) => { redirects.push(to); throw new Error(`REDIRECT ${to}`); } }));
const calls: { fn: string; args: Record<string, unknown> }[] = [];
let answer: { data?: unknown; error?: { message: string; hint?: string } | null } = { data: {}, error: null };
let findingRow: { data: unknown; error: unknown } | "throws" = { data: null, error: null };
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return answer; },
  from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => { calls.push({ fn: `read:${table}`, args: {} }); if (findingRow === "throws") throw new Error("down"); return findingRow; } }) }) }),
}) }));

import { confirmLeavePayFindingAsHr, resolveLeavePayFinding, withdrawCarriedCorrection } from "./leavePayFindings";

const F = "11111111-1111-4111-8111-111111111111";
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
beforeEach(() => { findingRow = { data: null, error: null }; calls.length = 0; redirects.length = 0; answer = { data: {}, error: null }; });

describe("resolveLeavePayFinding (Finance)", () => {
  it("a verified recovery: only what was typed is sent; the notice follows the database's answer (carried, waiting for HR, or settled)", async () => {
    const typed = { findingId: F, finding: "recover", reason: "Fictional: unpaid day paid", amount: "300", currency: "aed", authorisation: "Fictional consent", paymentConfirmed: "true" };
    answer = { data: { status: "settled", needs: null, carried: true }, error: null };
    await expect(resolveLeavePayFinding({ error: null }, form(typed))).rejects.toThrow("REDIRECT /approvals?updated=finding_carried");
    expect(calls).toEqual([{ fn: "leave_pay_finding_resolve", args: { p_finding_id: F, p_resolution: { finding: "recover", reason: "Fictional: unpaid day paid", amount: "300", currency: "AED", payment_confirmed: true, authorisation: "Fictional consent" } } }]);
    answer = { data: { status: "open", needs: "hr_classification", carried: false }, error: null };
    await expect(resolveLeavePayFinding({ error: null }, form(typed))).rejects.toThrow("REDIRECT /approvals?updated=finding_needs_hr");
  });

  it("payment is never assumed: without the tick no payment_confirmed is sent, and the database's refusal is shown in its own words", async () => {
    const message = "A pay difference for 2041-04 can be carried to the next payroll only after you have confirmed with whoever pays that the month was paid. Nothing was saved.";
    answer = { data: null, error: { message } };
    expect(await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "underpaid", reason: "Fictional", amount: "95", currency: "AED", authorisation: "" }))).toEqual({ error: message });
    expect(calls[0]!.args.p_resolution).toEqual({ finding: "underpaid", reason: "Fictional", amount: "95", currency: "AED" });
    expect(redirects).toEqual([]);
  });

  // CHANGED (row 97): release_as_approved is no longer a choice of this action (it released a run on Finance's word alone). It is refused here, nothing sent;
  // the way to send an approved run with an open difference is requestPayrollReleaseException, decided by a founder.
  it("no difference, settled on the run: a reason only, no figure; release_as_approved is no longer accepted and sends nothing", async () => {
    calls.length = 0;
    expect((await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "release_as_approved", reason: "Fictional reason" }))).error).toBe("Choose how this is settled.");
    expect(calls).toEqual([]);
    for (const [finding, data, notice] of [["no_difference", { status: "settled", needs: null, carried: false }, "finding_settled"], ["settled_on_run", { status: "settled", needs: null, carried: false }, "finding_settled"]] as const) {
      calls.length = 0; answer = { data, error: null };
      await expect(resolveLeavePayFinding({ error: null }, form({ findingId: F, finding, reason: "Fictional reason", amount: "999", currency: "AED", authorisation: "x" }))).rejects.toThrow(`REDIRECT /approvals?updated=${notice}`);
      expect(calls[0]!.args.p_resolution).toEqual({ finding, reason: "Fictional reason" }); // a figure typed for another choice is not sent
    }
  });

  it("no reason, or an unknown choice: stopped here, nothing sent", async () => {
    expect((await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "no_difference", reason: " " }))).error).toBe("Give the reason (at least 3 characters).");
    expect((await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "paid", reason: "Fictional" }))).error).toBe("Choose how this is settled.");
    expect(calls).toEqual([]);
  });

  it("a different settlement of a settled finding is told the first one stands; an internal error says only that nothing was changed", async () => {
    const message = "This finding for 2041-04 was already settled, differently from what was sent now. The first settlement stands and nothing was changed. Refresh to see it.";
    answer = { data: null, error: { message, hint: "finding_already_settled" } };
    expect(await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "no_difference", reason: "Fictional" }))).toEqual({ error: message });
    answer = { data: null, error: { message: "relation internal_x does not exist" } };
    expect(await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "no_difference", reason: "Fictional" }))).toEqual({ error: "Could not save this. Nothing was changed. Reload the page and try again." });
    expect(redirects).toEqual([]);
  });
});

describe("a stale repeat of a settled finding", () => {
  const dbWords = "This finding for 2041-04 was already settled, differently from what was sent now. The first settlement stands and nothing was changed. Refresh to see it.";
  beforeEach(() => { answer = { data: null, error: { message: dbWords, hint: "finding_already_settled" } }; });
  it("the same choice sent again is told it is already settled, with the next safe step, not that it was settled differently", async () => {
    findingRow = { data: { status: "settled", resolution: { finding: "no_difference", reason: "Fictional first reason" } }, error: null };
    const r = await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "no_difference", reason: "Fictional second reason" }));
    expect(r.error).toMatch(/already settled, with the same choice\. Nothing was changed.*Refresh/);
    expect(r.error).toContain("2041-04");
    expect(r.error).not.toMatch(/differently/);
    expect(redirects).toEqual([]);
  });
  it("a genuinely different decision keeps the database's own words", async () => {
    findingRow = { data: { status: "settled", resolution: { finding: "underpaid" } }, error: null };
    expect((await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "no_difference", reason: "Fictional" }))).error).toBe(dbWords);
  });
  it("an unreadable finding keeps the database's own words, and the read happens only for this refusal", async () => {
    findingRow = "throws";
    expect((await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "no_difference", reason: "Fictional" }))).error).toBe(dbWords);
    findingRow = { data: null, error: { message: "x" } };
    expect((await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "no_difference", reason: "Fictional" }))).error).toBe(dbWords);
    calls.length = 0; answer = { data: null, error: { message: "relation x" } };
    await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "no_difference", reason: "Fictional" }));
    expect(calls.map((c) => c.fn)).toEqual(["leave_pay_finding_resolve"]);
  });
});

describe("confirmLeavePayFindingAsHr (HR)", () => {
  it("confirm sends no figure of any kind; dispute needs a note before anything is sent", async () => {
    await expect(confirmLeavePayFindingAsHr({ error: null }, form({ findingId: F, decision: "confirmed", note: "" }))).rejects.toThrow("REDIRECT /approvals?updated=finding_hr_confirmed");
    expect(calls).toEqual([{ fn: "leave_pay_finding_hr_confirm", args: { p_finding_id: F, p_decision: "confirmed", p_note: null } }]);
    calls.length = 0;
    expect(await confirmLeavePayFindingAsHr({ error: null }, form({ findingId: F, decision: "disputed", note: " " }))).toEqual({ error: "Say what is not right about how this leave is recorded. Finance reads it." });
    expect(calls).toEqual([]);
    await expect(confirmLeavePayFindingAsHr({ error: null }, form({ findingId: F, decision: "disputed", note: "Fictional: recorded as the wrong type" }))).rejects.toThrow("REDIRECT /approvals?updated=finding_hr_disputed");
    expect(calls[0]!.args).toEqual({ p_finding_id: F, p_decision: "disputed", p_note: "Fictional: recorded as the wrong type" });
  });
  it("one person, both roles: each refusal reaches the person in the database's own words, with the next step, and nothing is reported as saved", async () => {
    const hrThenFinance = "You confirmed this leave as HR, so you cannot also settle its pay figure as Finance. Another Finance person of your company does that: it stays in their list. Nothing was changed.";
    const ownAgreement = "The HR agreement on this leave is yours, so you cannot also verify its pay figure as Finance. Another Finance person of your company does that: it stays in their list. Nothing was changed.";
    for (const message of [hrThenFinance, ownAgreement]) {
      answer = { data: null, error: { message, hint: "same_person_hr_and_finance" } };
      expect(await resolveLeavePayFinding({ error: null }, form({ findingId: F, finding: "underpaid", reason: "Fictional", amount: "95", currency: "AED", authorisation: "", paymentConfirmed: "true" }))).toEqual({ error: message });
    }
    const financeThenHr = "You proposed or verified this pay figure as Finance, so you cannot also confirm the leave as HR. It stays in the list of another HR Admin of your company. Nothing was changed.";
    answer = { data: null, error: { message: financeThenHr, hint: "same_person_hr_and_finance" } };
    expect(await confirmLeavePayFindingAsHr({ error: null }, form({ findingId: F, decision: "confirmed", note: "" }))).toEqual({ error: financeThenHr });
  });
  it("the Finance recorder, or the employee, is refused in the database's own words", async () => {
    for (const message of ["You recorded this pay finding as Finance, so another HR Admin must confirm the leave.", "You cannot confirm the classification of your own leave. Another HR Admin of your company must do it."]) {
      answer = { data: null, error: { message } };
      expect(await confirmLeavePayFindingAsHr({ error: null }, form({ findingId: F, decision: "confirmed", note: "" }))).toEqual({ error: message });
    }
  });
});

describe("withdrawCarriedCorrection (Finance)", () => {
  it("needs a reason; says what happened to the run it was on; an approved run's refusal is passed on", async () => {
    expect(await withdrawCarriedCorrection({ error: null }, form({ adjustmentId: F, reason: "" }))).toEqual({ error: "Give the reason for withdrawing this pay difference." });
    expect(calls).toEqual([]);
    answer = { data: "withdrawn_from_draft", error: null };
    await expect(withdrawCarriedCorrection({ error: null }, form({ adjustmentId: F, reason: "Fictional: wrong day" }))).rejects.toThrow("REDIRECT /approvals?updated=correction_withdrawn");
    expect(calls).toEqual([{ fn: "leave_payroll_adjustment_withdraw", args: { p_id: F, p_reason: "Fictional: wrong day" } }]);
    answer = { data: "withdrawn_return_run", error: null };
    await expect(withdrawCarriedCorrection({ error: null }, form({ adjustmentId: F, reason: "Fictional: wrong day" }))).rejects.toThrow("REDIRECT /approvals?updated=correction_withdrawn_return");
    const message = "This pay difference is on a payroll run that is already approved, so it cannot be withdrawn: approved and sent payroll is never changed here. If the figure is wrong, record the correction on the next payroll as a line entered by hand with its reason. Nothing was changed.";
    answer = { data: null, error: { message } };
    expect(await withdrawCarriedCorrection({ error: null }, form({ adjustmentId: F, reason: "Fictional: wrong day" }))).toEqual({ error: message });
    answer = { data: null, error: { message: "Not allowed" } };
    expect(await withdrawCarriedCorrection({ error: null }, form({ adjustmentId: F, reason: "Fictional: wrong day" }))).toEqual({ error: "Could not withdraw this. Nothing was changed. Reload the page and try again." });
  });
});
