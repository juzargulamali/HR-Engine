import { describe, expect, it } from "vitest";
import { parsePayrollRunState, parsePayrollRunsToDecide, payrollStageWords, payrollTotalsText } from "./run-state";

// Payroll roles (row 96 block B10): the page shows where a run stands from what the database says. Fictional data only.
const viewer = { is_hr: false, is_finance: true, is_executive: false, can_prepare: false, can_submit: false, can_record_review: true, can_decide: true, can_approve: true, approve_blocked_because: null, alternates: null, can_replace: false, can_export: false, can_mark_sent: false };
const state = (over: Record<string, unknown> = {}) => ({
  run_id: "r1", status: "submitted", stage: "finance", version: "abc", period_year: 2041, period_month: 6, company_id: "c1", company: "Fictional Alder LLC",
  prepared_by: "Fictional Hr", prepared_at: "2041-07-01T08:00:00Z", submitted_by: "Fictional Hr", submitted_at: "2041-07-01T09:00:00Z", finance_checked_by: null, finance_checked_at: null, changed_since_finance_check: false,
  authorised_by: null, authorised_at: null, sent_by: null, sent_at: null, lines_checked_at: "2041-07-01T08:30:00Z", open_review_cases: 0, leave_reviews_waiting: 0, changed_cases: 0, material_changes: 0,
  totals: [{ currency: "AED", total: 12500, lines: 3, people: 2 }, { currency: "PLN", total: 800.5, lines: 1, people: 1 }], history: [], next_people: ["Fictional Finance"], replaces_run_id: null, replaced_by_run_id: null, viewer, ...over,
});

describe("parsePayrollRunState", () => {
  it("reads a full answer, and keeps what the reader may do exactly as the database said", () => {
    const s = parsePayrollRunState(state())!;
    expect(s).toMatchObject({ run_id: "r1", stage: "finance", version: "abc", next_people: ["Fictional Finance"], viewer: { is_finance: true, can_decide: true, can_mark_sent: false } });
    expect(s.totals).toEqual([{ currency: "AED", total: 12500, lines: 3, people: 2 }, { currency: "PLN", total: 800.5, lines: 1, people: 1 }]);
  });

  it.each([
    ["nothing", null], ["a list", []], ["text", "ok"], ["no viewer", state({ viewer: undefined })], ["a permission that is not yes or no", state({ viewer: { ...viewer, can_approve: "yes" } })],
    ["a missing permission", state({ viewer: { ...viewer, can_mark_sent: undefined } })], ["no stage", state({ stage: null })], ["a count that is text", state({ open_review_cases: "0" })],
    ["a total that is text", state({ totals: [{ currency: "AED", total: "12500", lines: 3, people: 2 }] })], ["totals that are not a list", state({ totals: null })], ["a decision with no step", state({ history: [{ decision: "approved" }] })],
  ])("%s is 'could not load' (null), never an empty or permissive state", (_name, value) => {
    expect(parsePayrollRunState(value)).toBeNull();
  });

  it("the Approvals list fails as a whole when one run cannot be read (never a shorter list)", () => {
    expect(parsePayrollRunsToDecide([state(), state({ run_id: "r2" })])).toHaveLength(2);
    expect(parsePayrollRunsToDecide([])).toEqual([]);
    expect(parsePayrollRunsToDecide([state(), { run_id: "r2" }])).toBeNull();
    expect(parsePayrollRunsToDecide({ runs: [] })).toBeNull();
  });
});

describe("payrollStageWords: who has the run and what happens next", () => {
  const words = (over: Record<string, unknown>) => payrollStageWords(parsePayrollRunState(state(over))!);
  it("names the people the database says can act, and says so when nobody can", () => {
    expect(words({ stage: "draft", status: "draft" })).toMatchObject({ owner: "With HR (draft)", next: expect.stringContaining("Finance check: Fictional Finance.") });
    expect(words({ stage: "finance" }).next).toMatch(/One Finance person checks the figures and forwards the run.*Can check it: Fictional Finance\./);
    expect(words({ stage: "finance", next_people: [] }).next).toMatch(/^Nobody eligible is available for the Finance check.*System Administrator/);
    expect(words({ stage: "executive", status: "pending_approval", next_people: ["Fictional Ceo", "Fictional Cto"] })).toEqual({ owner: "With the CEO or CTO", next: "Either gives the one final approval, or returns the run with a reason. The first decision is the decision. Can decide: Fictional Ceo, Fictional Cto." });
    expect(words({ stage: "executive", next_people: [] }).next).toMatch(/^Nobody eligible is available for the final approval.*System Administrator/);
  });
  it("approved is not paid, sent is not paid, a returned run pays nothing", () => {
    expect(words({ stage: "approved", status: "approved" }).next).toMatch(/Approved is not paid\.$/);
    expect(words({ stage: "sent", status: "approved" }).next).toMatch(/Sent is not paid: the app holds no payment confirmation\.$/);
    expect(words({ stage: "rejected", status: "rejected" }).next).toMatch(/pays nothing\. HR prepares the period again with a replacement run\.$/);
    expect(words({ stage: "rejected", status: "rejected", replaced_by_run_id: "r9" }).next).toMatch(/has been replaced/);
    expect(words({ stage: "unrouted" }).owner).toBe("With HR (submitted, not yet with Finance)");
    expect(words({ stage: "needs_administrator" }).owner).toBe("Needs the administrator");
  });
  it("more than three people are counted, not listed", () => {
    expect(words({ stage: "finance", next_people: ["A One", "B Two", "C Three", "D Four", "E Five"] }).next).toContain("Can check it: A One, B Two, C Three and 2 more.");
  });
});

describe("payrollTotalsText", () => {
  it("one figure per currency, never added together", () => {
    expect(payrollTotalsText(parsePayrollRunState(state())!.totals)).toBe("AED 12,500.00 (2 people, 3 lines) · PLN 800.50 (1 person, 1 line)");
    expect(payrollTotalsText([])).toBe("no money lines");
  });
});
