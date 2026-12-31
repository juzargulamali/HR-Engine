import { createClient } from "@/lib/supabase/server";
import { momentDateText } from "@/lib/format/business-date";
import { notInstalled } from "@/lib/hr/lifecycle";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { ReleaseForm } from "./statement-release-form";

interface State {
  run_status: string; version: string;
  people: { employee_id: string; name: string; number: string; own: boolean; held?: boolean; state: "not_released" | "released" | "changed"; released_at: string | null; released_by: string | null }[];
}
const WORDS = { not_released: "Not released", released: "Released", changed: "Changed since release" } as const;

/** Release of an approved run's statements to the employees (row 111). Its own explicit step: approving, sending or exporting a run releases nothing. */
export async function StatementRelease({ runId, approved, timeZone = "Asia/Dubai" }: { runId: string; approved: boolean; timeZone?: string }) {
  if (!approved) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("payroll_statement_state" as never, { p_run_id: runId } as never);
  if (error) return notInstalled(error) || error.code === "42501" ? null : <LoadError what="the statement release" retryHref={`/payroll/${runId}`} />;
  const s = data as unknown as State;
  const waiting = s.people.filter((p) => p.state !== "released");
  const held = waiting.filter((p) => !p.own && p.held);
  const others = waiting.filter((p) => !p.own && !p.held);
  return (
    <Card data-testid="statement-release">
      <CardHeader><CardTitle>Employee statements ({s.people.length - waiting.length} of {s.people.length} released)</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="max-w-3xl text-muted-foreground">
          An employee sees a payroll statement only after it is released here. Releasing shows the approved figures as they are now; it sends nothing and does not say that money was paid. If a line changes later, the employee keeps seeing the released version until it is released again.
        </p>
        <ul className="divide-y divide-border rounded-md border border-border">
          {s.people.map((p) => (
            <li key={p.employee_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="break-words">{p.name} ({p.number})</span>
              <span className="flex flex-wrap items-center gap-2">
                <Badge variant={p.state === "released" ? "default" : "secondary"}>{WORDS[p.state]}</Badge>
                {p.released_at ? <span className="text-muted-foreground">{momentDateText(p.released_at, timeZone)}{p.released_by ? ` by ${p.released_by}` : ""}</span> : null}
                {p.held && p.state !== "released" ? <span className="text-muted-foreground">Held: first salary not checked.</span> : null}
                {p.own && p.state !== "released" ? <span className="text-muted-foreground">Your own: another authorised person releases it.</span> : null}
              </span>
            </li>
          ))}
        </ul>
        {held.length > 0 ? <p>{held.length} held: Finance has not checked the first salary against the approved terms. Another Finance person records that check under First salary on this page, then releases here.</p> : null}
        {/* The form stays in place when nothing is left to release, so the result of the last release (with anyone held) stays on screen. */}
        <ReleaseForm runId={runId} version={s.version} count={others.length} />
        {others.length > 0 ? null : waiting.length === 0 ? <p>All statements on this run are released.</p> : held.length === 0 ? <p>Only your own statement is left. It stays private until another authorised person releases it.</p> : null}
      </CardContent>
    </Card>
  );
}
