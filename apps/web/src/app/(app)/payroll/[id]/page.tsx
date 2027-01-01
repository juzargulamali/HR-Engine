import Link from "next/link";
import { momentDateText } from "@/lib/format/business-date";
import { notFound } from "next/navigation";
import { resolveCountryTimeZone, canDownloadPayrollReconciliation, canManagePayrollExport, canPreparePayrollRun, canViewPayrollExport } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { RunStepper } from "./run-stepper";
import { FigureField, FiguresToggle, Money, TypedText } from "@/components/payroll/figures";
import { NetFigures } from "@/components/payroll/net-figures";
import { reconciledBreakdown } from "@/lib/payroll/breakdown";
import { encashmentLineText, employeeSubtotalText, runTotalText } from "./hold-totals";
import { ENCASHMENT_PENDING_NOTE, isAffectedRun, isAutoEncashmentLine } from "@/lib/actions/payroll-encashment-hold";
import { Alert } from "@/components/ui/alert";
import { RunActions } from "./run-actions";
import { CARRIED_CORRECTIONS_HREF, carriedDirectionWords, isCarriedCorrectionLine, leavePayHoldWords } from "@/lib/payroll/carried-correction";
import { EditPayrollLineForm } from "./edit-payroll-line-form";
import { DeletePayrollLineButton } from "./delete-payroll-line-button";
import { AddManualPayrollLineForm } from "./add-manual-payroll-line-form";
import { BackLink } from "@/components/workspace/list-memory";
import { AccessNotice } from "@/components/os/access-notice";
import { LoadError } from "@/components/workspace/states";
import { basisLines, changedCaseWords, noteWords, reasonWords, type ChangedCase, type InclusionBasis } from "@/lib/payroll/inclusion-reasons";
import { ReviewDecisionForm } from "./review-decision-form";
import { StatementRelease } from "./statement-release";
import { FirstSalarySection } from "./first-salary";
import { RunDecision } from "./run-decision";
import { ReleaseExceptionCard } from "./release-exception-card";
import { parseExceptionView } from "@/lib/payroll/release-exception";
import { parsePayrollRunState, payrollStageWords, payrollTotalsText } from "@/lib/payroll/run-state";

export const metadata = { title: "Payroll run" };

const COMPONENT_LABELS: Record<string, string> = {
  basic_salary: "Basic salary",
  other_allowance: "Other allowance",
  reimbursement: "Reimbursement",
  leave_encashment: "Leave encashment",
  bonus: "Bonus",
  deduction: "Deduction",
};

/** Leave encashment recorded in days is not money and is left out of every total. */
const onHoldNote = (affected: boolean) => (affected ? ". Leave encashment recorded in days is left out." : "");

