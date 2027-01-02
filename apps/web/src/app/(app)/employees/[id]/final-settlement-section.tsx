import { SETTLEMENT_VERSION_STATUS_LABELS } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import { Alert } from "@/components/ui/alert";
import { LoadError } from "@/components/workspace/states";
import {
  changedInputsText,
  CLAIM_HOLD_TEXT,
  isPaymentChecks,
  totalsByCurrency,
  type SettlementPaymentChecks,
  isSettlementView,
  money,
  nextStep,
  runLabel,
  when,
  type SettlementClaim,
  type SettlementFigures,
  type SettlementItem,
  type SettlementValidation,
  type SettlementVersion,
} from "@/lib/hr/settlementStatement";
import { SettlementRateForm } from "./settlement-rate-form";
import { AcknowledgePolandExcessButton } from "./acknowledge-poland-excess-button";
import { ConfirmPolandManualReconciliationButton } from "./confirm-poland-manual-reconciliation-button";
import { SettlementPaymentAnswerForm } from "./settlement-payment-forms";
import { ApproveSettlementForm, FinanceCheckForm, MethodValidationForm, ReopenSettlementForm, SaveSettlementVersionForm } from "./settlement-statement-forms";

// Saudi Arabia and Poland use a daily rate entered for the person (termination_settlement_inputs); every other country uses the divisor a reviewer validated.
const COUNTRIES_WITH_ENTERED_RATE = new Set(["SA", "PL"]);

/**
 * Final settlement on the Compensation tab. Every figure, every unresolved item and every permission comes from the database
 * (final_settlement_view, migration 20270126000800): this component only lays them out. A figure that is missing or not validated is shown as
 * withheld with who resolves it, never as zero. Estimate, approved liability, sent and paid are kept apart; payment is not tracked in OS.
 */
