"use client";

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
export function ReviewDecisionForm({ runId, employeeId, currency, decided }: { runId: string; employeeId: string; currency: string | null; decided: { decision: string; amount: string | null; reason: string | null } | null }) {
  const [state, formAction, pending] = useActionState(recordPayrollReviewDecision, initialState);
  const start = state.values ?? { decision: decided?.decision ?? "", amount: decided?.amount ?? "", reason: decided?.reason ?? "" };
  const id = (name: string) => `${name}-${employeeId}`;
  return (
    <form action={formAction} className="space-y-3 rounded-md border border-border/70 p-3" data-testid={`review-form-${employeeId}`}>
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
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={id("amount")}>Amount{currency ? ` (${currency})` : ""}</Label>
          <Input id={id("amount")} name="amount" type="number" step="0.01" min="0.01" defaultValue={start.amount} />
          <p className="text-sm text-muted-foreground">Only for &quot;Pay this amount&quot;. Nothing is calculated for you.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("reason")}>Reason</Label>
          <Input id={id("reason")} name="reason" required minLength={3} defaultValue={start.reason} placeholder="How the amount was worked out, or why there is no line" />
        </div>
      </div>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.saved && !state.error ? <p role="status" className="text-sm text-muted-foreground">Decision recorded.</p> : null}
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? "Saving…" : decided ? "Replace the decision" : "Record the decision"}
      </Button>
    </form>
  );
}