export default async function PayrollRunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getCurrentSession();
  if (!session) return null;

  const supabase = await createClient();
  const { data: run, error: runError } = await supabase
    .from("payroll_export_runs")
    .select("id, company_id, period_month, period_year, status, authorized_by, authorized_at, sent_at, lines_checked_at, replaces_run_id")
    .eq("id", id)
    .maybeSingle();
  // "Not found" is only for a run that is absent or not visible; a failed read says it could not load.
  if (runError) return <LoadError what="this payroll run" retryHref={`/payroll/${id}`} />;
  if (!run) notFound();

  // The list page already blocks non-viewers outright; this detail page is
  // reachable directly by URL regardless of whether a link to it was ever
  // shown, so it needs the same gate — RLS alone (payroll_runs_select)
  // would otherwise be the only thing standing between an unauthorized
  // signed-in user and this run's full salary line items.
  if (!canViewPayrollExport(session.grants, run.company_id)) {
    return <AccessNotice title="Payroll">You do not have access to this payroll run. Payroll is for the HR Admin, Finance, CEO and CTO of the run&apos;s company.</AccessNotice>;
  }

  // Where the run stands and what THIS person may do on it, as the database says it (payroll_run_state, row 96 B10). A failed or
  // unreadable answer offers no button and says it could not load; it is never read as "nothing to do".
  const { data: stateData, error: stateError } = await supabase.rpc("payroll_run_state", { p_run_id: id });
  const state = stateError ? null : parsePayrollRunState(stateData);
  const stageWords = state ? payrollStageWords(state) : null;

  // Sending an approved, unsent run that still has a known or uncertain leave pay difference (row 97). A database without it shows nothing.
  type ExceptionLoad = { state: "none" } | { state: "failed" } | { state: "ok"; view: NonNullable<ReturnType<typeof parseExceptionView>> };
  let exceptionLoad: ExceptionLoad = { state: "none" };
  if (run.status === "approved" && !run.sent_at) {
    const { data: exData, error: exError } = await supabase.rpc("payroll_release_exception_view", { p_run_id: id });
    if (exError && (exError.code === "42883" || exError.code === "PGRST202")) exceptionLoad = { state: "none" };
    else {
      const view = exError ? null : parseExceptionView(exData);
      exceptionLoad = !view ? { state: "failed" } : view.findings.length > 0 || view.exception ? { state: "ok", view } : { state: "none" };
    }
  }

  const [{ data: lines, error: linesError }, { data: employees, error: employeesError }, { data: company, error: companyError }, { data: inclusions, error: inclusionsError }, { data: exportsMade, error: exportsError }] = await Promise.all([
    supabase
      .from("payroll_export_lines")
      .select("*")
      .eq("run_id", id),
    supabase.from("employees").select("id, first_name, last_name").eq("company_id", run.company_id).is("deleted_at", null).order("first_name"),
    supabase.from("companies").select("default_currency, legal_name, country_code").eq("id", run.company_id).single(),
    supabase
      .from("payroll_run_inclusions")
      .select("employee_id, employee_name, outcome, reason_codes, notes, basis, currency, decision, decision_amount, decision_reason, decision_line_id, decided_at")
      .eq("run_id", id)
      .order("employee_name"),
    supabase.from("payroll_run_exports").select("version, exported_at, run_state").eq("run_id", id).order("version", { ascending: false }),
  ]);

  // Who is on the run and why (written when the lines are generated). A review case is open until Finance has decided it.
  const isDecided = (i: { decided_at: string | null; decision: string | null; decision_line_id: string | null }) =>
    Boolean(i.decided_at) && (i.decision === "no_salary_line" || (i.decision === "pay_amount" && Boolean(i.decision_line_id)));
  const reviewCases = (inclusions ?? []).filter((i) => i.outcome === "needs_review");
  const openReviews = reviewCases.filter((i) => !isDecided(i)).length;
  const excluded = (inclusions ?? []).filter((i) => i.outcome === "excluded");
  const noted = (inclusions ?? []).filter((i) => i.outcome === "included" && (i.notes ?? []).length > 0);
  const reasonsRecorded = !inclusionsError && (inclusions ?? []).length > 0;
  const isApproved = run.status === "approved";
  // Who may download the full file (row 97): Finance of the company, or a founder. HR alone sees no button. The database checks again.
  // The stored download history is readable by the same people only (policy payroll_run_exports_select), so for anyone else an empty list would not prove nobody took the file.
  const mayReadDownloads = canDownloadPayrollReconciliation(session.grants, run.company_id);
  // A leave request still waiting for a Finance review holds an approved, unsent run (the database refuses the file and Mark as sent). This is the run state's own count;
  // an unreadable state is never read as clear.
  const reviewHold = isApproved && !run.sent_at && (state?.leave_reviews_waiting ?? 0) > 0;
  const mayDownload = mayReadDownloads && state?.viewer.can_export === true;

  // Run history times in the run company's own time zone, in words rather than a raw server timestamp.
  const runTime = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: resolveCountryTimeZone(company?.country_code), day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
  const employeeName = new Map((employees ?? []).map((e) => [e.id, `${e.first_name} ${e.last_name}`]));
  // Finance writes hand-entered lines on a draft; HR prepares, re-checks, submits and replaces (payroll roles, row 96 B10).
  const canManage = canManagePayrollExport(session.grants, run.company_id);
  const canPrepare = canPreparePayrollRun(session.grants, run.company_id);
  const isDraft = run.status === "draft";
  const canRecordReview = state?.viewer.can_record_review === true;

  type PayrollLine = NonNullable<typeof lines>[number];
  const linesByEmployee = new Map<string, PayrollLine[]>();
  for (const line of lines ?? []) {
    const bucket = linesByEmployee.get(line.employee_id);
    if (bucket) bucket.push(line);
    else linesByEmployee.set(line.employee_id, [line]);
  }
  // Employees with at least one line, ordered by name.
  const employeeIds = [...linesByEmployee.keys()].sort((a, b) =>
    (employeeName.get(a) ?? "").localeCompare(employeeName.get(b) ?? ""),
  );
  const affected = !linesError && isAffectedRun(lines ?? []);
  // A run already sent is history, not a hold: it shows its original sent date and explains the day quantity. Approved-but-unsent affected runs stay held.
  const historical = affected && Boolean(run.sent_at);
  const onHold = affected && !run.sent_at;
  const grandTotal = runTotalText(lines ?? [], historical);

  // Exceptional recovery, this page only: a run marked "submitted" that never reached Finance (no approval step at all). The database
  // says so (stage "unrouted") and says whether this person may send it (an HR Admin of the company); it rechecks when the button is pressed.
  const needsRouting = state?.stage === "unrouted" && state.viewer.can_submit && !run.authorized_by && !run.authorized_at && !run.sent_at && !linesError;

  // Whose records changed since the lines were last checked (a leaver, a joiner, a pay change). Asked only while it matters: a draft
  // (any change means "re-check first") and a run with an approver (only a change that affects this period stops the approval). The
  // database refuses the submit and the approval itself; this shows why before anyone presses a button. A failed read is said, not hidden.
  const isWaiting = run.status === "submitted" || run.status === "pending_approval";
  let changed: ChangedCase[] | null = [];
  if (reasonsRecorded && (isDraft || isWaiting)) {
    const { data: changedRows, error: changedError } = await supabase.rpc("payroll_run_changes_since_check", { p_run_id: run.id });
    changed = changedError || !Array.isArray(changedRows) ? null : (changedRows as ChangedCase[]).filter((c) => isDraft || c.material);
  }

  // Payroll correction (Q25). A draft with no completed check cannot be submitted (the database refuses it); a rejected run can be
  // replaced once by a linked draft. Whether a replacement exists is read here; a failed read offers nothing and says so.
  const unchecked = isDraft && !run.lines_checked_at;
  let replacementId: string | null = null;
  let replacementError = false;
  if (run.status === "rejected") {
    const { data: next, error: nextError } = await supabase.from("payroll_export_runs").select("id").eq("replaces_run_id", run.id).maybeSingle();
    replacementError = Boolean(nextError);
    replacementId = next?.id ?? null;
  }

  return (
    <div className="space-y-6">
      <BackLink section="payroll" fallback="/payroll">Back to payroll</BackLink>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">
            Payroll run{company?.legal_name ? `: ${company.legal_name}` : ""} — {run.period_month}/{run.period_year}
          </h1>
          <p className="text-muted-foreground">
            {stageWords ? stageWords.owner : run.authorized_at ? `Approved ${runTime(run.authorized_at)}` : "Not approved yet"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2"><Badge>{run.status === "rejected" ? "returned" : run.status.replace(/_/g, " ")}</Badge><FiguresToggle /></div>
      </div>

      {!state ? (
        <LoadError what="where this run stands and what you can do on it" retryHref={`/payroll/${id}`} note="The lines below are real. No action is offered until this loads; this is a problem loading the information, not a missing permission." />
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
        <Card data-testid="run-net">
          <CardHeader>
            <CardTitle className="text-base">{historical ? "Net recorded on this run" : "Net on this run"}</CardTitle>
          </CardHeader>
          <CardContent>
            <NetFigures totals={state.totals} affected={affected} breakdown={linesError ? null : reconciledBreakdown(lines ?? [], state.totals, (l) => l.pay_category === "stipend" ? "Stipend" : COMPONENT_LABELS[l.component_code] ?? l.component_code.replace(/_/g, " "))} />
          </CardContent>
        </Card>
        <Card data-testid="run-state">
          <CardHeader>
            <CardTitle>Where this run stands: {stageWords!.owner}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <RunStepper state={state} />
            <p data-testid="run-next" className="text-base font-medium">{stageWords!.next}</p>
            <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
              <dt className="text-muted-foreground">Prepared by</dt>
              <dd>{state.prepared_by ?? "Not recorded"}{state.prepared_at ? `, ${runTime(state.prepared_at)}` : ""}</dd>
              <dt className="text-muted-foreground">Submitted to Finance by</dt>
              <dd>{state.submitted_at ? `${state.submitted_by ?? "Not recorded"}, ${runTime(state.submitted_at)}` : state.status === "draft" ? "Not submitted yet" : "Not recorded (submitted before this was kept)"}</dd>
              <dt className="text-muted-foreground">Finance check by</dt>
              <dd>{state.finance_checked_at ? `${state.finance_checked_by ?? "Not recorded"}, ${runTime(state.finance_checked_at)}` : ["pending_approval", "approved"].includes(state.status) ? "Not recorded (checked before this was kept)" : "Not checked yet"}</dd>
              <dt className="text-muted-foreground">Final approval by</dt>
              <dd>{state.authorised_at ? `${state.authorised_by ?? "Not recorded"}, ${runTime(state.authorised_at)}` : "Not approved"}</dd>
              <dt className="text-muted-foreground">Marked as sent by</dt>
              <dd>{state.sent_at ? `${state.sent_by ?? "Not recorded"}, ${runTime(state.sent_at)} (sent is not paid)` : "Not sent"}</dd>
              <dt className="text-muted-foreground">Totals by currency</dt>
              <dd className="tabular-nums" data-testid="run-totals"><Money>{payrollTotalsText(state.totals)}</Money>{onHoldNote(affected)}</dd>
            </dl>
            {state.history.filter((h) => h.decision !== "pending").length > 0 ? (
              <div className="space-y-1" data-testid="run-history">
                <p className="font-medium">Decisions so far</p>
                <ul className="list-disc space-y-0.5 pl-5">
                  {state.history.filter((h) => h.decision !== "pending").map((h, n) => (
                    <li key={n}>
                      {h.step === "finance" ? "Finance check" : h.step === "executive" ? "Final approval" : h.step}: {h.decision === "approved" ? (h.step === "finance" ? "checked and forwarded" : "approved") : h.decision === "rejected" ? "returned" : h.decision} by {h.person ?? "a person not recorded"}
                      {h.decided_at ? `, ${runTime(h.decided_at)}` : ""}
                      {h.reason ? <span className="block text-muted-foreground">Reason: <TypedText>{h.reason}</TypedText></span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {state.changed_since_finance_check ? (
              <Alert variant="destructive" data-testid="changed-after-check">
                <strong>Payroll changed.</strong> The figures on this run are no longer the ones Finance checked, so it cannot be approved as it stands. A CEO or CTO returns it with a reason and HR prepares the period again.
              </Alert>
            ) : null}
          </CardContent>
        </Card>
        </div>
      )}

      {run.replaces_run_id ? (
        <Alert data-testid="replaces-run">
          This run replaces a rejected run for the same period. <Link className="underline" href={`/payroll/${run.replaces_run_id}`}>Open the rejected run</Link> to see its decisions. Nothing was copied from it: this run is built from the records as they are now and needs its own review and approval.
        </Alert>
      ) : null}

      {run.status === "rejected" ? (
        replacementError ? (
          <LoadError what="whether this rejected run already has a replacement" retryHref={`/payroll/${id}`} note="No replacement can be prepared until this loads." />
        ) : replacementId ? (
          <Alert data-testid="replaced-by">
            <strong>Returned and replaced.</strong> This run stays on record with its decisions. <Link className="underline" href={`/payroll/${replacementId}`}>Open the replacement run</Link> for this period.
          </Alert>
        ) : (
          <Alert data-testid="rejected-no-replacement">
            <strong>Returned.</strong> This run stays on record with its decisions and its reason, and pays nothing. {canPrepare ? "Prepare the period again with \"Prepare a replacement run\" below." : "An HR Admin of this company prepares a replacement run for the period."}
          </Alert>
        )
      ) : null}

      {unchecked ? (
        <Alert data-testid="unchecked-draft">
          <strong>Not checked yet.</strong> The lines of this draft were never generated, or generating them did not finish. It cannot be submitted until a check completes.{canPrepare ? " Use \"Re-check for new lines\" below." : " An HR Admin of this company re-checks it."}
        </Alert>
      ) : null}

      {onHold ? (
        <Alert>
          <strong>On hold.</strong> {ENCASHMENT_PENDING_NOTE} This run contains leave encashment recorded in days, which is not money. You can review it, but it cannot be submitted, approved or marked as sent until that is settled. Totals below are partial and leave out the days.
        </Alert>
      ) : null}

      {historical ? (
        <Alert>
          <strong>Sent on {momentDateText(run.sent_at as string, resolveCountryTimeZone(company?.country_code))}.</strong> This is sent history. It records leave encashment as a quantity of days, not as money: those days are left out of the totals below, and this page does not show or verify what, if anything, was paid for them. Nothing here needs to be submitted again.
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>
            {linesError ? "Payroll table" : <Money>{`Payroll table (${employeeIds.length} employee${employeeIds.length === 1 ? "" : "s"}) — net total ${grandTotal}`}</Money>}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {linesError ? <LoadError what="the payroll lines" retryHref={`/payroll/${id}`} note="No total is shown: it is not zero, the lines could not be read." /> : null}
          {employeesError && !linesError ? <LoadError what="the employee names" retryHref={`/payroll/${id}`} note="The lines and totals below are correct; only the names could not be read." /> : null}
          {!linesError && employeeIds.length === 0 ? <p className="text-center text-sm text-muted-foreground">No lines yet.</p> : null}
          {employeeIds.map((employeeId) => {
            const empLines = linesByEmployee.get(employeeId) ?? [];
            return (
              <div key={employeeId} className="space-y-2 rounded-md border border-border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">{employeeName.get(employeeId) ?? (employeesError ? "Name could not load" : "—")}</h3>
                  <span className="text-sm font-medium">
                    Subtotal: <Money>{employeeSubtotalText(empLines, historical)}</Money>
                  </span>
                </div>
                <div className="space-y-1.5">
                  {empLines.map((l) => (
                    <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-1.5 first:border-0 first:pt-0">
                      <div className="min-w-0">
                        <span className="capitalize">{(l as { pay_category?: string | null }).pay_category === "stipend" ? "Stipend" : COMPONENT_LABELS[l.component_code] ?? l.component_code.replace(/_/g, " ")}</span>
                        {l.label ? <span className="ml-2 text-sm text-muted-foreground">— <TypedText>{l.label}</TypedText></span> : null}
                        {l.is_manual ? (
                          <span className="ml-2 rounded bg-secondary px-1.5 py-0.5 text-os-ui uppercase tracking-wide text-muted-foreground">
                            manual
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-3">
                        {isAutoEncashmentLine(l) ? (
                          <>
                            <span>{encashmentLineText(l.amount, historical, l.is_manual)}</span>
                            {isDraft && canManage ? <span className="text-sm text-muted-foreground">Kept while on hold</span> : null}
                          </>
                        ) : isCarriedCorrectionLine(l) ? (
                          // A carried leave pay correction: no Edit, no Delete, for anybody. The source and the route to correct it instead.
                          <div className="flex flex-col items-end gap-0.5 text-right" data-testid="carried-correction-line">
                            <span className="font-medium"><Money>{`${l.currency} ${l.amount}`}</Money></span>
                            <span className="text-sm text-muted-foreground">{carriedDirectionWords(l.amount)}. Locked: verified by Finance.</span>
                            {state?.viewer.is_finance ? (
                              <Link className="text-sm underline" href={CARRIED_CORRECTIONS_HREF}>Source and correction</Link>
                            ) : (
                              <span className="text-sm text-muted-foreground">Finance corrects it in Approvals.</span>
                            )}
                          </div>
                        ) : isDraft && canManage ? (
                          <>
                            <FigureField><EditPayrollLineForm lineId={l.id} runId={run.id} currentAmount={Number(l.amount)} /></FigureField>
                            <DeletePayrollLineButton lineId={l.id} runId={run.id} />
                          </>
                        ) : (
                          <span>
                            <Money>{`${l.currency} ${l.amount}`}</Money>
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {linesError ? null : (
          <div className="flex justify-end border-t border-border pt-3">
            <span className="text-base font-semibold">Grand total: <Money>{grandTotal}</Money></span>
          </div>
          )}
        </CardContent>
      </Card>

      {inclusionsError ? <LoadError what="who is on this run and why" retryHref={`/payroll/${id}`} note="The lines above are real. The reasons, and any case waiting for a Finance decision, could not be read, so do not treat this run as complete." /> : null}

      {!inclusionsError && !reasonsRecorded ? (
        <Alert>
          {isDraft
            ? "No inclusion reasons are recorded for this run yet. Use \"Re-check for new lines\" to work out who is on it and why."
            : "This run was generated before inclusion reasons were kept, so it has no list of who was left out and why."}
        </Alert>
      ) : null}

      {changed === null ? <LoadError what="whether the records changed since this run was last checked" retryHref={`/payroll/${id}`} note={isDraft ? "This is a problem loading the check, not a clean result, so the run cannot be submitted until it loads." : "This is a problem loading the check, not a clean result. The database still refuses an approval if the records changed."} /> : null}

      {changed !== null && changed.length > 0 ? (
        <Card data-testid="changed-since-check">
          <CardHeader>
            <CardTitle>{isDraft ? `Changed since the last check (${changed.length})` : `Changed since this run was submitted (${changed.length})`}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="max-w-3xl text-sm text-muted-foreground">
              {isDraft
                ? "The records for these people changed after the lines on this run were last checked, so the lines and cases below may be out of date. Use \"Re-check for new lines\". A decision already recorded for a case that did not change is kept. A case that changed is decided again. The run cannot be submitted until then. Nothing is calculated for you."
                : "The records for these people changed, in a way that affects this period, after this run was checked and submitted. It cannot be approved as it stands and it can no longer be re-checked. Whoever has it now returns it with a reason, and HR prepares the period again on the current records."}
            </p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {changed.map((c) => (
                <li key={c.employee_id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2 text-sm">
                  <span className="font-medium">{c.employee_name ?? "Name not recorded"}</span>
                  <span className="text-muted-foreground">{changedCaseWords(c)}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <FirstSalarySection runId={run.id} timeZone={resolveCountryTimeZone(company?.country_code)} />

      <StatementRelease runId={run.id} approved={isApproved} timeZone={resolveCountryTimeZone(company?.country_code)} />

      {reviewCases.length > 0 ? (
        <Card data-testid="review-cases">
          <CardHeader>
            <CardTitle>Needs Finance review ({openReviews} open of {reviewCases.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="max-w-3xl text-sm text-muted-foreground">
              These people have no automatic salary line, because the amount depends on a rule that is not set up here (for example a
              part month). Nothing is calculated for you. Finance records the amount for this run, or that there is no salary line, with
              the reason, on the draft or once HR has submitted the run. Finance cannot forward the run until every case has a decision.
              The figures shown are full monthly pay.
            </p>
            {reviewCases.map((i) => {
              const decided = isDecided(i);
              const own = i.employee_id === session.employeeId;
              return (
                <div key={i.employee_id} className="space-y-2 rounded-md border border-border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-medium">{i.employee_name ?? employeeName.get(i.employee_id) ?? "Name not recorded"}</h3>
                    <Badge variant={decided ? "default" : "secondary"}>{decided ? "Decided" : "Needs Finance review"}</Badge>
                  </div>
                  <p className="text-sm"><span className="font-medium">Why:</span> {reasonWords(i.reason_codes)}</p>
                  <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
                    {basisLines(i.basis as InclusionBasis).map((b) => <li key={b}><Money>{b}</Money></li>)}
                  </ul>
                  {decided ? (
                    <p className="text-sm">
                      <span className="font-medium">Decision:</span>{" "}
                      {i.decision === "pay_amount" ? <Money>{`Pay ${i.currency ?? ""} ${i.decision_amount} as salary on this run`}</Money> : "No salary line on this run"}. Reason: <TypedText>{i.decision_reason}</TypedText>
                    </p>
                  ) : null}
                  {canRecordReview ? (
                    own ? (
                      <p className="text-sm text-muted-foreground">This is your own pay. Another Finance person for this company must record this decision.</p>
                    ) : (
                      <ReviewDecisionForm
                        runId={run.id}
                        employeeId={i.employee_id}
                        currency={i.currency}
                        canSplit={(i.reason_codes ?? []).includes("converted_during_period")}
                        decided={decided ? { decision: i.decision ?? "", amount: i.decision_amount, reason: i.decision_reason } : null}
                      />
                    )
                  ) : null}
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      {excluded.length > 0 || noted.length > 0 ? (
        <Card data-testid="exclusions">
          <CardHeader>
            <CardTitle>Not given a salary line on this run ({excluded.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {excluded.length === 0 ? <p className="text-sm text-muted-foreground">Nobody was left out.</p> : (
              <ul className="divide-y divide-border rounded-md border border-border">
                {excluded.map((i) => (
                  <li key={i.employee_id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2 text-sm">
                    <span className="font-medium">{i.employee_name ?? "Name not recorded"}</span>
                    <span className="text-muted-foreground">{reasonWords(i.reason_codes)}{(i.notes ?? []).length > 0 ? `. ${noteWords(i.notes)}` : ""}</span>
                  </li>
                ))}
              </ul>
            )}
            {noted.length > 0 ? (
              <div className="space-y-1">
                <p className="text-sm font-medium">Included, with a note</p>
                <ul className="list-disc pl-5 text-sm text-muted-foreground">
                  {noted.map((i) => <li key={i.employee_id}>{i.employee_name ?? "Name not recorded"}: {noteWords(i.notes)}</li>)}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {isApproved && !run.sent_at && exceptionLoad.state === "failed" ? (
        <LoadError what="the exception to send this run as approved" retryHref={`/payroll/${id}`} note="This is a problem loading it, not a missing exception." />
      ) : null}
      {reviewHold ? (
        <p className="max-w-3xl text-sm" data-testid="run-held-by-leave-review">
          {state?.viewer.is_finance ? <><span className="font-medium">Payroll is on hold.</span> <Link className="underline" href="/approvals">Review the leave request in Approvals.</Link></> : <><span className="font-medium">Payroll is on hold</span> while Finance reviews a leave request.</>}
        </p>
      ) : null}
      {exceptionLoad.state === "ok" ? <ReleaseExceptionCard runId={run.id} view={exceptionLoad.view} timeZone={resolveCountryTimeZone(company?.country_code)} sendHeld={reviewHold || !state} /> : null}

      {isApproved ? (
        <Card className="max-w-3xl" data-testid="reconciliation-file">
          <CardHeader>
            <CardTitle>Reconciliation file</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              A CSV of this approved run for {company?.legal_name ?? "this company"} only: every line with its currency, who is included or
              left out and why, the basis of each Finance review, and who prepared, submitted, checked, approved and sent the run. It is a reconciliation
              file. It is not a bank file, and a file does not show that anyone was paid. Each download gets the next version number and is
              recorded against your name.
            </p>
            {reviewHold ? (
              <p className="text-sm text-muted-foreground" data-testid="file-held-by-leave-review">The file is not available while payroll is on hold.</p>
            ) : !run.sent_at && (state?.leave_pay_holds ?? 0) > 0 ? (
              <p className="text-sm" data-testid="file-held-by-leave-pay">
                <span className="font-medium">On hold.</span> {leavePayHoldWords(state?.leave_pay_holds ?? 0)} The file of these figures cannot be downloaded until Finance settles it, or the CEO or CTO approves an exception to send it as approved, in <Link className="underline" href={CARRIED_CORRECTIONS_HREF}>Approvals, Leave pay differences</Link>.
              </p>
            ) : !mayDownload ? (
              <p className="text-sm" data-testid="file-not-for-you">The reconciliation file is downloaded by Finance, the CEO or the CTO.</p>
            ) : (
            <form method="post" action={`/api/payroll/${run.id}/reconciliation`}>
              <button type="submit" className="rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-secondary/60">Download reconciliation file (CSV)</button>
            </form>
            )}
            {!mayReadDownloads ? (
              <p className="text-sm text-muted-foreground" data-testid="download-history-restricted">The download history is shown only to Finance, the CEO and the CTO. Not seeing it here does not mean nobody has downloaded the file.</p>
            ) : exportsError ? <LoadError what="the download history" retryHref={`/payroll/${id}`} note="This is a problem loading the history, not an empty one." /> : (exportsMade ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No file has been downloaded yet.</p>
            ) : (
              <ul className="text-sm text-muted-foreground">
                {(exportsMade ?? []).map((x) => (
                  <li key={x.version}>Version {x.version}: downloaded {runTime(x.exported_at)} ({x.run_state === "sent" ? "run marked as sent" : "run approved"})</li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      ) : (
        <p className="max-w-3xl text-sm text-muted-foreground" data-testid="no-file-yet">
          There is no file to download for this run. A reconciliation file (CSV) becomes available once the run is approved.
        </p>
      )}

      {canManage && isDraft ? (
        <Card className="max-w-2xl">
          <CardHeader>
            <CardTitle>Add manual line</CardTitle>
          </CardHeader>
          <CardContent>
            {employeesError || companyError ? (
              <LoadError what="the employees and currency" retryHref={`/payroll/${id}`} note="A manual line cannot be added until they load." />
            ) : (
              <AddManualPayrollLineForm
                runId={run.id}
                employees={(employees ?? []).map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name}` }))}
                defaultCurrency={company?.default_currency ?? ""}
              />
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Kept mounted for a Finance person or an executive even when there is nothing (left) for them to decide: the page re-renders after
          a decision or a refusal, and the message about what happened must still be there to read. With nothing to decide and no message
          it draws nothing. */}
      {state && (state.viewer.can_decide || state.viewer.is_finance || state.viewer.is_executive) ? (
        <RunDecision
          runId={run.id}
          canDecide={state.viewer.can_decide && (state.stage === "finance" || state.stage === "executive")}
          stage={state.stage === "finance" ? "finance" : "executive"}
          version={state.version}
          canApprove={state.viewer.can_approve}
          blockedBecause={state.viewer.approve_blocked_because}
          alternates={state.viewer.alternates}
          totalsText={payrollTotalsText(state.totals)}
          openReviews={state.open_review_cases}
          leaveReviewsWaiting={state.leave_reviews_waiting}
          leavePayHolds={state.leave_pay_holds}
          changedAfterCheck={state.changed_since_finance_check}
          materialChanges={state.material_changes}
          onHold={onHold}
        />
      ) : null}

      {state ? (
        <RunActions runId={run.id} canPrepare={state.viewer.is_hr} canMarkSent={state.viewer.can_mark_sent} status={run.status} sentAt={run.sent_at} onHold={onHold} leavePayHolds={state.leave_pay_holds} reviewHold={reviewHold} needsRouting={needsRouting} unchecked={unchecked} canReplace={state.viewer.can_replace && !replacementError && !replacementId} openReviews={inclusionsError ? null : openReviews} changedSinceCheck={changed === null ? null : isDraft ? changed.length : 0} />
      ) : null}
    </div>
  );
}
