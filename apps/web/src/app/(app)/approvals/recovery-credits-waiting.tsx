import Link from "next/link";
import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { waitingParts } from "@/lib/leave/recoveryUsable";

export interface RecoveryCreditsWaitingRow { employeeId: string; employeeName: string; onHold: number; undated: number; oldestHoldAt: string | null; holdReasons: string | null }
export type RecoveryCreditsWaitingLoad = { state: "absent" } | { state: "failed" } | { state: "ok"; rows: RecoveryCreditsWaitingRow[] };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** `null` = the answer could not be understood (said on the page, never shown as nothing waiting). */
export function parseRecoveryCreditsWaiting(raw: unknown): RecoveryCreditsWaitingRow[] | null {
  if (!Array.isArray(raw)) return null;
  const rows: RecoveryCreditsWaitingRow[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const r = item as Record<string, unknown>;
    const onHold = num(r.on_hold_days), undated = num(r.undated_days);
    if (typeof r.employee_id !== "string" || onHold === null || undated === null) return null;
    rows.push({
      employeeId: r.employee_id, employeeName: typeof r.employee_name === "string" && r.employee_name.trim() !== "" ? r.employee_name : "Name not recorded", onHold, undated,
      oldestHoldAt: typeof r.oldest_hold_at === "string" ? r.oldest_hold_at : null, holdReasons: typeof r.hold_reasons === "string" ? r.hold_reasons : null,
    });
  }
  return rows;
}

/**
 * The read for the section, made by the page (hr_recovery_credits_waiting): people of the HR Admin's own companies who have Recovery Leave days waiting for HR
 * (on hold, or with no date recorded). Never the HR Admin's own record. "absent" = not installed in this environment; "failed" = the read failed. Someone who
 * is HR Admin of no company gets an empty list from the database.
 */
export async function loadRecoveryCreditsWaitingOnHr(supabase: Awaited<ReturnType<typeof createClient>>): Promise<RecoveryCreditsWaitingLoad> {
  const { data, error } = await supabase.rpc("hr_recovery_credits_waiting");
  if (error && (error.code === "42883" || error.code === "PGRST202")) return { state: "absent" };
  const rows = error ? null : parseRecoveryCreditsWaiting(data);
  if (rows === null) return { state: "failed" };
  return { state: "ok", rows };
}

const since = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : null);

/**
 * A small section of the Approvals page for HR Admin (HR Batch 1 round 2): Recovery Leave days that no leave request can use, and that cannot expire, until HR
 * has reviewed them. Nothing is decided here: each row opens the person's profile, where the hold is released (with how the review ended), a documented extension
 * is recorded, or the verified dates of an undated credit are recorded. Drawn only when there is something to review, or when the read failed.
 */
export function RecoveryCreditsWaitingOnHr({ load }: { load: RecoveryCreditsWaitingLoad }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>Recovery Leave credits waiting for HR review</CardTitle></CardHeader>
        <CardContent><LoadError what="the Recovery Leave credits waiting for HR review" retryHref="/approvals" /></CardContent>
      </Card>
    );
  }
  if (load.rows.length === 0) return null;
  return (
    <Card data-testid="recovery-credits-waiting-on-hr">
      <CardHeader><CardTitle>Recovery Leave credits waiting for HR review</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">These days cannot be used for leave, and cannot expire, until an HR Admin has reviewed them. The person can see that they are waiting. Review each one on the person&apos;s profile, under Leave. You cannot review your own: another HR Admin does that.</p>
        <ul className="space-y-3">
          {load.rows.map((r) => (
            <li key={r.employeeId} className="space-y-1 rounded-md border p-3 text-sm" data-testid={`recovery-credits-waiting-${r.employeeId}`}>
              <p><strong>{r.employeeName}</strong><span className="text-muted-foreground"> · {waitingParts(r)}</span></p>
              {r.onHold > 0 ? <p className="text-muted-foreground">On hold{since(r.oldestHoldAt) ? ` since ${since(r.oldestHoldAt)}` : ""}{r.holdReasons ? `. Reason: ${r.holdReasons}` : ""}</p> : null}
              <p><Link className="font-medium underline" href={`/employees/${r.employeeId}?tab=leave`}>Open the profile to review</Link></p>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
