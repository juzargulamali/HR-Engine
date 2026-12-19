import { chunk } from "@/lib/cron/batch";

/**
 * Gating, posting and bookkeeping shared by the two automation routes (Annual accrual, Recovery expiry). Everything goes through the service-role-only database
 * functions: the switch (automation_job_enabled), the posting RPCs that take the per-employee locks and re-verify at write time, and the run record. The route never
 * writes the ledger directly any more. Contract: scratchpad DESIGN.md sections 10 and 11.
 */
export type JobKey = "leave_accrual" | "comp_day_expiry";
export type RowOutcome = "posted" | "duplicate" | "stale" | "refused";
export interface RpcResult {
  data: unknown;
  error: { message: string } | null;
}
export interface RpcClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<RpcResult>;
}
/** The posting functions accept at most 200 rows per call (leave_accrual_post_batch / comp_expiry_post_batch raise above that). */
export const POST_BATCH_SIZE = 200;

/** Reads the owner's switch. `unreadable` means the route must stop with a 500 and write nothing (never assume on). */
export async function readJobSwitch(admin: RpcClient, job: JobKey): Promise<{ state: "enabled" | "disabled" } | { state: "unreadable"; error: string }> {
  let res: RpcResult;
  try {
    res = await admin.rpc("automation_job_enabled", { p_job: job });
  } catch (e) {
    return { state: "unreadable", error: `Could not read the ${job} automation switch: ${e instanceof Error ? e.message : "unknown error"}` };
  }
  if (res.error) return { state: "unreadable", error: `Could not read the ${job} automation switch: ${res.error.message}` };
  if (res.data === true) return { state: "enabled" };
  if (res.data === false) return { state: "disabled" };
  return { state: "unreadable", error: `Could not read the ${job} automation switch: the answer was not true or false` };
}

export interface BatchRowResult {
  outcome: RowOutcome;
  reason: string | null;
  /** Machine reason on a refused row (reason_code in the posting function's answer). `confirmation_pending` and `not_in_scope` are HOLDS, never failures. */
  reasonCode: string | null;
}
/** The database's two deliberate holds: the person has no current confirmation of that kind (`confirmation_pending`, the future-hire safeguard), or is outside the scope at write time (`not_in_scope`: left, deleted or not started). Each is counted as held, once, and never fails the run. */
export const HOLD_REASON_CODES: ReadonlySet<string> = new Set(["confirmation_pending", "not_in_scope"]);
export const isHoldRefusal = (r: { outcome: RowOutcome; reasonCode?: string | null }) => r.outcome === "refused" && typeof r.reasonCode === "string" && HOLD_REASON_CODES.has(r.reasonCode);
const OUTCOMES = new Set<string>(["posted", "duplicate", "stale", "refused"]);

/** Accepts the posting function's answer as an array, or as an object holding the per-row array under results/rows/outcomes. Anything else is unreadable (a failure, never a guess). */
export function parseBatchResult(data: unknown, expectedRows: number): { ok: true; results: BatchRowResult[] } | { ok: false; error: string } {
  const list = Array.isArray(data) ? data : data && typeof data === "object" ? ((data as Record<string, unknown>).results ?? (data as Record<string, unknown>).rows ?? (data as Record<string, unknown>).outcomes) : undefined;
  if (!Array.isArray(list)) return { ok: false, error: "the posting function returned no per-row outcomes" };
  if (list.length !== expectedRows) return { ok: false, error: `the posting function returned ${list.length} outcome(s) for ${expectedRows} row(s)` };
  const results: BatchRowResult[] = [];
  for (const item of list) {
    const o = item && typeof item === "object" ? ((item as Record<string, unknown>).outcome ?? (item as Record<string, unknown>).status) : item;
    const reason = item && typeof item === "object" && typeof (item as Record<string, unknown>).reason === "string" ? ((item as Record<string, unknown>).reason as string) : null;
    if (typeof o !== "string" || !OUTCOMES.has(o)) return { ok: false, error: "the posting function returned an outcome that is not posted, duplicate, stale or refused" };
    const reasonCode = item && typeof item === "object" && typeof (item as Record<string, unknown>).reason_code === "string" ? ((item as Record<string, unknown>).reason_code as string) : null;
    results.push({ outcome: o as RowOutcome, reason, reasonCode });
  }
  return { ok: true, results };
}

