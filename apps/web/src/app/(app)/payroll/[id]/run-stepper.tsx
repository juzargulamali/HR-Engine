import { Check } from "lucide-react";
import type { PayrollRunState } from "@/lib/payroll/run-state";

const STEPS = ["HR", "Finance", "Final approval", "Marked sent"] as const;

/** How many of the four steps are complete, from the run's stored status. A returned run is back at the start. "Marked sent" is not "paid". */
export function stepsDone(state: Pick<PayrollRunState, "status" | "sent_at">): number {
  if (state.status === "submitted") return 1;
  if (state.status === "pending_approval") return 2;
  if (state.status === "approved") return state.sent_at ? 4 : 3;
  return 0;
}

export function RunStepper({ state }: { state: PayrollRunState }) {
  const done = stepsDone(state);
  const stopped = state.status === "rejected" || state.status === "cancelled";
  return (
    <ol className="os-steps" aria-label="Payroll run progress" data-testid="run-stepper">
      {STEPS.map((label, i) => {
        const at = !stopped && i === done;
        return (
          <li key={label} data-done={i < done ? "true" : undefined} aria-current={at ? "step" : undefined}>
            <span className="os-step-dot" aria-hidden>{i < done ? <Check className="h-3.5 w-3.5" /> : i + 1}</span>
            <span>{label}<span className="sr-only">{i < done ? ", done" : at ? ", current step" : ", not reached"}</span></span>
          </li>
        );
      })}
    </ol>
  );
}
