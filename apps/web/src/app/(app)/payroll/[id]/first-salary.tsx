import { Money, TypedText } from "@/components/payroll/figures";
import { createClient } from "@/lib/supabase/server";
import { momentDateText } from "@/lib/format/business-date";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { FirstSalaryForm, PaidBeforeForm, SplitForm } from "./first-salary-form";

export type SalarySplit = {
  key: string; basic_total: number; allowance_total: number; currency: string; earlier_from: string; earlier_to: string; new_from: string;
  /** The later employment may itself have ended since (a second rehire), so it is not always the current one. */
  new_to?: string | null; new_is_current?: boolean; employments?: number;
  recorded: boolean; earlier_basic: number | null; earlier_allowance: number | null; note: string | null; recorded_by: string | null; outdated: boolean; can_record: boolean;
};
type Terms = { period: string; base_salary: number; currency: string; allowances: Record<string, number>; effective_from: string; contract_version: number | null; contract_start: string | null; contract_type: string | null; basic_line: number; allowance_line: number; part?: "unsplit" | "earlier" | "current" };
export type FirstSalary = {
  employee_id: string; employee_name: string; terms_key: string | null; period_start: string | null; history_unclear: boolean | null; entered_by: string | null; checked_by: string | null; checked_at: string | null;
  evidence_ref: string | null; proration_reason: string | null; stale: boolean; can_check: boolean; run_sent?: boolean; split?: SalarySplit | null;
  terms: Terms | null;
};
export type CheckableSalary = FirstSalary & { terms_key: string; period_start: string; terms: Terms };

/** How the later employment of a shared month is named: "current" only while it is the current one. */
const laterWords = (split: SalarySplit | null | undefined) => (split && split.new_is_current === false ? `employment from ${split.new_from} to ${split.new_to}` : "current employment");
const partWords = (part: string | undefined, split: SalarySplit | null | undefined) =>
  part === "earlier" ? (split?.new_is_current === false ? `Part for the employment from ${split.earlier_from} to ${split.earlier_to}` : "Part for the earlier employment")
    : part === "current" ? `Part for the ${laterWords(split)}` : null;

