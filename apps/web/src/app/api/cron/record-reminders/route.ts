import "server-only";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";

/**
 * Correction and leave-decision reminders (database update 114, hr_run_reminders) and expense reminders (update 119, expense_run_reminders). OFF BY DEFAULT and deliberately NOT registered in apps/web/vercel.json, so nothing calls it.
 * It acts only when HR_REMINDERS_ENABLED is exactly "true" in the server environment; otherwise it answers that it is disabled and does not touch the database.
 * Turning it on (the variable and a schedule) is the owner's decision. It reminds, flags and routes an unanswered proposal to review; it never grants, approves, rejects or releases anything.
 * The database decides what is due, on each employee's own country calendar, and each reminder is sent once, so repeating the call is safe. Kept apart from the other jobs: its failure stops none of them.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (process.env.HR_REMINDERS_ENABLED !== "true") return NextResponse.json({ disabled: true });

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("hr_run_reminders", {});
  if (error) {
    console.error("[cron] record reminders failed", error.code, error.message);
    return NextResponse.json({ ranAt: new Date().toISOString(), errors: ["The reminder run did not complete."] }, { status: 500 });
  }
  const r = (data ?? {}) as Record<string, number>;
  // Expense reminders (update 119). A database without that update yet has none to send.
  const expenses = await (admin as unknown as { rpc(fn: string, args: object): Promise<{ data: Record<string, number> | null; error: { code?: string; message?: string } | null }> }).rpc("expense_run_reminders", {});
  if (expenses.error && expenses.error.code !== "PGRST202") {
    console.error("[cron] expense reminders failed", expenses.error.code, expenses.error.message);
    return NextResponse.json({ ranAt: new Date().toISOString(), ...r, errors: ["The expense reminder run did not complete."] }, { status: 500 });
  }
  const failed = (r.failed ?? 0) + (expenses.data?.failed ?? 0);
  return NextResponse.json({ ranAt: new Date().toISOString(), ...r, ...(expenses.data ? { expenses: expenses.data } : {}) }, { status: failed > 0 ? 500 : 200 });
}
