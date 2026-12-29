/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, rows, row, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
let tables: Record<string, FakeResult> = {};
let rpcs: Record<string, FakeResult> = {};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, rpcs) }));
vi.mock("@/lib/actions/employmentExit", () => {
  const action = async () => ({ error: null });
  return { applyExitNow: action, cancelExit: action, decideExitCorrection: action, previewExit: action, previewExitCorrection: action, reconcilePeriodBalance: action, rehireEmployee: action, requestExitCorrection: action, runPolandLeaveTrueUp: action, scheduleExit: action, withdrawExitCorrection: action };
});

import { EmploymentExitSection, exitViewer } from "./employment-exit-section";

const COMPANY = "c1";
const employee = (over: Record<string, unknown> = {}) => ({
  id: "e1", company_id: COMPANY, country_code: "AE", first_name: "Noor", last_name: "Example", hire_date: "2024-01-01", termination_date: null as string | null,
  employment_status: "active" as "active" | "terminated", deleted_at: null, user_id: "u-emp" as string | null, ...over,
});
const exit = (over: Record<string, unknown> = {}) => ({
  id: "x1", employee_id: "e1", last_day: "2027-01-31", access_cutoff_at: "2027-01-31T20:00:00Z", time_zone: "Asia/Dubai", reason: "Resigned", status: "scheduled", effect_applied_at: null,
  forfeited_recovery_days: null, access_applied_at: null, access_outcome: null, access_blocker: null, closed_by_rehire_at: null, cancelled_at: null, cancel_reason: null, scheduled_at: "2027-01-10T08:00:00Z", ...over,
});
const impact = (over: Record<string, unknown> = {}) => ({
  employee: { id: "e1", status: "active", hire_date: "2024-01-01", termination_date: null, country_code: "AE" }, time_zone: "Asia/Dubai", local_today: "2027-01-15", last_day: "2027-01-31",
  takes_effect_on: "2027-02-01", takes_effect_now: false, default_access_cutoff_at: "2027-01-31T20:00:00Z", open_exit: null, recovery_days_to_forfeit: 0, annual_leave_balance: 6,
  leave_after_last_day: [], assets_outstanding: [], equipment_held: 0, account: { linked: true, status: "active", active: true }, access_blockers: [], roles: [], pending_approvals: 0, direct_reports: 0, scheduled_changes: 0, ...over,
});
const HR = { canManage: true, canReview: true };
const CEO: { canManage: boolean; canReview: boolean; isFounder?: boolean } = { canManage: false, canReview: true };
const render = async (emp = employee(), viewer: { canManage: boolean; canReview: boolean; isFounder?: boolean } = HR, today = "2027-01-15", viewerUserId = "u-hr") =>
  renderToStaticMarkup(await EmploymentExitSection({ employee: emp, viewer, viewerUserId, today, now: `${today}T09:00:00Z`, canSeeSettlement: true, canSeeLeave: true, canSeeAssets: true, canOpenAccess: true }) ?? <i>nothing</i>);

beforeEach(() => {
  tables = { employment_exits: rows([]), employment_exit_corrections: rows([]), employment_periods: rows([]) };
  rpcs = { hr_exit_impact: row(impact()) };
});

describe("who is offered the end-of-employment controls", () => {
  const g = (role: string, companyId: string | null = COMPANY) => [{ role, companyId, countryCode: null }] as never;
  it("HR Admin of the company manages; the CEO and CTO review; nobody on their own profile; nobody from another company", () => {
    expect(exitViewer(g("hr_admin"), COMPANY, false)).toEqual({ canManage: true, canReview: true, canSee: true, isFounder: false });
    // Database update 116: only a CEO or CTO for all companies approves a corrected last day.
    expect(exitViewer(g("ceo"), COMPANY, false).isFounder).toBe(false);
    expect(exitViewer(g("ceo", null), COMPANY, false).isFounder).toBe(true);
    expect(exitViewer(g("ceo"), COMPANY, false)).toEqual({ canManage: false, canReview: true, canSee: true, isFounder: false });
    expect(exitViewer(g("cto"), COMPANY, false)).toEqual({ canManage: false, canReview: true, canSee: true, isFounder: false });
    expect(exitViewer(g("hr_admin"), COMPANY, true)).toEqual({ canManage: false, canReview: false, canSee: false, isFounder: false });
    expect(exitViewer(g("hr_admin", "other"), COMPANY, false).canSee).toBe(false);
    for (const role of ["finance", "sys_admin", "employee", "manager"]) expect(exitViewer(g(role), COMPANY, false).canSee, role).toBe(false);
  });
});

