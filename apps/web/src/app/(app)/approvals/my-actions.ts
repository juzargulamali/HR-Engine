import type { RoleGrant } from "@enginious-hr/domain";
import { dateText } from "@/lib/projects/format";
import type { createClient } from "@/lib/supabase/server";
import { loadMyPendingApprovalItems, type PendingApprovalItem } from "@/lib/approvals/pending";
import { loadSimplification, simplificationActions, type Action, type Simplification } from "@/lib/approvals/simplification";
import { parseManagerLeaveDayWork } from "@/lib/attendance/leave-day-review";
import { parsePayrollRunsToDecide } from "@/lib/payroll/run-state";
import { loadRoundA, type RoundALoad } from "./round-a-sections";
import { loadPersonalCorrectionsToActOn, type PersonalCorrectionsLoad } from "./personal-corrections-section";
import { loadPayChangeApprovals, type PayChangeApprovalsLoad } from "../employees/[id]/pay-change-approvals";
import { loadLeaveChangesToActOn } from "./leave-change-section";
import { loadLeaveRequestsWaitingOnHr, type LeaveHrLoad } from "./leave-hr-section";
import { loadLeaveSecondReviews } from "./leave-second-review-section";
import { loadLeavePayDifferences } from "./leave-pay-differences-section";
import { loadPayrollSendExceptions, type PayrollSendExceptionsLoad } from "./payroll-send-exceptions-section";
import { loadLeaveAdvanceRechecksForHr } from "./leave-advance-recheck-section";
import { loadRecoveryCreditsWaitingOnHr } from "./recovery-credits-waiting";
import { advanceRecheckIsMine, hrLeaveIsMine, noticeIsMine, payFindingIsMine, personalCorrectionIsMine } from "./work";

type Client = Awaited<ReturnType<typeof createClient>>;
type Viewer = { userId: string; employeeId: string | null; grants: readonly Pick<RoleGrant, "role" | "companyId" | "countryCode">[] };

export type SectionLoads = {
  payrollToDecide: { run_id: string }[] | null;
  roundA: RoundALoad;
  personalCorrections: PersonalCorrectionsLoad;
  payChanges: PayChangeApprovalsLoad | null;
  leaveChanges: Awaited<ReturnType<typeof loadLeaveChangesToActOn>>;
  leaveWaitingOnHr: LeaveHrLoad;
  leaveSecondReviews: Awaited<ReturnType<typeof loadLeaveSecondReviews>>;
  leavePayDifferences: Awaited<ReturnType<typeof loadLeavePayDifferences>>;
  payrollSendExceptions: PayrollSendExceptionsLoad;
  leaveAdvanceRechecks: Awaited<ReturnType<typeof loadLeaveAdvanceRechecksForHr>>;
  recoveryCreditsWaiting: Awaited<ReturnType<typeof loadRecoveryCreditsWaitingOnHr>>;
  workOnLeave: { request_id: string; local_date: string; confirmed_days: number | null }[];
  simplification: Simplification;
};

const ok = <T extends { state: string }>(l: T | null): Extract<T, { state: "ok" }> | null => (l && l.state === "ok" ? (l as Extract<T, { state: "ok" }>) : null);
const task = (key: string, title: string, since: string | null = null, href = "/approvals"): Action => ({ key, title, since, href });

/**
 * Every task on the Approvals page that is not a plain approval step or a queued expense: one entry per step this person can act on now.
 * The page count, the menu entry and My Day all come from this list, so one task is counted once and in the same way everywhere.
 */
export function sectionActions(l: SectionLoads, userId: string): Action[] {
  const list = [
    ...(l.payrollToDecide ?? []).map((r) => task(`payroll:${r.run_id}`, "Payroll run to decide", null, `/payroll/${r.run_id}`)),
    ...(ok(l.roundA.hrLeave)?.rows ?? []).map((r) => task(`approval:${r.approval_id}`, `Leave request for HR's decision: ${r.employee_name}`)),
    ...(ok(l.roundA.exits)?.rows ?? []).filter((r) => r.prepared_by !== userId).map((r) => task(`exit:${r.id}`, "Corrected last day to approve")),
    ...(ok(l.roundA.pay)?.rows ?? []).filter((r) => r.can_authorise === true).map((r) => task(`pay:${r.id}`, "Pay terms to authorise")),
    ...(ok(l.payChanges)?.approvals ?? []).filter((a) => a.status === "waiting" && a.my_part === "approve").map((a) => task(`pay:${a.id}`, `Pay change to check: ${a.employee_name ?? "an employee"}`, a.prepared_at, "/approvals#pay-change-approvals")),
    ...(ok(l.roundA.gaps)?.rows ?? []).filter((g) => g.can_respond || g.can_resolve).map((g) => task(`gap:${g.id}`, "Missing attendance report")),
    ...(ok(l.roundA.notices)?.rows ?? []).filter(noticeIsMine).map((n) => task(`change:${n.id}`, "A change to a record to answer")),
    ...(ok(l.personalCorrections)?.mine ?? []).filter(personalCorrectionIsMine).map((c) => task(`personal:${c.id}`, "Personal correction")),
    ...(ok(l.leaveChanges)?.lists.toDecide ?? []).filter((r) => r.change.approvalId).map((r) => task(`approval:${r.change.approvalId}`, "Change to approved leave")),
    ...(ok(l.leaveChanges)?.lists.forHr ?? []).map((r) => task(`leave-change:${r.change.id}`, "Change to approved leave for HR")),
    ...(ok(l.leaveWaitingOnHr)?.rows ?? []).filter(hrLeaveIsMine).map((r) => task(`hr-leave:${r.requestId}`, `Leave waiting for HR: ${r.employeeName}`)),
    ...(ok(l.leaveSecondReviews)?.rows ?? []).map((r) => task(`review:${r.requestId}:${r.kind}`, "Second review of a leave request")),
    ...(ok(l.leavePayDifferences)?.rows ?? []).filter(payFindingIsMine).map((f) => task(`finding:${f.findingId}`, "Leave pay difference")),
    ...(l.payrollSendExceptions.state === "ok" ? l.payrollSendExceptions.rows : []).filter((r) => r.canDecide && r.status === "requested").map((r) => task(`exception:${r.exceptionId}`, "Payroll release exception")),
    ...(ok(l.leaveAdvanceRechecks)?.rows ?? []).filter((r) => advanceRecheckIsMine(r.recheck.state)).map((r) => task(`recheck:${r.requestId}`, "Advance leave to check again")),
    ...(ok(l.recoveryCreditsWaiting)?.rows ?? []).map((r) => task(`recovery-review:${r.employeeId}`, `Recovery Leave days to review: ${r.employeeName}`)),
    ...l.workOnLeave.filter((r) => r.confirmed_days === null).map((r) => task(`work:${r.request_id}:${r.local_date}`, `Work on a leave day to confirm: ${dateText(r.local_date)}`)),
    ...simplificationActions(l.simplification),
  ];
  return [...new Map(list.map((a) => [a.key, a])).values()];
}

