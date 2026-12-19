import type { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRows, DEFAULT_PAGE_SIZE } from "@/lib/cron/paging";
import { planCompDayExpiry, type ExpiryEmployee, type ExpiryLedgerRow, type ExpiryPlan } from "@/lib/cron/compExpiryPlanner";

/**
 * The reads behind the Recovery expiry planner, shared by the cron route (preview and real run) and the owner's private review: ONE load, ONE planner. Paged, stable-ordered,
 * exact-count reads that fail closed (a capped read would drop employees or hide earned/redeemed rows and mis-compute expiry).
 */
export type ExpiryLoaded = { ok: true; plan: ExpiryPlan } | { ok: false; error: string };

export async function loadExpiryPlan(admin: ReturnType<typeof createAdminClient>, now: Date): Promise<ExpiryLoaded> {
  const pageSize = DEFAULT_PAGE_SIZE;
  const employeesRead = await fetchAllRows<ExpiryEmployee>(
    "employee countries",
    (from, to) => admin.from("employees").select("id, company_id, country_code, employment_status, hire_date, deleted_at", { count: "exact" }).order("id").range(from, to),
    pageSize,
  );
  if (employeesRead.error !== null) return { ok: false, error: employeesRead.error };
  const ledgerRead = await fetchAllRows<ExpiryLedgerRow>(
    "the Recovery Leave ledger",
    (from, to) => admin.from("comp_day_ledger").select("id, employee_id, entry_type, days, txn_date, expiry_date, reference_id, reversal_of_id, created_at", { count: "exact" }).order("id").range(from, to),
    pageSize,
  );
  if (ledgerRead.error !== null) return { ok: false, error: ledgerRead.error };
  // Current Recovery confirmations: an unreadable table is a failed read, never "nobody is confirmed" (which would hold everyone) and never "everybody is".
  const confirmationsRead = await fetchAllRows<{ id: string; employee_id: string }>(
    "Recovery balance confirmations",
    (from, to) => admin.from("leave_balance_confirmations" as never).select("id, employee_id", { count: "exact" }).eq("leave_kind", "recovery").eq("status", "current").order("id").range(from, to),
    pageSize,
  );
  if (confirmationsRead.error !== null) return { ok: false, error: confirmationsRead.error };

  const plan = planCompDayExpiry({ now, employees: employeesRead.data, entries: ledgerRead.data, confirmedEmployeeIds: new Set(confirmationsRead.data.map((c) => c.employee_id)) });
  if (plan.incompleteRead) return { ok: false, error: plan.incompleteRead };
  return { ok: true, plan };
}
