import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import type { DirectClaim, Load } from "@/lib/approvals/simplification";
import { DirectSteps } from "../../approvals/direct-steps";

/** The manager's one-step approval of a Finance employee's expense, and the direct payment that can follow it. Payroll is the default. */
const CLAIM_SETTLEMENT = {
  in_final_settlement: "Approved. Included in final settlement, so payroll does not add it.",
  settlement_paid: "Finance confirmed it was paid with the final settlement.",
  settlement_unconfirmed: "Held: Finance needs to confirm payment.",
} as const;

export function DirectPayment({ load, claimId, today }: { load: Load<DirectClaim[]>; claimId: string; today: string }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") return <LoadError what="the payment status of this expense" retryHref={`/reimbursements/${claimId}`} />;
  const c = load.data.find((x) => x.claim_id === claimId);
  if (!c) return null;
  const status = c.can_clear ? "Waiting for your approval"
    : c.reversal ? "Held: bank reversal"
    : c.held && c.unsure ? "Held: the transfer is being checked. Payroll will not pick it up."
    : c.held === "proof_recorded" ? `Waiting for ${c.approver_name ?? "the approver"} to confirm payment`
    : c.held === "reserved" ? "Held for direct payment. Payroll will not pick it up."
    : c.paid ? "Paid directly"
    : c.settlement ? CLAIM_SETTLEMENT[c.settlement]
    : c.stage === "cleared" ? "Approved. Payroll pays it." : "Waiting for approval";
  return (
    <Card data-testid="direct-payment">
      <CardHeader><CardTitle>Payment</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm [overflow-wrap:anywhere]">
        <p className="font-medium" role="status">{status}</p>
        <DirectSteps c={c} today={today} />
      </CardContent>
    </Card>
  );
}