export interface PostedRow<T> {
  row: T;
  outcome: RowOutcome;
  reason: string | null;
  reasonCode: string | null;
}
/** Posts rows through the batch RPC one chunk at a time. A failed chunk is recorded as failures and does not stop the other chunks (each row is idempotent, a retry is safe). */
export async function postRows<T>(admin: RpcClient, fn: "leave_accrual_post_batch" | "comp_expiry_post_batch", runId: string, rows: readonly T[], toWire: (row: T) => Record<string, unknown>): Promise<{ posted: PostedRow<T>[]; failures: string[] }> {
  const posted: PostedRow<T>[] = [];
  const failures: string[] = [];
  for (const batch of chunk(rows, POST_BATCH_SIZE)) {
    let res: RpcResult;
    try {
      res = await admin.rpc(fn, { p_run_id: runId, p_rows: batch.map(toWire) });
    } catch (e) {
      failures.push(e instanceof Error ? e.message : "the posting call failed");
      continue;
    }
    if (res.error) {
      failures.push(res.error.message);
      continue;
    }
    const parsed = parseBatchResult(res.data, batch.length);
    if (!parsed.ok) {
      failures.push(parsed.error);
      continue;
    }
    parsed.results.forEach((r, i) => posted.push({ row: batch[i]!, outcome: r.outcome, reason: r.reason, reasonCode: r.reasonCode }));
  }
  return { posted, failures };
}

export interface OutcomeCounts {
  posted: number;
  duplicate: number;
  stale: number;
  refused: number;
  /** Rows the posting function refused as a deliberate HOLD (confirmation_pending or not_in_scope): not counted in `refused`, never a failure, counted once. */
  held: number;
}
export const emptyCounts = (): OutcomeCounts => ({ posted: 0, duplicate: 0, stale: 0, refused: 0, held: 0 });
/** Tallies posting outcomes: a confirmation_pending or not_in_scope refusal is a hold; any other refusal is returned as a failure message. */
export function tallyOutcomes<T>(posted: readonly PostedRow<T>[], failures: string[]): OutcomeCounts {
  const counts = emptyCounts();
  for (const r of posted) {
    if (isHoldRefusal(r)) {
      counts.held += 1;
      continue;
    }
    counts[r.outcome] += 1;
    if (r.outcome === "refused") failures.push(`A posting was refused: ${sanitizeReason(r.reason) ?? "no reason given"}`);
  }
  return counts;
}

/** Aggregate-only counts per company for the run record (hr_leave_automation_status reads counts.by_company and shows an HR Admin only their own companies). Keys are company ids, values are numbers: no employee ids, names, secrets or free text. */
export function companyCounts<T>(
  results: readonly PostedRow<T>[],
  companyOf: (row: T) => string | null | undefined,
  extra: { held?: Array<{ companyId?: string | null }>; unconfirmed?: Array<{ companyId?: string | null }> } = {},
): { by_company: Record<string, Record<string, number>>; total: Record<string, number> } {
  const companies: Record<string, Record<string, number>> = {};
  const bump = (company: string | null | undefined, field: string) => {
    const k = company ?? "unknown";
    const c = (companies[k] ??= {});
    c[field] = (c[field] ?? 0) + 1;
  };
  for (const r of results) bump(companyOf(r.row), isHoldRefusal(r) ? "held" : r.outcome);
  for (const h of extra.held ?? []) bump(h.companyId, "held");
  for (const u of extra.unconfirmed ?? []) bump(u.companyId, "unconfirmed");
  const total: Record<string, number> = {};
  for (const c of Object.values(companies)) for (const [f, n] of Object.entries(c)) total[f] = (total[f] ?? 0) + n;
  return { by_company: companies, total };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** HR sees the stored reason: keep it short and strip anything that identifies a person or another company (ids), and anything that looks like a key. */
export function sanitizeReason(text: string | null | undefined): string | null {
  if (!text) return null;
  return text.replace(UUID, "[id]").replace(/bearer\s+\S+/gi, "[removed]").replace(/eyJ[\w.\-]+/g, "[removed]").slice(0, 300);
}

/** Records the run. A failure to record is reported to the caller (the route then answers non-2xx); the ledger is never rolled back because of it (every row is idempotent). */
export async function recordRun(admin: RpcClient, job: JobKey, outcome: "success" | "partial" | "failed", reason: string | null, counts: Record<string, unknown>): Promise<string | null> {
  try {
    const res = await admin.rpc("automation_record_run", { p_job: job, p_outcome: outcome, p_reason: sanitizeReason(reason), p_counts: counts });
    return res.error ? `Could not record the ${job} run: ${res.error.message}` : null;
  } catch (e) {
    return `Could not record the ${job} run: ${e instanceof Error ? e.message : "unknown error"}`;
  }
}