export async function FinalSettlementSection({ employeeId, countryCode }: { employeeId: string; countryCode: string; hireDate?: string; terminationDate?: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("final_settlement_view", { p_employee_id: employeeId });
  if (error && /your own settlement statement/.test(error.message ?? "")) {
    return <Alert>You cannot open your own settlement statement. HR Admin, Finance and an executive of your company prepare and review it.</Alert>;
  }
  if (error || !isSettlementView(data)) {
    return <LoadError what="the final settlement" retryHref={`/employees/${employeeId}?tab=compensation`} note="No figure is shown because a missing input would change the total." />;
  }

  const checksRead = await (supabase as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string } | null }> }).rpc("final_settlement_payment_checks", { p_employee_id: employeeId });
  const checksAbsent = checksRead.error?.code === "42883" || checksRead.error?.code === "PGRST202"; // database update 131 not installed here
  const checks = !checksRead.error && isPaymentChecks(checksRead.data) ? checksRead.data : null;
  const { viewer, live, versions, latest_out_of_date: outOfDate, latest_changed: changed } = data;
  const f = live.figures;
  const inputs = live.inputs;
  const currency = f.currency;
  const latest = versions[0] ?? null;
  const open = latest && latest.status !== "reopened" && !outOfDate ? latest : null;
  const step = nextStep(data);
  const blocking = f.unresolved.filter((i) => i.kind === "blocking");
  const forHr = f.unresolved.filter((i) => i.kind === "hr");
  const forFinance = f.unresolved.filter((i) => i.kind === "finance");
  const canEnterRate = (viewer.is_hr || viewer.is_finance) && COUNTRIES_WITH_ENTERED_RATE.has(countryCode);
  const poland = inputs.leave.poland;
  const polandBlocked = blocking.some((i) => i.code === "poland_reconciliation");
  const polandExcess = poland && poland.recorded && poland.termination_date === inputs.employee.termination_date && poland.excess_requiring_review_days > 0 && !poland.excess_reviewed;

  return (
    <div className="space-y-4" data-testid="final-settlement">
      <p className="text-sm text-muted-foreground">
        {open?.status === "approved"
          ? "Approved liability. Payment is not tracked in OS, so nothing here says it was paid."
          : "Estimate. It becomes an approved liability only after HR Admin, Finance and a CEO or CTO have each reviewed a saved version. Payment is not tracked in OS."}
      </p>

      {checks ? <PaymentChecks employeeId={employeeId} checks={checks} finance={viewer.is_finance} />
        : checksAbsent ? null
        : <LoadError what="whether reimbursements await a payment answer" retryHref={`/employees/${employeeId}?tab=compensation`} />}

      {blocking.length > 0 ? (
        <Alert variant="destructive" data-testid="settlement-blocking">
          <p className="font-medium">Withheld until resolved</p>
          <ItemList items={blocking} />
        </Alert>
      ) : null}

      {polandBlocked && viewer.is_hr ? (
        polandExcess ? <AcknowledgePolandExcessButton employeeId={employeeId} />
        : poland?.review === "last_day_changed" ? (
          // The record of this exit was made for the last day before it was corrected. Confirming again would record nothing (one record per exit), so no
          // button is offered: what a corrected date does to a true-up already made is an open owner decision (20270126000500 section 8b).
          <p className="text-sm text-muted-foreground" data-testid="poland-last-day-changed">
            Poland&apos;s Annual Leave was reconciled for {poland.termination_date ?? "an earlier date"}, before the last day was corrected. That record is kept as it is and nothing is posted again automatically. This cannot be cleared here yet: the statement stays withheld until the rule for a corrected last day is decided.
          </p>
        ) : <ConfirmPolandManualReconciliationButton employeeId={employeeId} />
      ) : null}

      <Figures f={f} currency={currency} />

      {forHr.length > 0 ? (
        <div className="rounded-md border border-border p-3 text-sm" data-testid="settlement-for-hr">
          <p className="font-medium">For HR to reconcile</p>
          <ItemList items={forHr} />
        </div>
      ) : null}
      {forFinance.length > 0 ? (
        <div className="rounded-md border border-border p-3 text-sm" data-testid="settlement-for-finance">
          <p className="font-medium">For Finance to check</p>
          <ItemList items={forFinance} />
        </div>
      ) : null}

      <p className="text-sm text-muted-foreground">
        Not included: final salary, notice pay, overtime, commission and other deductions. Finance works these out outside OS.
      </p>

      {COUNTRIES_WITH_ENTERED_RATE.has(countryCode) ? (
        <div className="space-y-3 rounded-md border border-border p-3" data-testid="settlement-rate-saved">
          {inputs.rate_input ? (
            <>
              <p className="text-sm">
                <span className="text-muted-foreground">Daily rate entered for exit leave: </span>
                <span className="font-medium">{money(inputs.rate_input.leave_encashment_daily_rate, currency)}</span>
              </p>
              <p className="text-sm text-muted-foreground">
                Saved by {inputs.display.rate_entered_by ?? "a person whose name is not on record"}{inputs.display.rate_entered_at ? ` on ${when(inputs.display.rate_entered_at)}` : ""}.
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {inputs.rate_input_from_earlier_period
                ? "The daily rate on record was entered for an earlier employment period and is not used. HR Admin or Finance enters the rate for this one."
                : "No daily rate has been entered for exit leave yet. HR Admin or Finance enters it."}
            </p>
          )}
          {canEnterRate ? (
            <SettlementRateForm key={String(inputs.rate_input?.leave_encashment_daily_rate ?? "none")} employeeId={employeeId} currentRate={inputs.rate_input?.leave_encashment_daily_rate} currency={currency ?? undefined} />
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2" data-testid="settlement-methods">
        <p className="text-sm font-medium">Validated methods</p>
        <ValidationLine label="Exit leave" v={inputs.validations.exit_leave} recordedBy={inputs.display.validation_recorded_by?.exit_leave} />
        <ValidationLine label="End-of-service benefit" v={inputs.validations.end_of_service_benefit} recordedBy={inputs.display.validation_recorded_by?.end_of_service_benefit} />
        {viewer.is_hr ? (
          <>
            <MethodValidationForm employeeId={employeeId} companyId={inputs.employee.company_id} countryCode={countryCode} component="exit_leave" title={inputs.validations.exit_leave ? "Replace the exit leave validation" : "Record the exit leave validation"} />
            <MethodValidationForm employeeId={employeeId} companyId={inputs.employee.company_id} countryCode={countryCode} component="end_of_service_benefit" title={inputs.validations.end_of_service_benefit ? "Replace the end-of-service validation" : "Record the end-of-service validation"} />
          </>
        ) : null}
      </div>

      <div className="space-y-3 border-t border-border pt-3" data-testid="settlement-statement">
        <p className="text-sm font-medium">Reviewed statement</p>
        {latest && outOfDate ? (
          <Alert variant="warning" data-testid="settlement-out-of-date">
            Version {latest.version_no} no longer matches the record: {changedInputsText(changed)} changed after it was saved. Review is reopened{latest.status === "approved" ? " and its approval no longer stands" : ""}.
            HR Admin saves a new version; version {latest.version_no} stays below for the record.
          </Alert>
        ) : null}
        {open ? <VersionSummary v={open} /> : !latest ? <p className="text-sm text-muted-foreground">No version has been saved yet.</p> : null}
        <p className="text-sm" data-testid="settlement-next-step"><span className="text-muted-foreground">Next step: </span>{step.message}</p>

        {step.action === "save" ? (
          <>
            {latest ? (
              <p className="text-sm text-muted-foreground" data-testid="settlement-compare">
                Version {latest.version_no} total: {money(latest.total_amount, latest.currency)}. New version total: {money(f.total, currency)}.
                {latest.total_amount !== null && f.total !== null ? ` Difference: ${money(Math.round((f.total - latest.total_amount) * 100) / 100, currency)}.` : ""}
              </p>
            ) : null}
            <SaveSettlementVersionForm employeeId={employeeId} fingerprint={live.fingerprint} needsNote={forHr.length > 0} items={forHr.map((i) => i.message)} />
          </>
        ) : null}
        {step.action === "finance_check" && open ? (
          <FinanceCheckForm employeeId={employeeId} statementId={open.id} versionNo={open.version_no} needsNote={open.unresolved.some((i) => i.kind === "finance")} items={open.unresolved.filter((i) => i.kind === "finance").map((i) => i.message)} />
        ) : null}
        {step.action === "approve" && open ? (
          <ApproveSettlementForm employeeId={employeeId} statementId={open.id} versionNo={open.version_no} total={money(open.total_amount, open.currency)} />
        ) : null}
        {open ? <ReopenSettlementForm employeeId={employeeId} statementId={open.id} versionNo={open.version_no} /> : null}

        {versions.length > 0 ? (
          <details className="rounded-md border border-border p-3 text-sm" data-testid="settlement-history">
            <summary className="cursor-pointer font-medium">Saved versions ({versions.length})</summary>
            <div className="mt-3 space-y-4">
              {versions.map((v) => (
                <div key={v.id} className="space-y-2 border-t border-border pt-3 first:border-t-0 first:pt-0">
                  <VersionSummary v={v} />
                  <Figures f={v.figures} currency={v.currency} compact />
                  {v.unresolved.length > 0 ? <ItemList items={v.unresolved} /> : null}
                </div>
              ))}
            </div>
          </details>
        ) : null}
      </div>
    </div>
  );
}

/** "Have these reimbursements already been paid?" Shown only while a reopened version leaves claims unanswered; the answers stay as history. */
function PaymentChecks({ employeeId, checks, finance }: { employeeId: string; checks: SettlementPaymentChecks; finance: boolean }) {
  const { open, answered } = checks;
  if (open.length === 0 && answered.length === 0) return null;
  return (
    <div className="space-y-3" id="settlement-payment" data-testid="settlement-payment">
      {open.length > 0 ? (
        <div className="space-y-3 rounded-md border border-warning/50 p-3 text-sm">
          <p className="font-medium">Have these reimbursements already been paid?</p>
          <p className="text-muted-foreground">
            An approved version included them and was then reopened, which does not show whether they were paid. {totalsByCurrency(open)} is held from every payment until Finance answers. Payment itself is checked outside OS.
          </p>
          <ul className="space-y-3">
            {open.map((c) => {
              const label = `${money(c.amount, c.currency)}, claim of ${c.claim_date}`;
              return (
                <li key={c.claim_id} className="space-y-2 border-t border-border pt-3" data-testid={`settlement-payment-${c.claim_id}`}>
                  <p><span className="font-medium">{label}</span> <span className="text-muted-foreground">(version {c.version_no})</span></p>
                  {c.last_answer === "unsure" ? <p className="text-muted-foreground">{c.last_by} answered unsure on {when(c.last_at)}{c.last_note ? `: ${c.last_note}` : "."}</p> : null}
                  {c.can_answer ? (
                    <SettlementPaymentAnswerForm key={`${c.claim_id}-${c.last_at ?? ""}`} employeeId={employeeId} statementId={c.statement_id} claimId={c.claim_id} label={label} unpaidBlocked={c.unpaid_blocked} />
                  ) : (
                    <p data-testid="settlement-payment-waiting">
                      Finance needs to confirm payment. {c.reopened_by_you && finance ? "You reopened the version, so another Finance person answers. " : ""}
                      {c.finance_names ? `Who can answer: ${c.finance_names}.` : "No independent Finance person is available. A System Administrator gives the Finance role for this company to another person."}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {answered.length > 0 ? (
        <details className="rounded-md border border-border p-3 text-sm" data-testid="settlement-payment-history">
          <summary className="cursor-pointer font-medium">Payment answers ({answered.length})</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {answered.map((a, n) => (
              <li key={`${a.claim_id}-${n}`}>
                {money(a.amount, a.currency)}: {a.answer === "paid" ? "already paid" : "not paid"}, recorded by {a.by} on {when(a.at)} (version {a.version_no}){a.note ? `: ${a.note}` : "."}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function ItemList({ items }: { items: SettlementItem[] }) {
  return (
    <ul className="mt-1 list-disc space-y-1 pl-5">
      {items.map((i, n) => (
        <li key={`${i.code}-${n}`}>
          {i.message} <span className="text-muted-foreground">Who resolves it: {i.owner}.</span>
        </li>
      ))}
    </ul>
  );
}

function ValidationLine({ label, v, recordedBy }: { label: string; v: SettlementValidation | undefined; recordedBy: string | undefined }) {
  if (!v) return <p className="text-sm text-muted-foreground">{label}: method not validated. A local payroll reviewer and the HR owner must confirm it.</p>;
  return (
    <p className="text-sm">
      <span className="text-muted-foreground">{label}: </span>
      {v.applies ? "validated" : "confirmed as not applicable"} by {v.local_reviewer_name} on {v.validated_on}, rule version {v.rule_version}
      {v.daily_rate_divisor !== null ? `, divisor ${v.daily_rate_divisor}` : ""}. <span className="text-muted-foreground">Recorded by {recordedBy ?? "a person whose name is not on record"}; worked example: {v.worked_example_ref}.</span>
    </p>
  );
}

function ClaimRows({ title, note, claims, testId }: { title: string; note: string; claims: SettlementClaim[]; testId: string }) {
  if (claims.length === 0) return null;
  return (
    <div data-testid={testId}>
      <p className="text-sm font-medium">{title}</p>
      <p className="text-sm text-muted-foreground">{note}</p>
      <ul className="list-disc pl-5 text-sm">
        {claims.map((c) => (
          <li key={c.id}>
            {money(c.amount, c.currency)}, claim of {c.claim_date}
            {c.hold ? `. ${CLAIM_HOLD_TEXT[c.hold] ?? "Held"}` : c.run ? `, on the ${runLabel(c.run)}${c.run.sent_at ? ` (sent ${when(c.run.sent_at)})` : " (not sent yet)"}` : c.status === "approved" ? "" : " (not decided yet)"}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Figures({ f, currency, compact = false }: { f: SettlementFigures; currency: string | null; compact?: boolean }) {
  const big = compact ? "font-medium" : "text-lg font-medium";
  const validatedBy = (reviewer: string | null, rule: string | null) => (reviewer ? ` Validated by ${reviewer}, rule version ${rule ?? "not recorded"}.` : "");
  return (
    <div className="space-y-3">
      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-sm text-muted-foreground">Years of service in this employment period</dt>
          <dd className={big}>{f.years_of_service ?? "Not available"}</dd>
        </div>
        <div data-testid="settlement-leave">
          <dt className="text-sm text-muted-foreground">Exit leave pay</dt>
          <dd className={big}>{f.leave.status === "advance" && f.leave.amount !== null ? "No leave pay due" : money(f.leave.amount, currency)}</dd>
          <dd className="text-sm text-muted-foreground">
            {f.leave.status === "advance"
              ? `${Math.abs(f.leave.days)} day(s) were taken in advance. Shown for reconciliation; nothing is deducted.`
              : `${f.leave.days} day(s) on the leave record for this employment period${f.leave.daily_rate !== null ? ` at ${money(f.leave.daily_rate, currency)} a day (${f.leave.rate_basis})` : ""}.`}
            {f.leave.amount !== null ? validatedBy(f.leave.reviewer, f.leave.rule_version) : ""}
          </dd>
          {f.leave.entitlement_through_exit !== null && f.leave.credited_days !== null ? (
            <dd className="text-sm text-muted-foreground">
              Due through the last day: {f.leave.entitlement_through_exit}. Credited: {f.leave.credited_days}. Difference: {f.leave.difference_days}.
            </dd>
          ) : null}
          {(f as { unresolved?: SettlementItem[] }).unresolved?.some((i) => i.code === "exit_leave_unreconciled") ? (
            <dd className="text-sm font-medium text-warning" data-testid="settlement-leave-bookings-open">
              Leave booked across or after the last day is not reconciled. These day counts, and any difference of 0, do not include that check.
            </dd>
          ) : null}
        </div>
        <div data-testid="settlement-eosb">
          <dt className="text-sm text-muted-foreground">End-of-service benefit</dt>
          <dd className={big}>{f.eosb.status === "not_applicable" ? "Does not apply" : f.eosb.status === "figure" ? money(f.eosb.amount, currency) : "Withheld: method not validated"}</dd>
          {f.eosb.status !== "withheld" ? (
            <dd className="text-sm text-muted-foreground">
              {f.eosb.status === "not_applicable" ? `Confirmed by ${f.eosb.reviewer}, rule version ${f.eosb.rule_version}.` : `${validatedBy(f.eosb.reviewer, f.eosb.rule_version).trim()} Policy version ${f.eosb.policy_version_no}.`}
            </dd>
          ) : null}
        </div>
        <div data-testid="settlement-claims-payable">
          <dt className="text-sm text-muted-foreground">Approved claims not on any payroll run</dt>
          <dd className={big}>{f.claims.payable_amount === 0 && f.claims.approved_not_on_run.length === 0 ? "None" : money(f.claims.payable_amount, currency)}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Loans and cash advances to deduct</dt>
          <dd className={`${big} text-destructive`}>
            {f.loans.deduction_amount === null ? "Withheld" : f.loans.deduction_amount === 0 ? (f.loans.other_currency.length === 0 ? "None on record" : "None in the pay currency") : `−${money(f.loans.deduction_amount, currency)}`}
            {f.loans.other_currency.map((l) => (
              <span key={l.id} className="block" data-testid="settlement-foreign-loan">
                −{money(l.amount, l.currency)} <span className="text-sm font-normal text-muted-foreground">({l.loan_type === "cash_advance" ? "Cash advance" : "Loan"}, not deducted here)</span>
              </span>
            ))}
          </dd>
        </div>
      </dl>
      <ClaimRows testId="settlement-claims-approved" title="Approved, not on a payroll run" note="Counted in the figure above. Once this version is approved they are included in the final settlement and paid no other way." claims={f.claims.approved_not_on_run} />
      <ClaimRows testId="settlement-claims-held" title={`Not added: ${totalsByCurrency(f.claims.held ?? [])} paid or included elsewhere, or waiting for Finance`} note="Not in the total and not available to pay from this version." claims={f.claims.held ?? []} />
      <ClaimRows testId="settlement-claims-included" title="On a payroll run that has not been sent" note="Not added here: they are paid through that run. Finance to confirm." claims={f.claims.included_not_sent} />
      <ClaimRows testId="settlement-claims-sent" title="On a payroll run that was sent" note="Not added here. Sent is not proof of payment; Finance to confirm. Payment is tracked outside OS." claims={f.claims.sent} />
      <ClaimRows testId="settlement-claims-unresolved" title="Unresolved" note="Not added here. Finance to say how each is handled." claims={f.claims.unresolved} />
      <div className="border-t border-border pt-3" data-testid={f.total === null ? "settlement-total-withheld" : "settlement-total"}>
        <span className="text-sm text-muted-foreground">Total for the components above</span>
        <div className={compact ? "font-semibold" : "text-2xl font-semibold"}>{f.total === null ? "Total withheld" : money(f.total, currency)}</div>
        <span className="text-sm text-muted-foreground">Payment status: {f.payment_status}.</span>
      </div>
    </div>
  );
}

const INPUTS_CHANGED = "Inputs changed since this version was saved: ";
/** The database stores which input groups changed; the screen names them in plain words. A typed reason is shown as typed. */
function reopenReasonText(reason: string | null): string {
  if (!reason) return "no reason recorded";
  return reason.startsWith(INPUTS_CHANGED) ? `${changedInputsText(reason.slice(INPUTS_CHANGED.length).split(", "))} changed after it was saved.` : reason;
}

function VersionSummary({ v }: { v: SettlementVersion }) {
  return (
    <div className="space-y-1 text-sm" data-testid={`settlement-version-${v.version_no}`}>
      <p>
        <span className="font-medium">Version {v.version_no}</span>: {SETTLEMENT_VERSION_STATUS_LABELS[v.status] ?? v.status}. Employment period {v.period_start} to {v.period_end}. Total: {money(v.total_amount, v.currency)}.
      </p>
      <ul className="list-disc pl-5 text-muted-foreground">
        <li>Dates and balances confirmed by {v.prepared_by_name} (HR Admin) on {when(v.prepared_at)}{v.hr_note ? `: ${v.hr_note}` : "."}</li>
        {v.finance_checked_at ? <li>Finance check by {v.finance_checked_by_name} on {when(v.finance_checked_at)}{v.finance_note ? `: ${v.finance_note}` : "."}</li> : null}
        {v.approved_at ? <li>Approved as a liability by {v.approved_by_name} on {when(v.approved_at)}. Payment is not tracked in OS.</li> : null}
        {v.reopened_at ? <li>Reopened by {v.reopened_by_name} on {when(v.reopened_at)}: {reopenReasonText(v.reopen_reason)}</li> : null}
      </ul>
    </div>
  );
}
