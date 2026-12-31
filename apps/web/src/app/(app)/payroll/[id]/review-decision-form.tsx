"use client";

import { FigureField, ShowFiguresFirst, useFiguresHidden } from "@/components/payroll/figures";

import { useActionState } from "react";
import { recordPayrollReviewDecision, type ReviewDecisionState } from "@/lib/actions/payroll";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert } from "@/components/ui/alert";

const initialState: ReviewDecisionState = { error: null };

/**
 * Finance's decision on one review case. The app does not work out a part-month amount: Finance states the amount for this run, or that
 * there is no salary line on this run, and gives the reason. What was typed stays in the form when the save is refused.
 */
export function ReviewDecisionForm({ runId, employeeId, currency, decided, canSplit = false }: { runId: string; employeeId: string; currency: string | null; canSplit?: boolean; decided: { decision: string; amount: string | null; reason: string | null } | null }) {
  const [state, formAction, pending] = useActionState(recordPayrollReviewDecision, initialState);
  const hidden = useFiguresHidden();
  const start: { decision: string; amount: string; reason: string; stipend?: string } = state.values ?? { decision: decided?.decision ?? "", amount: decided?.amount ?? "", reason: decided?.reason ?? "" };
  const id = (name: string) => `${name}-${employeeId}`;
  return (
    <form action={formAction} onSubmit={(e) => { if (hidden) e.preventDefault(); }} className="space-y-3 rounded-md border border-border/70 p-3" data-testid={`review-form-${employeeId}`}>
      <input type="hidden" name="runId" value={runId} />
      <input type="hidden" name="employeeId" value={employeeId} />
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">{decided ? "Change the decision" : "Your decision"}</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="decision" value="pay_amount" defaultChecked={start.decision === "pay_amount"} required />
          Pay this amount as salary on this run
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="decision" value="no_salary_line" defaultChecked={start.decision === "no_salary_line"} />
          No salary line on this run
        </label>
        {canSplit ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="decision" value="split" />
            Converted this month: pay a stipend part and a salary part
          </label>
        ) : null}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <FigureField label="Amount"><div className="space-y-1.5">
          <Label htmlFor={id("amount")}>Amount{currency ? ` (${currency})` : ""}</Label>
          <Input id={id("amount")} name="amount" type="number" step="0.01" min="0.01" defaultValue={start.amount} />
          <p className="text-sm text-muted-foreground">Only for &quot;Pay this amount&quot;. Nothing is calculated for you.</p>
        </div></FigureField>
        <FigureField label="Reason"><div className="space-y-1.5">
          <Label htmlFor={id("reason")}>Reason</Label>
          <Input id={id("reason")} name="reason" required minLength={3} defaultValue={start.reason} placeholder="How the amount was worked out, or why there is no line" />
        </div></FigureField>
      </div>
      {canSplit ? (
        <FigureField label="Stipend part"><div className="space-y-1.5">
          <Label htmlFor={id("stipend")}>Stipend part{currency ? ` (${currency})` : ""}</Label>
          <Input id={id("stipend")} name="stipend" type="number" step="0.01" min="0.01" defaultValue={start.stipend ?? ""} />
          <p className="text-sm text-muted-foreground">Only for the two-part choice. The amount above is then the salary part.</p>
        </div></FigureField>
      ) : null}
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.saved && !state.error ? <p role="status" className="text-sm text-muted-foreground">Decision recorded.</p> : null}
      <ShowFiguresFirst to={decided ? "replace this decision" : "record this decision"} />
      <Button type="submit" size="sm" disabled={hidden || pending} {...(hidden ? {} : { "data-figure": "" })}>
        {pending ? "Saving…" : decided ? "Replace the decision" : "Record the decision"}
      </Button>
    </form>
  );
}
