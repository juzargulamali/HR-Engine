import "server-only";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";

/**
 * Correction and leave-decision reminders (database update 114, hr_run_reminders). OFF BY DEFAULT and deliberately NOT registered in apps/web/vercel.json, so nothing calls it.
 * It acts only when HR_REMINDERS_ENABLED is exactly "true" in the server environment; otherwise it answers that it is disabled and does not touch the database.
 * Turning it on (the variable and a schedule) is the owner's decision. It reminds, flags and routes an unanswered proposal to review; it never grants, approves, rejects or releases anything.
 * The database decides what is due, on each employee's own country calendar, and each reminder is sent once, so repeating the call is safe. Kept apart from the other jobs: its failure stops none of them.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (process.env.HR_REMINDERS_ENABLED !== "true") return NextResponse.json({ disabled: true });

  const { data, error } = await createAdminClient().rpc("hr_run_reminders", {});
  if (error) {
    console.error("[cron] record reminders failed", error.code, error.message);
    return NextResponse.json({ ranAt: new Date().toISOString(), errors: ["The reminder run did not complete."] }, { status: 500 });
  }
  const r = (data ?? {}) as Record<string, number>;
  return NextResponse.json({ ranAt: new Date().toISOString(), ...r }, { status: (r.failed ?? 0) > 0 ? 500 : 200 });
}
