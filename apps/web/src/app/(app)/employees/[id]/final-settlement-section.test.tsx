/**
 * @vitest-environment jsdom
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";
import { changedInputsText, isSettlementView, money, nextStep, type SettlementItem, type SettlementVersion, type SettlementView } from "@/lib/hr/settlementStatement";

/**
 * HR Batch 1, row 96 part A: the final settlement card lays out what final_settlement_view returns. The figures and the rules are the database's
 * (tested in packages/rls-tests/test/hr_final_settlement_statement.rls.test.ts); these tests cover what a person is shown and offered.
 * Fictional people and figures only.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/actions/employees");
vi.mock("@/lib/actions/finalSettlement");

let rpc: FakeResult = failing();
const none = () => row({ open: [], answered: [] });
let checks: () => FakeResult = none;
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase({}, { final_settlement_view: () => rpc, final_settlement_payment_checks: () => checks() }) }));

async function settle(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: unknown }>;
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") return settle(await (el.type as (p: unknown) => Promise<unknown>)(el.props));
  if (el.props.children === undefined) return el;
  return cloneElement(el, undefined, ...([await settle(el.props.children)].flat() as ReactNode[]));
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
async function render(view: unknown, countryCode = "AE") {
  rpc = row(view);
  const { FinalSettlementSection } = await import("./final-settlement-section");
  return renderToStaticMarkup((await settle(await FinalSettlementSection({ employeeId: "e9", countryCode }))) as never);
}

const item = (code: string, kind: SettlementItem["kind"], message: string, owner: string): SettlementItem => ({ code, kind, component: "leave", message, owner });
const claim = (id: string, amount: number, run: null | { sent_at: string | null }, status = "approved") => ({
  id, claim_date: "2026-11-02", amount, currency: "AED", status, run: run ? { id: `run-${id}`, period_month: 11, period_year: 2026, status: "approved", sent_at: run.sent_at } : null,
});

function view(over: { figures?: Record<string, unknown>; unresolved?: SettlementItem[]; versions?: SettlementVersion[]; viewer?: Partial<SettlementView["viewer"]>; outOfDate?: boolean; changed?: string[]; inputs?: Record<string, unknown> } = {}): SettlementView {
  const figures = {
    currency: "AED", years_of_service: 8,
    leave: { status: "figure", days: 22, daily_rate: 300, rate_basis: "basic pay divided by 30", amount: 6600, entitlement_through_exit: 30, credited_days: 22, difference_days: 8, earlier_period_days: 0, reviewer: "Fictional Local Reviewer", rule_version: "rule v1" },
    eosb: { status: "figure", amount: 58500, reviewer: "Fictional Local Reviewer", rule_version: "rule v1", policy_version_no: "1" },
    claims: { payable_amount: 100, approved_not_on_run: [claim("c1", 100, null)], included_not_sent: [], sent: [], unresolved: [] },
    loans: { deduction_amount: 0, other_currency: [] },
    can_be_final: true, total: 65200, payment_status: "not tracked in OS",
    ...over.figures,
    unresolved: over.unresolved ?? [],
  };
  return {
    viewer: { is_hr: true, is_finance: false, is_executive: false, is_subject: false, user_id: "u-hr", ...over.viewer },
    live: {
      fingerprint: "fp-1",
      figures: figures as never,
      inputs: {
        employee: { id: "e9", company_id: "11111111-1111-4111-8111-111111111111", country_code: "AE", hire_date: "2018-01-01", period_start: "2018-01-01", termination_date: "2026-01-01", employment_status: "terminated" },
        compensation: { base_salary: 9000, currency: "AED" },
        leave: { balance_days: 22, last_change_at: null, confirmation: null, confirmation_fresh: false, last_whole_step: null, poland: null },
        rate_input: null,
        validations: { exit_leave: { id: "v1", applies: true, rule_version: "rule v1", regime: "Fictional regime", pay_basis: "Basic pay only", daily_rate_divisor: 30, effective_from: "2020-01-01", worked_example_ref: "Worked example FIC-01", local_reviewer_name: "Fictional Local Reviewer", validated_on: "2026-01-05" } },
        display: { rate_entered_by: null, rate_entered_at: null, validation_recorded_by: { exit_leave: "Fictional Hr Owner" } },
        ...over.inputs,
      } as never,
    },
    versions: over.versions ?? [],
    latest_out_of_date: over.outOfDate ?? false,
    latest_changed: over.changed ?? [],
  };
}
const version = (over: Partial<SettlementVersion> = {}): SettlementVersion => ({
  id: "22222222-2222-4222-8222-222222222222", version_no: 1, status: "hr_confirmed", period_start: "2018-01-01", period_end: "2026-01-01", figures: view().live.figures, unresolved: [], currency: "AED", total_amount: 65200,
  prepared_by: "u-hr", prepared_by_name: "Fictional Hr", prepared_at: "2026-01-06T08:15:00Z", hr_note: "Checked against the leave record.",
  finance_checked_by: null, finance_checked_by_name: null, finance_checked_at: null, finance_note: null, approved_by: null, approved_by_name: null, approved_at: null,
  reopened_by_name: null, reopened_at: null, reopen_reason: null, ...over,
});

beforeEach(() => { rpc = failing(); });

describe("Final settlement: reading", () => {
  it("a failed read says it could not load: no figure, no 'empty', no zero", async () => {
    rpc = failing();
    const { FinalSettlementSection } = await import("./final-settlement-section");
    const html = renderToStaticMarkup((await settle(await FinalSettlementSection({ employeeId: "e9", countryCode: "AE" }))) as never);
    expect(html).toContain("Could not load the final settlement");
    expect(html).not.toContain("Total");
    // An answer that is not a statement (an empty list from a broken reply) is a failed read too.
    const empty = text(await render([]));
    expect(empty).toContain("Could not load the final settlement");
    expect(isSettlementView({ viewer: {}, live: {} })).toBe(false);
  });

  it("the person concerned is told plainly that they cannot open it", async () => {
    rpc = failing("You cannot open your own settlement statement.");
    const { FinalSettlementSection } = await import("./final-settlement-section");
    const html = renderToStaticMarkup((await settle(await FinalSettlementSection({ employeeId: "e9", countryCode: "AE" }))) as never);
    expect(html).toContain("You cannot open your own settlement statement");
    expect(html).not.toContain("Could not load");
  });
});

describe("Final settlement: what is shown", () => {
  it("no developer wording: no dollar zero, no file path, no 'EOSB'", async () => {
    const t = text(await render(view()));
    expect(t).not.toContain("$0");
    expect(t).not.toMatch(/docs\/|\.md|§|EOSB/);
    expect(t).toContain("Payment is not tracked in OS");
    expect(t).toContain("Payment status: not tracked in OS");
    expect(t).toContain("Not included: final salary, notice pay, overtime, commission");
  });

  it("a figure carries its reviewer and rule version; the leave comparison shows due, credited and the difference", async () => {
    const html = await render(view());
    const t = text(html);
    expect(t).toContain("Exit leave pay AED 6,600.00");
    expect(t).toContain("22 day(s) on the leave record for this employment period at AED 300.00 a day (basic pay divided by 30)");
    expect(t).toContain("Validated by Fictional Local Reviewer, rule version rule v1");
    expect(t).toContain("Due through the last day: 30. Credited: 22. Difference: 8.");
    expect(t).toContain("End-of-service benefit AED 58,500.00");
    expect(t).toContain("Policy version 1");
    expect(t).toContain("Total for the components above AED 65,200.00");
    expect(html).toContain('data-testid="settlement-total"');
  });

  it("a missing method is withheld with its owner, never zero; the total is withheld too", async () => {
    const html = await render(view({
      figures: { leave: { ...view().live.figures.leave, amount: null, daily_rate: null, status: "withheld", reviewer: null, rule_version: null }, eosb: { status: "withheld", amount: null, reviewer: null, rule_version: null, policy_version_no: null }, total: null, can_be_final: false },
      unresolved: [item("eosb_method", "blocking", "End-of-service benefit is withheld: method not validated. A local payroll reviewer and the HR owner must validate it for this company and country.", "Local payroll reviewer and HR owner")],
      inputs: { validations: {} },
    }));
    const t = text(html);
    expect(t).toContain("End-of-service benefit Withheld: method not validated");
    expect(t).toContain("Exit leave pay Withheld");
    expect(t).toContain("Total withheld");
    expect(t).toContain("Who resolves it: Local payroll reviewer and HR owner.");
    expect(t).toContain("Exit leave: method not validated. A local payroll reviewer and the HR owner must confirm it.");
    expect(html).toContain('data-testid="settlement-total-withheld"');
    expect(t).not.toMatch(/AED 0\.00/);
    expect(money(null, "AED")).toBe("Withheld");
  });

  it("claims are listed by payroll run group; only claims on no run are in the figure", async () => {
    const html = await render(view({ figures: { claims: { payable_amount: 100, approved_not_on_run: [claim("c1", 100, null)], included_not_sent: [claim("c2", 200, { sent_at: null })], sent: [claim("c3", 400, { sent_at: "2026-12-01T09:00:00Z" })], unresolved: [claim("c4", 800, null, "pending_approval")] } } }));
    const t = text(html);
    expect(t).toContain("Approved claims not on any payroll run AED 100.00");
    for (const id of ["settlement-claims-approved", "settlement-claims-included", "settlement-claims-sent", "settlement-claims-unresolved"]) expect(html).toContain(`data-testid="${id}"`);
    expect(t).toContain("AED 200.00, claim of 2026-11-02, on the November 2026 payroll run (not sent yet)");
    expect(t).toContain("AED 400.00, claim of 2026-11-02, on the November 2026 payroll run (sent 2026-12-01 09:00 UTC)");
    expect(t).toContain("Sent is not proof of payment; Finance to confirm");
    expect(t).toContain("AED 800.00, claim of 2026-11-02 (not decided yet)");
  });

  it("an advance is shown for reconciliation and not deducted", async () => {
    const t = text(await render(view({ figures: { leave: { ...view().live.figures.leave, status: "advance", days: -3, amount: 0, entitlement_through_exit: null, credited_days: null } } })));
    expect(t).toContain("Exit leave pay No leave pay due");
    expect(t).toContain("3 day(s) were taken in advance. Shown for reconciliation; nothing is deducted.");
  });

  it("a loan in another currency is listed with its currency and not deducted", async () => {
    const html = await render(view({ figures: { loans: { deduction_amount: 500, other_currency: [{ id: "l2", loan_type: "cash_advance", amount: 70, currency: "EUR", issued_date: "2025-07-02" }] }, total: null } }));
    const t = text(html);
    expect(t).toContain("−AED 500.00");
    expect(t).toContain("−EUR 70.00 (Cash advance, not deducted here)");
    expect(t).toContain("Total withheld");
  });

  it("Saudi Arabia: the entered daily rate is shown with who saved it; HR and Finance can change it, an executive cannot", async () => {
    const inputs = { rate_input: { leave_encashment_daily_rate: 200 }, display: { rate_entered_by: "Fictional Finance", rate_entered_at: "2026-09-30T08:15:00Z", validation_recorded_by: {} } };
    const hr = text(await render(view({ inputs, figures: { currency: "SAR" } }), "SA"));
    expect(hr).toContain("Daily rate entered for exit leave: SAR 200.00");
    expect(hr).toContain("Saved by Fictional Finance on 2026-09-30 08:15 UTC");
    expect(hr).toContain("Save new rate");
    const exec = text(await render(view({ inputs, figures: { currency: "SAR" }, viewer: { is_hr: false, is_executive: true, user_id: "u-ceo" } }), "SA"));
    expect(exec).toContain("Daily rate entered for exit leave: SAR 200.00");
    expect(exec).not.toContain("Save new rate");
    expect(text(await render(view()))).not.toContain("Daily rate entered for exit leave");
  });
});

describe("Final settlement: the reviewed statement", () => {
  it("HR is offered the save form, with a required note when items are marked for HR", async () => {
    const html = await render(view({ unresolved: [item("leave_difference", "hr", "Needs reconciliation: leave due through the last day is 30 day(s) and 22 day(s) were credited, a difference of 8.", "HR Admin")] }));
    const t = text(html);
    expect(t).toContain("No version has been saved yet.");
    expect(t).toContain("Next step: Check the dates and balances, then save the first version.");
    expect(html).toContain('data-testid="settlement-save-form"');
    expect(t).toContain("How you reconciled the items above");
    expect(html).toMatch(/<textarea[^>]*required/);
    expect(t).toContain("For HR to reconcile");
    expect(html).not.toContain('data-testid="settlement-finance-form"');
    expect(html).not.toContain('data-testid="settlement-approve-form"');
    // Recording a method validation is HR's.
    expect(html).toContain('data-testid="settlement-validation-form-end_of_service_benefit"');
  });

  it("Finance is offered the check on an HR-confirmed version, but not the person who prepared it; nobody else is offered a step", async () => {
    const versions = [version()];
    const fin = await render(view({ versions, viewer: { is_hr: false, is_finance: true, user_id: "u-fin" } }));
    expect(fin).toContain('data-testid="settlement-finance-form"');
    expect(fin).not.toContain('data-testid="settlement-save-form"');
    expect(fin).not.toContain("settlement-validation-form");
    const same = text(await render(view({ versions, viewer: { is_hr: true, is_finance: true, user_id: "u-hr" } })));
    expect(same).toContain("You prepared this version, so a different Finance person must check it.");
    expect(same).not.toContain("Record Finance check");
    const exec = await render(view({ versions, viewer: { is_hr: false, is_executive: true, user_id: "u-ceo" } }));
    expect(text(exec)).toContain("Next step: Waiting for the Finance check.");
    expect(exec).not.toContain('data-testid="settlement-approve-form"');
  });

  it("an executive who neither prepared nor checked is offered approval as a liability; the preparer and the checker are not", async () => {
    const versions = [version({ status: "finance_checked", finance_checked_by: "u-fin", finance_checked_by_name: "Fictional Finance", finance_checked_at: "2026-01-07T09:00:00Z" })];
    const exec = await render(view({ versions, viewer: { is_hr: false, is_executive: true, user_id: "u-ceo" } }));
    expect(exec).toContain('data-testid="settlement-approve-form"');
    expect(text(exec)).toContain("I approve this amount as owed. This does not record a payment: payment is not tracked in OS.");
    expect(text(exec)).toContain("Approve version 1: AED 65,200.00");
    for (const user_id of ["u-hr", "u-fin"]) {
      const t = text(await render(view({ versions, viewer: { is_hr: false, is_executive: true, user_id } })));
      expect(t).toContain("You prepared or checked this version, so a different CEO or CTO must approve it.");
      expect(t).not.toContain("Approve as liability");
    }
  });

  it("a version with a withheld amount is not offered for approval", async () => {
    const versions = [version({ status: "finance_checked", finance_checked_by: "u-fin", total_amount: null })];
    const html = await render(view({ versions, figures: { total: null, can_be_final: false }, viewer: { is_hr: false, is_executive: true, user_id: "u-ceo" } }));
    expect(html).not.toContain('data-testid="settlement-approve-form"');
    expect(text(html)).toContain("This version cannot be approved while an amount is withheld.");
  });

  it("approved is a liability, and estimate, approved, sent and paid stay apart", async () => {
    const versions = [version({ status: "approved", finance_checked_by: "u-fin", finance_checked_by_name: "Fictional Finance", finance_checked_at: "2026-01-07T09:00:00Z", approved_by: "u-ceo", approved_by_name: "Fictional Chief", approved_at: "2026-01-08T10:00:00Z" })];
    const t = text(await render(view({ versions })));
    expect(t).toContain("Approved liability. Payment is not tracked in OS, so nothing here says it was paid.");
    expect(t).toContain("Version 1 : Approved liability (payment not tracked in OS)");
    expect(t).toContain("Dates and balances confirmed by Fictional Hr (HR Admin) on 2026-01-06 08:15 UTC: Checked against the leave record.");
    expect(t).toContain("Finance check by Fictional Finance on 2026-01-07 09:00 UTC");
    expect(t).toContain("Approved as a liability by Fictional Chief on 2026-01-08 10:00 UTC. Payment is not tracked in OS.");
    expect(t).not.toMatch(/\bPaid\b|marked as paid/);
  });

  it("a material change reopens review: the approval no longer stands, the difference is shown, the earlier version stays readable", async () => {
    const versions = [version({ status: "approved", approved_by: "u-ceo", approved_by_name: "Fictional Chief", approved_at: "2026-01-08T10:00:00Z", total_amount: 65800 })];
    const html = await render(view({ versions, outOfDate: true, changed: ["loans", "compensation"] }));
    const t = text(html);
    expect(t).toContain("Version 1 no longer matches the record: loans or cash advances and pay changed after it was saved. Review is reopened and its approval no longer stands.");
    expect(t).toContain("Version 1 total: AED 65,800.00. New version total: AED 65,200.00. Difference: AED -600.00.");
    expect(html).toContain('data-testid="settlement-save-form"');
    expect(html).toContain('data-testid="settlement-history"');
    expect(t).toContain("Saved versions (1)");
    expect(html).not.toContain('data-testid="settlement-approve-form"');
    // A reopened version's stored reason is put in plain words.
    const reopened = text(await render(view({ versions: [version({ status: "reopened", reopened_by_name: "Fictional Hr", reopened_at: "2026-01-09T10:00:00Z", reopen_reason: "Inputs changed since this version was saved: eosb_policy, rate_input" })] })));
    expect(reopened).toContain("the end-of-service policy and the daily rate entered for exit leave changed after it was saved.");
    expect(reopened).not.toContain("eosb_policy");
  });

  it("Poland: HR gets the existing reconciliation controls while the leave figure is withheld", async () => {
    const blocked = [item("poland_reconciliation", "blocking", "Needs reconciliation: Poland's Annual Leave has not been reconciled for this last employment date.", "HR Admin")];
    const base = { employee: { id: "e9", company_id: "11111111-1111-4111-8111-111111111111", country_code: "PL", hire_date: "2024-01-01", period_start: "2024-01-01", termination_date: "2026-04-10", employment_status: "terminated" } };
    const none = text(await render(view({ unresolved: blocked, figures: { total: null, can_be_final: false }, inputs: { ...base, leave: { balance_days: 61, poland: { recorded: false, termination_date: null, excess_requiring_review_days: 0, excess_reviewed: false, ready: false } } } }), "PL"));
    expect(none).toContain("Confirming does not post any leave amount itself");
    const excess = text(await render(view({ unresolved: blocked, figures: { total: null, can_be_final: false }, inputs: { ...base, leave: { balance_days: 61, poland: { recorded: true, termination_date: "2026-04-10", excess_requiring_review_days: 2, excess_reviewed: false, ready: false } } } }), "PL"));
    expect(excess).toContain("Acknowledge excess");
    const fin = text(await render(view({ unresolved: blocked, viewer: { is_hr: false, is_finance: true, user_id: "u-fin" }, figures: { total: null, can_be_final: false }, inputs: { ...base, leave: { balance_days: 61, poland: { recorded: false, termination_date: null, excess_requiring_review_days: 0, excess_reviewed: false, ready: false } } } }), "PL"));
    expect(fin).not.toContain("Confirming does not post any leave amount itself");
    // Remaining corrections: the record of this exit was made before the last day was corrected. No button that would record nothing is offered.
    const changed = text(await render(view({ unresolved: blocked, figures: { total: null, can_be_final: false }, inputs: { ...base, leave: { balance_days: 61, poland: { recorded: true, termination_date: "2026-04-06", excess_requiring_review_days: 0, excess_reviewed: false, ready: false, review: "last_day_changed" } } } }), "PL"));
    expect(changed).toContain("was reconciled for 2026-04-06, before the last day was corrected");
    expect(changed).toContain("nothing is posted again automatically");
    expect(changed).not.toContain("Confirming does not post any leave amount itself");
    expect(changed).not.toContain("Acknowledge excess");
    // A rehired person with no record for this exit: HR's confirmation is the review route.
    const rehired = text(await render(view({ unresolved: blocked, figures: { total: null, can_be_final: false }, inputs: { ...base, leave: { balance_days: 61, poland: { recorded: false, termination_date: null, excess_requiring_review_days: 0, excess_reviewed: false, ready: false, review: "rehired_no_record", rehired: true, earlier_records: 1 } } } }), "PL"));
    expect(rehired).toContain("Confirming does not post any leave amount itself");
  });
});

describe("reimbursements of a reopened version", () => {
  beforeEach(() => { checks = none; });
  const ask = (over: Record<string, unknown> = {}) => ({ claim_id: "c1", statement_id: "s1", version_no: 1, claim_date: "2026-11-02", amount: 500, currency: "AED", last_answer: null, last_note: null, last_by: null, last_at: null,
    can_answer: true, reopened_by_you: false, finance_names: "Fin Second", unpaid_blocked: null, description: "Transport to the site", can_view: true, ...over });
  const withOpen = (open: unknown[]) => { checks = () => row({ open, answered: [], corrections: [] }); };
  const financeView = () => render(view({ viewer: { is_hr: false, is_finance: true } }));
  const given = (over: Record<string, unknown> = {}) => ({ answer_id: "a1", claim_id: "c1", version_no: 1, claim_date: "2026-11-02", amount: 500, currency: "AED", description: "Transport to the site", can_view: true,
    answer: "paid", note: "Bank reference FIC-1", by: "Fin One", at: "2026-12-01T08:00:00Z", by_correction: false, in_force: true, can_correct: true, ...over });
  const fix = (over: Record<string, unknown> = {}) => ({ correction_id: "k1", claim_id: "c1", version_no: 1, claim_date: "2026-11-02", amount: 500, currency: "AED", description: "Transport to the site", can_view: true,
    prior_answer: "paid", proposed: "unpaid", reason: "Wrong claim marked", evidence: "Statement reread", raised_by: "Fin One", raised_at: "2026-12-02T08:00:00Z", answered_by: "Fin One", status: "waiting",
    reviews: [], can_review: true, finance_names: "Fin Second", blockers: [], ...over });

  it("two claims of the same amount, date and version read apart, on screen and to a screen reader, with View only where permitted", async () => {
    withOpen([ask(), ask({ claim_id: "c2", description: "Materials for the stand", can_view: false })]);
    const html = await financeView();
    for (const words of ["Transport to the site", "Materials for the stand", "Claim reference c1", "Claim reference c2"]) expect(text(html)).toContain(words);
    expect(html).toContain(`Has the reimbursement of ${money(500, "AED")}, Materials for the stand, claim of 2026-11-02, reference c2 already been paid?`);
    expect(html.match(/href="\/reimbursements\/c1"[^>]*target="_blank"|target="_blank"[^>]*href="\/reimbursements\/c1"/g)).toHaveLength(1);
    expect(html).not.toContain('href="/reimbursements/c2"');
  });

  it("Correct answer sits only beside the answer in force, and says what it will do", async () => {
    checks = () => row({ open: [], corrections: [], answered: [given({ answer_id: "a0", answer: "unpaid", in_force: false, can_correct: false }), given()] });
    const html = await financeView();
    expect(html.match(/Correct answer</g)).toHaveLength(1);
    expect(text(html)).toContain("Recorded now: already paid. Proposed: not paid.");
    expect(text(html)).toContain("held at once, and a different Finance person verifies it");
    expect(text(html)).toContain("Replaced by a later answer");
  });

  it("a waiting correction shows what is proposed and in the way; only an eligible person is given the check", async () => {
    checks = () => row({ open: [], answered: [], corrections: [fix({ blockers: [{ record: "It is on the May 2027 payroll run, marked sent.", step: "Check the bank.", hard: false }] })] });
    let html = await financeView();
    expect(text(html)).toContain("Records to reconcile first");
    expect(text(html)).toContain("What you reconciled");
    expect(html).toContain('data-testid="settlement-review-form"');
    checks = () => row({ open: [], answered: [], corrections: [fix({ can_review: false, finance_names: null })] });
    html = await financeView();
    expect(html).not.toContain('data-testid="settlement-review-form"');
    expect(text(html)).toContain("A System Administrator gives the Finance role");
  });

  it("independent Finance is asked claim by claim, with yes, no and unsure", async () => {
    withOpen([ask(), ask({ claim_id: "c2", amount: 40, currency: "USD", unpaid_blocked: "A payment or a sent payroll line is already on record for this claim, so it stays held for reconciliation." })]);
    const html = await render(view({ viewer: { is_hr: false, is_finance: true } }));
    const shown = text(html);
    expect(shown).toContain("Have these reimbursements already been paid?");
    expect(shown).toContain(`${money(500, "AED")} and ${money(40, "USD")} is held`);
    expect(shown).toContain("Yes, paid");
    expect(shown).toContain("No, unpaid");
    expect(shown).toContain("Unsure");
    expect(html.match(/data-testid="settlement-payment-form"/g)).toHaveLength(2);
    expect(html.match(/value="unpaid"[^>]*disabled|disabled[^>]*value="unpaid"/g)).toHaveLength(1);
  });

  it("anyone else sees it held and who answers, or how to get someone who can; HR is given no way to decide", async () => {
    withOpen([ask({ can_answer: false })]);
    let shown = text(await render(view()));
    expect(shown).toContain("Finance needs to confirm payment. Who can answer: Fin Second.");
    expect(shown).not.toContain("Yes, paid");
    withOpen([ask({ can_answer: false, finance_names: null, reopened_by_you: true })]);
    expect(text(await render(view()))).not.toContain("another Finance person"); // HR is not Finance
    shown = text(await render(view({ viewer: { is_hr: true, is_finance: true } })));
    expect(shown).toContain("You reopened the version, so another Finance person answers.");
    expect(shown).toContain("A System Administrator gives the Finance role for this company to another person.");
  });

  it("nothing extra without affected claims, and a failed read says it could not load", async () => {
    expect(await render(view())).not.toContain("settlement-payment");
    checks = () => failing();
    expect(text(await render(view()))).toContain("whether reimbursements await a payment answer");
  });

  it("a held claim is listed apart from what is available to pay", async () => {
    const shown = text(await render(view({ figures: { claims: { payable_amount: 0, approved_not_on_run: [], included_not_sent: [], sent: [], unresolved: [], held: [{ ...claim("c1", 500, null), hold: "unconfirmed" }] } } })));
    expect(shown).toContain(`Not added: ${money(500, "AED")} paid or included elsewhere, or waiting for Finance`);
    expect(shown).toContain("Claim reference c1"); // two alike are matched to their answers by it
    expect(shown).toContain("Finance needs to confirm payment");
  });
});

describe("settlement statement helpers", () => {
  it("names the changed inputs in plain words", () => {
    expect(changedInputsText(["claims"])).toBe("claims or their payroll run");
    expect(changedInputsText(["employee", "leave", "something_new"])).toBe("employment dates or status, the leave record or its confirmation and another input");
    expect(changedInputsText([])).toBe("an input");
  });
  it("the next step for each person", () => {
    expect(nextStep(view({ viewer: { is_hr: false, is_finance: true, user_id: "u-fin" } })).action).toBe("none");
    expect(nextStep(view({ versions: [version({ status: "reopened" })] })).action).toBe("save");
    expect(nextStep(view({ versions: [version({ status: "approved" })] })).message).toBe("Approved as a liability. Payment is not tracked in OS.");
    expect(rows([]).data).toEqual([]);
  });
});
