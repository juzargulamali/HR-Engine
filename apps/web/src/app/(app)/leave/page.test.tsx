/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/leave", useSearchParams: () => new URLSearchParams(), redirect: vi.fn() }));
vi.mock("./cancel-request-button", () => ({ CancelRequestButton: () => null }));

let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
let session: Record<string, unknown> = {};
// HR Batch 1 correction: the page also asks how an executive's own leave is routed. Unless a test says otherwise the answer is "the ordinary route" (null).
vi.mock("./leave-change-controls", () => ({
  LeaveChangeControls: (p: { canAskCancel: boolean; canAskChange: boolean; canAskReturn: boolean; open: { id: string; needsManager: boolean } | null }) => (
    <span data-testid="change-controls">{[p.canAskCancel ? "ask-cancel" : "", p.canAskChange ? "ask-change" : "", p.canAskReturn ? "ask-return" : "", p.open ? `open:${p.open.id}:${p.open.needsManager ? "needs-manager" : "with-manager"}` : ""].filter(Boolean).join(" ")}</span>
  ),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, { my_leave_executive_route: row(null), ...rpcs }) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => session }));

import LeavePage from "./page";
import NewLeaveRequestPage from "./new/page";

const SESSION = { userId: "u1", employeeId: "e1", email: null, fullName: "Aisha", grants: [] };
const renderLeave = async () => renderToStaticMarkup(await LeavePage({ searchParams: Promise.resolve({}) }));
const renderNew = async () => renderToStaticMarkup(await NewLeaveRequestPage());

