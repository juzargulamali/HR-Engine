"use client";

import { useState } from "react";
import { checkFirstSalary, confirmPaidBefore } from "@/lib/actions/roundA";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSafeForm } from "@/lib/roundA/useSafeForm";
import type { FirstSalary } from "./first-salary";

/** Finance types what the approved terms say; nothing is pre-filled, so the record cannot confirm itself. Inputs are kept after a refusal. */
export function FirstSalaryForm({ runId, row }: { runId: string; row: FirstSalary }) {
  const [state, submit, pending] = useSafeForm(checkFirstSalary, "your check");
  const [v, setV] = useState({ baseSalary: "", currency: "", effectiveFrom: "", evidenceRef: "", prorationReason: "" });
  const prorated = Number(row.terms.basic_line) !== Number(row.terms.base_salary);
  const field = (name: keyof typeof v, label: string, type = "text", required = true) => (
    <div className="space-y-1">
      <Label htmlFor={`${name}-${row.employee_id}`}>{label}</Label>
      <Input id={`${name}-${row.employee_id}`} name={name} type={type} step={type === "number" ? "0.01" : undefined} required={required} value={v[name]} onChange={(e) => setV({ ...v, [name]: e.target.value })} />
    </div>
  );
  return (
    <form onSubmit={submit} className="space-y-2">
      <input type="hidden" name="runId" value={runId} />
      <input type="hidden" name="employeeId" value={row.employee_id} />
      <input type="hidden" name="termsKey" value={row.terms_key} />
      <p className="font-medium">What the approved terms say</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {field("baseSalary", "Monthly salary in the terms", "number")}
        {field("currency", "Currency in the terms")}
        {field("effectiveFrom", "Effective date in the terms", "date")}
      </div>
      {field("evidenceRef", "Which approved terms you compared (for example the signed offer)")}
      {prorated ? field("prorationReason", "Why the amount on this run is not a full month") : null}
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.done ? <Alert variant="success">{state.done}</Alert> : null}
      <Button type="submit" size="sm" className="min-h-11 sm:min-h-9" disabled={pending}>{pending ? "Saving…" : "Record the check"}</Button>
    </form>
  );
}

/** Only where the recorded history cannot tell: Finance says what shows this person was already paid. It records history, not a salary check. */
export function PaidBeforeForm({ runId, employeeId, name, termsKey, periodStart }: { runId: string; employeeId: string; name: string; termsKey: string; periodStart: string }) {
  const [state, submit, pending] = useSafeForm(confirmPaidBefore, "this record");
  const [evidence, setEvidence] = useState("");
  return (
    <details className="rounded-md border border-border p-3">
      <summary className="min-h-11 cursor-pointer content-center">{name} was already paid before this payroll history</summary>
      <form onSubmit={submit} className="space-y-2 pt-2">
        <input type="hidden" name="runId" value={runId} />
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="termsKey" value={termsKey} />
        <input type="hidden" name="periodStart" value={periodStart} />
        <div className="space-y-1">
          <Label htmlFor={`paid-${employeeId}`}>What shows it (for example an earlier payslip or bank record)</Label>
          <Input id={`paid-${employeeId}`} name="evidenceRef" required value={evidence} onChange={(e) => setEvidence(e.target.value)} />
        </div>
        {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
        {state.done ? <Alert variant="success">{state.done}</Alert> : null}
        <Button type="submit" size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={pending}>{pending ? "Saving…" : "Record that they were paid before"}</Button>
      </form>
    </details>
  );
}
