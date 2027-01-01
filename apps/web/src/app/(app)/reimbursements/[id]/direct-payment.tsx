import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { loadDirectClaims } from "@/lib/approvals/simplification";
import { dateText } from "@/lib/projects/format";
import type { createClient } from "@/lib/supabase/server";
import { ClearAsManager, ConfirmDirect, ReconcileDirect, ReleaseDirect, ReserveDirect } from "../../approvals/simplification-controls";
import { DirectProofForm } from "./direct-proof-form";

/** The manager's one-step approval of a Finance employee's expense, and the direct payment that can follow it. Payroll is the default. */
export async function DirectPayment({ supabase, claimId, today }: { supabase: Awaited<ReturnType<typeof createClient>>; claimId: string; today: string }) {
  const load = await loadDirectClaims(supabase);
  if (load.state === "absent") return null;
  if (load.state === "failed") return <LoadError what="the payment status of this expense" retryHref={`/reimbursements/${claimId}`} />;
  const c = load.data.find((x) => x.claim_id === claimId);
  if (!c) return null;
  const status = c.can_clear ? "Waiting for your approval"
    : c.held === "proof_recorded" ? `Waiting for ${c.approver_name ?? "the approver"} to confirm payment`
    : c.held === "reserved" ? "Held for direct payment. Payroll will not pick it up."
    : c.stage === "cleared" ? "Approved. Payroll pays it." : "Waiting for approval";
  return (
    <Card data-testid="direct-payment">
      <CardHeader><CardTitle>Payment</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="font-medium" role="status">{status}</p>
        {c.reference ? <p className="text-muted-foreground">Proof recorded: paid {c.paid_on ? dateText(c.paid_on) : ""}, reference {c.reference}</p> : null}
        {c.can_clear ? <ClearAsManager claimId={c.claim_id} version={c.version} /> : null}
        {c.can_reserve ? <ReserveDirect claimId={c.claim_id} /> : null}
        {c.can_proof ? (
          c.held === "reserved" ? <DirectProofForm claimId={c.claim_id} today={today} />
            : <details><summary className="min-h-11 cursor-pointer sm:min-h-0">Replace the proof</summary><div className="pt-2"><DirectProofForm claimId={c.claim_id} today={today} /></div></details>
        ) : null}
        {c.can_confirm && c.reference ? <ConfirmDirect claimId={c.claim_id} reference={c.reference} /> : null}
        {c.can_release ? <details><summary className="min-h-11 cursor-pointer sm:min-h-0">It was not paid</summary><div className="pt-2"><ReleaseDirect claimId={c.claim_id} /></div></details> : null}
        {c.can_reconcile ? <ReconcileDirect claimId={c.claim_id} hasProof={c.held === "proof_recorded"} /> : null}
      </CardContent>
    </Card>
  );
}