/** Round A decision 6: the first salary someone is paid (here, for this employment) is compared with the approved employment terms inside the payroll review. */
export async function FirstSalarySection({ runId, timeZone = "Asia/Dubai" }: { runId: string; timeZone?: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("payroll_first_salary_list", { p_run_id: runId });
  if (error && (error.code === "42883" || error.code === "PGRST202" || error.code === "42501")) return null;
  if (error || !Array.isArray(data)) return <LoadError what="the first salary checks for this run" retryHref={`/payroll/${runId}`} />;
  const rows = data as unknown as FirstSalary[];
  if (rows.length === 0) return null;
  const checks = rows.filter((r) => r.terms);
  const open = checks.filter((r) => !r.checked_by).length;
  return (
    <Card data-testid="first-salary">
      <CardHeader>
        <CardTitle>First salary check ({open} of {checks.length} waiting)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p>These people have no earlier approved payroll for this employment. Finance compares each first salary with the approved employment terms. The run cannot be approved, sent or downloaded until every one is settled. Compare the contractual salary with the terms, not take-home pay.</p>
        {rows.map((r, i) => (
          <div key={r.terms_key ?? `split-${r.employee_id}`} className="space-y-2 rounded-md border border-border p-3">
            <p className="font-medium">{r.employee_name}{partWords(r.terms?.part, r.split) ? `: ${partWords(r.terms?.part, r.split)}` : ""}</p>
            {/* the split is shown once, above the first of the person's rows */}
            {r.split && rows.findIndex((x) => x.employee_id === r.employee_id) === i ? <Split runId={runId} employeeId={r.employee_id} split={r.split} sent={Boolean(r.run_sent)} /> : null}
            {r.terms && r.terms.part !== "unsplit" ? <Check runId={runId} row={r as CheckableSalary} timeZone={timeZone} /> : null}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function Split({ runId, employeeId, split, sent }: { runId: string; employeeId: string; split: SalarySplit; sent: boolean }) {
  const money = (n: number | null) => <Money>{`${split.currency} ${n ?? 0}`}</Money>;
  return (
    <div className="space-y-2" data-testid="salary-split">
      <p>{(split.employments ?? 2) > 2 ? "More than two employments" : "Two employments"} in this month: one from {split.earlier_from} to {split.earlier_to}, the next from {split.new_from}{split.new_is_current === false ? ` to ${split.new_to}` : ""}. On this run: salary {money(split.basic_total)}{Number(split.allowance_total) > 0 ? <>, allowances {money(split.allowance_total)}</> : null}.</p>
      {split.recorded ? (
        <p>Recorded by {split.recorded_by}: earlier employment {money(split.earlier_basic)}, {laterWords(split)} {money(Number(split.basic_total) - Number(split.earlier_basic))}{Number(split.allowance_total) > 0 ? <> (allowances: earlier {money(split.earlier_allowance)}, later {money(Number(split.allowance_total) - Number(split.earlier_allowance))})</> : null}. <TypedText>{split.note}</TypedText></p>
      ) : (
        <p role="status">{split.outdated ? "The amounts or dates changed after the split was recorded, so record it again." : "Finance has to record how much of this belongs to each employment before anything is checked."}</p>
      )}
      {sent ? <p>This run has been sent, so nothing more is recorded on it. A later run asks for the check it still needs.</p> : (split.employments ?? 2) > 2 ? (
        <p role="status">The line cannot be divided here. Record &quot;no salary line&quot; for this person on this run with the reason, and pay it outside this run.</p>
      ) : split.can_record ? (
        split.recorded ? (
          <details><summary className="min-h-11 cursor-pointer content-center">Change the split</summary><SplitForm runId={runId} employeeId={employeeId} split={split} /></details>
        ) : <SplitForm runId={runId} employeeId={employeeId} split={split} />
      ) : <p>Waiting for a Finance person who did not enter the pay, prepare or send the run, and is not the person paid.</p>}
    </div>
  );
}

function Check({ runId, row: r, timeZone }: { runId: string; row: CheckableSalary; timeZone: string }) {
  return (
    <>
            <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
              <dt className="text-muted-foreground">Monthly salary on record</dt>
              <dd><Money>{`${r.terms.currency} ${r.terms.base_salary}`}</Money>, from {r.terms.effective_from}</dd>
              <dt className="text-muted-foreground">Allowances on record</dt>
              <dd><Money>{Object.entries(r.terms.allowances).map(([k, v]) => `${k} ${r.terms.currency} ${v}`).join(", ") || "None"}</Money></dd>
              <dt className="text-muted-foreground">On this run</dt>
              <dd><Money>{`Salary ${r.terms.currency} ${r.terms.basic_line}; allowances ${r.terms.currency} ${r.terms.allowance_line}`}</Money></dd>
              <dt className="text-muted-foreground">Contract</dt>
              <dd>{r.terms.contract_version === null ? "No current contract on record" : `${(r.terms.contract_type ?? "").replace(/_/g, " ")}, version ${r.terms.contract_version}, from ${r.terms.contract_start}`}</dd>
              <dt className="text-muted-foreground">Pay record entered by</dt>
              <dd>{r.entered_by ?? "Not recorded"}</dd>
            </dl>
            {r.checked_by ? (
              <p>Checked by {r.checked_by} on {momentDateText(r.checked_at, timeZone)} against: <TypedText>{r.evidence_ref}{r.proration_reason ? `. Part month: ${r.proration_reason}` : ""}</TypedText></p>
            ) : (
              <>
                {r.stale ? <p role="status">The pay record or the amounts changed after the last check, so it has to be checked again.</p> : null}
                {r.history_unclear ? <p>The payroll history here does not go back to {r.period_start}, so it cannot show whether they were paid before.</p> : null}
                {r.run_sent ? null : r.can_check ? <FirstSalaryForm runId={runId} row={r} /> : <p>Waiting for a Finance person who did not enter the pay, prepare or send the run, and is not the person paid.</p>}
                {!r.run_sent && r.can_check && r.history_unclear ? <PaidBeforeForm runId={runId} employeeId={r.employee_id} name={r.employee_name} termsKey={r.terms_key} periodStart={r.period_start} /> : null}
              </>
            )}
    </>
  );
}
