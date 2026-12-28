/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/approvals", redirect: vi.fn() }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn() }));
vi.mock("./decision-buttons", () => ({ DecisionButtons: () => <button type="button">Decide</button> }));
vi.mock("./recovery-credit-decision-form", () => ({ RecoveryCreditDecisionForm: () => null }));

let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
let grants: { role: string; companyId: string | null }[] = [];
// HR Batch 1 correction: each waiting leave request is also asked what else it needs (HR's agreement to an advance, a Recovery Leave exception). Unless a test
// says otherwise the answer is "nothing else".
const NOTHING_ELSE = row({ request_id: "lr1", status: "pending_approval", waiting: true, step: null, advance: null, recovery_exception: null, mine: false, can_act_for_hr: false });
// HR Batch 1 round 2: the page also asks for changes to approved leave. Unless a test says otherwise there are none (the database always answers with both lists).
const NO_LEAVE_CHANGES = row({ to_decide: [], for_hr: [] });
vi.mock("./leave-change-controls", () => ({ DecideLeaveChange: ({ kind }: { kind: string }) => <button type="button">Decide {kind}</button>, SendLeaveChangeToManager: () => <button type="button">Send to the current manager</button> }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, { leave_request_waiting_state: NOTHING_ELSE, leave_changes_to_act_on: NO_LEAVE_CHANGES, ...rpcs }) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId: "e-mgr", email: null, fullName: "Manager", grants }) }));

import ApprovalsPage from "./page";

