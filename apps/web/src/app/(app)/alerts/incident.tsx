import Link from "next/link";
import { localDateTime } from "@/lib/roundA/comparison";
import { dateText } from "@/lib/projects/format";
import { formatHoursMinutes } from "@/lib/recovery/labels";
import { VerifyWindowForm } from "../approvals/window-review-forms";

export type Incident = {
  alert_id: string; period_id: string; company_id: string; employee_id: string; employee_name: string; type: string; status: string; triggered_at: string; time_zone: string | null;
  outcome: string; reason: string; recorded_seconds: number | null; started_at: string | null; ended_at: string | null;
  shifts: { session_id: string; clock_in: string; clock_out: string | null; corrected: boolean; change_reason: string | null }[];
  verify: { window_id: string; date: string; recorded_seconds: number; can: boolean }[];
  credits: { request_id: string; date: string; days: number; with: string; mine: boolean }[];
  resolvers: string | null;
};

const RESOLVED = ["replaced", "cleared", "handled"];

/** What happened, what is still open and what this viewer can do. Only what the database returned for this one alert. */
export function IncidentDetail({ i, recordHref }: { i: Incident; recordHref: string }) {
  const canAct = i.verify.some((v) => v.can) || i.credits.some((c) => c.mine);
  return (
    <>
      <p>
        {i.started_at ? localDateTime(i.started_at, i.time_zone) : "Start not recorded"} to {i.ended_at ? localDateTime(i.ended_at, i.time_zone) : "not finished"}
        {i.recorded_seconds != null ? ` · ${formatHoursMinutes(Number(i.recorded_seconds))} recorded` : ""}
      </p>
      {/* One untouched shift that matches the period above adds nothing, so it is listed only when it says something new. */}
      {i.shifts.length > 1 || i.shifts.some((s) => s.corrected || s.clock_in !== i.started_at || s.clock_out !== i.ended_at) ? (
        <ul className="space-y-1">
          {i.shifts.map((s) => (
            <li key={s.session_id}>
              {localDateTime(s.clock_in, i.time_zone)} → {s.clock_out ? localDateTime(s.clock_out, i.time_zone) : "no finish time"}
              {s.corrected ? <span className="text-muted-foreground"> · corrected{s.change_reason ? `: ${s.change_reason}` : ""}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className={RESOLVED.includes(i.outcome) ? "text-muted-foreground" : "font-medium"}>{i.reason}</p>
      {i.verify.map((v) => (
        <div key={v.window_id} className="space-y-1.5 border-t border-border pt-2">
          <p>Hours of {dateText(v.date)}: {formatHoursMinutes(Number(v.recorded_seconds))}, not checked yet.</p>
          {v.can ? <VerifyWindowForm windowId={v.window_id} /> : null}
        </div>
      ))}
      {i.credits.map((c) => (
        <p key={c.request_id} className="border-t border-border pt-2">
          Recovery Leave, {Number(c.days)} day{Number(c.days) === 1 ? "" : "s"} for {dateText(c.date)}: {c.mine ? <Link className="underline underline-offset-2" href="/approvals">decide it in Approvals</Link> : `with ${c.with}`}
        </p>
      ))}
      {!canAct && !RESOLVED.includes(i.outcome) ? <p className="text-muted-foreground">{i.resolvers ? `Who can resolve it: ${i.resolvers}.` : "Nobody can resolve it yet: an HR Admin of the company is needed."}</p> : null}
      <p><Link className="underline underline-offset-2" href={recordHref}>Open the full record</Link></p>
    </>
  );
}
