import { EXIT_LEAVE_SENTENCE } from "@/lib/hr/exitLeave";
import Link from "next/link";
import { hasRole, resolveCountryTimeZone, type RoleGrant } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import { LifecycleForm } from "@/components/hr/lifecycle-form";
import { notInstalled } from "@/lib/hr/lifecycle";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { exitTiming, formatInZone, leaveLine, longDate, parseExitImpact, type ExitImpact, type ExitRecord } from "@/lib/hr/exit";
import { peopleAccessHref } from "@/lib/hr/setup";
import {
  ApplyExitNowButton, CancelExitForm, CorrectExitDateForm, DecideCorrectionForm, EndEmploymentForm, PolandTrueUpButton, ReconcileBalanceForm, RehireForm, WithdrawCorrectionButton,
} from "./employment-exit-forms";

interface SectionEmployee {
  id: string;
  company_id: string;
  country_code: string;
  first_name: string;
  last_name: string;
  hire_date: string;
  termination_date: string | null;
  employment_status: "active" | "on_leave" | "suspended" | "terminated";
  deleted_at: string | null;
  user_id: string | null;
}

interface CorrectionRow { id: string; original_last_day: string; proposed_last_day: string; reason: string; status: string; prepared_by: string; prepared_at: string; decided_at: string | null; decision_note: string | null }
interface PeriodRow {
  id: string; period_no: number; start_date: string; end_date: string; rehire_start_date: string; annual_balance_at_rehire: number | string; recovery_forfeited_days: number | string | null;
  annual_balance_status: "none" | "payment_not_tracked" | "reconciled"; access_review_required: boolean; access_reviewed_at: string | null;
  balance_separated_at?: string | null; separated_annual_days?: number | string | null;
}

/** Who may work with the end of employment on this profile. The database decides again on every call; this only chooses what to show. */
export function exitViewer(grants: readonly RoleGrant[], companyId: string, isSelf: boolean): { canManage: boolean; canReview: boolean; canSee: boolean; isFounder: boolean } {
  const hr = hasRole(grants, "hr_admin", { companyId });
  const executive = hasRole(grants, "ceo", { companyId }) || hasRole(grants, "cto", { companyId });
  // Nobody schedules, cancels, corrects, reviews or processes their own exit (the database refuses it too), so none of it is offered on a person's own profile.
  return { canManage: hr && !isSelf, canReview: (hr || executive) && !isSelf, canSee: (hr || executive) && !isSelf, isFounder: !isSelf && grants.some((g) => (g.role === "ceo" || g.role === "cto") && g.companyId === null && g.countryCode === null) };
}

const PERIOD_COLUMNS = "id, period_no, start_date, end_date, rehire_start_date, annual_balance_at_rehire, recovery_forfeited_days, annual_balance_status, access_review_required, access_reviewed_at";
/** Before database update 108 the two separation columns do not exist: the periods are then read without them, never reported as unreadable. */
async function readPeriods(supabase: Awaited<ReturnType<typeof createClient>>, employeeId: string) {
  const read = (columns: string) => supabase.from("employment_periods").select(columns).eq("employee_id", employeeId).order("period_no", { ascending: false });
  const res = await read(`${PERIOD_COLUMNS}, balance_separated_at, separated_annual_days`);
  return notInstalled(res.error) ? read(PERIOD_COLUMNS) : res;
}

const days = (n: number) => `${n} ${Math.abs(n) === 1 ? "day" : "days"}`;

/**
 * The end of employment on the profile's Overview (HR Batch 1, row 93): the explicit End employment step, a scheduled exit with its cancel and apply-now controls, an overdue exit
 * said as overdue, the correction of a recorded last day with its independent review, rehire, and the read-only steps for a person who has left. Rendered only for HR Admin, the CEO
 * and the CTO of the employee's company, and never on a person's own profile. Every read that fails says it could not load.
 */
