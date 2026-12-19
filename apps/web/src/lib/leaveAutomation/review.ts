import "server-only";
import { createHash } from "node:crypto";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { JobKey } from "@/lib/cron/automationJob";
import { loadAndPlan } from "@/lib/cron/annualAccrualLoad";
import { loadExpiryPlan } from "@/lib/cron/compExpiryLoad";
import type { AnnualPlan } from "@/lib/cron/annualAccrualPlanner";
import type { ExpiryPlan } from "@/lib/cron/compExpiryPlanner";

/**
 * The owner's private review of one job: the SAME loader and the SAME planner the scheduled run and ?mode=preview use (lib/cron/annualAccrualLoad.ts + annualAccrualPlanner.ts,
 * compExpiryLoad.ts + compExpiryPlanner.ts), never a second calculation. It returns AGGREGATE counts only: no names, no employee ids, no links. The owner reviews the size of the
 * effect; the people stay with authorised HR on the existing Employees screens. Runs on the server with the service client; nothing here is ever sent to the browser except the
 * aggregate result. Reading never writes.
 *
 * effectHash is a stable hash of everything material the planner decided (who would post what, who is held and why, who is blocked). The enable action recomputes it at the moment
 * of enabling and refuses ("review again") when it differs from the one the owner reviewed.
 */
export interface HeldGroup {
  code: string;
  text: string;
  count: number;
}
export interface LeaveAutomationReview {
  job: JobKey;
  /** The business date the review was computed for (UTC calendar date of the request, only a label). */
  asOf: string;
  wouldPost: { people: number; days: number };
  held: HeldGroup[];
  heldTotal: number;
  /** Anomalies that block enabling: held for a reason other than "not confirmed yet", blocked entitlements, countries without a policy, and people outside the scope whose credits a run would otherwise expire. */
  needsAttention: number;
  /** Recovery only: undated credits are never expired (excluded, never dated by the system). */
  excludedUndatedDays: number;
  /** Recovery only: people who are no longer active (or have not started, or were deleted) whose credits a run would otherwise expire: held, shown, never posted, in every confirmation state. */
  outsideScope: { people: number; lots: number; days: number; heldForReview: number };
  effectHash: string;
}
export type ReviewResult = { ok: true; review: LeaveAutomationReview } | { ok: false; error: string };

const HELD_TEXT: Record<string, string> = {
  confirmation_pending: "have not had their balance confirmed by HR yet",
  ambiguous_placement: "have a Recovery credit whose history HR needs to look at",
  opening_balance_unconfirmed: "have an opening balance that HR has not confirmed",
  untagged_adjustment: "have a manual adjustment that HR has not confirmed",
  orphan_reversal: "have a reversal whose original entry cannot be found",
  no_baseline_existing_employee: "have no recorded history, so HR needs to confirm their starting balance",
  confirmation_needs_review: "have a confirmed balance that still needs HR to resolve a question",
  reversal_of_covered_grant: "have a confirmed grant that was reversed afterwards",
  amount_exceeds_single_posting: "would need more than one month of leave added at once, so HR needs to confirm their balance",
  entitlement_blocked: "have an entitlement that cannot be worked out from their contract history",
  country_without_policy: "work in a country with no active leave policy",
};
const text = (code: string) => HELD_TEXT[code] ?? "need HR to look at their record";
const round2 = (n: number) => Math.round(n * 100) / 100;
const hash = (parts: unknown) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

function group(people: Array<{ code: string; employeeId: string }>): HeldGroup[] {
  const byCode = new Map<string, Set<string>>();
  for (const p of people) {
    const set = byCode.get(p.code) ?? new Set<string>();
    set.add(p.employeeId);
    byCode.set(p.code, set);
  }
  return [...byCode].sort(([a], [b]) => (a < b ? -1 : 1)).map(([code, set]) => ({ code, text: text(code), count: set.size }));
}

/** Pure: turns an Annual plan into the aggregate review. Exported for tests. */
export function reviewFromAnnualPlan(plan: AnnualPlan, policyGapCount: number, asOf: string): LeaveAutomationReview {
  const held = group([...plan.held.map((h) => ({ code: h.reasonCode ?? "no_baseline_existing_employee", employeeId: h.employeeId })), ...plan.blocked.map((b) => ({ code: "entitlement_blocked", employeeId: b.employeeId }))]);
  const people = new Set(plan.postings.map((p) => p.employeeId));
  const needsAttention = held.filter((g) => g.code !== "confirmation_pending").reduce((a, g) => a + g.count, 0) + policyGapCount;
  const material = {
    asOf,
    postings: plan.postings.map((p) => [p.employeeId, p.leaveTypeCode, p.amountDays, p.txnDate, p.confirmationId]).sort(),
    held: plan.held.map((h) => [h.employeeId, h.leaveTypeCode, h.reasonCode]).sort(),
    blocked: plan.blocked.map((b) => [b.employeeId, b.leaveTypeCode]).sort(),
    policyGapCount,
  };
  return {
    job: "leave_accrual",
    asOf,
    wouldPost: { people: people.size, days: round2(plan.postings.reduce((a, p) => a + p.amountDays, 0)) },
    held,
    heldTotal: held.reduce((a, g) => a + g.count, 0),
    needsAttention,
    excludedUndatedDays: 0,
    outsideScope: { people: 0, lots: 0, days: 0, heldForReview: 0 },
    effectHash: hash(material),
  };
}

/** Pure: turns a Recovery expiry plan into the aggregate review. Exported for tests. */
export function reviewFromExpiryPlan(plan: ExpiryPlan, asOf: string): LeaveAutomationReview {
  const held = group(plan.held.map((h) => ({ code: h.reasonCode ?? "ambiguous_placement", employeeId: h.employeeId })));
  const people = new Set(plan.postings.map((p) => p.employeeId));
  const material = {
    asOf,
    postings: plan.postings.map((p) => [p.employeeId, p.earnedEntryId, p.days, p.txnDate]).sort(),
    held: plan.held.map((h) => [h.employeeId, h.earnedEntryId, h.reasonCode, h.remaining]).sort(),
    undated: plan.undatedDays,
    outside: plan.outsideScope,
  };
  return {
    job: "comp_day_expiry",
    asOf,
    wouldPost: { people: people.size, days: round2(plan.postings.reduce((a, p) => a + p.days, 0)) },
    held,
    heldTotal: held.reduce((a, g) => a + g.count, 0),
    needsAttention: held.filter((g) => g.code !== "confirmation_pending").reduce((a, g) => a + g.count, 0) + plan.outsideScope.people,
    excludedUndatedDays: round2(plan.undatedDays),
    outsideScope: plan.outsideScope,
    effectHash: hash(material),
  };
}

/** Builds the review with the shared loaders. A failed or truncated read is an error (could not load), never an empty review. */
export async function buildLeaveAutomationReview(job: JobKey, admin: ReturnType<typeof createAdminClient>, now: Date = new Date()): Promise<ReviewResult> {
  const asOf = now.toISOString().slice(0, 10);
  try {
    if (job === "leave_accrual") {
      const loaded = await loadAndPlan(admin, now);
      if (!loaded.ok) return { ok: false, error: loaded.error };
      return { ok: true, review: reviewFromAnnualPlan(loaded.plan, loaded.policyGaps.length, asOf) };
    }
    const loaded = await loadExpiryPlan(admin, now);
    if (!loaded.ok) return { ok: false, error: loaded.error };
    return { ok: true, review: reviewFromExpiryPlan(loaded.plan, asOf) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "the review could not be computed" };
  }
}
