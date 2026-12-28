import { isReturnQueue, notInstalled, type ReturnQueue } from "@/lib/hr/lifecycle";
import type { createClient } from "@/lib/supabase/server";
import { longDate } from "@/lib/hr/exit";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { LifecycleForm } from "@/components/hr/lifecycle-form";

/** null: nothing to show (none waiting, or the database update is not installed). "failed": could not be read, which is said. */
export async function loadReturnQueue(supabase: Awaited<ReturnType<typeof createClient>>): Promise<ReturnQueue | "failed" | null> {
  const { data, error } = await supabase.rpc("lc_return_queue");
  if (notInstalled(error)) return null;
  if (error || !isReturnQueue(data)) return "failed";
  return data.to_verify.length === 0 && data.clocked_in.length === 0 && (data.hours_for_hr?.length ?? 0) === 0 ? null : data;
}

/**
 * Early returns waiting for this person: HR verifies what a manager confirmed; a manager or HR sees clock-ins on days still booked as leave and
 * reports the return. A clock-in returns nothing by itself.
 */
export function ReturnQueueCard({ data }: { data: ReturnQueue | "failed" | null }) {
  if (data === null) return null;
  if (data === "failed") return <LoadError what="early returns waiting for you" retryHref="/leave" note="This does not mean there are none." />;
  return (
    <Card data-testid="return-queue">
      <CardHeader><CardTitle>Early returns from leave</CardTitle></CardHeader>
      <CardContent className="space-y-4 text-sm [overflow-wrap:anywhere]">
        {data.to_verify.map((r) => (
          <div key={r.change_id} className="space-y-2 rounded-md border border-border p-3" data-testid="return-to-verify">
            <p className="font-medium">{r.employee_name}: first day back {longDate(r.first_day_back)}{r.half ? " (half day)" : ""}</p>
            <p>Leave booked {longDate(r.start_date)} to {longDate(r.end_date)}. {r.unused_days} unused day(s) would go back to where they were taken from.</p>
            <p className="text-muted-foreground">Reported by {r.reported_by ?? "a person whose name is not on record"}: {r.note}{r.manager_note ? `. Manager: ${r.manager_note}` : ""}</p>
            <LifecycleForm step="verifyReturn" hidden={{ changeId: r.change_id, unused: r.unused_days }} submit="Record my verification" label={`Verify the return of ${r.employee_name}`} fields={[
              { name: "approve", label: "Verification", type: "select", required: true, options: [{ value: "", label: "Choose…" }, { value: "yes", label: "Verify and return the unused days" }, { value: "no", label: "Decline (nothing changes)" }] },
              { name: "note", label: "Note (required when declining)", type: "textarea" },
            ]} />
          </div>
        ))}
        {(data.hours_for_hr ?? []).map((r) => (
          <div key={r.id} className="space-y-2 rounded-md border border-warning/40 p-3" data-testid="return-hours">
            <p><span className="font-medium">{r.employee_name}</span> was back for part of {longDate(r.first_day_back)}: {r.note}</p>
            <p className="text-muted-foreground">Work out the actual hours from the schedule and record them in the company&apos;s hours record. No leave has been changed here.</p>
            <LifecycleForm step="returnHours" hidden={{ noteId: r.id }} submit="Mark as dealt with" variant="outline" label={`Hours dealt with for ${r.employee_name}`} fields={[{ name: "outcome", label: "How the hours were dealt with", required: true }]} />
          </div>
        ))}
        {data.clocked_in.map((r) => (
          <div key={`${r.request_id}-${r.date}`} className="space-y-2 rounded-md border border-warning/40 p-3" data-testid="return-clocked-in">
            <p><span className="font-medium">{r.employee_name}</span> clocked in on {longDate(r.date)}, which is still booked as leave. No leave has been returned.</p>
            <details>
              <summary className="min-h-11 cursor-pointer text-accent">Report that they are back</summary>
              <div className="mt-2">
                <LifecycleForm step="reportReturn" hidden={{ requestId: r.request_id }} submit="Report the return" label={`Report the return of ${r.employee_name}`} fields={[
                  { name: "firstDay", label: "First day actually back", type: "date", required: true, value: r.date },
                  { name: "half", label: "Back for half of that day only", type: "checkbox" },
                  { name: "note", label: "What this is based on", type: "textarea", required: true },
                ]} />
              </div>
            </details>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
