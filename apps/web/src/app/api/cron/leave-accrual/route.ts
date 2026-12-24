import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { parseCronMode } from "@/lib/cron/mode";
import { companyCounts, postRows, readJobSwitch, recordRun, sanitizeReason, tallyOutcomes, type RpcClient } from "@/lib/cron/automationJob";
import { type AnnualPlan } from "@/lib/cron/annualAccrualPlanner";
import { loadAndPlan, type PolicyGap } from "@/lib/cron/annualAccrualLoad";
import { classifyLedgerRows, type AnnualLeaveLedgerRow, type AmbiguousBaseline } from "@/lib/leaveLedger/classifyLedgerRows";

// Re-exported for this route's own test file and any other existing
// importer — the classification logic itself lives in
// lib/leaveLedger/classifyLedgerRows.ts, shared with the Poland termination
// true-up (lib/actions/polandTermination.ts), so both stay byte-for-byte
// consistent rather than drifting as two copies.
export { classifyLedgerRows, type AnnualLeaveLedgerRow, type AmbiguousBaseline };

const JOB = "leave_accrual" as const;

/**
 * Monthly leave accrual run (docs/05-automation-rules.md §5.1).
 *
 * 'monthly_accrual' posts a fixed number of days per run, respecting
 * min_service_days_to_accrue and capped at max_balance_days — unchanged.
 *
 * 'per_service_year' (UAE/Saudi) and 'annual_grant' (Poland) are
 * delta-based: each run computes the employee's cumulative Annual Leave
 * entitlement AS OF TODAY via computeAnnualLeaveEntitlementToDate (the
 * regional rules in packages/domain — for Poland, a flat 26-working-day/year
 * Enginious company benefit, calendar-month-prorated for a partial hire
 * year), compares it against an unambiguous inventory of every historical
 * Annual Leave grant ever posted for that employee/leave type — not just
 * this cron's own 'policy_run' entries, and never inferred from the net
 * balance, which deductions and reversals would make unreliable (see
 * classifyLedgerRows) — and posts only the positive difference. This
 * reproduces UAE's "2 days per completed month between 6-12 months, then 30
 * at each anniversary" naturally, as whatever the calculator's month-over-
 * month delta implies, without this cron needing its own
 * anniversary-detection logic. Only implemented for AE/SA/PL
 * specifically (the three countries this rule set targets) — any other
 * country using these accrual methods is skipped with a review flag rather
 * than guessing a formula for it.
 *
 * If an employee/leave-type's historical baseline can't be determined
 * unambiguously (an 'adjustment' row exists that isn't tagged
 * 'opening_balance' — e.g. a legacy opening-balance grant recorded before
 * that tag existed, or any other unclassified manual correction), that key
 * is skipped entirely and reported rather than guessed. Existing balances
 * are never rewritten by this cron either way.
 *
 * Call with ?mode=preview (legacy alias ?mode=preflight) to run the full
 * computation read-only: nothing is written, and the response reports what
 * would post, what is held and why, what is blocked, and which accounts are
 * still unconfirmed. The preview and the real run use ONE planner
 * (lib/cron/annualAccrualPlanner.ts), so the preview is exactly the logic
 * the real run applies.
 *
 * A real run (no mode) first asks the database switch automation_job_enabled
 * ('leave_accrual', off by default): disabled => 200 {status:"disabled"} answered BEFORE any employee,
 * policy or ledger read (no planning, no writes, no run record; the preview is the way to see what a run would do); an unreadable switch => 500, no writes. When
 * on, rows are posted through leave_accrual_post_batch (per-employee locks,
 * re-verified at write time: stale rows are skipped and recomputed next run)
 * and the outcome is recorded with automation_record_run (aggregate counts per
 * company only). An employee with a current HR confirmation is owed only the
 * entitlement earned after the confirmed date, never a top-up to lifetime.
 *
 * Idempotent per calendar month: an employee/leave-type pair that already
 * has a 'policy_run' accrual posted this month is skipped, so a retried or
 * manually re-triggered run this same month can't double-pay. That
 * app-level check alone can't stop two overlapping invocations (a Vercel
 * Cron retry racing the original request) from both passing it before
 * either has inserted — idempotency_key (unique in the database) is what
 * actually closes that race; the check above just avoids the redundant
 * work in the ordinary sequential case.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // An explicit but unsupported mode is refused BEFORE anything else (no switch read, no data read, no write): only an absent mode is the posting run.
  const parsedMode = parseCronMode(request.url);
  if (!parsedMode.ok) return NextResponse.json({ error: parsedMode.error }, { status: 400 });
  const modeParam = parsedMode.mode;
  const isPreview = modeParam !== "run";
  const admin = createAdminClient();
  const rpcClient = admin as unknown as RpcClient;
  const now = new Date();

  // The owner's switch is read FIRST in a real run: nothing else happens until it is known (an unreadable switch never defaults to on).
  let switchState: "enabled" | "disabled" = "enabled";
  if (!isPreview) {
    const sw = await readJobSwitch(rpcClient, JOB);
    if (sw.state === "unreadable") return NextResponse.json({ status: "failed", error: sw.error }, { status: 500 });
    switchState = sw.state;
    // OFF: answer here, cheaply. Nothing below runs for a disabled scheduled call: no employee, policy or ledger read, no planning, no posting, no run record.
    if (switchState === "disabled") {
      console.info("[leave-accrual] switch is OFF: nothing read, nothing posted");
      return NextResponse.json({ status: "disabled", mode: "run", message: "The leave_accrual automation switch is off: nothing was read or posted. Use ?mode=preview to see what a run would do.", entriesPosted: 0 });
    }
  }

  const loaded = await loadAndPlan(admin, now);
  if (!loaded.ok) {
    if (!isPreview && switchState === "enabled") await recordRun(rpcClient, JOB, "failed", loaded.error, {});
    return NextResponse.json({ error: loaded.error }, { status: 500 });
  }
  const { plan, ranAt, note, policyGaps, serviceReview } = loaded;
  const previewBody = {
    ranAt,
    ...(note ? { note } : {}),
    wouldPost: plan.postings.length,
    wouldPostDays: round2(plan.postings.reduce((a, p) => a + p.amountDays, 0)),
    skipped: plan.skipped,
    postings: plan.postings.map((p) => ({ employeeId: p.employeeId, companyId: p.companyId, leaveTypeCode: p.leaveTypeCode, amountDays: p.amountDays, txnDate: p.txnDate, confirmed: p.confirmationId !== null, entitlementToDate: p.entitlementToDate, entitlementCovered: p.entitlementCovered, grantsConsidered: p.grantsConsidered, netBalance: p.netBalance, maxBalanceDays: p.maxBalanceDays })),
    ambiguousBaselines: plan.held,
    held_for_hr_reconciliation: plan.held,
    blockedEntitlementConfig: plan.blocked,
    // Countries with active employees whose policy is missing or has no Annual row: REPORTED here, never read as "nothing due".
    policyGaps,
    // People recorded as on leave or suspended: nothing is posted for them by this run and they are not forgotten. HR reviews whether the period counts as service.
    serviceReviewPending: serviceReview,
    ...accountSummary(plan),
  };

  // Log who is held so HR can reconcile them; nothing is posted for these keys and nothing historical is rewritten.
  if (plan.held.length > 0) {
    console.warn(`[leave-accrual] held_for_hr_reconciliation: ${plan.held.length} employee/leave-type key(s) held out of automatic accrual`, plan.held.map((h) => `${h.employeeId}:${h.leaveTypeCode}:${h.reasonCode}`));
  }

  if (isPreview) return NextResponse.json({ mode: modeParam, ...previewBody });

  // Posting. Each row is re-verified inside the database under the employee's lock; a stale row is skipped (the next run recomputes it), a duplicate was already posted.
  const runId = crypto.randomUUID();
  const { posted, failures } = await postRows(rpcClient, "leave_accrual_post_batch", runId, plan.postings, (p) => ({
    employee_id: p.employeeId,
    leave_type_code: p.leaveTypeCode,
    txn_date: p.txnDate,
    entry_type: "accrual",
    reference_type: "policy_run",
    amount_days: p.amountDays,
    idempotency_key: p.idempotencyKey,
    expected_confirmation_id: p.confirmationId,
    expected_grants: p.grantsConsidered,
    expected_ledger_count: p.ledgerRowCount,
    max_balance_days: p.maxBalanceDays,
    entitlement_to_date: p.entitlementToDate,
    entitlement_covered: p.entitlementCovered,
    // Evidence the plan used: the posting function recomputes each under the employee's lock and answers `stale` on any difference (never a post on stale hire, country, FTE or policy evidence).
    expected_hire_date: p.expectedHireDate,
    expected_country: p.expectedCountry,
    expected_fte_signature: p.expectedFteSignature,
    expected_policy_version_id: p.expectedPolicyVersionId,
  }));
  const counts = tallyOutcomes(posted, failures);
  const failed = failures.length > 0;
  const unconfirmed = plan.accounts.filter((a) => !a.confirmed);
  const recordError = await recordRun(rpcClient, JOB, failed ? (counts.posted > 0 ? "partial" : "failed") : "success", failed ? failures[0]! : null, {
    ...companyCounts(posted, (p) => p.companyId, { held: plan.held, unconfirmed }),
    skipped: plan.skipped,
    blocked: plan.blocked.length,
    policy_gaps: policyGaps.length,
    service_review_on_leave: serviceReview.onLeave,
    service_review_suspended: serviceReview.suspended,
  });
  if (recordError) failures.push(recordError);

  console.info(`[leave-accrual] run ${runId} ${failures.length > 0 ? "FAILED" : "completed"}: posted=${counts.posted} duplicate=${counts.duplicate} stale=${counts.stale} refused=${counts.refused} held_by_database=${counts.held} held=${plan.held.length} unconfirmed=${unconfirmed.length} blocked=${plan.blocked.length}`);
  // A non-2xx status is what makes a real failure visible to Vercel Cron's own monitoring/alerting.
  return NextResponse.json(
    { status: failures.length > 0 ? "failed" : "completed", mode: "run", runId, ...previewBody, wouldPost: undefined, wouldPostDays: undefined, postings: undefined, entriesPosted: counts.posted, duplicates: counts.duplicate, stale: counts.stale, staleReasons: staleReasons(posted), refused: counts.refused, heldByDatabase: counts.held, failures, ...(failures.length > 0 ? { error: failures[0] } : {}) },
    { status: failures.length > 0 ? 500 : 200 },
  );
}

/** Stale rows by (id-free) reason: a stale row is normal after a concurrent change and is NEVER retried in this run (the next run recomputes it), but it is always counted and reported. */
function staleReasons(posted: ReadonlyArray<{ outcome: string; reason: string | null }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of posted) {
    if (r.outcome !== "stale") continue;
    const key = sanitizeReason(r.reason) ?? "no reason given";
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function accountSummary(plan: AnnualPlan) {
  const unconfirmed = plan.accounts.filter((a) => !a.confirmed);
  return {
    confirmedAccounts: plan.accounts.length - unconfirmed.length,
    unconfirmedAccounts: unconfirmed.length,
    // Everyone HR still has to confirm, with what this run does for them today: a valid unconfirmed history posts on the old safe path, everything else is held.
    unconfirmed: unconfirmed.map((a) => ({ employeeId: a.employeeId, companyId: a.companyId, leaveTypeCode: a.leaveTypeCode, outcome: a.outcome, ...(a.reasonCode ? { reasonCode: a.reasonCode } : {}) })),
    confirmed: plan.accounts.filter((a) => a.confirmed).map((a) => ({ employeeId: a.employeeId, companyId: a.companyId, leaveTypeCode: a.leaveTypeCode, confirmationId: a.confirmationId, outcome: a.outcome, ...(a.reasonCode ? { reasonCode: a.reasonCode } : {}) })),
  };
}


export type { PolicyGap };
