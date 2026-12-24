/**
 * HR Batch 1: what the Recovery Leave limit says about a request before it is sent (recovery_limit_preview). The limit itself and the count of days come
 * from the database; nothing is worked out here.
 */
export interface RecoveryLimitNotice {
  recoveryDays: number;
  usualLimit: number;
  joinedToAnnual: boolean;
  message: string;
}

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/**
 * `null` = within the limit, or already covered by an approved exception (nothing to say). A notice = an exception is needed to send this request.
 * `undefined` = the answer could not be understood: the form says the limit could not be checked, never that the request is within it.
 */
export function parseRecoveryLimitCheck(raw: unknown): RecoveryLimitNotice | null | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.over_limit !== "boolean") return undefined;
  const needed = typeof r.exception_needed === "boolean" ? r.exception_needed : r.over_limit;
  if (!needed) return null;
  const recoveryDays = num(r.recovery_days);
  const usualLimit = num(r.usual_limit);
  if (recoveryDays === null || usualLimit === null || typeof r.joined_to_annual !== "boolean") return undefined;
  const how = r.joined_to_annual ? "joined to Annual Leave" : "on its own";
  return {
    recoveryDays, usualLimit, joinedToAnnual: r.joined_to_annual,
    message: `This break would include ${days(recoveryDays)} of Recovery Leave ${how}. The usual limit is ${days(usualLimit)}.`,
  };
}
