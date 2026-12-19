import type { JobKey } from "@/lib/cron/automationJob";

/**
 * THE ONE adapter between the owner's leave-automation controls and the database functions (migration 20270124000200). If a function signature changes, this is the only
 * file to touch. Every call is made with the signed-in user's own client (auth.uid() is the real actor): there is no client-provided identity anywhere.
 * Answers are parsed strictly: anything that is not the documented shape is "could not read", never an empty or healthy-looking default.
 */
export interface DbClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
}

export const JOBS: readonly JobKey[] = ["leave_accrual", "comp_day_expiry"];
export type DbResult<T> = { ok: true; value: T } | { ok: false; kind: "denied" | "failed"; message: string };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The database refuses a non-owner with SQLSTATE 42501 / "Only the system owner may do this." Anything else is a failed read, not a denial. */
function classify(error: { message: string; code?: string }): { kind: "denied" | "failed"; message: string } {
  if (error.code === "42501" || /only the system owner/i.test(error.message)) return { kind: "denied", message: "Only the system owner may do this." };
  return { kind: "failed", message: error.message };
}

async function call<T>(client: DbClient, fn: string, args: Record<string, unknown> | undefined, parse: (data: unknown) => T | null): Promise<DbResult<T>> {
  let res;
  try {
    res = await client.rpc(fn, args);
  } catch (e) {
    return { ok: false, kind: "failed", message: e instanceof Error ? e.message : "the database did not answer" };
  }
  if (res.error) return { ok: false, ...classify(res.error) };
  const value = parse(res.data);
  if (value === null) return { ok: false, kind: "failed", message: `the answer from ${fn} was not in the expected shape` };
  return { ok: true, value };
}

/** leave_automation_is_operator(): false for anyone who is not the owner; never raises. An error is NOT "no": it is a failed read. */
export function isOperator(client: DbClient): Promise<DbResult<boolean>> {
  return call(client, "leave_automation_is_operator", undefined, (d) => (typeof d === "boolean" ? d : null));
}

export interface JobReadiness {
  enabled: boolean;
  stateVersion: number;
  ready: boolean;
  reasons: string[];
}
export interface Readiness {
  eligible: number;
  confirmedBoth: number;
  left: number;
  pendingAnnual: number;
  pendingRecovery: number;
  needsReview: number;
  companies: number | null;
  excluded: Array<{ reason: string; count: number }>;
  /** DISTINCT PEOPLE outside the scope (any state, a current Recovery confirmation included) that a run would otherwise post for; lots and days are the credits behind them. */
  postingOutsideReviewed: { annual: number; recovery: number; recoveryLots: number; recoveryDays: number; heldForReview: number };
  undatedDaysExcluded: number;
  anomalies: number;
  firstActivation: boolean;
  jobs: Record<JobKey, JobReadiness>;
  fingerprint: string;
}

function parseJobReadiness(v: unknown): JobReadiness | null {
  const o = obj(v);
  if (!o || typeof o.enabled !== "boolean" || num(o.state_version) === null || typeof o.ready !== "boolean") return null;
  return { enabled: o.enabled, stateVersion: o.state_version as number, ready: o.ready, reasons: Array.isArray(o.reasons) ? o.reasons.filter((r): r is string => typeof r === "string") : [] };
}

export function parseReadiness(data: unknown): Readiness | null {
  const o = obj(data);
  if (!o || typeof o.fingerprint !== "string" || !o.fingerprint) return null;
  const jobs = obj(o.jobs);
  const accrual = parseJobReadiness(jobs?.leave_accrual);
  const expiry = parseJobReadiness(jobs?.comp_day_expiry);
  const eligible = num(o.eligible);
  const confirmedBoth = num(o.confirmed_both);
  if (!accrual || !expiry || eligible === null || confirmedBoth === null) return null;
  const outside = obj(o.posting_outside_reviewed) ?? {};
  return {
    eligible,
    confirmedBoth,
    left: num(o.left) ?? Math.max(0, eligible - confirmedBoth),
    pendingAnnual: num(o.pending_annual) ?? 0,
    pendingRecovery: num(o.pending_recovery) ?? 0,
    needsReview: num(o.needs_review) ?? 0,
    companies: num(o.companies),
    excluded: Array.isArray(o.excluded) ? o.excluded.flatMap((e) => (obj(e) && typeof obj(e)!.reason === "string" && num(obj(e)!.count) !== null ? [{ reason: obj(e)!.reason as string, count: obj(e)!.count as number }] : [])) : [],
    postingOutsideReviewed: { annual: num(outside.annual) ?? 0, recovery: num(outside.recovery) ?? 0, recoveryLots: num(outside.recovery_lots) ?? 0, recoveryDays: num(outside.recovery_days) ?? 0, heldForReview: num(outside.held_for_review) ?? 0 },
    undatedDaysExcluded: num(o.intentionally_undated_days_excluded) ?? 0,
    anomalies: num(o.anomalies) ?? 0,
    firstActivation: o.first_activation === true,
    jobs: { leave_accrual: accrual, comp_day_expiry: expiry },
    fingerprint: o.fingerprint,
  };
}

