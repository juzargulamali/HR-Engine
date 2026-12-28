import "server-only";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";

/**
 * Daily applier for scheduled job and pay changes (People & HR Phase 1). A change recorded with a future effective date is saved unapplied
 * (employee_career_events.applied_at is null) and changes nothing; this job puts it in force on its date.
 *
 * The database decides what "its date" is: apply_due_employment_changes reads each employee's OWN country calendar (never the server's UTC day or a date sent from here), so this route sends nothing
 * but the call. Each event is applied on its own, so one bad event never blocks or undoes the others. An event whose pay version is no longer the current one is HELD for HR review and not applied;
 * an event whose employee has left stays scheduled. Re-running is safe: an applied event is never applied twice.
 *
 * A FAILED application is a failure of the job: the response is a 500 that lists each failed event, so the scheduler's history shows red. The events applied in the same run are kept and are counted in
 * the same body. Held events are reported (`conflicts`, `held`) but are not failures: they wait for HR. Authorised by the cron secret only. Registered with Vercel in apps/web/vercel.json (the project's Root Directory), once.
 *
 * HR Batch 1 (row 93): the SAME run (no new schedule) also processes due employment exits through hr_process_due_exits. Again the database decides what is due: an exit takes effect
 * when the employee's own country calendar has passed the last day, and access is removed at the recorded cutoff instant. Each exit is processed on its own, exactly once however often
 * this runs. The two halves are independent: a failure in one never stops the other, and either makes the run a 500. For every account the database has just deactivated this route
 * places the sign-in block (the same block People & Access uses); a block that could not be placed is a failure of the run and is listed, and the account is inactive in the database
 * regardless. The same run also calls ic_process_due (row 109): it applies an approved internship conversion on its date and notifies HR once that an internship has ended undecided. An exit whose account could not be deactivated (it is the only active holder of something) is reported (`accessBlocked`) and waits for a person: it is listed under HR Alerts.
 */
export const dynamic = "force-dynamic";

interface ApplyResult {
  ran_at?: string;
  applied?: number;
  skipped?: number;
  conflicts?: number;
  failed?: number;
  held?: { event_id: string; employee_id: string }[];
  failures?: { event_id: string; employee_id: string; sqlstate: string; message: string }[];
}

interface ExitResult {
  ran_at?: string;
  effects_applied?: number;
  access_removed?: number;
  deactivated_user_ids?: string[];
  access_blocked?: { exit_id: string; employee_id: string; reason: string | null }[];
  failed?: number;
  failures?: { exit_id: string; employee_id: string; sqlstate: string; message: string }[];
}

type Admin = ReturnType<typeof createAdminClient>;

/** Due employment exits: the effect and the access cutoff, then the sign-in block for each account the database deactivated. Never throws. */
async function processExits(admin: Admin) {
  const out = { ran: false, effectsApplied: 0, accessRemoved: 0, accessBlocked: [] as NonNullable<ExitResult["access_blocked"]>, failed: 0, failures: [] as NonNullable<ExitResult["failures"]>, signInBlockFailed: [] as string[], errors: [] as string[] };
  try {
    const { data, error } = await admin.rpc("hr_process_due_exits");
    if (error) { out.errors.push(error.message); return out; }
    const r = (data ?? {}) as ExitResult;
    out.ran = true;
    out.effectsApplied = r.effects_applied ?? 0;
    out.accessRemoved = r.access_removed ?? 0;
    out.accessBlocked = r.access_blocked ?? [];
    out.failed = r.failed ?? 0;
    out.failures = r.failures ?? [];
    for (const userId of r.deactivated_user_ids ?? []) {
      try {
        const { error: banError } = await admin.auth.admin.updateUserById(userId, { ban_duration: "876600h" });
        if (banError) out.signInBlockFailed.push(userId);
      } catch {
        out.signInBlockFailed.push(userId);
      }
    }
  } catch (e) {
    out.errors.push(e instanceof Error ? e.message : "The exit run did not complete.");
  }
  return out;
}

interface InternResult { conversions_applied?: number; expired_notified?: number; failures?: { case_id: string; sqlstate?: string }[] }

/**
 * Approved internship conversions that are due, and HR's one notice of an ended internship. A database without update 109 has none. A failed conversion is named
 * by its case only: the database's own wording is logged here and never returned. HR sees the case under Alerts and on the profile. Never throws.
 */
async function processInterns(admin: Admin) {
  try {
    const { data, error } = await admin.rpc("ic_process_due" as never);
    if (error) {
      const code = (error as { code?: string }).code ?? "";
      if (["42883", "PGRST202"].includes(code)) return { errors: [] as string[] };
      console.error("[cron] internship run failed", code, error.message);
      return { errors: ["The internship run did not complete."] };
    }
    const r = (data ?? {}) as InternResult;
    const failures = (r.failures ?? []).map((f) => ({ caseId: f.case_id }));
    if (failures.length > 0) console.error("[cron] internship conversions not applied", r.failures);
    return { converted: r.conversions_applied ?? 0, failed: failures.length, failures, expiredNotified: r.expired_notified ?? 0, errors: [] as string[] };
  } catch (e) {
    console.error("[cron] internship run failed", e instanceof Error ? e.message : e);
    return { errors: ["The internship run did not complete."] };
  }
}

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("apply_due_employment_changes");
  const exits = await processExits(admin);
  const interns = await processInterns(admin);
  const exitsFailed = !exits.ran || exits.failed > 0 || exits.signInBlockFailed.length > 0 || interns.errors.length > 0 || ("failed" in interns && (interns.failed ?? 0) > 0);
  // The whole call failed (the function is not installed, or the database could not be reached): nothing ran, and that is a failure too.
  if (error) return NextResponse.json({ ranAt: new Date().toISOString(), applied: 0, skipped: 0, conflicts: 0, failed: 0, failures: [], held: [], errors: [error.message], exits, interns }, { status: 500 });

  const r = (data ?? {}) as ApplyResult;
  const body = {
    ranAt: r.ran_at ?? new Date().toISOString(),
    applied: r.applied ?? 0,
    skipped: r.skipped ?? 0,
    conflicts: r.conflicts ?? 0,
    failed: r.failed ?? 0,
    held: r.held ?? [],
    failures: r.failures ?? [],
    errors: [] as string[],
    exits,
    interns,
  };
  return NextResponse.json(body, { status: body.failed > 0 || exitsFailed ? 500 : 200 });
}
