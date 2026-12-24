/**
 * HR Batch 1 round 2 (Q13): the in-app notice written when a CEO or CTO for all companies has their own ordinary leave processed at once.
 * One row per reader in the existing notifications table. A row that cannot be understood makes the whole answer `null` (the screen then
 * says it could not load); nothing is guessed.
 */
export const EXECUTIVE_LEAVE_NOTICE_TYPE = "leave_executive_self_processed";

export interface ExecutiveLeaveNotice {
  id: string;
  leaveRequestId: string;
  employeeName: string;
  leaveTypeCode: string;
  startDate: string;
  endDate: string;
  totalDays: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

export function parseExecutiveLeaveNotices(raw: unknown): ExecutiveLeaveNotice[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ExecutiveLeaveNotice[] = [];
  for (const item of raw) {
    if (!isObj(item) || !isObj(item.payload)) return null;
    const p = item.payload;
    const id = str(item.id);
    const leaveRequestId = str(p.leave_request_id);
    const employeeName = str(p.employee_name);
    const leaveTypeCode = str(p.leave_type_code);
    const startDate = str(p.start_date);
    const endDate = str(p.end_date);
    const totalDays = typeof p.total_days === "number" ? p.total_days : typeof p.total_days === "string" && p.total_days.trim() !== "" ? Number(p.total_days) : NaN;
    if (!id || !leaveRequestId || !employeeName || !leaveTypeCode || !startDate || !endDate || !Number.isFinite(totalDays)) return null;
    out.push({ id, leaveRequestId, employeeName, leaveTypeCode, startDate, endDate, totalDays });
  }
  return out;
}
