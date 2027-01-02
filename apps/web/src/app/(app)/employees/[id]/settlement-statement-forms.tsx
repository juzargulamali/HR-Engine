"use client";

import { useActionState } from "react";
import {
  approveSettlementVersion,
  recordSettlementFinanceCheck,
  recordSettlementMethodValidation,
  reopenSettlementVersion,
  saveSettlementVersion,
  type SettlementActionState,
} from "@/lib/actions/finalSettlement";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const initial: SettlementActionState = { error: null };

function Result({ state }: { state: SettlementActionState }) {
  return (
    <>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success">{state.ok}</Alert> : null}
    </>
  );
}

/** HR Admin: confirm the dates and balances and save a version. The note is required when the statement lists items for HR. */
export function SaveSettlementVersionForm({ employeeId, fingerprint, needsNote, items }: { employeeId: string; fingerprint: string; needsNote: boolean; items: string[] }) {
  const [state, action, pending] = useActionState(saveSettlementVersion, initial);
  return (
    <form action={action} className="space-y-3 rounded-md border border-border p-3" data-testid="settlement-save-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="fingerprint" value={fingerprint} />
      <p className="text-sm font-medium">Confirm dates and balances</p>
      <p className="text-sm text-muted-foreground">
        Saving records that you checked the last employment date and the leave balance against the leave record. It posts nothing to the leave record and marks nothing as paid.
      </p>
      {items.length > 0 ? (
        <ul className="list-disc pl-5 text-sm text-muted-foreground">
          {items.map((m, i) => <li key={i}>{m}</li>)}
        </ul>
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor="settlement-hr-note">{needsNote ? "How you reconciled the items above" : "Note (optional)"}</Label>
        <Textarea id="settlement-hr-note" name="note" rows={3} maxLength={2000} required={needsNote} defaultValue={state.values?.note ?? ""} />
      </div>
      <Result state={state} />
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Confirm and save version"}</Button>
    </form>
  );
}

/** Finance: record the check of pay components, claims, loans and currency. */
export function FinanceCheckForm({ employeeId, statementId, versionNo, needsNote, items }: { employeeId: string; statementId: string; versionNo: number; needsNote: boolean; items: string[] }) {
  const [state, action, pending] = useActionState(recordSettlementFinanceCheck, initial);
  return (
    <form action={action} className="space-y-3 rounded-md border border-border p-3" data-testid="settlement-finance-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="statementId" value={statementId} />
      <p className="text-sm font-medium">Finance check of version {versionNo}</p>
      <p className="text-sm text-muted-foreground">Recording the check says you compared pay, claims, loans and currency with your records. It does not record a payment.</p>
      {items.length > 0 ? (
        <ul className="list-disc pl-5 text-sm text-muted-foreground">
          {items.map((m, i) => <li key={i}>{m}</li>)}
        </ul>
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor="settlement-finance-note">{needsNote ? "How you checked the items above" : "Note (optional)"}</Label>
        <Textarea id="settlement-finance-note" name="note" rows={3} maxLength={2000} required={needsNote} defaultValue={state.values?.note ?? ""} />
      </div>
      <Result state={state} />
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Recording…" : "Record Finance check"}</Button>
    </form>
  );
}

/** CEO / CTO: approve the reviewed version as a liability. */
export function ApproveSettlementForm({ employeeId, statementId, versionNo, total }: { employeeId: string; statementId: string; versionNo: number; total: string }) {
  const [state, action, pending] = useActionState(approveSettlementVersion, initial);
  return (
    <form action={action} className="space-y-3 rounded-md border border-border p-3" data-testid="settlement-approve-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="statementId" value={statementId} />
      <p className="text-sm font-medium">Approve version {versionNo}: {total}</p>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="understood" value="yes" required className="mt-1" defaultChecked={state.values?.understood === "yes"} />
        <span>I approve this amount as owed. This does not record a payment: payment is not tracked in OS.</span>
      </label>
      <Result state={state} />
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Approving…" : "Approve as liability"}</Button>
    </form>
  );
}

/** HR Admin, Finance or an executive: reopen review of the latest version with a reason. */
export function ReopenSettlementForm({ employeeId, statementId, versionNo }: { employeeId: string; statementId: string; versionNo: number }) {
  const [state, action, pending] = useActionState(reopenSettlementVersion, initial);
  return (
    <details className="rounded-md border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Reopen review of version {versionNo}</summary>
      <form action={action} className="mt-3 space-y-3" data-testid="settlement-reopen-form">
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="statementId" value={statementId} />
        <p className="text-muted-foreground">Use this when something outside these figures changed. The version is kept for the record; HR then saves a new one. Reopening does not mean anything was unpaid: reimbursements an approved version included are held until Finance confirms.</p>
        <div className="space-y-1.5">
          <Label htmlFor="settlement-reopen-reason">Reason</Label>
          <Textarea id="settlement-reopen-reason" name="reason" rows={2} maxLength={2000} required defaultValue={state.values?.reason ?? ""} />
        </div>
        <Result state={state} />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>{pending ? "Reopening…" : "Reopen review"}</Button>
      </form>
    </details>
  );
}

/** HR Admin: record who validated a calculation method. A new record replaces the current one, which is kept. */
export function MethodValidationForm({ employeeId, companyId, countryCode, component, title }: { employeeId: string; companyId: string; countryCode: string; component: "exit_leave" | "end_of_service_benefit"; title: string }) {
  const [state, action, pending] = useActionState(recordSettlementMethodValidation, initial);
  const v = state.values ?? {};
  const id = (name: string) => `smv-${component}-${name}`;
  const isEosb = component === "end_of_service_benefit";
  return (
    <details className="rounded-md border border-border p-3 text-sm" open={Boolean(state.error)}>
      <summary className="cursor-pointer font-medium">{title}</summary>
      <form action={action} className="mt-3 grid gap-3 sm:grid-cols-2" data-testid={`settlement-validation-form-${component}`}>
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="companyId" value={companyId} />
        <input type="hidden" name="countryCode" value={countryCode} />
        <input type="hidden" name="component" value={component} />
        <p className="text-muted-foreground sm:col-span-2">
          Record this only after a local payroll reviewer has validated the method with a worked example. It applies to every settlement for this company and country.
        </p>
        {isEosb ? (
          <div className="space-y-1.5">
            <Label htmlFor={id("applies")}>Does an end-of-service benefit apply?</Label>
            <Select id={id("applies")} name="applies" defaultValue={v.applies ?? "yes"}>
              <option value="yes">Yes: the active policy was validated</option>
              <option value="no">No: the reviewer confirmed none applies</option>
            </Select>
          </div>
        ) : <input type="hidden" name="applies" value="yes" />}
        <div className="space-y-1.5">
          <Label htmlFor={id("reviewer")}>Local payroll reviewer</Label>
          <Input id={id("reviewer")} name="localReviewerName" required maxLength={200} defaultValue={v.localReviewerName ?? ""} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("validatedOn")}>Date validated</Label>
          <Input id={id("validatedOn")} name="validatedOn" type="date" required defaultValue={v.validatedOn ?? ""} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("rule")}>Rule version</Label>
          <Input id={id("rule")} name="ruleVersion" required maxLength={120} defaultValue={v.ruleVersion ?? ""} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("effective")}>Applies to last days on or after</Label>
          <Input id={id("effective")} name="effectiveFrom" type="date" required defaultValue={v.effectiveFrom ?? ""} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={id("regime")}>Regime and contract type covered</Label>
          <Input id={id("regime")} name="regime" required maxLength={300} defaultValue={v.regime ?? ""} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("basis")}>Pay basis</Label>
          <Input id={id("basis")} name="payBasis" required maxLength={300} defaultValue={v.payBasis ?? ""} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("divisor")}>Divisor from monthly basic pay to a daily rate</Label>
          <Input id={id("divisor")} name="divisor" type="number" inputMode="decimal" step="0.0001" min="0.0001" defaultValue={v.divisor ?? ""} />
          <p className="text-muted-foreground">Enter the figure the reviewer confirmed. Leave it empty only where a daily rate is entered for each person.</p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={id("example")}>Where the worked example is kept</Label>
          <Input id={id("example")} name="workedExampleRef" required maxLength={300} defaultValue={v.workedExampleRef ?? ""} />
        </div>
        <div className="space-y-3 sm:col-span-2">
          <Result state={state} />
          <Button type="submit" size="sm" disabled={pending}>{pending ? "Recording…" : "Record validation"}</Button>
        </div>
      </form>
    </details>
  );
}
