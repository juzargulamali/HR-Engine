"use client";

import { useState } from "react";
import { checkFirstSalary, confirmPaidBefore, recordSalarySplit } from "@/lib/actions/roundA";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSafeForm } from "@/lib/roundA/useSafeForm";
import type { CheckableSalary, SalarySplit } from "./first-salary";
import { FigureField, Money, ShowFiguresFirst, useFiguresHidden } from "@/components/payroll/figures";

/** Finance types what the approved terms say; nothing is pre-filled, so the record cannot confirm itself. Inputs are kept after a refusal. */
export function FirstSalaryForm({ runId, row }: { runId: string; row: CheckableSalary }) {
  const [state, submit, pending] = useSafeForm(checkFirstSalary, "your check");
  const [v, setV] = useState({ baseSalary: "", currency: "", effectiveFrom: "", evidenceRef: "", prorationReason: "" });
  const hidden = useFiguresHidden();
  const prorated = Number(row.terms.basic_line) !== Number(row.terms.base_salary);
  // The currency and date say no amount, so they stay in view; the salary and the typed text close with the figures.
  const field = (name: keyof typeof v, label: string, type = "text", required = true) => {
    const input = (
      <div className="space-y-1">
      <Label htmlFor={`${name}-${row.terms_key}`}>{label}</Label>
      <Input id={`${name}-${row.terms_key}`} name={name} type={type} step={type === "number" ? "0.01" : undefined} required={required} value={v[name]} onChange={(e) => setV({ ...v, [name]: e.target.value })} />
      </div>
    );
    return name === "currency" || name === "effectiveFrom" ? input : <FigureField label={label}>{input}</FigureField>;
  };
  return (
    <form onSubmit={(e) => { if (hidden) e.preventDefault(); else submit(e); }} className="space-y-2">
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
      <ShowFiguresFirst to="check this salary" />
      <Button type="submit" size="sm" className="min-h-11 sm:min-h-9" disabled={hidden || pending} {...(hidden ? {} : { "data-figure": "" })}>{pending ? "Saving…" : "Record the check"}</Button>
    </form>
  );
}

/** Only where the recorded history cannot tell: Finance says what shows this person was already paid. It records history, not a salary check. */
export function PaidBeforeForm({ runId, employeeId, name, termsKey, periodStart }: { runId: string; employeeId: string; name: string; termsKey: string; periodStart: string }) {
  const [state, submit, pending] = useSafeForm(confirmPaidBefore, "this record");
  const [evidence, setEvidence] = useState("");
  const hidden = useFiguresHidden();
  return (
    <details className="rounded-md border border-border p-3">
      <summary className="min-h-11 cursor-pointer content-center">{name} was already paid before this payroll history</summary>
      <form onSubmit={(e) => { if (hidden) e.preventDefault(); else submit(e); }} className="space-y-2 pt-2">
        <input type="hidden" name="runId" value={runId} />
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="termsKey" value={termsKey} />
        <input type="hidden" name="periodStart" value={periodStart} />
        <FigureField label="What shows it"><div className="space-y-1">
          <Label htmlFor={`paid-${employeeId}`}>What shows it (for example an earlier payslip or bank record)</Label>
          <Input id={`paid-${employeeId}`} name="evidenceRef" required value={evidence} onChange={(e) => setEvidence(e.target.value)} />
        </div></FigureField>
        {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
        {state.done ? <Alert variant="success">{state.done}</Alert> : null}
        <ShowFiguresFirst to="record this" />
        <Button type="submit" size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={hidden || pending} {...(hidden ? {} : { "data-figure": "" })}>{pending ? "Saving…" : "Record that they were paid before"}</Button>
      </form>
    </details>
  );
}

/** A month shared by two employments: one line cannot show which it pays, so Finance says how much belongs to the earlier one. */
export function SplitForm({ runId, employeeId, split }: { runId: string; employeeId: string; split: SalarySplit }) {
  const [state, submit, pending] = useSafeForm(recordSalarySplit, "this split");
  const [v, setV] = useState({ earlierBasic: "", earlierAllowance: "", note: "" });
  const hidden = useFiguresHidden();
  const field = (name: keyof typeof v, label: string, type: "number" | "text") => (
    <FigureField label={label}><div className="space-y-1">
      <Label htmlFor={`${name}-${employeeId}`}><Money>{label}</Money></Label>
      <Input id={`${name}-${employeeId}`} name={name} type={type} inputMode={type === "number" ? "decimal" : undefined} step={type === "number" ? "0.01" : undefined} min={type === "number" ? "0" : undefined} required
        value={v[name]} onChange={(e) => setV({ ...v, [name]: e.target.value })} />
    </div></FigureField>
  );
  return (
    <form onSubmit={(e) => { if (hidden) e.preventDefault(); else submit(e); }} className="space-y-2">
      <input type="hidden" name="runId" value={runId} />
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="splitKey" value={split.key} />
      {field("earlierBasic", `Salary for the earlier employment, out of ${split.currency} ${split.basic_total} (0 if none)`, "number")}
      {Number(split.allowance_total) > 0 ? field("earlierAllowance", `Allowances for the earlier employment, out of ${split.currency} ${split.allowance_total} (0 if none)`, "number") : null}
      {field("note", "What shows how the month divides", "text")}
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.done ? <Alert variant="success">{state.done}</Alert> : null}
      <ShowFiguresFirst to="record this split" />
      <Button type="submit" size="sm" className="min-h-11 sm:min-h-9" disabled={hidden || pending} {...(hidden ? {} : { "data-figure": "" })}>{pending ? "Saving…" : "Record the split"}</Button>
    </form>
  );
}
