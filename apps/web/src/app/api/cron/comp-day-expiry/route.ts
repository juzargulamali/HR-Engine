import { NextResponse } from "next/server";
import { getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { parseCronMode } from "@/lib/cron/mode";
import { fetchAllRows, DEFAULT_PAGE_SIZE } from "@/lib/cron/paging";
import { companyCounts, emptyCounts, postRows, readJobSwitch, recordRun, sanitizeReason, type RpcClient } from "@/lib/cron/automationJob";
import { planCompDayExpiry, type ExpiryEmployee, type ExpiryLedgerRow, type ExpiryPlan } from "@/lib/cron/compExpiryPlanner";

const pageSize = DEFAULT_PAGE_SIZE;
const JOB = "comp_day_expiry" as const;

/**
 * Daily Recovery Leave (comp-day) expiry sweep (docs/05-automation-rules.md §5.1). Re-derives expiry from the FULL ledger history every run through the shared
 * replay (computeCompDayExpiry / explainCompDayExpiry in packages/domain) rather than tracking "have I swept this entry" state: a run's own 'expired' postings become
 * part of the next run's consumption pool, so re-running naturally posts nothing further for a credit already fully accounted for.
 *
 * ?mode=preview (legacy alias ?mode=preflight) is read-only and built by the same planner (lib/cron/compExpiryPlanner.ts) as the real run: what would expire (partial or whole), what is held for review
 * and how many undated days are untouched. A real run first asks the database switch automation_job_enabled('comp_day_expiry') (off by default): disabled => 200
 * {status:"disabled"} with the preview body and no writes; unreadable => 500, no writes. When on it posts through comp_expiry_post_batch (per-employee lock, re-verified
 * with the SQL replay at write time: stale rows are skipped, the next run recomputes) and records the run with automation_record_run (aggregate counts per company).
 * Incomplete country data or any incomplete read returns 500 with nothing posted. Never creates, approves or credits Recovery days.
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

  let switchState: "enabled" | "disabled" = "enabled";
  if (!isPreview) {
    const sw = await readJobSwitch(rpcClient, JOB);
    if (sw.state === "unreadable") return NextResponse.json({ status: "failed", error: sw.error }, { status: 500 });
    switchState = sw.state;
  }
  const fail = async (error: string) => {
    if (!isPreview && switchState === "enabled") await recordRun(rpcClient, JOB, "failed", error, {});
    return NextResponse.json({ error }, { status: 500 });
  };

  // Paged, stable-ordered, exact-count reads (a capped read would drop employees or hide earned/redeemed rows and mis-compute expiry). Both fail closed.
  const employeesRead = await fetchAllRows<ExpiryEmployee>(
    "employee countries",
    (from, to) => admin.from("employees").select("id, company_id, country_code", { count: "exact" }).order("id").range(from, to),
    pageSize,
  );
  if (employeesRead.error !== null) return fail(employeesRead.error);
  const ledgerRead = await fetchAllRows<ExpiryLedgerRow>(
    "the Recovery Leave ledger",
    (from, to) => admin.from("comp_day_ledger").select("id, employee_id, entry_type, days, txn_date, expiry_date, reference_id, reversal_of_id, created_at", { count: "exact" }).order("id").range(from, to),
    pageSize,
  );
  if (ledgerRead.error !== null) return fail(ledgerRead.error);

  const plan = planCompDayExpiry({ now, employees: employeesRead.data, entries: ledgerRead.data });
  if (plan.incompleteRead) return fail(plan.incompleteRead);

  // Used only for the response payload's `ranAt` — approximate, never a per-employee calculation input.
  const ranAt = getBusinessDateString(resolveCountryTimeZone(null), now);
  const previewBody = {
    ranAt,
    employeesSwept: plan.employeesSwept,
    wouldPost: plan.postings.length,
    wouldExpireDays: Math.round(plan.postings.reduce((a, p) => a + p.days, 0) * 100) / 100,
    skipped: plan.skipped,
    undatedDaysNeverExpire: plan.undatedDays,
    heldForReview: plan.held,
    postings: plan.postings.map((p) => ({ employeeId: p.employeeId, companyId: p.companyId, creditId: p.earnedEntryId, days: p.days, expiryDate: p.expiryDate, creditSize: p.creditSize, partial: p.partial, txnDate: p.txnDate })),
  };
  if (isPreview) return NextResponse.json({ mode: modeParam, ...previewBody });
  if (switchState === "disabled") {
    console.info(`[comp-day-expiry] switch is OFF: nothing posted (a run would expire ${plan.postings.length} credit(s))`);
    return NextResponse.json({ status: "disabled", mode: "run", message: "The comp_day_expiry automation switch is off: nothing was posted. This is what a run would do.", entriesPosted: 0, ...previewBody });
  }

  const runId = crypto.randomUUID();
  const { posted, failures } = await postRows(rpcClient, "comp_expiry_post_batch", runId, plan.postings, (p) => ({
    employee_id: p.employeeId,
    credit_id: p.earnedEntryId,
    reference_id: p.earnedEntryId,
    entry_type: "expired",
    reference_type: "comp_day_expiry_sweep",
    days: p.days,
    as_of_date: p.txnDate,
    txn_date: p.txnDate,
    expiry_date: p.expiryDate,
    idempotency_key: p.idempotencyKey,
    expected_country: p.expectedCountry,
  }));
  const counts = emptyCounts();
  for (const r of posted) {
    counts[r.outcome] += 1;
    if (r.outcome === "refused") failures.push(`A posting was refused: ${sanitizeReason(r.reason) ?? "no reason given"}`);
  }
  const failed = failures.length > 0;
  const recordError = await recordRun(rpcClient, JOB, failed ? (counts.posted > 0 ? "partial" : "failed") : "success", failed ? failures[0]! : null, {
    ...companyCounts(posted, (p) => p.companyId, { held: plan.held }),
    skipped: plan.skipped,
  });
  if (recordError) failures.push(recordError);

  console.info(`[comp-day-expiry] run ${runId} ${failures.length > 0 ? "FAILED" : "completed"}: posted=${counts.posted} duplicate=${counts.duplicate} stale=${counts.stale} refused=${counts.refused} held=${plan.held.length}`);
  // A non-2xx status is what makes a real failure visible to Vercel Cron's own monitoring/alerting.
  return NextResponse.json(
    { status: failures.length > 0 ? "failed" : "completed", mode: "run", runId, ranAt, employeesSwept: plan.employeesSwept, entriesPosted: counts.posted, duplicates: counts.duplicate, stale: counts.stale, staleReasons: staleReasons(posted), refused: counts.refused, skipped: plan.skipped, heldForReview: plan.held, failures, ...(failures.length > 0 ? { error: failures[0] } : {}) },
    { status: failures.length > 0 ? 500 : 200 },
  );
}

/** Stale rows by (id-free) reason: normal after a concurrent change, NEVER retried in this run (the next run recomputes), always counted and reported. */
function staleReasons(posted: ReadonlyArray<{ outcome: string; reason: string | null }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of posted) {
    if (r.outcome !== "stale") continue;
    const key = sanitizeReason(r.reason) ?? "no reason given";
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

export type { ExpiryPlan };
