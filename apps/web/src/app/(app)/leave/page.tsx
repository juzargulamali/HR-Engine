import { FilterForm, FilterLink, FilterResults, FilterScope } from "@/components/workspace/filter-form";
import { dateText } from "@/lib/projects/format";
import { LoadError } from "@/components/workspace/states";
import Link from "next/link";
import { getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { CancelRequestButton } from "./cancel-request-button";
import { AdvanceRecheckNote } from "./advance-recheck-note";
import { parseLeaveRequestImpact, type AdvanceRecheck } from "@/lib/leave/requestPreview";
import { LeaveChangeControls } from "./leave-change-controls";
import { LifecycleForm } from "@/components/hr/lifecycle-form";
import { ReturnQueueCard, loadReturnQueue } from "./return-queue";
import { LeaveChangeSummary } from "./leave-change-summary";
import { parseLeaveChangeStates, type LeaveChangeState } from "@/lib/leave/change";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge, statusNextAction } from "@/components/ui/status-badge";
import type { RequestStatus } from "@/types/database.types";
import { CalendarDays, Clock } from "lucide-react";
import { OsStatCard } from "@/components/os/stat-card";
import { EVENT_TYPE_LABELS } from "@/lib/recovery/labels";
import { loadLeaveApprover, type LeaveApprover } from "@/lib/leave/approver";
import { loadQueuedRequestIds } from "@/lib/approvals/pending";
import { loadLeaveTeam } from "@/lib/leave/team-data";
import { TeamLeaveSection } from "./team-section";
import { leaveWaitingLines, parseExecutiveLeaveRoute, parseLeaveWaitingStates, type LeaveWaitingState } from "@/lib/leave/waiting";
import { MyRecoveryCredits } from "./my-recovery-credits";
import { sentLateLine } from "@/lib/leave/requestPreview";
import type { RecoveryCreditLot } from "@/lib/actions/recoveryCredit";
import { InfoHint } from "@/components/ui/info-hint";
import { leaveTypeLabel } from "@/lib/leave/type-label";
import { effectiveEnd } from "@/lib/leave/effective";
import { notInstalled as columnNotInstalled } from "@/lib/hr/lifecycle";

export const metadata = { title: "Leave" };

const STATUS_VALUES: RequestStatus[] = ["submitted", "pending_approval", "approved", "rejected", "cancelled"];