beforeEach(() => {
  session = SESSION;
  rpcs = { i_am_c_level: row(false), resolve_approver: row("mgr-user"), comp_day_spendable: row(1) };
  tables = {
    employees: row({ country_code: "AE", company_id: "c1" }),
    approval_workflows: rows([{ id: "w1" }]),
    approval_workflow_steps: row({ approver_type: "direct_manager" }),
    profiles: row({ full_name: "Mona Manager", email: "mona@example.com" }),
    recovery_credit_requests: rows([]),
    leave_balances: rows([{ leave_type_code: "annual", balance_days: 12 }]),
    leave_requests: rows([{ id: "r1", leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-02", total_days: 2, status: "approved", reason: null }]),
  };
});

describe("Leave page", () => {
  it("healthy: shows the balances and the requests", async () => {
    const html = await renderLeave();
    expect(html).toContain("12 days");
    expect(html).toContain("Recovery Leave");
    expect(html).toContain("2026-12-01");
  });

  it("a submitted request says 'Awaiting approval.' only when its waiting approval step was read; otherwise a neutral line that does not repeat the badge", async () => {
    const submitted = rows([{ id: "r1", leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-02", total_days: 2, status: "submitted", reason: null }]);
    tables = { ...tables, leave_requests: submitted, approvals: rows([{ entity_id: "r1" }]) };
    let html = await renderLeave();
    expect(html).toContain("Awaiting approval.");
    expect(html).not.toContain("Waiting to enter the approval queue");
    tables = { ...tables, approvals: rows([]) };          // no step was found: nothing proves an approver has it
    html = await renderLeave();
    expect(html).toContain("Not confirmed with an approver yet.");
    expect(html).not.toContain("Submitted.");
    expect(html).not.toContain("Awaiting approval.");
    tables = { ...tables, approvals: failing() };         // the steps could not be read: the same modest line, and the request still shows
    vi.spyOn(console, "error").mockImplementation(() => {});
    html = await renderLeave();
    expect(html).toContain("Not confirmed with an approver yet.");
    expect(html).not.toContain("Submitted.");
    expect(html).not.toContain("Awaiting approval.");
    expect(html).toContain("1 Dec 2026");
    vi.restoreAllMocks();
    // The same evidence rule for a request whose status already says pending approval.
    tables = { ...tables, leave_requests: rows([{ id: "r1", leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-02", total_days: 2, status: "pending_approval", reason: null }]), approvals: rows([]) };
    html = await renderLeave();
    expect(html).toContain("Not confirmed with an approver yet.");
    expect(html).not.toMatch(/Awaiting approval\.|approver&#x27;s decision|approver's decision/);
    tables = { ...tables, approvals: rows([{ entity_id: "r1" }]) };
    html = await renderLeave();
    expect(html).toContain("Awaiting approval.");
  });

  // HR Batch 1 round 2 (owner answer Q12)
  it("a waiting request that was sent after its first day says so to the person; more than seven days back it says HR handles it", async () => {
    const waiting = (createdAt: string) => rows([{ id: "r1", leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-02", total_days: 2, status: "pending_approval", reason: "Was travelling", created_at: createdAt }]);
    tables = { ...tables, leave_requests: waiting("2026-11-25T08:00:00Z") };
    expect(await renderLeave()).not.toContain("leave-sent-late");
    tables = { ...tables, leave_requests: waiting("2026-12-03T08:00:00Z") };
    expect(await renderLeave()).toMatch(/data-testid="leave-sent-late"[^>]*>Sent 2 days after its first day \(a correction within seven days\)\./);
    tables = { ...tables, leave_requests: waiting("2026-12-20T08:00:00Z") };
    expect(await renderLeave()).toMatch(/Sent 19 days after its first day, which is more than seven days back: HR handles requests this far back, and it is on HR&#x27;s work list\./);
  });

  it("names who the leave requests go to, and calls the balance Recovery Leave", async () => {
    const html = await renderLeave();
    expect(html).toContain("Your leave requests go to");
    expect(html).toContain("Mona Manager");
    expect(html).not.toContain("Comp-off");
  });

  it("a failed read of who approves says it could not load, never 'nobody'", async () => {
    tables = { ...tables, approval_workflows: failing() };
    const html = await renderLeave();
    expect(html).toContain("Could not load who approves your leave");
    expect(html).not.toContain("nobody yet");
    expect(html).toContain("12 days"); // the rest of the page still shows
  });

  it("an executive's own leave needs no approver, and a missing manager is said in words", async () => {
    rpcs = { ...rpcs, i_am_c_level: row(true) };
    expect(await renderLeave()).toContain("needs no approver");
    rpcs = { i_am_c_level: row(false), resolve_approver: row(null), comp_day_spendable: row(1) };
    expect(await renderLeave()).toContain("nobody yet");
  });

  // HR Batch 1 correction (Q13): only a CEO or CTO for all companies has ordinary leave processed at once; a company executive's request waits with one, or is kept for HR.
  it("an executive is told where their own leave goes: processed at once, to an all-companies CEO or CTO, or kept for HR to name a reviewer; a failed read says so", async () => {
    rpcs = { ...rpcs, i_am_c_level: row(true), my_leave_executive_route: row({ kind: "auto" }) };
    expect(await renderLeave()).toContain("as a CEO or CTO for all companies your own ordinary leave needs no approver");
    rpcs = { ...rpcs, my_leave_executive_route: row({ kind: "person", name: "Fictional Global Chief" }) };
    const routed = await renderLeave();
    expect(routed).toContain("Fictional Global Chief");
    expect(routed).toContain("an executive of one company does not approve their own leave");
    expect(routed).not.toContain("needs no approver");
    rpcs = { ...rpcs, my_leave_executive_route: row({ kind: "needs_reviewer" }) };
    expect(await renderLeave()).toContain("an HR Admin of your company names a reviewer");
    rpcs = { ...rpcs, my_leave_executive_route: failing() };
    const failed = await renderLeave();
    expect(failed).toContain("Could not load who approves your leave");
    expect(failed).not.toContain("needs no approver");
  });

  it("approved leave shows the days booked, returned and still charged, what may be asked for and the ask that is waiting; a failed read says so and offers nothing (owner answer 14)", async () => {
    const change = (o: Record<string, unknown> = {}) => ({
      id: "c1", leave_request_id: "r1", kind: "amend", status: "waiting_manager", reason: "Fictional",
      original_start_date: "2026-12-01", original_end_date: "2026-12-02", original_days: 2, charged_before: 2, new_start_date: "2026-12-08", new_end_date: "2026-12-08", new_days: 1, unused_days: null,
      days_to_return: 1, charge_after: 1, days_returned: null, remaining_charge: null, approval_id: "a1", approver_name: "Mona Manager", needs_manager: false, manager_note: null, manager_name: null, ...o,
    });
    const state = (o: Record<string, unknown> = {}) => rows([{
      request_id: "r1", employee_id: "e1", status: "approved", leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-02", total_days: 2, started: false,
      original_days: 2, charged_days: 2, returned_days: 0, remaining_charge: 2, returns: [], can_withdraw_now: false, can_ask_cancel: true, can_ask_change: true, can_ask_return: false, open_change: null, history: [], ...o,
    }]);
    // nothing asked yet: the figures and the two asks; the leave is not cancelled from this screen
    rpcs = { ...rpcs, my_leave_change_states: state() };
    const fresh = await renderLeave();
    expect(fresh).toContain("Booked 2 days · 0 days returned · 2 days still charged");
    expect(fresh).toMatch(/data-testid="change-controls">ask-cancel ask-change</);
    // an ask is waiting with the manager: the booking is unchanged and says so
    rpcs = { ...rpcs, my_leave_change_states: state({ can_ask_cancel: false, can_ask_change: false, open_change: change() }) };
    const waiting = await renderLeave();
    expect(waiting).toContain("Asked: Change the dates from 2026-12-01 to 2026-12-02 to 2026-12-08 (1 day).");
    expect(waiting).toContain("If approved, 1 day comes back once and 1 day stays charged.");
    expect(waiting).toContain("Waiting for Mona Manager to decide. Your leave stays booked and charged as it is until then.");
    expect(waiting).toContain("Booked 2 days · 0 days returned · 2 days still charged");
    expect(waiting).toMatch(/data-testid="change-controls">open:c1:with-manager</);
    // nobody to decide it: said as a warning, with the way to send it on
    rpcs = { ...rpcs, my_leave_change_states: state({ can_ask_cancel: false, can_ask_change: false, open_change: change({ approval_id: null, approver_name: null, needs_manager: true }) }) };
    const stuck = await renderLeave();
    expect(stuck).toContain("Nobody can decide this yet: no active manager is assigned.");
    expect(stuck).toMatch(/data-testid="change-controls">open:c1:needs-manager</);
    // a rejected ask: the leave was kept, and the reason is shown
    rpcs = { ...rpcs, my_leave_change_states: state({ history: [change({ status: "rejected", manager_name: "Mona Manager", manager_note: "Fictional: needed on site" })] }) };
    expect(await renderLeave()).toContain("Change of dates not approved by Mona Manager: Fictional: needed on site The leave was kept exactly as it was.");
    // after the start: unused days, half a day already returned
    rpcs = { ...rpcs, my_leave_change_states: state({ started: true, returned_days: 0.5, remaining_charge: 1.5, can_ask_cancel: false, can_ask_change: false, can_ask_return: true }) };
    const started = await renderLeave();
    expect(started).toContain("Booked 2 days · 0.5 days returned · 1.5 days still charged");
    expect(started).toMatch(/data-testid="change-controls">ask-return</);
    // a failed or unreadable read: said on the row, no figure and no control on a guess
    for (const bad of [failing(), rows([{ request_id: "r1" }])]) {
      rpcs = { ...rpcs, my_leave_change_states: bad };
      const failed = await renderLeave();
      expect(failed).toContain("Could not load the days charged for this leave, or whether a change to it is waiting.");
      expect(failed).not.toContain("still charged<");
      expect(failed).not.toContain("change-controls");
    }
  });

  it("a waiting request says what it is waiting for: reassignment by HR, HR's agreement to an advance, HR's decision on a Recovery Leave exception; a failed read says so", async () => {
    const waiting = rows([{ id: "r1", leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-02", total_days: 2, status: "pending_approval", reason: null }]);
    tables = { ...tables, leave_requests: waiting };
    const state = (o: Record<string, unknown>) => rows([{ request_id: "r1", status: "pending_approval", waiting: true, step: null, advance: null, recovery_exception: null, ...o }]);
    rpcs = { ...rpcs, my_leave_waiting_states: state({ step: { approval_id: "a1", state: "needs_reassignment", reviewer_name: null, reason: "The assigned reviewer's account is not active.", who_arranges: "An HR Admin of the company can name a reviewer." } }) };
    const reassign = await renderLeave();
    expect(reassign).toContain("Waiting for reassignment: HR can arrange it.");
    expect(reassign).toContain("Your request is kept.");
    rpcs = { ...rpcs, my_leave_waiting_states: state({ advance: { days: 3, status: "requested", decided_at: null, decision_note: null } }) };
    expect(await renderLeave()).toContain("Waiting for HR to agree to the advance (3 days of advance Annual Leave)");
    rpcs = { ...rpcs, my_leave_waiting_states: state({ advance: { days: 3, status: "declined", decided_at: "2026-11-02", decision_note: "Fictional reason" } }) };
    expect(await renderLeave()).toContain("HR did not agree to the advance: Fictional reason");
    rpcs = { ...rpcs, my_leave_waiting_states: state({ recovery_exception: { status: "requested", reason: "Fictional", recovery_days: 5, usual_limit: 3, decision_note: null } }) };
    expect(await renderLeave()).toContain("Waiting for HR to decide the Recovery Leave exception (5 days in this break; the usual limit is 3 days)");
    rpcs = { ...rpcs, my_leave_waiting_states: failing() };
    const failed = await renderLeave();
    expect(failed).toContain("Could not load what this request is waiting for");
    expect(failed).not.toContain("Waiting for HR");
    // not installed in this environment: nothing is added and nothing is called an error
    rpcs = { ...rpcs, my_leave_waiting_states: { data: null, error: { message: "not found", code: "PGRST202" } } };
    expect(await renderLeave()).not.toContain("Could not load what this request is waiting for");
  });

  it("the person's Recovery credits show each last usable date, list credits with no date apart, and a failed read is not an empty list", async () => {
    const lot = (o: Record<string, unknown>) => ({ credit_id: "c1", earned_date: "2026-09-05", days_remaining: 1, expiry_date: "2026-12-05", final_usable_date: "2026-12-04", state: "usable", source: null, hold_reason: null, extended_from: null, needs_review: false, ...o });
    rpcs = { ...rpcs, recovery_credit_lots: rows([lot({}), lot({ credit_id: "c2", days_remaining: 0.5, expiry_date: null, final_usable_date: null, state: "no_date" }), lot({ credit_id: "c3", state: "on_hold", final_usable_date: "2026-12-20", expiry_date: "2026-12-21" })]) };
    const html = await renderLeave();
    expect(html).toContain("Your Recovery Leave credits");
    expect(html).toContain("last usable date <span class=\"font-medium\">4 Dec 2026</span>");
    expect(html).toContain("Credits with no last usable date recorded");
    expect(html).toContain("0.5 days");
    expect(html).toContain("On hold while HR reviews it");
    // Round 2 (Q07, Q17): days waiting for HR are said as not usable and not expiring (the card used to say only "it will not expire until HR releases it")
    expect(html).toContain("These days are kept apart from your balance: they cannot be used for leave and will not expire until HR has finished the review.");
    expect(html).toContain("Waiting for HR to review: 1 day on hold and 0.5 days with no date recorded. A leave request cannot use these days until HR has reviewed them.");
    expect(html).toContain("they cannot be used for leave until HR records one");
    expect(html).not.toContain("it will not expire until HR releases it");
    rpcs = { ...rpcs, recovery_credit_lots: failing() };
    const failed = await renderLeave();
    expect(failed).toContain("Could not load your Recovery Leave credits");
    expect(failed).not.toContain("Your Recovery Leave credits</");
  });

  it("lists Recovery Leave that is waiting for approval, and says when that list could not be loaded", async () => {
    tables = { ...tables, recovery_credit_requests: rows([{ id: "q1", work_date: "2026-10-30", event_type: "standard", proposed_days: 1, status: "pending_approval" }]) };
    const html = await renderLeave();
    expect(html).toContain("Recovery Leave waiting for approval");
    expect(html).toContain("2026-10-30");
    tables = { ...tables, recovery_credit_requests: failing() };
    const failed = await renderLeave();
    expect(failed).toContain("Could not load your Recovery Leave requests");
    expect(failed).not.toContain("Recovery Leave waiting for approval");
  });

  it("failed balances read: an error, not '0 days'", async () => {
    tables = { ...tables, leave_balances: failing() };
    const html = await renderLeave();
    expect(html).toContain("Could not load your leave balances");
    expect(html).not.toContain("Recovery Leave");
    expect(html).not.toContain("0 days");
    expect(html).toContain("2026-12-01"); // the requests still show
  });

  it("the Recovery Leave card is the shared spendable figure, and a NULL figure (could not be read) is an error, never 0 days", async () => {
    rpcs = { ...rpcs, comp_day_spendable: row(2.5) };
    expect(await renderLeave()).toContain("2.5 days");
    rpcs = { ...rpcs, comp_day_spendable: row(null) };
    const html = await renderLeave();
    expect(html).toContain("Could not load your leave balances");
    expect(html).not.toContain("0 days");
  });

  it("failed Recovery Leave read is the same error, never a zero balance", async () => {
    rpcs = { ...rpcs, comp_day_spendable: failing() };
    const html = await renderLeave();
    expect(html).toContain("Could not load your leave balances");
    expect(html).not.toContain("0 days");
  });

  it("failed requests read: an error, not 'No leave requests yet', and the balances still show", async () => {
    tables = { ...tables, leave_requests: failing() };
    const html = await renderLeave();
    expect(html).toContain("Could not load your leave requests");
    expect(html).not.toContain("No leave requests yet");
    expect(html).toContain("12 days");
  });

  it("a successful read with no requests still says there are none", async () => {
    tables = { ...tables, leave_requests: rows([]) };
    expect(await renderLeave()).toContain("No leave requests yet");
  });

  it("a failed account read is 'could not load', not 'no employee record'", async () => {
    session = { ...SESSION, employeeId: null, loadFailed: true };
    const html = await renderLeave();
    expect(html).toContain("Could not load your account");
    expect(html).not.toContain("No employee record");
  });
});

describe("Request leave page", () => {
  const policy = { id: "v1", status: "active", effective_from: "2020-01-01", effective_to: null, version_no: 1 };
  beforeEach(() => {
    tables = { employees: row({ country_code: "AE" }), policy_versions: rows([policy]), policy_leave_types: rows([{ policy_version_id: "v1", leave_type_code: "annual", name: "Annual" }]) };
  });

  it("healthy: the form is shown", async () => {
    const html = await renderNew();
    expect(html).toContain("Submit request");
    expect(html).not.toContain("HR hasn");
  });

  it("failed policy read: never blames HR, and the form is not offered", async () => {
    tables = { ...tables, policy_versions: failing() };
    const html = await renderNew();
    expect(html).toContain("Could not load your leave policy");
    expect(html).not.toContain("HR hasn");
    expect(html).not.toContain("Submit request");
  });

  it("failed leave-type read: the same honest error", async () => {
    tables = { ...tables, policy_leave_types: failing() };
    const html = await renderNew();
    expect(html).toContain("Could not load your leave policy");
    expect(html).not.toContain("HR hasn");
  });

  it("failed employee read: the same honest error", async () => {
    tables = { ...tables, employees: failing() };
    const html = await renderNew();
    expect(html).toContain("Could not load your leave policy");
  });

  it("a SUCCESSFUL read with no active policy still shows the HR message", async () => {
    tables = { ...tables, policy_versions: rows([]) };
    const html = await renderNew();
    expect(html).toContain("HR hasn");
    expect(html).not.toContain("Could not load");
  });
});