describe("the end-of-employment card", () => {
  it("someone still employed with nothing scheduled: HR is offered the explicit End employment step", async () => {
    const html = await render();
    expect(html).toContain("End employment");
    expect(html).toContain("Ending employment is its own step");
    expect(html).not.toContain("Overdue");
  });

  it("a scheduled exit says nothing changes before the day after, when access ends, and offers cancel but not apply now", async () => {
    tables.employment_exits = rows([exit()]);
    const html = await render();
    expect(html).toContain("Last day of employment: <span class=\"font-medium\">31 Jan 2027</span>");
    expect(html).toContain("Nothing changes before the day after");
    expect(html).toContain("Access to the system ends on 1 Feb 2027, 00:00 (UAE time)");
    expect(html).toContain("Cancel the scheduled exit");
    expect(html).not.toContain("Apply now");
    expect(html).not.toContain('data-testid="end-employment-open"');
    expect(html).toContain("Scheduled");
  });

  it("a scheduled exit the run missed is shown as OVERDUE, says nothing was applied, and HR can apply now", async () => {
    tables.employment_exits = rows([exit()]);
    const html = await render(employee(), HR, "2027-02-03");
    expect(html).toContain('data-testid="exit-overdue-badge"');
    expect(html).toContain("It should have taken effect on 1 Feb 2027 and has not been applied");
    expect(html).toContain("Status, leave and access are still as before");
    expect(html).toContain("Apply now");
  });

  it("the CEO sees a scheduled exit but none of HR's controls", async () => {
    tables.employment_exits = rows([exit()]);
    const html = await render(employee(), CEO);
    expect(html).toContain("31 Jan 2027");
    expect(html).not.toContain("Cancel the scheduled exit");
    expect(html).not.toContain("Apply now");
  });

  it("a person who has left: read-only next steps with the cutoff, assets, leave, roles and the settlement link", async () => {
    tables.employment_exits = rows([exit({ status: "effective", effect_applied_at: "2027-01-31T20:45:00Z", forfeited_recovery_days: 2, access_applied_at: "2027-01-31T20:45:00Z", access_outcome: "deactivated" })]);
    rpcs.hr_exit_impact = row(impact({
      assets_outstanding: [{ asset_tag: "LT-0042", category: "laptop", issued_date: "2025-03-01" }], equipment_held: 1,
      leave_after_last_day: [{ id: "l1", leave_type_code: "annual", start_date: "2027-02-10", end_date: "2027-02-12", total_days: 3, status: "approved" }],
      roles: [{ role: "manager", company: "Aurora Trading" }], account: { linked: true, status: "deactivated", active: false },
    }));
    const html = await render(employee({ employment_status: "terminated", termination_date: "2027-01-31" }), HR, "2027-02-10");
    expect(html).toContain("Employment ended. Last day: <span class=\"font-medium\">31 Jan 2027</span>");
    expect(html).toContain("The account was deactivated (1 Feb 2027, 00:45 (UAE time))");
    expect(html).toContain("Assets still to return (1): LT-0042 (laptop).");
    expect(html).toContain("1 piece of Inventory equipment still in this person");
    expect(html).toContain("Leave after the last day, not cancelled automatically: Annual Leave, 10 Feb 2027 to 12 Feb 2027 (3 days, approved).");
    expect(html).toContain("Roles still held: manager (Aurora Trading). They are not removed automatically.");
    expect(html).toContain("/people-access?person=u%3Au-emp&amp;tab=roles");
    expect(html).toContain("2 days of unused Recovery Leave were forfeited when employment ended.");
    expect(html).toContain("/employees/e1?tab=compensation");
    expect(html).toContain("Correct exit date");
    expect(html).toContain("Rehire this person");
    expect(html).not.toContain('data-testid="end-employment-open"');
  });

  it("access that could not be removed is said in plain words with the reason", async () => {
    tables.employment_exits = rows([exit({ status: "effective", effect_applied_at: "2027-01-31T20:45:00Z", access_blocker: "they are the only active CEO of Aurora Trading" })]);
    const html = await render(employee({ employment_status: "terminated", termination_date: "2027-01-31" }), HR, "2027-02-10");
    expect(html).toContain("Access has NOT been removed: they are the only active CEO of Aurora Trading");
    expect(html).toContain('data-testid="exit-access-overdue-badge"');
  });

  it("a leaver recorded before this step existed says no cutoff or reason is on record", async () => {
    const html = await render(employee({ employment_status: "terminated", termination_date: "2026-06-30" }), HR, "2027-02-10");
    expect(html).toContain("recorded before the End employment step existed");
    expect(html).toContain("Recovery Leave forfeited at this exit is not on this record");
  });

  it("a correction waiting for review: the preparer may only withdraw it; another reviewer may decide; rehire waits", async () => {
    tables.employment_exit_corrections = rows([{ id: "k1", original_last_day: "2027-01-31", proposed_last_day: "2027-01-28", reason: "Payroll record", status: "pending", prepared_by: "u-hr", prepared_at: "2027-02-05T08:00:00Z", decided_at: null, decision_note: null }]);
    const emp = employee({ employment_status: "terminated", termination_date: "2027-01-31" });
    const mine = await render(emp, HR, "2027-02-10", "u-hr");
    expect(mine).toContain("You prepared this correction, so someone else must decide it");
    expect(mine).toContain("Withdraw the correction");
    expect(mine).not.toContain("Approve the correction");
    expect(mine).not.toContain("Rehire this person");
    expect(mine).toContain("Nothing has changed yet");
    const otherHr = await render(emp, HR, "2027-02-10", "u-hr2");
    expect(otherHr).not.toContain("Approve the correction");
    expect(otherHr).toContain("Waiting for a CEO or CTO");
    const theirs = await render(emp, { ...CEO, isFounder: true }, "2027-02-10", "u-ceo");
    expect(theirs).toContain("Approve the correction");
    expect(theirs).not.toContain("Withdraw the correction");
  });

  it("after a rehire: the held Annual Leave is marked payment not tracked, and the access review is named", async () => {
    tables.employment_periods = rows([{ id: "p1", period_no: 1, start_date: "2024-01-01", end_date: "2027-01-31", rehire_start_date: "2027-03-01", annual_balance_at_rehire: 6, recovery_forfeited_days: 2, annual_balance_status: "payment_not_tracked", access_review_required: true, access_reviewed_at: null }]);
    const html = await render(employee({ hire_date: "2027-03-01" }), HR, "2027-03-02");
    expect(html).toContain("Rehired from <span class=\"font-medium\">1 Mar 2027</span>");
    expect(html).toContain("Annual Leave from the earlier period: 6 days, payment not tracked: HR and Finance to reconcile.");
    expect(html).toContain("It was not cleared or paid automatically");
    expect(html).toContain("The account has not been reactivated and no earlier access was restored");
    expect(html).toContain("Record the reconciliation");
    expect(html).toContain("Period 1: 1 Jan 2024 to 31 Jan 2027; 2 days of Recovery Leave forfeited; Annual Leave payment not tracked.");
  });

  it("a failed read says it could not load and withholds every control (never 'nothing scheduled')", async () => {
    tables.employment_exits = failing();
    const html = await render();
    expect(html).toContain("Could not load the end-of-employment record for this person");
    expect(html).not.toContain("End employment</button>");
    expect(html).not.toContain('data-testid="end-employment-open"');
  });

  it("a failed impact read for a leaver says so instead of listing nothing outstanding", async () => {
    rpcs.hr_exit_impact = failing();
    const html = await render(employee({ employment_status: "terminated", termination_date: "2027-01-31" }), HR, "2027-02-10");
    expect(html).toContain("Could not load the outstanding assets, future leave and roles for this person");
    expect(html).not.toContain("Nothing outstanding in the asset register");
  });

  it("the CEO of a company with no exit record sees nothing; a removed record shows nothing", async () => {
    expect(await render(employee(), CEO)).toBe("<i>nothing</i>");
    expect(await render(employee({ deleted_at: "2027-01-01T00:00:00Z" }))).toBe("<i>nothing</i>");
  });
});
