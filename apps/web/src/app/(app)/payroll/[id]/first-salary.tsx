import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { FirstSalaryForm, PaidBeforeForm } from "./first-salary-form";

export type FirstSalary = {
  employee_id: string; employee_name: string; terms_key: string; period_start: string; history_unclear: boolean; entered_by: string | null; checked_by: string | null; checked_at: string | null;
  evidence_ref: string | null; proration_reason: string | null; stale: boolean; can_check: boolean;
  terms: { period: string; base_salary: number; currency: string; allowances: Record<string, number>; effective_from: string; contract_version: number | null; contract_start: string | null; contract_type: string | null; basic_line: number; allowance_line: number };
};

/** Round A decision 6: the first salary someone is paid (here, for this employment) is compared with the approved employment terms inside the payroll review. */
export async function FirstSalarySection({ runId }: { runId: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("payroll_first_salary_list", { p_run_id: runId });
  if (error && (error.code === "42883" || error.code === "PGRST202" || error.code === "42501")) return null;
  if (error || !Array.isArray(data)) return <LoadError what="the first salary checks for this run" retryHref={`/payroll/${runId}`} />;
  const rows = data as unknown as FirstSalary[];
  if (rows.length === 0) return null;
  const open = rows.filter((r) => !r.checked_by).length;
  return (
    <Card data-testid="first-salary">
      <CardHeader>
        <CardTitle>First salary check ({open} of {rows.length} waiting)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p>These people have no earlier approved payroll for this employment. Finance compares each first salary with the approved employment terms. The run cannot be approved, sent or downloaded until every one is settled. Compare the contractual salary with the terms, not take-home pay.</p>
        {rows.map((r) => (
          <div key={r.employee_id} className="space-y-2 rounded-md border border-border p-3">
            <p className="font-medium">{r.employee_name}</p>
            <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
              <dt className="text-muted-foreground">Monthly salary on record</dt>
              <dd>{r.terms.currency} {r.terms.base_salary}, from {r.terms.effective_from}</dd>
              <dt className="text-muted-foreground">Allowances on record</dt>
              <dd>{Object.entries(r.terms.allowances).map(([k, v]) => `${k} ${r.terms.currency} ${v}`).join(", ") || "None"}</dd>
              <dt className="text-muted-foreground">On this run</dt>
              <dd>Salary {r.terms.currency} {r.terms.basic_line}; allowances {r.terms.currency} {r.terms.allowance_line}</dd>
              <dt className="text-muted-foreground">Contract</dt>
              <dd>{r.terms.contract_version === null ? "No current contract on record" : `${(r.terms.contract_type ?? "").replace(/_/g, " ")}, version ${r.terms.contract_version}, from ${r.terms.contract_start}`}</dd>
              <dt className="text-muted-foreground">Pay record entered by</dt>
              <dd>{r.entered_by ?? "Not recorded"}</dd>
            </dl>
            {r.checked_by ? (
              <p>Checked by {r.checked_by} on {new Date(r.checked_at!).toLocaleString()} against: {r.evidence_ref}{r.proration_reason ? `. Part month: ${r.proration_reason}` : ""}</p>
            ) : (
              <>
                {r.stale ? <p role="status">The pay record or the amounts changed after the last check, so it has to be checked again.</p> : null}
                {r.history_unclear ? <p>The payroll history here does not go back to {r.period_start}, so it cannot show whether they were paid before.</p> : null}
                {r.can_check ? <FirstSalaryForm runId={runId} row={r} /> : <p>Waiting for a Finance person who did not enter the pay, prepare or send the run, and is not the person paid.</p>}
                {r.can_check && r.history_unclear ? <PaidBeforeForm runId={runId} employeeId={r.employee_id} name={r.employee_name} termsKey={r.terms_key} periodStart={r.period_start} /> : null}
              </>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