export async function EmploymentExitSection({ employee, viewer, viewerUserId, today, now = new Date().toISOString(), canSeeSettlement, canSeeLeave, canSeeAssets, canOpenAccess }: {
  employee: SectionEmployee;
  viewer: { canManage: boolean; canReview: boolean; isFounder?: boolean };
  viewerUserId: string;
  /** Today's calendar day in the employee's country. */
  today: string;
  /** The current instant (the access cutoff is an instant, not a day). Defaults to the moment of the request. */
  now?: string;
  canSeeSettlement: boolean;
  canSeeLeave: boolean;
  canSeeAssets: boolean;
  canOpenAccess: boolean;
}) {
  if (employee.deleted_at) return null;
  const supabase = await createClient();
  const timeZone = resolveCountryTimeZone(employee.country_code);
  const name = `${employee.first_name} ${employee.last_name}`;
  const profileHref = `/employees/${employee.id}`;
  const hasLeft = employee.employment_status === "terminated";

  const [exitsRes, correctionsRes, periodsRes, impactRes, polandRes] = await Promise.all([
    supabase.from("employment_exits")
      .select("id, employee_id, last_day, access_cutoff_at, time_zone, reason, status, effect_applied_at, forfeited_recovery_days, access_applied_at, access_outcome, access_blocker, closed_by_rehire_at, cancelled_at, cancel_reason, scheduled_at")
      .eq("employee_id", employee.id).order("scheduled_at", { ascending: false }).limit(10),
    supabase.from("employment_exit_corrections")
      .select("id, original_last_day, proposed_last_day, reason, status, prepared_by, prepared_at, decided_at, decision_note")
      .eq("employee_id", employee.id).order("prepared_at", { ascending: false }).limit(10),
    readPeriods(supabase, employee.id),
    // The impact read is HR Admin only in the database; the CEO and CTO see the record and the review, not the preview.
    viewer.canManage ? supabase.rpc("hr_exit_impact", { p_employee_id: employee.id, p_last_day: null }) : Promise.resolve({ data: null, error: null }),
    hasLeft && employee.country_code === "PL" && employee.termination_date
      // After a rehire a person can have one record per exit (20270126000500 section 8b). The newest is the only one that can be about the current
      // last day; an earlier exit's record has an earlier date, so it reads as "not for the current last day", never as this exit's.
      ? supabase.from("poland_termination_leave_reconciliations").select("termination_date").eq("employee_id", employee.id).order("created_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (exitsRes.error || correctionsRes.error || periodsRes.error) {
    return <LoadError what="the end-of-employment record for this person" retryHref={profileHref} note="Nothing here is missing: it could not be read, so ending, correcting and rehiring are withheld until it loads." />;
  }
  const exits = (exitsRes.data ?? []) as unknown as (ExitRecord & { cancelled_at: string | null; cancel_reason: string | null; scheduled_at: string })[];
  const corrections = (correctionsRes.data ?? []) as unknown as CorrectionRow[];
  const periods = (periodsRes.data ?? []) as unknown as PeriodRow[];
  const open = exits.find((x) => x.status !== "cancelled" && !x.closed_by_rehire_at) ?? null;
  const pending = corrections.find((c) => c.status === "pending") ?? null;
  const impact: ExitImpact | null = viewer.canManage && !impactRes.error ? parseExitImpact(impactRes.data) : null;
  const impactFailed = viewer.canManage && impact === null;
  const timing = open ? exitTiming(open, today, now) : null;
  // Each earlier period keeps its own amount, dealt with oldest first: the same order the database enforces, so a period that ended with no Annual Leave
  // is still offered before a later one that holds days (it may carry other entries; separating it records whatever it has).
  const held = periods.filter((p) => p.annual_balance_status === "payment_not_tracked").slice().reverse();
  const oldestOpen = periods.filter((p) => p.balance_separated_at === null && p.annual_balance_status !== "reconciled").slice().reverse()[0] ?? null;
  const waiting = held.filter((p) => p.balance_separated_at === null);
  const heldPeriod = waiting.length > 0 ? oldestOpen : held[0] ?? null;
  // A later period already reconciled makes the earlier figure uncertain: the database then asks HR for the number agreed with Finance.
  const laterReconciled = !!heldPeriod && periods.some((p) => p.period_no > heldPeriod.period_no && p.annual_balance_status === "reconciled");
  const latestPeriod = periods[0] ?? null;
  const reviewOutstanding = !hasLeft && !!latestPeriod && latestPeriod.access_review_required && !latestPeriod.access_reviewed_at;

  // Nothing to show to a reviewer who cannot manage when there is no record at all.
  if (!viewer.canManage && !open && corrections.length === 0 && periods.length === 0) return null;

  return (
    <Card data-testid="employment-exit-card">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          End of employment
          {timing?.effectDue ? <Badge variant="destructive" data-testid="exit-overdue-badge">Overdue</Badge> : null}
          {!timing?.effectDue && timing?.accessDue ? <Badge variant="destructive" data-testid="exit-access-overdue-badge">Access cutoff overdue</Badge> : null}
          {open && open.status === "scheduled" && !timing?.effectDue ? <Badge variant="warning">Scheduled</Badge> : null}
          {pending ? <Badge variant="warning">Correction waiting for review</Badge> : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {!hasLeft && !open ? (
          <section className="space-y-2" data-testid="exit-case-entry">
            <p className="text-muted-foreground">Employment is ended from a resignation or termination case. <Link href={`/employment?employee=${employee.id}`} className="underline underline-offset-2">Open this person&apos;s cases</Link>.</p>
            {viewer.canManage ? (
              <details>
                <summary className="min-h-11 cursor-pointer text-accent">Record a resignation received outside the system</summary>
                <div className="mt-2"><LifecycleForm step="external" hidden={{ employeeId: employee.id }} submit="Record resignation" fields={[
                  { name: "receivedOn", label: "Date received", type: "date", required: true },
                  { name: "channel", label: "How it was received", required: true },
                  { name: "evidence", label: "Where the evidence is kept", required: true },
                  { name: "lastDay", label: "Proposed last day", type: "date", required: true },
                  { name: "reason", label: "Reason (optional)", type: "textarea" },
                ]} /></div>
              </details>
            ) : null}
            {viewer.canReview ? (
              <details>
                <summary className="min-h-11 cursor-pointer text-accent">Open a confidential termination</summary>
                <div className="mt-2"><LifecycleForm step="terminate" hidden={{ employeeId: employee.id }} submit="Open the case" variant="outline" fields={[
                  { name: "lastDay", label: "Proposed last day", type: "date", required: true },
                  { name: "reason", label: "Reason (confidential)", type: "textarea", required: true },
                ]} /></div>
              </details>
            ) : null}
          </section>
        ) : null}
        {/* 1. A scheduled exit that has not taken effect. */}
        {open && open.status === "scheduled" ? (
          <section className="space-y-2" data-testid="scheduled-exit">
            <p>
              Last day of employment: <span className="font-medium">{longDate(open.last_day)}</span>. {timing?.effectDue
                ? `It should have taken effect on ${longDate(nextDay(open.last_day))} and has not been applied: the scheduled run did not process it. Status, leave and access are still as before.`
                : "Nothing changes before the day after: status, leave and pay stay as they are."}
            </p>
            <AccessLine exit={open} timeZone={timeZone} accessDue={!!timing?.accessDue} />
            {open.reason ? <p className="text-muted-foreground">Reason: {open.reason}</p> : null}
            {viewer.canManage ? (
              <div className="flex flex-col gap-3">
                {timing?.effectDue || timing?.accessDue ? <ApplyExitNowButton employeeId={employee.id} exitId={open.id} /> : null}
                <CancelExitForm employeeId={employee.id} exitId={open.id} />
              </div>
            ) : null}
          </section>
        ) : null}

        {/* 2. Still employed, nothing scheduled: the explicit step. */}
        {!hasLeft && !open && viewer.canManage ? (
          <section className="space-y-2">
            <p className="text-muted-foreground">End employment here only once the case is ready, with the same last day. The database refuses it otherwise.</p>
            <p className="text-muted-foreground">Ending employment is its own step: it asks for the last day, when access ends and a reason, and shows what will be affected before anything is saved.</p>
            <EndEmploymentForm employeeId={employee.id} employeeName={name} timeZone={timeZone} today={today} hireDate={employee.hire_date} />
          </section>
        ) : null}

        {/* 3. A person who has left: the record, the next steps, correction and rehire. */}
        {hasLeft ? (
          <section className="space-y-3" data-testid="leaver-steps">
            <p>
              Employment ended. Last day: <span className="font-medium">{employee.termination_date ? longDate(employee.termination_date) : "not recorded"}</span>.
              {open?.reason ? <span className="text-muted-foreground"> Reason: {open.reason}</span> : null}
            </p>
            {!open ? <p className="text-muted-foreground">This exit was recorded before the End employment step existed, so no access cutoff or reason is on record for it.</p> : null}
            <p className="font-medium">Next steps</p>
            <ul className="space-y-2">
              <li data-testid="leaver-step-access">
                {open ? <AccessLine exit={open} timeZone={timeZone} accessDue={!!timing?.accessDue} /> : (
                  impact ? <span>{impact.account.linked ? (impact.account.active ? "The linked account is still active. A System Administrator deactivates it in People & Access." : "The linked account is inactive.") : "No sign-in account is linked."}</span> : null
                )}
                {open && timing?.accessDue && viewer.canManage ? <div className="mt-2"><ApplyExitNowButton employeeId={employee.id} exitId={open.id} /></div> : null}
              </li>
              {impactFailed ? (
                <li><LoadError what="the outstanding assets, future leave and roles for this person" retryHref={profileHref} /></li>
              ) : impact ? (
                <>
                  <li data-testid="leaver-step-assets">
                    {impact.assets_outstanding.length > 0
                      ? `Assets still to return (${impact.assets_outstanding.length}): ${impact.assets_outstanding.map((a) => `${a.asset_tag} (${a.category})`).join(", ")}.`
                      : "Nothing outstanding in the asset register."}{" "}
                    {impact.equipment_held === null ? "Equipment issued through Inventory could not be counted here." : impact.equipment_held > 0 ? `${impact.equipment_held} piece${impact.equipment_held === 1 ? "" : "s"} of Inventory equipment still in this person's custody.` : "No Inventory equipment in this person's custody."}{" "}
                    {canSeeAssets ? <Link href={`${profileHref}?tab=assets`} className="text-accent hover:underline">Open Assets</Link> : null}
                  </li>
                  <li data-testid="leaver-step-leave">
                    {impact.leave_after_last_day.length > 0
                      ? `Leave after the last day, not cancelled automatically: ${impact.leave_after_last_day.map(leaveLine).join("; ")}.`
                      : "No approved or waiting leave after the last day."}{" "}
                    {impact.leave_after_last_day.some((l) => l.leave_type_code === "annual") ? `${EXIT_LEAVE_SENTENCE} ` : ""}
                    {canSeeLeave ? <Link href={`${profileHref}?tab=leave`} className="text-accent hover:underline">Open Leave</Link> : null}
                  </li>
                  <li data-testid="leaver-step-roles">
                    {impact.roles.length > 0
                      ? `Roles still held: ${impact.roles.map((r) => `${r.role.replace(/_/g, " ")}${r.company ? ` (${r.company})` : " (all companies)"}`).join(", ")}. They are not removed automatically.`
                      : impact.account.linked ? "No roles are held any more." : "No account, so no roles."}{" "}
                    {canOpenAccess ? <Link href={peopleAccessHref(employee.user_id, employee.id, "roles")} className="text-accent hover:underline">Open People & Access</Link> : "A System Administrator reviews them in People & Access."}
                    {impact.pending_approvals > 0 ? ` ${impact.pending_approvals} request${impact.pending_approvals === 1 ? " is" : "s are"} still waiting for this person's approval.` : ""}
                    {impact.direct_reports > 0 ? ` ${impact.direct_reports} ${impact.direct_reports === 1 ? "person still reports" : "people still report"} to this person.` : ""}
                  </li>
                </>
              ) : null}
              <li data-testid="leaver-step-recovery">
                {open?.forfeited_recovery_days != null
                  ? (Number(open.forfeited_recovery_days) > 0 ? `${days(Number(open.forfeited_recovery_days))} of unused Recovery Leave were forfeited when employment ended.` : "No Recovery Leave was forfeited: none was unused.")
                  : "Recovery Leave forfeited at this exit is not on this record; see the Leave tab."}
              </li>
              <li data-testid="leaver-step-settlement">
                Final settlement: {canSeeSettlement ? <Link href={`${profileHref}?tab=compensation`} className="text-accent hover:underline">open the settlement on the Compensation tab</Link> : "prepared by Finance and HR on the Compensation tab."}
              </li>
              {employee.country_code === "PL" ? (
                <li data-testid="leaver-step-poland">
                  {polandRes.error ? <LoadError what="whether the Poland Annual Leave true-up was recorded" retryHref={profileHref} />
                    : polandRes.data ? (
                      (polandRes.data as { termination_date: string }).termination_date === employee.termination_date
                        ? "The Poland Annual Leave true-up is recorded for the last day."
                        : `The Poland Annual Leave true-up was recorded for ${longDate((polandRes.data as { termination_date: string }).termination_date)}, not for the current last day. HR must reconcile it before the final settlement.`
                    ) : (
                      <>
                        <span>The Poland Annual Leave true-up has not been recorded for this exit.</span>
                        {viewer.canManage ? <div className="mt-2"><PolandTrueUpButton employeeId={employee.id} /></div> : null}
                      </>
                    )}
                </li>
              ) : null}
            </ul>

            {pending ? null : viewer.canManage && employee.termination_date ? <CorrectExitDateForm employeeId={employee.id} currentLastDay={employee.termination_date} today={today} /> : null}
            {viewer.canManage && employee.termination_date && !pending ? (
              <RehireForm employeeId={employee.id} employeeName={name} lastDay={employee.termination_date} annualBalance={impact ? impact.annual_leave_balance : null} hasAccount={!!employee.user_id} />
            ) : null}
            {viewer.canManage && pending ? <p className="text-muted-foreground">Rehire and a new correction are available once the waiting correction is decided or withdrawn.</p> : null}
          </section>
        ) : null}

        {/* 4. A correction waiting for its independent review. */}
        {pending ? (
          <section className="space-y-2 rounded-md border border-border p-3" data-testid="pending-correction">
            <p className="font-medium">Correction of the last day, waiting for review</p>
            <p>Recorded: {longDate(pending.original_last_day)}. Proposed: <span className="font-medium">{longDate(pending.proposed_last_day)}</span>. Nothing has changed yet.</p>
            <p className="text-muted-foreground">Reason: {pending.reason}</p>
            {pending.prepared_by === viewerUserId ? (
              <>
                <p className="text-muted-foreground">You prepared this correction, so someone else must decide it: another HR Admin, the CEO or the CTO of this company.</p>
                <WithdrawCorrectionButton employeeId={employee.id} correctionId={pending.id} />
              </>
            ) : viewer.isFounder ? (
              <DecideCorrectionForm employeeId={employee.id} correctionId={pending.id} />
            ) : <p className="text-muted-foreground" data-testid="correction-waiting-executive">Waiting for a CEO or CTO for all companies to approve it. A second HR Admin is not needed.</p>}
          </section>
        ) : null}

        {/* 5. After a rehire: what the earlier period left behind. */}
        {!hasLeft && latestPeriod ? (
          <section className="space-y-2" data-testid="rehire-state">
            <p>Rehired from <span className="font-medium">{longDate(latestPeriod.rehire_start_date)}</span>. Earlier period: {longDate(latestPeriod.start_date)} to {longDate(latestPeriod.end_date)}.</p>
            {reviewOutstanding ? (
              <Alert variant="warning">
                The account has not been reactivated and no earlier access was restored. A System Administrator reviews roles and module access and records the review before reactivating.{" "}
                {canOpenAccess ? <Link href={peopleAccessHref(employee.user_id, employee.id, "account")} className="font-medium underline underline-offset-2">Open People & Access</Link> : null}
              </Alert>
            ) : null}
            {heldPeriod && heldPeriod.balance_separated_at === null ? (
              <div className="space-y-2 rounded-md border border-warning/40 p-3" data-testid="unseparated-annual-balance">
                {heldPeriod.annual_balance_status === "payment_not_tracked" ? (
                  <p className="font-medium text-warning">Annual Leave from the {held.length > 1 || waiting[0] !== heldPeriod ? `period that ended ${longDate(heldPeriod.end_date)}` : "earlier period"}: {days(Number(heldPeriod.annual_balance_at_rehire))}, still mixed with the current balance.{held.length > 1 ? ` ${held.length} earlier periods are waiting; this is the oldest not yet separated.` : ""}</p>
                ) : (
                  <p className="font-medium text-warning">Next: separate the period that ended {longDate(heldPeriod.end_date)}. It ended with no Annual Leave but has not been separated, so it comes first. Then the period that ended {longDate(waiting[0]!.end_date)}, with {days(Number(waiting[0]!.annual_balance_at_rehire))}.</p>
                )}
                {laterReconciled ? <p>A later period was already reconciled, so this figure cannot be worked out from the records. Enter how many of this period&apos;s days are still in the current balance (0 if none). HR decides this figure.</p> : null}
                <p className="text-muted-foreground">Nothing carries into a new period. Separating keeps the earlier balance on the earlier period for HR and Finance; the new period starts at zero. Nothing is paid or cleared.</p>
                {viewer.canManage && !impact ? <LoadError what="the current Annual Leave balance" retryHref={profileHref} note="Separating is withheld until it loads, so it is never decided against a balance you have not seen." /> : null}
                {viewer.canManage && impact ? <LifecycleForm step="separate" hidden={{ periodId: heldPeriod.id, expectedBalance: String(impact.annual_leave_balance) }} submit="Separate the earlier balance" variant="outline" fields={[
                  { name: "note", label: "Why", required: true },
                  { name: "annualDays", label: "Earlier period's days (only if asked)", type: "number", hint: `Current Annual Leave balance: ${days(Number(impact.annual_leave_balance))}. Leave empty unless you are asked for it. Whole or half days; 0 is a figure, empty is not.` },
                ]} /> : null}
              </div>
            ) : heldPeriod ? (
              <div className="space-y-2 rounded-md border border-warning/40 p-3" data-testid="held-annual-balance">
                <p className="font-medium text-warning">Annual Leave from the {held.length > 1 ? `period that ended ${longDate(heldPeriod.end_date)}` : "earlier period"}: {days(Number(heldPeriod.separated_annual_days ?? heldPeriod.annual_balance_at_rehire))}, payment not tracked: HR and Finance to {heldPeriod.balance_separated_at ? "settle" : "reconcile"}.</p>
                <p className="text-muted-foreground">{heldPeriod.balance_separated_at
                  ? "It stays on the earlier period. It was not carried over, cleared or paid, and it does not stop new leave. When HR and Finance have dealt with it, record the outcome here."
                  : "It was not cleared or paid automatically, and Annual Leave cannot be booked for this person until it is reconciled. Leave booked across or after the earlier last day, if any, is reconciled first on the Compensation tab. First confirm the Annual Leave balance for the new period on the Leave tab, then record the reconciliation here."}</p>
                {viewer.canManage ? <ReconcileBalanceForm employeeId={employee.id} periodId={heldPeriod.id} /> : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* 6. History: earlier periods, cancelled exits and decided corrections stay visible. */}
        {periods.length > 0 || exits.some((x) => x.status === "cancelled") || corrections.some((c) => c.status !== "pending") ? (
          <section className="space-y-1" data-testid="exit-history">
            <p className="font-medium">History</p>
            <ul className="space-y-1 text-muted-foreground">
              {periods.map((p) => (
                <li key={p.id}>
                  Period {p.period_no}: {longDate(p.start_date)} to {longDate(p.end_date)}
                  {p.recovery_forfeited_days != null && Number(p.recovery_forfeited_days) > 0 ? `; ${days(Number(p.recovery_forfeited_days))} of Recovery Leave forfeited` : ""}
                  {p.annual_balance_status === "reconciled" ? "; Annual Leave reconciled" : p.annual_balance_status === "payment_not_tracked" ? "; Annual Leave payment not tracked" : ""}.
                </li>
              ))}
              {exits.filter((x) => x.status === "cancelled").map((x) => (
                <li key={x.id}>Exit scheduled for {longDate(x.last_day)} was cancelled{x.cancelled_at ? ` on ${formatInZone(x.cancelled_at, timeZone)}` : ""}{x.cancel_reason ? `: ${x.cancel_reason}` : ""}.</li>
              ))}
              {corrections.filter((c) => c.status !== "pending").map((c) => (
                <li key={c.id}>
                  Correction from {longDate(c.original_last_day)} to {longDate(c.proposed_last_day)}: {c.status}{c.decided_at ? ` on ${formatInZone(c.decided_at, timeZone)}` : ""}{c.decision_note ? ` (${c.decision_note})` : ""}.
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}

const nextDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** When access ends or ended, and whether that has been applied. */
function AccessLine({ exit, timeZone, accessDue }: { exit: ExitRecord; timeZone: string; accessDue: boolean }) {
  const at = formatInZone(exit.access_cutoff_at, timeZone);
  if (exit.access_applied_at) {
    const how = exit.access_outcome === "deactivated" ? "The account was deactivated" : exit.access_outcome === "no_account" ? "No sign-in account was linked, so there was nothing to end" : "The account was already inactive";
    return <span data-testid="access-line">Access cutoff: {at}. {how} ({formatInZone(exit.access_applied_at, timeZone)}).</span>;
  }
  if (accessDue && exit.access_blocker) {
    return <span className="font-medium text-destructive" data-testid="access-line">Access cutoff: {at}. Access has NOT been removed: {exit.access_blocker}. A System Administrator must resolve this in People & Access.</span>;
  }
  if (accessDue) return <span className="font-medium text-destructive" data-testid="access-line">Access cutoff: {at}. It has passed and access has not been removed yet: the scheduled run has not processed it.</span>;
  return <span data-testid="access-line">Access to the system ends on {at}.</span>;
}
