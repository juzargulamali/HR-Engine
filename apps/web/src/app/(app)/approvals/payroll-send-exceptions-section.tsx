import Link from "next/link";
import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { parseExceptionList, type ExceptionListItem } from "@/lib/payroll/release-exception";

export type PayrollSendExceptionsLoad = { state: "absent" } | { state: "failed" } | { state: "ok"; rows: ExceptionListItem[] };

/**
 * The read, made by the page (payroll_release_exception_list, row 97): requests waiting on this person (the CEO or CTO) or raised by this
 * person (Finance). "absent" = not installed here or not a role that has this list; "failed" = said on the page, never shown as nothing waiting.
 */
export async function loadPayrollSendExceptions(supabase: Awaited<ReturnType<typeof createClient>>): Promise<PayrollSendExceptionsLoad> {
  const { data, error } = await supabase.rpc("payroll_release_exception_list");
  if (error && (error.code === "42883" || error.code === "PGRST202" || error.code === "42501")) return { state: "absent" };
  const rows = error ? null : parseExceptionList(data);
  if (rows === null) return { state: "failed" };
  return { state: "ok", rows };
}

const STATUS_WORDS: Record<string, string> = { requested: "waiting for the CEO or CTO", approved: "approved", declined: "declined", superseded: "replaced" };

/** A short section for Finance, the CEO and the CTO. Each row opens the run, where the exception is read and decided. */
export function PayrollSendExceptions({ load }: { load: PayrollSendExceptionsLoad }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") {
    return (
      <Card id="payroll-send-exceptions">
        <CardHeader><CardTitle>Payroll send exceptions</CardTitle></CardHeader>
        <CardContent><LoadError what="the payroll send exceptions" retryHref="/approvals" note="This is a problem loading the list, not an empty one." /></CardContent>
      </Card>
    );
  }
  if (load.rows.length === 0) return null;
  return (
    <Card id="payroll-send-exceptions" data-testid="payroll-send-exceptions">
      <CardHeader><CardTitle>Payroll send exceptions</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">Requests to send an approved payroll run that still has a leave pay difference. Open the run to read and decide. Either the CEO or the CTO is enough.</p>
        <ul className="space-y-2">
          {load.rows.map((r) => (
            <li key={r.exceptionId} data-actionable={(r.canDecide && r.status === "requested") || undefined} className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border p-3 text-sm" data-testid={`send-exception-${r.exceptionId}`}>
              <span>
                <strong>{r.companyName}</strong> · payroll month {r.period} · {r.canDecide && r.status === "requested" ? "waiting on you" : STATUS_WORDS[r.status] ?? r.status}
                {r.requestedBy ? <span className="text-muted-foreground"> · requested by {r.requestedBy}</span> : null}
              </span>
              <Link className="underline" href={`/payroll/${r.runId}`}>Open the payroll run</Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
