import { createClient } from "@/lib/supabase/server";
import { LoadError } from "@/components/workspace/states";

/** Changes to existing register entries for one date (20270126001800): what it was, what it became, who, when, why. HR Admin of the company only. */
export async function RegisterHistory({ companyId, workDate, names, retryHref }: { companyId: string; workDate: string; names: Record<string, string>; retryHref: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("audit_log")
    .select("id, actor_id, occurred_at, before_data, after_data")
    .eq("table_name", "attendance_register_correction")
    .eq("company_id", companyId)
    .eq("after_data->>work_date", workDate)
    .order("occurred_at", { ascending: false });
  if (error) return <LoadError what="the correction history for this date" retryHref={retryHref} note="This does not mean there were no corrections." />;
  const rows = (data ?? []) as unknown as { id: string; actor_id: string | null; occurred_at: string; before_data: Entry; after_data: Entry }[];
  if (rows.length === 0) return null;
  const ids = [...new Set(rows.map((r) => r.actor_id).filter((id): id is string => !!id))];
  const { data: people, error: peopleError } = await supabase.from("profiles").select("id, email, full_name").in("id", ids);
  const actor = new Map((people ?? []).map((p) => [p.id, p.full_name ?? p.email]));

  return (
    <details className="rounded-md border border-border p-3 text-sm" data-testid="register-history">
      <summary className="cursor-pointer font-medium">Corrections for this date ({rows.length})</summary>
      {peopleError ? <p role="alert" className="mt-2 text-destructive">The names of the people who made the changes could not be loaded.</p> : null}
      <ul className="mt-2 space-y-3">
        {rows.map((r) => (
          <li key={r.id} className="border-t border-border pt-2 first:border-t-0 first:pt-0">
            <p className="font-medium">{names[r.after_data.employee_id] ?? "A person no longer in this register"}</p>
            <p>Was: {describe(r.before_data)}. Now: {describe(r.after_data)}.</p>
            <p className="text-muted-foreground">
              Changed by {actor.get(r.actor_id ?? "") ?? "a person whose name is not on record"} on {new Date(r.occurred_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC.
              {r.after_data.reason ? ` Reason: ${r.after_data.reason}` : " No reason was asked for (the entry came from clock records)."}
            </p>
            {impact(r.after_data) ? <p className="text-muted-foreground">{impact(r.after_data)}</p> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

interface Entry {
  employee_id: string;
  status: string;
  work_mode: string | null;
  hours_worked: number | null;
  reason?: string | null;
  recovery_request_submitted?: boolean;
  recovery_credit_reversed?: boolean;
  recovery_needs_review?: boolean;
}

const words = (v: string) => v.replace(/_/g, " ");
const describe = (e: Entry) => `${words(e.status)}, work mode ${e.work_mode ? words(e.work_mode) : "none"}, hours ${e.hours_worked ?? "none"}`;
const impact = (e: Entry) =>
  [
    e.recovery_credit_reversed ? "An earned Recovery Leave credit was reversed." : null,
    e.recovery_request_submitted ? "A Recovery credit request was sent for approval." : null,
    e.recovery_needs_review ? "The Recovery Leave effect needs HR review." : null,
  ].filter(Boolean).join(" ");
