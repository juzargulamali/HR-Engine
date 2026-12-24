import { beforeEach, describe, expect, it, vi } from "vitest";

// HR Batch 1 remaining corrections (Q11, Q12): the action behind "Agree" / "Decline" on a second review of a leave request.
// The database decides who may do it (packages/rls-tests/test/hr_leave_second_review.rls.test.ts); this proves what is sent and said.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// Leave QA: a saved decision ends in the page's own notice (a redirect), because the decided review leaves the list.
const redirects: string[] = [];
vi.mock("next/navigation", () => ({ redirect: (to: string) => { redirects.push(to); throw new Error(`REDIRECT ${to}`); } }));
const calls: { fn: string; args: Record<string, unknown> }[] = [];
let answer: { data?: unknown; error?: { message: string; hint?: string } | null } = { data: {}, error: null };
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return answer; } }) }));

import { decideLeaveSecondReview } from "./leaveHr";

const R = "11111111-1111-4111-8111-111111111111";
// CHANGED (payroll and late leave, Q12): every decision carries the key of what the reviewer was shown.
const KEY = "0123456789abcdef0123456789abcdef";
const form = (o: Record<string, string>, key: string | null = KEY) => { const f = new FormData(); if (key !== null) f.set("basisKey", key); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
beforeEach(() => { calls.length = 0; redirects.length = 0; answer = { data: {}, error: null }; });

describe("decideLeaveSecondReview", () => {
  it("agree: one database call for that request and kind; says the reviewer still decides", async () => {
    await expect(decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "probation", decision: "agreed", note: "" }))).rejects.toThrow("REDIRECT /approvals?updated=review_agreed");
    expect(redirects).toEqual(["/approvals?updated=review_agreed"]);
    expect(calls).toEqual([{ fn: "leave_decide_request_review", args: { p_request_id: R, p_kind: "probation", p_decision: "agreed", p_note: "", p_basis_key: KEY, p_reconciliation: null } }]);
  });

  it("decline needs a reason before anything is sent, and is never worded as a rejection", async () => {
    expect(await decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "closed_period", decision: "declined", note: "  " }))).toEqual({ error: "Give a reason for declining. Then tell the employee the reason yourself, in private." });
    expect(calls).toEqual([]);
    expect(redirects).toEqual([]);
    await expect(decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "closed_period", decision: "declined", note: "Fictional reason" }))).rejects.toThrow("REDIRECT /approvals?updated=review_declined");
    expect(calls).toHaveLength(1);
  });

  it("an unknown kind or decision is stopped here; nothing is sent", async () => {
    for (const bad of [{ kind: "anything", decision: "agreed" }, { kind: "probation", decision: "approved" }]) {
      expect((await decideLeaveSecondReview({ error: null }, form({ requestId: R, note: "", ...bad }))).error).toBeTruthy();
    }
    expect(calls).toEqual([]);
  });

  it("a refusal written for staff is passed on in its own words; anything else says only that nothing was changed", async () => {
    for (const message of ["This review could not be found, or it is not yours to decide.", "You cannot decide a review of your own leave request. Ask another HR Admin of your company.",
      "This review has already been decided (agreed). A decision cannot be changed.", "A half-day in Poland cannot be agreed yet: leave there is counted by scheduled hours and the app has no validated hours for this person. The request is kept. Decline it with a reason so the employee can send whole days, or leave it waiting. Nothing was saved."]) {
      answer = { data: null, error: { message } };
      expect(await decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "pl_part_day", decision: "agreed", note: "" }))).toEqual({ error: message, stale: false });
    }
    answer = { data: null, error: { message: "relation internal_x does not exist" } };
    expect(await decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "probation", decision: "agreed", note: "" }))).toEqual({ error: "Could not save your decision on this review. Nothing was changed. Try again.", stale: false });
  });

  // Payroll and late leave (Q12): the decision is bound to the months and payroll facts on screen.
  describe("bound to what was shown", () => {
    const STALE = "Payroll changed. Review the updated months before deciding. Nothing was saved.";
    it("the SAME inputs with two different keys are two different requests: March shown, then March and April shown", async () => {
      const march = "0123456789abcdef0123456789abcdef"; const both = "fedcba9876543210fedcba9876543210";
      await expect(decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "closed_period", decision: "agreed", note: "" }, march))).rejects.toThrow("REDIRECT");
      await expect(decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "closed_period", decision: "agreed", note: "" }, both))).rejects.toThrow("REDIRECT");
      expect(calls.map((c) => c.args.p_basis_key)).toEqual([march, both]);
    });
    it.each([["no key at all (an old page)", null], ["an empty key", ""], ["something that is not a key", "2031-03"], ["an injected value", "x'; select 1; --"]])("%s: nothing is sent and nothing is decided", async (_n, key) => {
      expect(await decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "closed_period", decision: "agreed", note: "" }, key))).toEqual({ error: STALE, stale: true });
      expect(await decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "probation", decision: "declined", note: "Fictional" }, key))).toEqual({ error: "This request changed after you opened it. Review it again before deciding. Nothing was saved.", stale: true });
      expect(calls).toEqual([]);
      expect(redirects).toEqual([]);
    });
    it.each([["review_basis_changed", STALE], ["review_already_decided", "This review has already been decided (agreed). A decision cannot be changed. Refresh to see what is still waiting."]])("the database refuses (%s): its sentence is shown once, a refresh is offered, no notice of success", async (hint, message) => {
      answer = { data: null, error: { message, hint } };
      expect(await decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "closed_period", decision: "agreed", note: "" }))).toEqual({ error: message, stale: true });
      expect(calls).toHaveLength(1); // never resent with another key
      expect(redirects).toEqual([]);
    });
    it("a genuine retry (the database answers the original result) lands on the same one notice", async () => {
      answer = { data: { status: "agreed", replayed: true, months: ["2031-03"] }, error: null };
      await expect(decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "closed_period", decision: "agreed", note: "" }))).rejects.toThrow("REDIRECT /approvals?updated=review_agreed");
      expect(redirects).toEqual(["/approvals?updated=review_agreed"]);
    });
    it("a month already sent: only the form's own statement travels, per month, and only with Agree on a closed period", async () => {
      const fields = { requestId: R, kind: "closed_period", note: "", "rec.2031-03.finding": "underpaid", "rec.2031-03.payment_confirmed": "true", "rec.2031-03.amount": " 250.00 ", "rec.2031-03.currency": "AED", "rec.2031-03.reason": "Fictional: two days were unpaid",
        "rec.2031-04.finding": "no_difference", "rec.2031-05.amount": "99", "rec.bad.finding": "recover", "rec.2031-03.eligible": "true", "employee_id": "someone-else" };
      await expect(decideLeaveSecondReview({ error: null }, form({ ...fields, decision: "agreed" }))).rejects.toThrow("REDIRECT");
      expect(calls[0]!.args.p_reconciliation).toEqual({
        "2031-03": { finding: "underpaid", payment_confirmed: true, amount: "250.00", currency: "AED", reason: "Fictional: two days were unpaid" },
        "2031-04": { finding: "no_difference" },
      }); // a month with no finding, an unknown field and a malformed month are dropped; nothing else from the form is sent
      expect(Object.keys(calls[0]!.args)).toEqual(["p_request_id", "p_kind", "p_decision", "p_note", "p_basis_key", "p_reconciliation"]);
      calls.length = 0;
      await expect(decideLeaveSecondReview({ error: null }, form({ ...fields, decision: "declined", note: "Fictional reason" }))).rejects.toThrow("REDIRECT");
      expect(calls[0]!.args.p_reconciliation).toBeNull(); // a decline carries no figure
      calls.length = 0;
      await expect(decideLeaveSecondReview({ error: null }, form({ ...fields, kind: "probation", decision: "agreed" }))).rejects.toThrow("REDIRECT");
      expect(calls[0]!.args.p_reconciliation).toBeNull(); // nor does an HR review
    });
    it("the refusals written for the reviewer about a sent month are passed on as written", async () => {
      for (const message of ["Payroll for 2031-03 was already sent. Say what you found for that month: no pay difference, to reconcile outside the app, underpaid, or to recover. Nothing was saved.",
        'A pay difference for 2031-03 can be carried to the next payroll only after you have confirmed with whoever pays that the month was paid. Until then choose "to reconcile outside the app". Nothing was saved.',
        'HR has not yet agreed to this request. A pay difference can be carried only after HR has confirmed the leave. Agree with "to reconcile outside the app", or wait for HR. Nothing was saved.']) {
        answer = { data: null, error: { message } };
        expect(await decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "closed_period", decision: "agreed", note: "" }))).toEqual({ error: message, stale: false });
      }
    });
  });

  // Late leave payroll corrections: the notice says what the database recorded, and a changed statement is never a successful repeat.
  describe("what Finance is told after agreeing", () => {
    const agree = (rec: Record<string, string>) => decideLeaveSecondReview({ error: null }, form({ requestId: R, kind: "closed_period", decision: "agreed", note: "", ...rec }));
    it("a statement for a month not sent is passed on as typed; the notice follows the stored result", async () => {
      answer = { data: { status: "agreed", carried: 0, needs_hr_classification: false, held_months: ["2031-03"] }, error: null };
      await expect(agree({ "rec.2031-03.finding": "difference", "rec.2031-03.reason": "Fictional: a day is missing" })).rejects.toThrow("REDIRECT /approvals?updated=review_agreed_held");
      expect(calls[0]!.args.p_reconciliation).toEqual({ "2031-03": { finding: "difference", reason: "Fictional: a day is missing" } });
      answer = { data: { status: "agreed", carried: 0, needs_hr_classification: true, held_months: [] }, error: null };
      await expect(agree({ "rec.2031-03.finding": "underpaid" })).rejects.toThrow("REDIRECT /approvals?updated=review_agreed_needs_hr");
      answer = { data: { status: "agreed", carried: 1, needs_hr_classification: false, held_months: [] }, error: null };
      await expect(agree({ "rec.2031-03.finding": "underpaid" })).rejects.toThrow("REDIRECT /approvals?updated=review_agreed_carried");
      answer = { data: { status: "agreed", carried: 0, needs_hr_classification: false, held_months: [], replayed: true }, error: null };
      await expect(agree({ "rec.2031-03.finding": "unchanged" })).rejects.toThrow("REDIRECT /approvals?updated=review_agreed");
    });
    it("the same key with another amount or finding is NOT reported as saved: the first decision stands, in the database's words, and no notice of success is shown", async () => {
      const message = "This review was already decided, with different payroll details from the ones sent now. Your first decision stands and nothing was changed. Refresh to see it; a changed figure is settled under \"Leave pay differences\".";
      answer = { data: null, error: { message, hint: "review_already_decided" } };
      expect(await agree({ "rec.2031-03.finding": "recover", "rec.2031-03.amount": "900" })).toEqual({ error: message, stale: true });
      expect(redirects).toEqual([]);
    });
    it("the author of the HR agreement stating the figure as Finance is refused in the database's words; nothing is reported as saved", async () => {
      const message = "You agreed to this leave as HR, so you cannot also state its pay figure as Finance. Another Finance person of your company decides this review: it stays in their list. Nothing was saved.";
      answer = { data: null, error: { message, hint: "same_person_hr_and_finance" } };
      expect(await agree({ "rec.2031-03.finding": "recover", "rec.2031-03.amount": "300" })).toMatchObject({ error: message });
      expect(redirects).toEqual([]);
    });
    it("an unsent month with nothing said is refused by the database and the words reach the reviewer", async () => {
      const message = "Payroll for 2031-03 has not been sent. Say what this leave means for that run: its figures are unchanged, there is a known difference, or you cannot tell yet. Nothing was saved.";
      answer = { data: null, error: { message } };
      expect(await agree({})).toEqual({ error: message, stale: false });
      expect(redirects).toEqual([]);
    });
  });
});
