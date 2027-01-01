// D10: what keeps the old Supabase originals, and the one report the 30-day mark produces. There is NO deletion, purge, bucket removal or scheduled job here: the result of day 30 is a report of
// eligibility for a SEPARATE owner decision. Pure functions over a small ledger.
export type RetentionLedger = { manifestHash: string; transitionVerifiedAt: string | null; cutoverAcceptedAt: string | null };
export type Findings = { changed: number; unresolved: number; failed: number; recovery: number; holds: number; copiedNotTransitioned: number };
const DAY = 86_400_000;
export const RETENTION_DAYS = 30;

/** The retention clock starts at the LATER of the verified reference transition and the owner-accepted global write cutover. Null until both exist. */
export function retentionStart(l: RetentionLedger): Date | null {
  if (!l.transitionVerifiedAt || !l.cutoverAcceptedAt) return null;
  const a = Date.parse(l.transitionVerifiedAt), b = Date.parse(l.cutoverAcceptedAt);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return new Date(Math.max(a, b));
}
/** The earliest moment a review may even be held: the start plus 30 full days (30 x 24 hours). */
export const earliestReview = (start: Date): Date => new Date(start.getTime() + RETENTION_DAYS * DAY);

export type EligibilityReport = { eligibleForOwnerReview: boolean; retentionStart: string | null; earliestReview: string | null; daysRemaining: number | null; reasons: string[]; action: "none"; deletes: 0 };
/** A report ONLY. `action` is always "none" and `deletes` always 0: nothing here can remove an original, and eligibility is not a decision. */
export function eligibilityReport(l: RetentionLedger, f: Findings, now: Date): EligibilityReport {
  const reasons: string[] = [];
  const start = retentionStart(l);
  if (!l.transitionVerifiedAt) reasons.push("reference_transition_not_verified");
  if (!l.cutoverAcceptedAt) reasons.push("write_cutover_not_accepted");
  const review = start ? earliestReview(start) : null;
  if (review && now.getTime() < review.getTime()) reasons.push("thirty_days_not_complete");
  if (f.changed) reasons.push("changed_items");
  if (f.unresolved) reasons.push("unresolved_items");
  if (f.failed) reasons.push("failed_items");
  if (f.recovery) reasons.push("recovery_in_progress");
  if (f.holds) reasons.push("held_items");
  if (f.copiedNotTransitioned) reasons.push("copied_not_transitioned");
  return {
    eligibleForOwnerReview: reasons.length === 0, retentionStart: start?.toISOString() ?? null, earliestReview: review?.toISOString() ?? null,
    daysRemaining: review ? Math.max(0, Math.ceil((review.getTime() - now.getTime()) / DAY)) : null, reasons, action: "none", deletes: 0,
  };
}