const LEAVE_APPROVAL = { id: "a1", entity_type: "leave_request", entity_id: "lr1", step_order: 1, workflow_id: null, approver_id: "u1", queue_roles: null, created_at: "2026-11-01" };
const healthy = (): Record<string, FakeResult> => ({
  approvals: rows([LEAVE_APPROVAL]),
  leave_requests: rows([{ id: "lr1", employee_id: "e1", leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-05", total_days: 5, reason: "Trip" }]),
  employees: rows([{ id: "e1", first_name: "Aisha", last_name: "Khan", company_id: "c1", country_code: "AE" }]),
  leave_balances: rows([{ employee_id: "e1", leave_type_code: "annual", balance_days: 2 }]),
  deduction_priority_rules: rows([]),
  recovery_credit_requests: rows([]),
  profiles: row({ is_active: true, account_status: "active" }),
});
const render = async (updated?: string) => renderToStaticMarkup(await ApprovalsPage(updated ? { searchParams: Promise.resolve({ updated }) } : undefined));

beforeEach(() => { tables = healthy(); rpcs = { comp_day_spendable_many: rows([{ employee_id: "e1", spendable: 0, review_needed: 0 }]) }; grants = []; });

describe("Approvals page", () => {
  it("after a decision on a withdrawn or already-closed request, the reloaded list says briefly why the row went (Session C1, F-01)", async () => {
    expect(await render("withdrawn")).toMatch(/data-testid="approvals-updated-notice"[^>]*>[^<]*cancelled by the person who sent it/);
    expect(await render("closed")).toMatch(/data-testid="approvals-updated-notice"[^>]*>[^<]*already decided or closed/);
    // Leave QA: the outcome of a second review, said once by the page after the decided review has left the list.
    expect(await render("review_agreed")).toMatch(/data-testid="approvals-updated-notice"[^>]*>[^<]*You agreed\. The request can now be approved by its reviewer; you have approved nothing yourself\./);
    expect(await render("review_declined")).toMatch(/data-testid="approvals-updated-notice"[^>]*>[^<]*You declined\. The request is kept and cannot be approved as it is[^<]*Tell the employee the reason yourself, in private\./);
    expect(await render()).not.toContain("approvals-updated-notice");
    expect(await render("anything-else")).not.toContain("approvals-updated-notice"); // only the two known reasons are ever shown
  });

  it("when the list of withdrawn steps cannot be read the page says it could not load, never a list that might still offer a withdrawn request", async () => {
    rpcs = { ...rpcs, my_stale_approval_ids: failing() };
    const html = await render();
    expect(html).toContain("Could not load your approvals");
    expect(html).not.toContain("Aisha Khan");
  });

  it("healthy: lists the request and flags a balance that does not cover it", async () => {
    const html = await render();
    expect(html).toContain("Aisha Khan");
    expect(html).toContain("Insufficient balance");
    expect(html).not.toContain("Could not load");
  });

  it("never calls a kind of leave with no balance of its own (unpaid, sick) short of balance", async () => {
    tables = { ...tables, leave_requests: rows([{ id: "lr1", employee_id: "e1", leave_type_code: "unpaid", start_date: "2026-12-01", end_date: "2026-12-05", total_days: 5, reason: "Trip" }]) };
    const position = { kind: "none", days: 5, available: null, pending: 0, booked: 0, projected: null, confirmed: null, confirmed_through: null, shortfall: 0, existing_advance: 0, advance_needed: 0, advance_after: 0, advance_limit: null, over_limit: false };
    rpcs = { ...rpcs, leave_request_impact: rows({ request_id: "lr1", status: "submitted", waiting: true, total_days: 5, advance_days: 0, position } as never) };
    const html = await render();
    expect(html).toContain("Aisha Khan");
    expect(html).toContain("no balance of its own");
    expect(html).not.toContain("Insufficient balance");
  });

  // HR Batch 1 correction (Q01, Recovery limit, Q13).
  it("the person deciding sees that a request waits for HR to agree to the advance, or to decide a Recovery Leave exception; a failed read says so before they decide", async () => {
    const state = (o: Record<string, unknown>) => row({ request_id: "lr1", status: "pending_approval", waiting: true, step: null, advance: null, recovery_exception: null, ...o });
    rpcs = { ...rpcs, leave_request_waiting_state: state({ advance: { days: 3, status: "requested", decided_at: null, decision_note: null } }) };
    expect(await render()).toContain("Waiting for HR to agree to the advance (3 days of advance Annual Leave). It cannot be approved until an HR Admin has agreed.");
    rpcs = { ...rpcs, leave_request_waiting_state: state({ advance: { days: 3, status: "agreed", decided_at: "2026-11-02", decision_note: null } }) };
    expect(await render()).toContain("HR agreed to the advance (3 days).");
    rpcs = { ...rpcs, leave_request_waiting_state: state({ recovery_exception: { status: "requested", reason: "Fictional reason", recovery_days: 5, usual_limit: 3, decision_note: null } }) };
    const exception = await render();
    expect(exception).toContain("Waiting for HR to decide the Recovery Leave exception (5 days in this break; the usual limit is 3 days)");
    expect(exception).toContain("Fictional reason");
    rpcs = { ...rpcs, leave_request_waiting_state: failing() };
    expect(await render()).toContain("Could not load whether this request is waiting for HR. Reload the page before deciding.");
  });

  it("HR sees the leave requests that wait for HR, with the control for each: name a reviewer, agree to the advance, decide the exception; HR gets no approve or reject there", async () => {
    const item = (o: Record<string, unknown>) => ({ request_id: "lr7", status: "pending_approval", waiting: true, step: null, advance: null, recovery_exception: null, employee_id: "e7", employee_name: "Fictional Employee", company_id: "c1",
      leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-05", total_days: 5, reviewer_candidates: [], ...o });
    tables = { ...healthy(), approvals: rows([]), leave_requests: rows([]) };
    rpcs = { ...rpcs, hr_leave_requests_waiting_on_hr: rows([
      item({ step: { approval_id: "11111111-1111-4111-8111-111111111111", state: "needs_reassignment", reviewer_name: "Fictional Former", reason: "The assigned reviewer's account is not active.", who_arranges: "x" }, reviewer_candidates: [{ employee_id: "e9", name: "Fictional Chief" }] }),
      item({ request_id: "lr8", advance: { days: 2, status: "requested", decided_at: null, decision_note: null } }),
      item({ request_id: "lr9", leave_type_code: "recovery", recovery_exception: { status: "requested", reason: "Fictional project close", recovery_days: 5, usual_limit: 3, decision_note: null } }),
    ]) };
    const html = await render();
    expect(html).toContain("Leave requests waiting for HR");
    expect(html).toContain("You do not approve or reject these requests here.");
    expect(html).toContain("The assigned reviewer&#x27;s account is not active.");
    expect(html).toContain("Fictional Chief");
    expect(html).toContain("Name reviewer");
    expect(html).toContain("Agree to the advance");
    expect(html).toContain("Decline the advance");
    expect(html).toContain("Fictional project close");
    expect(html).toContain("Approve the exception");
    expect(html).not.toContain("Nothing waiting on you right now");
    // nobody eligible: said, with who can put that right, instead of an empty picker
    rpcs = { ...rpcs, hr_leave_requests_waiting_on_hr: rows([item({ step: { approval_id: "11111111-1111-4111-8111-111111111111", state: "needs_reassignment", reviewer_name: null, reason: "Nobody is assigned to this step.", who_arranges: "x" } })]) };
    const none = await render();
    expect(none).toContain("Nobody can be named yet");
    expect(none).not.toContain("Name reviewer");
    // a failed read is said and is never "nothing waiting"
    rpcs = { ...rpcs, hr_leave_requests_waiting_on_hr: failing() };
    const failed = await render();
    expect(failed).toContain("Could not load the leave requests waiting for HR");
    expect(failed).not.toContain("Nothing waiting on you right now");
  });

  // HR Batch 1 round 2 (Q13).
  it("a leave request kept for HR says who holds it now and what is next; an executive's own leave with nobody eligible says no other role can decide it", async () => {
    const item = (o: Record<string, unknown>) => ({ request_id: "lr7", status: "submitted", waiting: true, step: null, advance: null, recovery_exception: null, employee_id: "e7", employee_name: "Fictional Employee", company_id: "c1",
      leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-05", total_days: 5, reviewer_candidates: [], ...o });
    const step = (o: Record<string, unknown>) => ({ approval_id: "11111111-1111-4111-8111-111111111111", state: "needs_reassignment", reviewer_name: null, reason: "Fictional reason.", who_arranges: "x", owner: "hr", ...o });
    tables = { ...healthy(), approvals: rows([]), leave_requests: rows([]) };
    rpcs = { ...rpcs, hr_leave_requests_waiting_on_hr: rows([item({ step: step({ reviewer_rule: "line_or_executive", can_be_named: true }), reviewer_candidates: [{ employee_id: "e9", name: "Fictional Chief" }] })]) };
    const named = await render();
    expect(named).toContain("With now: </span>HR (nobody can decide it until a reviewer is named).");
    expect(named).toContain("name a reviewer below. The request, its dates and its history stay as they are.");
    rpcs = { ...rpcs, hr_leave_requests_waiting_on_hr: rows([item({ step: step({ reviewer_rule: "global_executive", can_be_named: false }) })]) };
    const none = await render();
    expect(none).toContain("nobody can be named yet (see below). The request is kept and stays on this list.");
    expect(none).toContain("can only be decided by a different, active CEO or CTO for all companies");
    expect(none).not.toContain("Name reviewer");
    expect(none).not.toContain("Nothing waiting on you right now");
  });

  it("an unread notice that an all-companies executive's own leave was processed is shown for information with 'Mark as read'; a failed read is said and is never 'nothing waiting'", async () => {
    tables = { ...healthy(), approvals: rows([]), leave_requests: rows([]) };
    expect(await render()).not.toContain("Executive leave processed without a reviewer"); // nothing to read: the section is not drawn
    tables = { ...tables, notifications: rows([{ id: "22222222-2222-4222-8222-222222222222", created_at: "2026-12-01T08:00:00Z",
      payload: { leave_request_id: "lr5", employee_name: "Fictional Global Chief", leave_type_code: "annual", start_date: "2027-01-04", end_date: "2027-01-05", total_days: 2 } }]) };
    const html = await render();
    expect(html).toContain("Executive leave processed without a reviewer");
    expect(html).toContain("Fictional Global Chief");
    expect(html).toContain("2027-01-04 to 2027-01-05");
    expect(html).toContain("2 days");
    expect(html).toContain("Nothing to decide here.");
    expect(html).toContain("Mark as read");
    expect(html).toContain('name="noticeId" value="22222222-2222-4222-8222-222222222222"');
    tables = { ...tables, notifications: failing() };
    const failed = await render();
    expect(failed).toContain("Could not load the notices about executive leave");
    expect(failed).not.toContain("Nothing waiting on you right now");
  });

  it("changes to approved leave: the person who decides sees the days booked, returned and still charged and what approving returns; HR sees what waits on HR; a failed read says so (owner answer 14)", async () => {
    const change = (o: Record<string, unknown> = {}) => ({
      id: "c1", leave_request_id: "lr9", kind: "cancel", status: "waiting_manager", reason: "Fictional: plans changed",
      original_start_date: "2099-03-02", original_end_date: "2099-03-04", original_days: 3, charged_before: 2.5, new_start_date: null, new_end_date: null, new_days: null, unused_days: null,
      days_to_return: 2.5, charge_after: 0, days_returned: null, remaining_charge: null, approval_id: "a9", approver_name: "Manager", needs_manager: false, manager_note: null, manager_name: null, ...o,
    });
    const state = (o: Record<string, unknown> = {}) => ({
      request_id: "lr9", employee_id: "e9", status: "approved", leave_type_code: "annual", start_date: "2099-03-02", end_date: "2099-03-04", total_days: 3, started: false,
      original_days: 3, charged_days: 3, returned_days: 0.5, remaining_charge: 2.5, returns: [], can_withdraw_now: false, can_ask_cancel: false, can_ask_change: false, can_ask_return: false, open_change: change(), history: [], ...o,
    });
    const item = (o: Record<string, unknown> = {}) => ({ change: change(), state: state(), employee_name: "Fictional Person", leave_type_code: "annual", ...o });
    tables = { ...healthy(), approvals: rows([]) };
    rpcs = { ...rpcs, leave_changes_to_act_on: row({ to_decide: [item()], for_hr: [] }) };
    const mine = await render();
    expect(mine).toContain("Changes to approved leave");
    expect(mine).toContain("Fictional Person");
    expect(mine).toContain("Asked: Cancel this leave (2099-03-02 to 2099-03-04).");
    expect(mine).toContain("Booked 3 days · 0.5 days returned · 2.5 days still charged");
    expect(mine).toContain("If approved, 2.5 days come back once and 0 days stay charged.");
    expect(mine).toContain("Decide cancel");
    expect(mine).not.toContain("Nothing waiting on you right now"); // it is waiting on this person
    // HR: unused days the manager confirmed (nothing returned yet), and a change nobody can decide
    const unused = change({ id: "c2", kind: "return_unused", status: "waiting_hr", unused_days: 1, days_to_return: 1, charge_after: 1.5, approval_id: null, approver_name: null, manager_name: "Fictional Manager", manager_note: "Fictional: back on site on the last day" });
    rpcs = { ...rpcs, leave_changes_to_act_on: row({ to_decide: [], for_hr: [item({ change: unused, state: state({ started: true, open_change: unused }), needs: "hr_reconciliation" }), item({ change: change({ id: "c3", approval_id: null, approver_name: null, needs_manager: true }), needs: "no_manager" })] }) };
    const hr = await render();
    expect(hr).toContain("Fictional Manager confirmed 1 day as not taken: Fictional: back on site on the last day");
    expect(hr).toContain("Nothing has been returned yet.");
    expect(hr).toContain('href="/employees/e9?tab=leave"');
    expect(hr).toContain("Nobody can decide this: no active manager is assigned to this person.");
    expect(hr).toContain("Send to the current manager");
    expect(hr).not.toContain("Decide cancel"); // HR does not decide the change here
    // a failed or unreadable read is said and is never "nothing waiting"
    for (const bad of [failing(), row({ to_decide: [{ change: { id: "x" } }], for_hr: [] })]) {
      rpcs = { ...rpcs, leave_changes_to_act_on: bad };
      const failed = await render();
      expect(failed).toContain("Could not load the changes to approved leave waiting on you");
      expect(failed).not.toContain("Nothing waiting on you right now");
    }
  });

  it("a Recovery request is checked against the shared spendable figure, not the raw ledger sum; an unreadable figure says it could not be checked", async () => {
    const recovery = rows([{ id: "lr1", employee_id: "e1", leave_type_code: "recovery", start_date: "2026-12-01", end_date: "2026-12-01", total_days: 1, reason: "Rest" }]);
    const rules = rows([{ company_id: null, country_code: "AE", leave_type_code: "recovery", source_ledger: "comp_day", effective_from: "2026-01-01" }]);
    tables = { ...healthy(), leave_requests: recovery, deduction_priority_rules: rules };
    expect(await render()).toContain("Insufficient balance"); // spendable 0 (the ledger may hold a lapsed day; it is not spendable)
    rpcs = { comp_day_spendable_many: rows([{ employee_id: "e1", spendable: 1, review_needed: 0 }]) };
    expect(await render()).not.toContain("Insufficient balance");
    rpcs = { comp_day_spendable_many: rows([{ employee_id: "e1", spendable: null, review_needed: 0 }]) };
    const html = await render();
    expect(html).toContain("Balance could not be checked");
    expect(html).not.toContain("Insufficient balance");
  });

  it("each row says how long it has waited on the person (the step's own creation time)", async () => {
    const html = await render();
    expect(html).toMatch(/Waiting (\d+ days?|since today)/);
  });

  it("an empty successful read still says nothing is waiting", async () => {
    tables = { ...healthy(), approvals: rows([]) };
    expect(await render()).toContain("Nothing waiting on you right now.");
  });

  it("HR Batch 1: a colleague's own correction request that this person decides is listed, and the page does not say nothing is waiting", async () => {
    tables = { ...healthy(), approvals: rows([]) };
    rpcs = { ...rpcs, list_personal_corrections: { data: [{ id: "pc1", company_id: "c1", company_name: "Fictional Co", employee_id: "e-hr", requester_name: "Fictional Requester", category: "attendance", subject: "Attendance on 14 March",
      current_value: "Clock-out 14:00", proposed_value: "Clock-out 18:00", difference: "+4 hours", effective_date: "2026-03-14", reason: "The punch was missed.", status: "waiting", created_at: "2026-03-15T08:00:00Z",
      route_state: "with_reviewer", handler_name: "Manager", responsible: "Manager", next_step: "Waiting for Manager to decide.", decision_note: null, applied_reference: null, my_part: "decide" }], error: null } };
    const html = await render();
    expect(html).toContain("Corrections to a colleague&#x27;s own record");
    expect(html).toContain("Clock-out 18:00");
    expect(html).not.toContain("Nothing waiting on you right now.");
  });

  it("HR Batch 1: a failed read of the correction requests says so and the page does not claim nothing is waiting", async () => {
    tables = { ...healthy(), approvals: rows([]) };
    rpcs = { ...rpcs, list_personal_corrections: failing() };
    const html = await render();
    expect(html).toContain("Could not load the correction requests");
    expect(html).not.toContain("Nothing waiting on you right now.");
  });

  it("an empty list for a DEACTIVATED account says the account is not active, never 'nothing waiting'", async () => {
    tables = { ...healthy(), approvals: rows([]), profiles: row({ is_active: false, account_status: "deactivated" }) };
    const html = await render();
    expect(html).toContain("This account is not active, so approvals are not shown.");
    expect(html).not.toContain("Nothing waiting on you");
  });

  it("an empty list whose account status cannot be read says it could not load, never 'nothing waiting'", async () => {
    tables = { ...healthy(), approvals: rows([]), profiles: failing() };
    const html = await render();
    expect(html).toContain("Could not load your account status");
    expect(html).not.toContain("Nothing waiting on you");
  });

  it("a failed approvals read is an error with a retry, never 'Nothing waiting on you'", async () => {
    tables = { ...healthy(), approvals: failing() };
    const html = await render();
    expect(html).toContain("Could not load your approvals");
    expect(html).toContain("Try again");
    expect(html).not.toContain("Nothing waiting on you");
  });

  it("a failed leave-request read says so and does not claim nothing is waiting", async () => {
    tables = { ...healthy(), leave_requests: failing() };
    const html = await render();
    expect(html).toContain("Could not load part of your approvals (leave requests)");
    expect(html).not.toContain("Nothing waiting on you");
  });

  it("a failed balance read never flags a request 'Insufficient balance'; it says the balance could not be checked", async () => {
    tables = { ...healthy(), leave_balances: failing() };
    const html = await render();
    expect(html).toContain("Aisha Khan");
    expect(html).not.toContain("Insufficient balance");
    expect(html).toContain("Balance could not be checked");
    expect(html).toContain("Could not load part of your approvals (leave balances)");
  });

  it("a failed name read says the name was not loaded rather than a dash", async () => {
    tables = { ...healthy(), employees: failing() };
    const html = await render();
    expect(html).toContain("Name not loaded");
  });
});

describe("Approvals page: Recovery Leave cards for the people who decide (A15)", () => {
  const request = { id: "rc1", employee_id: "e-app", attendance_record_id: null, work_date: "2027-01-09", event_type: "standard", proposed_days: 1, corrected_at: null, work_mode: "site_work", project_name: "Project X", project_lead_employee_id: "e-mgr", applicant_route: "employee_lead_then_hr", needs_policy_review: false, routing_issue: null, recovery_window_id: null, consumption_ack_at: null };
  const inboxRow = (over: Record<string, unknown> = {}) => ({ ...request, approval_id: "a9", step_order: 1, workflow_id: null, approver_id: "u1", queue_roles: null, approval_created_at: "2026-11-01", employee_name: "Aisha Khan", company_id: "c1", country_code: "AE", ...over });
  const leadStep = { id: "a9", entity_type: "recovery_credit", entity_id: "rc1", step_order: 1, workflow_id: null, approver_id: "u1", queue_roles: null, created_at: "2026-11-01" };
  const base = (): Record<string, FakeResult> => ({ ...healthy(), approvals: rows([leadStep]), employees: rows([{ id: "e-mgr", first_name: "Leo", last_name: "Lead", company_id: "c1", country_code: "AE" }]) });
  const queueInbox = () => inboxRow({ approver_id: null, queue_roles: ["ceo", "cto"], applicant_route: "hr_admin_ceo_cto_queue", project_lead_employee_id: null });

  it("a project lead sees the applicant's name even though the lead cannot read that employee row", async () => {
    tables = { ...base(), recovery_credit_requests: rows([request]) };
    rpcs = { recovery_decider_inbox: rows([inboxRow()]) };
    const html = await render();
    expect(html).toContain("Aisha Khan");
    expect(html).not.toContain("Could not load");
  });

  it("a CEO deciding an HR Admin's request on the shared queue gets the card although neither the queue row nor the request row is readable to them", async () => {
    grants = [{ role: "ceo", companyId: "c1" }];
    tables = { ...healthy(), approvals: rows([]), employees: rows([]), recovery_credit_requests: rows([]) };
    rpcs = { recovery_decider_inbox: rows([queueInbox()]) };
    const html = await render();
    expect(html).toContain("Aisha Khan");
    expect(html).toContain("Shared CEO/CTO queue");
    expect(html).not.toContain("Nothing waiting on you");
  });

  it("a step the table already lists is not shown twice when the inbox lists it too", async () => {
    tables = { ...base(), recovery_credit_requests: rows([request]) };
    rpcs = { recovery_decider_inbox: rows([inboxRow()]) };
    const html = await render();
    expect(html.match(/Aisha Khan/g)).toHaveLength(1);
  });

  it("a CEO of another company is not offered it by the database, so no card and 'nothing waiting' is the true answer", async () => {
    grants = [{ role: "ceo", companyId: "c2" }];
    tables = { ...healthy(), approvals: rows([]), employees: rows([]), recovery_credit_requests: rows([]) };
    rpcs = { recovery_decider_inbox: rows([]) };
    const html = await render();
    expect(html).not.toContain("Aisha Khan");
    expect(html).toContain("Nothing waiting on you right now.");
  });

  it("a failed inbox read says so; it is never presented as nothing waiting", async () => {
    grants = [{ role: "ceo", companyId: "c1" }];
    tables = { ...healthy(), approvals: rows([]), employees: rows([]), recovery_credit_requests: rows([]) };
    rpcs = { recovery_decider_inbox: failing() };
    const html = await render();
    expect(html).toContain("Could not load part of your approvals (Recovery Leave approvals)");
    expect(html).not.toContain("Nothing waiting on you");
  });
  // HR Batch 1 (Q20): work recorded on a report's approved leave day is confirmed by the manager here.
  it("work recorded on a report's leave day is listed for the manager to confirm, and an empty queue is then not 'nothing waiting'", async () => {
    tables = { ...healthy(), approvals: rows([]) };
    rpcs = { ...rpcs, manager_leave_day_work_list: rows([{ request_id: "lr9", employee_id: "e1", employee_name: "Aisha Khan", local_date: "2026-11-03", recorded_minutes: 245, confirmed_days: null, confirmed_at: null, confirmed_by_me: null, note: null }]) };
    const html = await render();
    expect(html).toContain("Work recorded on approved leave");
    expect(html).toMatch(/Aisha Khan, Tue,? 3 Nov 2026/);
    expect(html).not.toContain("Nothing waiting on you");
  });

  it("when that list cannot be read the page says so; it is never shown as nothing to confirm", async () => {
    tables = { ...healthy(), approvals: rows([]) };
    rpcs = { ...rpcs, manager_leave_day_work_list: failing() };
    const html = await render();
    expect(html).toContain("Could not load part of your approvals (work recorded on leave days)");
    expect(html).not.toContain("Nothing waiting on you");
  });
});

// HR Batch 1 round 2 (owner answer Q12): the person deciding is told when a request was sent after its first day, and that HR handles one more than seven days back.
describe("Approvals page: a leave request for dates that had already begun (Q12)", () => {
  const withSent = (createdAt: string | null) => { tables = { ...tables, leave_requests: rows([{ id: "lr1", employee_id: "e1", leave_type_code: "annual", start_date: "2026-12-01", end_date: "2026-12-05", total_days: 5, reason: "Was travelling", created_at: createdAt }]) }; };
  it("sent before its first day: nothing is added", async () => {
    withSent("2026-11-20T08:00:00Z");
    expect(await render()).not.toContain("leave-sent-late");
  });
  it("sent within seven days after its first day: said as a correction, next to the person's reason", async () => {
    withSent("2026-12-04T08:00:00Z");
    const html = await render();
    expect(html).toContain("Was travelling");
    expect(html).toMatch(/data-testid="leave-sent-late"[^>]*>Sent 3 days after its first day \(a correction within seven days\)\./);
  });
  it("sent more than seven days after: says HR handles it and that it is on HR's work list; the request is still shown to decide", async () => {
    withSent("2026-12-12T08:00:00Z");
    const html = await render();
    expect(html).toMatch(/data-testid="leave-sent-late"[^>]*>Sent 11 days after its first day, which is more than seven days back: HR handles requests this far back/);
    expect(html).toContain("Aisha Khan");
  });
  it("the day it was sent is the employee's own calendar day (20:30 UTC on the 8th is the 9th in the UAE: eight days back)", async () => {
    withSent("2026-12-08T20:30:00Z");
    expect(await render()).toMatch(/Sent 8 days after its first day, which is more than seven days back/);
  });
});

// Payroll roles (row 96 block B10): the payroll runs waiting for the reader's ROLE come from the database's own list and are decided on the run.
describe("Approvals: payroll runs to decide", () => {
  const viewer = { is_hr: false, is_finance: false, is_executive: true, can_prepare: false, can_submit: false, can_record_review: false, can_decide: true, can_approve: true, approve_blocked_because: null, alternates: null, can_replace: false, can_export: false, can_mark_sent: false };
  const run = (over: Record<string, unknown> = {}) => ({
    run_id: "run-1", status: "pending_approval", stage: "executive", version: "v1", period_year: 2041, period_month: 6, company_id: "c1", company: "Fictional Alder LLC", prepared_by: "Fictional Hr", prepared_at: null, submitted_by: "Fictional Hr", submitted_at: null,
    finance_checked_by: "Fictional Finance", finance_checked_at: null, changed_since_finance_check: false, authorised_by: null, authorised_at: null, sent_by: null, sent_at: null, open_review_cases: 0, leave_reviews_waiting: 0, changed_cases: 0, material_changes: 0,
    totals: [{ currency: "AED", total: 12500, lines: 3, people: 2 }, { currency: "PLN", total: 800.5, lines: 1, people: 1 }], history: [], next_people: ["Fictional Ceo", "Fictional Cto"], replaces_run_id: null, replaced_by_run_id: null, viewer, ...over,
  });
  const noOther = () => { tables = { ...tables, approvals: rows([]) }; };

  it.each(["ceo", "cto"])("the %s sees the run waiting for the final approval, with totals by currency, and decides it on the run (no button here)", async (role) => {
    noOther();
    grants = [{ role, companyId: "c1" }];
    rpcs = { ...rpcs, payroll_runs_to_decide: row([run()]) };
    const html = await render();
    expect(html).toContain('data-testid="payroll-to-decide"');
    expect(html).toContain("Fictional Alder LLC: 6/2041");
    expect(html).toContain("The final approval (CEO or CTO)");
    expect(html).toContain("AED 12,500.00 (2 people, 3 lines) · PLN 800.50 (1 person, 1 line)");
    expect(html).toContain('href="/payroll/run-1"');
    expect(html).toContain("both see the same run here until one of them decides");
    expect(html).not.toContain(">Decide<"); // decided on the run, where the figures are
    expect(html).not.toContain("Nothing is waiting");
  });

  it("Finance sees the run waiting for its check; a conflicted reader is told they can only return it, and why", async () => {
    noOther();
    grants = [{ role: "finance", companyId: "c1" }];
    rpcs = { ...rpcs, payroll_runs_to_decide: row([run({ stage: "finance", status: "submitted", viewer: { ...viewer, is_executive: false, is_finance: true } }),
      run({ run_id: "run-2", stage: "finance", status: "submitted", viewer: { ...viewer, is_finance: true, can_approve: false, approve_blocked_because: "this run carries a change to your own pay" } })]) };
    const html = await render();
    expect(html).toContain("The Finance check");
    expect(html).toContain("You can check and forward it, or return it with a reason.");
    expect(html).toContain("You can return it, but not give its Finance check: this run carries a change to your own pay.");
  });

  it("a failed or unreadable list says it could not load, never 'nothing waiting'", async () => {
    noOther();
    grants = [{ role: "ceo", companyId: "c1" }];
    for (const answer of [failing(), row({ not: "a list" }), row([{ run_id: "x" }])]) {
      rpcs = { ...rpcs, payroll_runs_to_decide: answer };
      const html = await render();
      expect(html).toContain("payroll runs to decide");
      expect(html).toMatch(/could not/i);
      expect(html).not.toContain('data-testid="payroll-to-decide"');
    }
  });

  it("someone with none of the three roles is never asked for payroll runs, and an empty list draws nothing", async () => {
    noOther();
    grants = [{ role: "hr_admin", companyId: "c1" }];
    rpcs = { ...rpcs, payroll_runs_to_decide: () => { throw new Error("must not be asked"); } };
    expect(await render()).not.toContain("payroll-to-decide");
    grants = [{ role: "cto", companyId: "c1" }];
    rpcs = { ...rpcs, payroll_runs_to_decide: row([]) };
    expect(await render()).not.toContain("payroll-to-decide");
  });
});