/** leave_automation_readiness(): aggregate only. Called with the owner's own client (or the service client for the setup check). */
export function readReadiness(client: DbClient): Promise<DbResult<Readiness>> {
  return call(client, "leave_automation_readiness", undefined, parseReadiness);
}

export type JobRunState = "disabled" | "enabled_awaiting_first_run" | "last_ok" | "last_partial" | "last_failed" | "unknown";
const RUN_STATES = new Set<string>(["disabled", "enabled_awaiting_first_run", "last_ok", "last_partial", "last_failed", "unknown"]);
/** The result of the last recorded run, as the owner sees it: how many postings and how many holds. `null` (see parseRunCounts) means the stored result is missing or cannot be read: never shown as zero. */
export interface RunCounts {
  posted: number;
  /** Every hold counted ONCE: the route's own `held` (planner holds and the database's confirmation_pending / not_in_scope refusals are folded into it). Never held + unconfirmed. */
  held: number;
}
const OUTCOME_KEYS = ["posted", "duplicate", "stale", "refused", "held", "confirmation_pending", "not_in_scope", "unconfirmed"] as const;

/**
 * What a run record's `counts` holds. The two routes store `{ by_company: {...}, total: { posted, duplicate, stale, refused, held, unconfirmed }, skipped, ... }` (lib/cron/automationJob.ts
 * companyCounts); the owner's state function strips `by_company` and keeps the nested `total`. Older records hold the same fields flat. A nested `total` (even an empty one: a run with nothing
 * to do) is a genuine result; anything else that is not a recognisable set of counts is `null` ("Result not available"), never zeros.
 */
export function parseRunCounts(raw: unknown): RunCounts | null {
  const o = obj(raw);
  if (!o) return null;
  const read = (src: Record<string, unknown>, requireKnown: boolean): RunCounts | null => {
    let known = 0;
    for (const k of OUTCOME_KEYS) {
      if (src[k] === undefined) continue;
      if (num(src[k]) === null || (src[k] as number) < 0) return null;
      known += 1;
    }
    if (requireKnown && known === 0) return null;
    const n = (k: string) => (num(src[k]) ?? 0);
    return { posted: n("posted"), held: n("held") + n("confirmation_pending") + n("not_in_scope") };
  };
  if (o.total !== undefined) {
    const t = obj(o.total);
    return t ? read(t, false) : null;
  }
  if (o.by_company !== undefined) {
    const by = obj(o.by_company);
    if (!by) return null;
    let sum: RunCounts = { posted: 0, held: 0 };
    for (const c of Object.values(by)) {
      const one = obj(c);
      const r = one ? read(one, false) : null;
      if (!r) return null;
      sum = { posted: sum.posted + r.posted, held: sum.held + r.held };
    }
    return sum;
  }
  return read(o, true);
}

export interface OwnerJobState {
  job: JobKey;
  enabled: boolean;
  state: JobRunState;
  stateVersion: number;
  enabledAt: string | null;
  lastChange: { action: string; actorLabel: string | null; at: string } | null;
  lastRun: { status: string; reasonCode: string | null; at: string; counts: RunCounts | null } | null;
}

export function parseOwnerState(data: unknown): Record<JobKey, OwnerJobState> | null {
  const o = obj(data);
  if (!o || o.operator !== true || !Array.isArray(o.jobs)) return null;
  const out: Partial<Record<JobKey, OwnerJobState>> = {};
  for (const j of o.jobs) {
    const row = obj(j);
    if (!row || (row.job !== "leave_accrual" && row.job !== "comp_day_expiry")) continue;
    if (typeof row.enabled !== "boolean" || typeof row.state !== "string" || !RUN_STATES.has(row.state) || num(row.state_version) === null) return null;
    const change = obj(row.last_change);
    const run = obj(row.last_run);
    const counts = parseRunCounts(run?.counts);
    out[row.job] = {
      job: row.job,
      enabled: row.enabled,
      state: row.state as JobRunState,
      stateVersion: row.state_version as number,
      enabledAt: typeof row.enabled_at === "string" ? row.enabled_at : null,
      lastChange: change && typeof change.action === "string" && typeof change.at === "string" ? { action: change.action, actorLabel: typeof change.actor_label === "string" ? change.actor_label : null, at: change.at } : null,
      lastRun: run && typeof run.status === "string" && typeof run.at === "string" ? { status: run.status, reasonCode: typeof run.reason_code === "string" ? run.reason_code : null, at: run.at, counts } : null,
    };
  }
  return out.leave_accrual && out.comp_day_expiry ? (out as Record<JobKey, OwnerJobState>) : null;
}

