/**
 * HR Batch 1 round 2: what part of a person's Recovery Leave can be used by a leave request now, and what is waiting for HR
 * (recovery_credit_summary). A credit HR has put on hold, and a credit with no date recorded, is not used and does not expire until HR has
 * reviewed it. Every figure comes from the database; nothing is worked out here.
 */
export interface RecoveryUsable {
  /** What a booking can use now. */
  usable: number;
  /** What a NEW request may ask for: `usable` less the Recovery Leave requests already waiting for a decision. */
  usableForNewRequest: number;
  onHold: number;
  undated: number;
  /** onHold + undated. */
  waitingForHr: number;
}

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
export const dayCount = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** `null` = the answer could not be understood: the screen says it could not load, never that nothing is waiting. */
export function parseRecoveryUsable(raw: unknown): RecoveryUsable | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const usable = num(r.usable), onHold = num(r.on_hold), undated = num(r.undated), waitingForHr = num(r.waiting_for_hr);
  if (usable === null || onHold === null || undated === null || waitingForHr === null) return null;
  return { usable, usableForNewRequest: num(r.usable_for_new_request) ?? usable, onHold, undated, waitingForHr };
}

/** What is waiting for HR, in words ("2 days on hold and 1.5 days with no date recorded"). Empty when nothing is. */
export function waitingParts(u: Pick<RecoveryUsable, "onHold" | "undated">): string {
  const parts = [u.onHold > 0 ? `${dayCount(u.onHold)} on hold` : null, u.undated > 0 ? `${dayCount(u.undated)} with no date recorded` : null].filter(Boolean);
  return parts.join(" and ");
}

/**
 * The line shown on the leave form for a Recovery Leave request when some of the person's days are waiting for HR. `blocked` = this request
 * asks for more than can be used now, so it cannot be sent (the database refuses it with the same reason). `null` = nothing is waiting.
 */
export function recoveryUsableNotice(u: RecoveryUsable, chargeDays: number | null): { text: string; blocked: boolean } | null {
  if (u.waitingForHr <= 0) return null;
  const blocked = chargeDays !== null && chargeDays > u.usableForNewRequest;
  const base = `You can use ${dayCount(u.usableForNewRequest)} of Recovery Leave for a new request now. ${waitingParts(u)} ${u.waitingForHr === 1 && !(u.onHold > 0 && u.undated > 0) ? "is" : "are"} waiting for HR to review and cannot be used until HR has reviewed them. They are not lost and will not expire while they wait.`;
  return {
    blocked,
    text: blocked
      ? `${base} This request needs ${dayCount(chargeDays!)}, so it cannot be sent yet. ${u.usableForNewRequest > 0 ? `Shorten it to ${dayCount(u.usableForNewRequest)} or fewer, or ask HR to review your credits.` : "Ask HR to review your credits, then send it again."}`
      : base,
  };
}
