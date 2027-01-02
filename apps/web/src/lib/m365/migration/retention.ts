// D10: what keeps the old Supabase originals, and the one report the 30-day mark produces. There is NO deletion, purge, bucket removal or scheduled job here: the result of day 30 is a report of
// eligibility for a SEPARATE owner decision. Pure functions over a small ledger.
// ONE process for the 30-day mark, used by the owner command here and mirrored exactly by the database function file_legacy_retention_report (row 134): the same facts, the same reasons, the same words.
// A missing count is never zero, simulated or fixture evidence is never live, evidence older than the latest recorded change does not count, and any later transition, hold or recovery restarts the clock.
export type RetentionLedger = { manifestHash: string; transitionVerifiedAt: string | null; cutoverAcceptedAt: string | null; /** the latest later transition, hold or recovery: the clock never starts before it */ lastChangeAt?: string | null };
/** `verifiedRows` is every row the verify run accounted for; `manifestRows` every row of the reviewed manifest: they must be equal. `evidenceLive` is true only for a run against the real target. */
export type Findings = { changed: number; unresolved: number; failed: number; recovery: number; holds: number; copiedNotTransitioned: number; verifiedRows: number; manifestRows: number; evidenceLive: boolean; evidenceAt: string | null;
  /** The phase the evidence came from: only "verify" counts. `evidenceManifest` is the fingerprint it names. `identitiesExact` is true only when every reviewed item has exactly one result bound to its own identity. */
  evidencePhase: string | null; evidenceManifest: string | null; identitiesExact: boolean };
const DAY = 86_400_000;
export const RETENTION_DAYS = 30;

/** The retention clock starts at the LATEST of the verified reference transition, the owner-accepted global write cutover and any later change. Null until the two required dates exist and are valid. */
export function retentionStart(l: RetentionLedger): Date | null {
  if (!l.transitionVerifiedAt || !l.cutoverAcceptedAt) return null;
  const all = [l.transitionVerifiedAt, l.cutoverAcceptedAt, ...(l.lastChangeAt ? [l.lastChangeAt] : [])].map((d) => Date.parse(d));
  if (all.some((t) => Number.isNaN(t))) return null;
  return new Date(Math.max(...all));
}
/** The earliest moment a review may even be held: the start plus 30 full days (30 x 24 hours). */
export const earliestReview = (start: Date): Date => new Date(start.getTime() + RETENTION_DAYS * DAY);

export type EligibilityReport = { eligibleForOwnerReview: boolean; retentionStart: string | null; earliestReview: string | null; daysRemaining: number | null; reasons: string[]; action: "none"; deletes: 0 };
/** A report ONLY. `action` is always "none" and `deletes` always 0: nothing here can remove an original, and eligibility is not a decision. `f` null means the findings were not supplied at all. */
export function eligibilityReport(l: RetentionLedger, f: Findings | null, now: Date): EligibilityReport {
  const reasons: string[] = [];
  const bad = (d: string | null | undefined) => !!d && Number.isNaN(Date.parse(d));
  if (!l.transitionVerifiedAt) reasons.push("reference_transition_not_verified");
  if (!l.cutoverAcceptedAt) reasons.push("write_cutover_not_accepted");
  if (bad(l.transitionVerifiedAt) || bad(l.cutoverAcceptedAt) || bad(l.lastChangeAt)) reasons.push("date_invalid");
  const start = retentionStart(l);
  const review = start ? earliestReview(start) : null;
  if (review && now.getTime() < review.getTime()) reasons.push("thirty_days_not_complete");
  const whole = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0;
  const complete = !!f && [f.changed, f.unresolved, f.failed, f.recovery, f.holds, f.copiedNotTransitioned, f.verifiedRows, f.manifestRows].every(whole);
  if (!complete || !f) reasons.push("findings_incomplete");
  else {
    if (f.verifiedRows !== f.manifestRows) reasons.push("totals_incomplete");
    if (f.changed) reasons.push("changed_items");
    if (f.unresolved) reasons.push("unresolved_items");
    if (f.failed) reasons.push("failed_items");
    if (f.recovery) reasons.push("recovery_in_progress");
    if (f.holds) reasons.push("held_items");
    if (f.copiedNotTransitioned) reasons.push("copied_not_transitioned");
    if (f.evidencePhase !== "verify" || f.identitiesExact !== true) reasons.push("evidence_not_verification");
    if (f.evidenceManifest !== l.manifestHash) reasons.push("evidence_wrong_manifest");
    if (f.evidenceLive !== true) reasons.push("evidence_not_live");
    const at = f.evidenceAt ? Date.parse(f.evidenceAt) : NaN;
    if (Number.isNaN(at) || at > now.getTime() + 5 * 60_000) reasons.push("evidence_date_invalid");
    else if (start && at < start.getTime()) reasons.push("evidence_stale");
  }
  return {
    eligibleForOwnerReview: reasons.length === 0, retentionStart: start?.toISOString() ?? null, earliestReview: review?.toISOString() ?? null,
    daysRemaining: review ? Math.max(0, Math.ceil((review.getTime() - now.getTime()) / DAY)) : null, reasons, action: "none", deletes: 0,
  };
}
