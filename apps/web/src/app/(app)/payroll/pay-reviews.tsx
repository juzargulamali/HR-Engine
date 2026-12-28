import type { createClient } from "@/lib/supabase/server";
import { PAY_OUTCOMES, RUN_STATE_LABELS, isPayReviewList, notInstalled, type PayReview } from "@/lib/hr/lifecycle";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { InfoHint } from "@/components/ui/info-hint";
import { LifecycleForm } from "@/components/hr/lifecycle-form";

export async function loadPayReviews(supabase: Awaited<ReturnType<typeof createClient>>, companyId: string): Promise<PayReview[] | "failed"> {
  const { data, error } = await supabase.rpc("lc_pay_review_list", { p_company_id: companyId });
  if (notInstalled(error)) return [];
  if (error || !isPayReviewList(data)) return "failed";
  return data.filter((r) => r.status === "open");
}

const monthLabel = (month: string) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * Leave changed after a payroll month had left draft. Finance classifies it; anything that may change pay goes into the existing pay-difference rules
 * (hold or approved exception for an unsent month, one later adjustment for a sent one). Nothing here works out an amount or makes a payment.
 */
export function PayReviews({ rows, companyId, canRecord }: { rows: PayReview[] | "failed"; companyId: string; canRecord: boolean }) {
  if (rows === "failed") return <LoadError what="late leave changes waiting for Finance" retryHref={`/payroll?company=${companyId}`} note="This does not mean there are none." />;
  if (rows.length === 0) return null;
  return (
    <Card data-testid="pay-reviews">
      <CardHeader>
        <div className="flex items-center gap-1.5">
          <CardTitle>Leave changed after payroll moved on</CardTitle>
          <InfoHint label="Leave changed after payroll moved on">
            <p>A difference on an unsent month holds that month: prepare the run again, or a CEO or CTO approves sending the unchanged figures as an exception.</p>
            <p className="mt-1.5">A difference on a sent month is carried once to a later run after HR confirms the leave type. Nothing is taken from anyone automatically.</p>
          </InfoHint>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm [overflow-wrap:anywhere]">
        <p className="text-muted-foreground">These months are not approved or sent until Finance records the outcome. Differences then appear under Approvals, leave pay differences.</p>
        {rows.map((r) => (
          <div key={r.id} className="space-y-2 rounded-md border border-border p-3" data-testid="pay-review">
            <p className="font-medium">{r.employee_name}: {monthLabel(r.month)}</p>
            <p>{r.change ?? "Leave changed"}. The {monthLabel(r.month)} run is {RUN_STATE_LABELS[r.run_state]}.</p>
            {r.own ? <p className="text-muted-foreground">This is your own pay: another Finance person records it.</p>
              : !canRecord ? <p className="text-muted-foreground">Finance of the company records this.</p>
              : r.choices.length === 0 ? <p className="text-muted-foreground">Prepare the run again and submit it, then record the outcome here.</p>
              : (
                <LifecycleForm step="payReview" hidden={{ reviewId: r.id }} submit="Record the outcome" label={`Record the outcome for ${r.employee_name}, ${monthLabel(r.month)}`} fields={[
                  { name: "outcome", label: "Outcome", type: "select", required: true, options: [{ value: "", label: "Choose…" }, ...r.choices.map((v) => ({ value: v, label: PAY_OUTCOMES[v] }))] },
                  { name: "note", label: "What it is based on", type: "textarea", required: true },
                ]} />
              )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