/** owner_leave_automation_state(): per job, enabled, since whom/when, the last recorded run and the truthful state. */
export function readOwnerState(client: DbClient): Promise<DbResult<Record<JobKey, OwnerJobState>>> {
  return call(client, "owner_leave_automation_state", undefined, parseOwnerState);
}

export type SetResult =
  | { status: "enabled" | "paused" | "already_on" | "already_off"; job: JobKey; enabled: boolean; stateVersion: number; requestId: string; replayed: boolean }
  | { status: "review_again"; readiness: Readiness | null }
  | { status: "not_ready"; reasons: string[]; readiness: Readiness | null };

export function parseSetResult(data: unknown): SetResult | null {
  const o = obj(data);
  if (!o || typeof o.status !== "string") return null;
  if (o.status === "review_again") return { status: "review_again", readiness: parseReadiness(o.readiness) };
  if (o.status === "not_ready") return { status: "not_ready", reasons: Array.isArray(o.reasons) ? o.reasons.filter((r): r is string => typeof r === "string") : [], readiness: parseReadiness(o.readiness) };
  if (o.status === "enabled" || o.status === "paused" || o.status === "already_on" || o.status === "already_off") {
    if ((o.job !== "leave_accrual" && o.job !== "comp_day_expiry") || typeof o.enabled !== "boolean" || num(o.state_version) === null || typeof o.request_id !== "string") return null;
    return { status: o.status, job: o.job, enabled: o.enabled, stateVersion: o.state_version as number, requestId: o.request_id, replayed: o.replayed === true };
  }
  return null;
}

/** owner_leave_automation_set: pause needs no readiness (pass null/empty); enable needs the CURRENT state_version, fingerprint and a non-empty review hash. request_id is the idempotency key: one per click, reused on retry. */
export function setSwitch(client: DbClient, a: { job: JobKey; enable: boolean; stateVersion: number; readinessFingerprint: string | null; reviewHash: string | null; requestId: string }): Promise<DbResult<SetResult>> {
  return call(
    client,
    "owner_leave_automation_set",
    { p_job: a.job, p_enable: a.enable, p_state_version: a.stateVersion, p_readiness_fingerprint: a.readinessFingerprint, p_review_hash: a.reviewHash, p_request_id: a.requestId },
    parseSetResult,
  );
}

export type RecordReviewResult = { status: "recorded" } | { status: "review_again" };
export function parseRecordReview(data: unknown): RecordReviewResult | null {
  const o = obj(data);
  if (!o) return null;
  if (o.status === "recorded" && typeof o.review_id === "string" && o.review_id) return { status: "recorded" };
  if (o.status === "review_again") return { status: "review_again" };
  return null;
}

/**
 * leave_automation_record_review(p_actor, p_job, p_state_version, p_readiness_fingerprint, p_effect_hash): SERVICE ROLE ONLY. The database refuses to switch a job on unless it holds an unconsumed record
 * of a genuine review of exactly this state version, readiness fingerprint and effect hash by this owner, made today and within 30 minutes. `p_actor` is the owner's user id read from the VERIFIED session by the
 * caller (never from the browser). It is `review_again` when the state version or the fingerprint is no longer current; nothing is recorded then.
 */
export function recordReview(serviceClient: DbClient, a: { actorUserId: string; job: JobKey; stateVersion: number; readinessFingerprint: string; effectHash: string }): Promise<DbResult<RecordReviewResult>> {
  return call(
    serviceClient,
    "leave_automation_record_review",
    { p_actor: a.actorUserId, p_job: a.job, p_state_version: a.stateVersion, p_readiness_fingerprint: a.readinessFingerprint, p_effect_hash: a.effectHash },
    parseRecordReview,
  );
}

export type AuthoriseReviewResult = { status: "authorised" } | { status: "review_again" };
export function parseAuthoriseReview(data: unknown): AuthoriseReviewResult | null {
  const o = obj(data);
  if (!o) return null;
  if (o.status === "authorised" && typeof o.review_id === "string" && o.review_id) return { status: "authorised" };
  if (o.status === "review_again") return { status: "review_again" };
  return null;
}
/**
 * leave_automation_authorise_review(...): SERVICE ROLE ONLY. The final decision: called at the moment the owner presses Enable or Resume, after the server has recomputed the planned effect NOW and found it equal to the
 * reviewed one. The database refuses the owner's own enable unless a review was authorised within the last 2 minutes, so a stale review cannot be replayed by a direct call.
 */
export function authoriseReview(serviceClient: DbClient, a: { actorUserId: string; job: JobKey; stateVersion: number; readinessFingerprint: string; effectHash: string }): Promise<DbResult<AuthoriseReviewResult>> {
  return call(
    serviceClient,
    "leave_automation_authorise_review",
    { p_actor: a.actorUserId, p_job: a.job, p_state_version: a.stateVersion, p_readiness_fingerprint: a.readinessFingerprint, p_effect_hash: a.effectHash },
    parseAuthoriseReview,
  );
}
