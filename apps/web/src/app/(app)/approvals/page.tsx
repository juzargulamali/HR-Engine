import { loadExpenseList } from "@/lib/expenses/data";
import { ExpenseCards } from "../reimbursements/expense-table";
import Link from "next/link";
import { claimAmount } from "@/lib/format/claim-amount";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { parseLeaveRequestImpact, sentLateLine, type LeaveRequestImpact } from "@/lib/leave/requestPreview";
import { LeaveImpactLines } from "@/components/leave/leave-impact-lines";
import { DecisionButtons } from "./decision-buttons";
import { RoundASections, loadRoundA } from "./round-a-sections";
import { RecoveryCreditDecisionForm } from "./recovery-credit-decision-form";
import { WorkOnLeaveConfirmations } from "./work-on-leave-confirmations";
import { parseManagerLeaveDayWork } from "@/lib/attendance/leave-day-review";
import { RecoveryWindowEvidence, type WindowEvidenceData } from "./recovery-window-evidence";
import { getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import { CLASSIFICATION_LABELS, ROUTE_LABELS, formatHoursMinutes } from "@/lib/recovery/labels";
import { ClickableRow } from "@/components/workspace/clickable-row";
import { LoadError } from "@/components/workspace/states";
import { isQueueDecisionEligible, loadMyStaleApprovalIds, withoutStale } from "@/lib/approvals/pending";
import { Alert } from "@/components/ui/alert";
import { logServerError } from "@/lib/log";
import { waitingAgeText } from "@/lib/my-day/waiting";
import { PersonalCorrectionsSection, loadPersonalCorrectionsToActOn } from "./personal-corrections-section";
import { PayChangeApprovalsCard, loadPayChangeApprovals } from "../employees/[id]/pay-change-approvals";
import { LeaveRequestsWaitingOnHr, loadLeaveRequestsWaitingOnHr } from "./leave-hr-section";
import { LeaveSecondReviews, loadLeaveSecondReviews } from "./leave-second-review-section";
import { LeavePayDifferences, loadLeavePayDifferences } from "./leave-pay-differences-section";
import { PayrollSendExceptions, loadPayrollSendExceptions, type PayrollSendExceptionsLoad } from "./payroll-send-exceptions-section";
import { ExecutiveLeaveNotices, loadExecutiveLeaveNotices } from "./executive-leave-notices";
import { ResignationNotices, loadResignationNotices } from "./resignation-notices";
import { RecordNotices, loadRecordNotices } from "./record-notices";
import { LeaveAdvanceRechecksForHr, loadLeaveAdvanceRechecksForHr } from "./leave-advance-recheck-section";
import { RecoveryCreditsWaitingOnHr, loadRecoveryCreditsWaitingOnHr } from "./recovery-credits-waiting";
import { LeaveChangesSection, leaveChangesEmpty, loadLeaveChangesToActOn } from "./leave-change-section";
import { leaveWaitingLines, parseLeaveWaitingState, type LeaveWaitingState } from "@/lib/leave/waiting";
import { parsePayrollRunsToDecide, payrollTotalsText, type PayrollRunState } from "@/lib/payroll/run-state";
import { leaveTypeLabel } from "@/lib/leave/type-label";
import { dateText } from "@/lib/projects/format";
import { ApprovalsHead, MyRequestsView, ReviewedView, WaitingView, approvalsSummary, approvalsTab } from "./views";
import { sectionActions } from "./my-actions";
import { SimplificationSections } from "./simplification-sections";
import { loadSimplification, simplificationFailed } from "@/lib/approvals/simplification";
import { viewerTimeZone } from "@/lib/format/business-date";

export const metadata = { title: "Approvals" };

/** Completed and next steps of one card; the step that is open is the decision in front of the reader. */
function StepLine({ chain }: { chain?: { done: string | null; then: string | null } }) {
  if (!chain?.done && !chain?.then) return null;
  return <p className="text-xs text-muted-foreground" data-testid="step-line">{chain.done ? `Done: ${chain.done}. ` : ""}Now: your decision.{chain.then ? ` After that: ${chain.then}.` : ""}</p>;
}

/** One line for a person whose Approve or Reject met a step that was no longer open (see DecisionButtons). */
const UPDATED_NOTICE: Record<string, string> = {
  withdrawn: "That request was cancelled by the person who sent it, so there was nothing to decide. This list is up to date.",
  closed: "That request was already decided or closed, so nothing was changed. This list is up to date.",
  // Leave QA: the outcome of a second review of a leave request (decideLeaveSecondReview).
  review_agreed: "You agreed. The request can now be approved by its reviewer; you have approved nothing yourself.",
  // Late leave payroll corrections: what the database recorded for the months Finance spoke about.
  review_agreed_needs_hr: "You agreed, and your pay figure is recorded as a proposal. Nothing is carried to payroll yet: HR first confirms how this leave is recorded, then you verify the figure under \"Leave pay differences\" below.",
  review_agreed_held: "You agreed. The leave request can go on. The payroll run of the month you said differs, or could not judge, is now on hold: see \"Leave pay differences\" below.",
  review_agreed_carried: "You agreed. The pay difference is recorded and is carried once, as a locked line, to the next payroll run after the leave is approved.",
  finding_settled: "Saved. That leave pay difference is settled.",
  finding_carried: "Saved. The verified figure is carried once, as a locked line, to the next payroll run.",
  finding_needs_hr: "Saved as your proposal. Nothing is carried yet: HR first confirms how this leave is recorded.",
  finding_released: "Saved. The approved run is released as it was approved, with your reason. The difference stays open here until you reconcile it.",
  finding_hr_confirmed: "You confirmed how this leave is recorded. Finance now verifies the figure; nothing is carried until then.",
  finding_hr_disputed: "You disputed how this leave is recorded. Finance sees your note; nothing is carried.",
  correction_withdrawn: "Withdrawn. That figure is no longer carried, and the difference is open again here so that the right figure can be recorded.",
  correction_withdrawn_return: "Withdrawn. The payroll run it is on still shows the line and can no longer be forwarded or approved: return that run so that HR prepares it again.",
  review_declined: "You declined. The request is kept and cannot be approved as it is: its reviewer can reject it, or the employee can cancel it. Tell the employee the reason yourself, in private.",
};

export default async function ApprovalsPage({ searchParams }: { searchParams?: Promise<{ updated?: string; tab?: string }> } = {}) {
  const params = (await searchParams) ?? {};
  const updatedNotice = UPDATED_NOTICE[params.updated ?? ""] ?? null;
  const tab = approvalsTab(params.tab);
  const session = await getCurrentSession();
  if (!session) return null;

  const supabase = await createClient();
  if (tab === "waiting") {
    return (
      <div className="space-y-6">
        <ApprovalsHead tab={tab} />
        {session ? <WaitingView supabase={supabase} grants={session.grants ?? []} /> : null}
      </div>
    );
  }
  if (tab !== "me") {
    return (
      <div className="space-y-6">
        <ApprovalsHead tab={tab} />
        {tab === "mine" ? <MyRequestsView supabase={supabase} employeeId={session.employeeId} /> : <ReviewedView supabase={supabase} userId={session.userId} timeZone={await viewerTimeZone(supabase, session.employeeId)} payrollLink={(session.grants ?? []).some((g) => ["hr_admin", "finance", "ceo", "cto"].includes(g.role))} />}
      </div>
    );
  }
  // A read that fails is never shown as "nothing waiting": the page says it could not load (the whole page when the approvals
  // themselves failed, a notice when only a lookup did), and every row it can still show stays.
  const failedReads: string[] = [];
  const track = (what: string, error: { message: string } | null | undefined) => {
    if (!error) return;
    if (!failedReads.includes(what)) failedReads.push(what);
    logServerError({ route: "/approvals", operation: `load ${what}` }, error);
  };
  // approver_id is null for a QUEUE step — the legacy role_queue:% mechanism
  // (still used by manual/overnight-family recovery_credit until the
  // cutover script runs) and the new self-clock queue_roles mechanism (see
  // approvals.queue_roles' own doc comment in schema.sql). Without also
  // fetching those, no queue-routed recovery credit — old OR new — would
  // ever show up here for anyone. RLS (approvals_select) already narrows
  // this to rows the viewer either decides or merely watches; the
  // eligibility filtering below (queueDecisionEligible) narrows further, to
  // "waiting on YOUR decision" specifically, matching every other entity
  // type's own approver_id-only semantics.
  // Steps whose expense claim or timesheet was cancelled or closed (rows from before cancelling closed its approval) are not waiting on anyone:
  // the same list every count uses leaves them out. If that list cannot be read the page says it could not load.
  let staleIds: string[] = [];
  let staleError: { message: string } | null = null;
  try {
    staleIds = await loadMyStaleApprovalIds(supabase);
  } catch (e) {
    staleError = { message: e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e) };
  }
  const [{ data: ownApprovals, error: ownApprovalsError }, { data: deciderRows, error: deciderError }] = await Promise.all([
    withoutStale(
      supabase
        .from("approvals")
        .select("id, entity_type, entity_id, step_order, workflow_id, approver_id, queue_roles, created_at")
        .eq("decision", "pending")
        .or(`approver_id.eq.${session.userId},approver_id.is.null`),
      staleIds,
    ).order("created_at", { ascending: true }),
    // The Recovery Leave steps this person decides NOW, with the minimum their card shows. The tables' own policies hide some of them (a CEO / CTO cannot read an HR
    // Admin's request on the shared queue, nor its queue approval; a project lead cannot read the applicant's name): the database function checks the authority itself.
    supabase.rpc("recovery_decider_inbox"),
  ]);
  const approvalsError = ownApprovalsError ?? staleError;
  track("Recovery Leave approvals", deciderError);
  // One list: what the table lets this person read, plus the inbox steps it did not (a queue step is still checked below against the person's own roles).
  const approvals = approvalsError
    ? ownApprovals
    : [
        ...(ownApprovals ?? []),
        ...(deciderRows ?? [])
          .filter((d) => !(ownApprovals ?? []).some((a) => a.id === d.approval_id))
          .map((d) => ({ id: d.approval_id, entity_type: "recovery_credit" as const, entity_id: d.id, step_order: d.step_order, workflow_id: d.workflow_id, approver_id: d.approver_id, queue_roles: d.queue_roles, created_at: d.approval_created_at })),
      ].sort((a, b) => a.created_at.localeCompare(b.created_at));

  if (approvalsError) {
    logServerError({ route: "/approvals", operation: "load pending approvals" }, approvalsError);
    return (
      <div className="space-y-6">
        <ApprovalsHead tab="me" />
        <LoadError what="your approvals" retryHref="/approvals" />
      </div>
    );
  }

  // Work recorded on an approved leave day of someone who reports to this person: the manager confirms how much was worked (HR restores at most that).
  // A list that cannot be read is reported with the other failed reads; it is never shown as "nothing to confirm".
  const { data: workOnLeaveData, error: workOnLeaveError } = await supabase.rpc("manager_leave_day_work_list");
  const workOnLeave = workOnLeaveError ? null : parseManagerLeaveDayWork(workOnLeaveData);
  track("work recorded on leave days", workOnLeaveError ?? (workOnLeave === null ? { message: "unexpected shape" } : null));
  const workToConfirm = (workOnLeave ?? []).filter((r) => r.confirmed_days === null);

  const idsOf = (entityType: string) => (approvals ?? []).filter((a) => a.entity_type === entityType).map((a) => a.entity_id);

  const leaveRequestIds = idsOf("leave_request");
  const claimIds = idsOf("reimbursement_claim");
  const timesheetIds = idsOf("timesheet");
  const letterIds = idsOf("generated_letter");
  const recoveryCreditIds = idsOf("recovery_credit");

  const [{ data: requests, error: requestsError }, { data: claims, error: claimsError }, { data: timesheets, error: timesheetsError }, { data: letters, error: lettersError }, { data: directRecoveryRequests, error: recoveryError }] =
    await Promise.all([
      leaveRequestIds.length > 0
        ? supabase.from("leave_requests").select("id, employee_id, leave_type_code, start_date, end_date, total_days, reason, created_at").in("id", leaveRequestIds)
        : Promise.resolve({ data: [] as never[], error: null }),
      claimIds.length > 0
        ? supabase.from("reimbursement_claims").select("id, employee_id, claim_date, currency, total_amount").in("id", claimIds)
        : Promise.resolve({ data: [] as never[], error: null }),
      timesheetIds.length > 0
        ? supabase.from("timesheets").select("id, employee_id, period_start, period_end").in("id", timesheetIds)
        : Promise.resolve({ data: [] as never[], error: null }),
      letterIds.length > 0
        ? supabase.from("generated_letters").select("id, employee_id, template_id").in("id", letterIds)
        : Promise.resolve({ data: [] as never[], error: null }),
      recoveryCreditIds.length > 0
        ? supabase
            .from("recovery_credit_requests")
            .select(
              "id, employee_id, attendance_record_id, work_date, event_type, proposed_days, corrected_at, work_mode, project_name, project_lead_employee_id, applicant_route, needs_policy_review, routing_issue, recovery_window_id, consumption_ack_at",
            )
            .in("id", recoveryCreditIds)
        : Promise.resolve({ data: [] as never[], error: null }),
    ]);

  track("leave requests", requestsError);
  track("reimbursement claims", claimsError);
  track("timesheets", timesheetsError);
  track("letters", lettersError);
  track("Recovery Leave requests", recoveryError);

  // The requests this person can read themselves, plus the ones they decide but may not read (their applicant's name and company come with them).
  const recoveryRequests = [
    ...(directRecoveryRequests ?? []),
    ...(deciderRows ?? [])
      .filter((d) => !(directRecoveryRequests ?? []).some((r) => r.id === d.id))
      .map((d) => ({
        id: d.id, employee_id: d.employee_id, attendance_record_id: d.attendance_record_id, work_date: d.work_date, event_type: d.event_type,
        proposed_days: d.proposed_days, corrected_at: d.corrected_at, work_mode: d.work_mode, project_name: d.project_name,
        project_lead_employee_id: d.project_lead_employee_id, applicant_route: d.applicant_route, needs_policy_review: d.needs_policy_review,
        routing_issue: d.routing_issue, recovery_window_id: d.recovery_window_id, consumption_ack_at: d.consumption_ack_at,
      })),
  ];

  // recovery_credit_requests.work_date/proposed_days are the CURRENT
  // (possibly HR-corrected) values — the ORIGINAL, unedited hours come from
  // the linked attendance_records row, so the approval screen can show
  // original vs. corrected side by side without ever overwriting the
  // evidence.
  const attendanceRecordIds = [...new Set((recoveryRequests ?? []).map((r) => r.attendance_record_id).filter((id): id is string => id !== null))];
  const { data: attendanceRecords, error: attendanceError } =
    attendanceRecordIds.length > 0
      ? await supabase
          .from("attendance_records")
          .select("id, work_date, hours_worked, active_hours_after_midnight, source")
          .in("id", attendanceRecordIds)
      : { data: [] as never[], error: null };
  track("attendance evidence", attendanceError);
  const attendanceById = new Map((attendanceRecords ?? []).map((a) => [a.id, a]));

  const templateIds = [...new Set((letters ?? []).map((l) => l.template_id))];
  const { data: templates, error: templatesError } =
    templateIds.length > 0 ? await supabase.from("letter_templates").select("id, name").in("id", templateIds) : { data: [] as never[], error: null };
  track("letter names", templatesError);
  const templateName = new Map((templates ?? []).map((t) => [t.id, t.name]));

  const employeeIds = [
    ...new Set(
      [...(requests ?? []), ...(claims ?? []), ...(timesheets ?? []), ...(letters ?? []), ...(recoveryRequests ?? [])].map((r) => r.employee_id),
    ),
  ];
  const { data: employees, error: employeesError } =
    employeeIds.length > 0
      ? await supabase.from("employees").select("id, first_name, last_name, company_id, country_code").in("id", employeeIds)
      : { data: [] as never[], error: null };
  track("employee names", employeesError);
  const employeeById = new Map((employees ?? []).map((e) => [e.id, e]));
  // A person the viewer decides for but may not read in `employees`: the name, company and country the database hands over with the request.
  for (const d of deciderRows ?? []) {
    if (!employeeById.has(d.employee_id)) employeeById.set(d.employee_id, { id: d.employee_id, first_name: d.employee_name, last_name: "", company_id: d.company_id, country_code: d.country_code });
  }
  const employeeName = (id: string) => {
    const e = employeeById.get(id);
    return e ? `${e.first_name} ${e.last_name}`.trim() : employeesError ? "Name not loaded" : "—";
  };

  // ---- Window-based Recovery Leave requests: the full evidence an approver needs ----
  const windowRequests = (recoveryRequests ?? []).filter((r) => r.recovery_window_id);
  const windowIds = [...new Set(windowRequests.map((r) => r.recovery_window_id!))];
  const [{ data: windowRows, error: windowError }, { data: allocationRows, error: allocationError }, { data: revisionRows, error: revisionError }, { data: stepRows, error: stepError }] = await Promise.all([
    windowIds.length > 0
      ? supabase
          .from("recovery_windows")
          .select(
            "id, period_id, window_index, window_start, window_end, starting_local_date, classification, holiday_name, recorded_seconds, status, closed_reason, entitlement_days, review_flags, hr_verification_required, hr_verified_at, hr_verification_note, revision_no, policy_version_id",
          )
          .in("id", windowIds)
      : Promise.resolve({ data: [] as never[], error: null }),
    windowIds.length > 0
      ? supabase
          .from("recovery_window_allocations")
          .select("id, window_id, session_id, work_mode, project_name, project_lead_employee_id, alloc_start, alloc_end, seconds")
          .in("window_id", windowIds)
          .order("alloc_start")
      : Promise.resolve({ data: [] as never[], error: null }),
    windowIds.length > 0
      ? supabase
          .from("recovery_window_revisions")
          .select("window_id, revision_no, recorded_seconds, entitlement_days, reason, origin, created_at")
          .in("window_id", windowIds)
          .order("revision_no")
      : Promise.resolve({ data: [] as never[], error: null }),
    windowRequests.length > 0
      ? supabase
          .from("approvals")
          .select("entity_id, step_order, decision, queue_roles, approver_id")
          .eq("entity_type", "recovery_credit")
          .in("entity_id", windowRequests.map((r) => r.id))
          .order("step_order")
      : Promise.resolve({ data: [] as never[], error: null }),
  ]);
  track("Recovery Leave evidence", windowError ?? allocationError ?? revisionError ?? stepError);
  const periodIds = [...new Set((windowRows ?? []).map((w) => w.period_id))];
  const sessionIdsForWindows = [...new Set((allocationRows ?? []).map((a) => a.session_id))];
  const policyIds = [...new Set((windowRows ?? []).map((w) => w.policy_version_id))];
  const [{ data: periodRows, error: periodError }, { data: sessionHrRows, error: sessionHrError }, { data: policyRows, error: policyError }, { data: correctionRows, error: correctionError }] = await Promise.all([
    periodIds.length > 0 ? supabase.from("recovery_periods").select("id, started_at, rules").in("id", periodIds) : Promise.resolve({ data: [] as never[], error: null }),
    sessionIdsForWindows.length > 0 ? supabase.from("attendance_sessions").select("id, recorded_by_hr").in("id", sessionIdsForWindows) : Promise.resolve({ data: [] as never[], error: null }),
    policyIds.length > 0 ? supabase.from("policy_versions").select("id, version_no").in("id", policyIds) : Promise.resolve({ data: [] as never[], error: null }),
    sessionIdsForWindows.length > 0
      ? supabase
          .from("attendance_session_corrections")
          .select("id, session_id, reason, created_at, original_clock_in_at, original_clock_out_at, corrected_clock_in_at, corrected_clock_out_at, actor_id")
          .in("session_id", sessionIdsForWindows)
          .order("created_at")
      : Promise.resolve({ data: [] as never[], error: null }),
  ]);
  track("Recovery Leave evidence", periodError ?? sessionHrError ?? policyError ?? correctionError);
  const leadAndActorIds = [
    ...new Set([
      ...(allocationRows ?? []).map((a) => a.project_lead_employee_id).filter((id): id is string => !!id),
    ]),
  ];
  const actorUserIds = [...new Set((correctionRows ?? []).map((c) => c.actor_id))];
  const [{ data: leadEmployees, error: leadError }, { data: actorEmployees, error: actorError }] = await Promise.all([
    leadAndActorIds.length > 0 ? supabase.from("employees").select("id, first_name, last_name").in("id", leadAndActorIds) : Promise.resolve({ data: [] as never[], error: null }),
    actorUserIds.length > 0 ? supabase.from("employees").select("user_id, first_name, last_name").in("user_id", actorUserIds) : Promise.resolve({ data: [] as never[], error: null }),
  ]);
  track("Recovery Leave evidence", leadError ?? actorError);
  const leadNameById = new Map((leadEmployees ?? []).map((e) => [e.id, `${e.first_name} ${e.last_name}`]));
  const actorNameByUser = new Map((actorEmployees ?? []).map((e) => [e.user_id, `${e.first_name} ${e.last_name}`]));
  const windowById = new Map((windowRows ?? []).map((w) => [w.id, w]));
  const periodById = new Map((periodRows ?? []).map((p) => [p.id, p]));
  const policyVersionById = new Map((policyRows ?? []).map((p) => [p.id, p.version_no]));
  const hrSessionIds = new Set((sessionHrRows ?? []).filter((s) => s.recorded_by_hr).map((s) => s.id));
  const blockerEntries = await Promise.all(
    windowRequests.map(async (r) => {
      const blocker = await supabase.rpc("get_recovery_request_blocker", { p_request_id: r.id });
      track("Recovery Leave checks", blocker.error);
      return [r.id, blocker.data ?? null] as const;
    }),
  );
  const blockerByRequest = new Map(blockerEntries);
  // Which of these hours are still unverified and may be verified by this person in the same action as the decision (row 128).
  const reviewFacts = windowRequests.length > 0
    ? await (supabase as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }).rpc("recovery_review_facts", { p_request_ids: windowRequests.map((r) => r.id) })
    : { data: [], error: null };
  track("Recovery Leave checks", reviewFacts.error && reviewFacts.error.code !== "PGRST202" && reviewFacts.error.code !== "42883" ? reviewFacts.error : null);
  const verifyByRequest = new Map(((Array.isArray(reviewFacts.data) ? reviewFacts.data : []) as { request_id: string; revision: number; recorded_seconds: number; needs_verification: boolean; can_verify: boolean }[])
    .filter((f) => f.needs_verification && f.can_verify).map((f) => [f.request_id, { revision: f.revision, recordedHours: formatHoursMinutes(Number(f.recorded_seconds)) }]));

  // Original hours for SELF-CLOCK requests of the previous (same-day) calculation: summed from the
  // employee's own clock segments for that local date — previously these showed a blank "—".
  const legacySelfClock = (recoveryRequests ?? []).filter((r) => r.attendance_record_id === null && !r.recovery_window_id);
  const legacyEmployeeIds = [...new Set(legacySelfClock.map((r) => r.employee_id))];
  const { data: legacySegments, error: segmentsError } =
    legacyEmployeeIds.length > 0
      ? await supabase
          .from("attendance_segments")
          .select("employee_id, segment_start, segment_end")
          .in("employee_id", legacyEmployeeIds)
          .not("segment_end", "is", null)
          .gte("segment_start", new Date(Math.min(...legacySelfClock.map((r) => new Date(`${r.work_date}T00:00:00Z`).getTime())) - 26 * 3600_000).toISOString())
          .lte("segment_start", new Date(Math.max(...legacySelfClock.map((r) => new Date(`${r.work_date}T00:00:00Z`).getTime())) + 50 * 3600_000).toISOString())
      : { data: [] as { employee_id: string; segment_start: string; segment_end: string | null }[], error: null };
  track("clock evidence", segmentsError);
  function selfClockRecordedHours(request: { employee_id: string; work_date: string }): number | null {
    const tz = resolveCountryTimeZone(employeeById.get(request.employee_id)?.country_code);
    const seconds = (legacySegments ?? [])
      .filter((sg) => sg.employee_id === request.employee_id && sg.segment_end && getBusinessDateString(tz, new Date(sg.segment_start)) === request.work_date)
      .reduce((sum, sg) => sum + (new Date(sg.segment_end!).getTime() - new Date(sg.segment_start).getTime()) / 1000, 0);
    return seconds > 0 ? Math.round((seconds / 3600) * 100) / 100 : null;
  }

  // "Insufficient balance" is a warning shown to the approver, not a block
  // on submission — nothing stops a manager from knowingly approving
  // unpaid/negative leave, this just makes sure they're not doing it
  // unknowingly. Approximates decide_leave_approval()'s own deduction
  // logic: total available = the leave type's own ledger balance, plus
  // comp-day balance if deduction_priority_rules routes this leave type
  // through comp-day for the employee's company/country as of the
  // request's start date.
  const leaveTypeCodes = [...new Set((requests ?? []).map((r) => r.leave_type_code))];
  const [{ data: leaveBalances, error: leaveBalanceError }, { data: compDayBalances, error: compDayError }, { data: deductionRules, error: rulesError }] = await Promise.all([
    employeeIds.length > 0 && leaveTypeCodes.length > 0
      ? supabase.from("leave_balances").select("employee_id, leave_type_code, balance_days").in("employee_id", employeeIds).in("leave_type_code", leaveTypeCodes)
      : Promise.resolve({ data: [] as never[], error: null }),
    // The ONE spendable Recovery figure (comp_day_spendable_many): expired days excluded and cancellations returned to the credit they came from, exactly what the approval itself will use.
    // At most 500 people per call; the page lists far fewer, but it chunks anyway so the bound holds.
    employeeIds.length > 0
      ? (async () => {
          const out: { employee_id: string; spendable: number | string | null }[] = [];
          for (let i = 0; i < employeeIds.length; i += 200) {
            const { data, error } = await supabase.rpc("comp_day_spendable_many", { p_employee_ids: employeeIds.slice(i, i + 200) });
            if (error) return { data: null, error };
            out.push(...((data ?? []) as { employee_id: string; spendable: number | string | null }[]));
          }
          return { data: out, error: null };
        })()
      : Promise.resolve({ data: [] as { employee_id: string; spendable: number | string | null }[], error: null }),
    leaveTypeCodes.length > 0
      ? supabase.from("deduction_priority_rules").select("company_id, country_code, leave_type_code, source_ledger, effective_from").in("leave_type_code", leaveTypeCodes)
      : Promise.resolve({ data: [] as never[], error: null }),
  ]);
  // When a balance read failed the page cannot tell enough from short, so it says that instead of flagging every request.
  // A person whose spendable figure did not come back (or came back NULL) cannot be checked: that is "could not load", never a zero that flags or clears the request.
  const compDayMissing = employeeIds.some((id) => !(compDayBalances ?? []).some((b) => b.employee_id === id && b.spendable !== null && b.spendable !== undefined));
  const balanceCheckFailed = !!(leaveBalanceError || compDayError || rulesError || compDayMissing);
  track("leave balances", leaveBalanceError ?? compDayError ?? rulesError);
  const leaveBalanceByKey = new Map((leaveBalances ?? []).map((b) => [`${b.employee_id}:${b.leave_type_code}`, Number(b.balance_days)]));
  const compDayBalanceByEmployee = new Map((compDayBalances ?? []).map((b) => [b.employee_id, Number(b.spendable ?? 0)]));

  function hasInsufficientBalance(request: { employee_id: string; leave_type_code: string; start_date: string; total_days: number | string }): boolean {
    const employee = employeeById.get(request.employee_id);
    if (!employee || balanceCheckFailed) return false;
    const leaveBalance = leaveBalanceByKey.get(`${request.employee_id}:${request.leave_type_code}`) ?? 0;
    // Mirrors decide_leave_approval(): only the funding sources CONFIGURED for this leave type (for this employee's company/country as of the
    // start date) can be spent. A leave type with no configured rule falls back to its own leave ledger (annual, sick); a type that has rules
    // (Recovery Leave: comp days only) never spends a leave-ledger balance, so a stray ledger balance must not hide the shortfall.
    const matchingRules = (deductionRules ?? []).filter(
      (r) =>
        r.leave_type_code === request.leave_type_code &&
        r.effective_from <= request.start_date &&
        (r.company_id === employee.company_id || (r.company_id === null && r.country_code === employee.country_code)),
    );
    const usesCompDay = matchingRules.some((r) => r.source_ledger === "comp_day");
    const usesLeaveLedger = matchingRules.length === 0 || matchingRules.some((r) => r.source_ledger === "leave_ledger");
    const available = (usesLeaveLedger ? leaveBalance : 0) + (usesCompDay ? (compDayBalanceByEmployee.get(request.employee_id) ?? 0) : 0);
    return Number(request.total_days) > available;
  }

  // HR Batch 1 (Q28, LEAVE-07, LEAVE-12): what each waiting leave request does to the person's balance, from the database (leave_request_impact: available, waiting,
  // booked, left if approved, confirmed or provisional, advance). Read with the approver's own session; a request whose figures cannot be read says so, never zero.
  const impactById = new Map<string, LeaveRequestImpact | null>(
    await Promise.all(
      (requests ?? []).map(async (r): Promise<[string, LeaveRequestImpact | null]> => {
        try {
          const { data, error } = await supabase.rpc("leave_request_impact", { p_request_id: r.id });
          return [r.id, error ? null : parseLeaveRequestImpact(data)];
        } catch {
          return [r.id, null];
        }
      }),
    ),
  );

  // HR Batch 1 correction (Q01, Recovery limit): what else a waiting leave request needs before it can be approved (HR's agreement to an advance, HR's decision
  // on a Recovery Leave exception), so the person deciding sees it before pressing Approve. `undefined` = not installed here (nothing is said); `null` = the read
  // failed (said on the row).
  const waitingById = new Map<string, LeaveWaitingState | null | undefined>(
    await Promise.all(
      (requests ?? []).map(async (r): Promise<[string, LeaveWaitingState | null | undefined]> => {
        try {
          const { data, error } = await supabase.rpc("leave_request_waiting_state", { p_request_id: r.id });
          if (error && (error.code === "42883" || error.code === "PGRST202")) return [r.id, undefined];
          return [r.id, error ? null : parseLeaveWaitingState(data)];
        } catch {
          return [r.id, null];
        }
      }),
    ),
  );
  // Leave requests of the HR Admin's companies that cannot move until HR does something (name a reviewer, agree to an advance, decide an exception).
  const leaveWaitingOnHr = await loadLeaveRequestsWaitingOnHr(supabase);
  // Remaining corrections (Q11, Q12): second reviews this person may decide (HR Admin; Finance for a closed period).
  const leaveSecondReviews = await loadLeaveSecondReviews(supabase);
  const leavePayDifferences = await loadLeavePayDifferences(supabase);
  // Round 2 (Q13): this person's unread notices that an all-companies CEO or CTO's own leave was processed when sent. For information only.
  const executiveLeaveNotices = await loadExecutiveLeaveNotices(supabase, session.userId);
  const resignationNotices = await loadResignationNotices(supabase, session.userId);
  const recordNotices = await loadRecordNotices(supabase, session.userId, session.employeeId);
  const leaveAdvanceRechecks = await loadLeaveAdvanceRechecksForHr(supabase);
  // Round 2: Recovery Leave days of the HR Admin's companies that cannot be used or expire until HR has reviewed them (on hold, or with no date).
  const recoveryCreditsWaiting = await loadRecoveryCreditsWaitingOnHr(supabase);
  // Round A: HR's final leave decisions, changes to records, pay authorisations and corrected last days.
  const ownZone = await viewerTimeZone(supabase, session.employeeId);
  const roundA = await loadRoundA(supabase, (session.grants ?? []).some((g) => (g.role === "ceo" || g.role === "cto") && g.companyId === null && g.countryCode === null));
  // HR Batch 1 round 2 (owner answer 14): changes to approved leave (cancel, new dates, unused days) that this person decides, or that wait on HR.
  const leaveChanges = await loadLeaveChangesToActOn(supabase);
  const expenseQueue = await loadExpenseList(supabase, "expense_my_queue");
  const simplification = await loadSimplification(supabase);
  track("expenses", expenseQueue === null ? { message: "failed" } : null);

  const requestById = new Map((requests ?? []).map((r) => [r.id, r]));
  const claimById = new Map((claims ?? []).map((c) => [c.id, c]));
  const timesheetById = new Map((timesheets ?? []).map((t) => [t.id, t]));
  const letterById = new Map((letters ?? []).map((l) => [l.id, l]));
  const recoveryRequestById = new Map((recoveryRequests ?? []).map((r) => [r.id, r]));

  // Legacy role_queue:% rows (still used by the manual/overnight family
  // until the cutover script runs — see approvals.queue_roles' own doc
  // comment) carry their role name on approval_workflow_steps, not on the
  // approvals row itself; only fetched for the rows that actually need it.
  const legacyQueueApprovals = (approvals ?? []).filter(
    (a) => a.entity_type === "recovery_credit" && a.queue_roles === null && a.workflow_id !== null,
  );
  const { data: legacyWorkflowSteps, error: workflowStepsError } =
    legacyQueueApprovals.length > 0
      ? await supabase
          .from("approval_workflow_steps")
          .select("workflow_id, step_order, approver_type")
          .in(
            "workflow_id",
            legacyQueueApprovals.map((a) => a.workflow_id!),
          )
      : { data: [] as { workflow_id: string; step_order: number; approver_type: string }[], error: null };
  track("approval routing", workflowStepsError);
  const legacyRoleByWorkflowStep = new Map(
    (legacyWorkflowSteps ?? [])
      .filter((s) => s.approver_type.startsWith("role_queue:"))
      .map((s) => [`${s.workflow_id}:${s.step_order}`, s.approver_type.replace("role_queue:", "")]),
  );

  // A leave step with no named approver is HR's final decision: it has its own card above and is never listed as a manager's step.
  const leaveApprovals = (approvals ?? []).filter((a) => a.entity_type === "leave_request" && a.approver_id !== null && requestById.has(a.entity_id));
  const claimApprovals = (approvals ?? []).filter((a) => a.entity_type === "reimbursement_claim" && claimById.has(a.entity_id));
  const timesheetApprovals = (approvals ?? []).filter((a) => a.entity_type === "timesheet" && timesheetById.has(a.entity_id));
  const letterApprovals = (approvals ?? []).filter((a) => a.entity_type === "generated_letter" && letterById.has(a.entity_id));
  // Payroll runs waiting for this person's ROLE, from the database's own list (payroll_runs_to_decide, row 96 B10): a Finance person sees the
  // runs waiting for the Finance check, and BOTH the CEO and the CTO see a run waiting for the final approval, whoever the step first named.
  // They are decided on the run page, never from this list. Asked only for a Finance, CEO or CTO role holder. A failed read is reported with
  // the other failed reads and is never shown as "nothing waiting".
  let payrollToDecide: PayrollRunState[] | null = [];
  if (session!.grants.some((g) => g.role === "finance" || g.role === "ceo" || g.role === "cto")) {
    const { data: payrollData, error: payrollDecideError } = await supabase.rpc("payroll_runs_to_decide");
    payrollToDecide = payrollDecideError ? null : parsePayrollRunsToDecide(payrollData);
    track("payroll runs to decide", payrollDecideError ?? (payrollToDecide === null ? { message: "unexpected shape" } : null));
  }

  // Payroll send exceptions (row 97): asked only for a Finance, CEO or CTO role holder, from the database's own list. A failed read is said.
  let payrollSendExceptions: PayrollSendExceptionsLoad = { state: "absent" };
  if (session!.grants.some((g) => g.role === "finance" || g.role === "ceo" || g.role === "cto")) {
    payrollSendExceptions = await loadPayrollSendExceptions(supabase);
    if (payrollSendExceptions.state === "failed") track("payroll send exceptions", { message: "unexpected shape" });
  }

  // A queue row (approver_id null — RLS also shows it to its own
  // BENEFICIARY, purely for tracking) only belongs on THIS "waiting on your
  // decision" page when the viewer actually holds one of its deciding
  // role(s) in the beneficiary's own company — mirrors has_role()/
  // decide_leave_approval()'s own authorization exactly, and matches every
  // other entity type's own approver_id-only semantics (a requester never
  // sees their own pending request here either). Self-decision is blocked
  // the same way decide_leave_approval() blocks it.
  function queueDecisionEligible(a: { entity_id: string; workflow_id: string | null; step_order: number; queue_roles: string[] | null }): boolean {
    const recoveryRequest = recoveryRequestById.get(a.entity_id);
    if (!recoveryRequest) return false;
    const legacyRole = legacyRoleByWorkflowStep.get(`${a.workflow_id}:${a.step_order}`);
    return isQueueDecisionEligible({
      roles: a.queue_roles ?? (legacyRole ? [legacyRole] : []),
      beneficiaryEmployeeId: recoveryRequest.employee_id,
      beneficiaryCompanyId: employeeById.get(recoveryRequest.employee_id)?.company_id,
      viewerEmployeeId: session!.employeeId,
      grants: session!.grants,
    });
  }

  const recoveryApprovals = (approvals ?? []).filter((a) => {
    if (a.entity_type !== "recovery_credit" || !recoveryRequestById.has(a.entity_id)) return false;
    // A non-null approver_id is a person-specific step — the query above
    // already filtered these to session.userId, so no further check is
    // needed. A null approver_id is a queue step (legacy role_queue:% or
    // the new queue_roles) and needs the eligibility check above.
    if (a.approver_id !== null) return true;
    return queueDecisionEligible(a);
  });

  // HR's own correction (adjust_recovery_credit_request()) is HR-Admin-only
  // server-side — hiding it from a project lead deciding their own
  // 'employee_lead_then_hr' step (who otherwise has no use for it) avoids
  // offering a control that would just fail.
  function isHrAdminFor(companyId: string | undefined): boolean {
    if (!companyId) return false;
    return session!.grants.some((g) => g.role === "hr_admin" && (g.companyId === null || g.companyId === companyId));
  }

  const EVENT_TYPE_CELL: Record<string, string> = {
    standard: "Weekend / holiday",
    overnight: "Overnight",
    window: "24-hour window",
    window_top_up: "Window top-up",
    window_reduction: "Window reduction",
  };

  const APPLICANT_ROUTE_LABELS: Record<string, string> = {
    employee_lead_then_hr: "Project lead → HR",
    manager_hr_direct: "Manager → HR",
    hr_admin_ceo_cto_queue: "Shared CEO/CTO queue",
    self_led_hr_direct: "Self-led → HR (independent review)",
  };

  const WORK_MODE_LABELS: Record<string, string> = {
    office: "Office",
    wfh: "WFH",
    site_work: "Site work",
    client_meeting: "Client meeting",
    business_travel: "Business travel",
  };

  // Self-clock recovery-credit candidates that never got routed at all
  // (awaiting_project_lead, or a resolved routing_issue such as "the named
  // lead has no HR Engine account") never have an approvals row — see
  // sync_attendance_recovery_for_day()'s own doc comment in schema.sql —
  // so they would otherwise be entirely invisible on this page. HR sees
  // them here as an UNRESOLVED review state, never silently dropped.
  const { data: unresolvedRecoveryRequestsRaw, error: unresolvedError } = await supabase
    .from("recovery_credit_requests")
    .select("id, employee_id, status, work_date, event_type, proposed_days, work_mode, project_name, applicant_route, awaiting_project_lead, routing_issue")
    .or("awaiting_project_lead.eq.true,routing_issue.not.is.null");
  track("unresolved Recovery Leave requests", unresolvedError);
  const unresolvedRecoveryRequests = (unresolvedRecoveryRequestsRaw ?? []).filter(
    (r) => !["cancelled", "rejected", "approved"].includes(r.status),
  );
  const unresolvedEmployeeIds = [...new Set(unresolvedRecoveryRequests.map((r) => r.employee_id))];
  const { data: unresolvedEmployees, error: unresolvedEmployeesError } =
    unresolvedEmployeeIds.length > 0
      ? await supabase.from("employees").select("id, first_name, last_name, company_id").in("id", unresolvedEmployeeIds)
      : { data: [] as { id: string; first_name: string; last_name: string; company_id: string }[], error: null };
  track("unresolved Recovery Leave requests", unresolvedEmployeesError);
  const unresolvedEmployeeById = new Map((unresolvedEmployees ?? []).map((e) => [e.id, e]));
  const visibleUnresolvedRequests = unresolvedRecoveryRequests.filter((r) => {
    const companyId = unresolvedEmployeeById.get(r.employee_id)?.company_id;
    return isHrAdminFor(companyId);
  });

  // Corrections an HR or Finance colleague asked for on their own record, where this person decides, names a reviewer or links the correction.
  const personalCorrections = await loadPersonalCorrectionsToActOn(supabase);
  // Pay changes waiting for a second authorised person, in the companies where this person holds HR Admin or Finance (HR Batch 1 round 2). Not read for anyone else.
  const payChanges = session!.grants.some((g) => g.role === "hr_admin" || g.role === "finance") ? await loadPayChangeApprovals(supabase) : null;
  // ---- One account of the page: what this person can act on, what else is shown, and what could not be read (see ./work.ts). ----
  const ok = <T extends { state: string }>(l: T | null): Extract<T, { state: "ok" }> | null => (l && l.state === "ok" ? (l as Extract<T, { state: "ok" }>) : null);
  const payChangeRows = (ok(payChanges)?.approvals ?? []).filter((a) => a.status === "waiting");
  const taskActions = sectionActions({
    payrollToDecide, roundA, personalCorrections, payChanges, leaveChanges, leaveWaitingOnHr, leaveSecondReviews, leavePayDifferences,
    payrollSendExceptions, leaveAdvanceRechecks, recoveryCreditsWaiting, workOnLeave: workOnLeave ?? [], simplification,
  }, session.userId);
  // An expense offered with the manager's one-step approval is shown once, with that button, not again in the ordinary queue.
  const oneStep = new Set(simplification.direct.state === "ok" ? simplification.direct.data.filter((c) => c.can_clear).map((c) => c.claim_id) : []);
  const queueShown = (expenseQueue ?? []).filter((r) => !oneStep.has(r.claim_id));
  // What has happened on each older card and what follows it. A read that fails leaves the line out and says so once; it never blocks a decision.
  const cardIds = [...leaveApprovals, ...claimApprovals, ...timesheetApprovals, ...letterApprovals, ...recoveryApprovals].map((a) => a.id);
  const chainRead = cardIds.length > 0
    ? await (supabase as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }> }).rpc("approval_chain", { p_ids: cardIds.slice(0, 500) })
    : { data: {}, error: null };
  if (chainRead.error && chainRead.error.code !== "PGRST202") logServerError({ route: "/approvals", operation: "load approval steps" }, chainRead.error);
  const chains = (chainRead.data && typeof chainRead.data === "object" ? chainRead.data : {}) as Record<string, { done: string | null; then: string | null }>;

  const mineKeys = new Set<string>([
    ...(expenseQueue ?? []).map((r) => `expense:${r.claim_id}`),
    ...[...leaveApprovals, ...claimApprovals, ...timesheetApprovals, ...letterApprovals, ...recoveryApprovals].map((a) => `approval:${a.id}`),
    ...taskActions.map((a) => a.key),
  ]);
  const waitingForMe = mineKeys.size;
  // A list of decisions that could not be read makes any total incomplete; a list of notices does not, but it still rules out an all-clear.
  const decisionListFailed =
    failedReads.length > 0 || simplificationFailed(simplification) ||
    [roundA.hrLeave, roundA.pay, roundA.exits, roundA.gaps, roundA.notices, roundA.overdue, personalCorrections, payChanges, leaveWaitingOnHr, leaveSecondReviews, leavePayDifferences, leaveChanges, leaveAdvanceRechecks, recoveryCreditsWaiting, payrollSendExceptions].some((l) => l?.state === "failed");
  const noticeListFailed = [executiveLeaveNotices, resignationNotices, recordNotices].some((l) => l.state === "failed");
  // Rows drawn for information, or waiting on someone else.
  const otherRows =
    visibleUnresolvedRequests.length +
    (workOnLeave ?? []).length +
    [roundA.hrLeave, roundA.pay, roundA.exits, roundA.gaps, roundA.notices, roundA.overdue, leaveWaitingOnHr, leaveSecondReviews, leavePayDifferences, leaveAdvanceRechecks, recoveryCreditsWaiting, executiveLeaveNotices, resignationNotices, recordNotices]
      .reduce((n, l) => n + (ok(l)?.rows.length ?? 0), 0) +
    (ok(personalCorrections)?.mine.length ?? 0) +
    payChangeRows.length +
    (payrollSendExceptions.state === "ok" ? payrollSendExceptions.rows.length : 0) +
    (ok(leaveChanges)?.lists.toDecide.length ?? 0) + (ok(leaveChanges)?.lists.forHr.length ?? 0);
  const nothingPending = waitingForMe === 0 && otherRows === 0 && !decisionListFailed && !noticeListFailed;
  // An empty queue for a DEACTIVATED account is not "nothing waiting": the database hides the queue from a session that survived deactivation. Only read the
  // caller's own status when the list is empty (one small read); a read that fails is reported as such, never shown as active.
  let accountInactive: "active" | "inactive" | "unknown" = "active";
  if (nothingPending) {
    const { data: own, error: ownError } = await supabase.from("profiles").select("is_active, account_status").eq("id", session.userId).maybeSingle();
    if (ownError || !own) accountInactive = "unknown";
    else if (!own.is_active || own.account_status === "deactivated") accountInactive = "inactive";
  }

  // Recovery Leave earning is now ONE HR decision — a company-scoped queue
  // any current HR Admin may decide (see seed_default_approval_workflows()/
  // decide_leave_approval()'s 'role_queue:hr_admin' handling in schema.sql)
  // — never a manager-then-HR chain.
  // Self-clock-sourced requests (attendance_record_id null, segment_id set —
  // see recovery_credit_requests' own doc comment) have no single
  // attendance_records row to read original hours from; that evidence lives
  // in attendance_segments instead, which the Approvals UI does not yet
  // surface (see task tracking the 4-tier routing UI).
  function recoveryHours(recoveryRequest: { attendance_record_id: string | null; event_type: string; employee_id: string; work_date: string }): number | null {
    if (recoveryRequest.attendance_record_id === null) return selfClockRecordedHours(recoveryRequest);
    const attendance = attendanceById.get(recoveryRequest.attendance_record_id);
    const hours = recoveryRequest.event_type === "overnight" ? attendance?.active_hours_after_midnight : attendance?.hours_worked;
    return hours === null || hours === undefined ? null : Number(hours);
  }

  // How long each request has waited on this person (the step's own creation time, already loaded above).
  const nowForAge = new Date();
  const waitingAge = (since: string | null | undefined) => {
    const t = waitingAgeText(since, nowForAge);
    return t ? <p className="text-sm text-muted-foreground">{t}</p> : null;
  };

  return (
    <div className="space-y-6">
      <ApprovalsHead tab="me" summary={approvalsSummary(waitingForMe, decisionListFailed, otherRows)} next={waitingForMe > 0} />

      {updatedNotice ? <Alert data-testid="approvals-updated-notice">{updatedNotice}</Alert> : null}

      {failedReads.length > 0 ? <LoadError what={`part of your approvals (${failedReads.join(", ")})`} retryHref="/approvals" /> : null}

      {nothingPending ? (
        <Card>
          <CardContent>
            {accountInactive === "unknown" ? (
              <LoadError what="your account status" retryHref="/approvals" />
            ) : accountInactive === "inactive" ? (
              <EmptyState dense title="This account is not active, so approvals are not shown." description="Nothing was decided. Ask HR Admin if you should still have access." />
            ) : (
              <EmptyState dense title="Nothing waiting on you right now." description="Requests routed to you for approval will show up here." />
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Corrections an HR or Finance colleague asked for on their own record: drawn only when this person has a part in one (or the read failed). */}
      {queueShown.length > 0 ? (
        <Card data-testid="approvals-expenses">
          <CardHeader><CardTitle>Expenses</CardTitle></CardHeader>
          <CardContent data-actionable><ExpenseCards rows={queueShown} showClaimant /></CardContent>
        </Card>
      ) : null}
      <SimplificationSections load={simplification} today={getBusinessDateString(resolveCountryTimeZone(null))} />
      <RoundASections timeZone={ownZone} load={roundA} viewerUserId={session.userId} />
      <PersonalCorrectionsSection load={personalCorrections} />
      <LeaveChangesSection load={leaveChanges} />
      {payChanges ? <PayChangeApprovalsCard load={payChanges.state === "ok" ? { state: "ok", approvals: payChanges.approvals.filter((a) => a.status === "waiting") } : payChanges} showEmployee retryHref="/approvals" timeZone={ownZone} /> : null}
      <LeaveRequestsWaitingOnHr load={leaveWaitingOnHr} />
      <LeaveSecondReviews load={leaveSecondReviews} />
      <LeavePayDifferences load={leavePayDifferences} />
      <PayrollSendExceptions load={payrollSendExceptions} />
      <ExecutiveLeaveNotices load={executiveLeaveNotices} />
      <RecordNotices load={recordNotices} />

      <ResignationNotices load={resignationNotices} />
      <LeaveAdvanceRechecksForHr load={leaveAdvanceRechecks} />
      <RecoveryCreditsWaitingOnHr load={recoveryCreditsWaiting} timeZone={ownZone} />
      {(workOnLeave ?? []).length > 0 ? <WorkOnLeaveConfirmations rows={workOnLeave ?? []} /> : null}

      {leaveApprovals.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Leave requests</CardTitle>
          </CardHeader>
          <CardContent>
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Dates</TableHead>
                  <TableHead>Days</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>Elapsed</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {leaveApprovals.map((a) => {
                  const request = requestById.get(a.entity_id)!;
                  // A kind of leave with no balance of its own (unpaid, sick) has nothing to be short of.
                  const insufficientBalance = impactById.get(request.id)?.position.kind !== "none" && hasInsufficientBalance(request);
                  return (
                    <TableRow key={a.id} id={`request-${request.id}`} data-actionable className="scroll-mt-16">
                      <TableCell>{employeeName(request.employee_id)}</TableCell>
                      <TableCell>{leaveTypeLabel(request.leave_type_code)}</TableCell>
                      <TableCell>
                        {request.start_date === request.end_date ? dateText(request.start_date) : `${dateText(request.start_date)} – ${dateText(request.end_date)}`}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          {request.total_days}
                          {balanceCheckFailed ? (
                            <Badge variant="outline" title="The balance could not be loaded, so this request was not checked against it.">
                              Balance could not be checked
                            </Badge>
                          ) : null}
                          {insufficientBalance ? (
                            <Badge variant="destructive" title="This employee's available balance for this leave type won't cover the full request — approving will draw it negative.">
                              Insufficient balance
                            </Badge>
                          ) : null}
                        </div>
                        <LeaveImpactLines impact={impactById.get(request.id) ?? null} />
                        {(() => {
                          const w = waitingById.get(request.id);
                          if (w === undefined) return null;
                          if (w === null) return <p className="mt-1 text-xs text-destructive" data-testid="leave-waiting-failed">Could not load whether this request is waiting for HR. Reload the page before deciding.</p>;
                          return leaveWaitingLines(w, "reviewer").map((l) => <p key={l.text} className={l.tone === "warning" ? "mt-1 text-xs font-medium text-warning" : "mt-1 text-xs font-medium text-foreground"} data-testid="leave-waiting-line">{l.text}</p>);
                        })()}
                      </TableCell>
                      <TableCell className="max-w-xs whitespace-normal break-words text-muted-foreground">
                        {request.reason ?? "—"}
                        {(() => {
                          // Q12: a request sent after its first day says so; more than seven days back it says HR handles it (the same rule puts it on HR's work list).
                          const late = request.created_at ? sentLateLine(request.start_date, getBusinessDateString(resolveCountryTimeZone(employeeById.get(request.employee_id)?.country_code), new Date(request.created_at))) : null;
                          return late ? <span className="mt-1 block text-xs font-medium text-warning" data-testid="leave-sent-late">{late}</span> : null;
                        })()}
                      </TableCell>
                      <TableCell>
                        {waitingAge(a.created_at)}
                      </TableCell>
                      <TableCell>
                        <StepLine chain={chains[a.id]} />
                        <DecisionButtons approvalId={a.id} reasonRequired coverOnly={(waitingById.get(a.entity_id)?.step?.hrReasons?.length ?? 0) > 0} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {claimApprovals.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Reimbursement claims</CardTitle>
          </CardHeader>
          <CardContent>
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Claim</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>Elapsed</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {claimApprovals.map((a) => {
                  const claim = claimById.get(a.entity_id)!;
                  return (
                    <ClickableRow key={a.id} href={`/reimbursements/${claim.id}`} data-actionable>
                      <TableCell>{employeeName(claim.employee_id)}</TableCell>
                      <TableCell>
                        <Link href={`/reimbursements/${claim.id}`} className="font-semibold text-primary hover:underline">
                          View claim
                        </Link>
                      </TableCell>
                      <TableCell>{dateText(claim.claim_date)}</TableCell>
                      <TableCell>
                        {claim.currency} {claimAmount(claim.total_amount)}
                      </TableCell>
                      <TableCell>
                        {waitingAge(a.created_at)}
                      </TableCell>
                      <TableCell>
                        <StepLine chain={chains[a.id]} />
                        <DecisionButtons approvalId={a.id} />
                      </TableCell>
                    </ClickableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {timesheetApprovals.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Timesheets</CardTitle>
          </CardHeader>
          <CardContent>
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead>Elapsed</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {timesheetApprovals.map((a) => {
                  const timesheet = timesheetById.get(a.entity_id)!;
                  return (
                    <TableRow key={a.id} data-actionable>
                      <TableCell>{employeeName(timesheet.employee_id)}</TableCell>
                      <TableCell>
                        {dateText(timesheet.period_start)} – {dateText(timesheet.period_end)}
                      </TableCell>
                      <TableCell>
                        {waitingAge(a.created_at)}
                      </TableCell>
                      <TableCell>
                        <StepLine chain={chains[a.id]} />
                        <DecisionButtons approvalId={a.id} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {letterApprovals.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Letters</CardTitle>
          </CardHeader>
          <CardContent>
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Template</TableHead>
                  <TableHead>Elapsed</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {letterApprovals.map((a) => {
                  const letter = letterById.get(a.entity_id)!;
                  return (
                    <TableRow key={a.id} data-actionable>
                      <TableCell>{employeeName(letter.employee_id)}</TableCell>
                      <TableCell>{templateName.get(letter.template_id) ?? "—"}</TableCell>
                      <TableCell>
                        {waitingAge(a.created_at)}
                      </TableCell>
                      <TableCell>
                        <StepLine chain={chains[a.id]} />
                        <DecisionButtons approvalId={a.id} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {payrollToDecide === null ? null : payrollToDecide.length > 0 ? (
        <Card data-testid="payroll-to-decide">
          <CardHeader>
            <CardTitle>Payroll runs</CardTitle>
            <p className="text-sm text-muted-foreground">
              A payroll run is decided on the run itself, where the figures being decided are shown. Finance checks and forwards; the CEO or the CTO
              gives the one final approval, and both see the same run here until one of them decides.
            </p>
          </CardHeader>
          <CardContent>
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Run</TableHead>
                  <TableHead>Waiting for</TableHead>
                  <TableHead>Totals by currency</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {payrollToDecide.map((run) => (
                  <TableRow key={run.run_id} data-actionable>
                    <TableCell>
                      {run.company ?? "Company"}: {run.period_month}/{run.period_year}
                    </TableCell>
                    <TableCell>
                      <div className="space-y-0.5">
                        <p className="font-medium">{run.stage === "finance" ? "The Finance check" : "The final approval (CEO or CTO)"}</p>
                        <p className="text-sm text-muted-foreground">
                          {run.viewer.can_approve
                            ? run.stage === "finance" ? "You can check and forward it, or return it with a reason." : "You can approve it, or return it with a reason."
                            : `You can return it, but not ${run.stage === "finance" ? "give its Finance check" : "approve it"}${run.viewer.approve_blocked_because ? `: ${run.viewer.approve_blocked_because}` : ""}.`}
                        </p>
                        {run.changed_since_finance_check ? <p className="text-sm text-destructive">Payroll changed after the Finance check. It can only be returned.</p> : null}
                      </div>
                    </TableCell>
                    <TableCell className="tabular-nums">{payrollTotalsText(run.totals)}</TableCell>
                    <TableCell>
                      <Link className="font-medium underline" href={`/payroll/${run.run_id}`}>Open the run to decide</Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {recoveryApprovals.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Recovery Leave credits</CardTitle>
            <p className="text-sm text-muted-foreground">
              Routed per each request&apos;s own applicant tier (see the Route column) — a shared queue means ANY current holder of that
              step&apos;s role may decide it, not one assigned person.
            </p>
          </CardHeader>
          <CardContent>
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Route</TableHead>
                  <TableHead>Evidence</TableHead>
                  <TableHead>Decide</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recoveryApprovals.map((a) => {
                  const recoveryRequest = recoveryRequestById.get(a.entity_id)!;
                  const attendance = recoveryRequest.attendance_record_id ? attendanceById.get(recoveryRequest.attendance_record_id) : undefined;
                  const originalHours = recoveryHours(recoveryRequest);
                  const isSelfClock = recoveryRequest.attendance_record_id === null;
                  const companyId = employeeById.get(recoveryRequest.employee_id)?.company_id;
                  const windowRow = recoveryRequest.recovery_window_id ? windowById.get(recoveryRequest.recovery_window_id) : undefined;
                  const period = windowRow ? periodById.get(windowRow.period_id) : undefined;
                  // The lead's own step (step 1 of "project lead, then HR") is a provisional release, not the final
                  // approval, so the final-approval blockers only apply to every other step.
                  const isFinalStep = !(recoveryRequest.applicant_route === "employee_lead_then_hr" && a.step_order === 1);
                  const blocker = windowRow && isFinalStep ? (blockerByRequest.get(recoveryRequest.id) ?? null) : null;
                  const employeeCountry = employeeById.get(recoveryRequest.employee_id)?.country_code ?? "";
                  const windowEvidence: WindowEvidenceData | null =
                    windowRow && period
                      ? {
                          requestId: recoveryRequest.id,
                          eventType: recoveryRequest.event_type,
                          proposedDays: Number(recoveryRequest.proposed_days),
                          applicantRoute: recoveryRequest.applicant_route,
                          routingIssue: recoveryRequest.routing_issue,
                          needsAcknowledgement: recoveryRequest.event_type === "window_reduction" && !recoveryRequest.consumption_ack_at && (blocker ?? "").includes("already been used"),
                          blocker,
                          canVerify: isHrAdminFor(companyId),
                          timeZone: resolveCountryTimeZone(employeeCountry),
                          countryCode: employeeCountry,
                          policyVersionLabel: policyVersionById.has(windowRow.policy_version_id) ? `version ${policyVersionById.get(windowRow.policy_version_id)}` : "(version not visible to you)",
                          rulesSummary: (() => {
                            const rules = period.rules as { normal_day?: { zero_max_hours: number; half_max_hours: number }; rest_day?: { zero_below_hours: number; half_max_hours: number } };
                            if (windowRow.classification === "normal_day" && rules.normal_day)
                              return `Rule: up to ${rules.normal_day.zero_max_hours} h = 0; over ${rules.normal_day.zero_max_hours} h to ${rules.normal_day.half_max_hours} h = 0.5; over ${rules.normal_day.half_max_hours} h = 1 day.`;
                            if (rules.rest_day)
                              return `Rule (${CLASSIFICATION_LABELS[windowRow.classification]}): under ${rules.rest_day.zero_below_hours} h = 0; ${rules.rest_day.zero_below_hours}–${rules.rest_day.half_max_hours} h = 0.5; over ${rules.rest_day.half_max_hours} h = 1 day.`;
                            return "";
                          })(),
                          window: {
                            id: windowRow.id,
                            index: windowRow.window_index,
                            start: windowRow.window_start,
                            end: windowRow.window_end,
                            startingLocalDate: windowRow.starting_local_date,
                            classification: windowRow.classification,
                            holidayName: windowRow.holiday_name,
                            recordedSeconds: Number(windowRow.recorded_seconds),
                            status: windowRow.status,
                            closedReason: windowRow.closed_reason,
                            entitlementDays: Number(windowRow.entitlement_days),
                            flags: windowRow.review_flags,
                            hrVerificationRequired: windowRow.hr_verification_required,
                            hrVerifiedAt: windowRow.hr_verified_at,
                            hrVerificationNote: windowRow.hr_verification_note,
                            revisionNo: windowRow.revision_no,
                          },
                          periodStartedAt: period.started_at,
                          allocations: (allocationRows ?? [])
                            .filter((al) => al.window_id === windowRow.id)
                            .map((al) => ({
                              id: al.id,
                              mode: al.work_mode,
                              projectName: al.project_name,
                              leadName: al.project_lead_employee_id ? leadNameById.get(al.project_lead_employee_id) ?? null : null,
                              start: al.alloc_start,
                              end: al.alloc_end,
                              seconds: Number(al.seconds),
                              byHr: hrSessionIds.has(al.session_id),
                            })),
                          revisions: (revisionRows ?? [])
                            .filter((rv) => rv.window_id === windowRow.id)
                            .map((rv) => ({
                              revisionNo: rv.revision_no,
                              recordedSeconds: Number(rv.recorded_seconds),
                              entitlementDays: Number(rv.entitlement_days),
                              reason: rv.reason,
                              origin: rv.origin,
                              createdAt: rv.created_at,
                            })),
                          corrections: (correctionRows ?? [])
                            .filter((c) => (allocationRows ?? []).some((al) => al.window_id === windowRow.id && al.session_id === c.session_id))
                            .map((c) => ({
                              id: c.id,
                              reason: c.reason,
                              createdAt: c.created_at,
                              originalIn: c.original_clock_in_at,
                              originalOut: c.original_clock_out_at,
                              correctedIn: c.corrected_clock_in_at,
                              correctedOut: c.corrected_clock_out_at,
                              actor: actorNameByUser.get(c.actor_id) ?? "HR",
                            })),
                          steps: (stepRows ?? [])
                            .filter((st) => st.entity_id === recoveryRequest.id)
                            .map((st) => ({
                              stepOrder: st.step_order,
                              label: st.approver_id ? "Project lead" : (st.queue_roles ?? []).map((role) => (role === "hr_admin" ? "HR Admin" : role.toUpperCase())).join(" or "),
                              decision: st.decision,
                            })),
                        }
                      : null;
                  return (
                    <TableRow key={a.id} id={`request-${recoveryRequest.id}`} data-actionable className="scroll-mt-16">
                      <TableCell>{employeeName(recoveryRequest.employee_id)}</TableCell>
                      <TableCell>{EVENT_TYPE_CELL[recoveryRequest.event_type] ?? recoveryRequest.event_type}</TableCell>
                      <TableCell className="text-sm text-muted-foreground max-md:min-w-0 max-md:break-words">
                        {recoveryRequest.applicant_route ? APPLICANT_ROUTE_LABELS[recoveryRequest.applicant_route] ?? recoveryRequest.applicant_route : "Legacy HR queue"}
                      </TableCell>
                      <TableCell className="max-w-md space-y-1 text-sm text-muted-foreground max-md:max-w-full max-md:flex-col max-md:items-stretch max-md:whitespace-normal max-md:break-words max-md:[&>*]:min-w-0 max-md:[&>*]:text-left">
                        {windowEvidence ? (
                          <RecoveryWindowEvidence data={windowEvidence} />
                        ) : isSelfClock ? (
                          <>
                            <p>
                              Self-clock: {WORK_MODE_LABELS[recoveryRequest.work_mode ?? ""] ?? recoveryRequest.work_mode ?? "—"}
                              {recoveryRequest.project_name ? ` — ${recoveryRequest.project_name}` : ""}
                            </p>
                            {recoveryRequest.project_lead_employee_id ? <p>Lead: {employeeName(recoveryRequest.project_lead_employee_id)}</p> : null}
                            <p>Recorded clock time that day: {originalHours != null ? `${originalHours} h` : "not available"}</p>
                          </>
                        ) : (
                          <p>Source: Manual entry</p>
                        )}
                        {recoveryRequest.needs_policy_review && !windowEvidence ? (
                          <Badge variant="warning" title="Business travel and/or multiple site-work leads on this day — HR's own judgment call, not auto-decided.">
                            Needs policy review
                          </Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="max-md:flex-col max-md:items-stretch max-md:[&>*]:min-w-0 max-md:[&>*]:text-left">
                        <StepLine chain={chains[a.id]} />
                        <RecoveryCreditDecisionForm
                          requestId={recoveryRequest.id}
                          originalWorkDate={attendance?.work_date ?? recoveryRequest.work_date}
                          originalHours={originalHours}
                          currentWorkDate={recoveryRequest.work_date}
                          currentDays={Number(recoveryRequest.proposed_days)}
                          wasCorrected={Boolean(recoveryRequest.corrected_at)}
                          canCorrect={isHrAdminFor(companyId)}
                          checkedWithRequired={recoveryRequest.applicant_route !== "employee_lead_then_hr"}
                          windowMode={!!windowRow}
                          blockedReason={blocker}
                          verify={verifyByRequest.get(recoveryRequest.id) ?? null}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {visibleUnresolvedRequests.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Unresolved recovery credit routing</CardTitle>
            <p className="text-sm text-muted-foreground">
              These self-clock candidates could not be routed automatically — never discarded, never guessed. Resolve the missing detail to
              route them for approval.
            </p>
          </CardHeader>
          <CardContent>
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Work date</TableHead>
                  <TableHead>Days</TableHead>
                  <TableHead>Why unresolved</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleUnresolvedRequests.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{unresolvedEmployeeById.get(r.employee_id) ? `${unresolvedEmployeeById.get(r.employee_id)!.first_name} ${unresolvedEmployeeById.get(r.employee_id)!.last_name}` : "—"}</TableCell>
                    <TableCell>{dateText(r.work_date)}</TableCell>
                    <TableCell>{Number(r.proposed_days)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {r.awaiting_project_lead
                        ? "Awaiting a project lead — the employee or HR can supply one from the employee's own Attendance Clock page."
                        : (r.routing_issue ?? "Unknown routing issue.")}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
