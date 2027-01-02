import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { loadOwnFinish } from "@/lib/approvals/simplification";
import { localDateTime } from "@/lib/roundA/comparison";
import type { createClient } from "@/lib/supabase/server";
import { OwnFinishPropose } from "../approvals/simplification-controls";

const STATUS: Record<string, string> = { waiting_approval: "Waiting to be checked", approved_held: "Approved, not applied yet", applied: "Applied", rejected: "Returned", withdrawn: "Withdrawn", superseded: "Replaced: the shift changed" };

/**
 * An HR employee's own forgotten finish time. Drawn only for someone the database says has this route (an open shift of their own, or a request
 * of theirs). It changes nothing until the reporting manager, or cover, approves that exact time.
 */
export async function OwnFinishPanel({ supabase }: { supabase: Awaited<ReturnType<typeof createClient>> }) {
  const load = await loadOwnFinish(supabase);
  if (load.state === "absent") return null;
  if (load.state === "failed") return <LoadError what="your finish time requests" retryHref="/attendance" />;
  const mine = load.data.items.filter((i) => i.mine).slice(0, 3);
  const open = load.data.open_shifts.filter((s) => !mine.some((i) => i.session_id === s.session_id && (i.status === "waiting_approval" || i.status === "approved_held")));
  if (mine.length === 0 && open.length === 0) return null;
  return (
    <Card data-testid="own-finish-panel">
      <CardHeader><CardTitle>Your finish time</CardTitle></CardHeader>
      <CardContent className="space-y-4 text-sm">
        {open.map((s) => (
          <details key={s.session_id}>
            <summary className="min-h-11 cursor-pointer sm:min-h-0">Forgot to clock out? Your shift started {localDateTime(s.clock_in, s.time_zone)}</summary>
            <div className="space-y-2 pt-2">
              <p className="text-muted-foreground">{s.approvers ? `${s.approvers} checks it.` : "Nobody can check this yet. HR names a reporting manager first."}</p>
              <OwnFinishPropose sessionId={s.session_id} />
            </div>
          </details>
        ))}
        {mine.map((i) => (
          <div key={i.id} className="space-y-1">
            <p><strong>{STATUS[i.status] ?? i.status}</strong> · finishing {localDateTime(i.clock_out, i.time_zone)}</p>
            {i.status === "waiting_approval" ? <p className="text-muted-foreground">With now: {i.approvers || "nobody yet"}</p> : null}
            {i.status === "approved_held" ? <p className="text-warning">{i.hold_reason}</p> : null}
            {i.decided_by_name ? <p className="text-muted-foreground">Decided by {i.decided_by_name}{i.decision_note ? `: ${i.decision_note}` : ""}</p> : null}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