export default async function LeavePage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { status: statusParam } = await searchParams;
  const session = await getCurrentSession();
  if (!session) return null;

  // A failed role / employee read is not "no employee record": say it could not load.
  if (session.loadFailed) return <LoadError what="your account" />;

  if (!session.employeeId) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>My Leave</CardTitle>
        </CardHeader>
        <CardContent className="text-muted-foreground">
          No employee record is linked to your account yet — nothing to show here.
        </CardContent>
      </Card>
    );
  }

  const status = statusParam && (STATUS_VALUES as string[]).includes(statusParam) ? (statusParam as RequestStatus) : "";
  const supabase = await createClient();

  // This employee's own business-local date — "is this request still
  // upcoming" must use their own country's calendar day, not the server's
  // UTC one.
  const { data: me, error: meError } = await supabase.from("employees").select("country_code, company_id").eq("id", session.employeeId).maybeSingle();
  const today = getBusinessDateString(resolveCountryTimeZone(me?.country_code));

  let requestsQuery = supabase
    .from("leave_requests")
    .select("id, leave_type_code, start_date, end_date, total_days, status, reason, created_at, employment_ended_on")
    .eq("employee_id", session.employeeId)
    .order("start_date", { ascending: false });
  if (status) requestsQuery = requestsQuery.eq("status", status);

  const employeeId = session.employeeId;
  // Each part stands alone: one that cannot be read says so and the rest still show. The approver and the team are read through the person's own session.
  const [{ data: leaveBalances, error: balancesError }, { data: compBalance, error: compError }, { data: requests, error: requestsError }, recoveryRes, approverRes, team] = await Promise.all([
    supabase.from("leave_balances").select("leave_type_code, balance_days").eq("employee_id", employeeId),
    // The ONE spendable Recovery figure (expired days excluded, cancellations returned to the credit they came from): the same number the approver and the approval itself use.
    supabase.rpc("comp_day_spendable", { p_employee_id: employeeId }),
    requestsQuery,
    supabase.from("recovery_credit_requests").select("id, work_date, event_type, proposed_days, status").eq("employee_id", employeeId).in("status", ["submitted", "pending_approval"]).order("work_date", { ascending: false }).limit(20),
    me?.company_id ? loadLeaveApprover(supabase, { companyId: me.company_id, employeeId, userId: session.userId }).then((v): { ok: LeaveApprover } | { failed: true } => ({ ok: v })).catch((e) => { console.error("[leave] approver could not be loaded", e); return { failed: true as const }; }) : Promise.resolve({ failed: true as const }),
    loadLeaveTeam(supabase, { employeeId, grants: session.grants }, today),
  ]);
  // "Awaiting approval." is said only for a request whose waiting approval step was actually read (wording only; nothing is decided from it).
  // HR Batch 1 correction (Q13, Q01): what a waiting request of the person's own is waiting for beyond its reviewer (a reviewer to be named by HR, HR's agreement
  // to an advance, HR's decision on a Recovery Leave exception), how their own leave is routed when they are a CEO or CTO, and their Recovery credits with each
  // one's last usable date. Each read stands alone; one that fails says so. A function that is not installed in this environment adds nothing.
  const notInstalled = (e: { code?: string } | null) => !!e && (e.code === "42883" || e.code === "PGRST202");
  const [waitingRes, execRes, lotsRes, changeRes] = await Promise.all([supabase.rpc("my_leave_waiting_states"), supabase.rpc("my_leave_executive_route"), supabase.rpc("recovery_credit_lots", { p_employee_id: employeeId }), supabase.rpc("my_leave_change_states")]);
  // HR Batch 1 round 2 (owner answer 14): approved leave is cancelled or moved only when the manager approves. For each approved request: the days first
  // booked, returned and still charged, what may be asked for, and the ask that is waiting. undefined = not installed here (the earlier Cancel button stays);
  // null = the read failed (said on each approved row; no control is offered on a guess).
  const changeStates: Map<string, LeaveChangeState> | null | undefined = notInstalled(changeRes.error) ? undefined : changeRes.error ? null : parseLeaveChangeStates(changeRes.data);
  if (changeStates === null) console.error("[leave] changes to approved leave could not be loaded", changeRes.error);
  const waitingStates: Map<string, LeaveWaitingState> | null = notInstalled(waitingRes.error) ? new Map() : waitingRes.error ? null : parseLeaveWaitingStates(waitingRes.data);
  if (waitingStates === null) console.error("[leave] waiting states could not be loaded", waitingRes.error);
  // undefined = could not be read; null = the ordinary route applies
  const execRoute = notInstalled(execRes.error) ? null : execRes.error ? undefined : parseExecutiveLeaveRoute(execRes.data);
  const creditLots: RecoveryCreditLot[] | null | undefined = notInstalled(lotsRes.error) ? undefined : lotsRes.error || !Array.isArray(lotsRes.data) ? null : (lotsRes.data as RecoveryCreditLot[]);
  if (creditLots === null) console.error("[leave] recovery credits could not be loaded", lotsRes.error);
  // HR Batch 1 round 2 (Q01): for each of the person's own waiting Annual Leave requests, what a decision made now would meet (the advance is worked out again
  // from the balance as it is). undefined = could not be read (said on the row); null = nothing holds the request.
  const recheckById = new Map<string, AdvanceRecheck | null | undefined>(
    await Promise.all(
      (requests ?? []).filter((r) => r.leave_type_code === "annual" && (r.status === "submitted" || r.status === "pending_approval")).map(async (r): Promise<[string, AdvanceRecheck | null | undefined]> => {
        try {
          const { data, error } = await supabase.rpc("leave_request_impact", { p_request_id: r.id });
          if (notInstalled(error)) return [r.id, null];
          const impact = error ? null : parseLeaveRequestImpact(data);
          return [r.id, impact ? (impact.recheck ?? null) : undefined];
        } catch {
          return [r.id, undefined];
        }
      }),
    ),
  );
  /** Requests whose advance recheck holds them: the note under each says what is needed and from whom. */
  const heldIds = new Set([...recheckById].filter(([, c]) => c && !["covered", "ready", "hr_needed", "hr_declined"].includes(c.state)).map(([id]) => id));
  const queued = await loadQueuedRequestIds(supabase, "leave_request", (requests ?? []).filter((r) => r.status === "submitted" || r.status === "pending_approval").map((r) => r.id));
  // HR Batch 1 (Q28): the reason the approver gave for a rejection, shown to the person on the request itself. Read through the person's own session
  // (they may already read the approval steps of their own requests). A failed read says so; a rejection with no reason says that too.
  const rejectedIds = (requests ?? []).filter((r) => r.status === "rejected").map((r) => r.id);
  const rejectionRes = rejectedIds.length > 0
    ? await supabase.from("approvals").select("entity_id, comments, decided_at").eq("entity_type", "leave_request").eq("decision", "rejected").in("entity_id", rejectedIds)
    : { data: [] as { entity_id: string; comments: string | null; decided_at: string | null }[], error: null };
  const rejectionReasons = rejectionRes.error ? null : new Map((rejectionRes.data ?? []).map((a) => [a.entity_id, (a.comments ?? "").trim()]));
  if (rejectionRes.error) console.error("[leave] rejection reasons could not be loaded", rejectionRes.error);
  // Early returns already verified (database update 108); where that is not installed there are none.
  const returnedRes = await supabase.from("leave_requests").select("id, returned_last_day, returned_half").eq("employee_id", employeeId).not("returned_last_day", "is", null);
  const returned = new Map((returnedRes.error ? [] : returnedRes.data ?? []).map((x) => [x.id, x.returned_half ? `${x.returned_last_day} (half of that day)` : x.returned_last_day]));
  // A booking sent before the latest rehire belongs to the earlier employment: it is not reported as an early return from this screen.
  const rehireRes = await supabase.from("employment_periods").select("rehired_at").eq("employee_id", employeeId).order("rehired_at", { ascending: false }).limit(1);
  const rehiredAt = rehireRes.error ? null : rehireRes.data?.[0]?.rehired_at ?? null;
  const recoveryFailed = !!recoveryRes.error;
  if (recoveryFailed) console.error("[leave] recovery requests could not be loaded", recoveryRes.error);
  const approver = "ok" in approverRes ? approverRes.ok : null;

  const returnQueue = await loadReturnQueue(supabase);

  // A failed read is never "0 days" or "No leave requests yet": each part says it could not load.
  // A NULL spendable figure means it could not be read: never shown as 0.
  const balancesFailed = !!(balancesError || compError || compBalance === null || compBalance === undefined);
  const requestsFailed = !!(requestsError || meError) || (!!returnedRes.error && !columnNotInstalled(returnedRes.error));
  if (balancesFailed) console.error("[leave] balances could not be loaded", balancesError ?? compError);
  if (requestsFailed) console.error("[leave] requests could not be loaded", requestsError ?? meError);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">My Leave</h1>
          <p className="text-muted-foreground">Your leave balances and requests.</p>
        </div>
        <Link href="/leave/new" className={cn(buttonVariants({ size: "sm" }))}>
          Request leave
        </Link>
      </div>

      <p className="text-sm" data-testid="leave-approver">
        <span className="text-muted-foreground">Your leave requests go to </span>
        {approver === null || (approver.kind === "self_approved" && execRoute === undefined) ? <span className="text-destructive">Could not load who approves your leave. <Link href="/leave" className="font-medium underline underline-offset-2">Try again</Link></span>
          : approver.kind === "person" ? <strong>{approver.name}</strong>
          : approver.kind === "self_approved" ? (
              execRoute?.kind === "person" ? <span><strong>{execRoute.name ?? "a CEO or CTO for all companies"}</strong>, a CEO or CTO for all companies: an executive of one company does not approve their own leave.</span>
              : execRoute?.kind === "needs_reviewer" ? <span>nobody yet. Your own leave is decided only by a different, active CEO or CTO for all companies, and there is none now. A request you send is kept with HR, and an HR Admin of your company names a reviewer as soon as there is such a person. Nobody else can decide it.</span>
              : execRoute?.kind === "auto" ? <span>nobody: as a CEO or CTO for all companies your own ordinary leave needs no approver: it is processed when you send it and recorded in your name. A request that includes advance Annual Leave or a Recovery Leave exception still waits for HR and another CEO or CTO.</span>
              : <span>nobody: as a company executive your own leave needs no approver.</span>)
          : <span>nobody yet. {approver.why}</span>}
        {approver?.kind === "person" ? <span className="text-muted-foreground"> first.</span> : null}
      </p>

      {balancesFailed ? (
        <LoadError what="your leave balances" retryHref="/leave" note="This is a problem loading the information, not zero days." />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {/* Recovery Leave is spent only from the Recovery Leave (comp day) balance shown below; a stray 'recovery' leave-ledger balance is not spendable, so it gets no card of its own. */}
          {(leaveBalances ?? []).filter((b) => b.leave_type_code !== "recovery").map((b) => (
            <OsStatCard key={b.leave_type_code} label={leaveTypeLabel(b.leave_type_code)} value={`${b.balance_days} days`} icon={CalendarDays} edge={Number(b.balance_days) > 0 ? "cyan" : "muted"} compact={false} />
          ))}
          <OsStatCard label="Recovery Leave" value={`${Number(compBalance)} days`} icon={Clock} edge={Number(compBalance) > 0 ? "blue" : "muted"} compact={false} />
        </div>
      )}

      {!balancesFailed ? (() => {
        // A balance below zero is advance leave (taken before it was earned): said in words, never left as a bare minus or shown as zero.
        const annual = (leaveBalances ?? []).find((b) => b.leave_type_code === "annual");
        const advance = annual && Number(annual.balance_days) < 0 ? Math.abs(Number(annual.balance_days)) : 0;
        return (
          <div className="space-y-1 text-sm text-muted-foreground">
            {advance > 0 ? <p className="text-warning" data-testid="my-leave-advance">You have {advance} day{advance === 1 ? "" : "s"} of advance Annual Leave outstanding (leave taken before it was earned). It is kept as a negative balance until you earn it back; it is never turned into unpaid leave or a wage deduction automatically.</p> : null}
            {annual ? <p data-testid="my-leave-carry-note">HR applies carry-over limits when it confirms your balance.<InfoHint label="carry-over limits" className="ml-1">Limits are not applied automatically. When you request leave, the form shows whether HR has confirmed your balance yet.</InfoHint></p> : null}
          </div>
        );
      })() : null}

      {creditLots === undefined ? null : <MyRecoveryCredits lots={creditLots} today={today} />}

      {recoveryFailed ? (
        <LoadError what="your Recovery Leave requests" retryHref="/leave" note="This is a problem loading the information, not an empty list." />
      ) : (recoveryRes.data ?? []).length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Recovery Leave waiting for approval</CardTitle>
          </CardHeader>
          <CardContent>
            <Table stack>
              <TableHeader>
                <TableRow><TableHead>Day worked</TableHead><TableHead>Kind</TableHead><TableHead>Days</TableHead><TableHead>Status</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {(recoveryRes.data ?? []).map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap tabular-nums">{r.work_date}</TableCell>
                    <TableCell>{EVENT_TYPE_LABELS[r.event_type] ?? r.event_type}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{r.proposed_days}</TableCell>
                    <TableCell><StatusBadge status={r.status} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>My requests</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <FilterScope>
          <FilterForm values={{ status }} className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="status">Status</Label>
              <Select id="status" name="status" defaultValue={status}>
                <option value="">All</option>
                {STATUS_VALUES.map((s) => (
                  <option key={s} value={s}>
                    {s.replace(/_/g, " ")}
                  </option>
                ))}
              </Select>
            </div>
            <button type="submit" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
              Apply
            </button>
            {status ? (
              <FilterLink href="/leave" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
                Reset
              </FilterLink>
            ) : null}
          </FilterForm>
          <FilterResults of={status}>
          {requestsFailed ? <LoadError what="your leave requests" retryHref="/leave" note="This is a problem loading the information, not an empty history." /> : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Dates</TableHead>
                <TableHead>Days</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {(requests ?? []).map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{leaveTypeLabel(r.leave_type_code)}</TableCell>
                  <TableCell>
                    <div className="min-w-0">
                      {r.start_date === r.end_date ? dateText(r.start_date) : `${dateText(r.start_date)} – ${dateText(r.end_date)}`}
                      {returned.get(r.id) ? (
                        <p className="whitespace-normal text-sm text-muted-foreground" data-testid="leave-returned-early">Returned early: leave counted up to {dateText(returned.get(r.id))}. The dates after it no longer count; the original booking is kept.</p>
                      ) : effectiveEnd(r) < r.end_date ? (
                        <p className="whitespace-normal text-sm text-muted-foreground" data-testid="leave-earlier-employment">From your earlier employment: dates after {dateText(r.employment_ended_on)} no longer count.</p>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{r.total_days}</TableCell>
                  <TableCell>
                    <div className="space-y-0.5">
                      <StatusBadge status={r.status} />
                      {(r.status === "submitted" || r.status === "pending_approval") && (heldIds.has(r.id) || (waitingStates?.get(r.id) && leaveWaitingLines(waitingStates.get(r.id)!, "requester").length > 0))
                        ? null /* the lines below say who or what it waits for; the badge already says it was sent */
                        : <p className="text-sm text-muted-foreground">{statusNextAction(r.status, { queued: queued?.has(r.id) })}</p>}
                      {(r.status === "submitted" || r.status === "pending_approval") && r.created_at && sentLateLine(r.start_date, getBusinessDateString(resolveCountryTimeZone(me?.country_code), new Date(r.created_at))) ? (
                        <p className="text-sm text-muted-foreground" data-testid="leave-sent-late">{sentLateLine(r.start_date, getBusinessDateString(resolveCountryTimeZone(me?.country_code), new Date(r.created_at)))}</p>
                      ) : null}
                      {r.status === "submitted" || r.status === "pending_approval" ? (
                        waitingStates === null
                          ? <p className="text-sm text-destructive" data-testid="leave-waiting-failed">Could not load what this request is waiting for. Reload the page to try again.</p>
                          : waitingStates.get(r.id)
                            ? leaveWaitingLines(waitingStates.get(r.id)!, "requester", { timeZone: resolveCountryTimeZone(me?.country_code), held: heldIds.has(r.id) }).map((l) => <p key={l.text} className={l.tone === "warning" ? "text-sm text-warning" : "text-sm"} data-testid="leave-waiting-line">{l.text}</p>)
                            : null
                      ) : null}
                      {recheckById.has(r.id) ? <AdvanceRecheckNote requestId={r.id} recheck={recheckById.get(r.id)} /> : null}
                      {changeStates === null && r.status === "approved" ? (
                        <p className="text-sm text-destructive" data-testid="leave-change-failed">Could not load the days charged for this leave, or whether a change to it is waiting. Reload the page to try again. Nothing was changed.</p>
                      ) : changeStates?.get(r.id) ? (
                        <LeaveChangeSummary state={changeStates.get(r.id)!} viewer="requester" />
                      ) : null}
                      {r.status === "rejected" ? (
                        <p className="text-sm" data-testid="leave-rejection-reason">
                          {rejectionReasons === null
                            ? "Could not load the reason for this decision. Reload the page to try again."
                            : rejectionReasons.get(r.id)
                              ? `Reason given: ${rejectionReasons.get(r.id)}`
                              : "No reason was recorded. Ask your approver, or ask HR to review."}
                        </p>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    {r.status === "approved" && r.start_date <= today && effectiveEnd(r) >= r.start_date && !(rehiredAt && r.created_at && r.created_at <= rehiredAt) && changeStates !== undefined && !changeStates?.get(r.id)?.openChange ? (
                      <details data-testid="report-early-return">
                        <summary className="min-h-11 cursor-pointer text-accent">I came back early</summary>
                        <div className="mt-2 max-w-xs">
                          <LifecycleForm step="reportReturn" hidden={{ requestId: r.id }} submit="Report my return" fields={[
                            { name: "firstDay", label: "First day actually back", type: "date", required: true, min: r.start_date, max: today },
                            { name: "half", label: "Back for half of that day only", type: "checkbox" },
                            { name: "note", label: "Note", type: "textarea", required: true },
                          ]} />
                        </div>
                      </details>
                    ) : null}
                    {r.status === "submitted" || r.status === "pending_approval" ? (
                      <CancelRequestButton requestId={r.id} />
                    ) : effectiveEnd(r) < r.end_date ? null : ( // released dates: nothing on this booking can be cancelled or moved
                    r.status === "approved" && changeStates === undefined && r.start_date > today ? (
                      <CancelRequestButton requestId={r.id} restoresBalance />
                    ) : r.status === "approved" && changeStates?.get(r.id) ? (
                      ((s: LeaveChangeState) => (
                        <LeaveChangeControls
                          requestId={r.id}
                          startDate={s.startDate}
                          endDate={s.endDate}
                          remainingCharge={s.remainingCharge}
                          canAskCancel={s.canAskCancel}
                          canAskChange={s.canAskChange}
                          canAskReturn={s.canAskReturn}
                          open={s.openChange ? { id: s.openChange.id, needsManager: s.openChange.status === "waiting_manager" && s.openChange.needsManager } : null}
                        />
                      ))(changeStates.get(r.id)!)
                    ) : null
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {(requests ?? []).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5}>
                    <EmptyState dense title={status ? "No leave requests with that status." : "No leave requests yet."} />
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          )}
          </FilterResults>
          </FilterScope>
        </CardContent>
      </Card>

      <ReturnQueueCard data={returnQueue} />
      <TeamLeaveSection result={team} today={today} />
    </div>
  );
}