/** The same readers the Approvals page uses, for the places that show only the tasks (the menu and My Day). */
export async function loadMySectionActions(supabase: Client, viewer: Viewer): Promise<{ actions: Action[]; failed: boolean }> {
  const has = (...roles: string[]) => viewer.grants.some((g) => roles.includes(g.role));
  const executive = viewer.grants.some((g) => (g.role === "ceo" || g.role === "cto") && g.companyId === null && g.countryCode === null);
  const [roundA, personalCorrections, payChanges, leaveChanges, leaveWaitingOnHr, leaveSecondReviews, leavePayDifferences, payrollSendExceptions, leaveAdvanceRechecks, recoveryCreditsWaiting, work, payroll, simplification] = await Promise.all([
    loadRoundA(supabase, executive),
    loadPersonalCorrectionsToActOn(supabase),
    has("hr_admin", "finance") ? loadPayChangeApprovals(supabase) : Promise.resolve(null),
    loadLeaveChangesToActOn(supabase),
    loadLeaveRequestsWaitingOnHr(supabase),
    loadLeaveSecondReviews(supabase),
    loadLeavePayDifferences(supabase),
    loadPayrollSendExceptions(supabase),
    loadLeaveAdvanceRechecksForHr(supabase),
    loadRecoveryCreditsWaitingOnHr(supabase),
    supabase.rpc("manager_leave_day_work_list"),
    has("finance", "ceo", "cto") ? supabase.rpc("payroll_runs_to_decide") : Promise.resolve({ data: [], error: null }),
    loadSimplification(supabase),
  ]);
  const workOnLeave = work.error ? null : parseManagerLeaveDayWork(work.data);
  const payrollToDecide = payroll.error ? null : parsePayrollRunsToDecide(payroll.data);
  const loads: SectionLoads = { payrollToDecide, roundA, personalCorrections, payChanges, leaveChanges, leaveWaitingOnHr, leaveSecondReviews, leavePayDifferences, payrollSendExceptions, leaveAdvanceRechecks, recoveryCreditsWaiting, workOnLeave: workOnLeave ?? [], simplification };
  const failed = !!work.error || payrollToDecide === null || workOnLeave === null
    || [roundA.hrLeave, roundA.pay, roundA.exits, roundA.gaps, roundA.notices, personalCorrections, payChanges, leaveChanges, leaveWaitingOnHr, leaveSecondReviews, leavePayDifferences, payrollSendExceptions, leaveAdvanceRechecks, recoveryCreditsWaiting, simplification.ownFinish, simplification.leaveSteps, simplification.founderCover, simplification.direct, simplification.settlementPayments].some((x) => x?.state === "failed");
  return { actions: sectionActions(loads, viewer.userId), failed };
}

/**
 * The whole "needs me" list: approval steps and queued expenses, plus every other task, each once. Throws when any part cannot be read, so a
 * caller says it could not load and never shows a smaller number as fact.
 */
export async function loadMyActionItems(supabase: Client, viewer: Viewer): Promise<PendingApprovalItem[]> {
  const [steps, other] = await Promise.all([loadMyPendingApprovalItems(supabase, viewer), loadMySectionActions(supabase, viewer)]);
  if (other.failed) throw new Error("some tasks could not be read");
  const seen = new Set(steps.map((s) => (s.approvalId.startsWith("expense:") ? s.approvalId : `approval:${s.approvalId}`)));
  const extra = other.actions.filter((a) => !seen.has(a.key)).map((a) => ({ approvalId: a.key, entityType: "task", entityId: a.key, createdAt: a.since ?? new Date().toISOString(), title: a.title, dueDate: null, href: a.href }));
  return [...steps, ...extra];
}
