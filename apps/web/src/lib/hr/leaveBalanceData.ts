import { overallBalanceStatus, parseAutomationStatus, type AutomationJobStatus, type BalanceStatus, type LeaveBalanceFacts, type OverallBalanceStatus } from "./leaveBalances";

/**
 * Reads for the leave balance confirmation, all through the signed-in viewer's own client (the database functions decide who may see what: active HR Admin of the
 * employee's company only). A failed read is `null` with a reason, never an empty or zero answer.
 */
export interface RpcClient {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;
}

const isDate = (d: unknown): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);

export interface FactsRead { facts: LeaveBalanceFacts | null; error: string | null }

export async function readLeaveBalanceFacts(client: RpcClient, employeeId: string, confirmedThrough?: string | null): Promise<FactsRead> {
  try {
    const { data, error } = await client.rpc("hr_leave_balance_facts", { p_employee_id: employeeId, p_confirmed_through: isDate(confirmedThrough) ? confirmedThrough : null });
    if (error || !data || typeof data !== "object") return { facts: null, error: "Could not load the leave balances." };
    const f = data as LeaveBalanceFacts;
    if (!f.employee || !f.annual || !f.recovery || !f.evidence_token) return { facts: null, error: "Could not load the leave balances." };
    return { facts: f, error: null };
  } catch {
    return { facts: null, error: "Could not load the leave balances." };
  }
}

export interface BalanceStatusRow {
  employee_id: string;
  company_id: string;
  annual_status: BalanceStatus;
  annual_reason: string | null;
  recovery_status: BalanceStatus;
  recovery_reason: string | null;
  annual_confirmed_through: string | null;
  recovery_confirmed_through: string | null;
  hire_date: string;
  country_code: string;
}

export interface StatusRead { byEmployee: Map<string, BalanceStatusRow> | null; error: string | null }

const STATUSES = new Set(["pending", "confirmed", "needs_review"]);

/** One row per eligible employee of the companies the viewer administers. `byEmployee` is null when the read failed or the shape was not understood. */
export async function readBalanceStatuses(client: RpcClient, companyId?: string | null): Promise<StatusRead> {
  try {
    const { data, error } = await client.rpc("hr_leave_balance_status", { p_company_id: companyId ?? null });
    if (error || !Array.isArray(data)) return { byEmployee: null, error: "Could not load the leave balance status." };
    const m = new Map<string, BalanceStatusRow>();
    for (const r of data as BalanceStatusRow[]) {
      if (!r || typeof r.employee_id !== "string" || !STATUSES.has(r.annual_status) || !STATUSES.has(r.recovery_status)) return { byEmployee: null, error: "Could not load the leave balance status." };
      m.set(r.employee_id, r);
    }
    return { byEmployee: m, error: null };
  } catch {
    return { byEmployee: null, error: "Could not load the leave balance status." };
  }
}

export const rowOverall = (r: BalanceStatusRow): OverallBalanceStatus => overallBalanceStatus(r.annual_status, r.recovery_status);

export interface AutomationRead { jobs: AutomationJobStatus[] | null; error: string | null }

export async function readAutomationStatus(client: RpcClient): Promise<AutomationRead> {
  try {
    const { data, error } = await client.rpc("hr_leave_automation_status");
    const jobs = error ? null : parseAutomationStatus(data);
    return jobs ? { jobs, error: null } : { jobs: null, error: "Could not load the automation status." };
  } catch {
    return { jobs: null, error: "Could not load the automation status." };
  }
}

/** Employee ids whose combined status matches the filter, from a status read. */
export function idsWithStatus(rows: ReadonlyMap<string, BalanceStatusRow>, wanted: OverallBalanceStatus): string[] {
  return [...rows.values()].filter((r) => rowOverall(r) === wanted).map((r) => r.employee_id);
}
