"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditEmployeeCore, computeConfirmationBasis, type FteFractionPeriod } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { readLeaveBalanceFacts, type RpcClient, readEntitlementException, type EntitlementClient, type EntitlementException } from "@/lib/hr/leaveBalanceData";
import { reviewRefusal } from "@/lib/hr/leaveBalanceReview";
import {
  annualPreview,
  breakdownProblem,
  cents,
  type ClassificationPart,
  type ClassificationPreview,
  DEDUCTION_STATEMENT,
  days as fmtDays,
  mapConfirmError,
  MAX_FIGURE,
  reasonNeeded,
  recoveryPreview,
  reviewedOfPart,
  reviewedPartMatches,
  reductionRefusal,
  RESULT_CHANGED_MESSAGE,
  BASIS_STALE_MESSAGE,
  REPLAY_CONFLICT_MESSAGE,
  PARTS_CHANGED_MESSAGE,
  type BreakdownRow,
  type KindPreview,
  type LeaveBalanceFacts,
  type LeaveBalancePreview,
  type ReviewedKind,
  type ReviewedSummary,
} from "@/lib/hr/leaveBalances";

/**
 * HR's "Confirm leave balances" actions. Every figure shown or saved comes from the database functions (hr_leave_balance_facts, hr_confirm_leave_balances,
 * hr_classify_recovery_credit) through the signed-in user's own session, so the database decides who may see and change what. The only thing computed here is the
 * Annual entitlement basis, by the shared domain calculator (computeConfirmationBasis), from the employee's own country, hire date and contract history read with the
 * same session: a figure sent by the form is never trusted for entitlement.
 *
 * QA pass (PR #131, DESIGN2 D1/D6): the entitlement numbers never reach the user-client confirm RPC. The PREVIEW computes the basis and asks the database to issue a
 * short-lived, single-use basis row (lbc_issue_entitlement_basis, service role only) with the ADMIN client, and only after the session user was verified as an HR Admin
 * of the employee's company; the browser keeps that basis id with the frozen preview, and the confirm RPC (user client) receives only {figure, mode, basis_id}.
 */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date the figures are through.");
const figure = z.number({ message: "Enter days as a number." }).min(0, "Days cannot be negative.").max(MAX_FIGURE, `Days must be between 0 and ${MAX_FIGURE}.`);
const reviewedPart = z.object({ days: z.number(), earned_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), lapsed: z.boolean() });
const row = z.object({
  /** What the preview showed for this part (effective dates, amount, lapse state). The save compares it with what the database derives under the lock. */
  reviewed: reviewedPart.nullish(),
  days: z.number().positive("Each row needs more than 0 days."),
  earned_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  note: z.string().trim().max(200).nullish(),
});
const annualSchema = z.object({ figure, mode: z.enum(["fresh_start", "imported_balance"]) });
const recoverySchema = z.object({ figure, breakdown: z.array(row).max(50).default([]), acknowledgeUnclassified: z.boolean().default(false) });

const previewSchema = z.object({
  employeeId: z.string().uuid(),
  confirmedThrough: date,
  annual: annualSchema.nullable(),
  recovery: recoverySchema.nullable(),
});
const reviewedKind = z.object({ difference: z.number(), resultingBalance: z.number(), entitlementCovered: z.number().nullish(), grantDue: z.number().nullish() });
const confirmSchema = previewSchema.extend({
  reason: z.string().trim().max(500, "The reason must be 500 characters or fewer.").optional(),
  evidenceToken: z.string().min(1, "Reload the balances before confirming.").max(200),
  idempotencyKey: z.string().min(8).max(100),
  understood: z.literal(true, { message: "Tick the box to confirm you have checked the figures." }),
  /** The basis the database issued for the preview HR reviewed (Annual only). */
  basisId: z.string().uuid().nullish(),
  /** What HR saw: the save refuses (and asks for a new preview) when the result it computes now is different. */
  reviewed: z.object({ annual: reviewedKind.nullable(), recovery: reviewedKind.nullable() }),
});
const classifyRow = row.extend({ acknowledge_lapsed: z.boolean().optional() });
const classifyPreviewSchema = z.object({
  employeeId: z.string().uuid(),
  creditId: z.string().uuid(),
  breakdown: z.array(row).min(1, "Add at least one row.").max(50),
});
const classifySchema = z.object({
  employeeId: z.string().uuid(),
  creditId: z.string().uuid(),
  breakdown: z.array(classifyRow).min(1, "Add at least one row.").max(50),
  reason: z.string().trim().min(1, "A reason is required.").max(500, "The reason must be 500 characters or fewer."),
  evidenceToken: z.string().min(1).max(200),
  idempotencyKey: z.string().min(8).max(100),
  /** What HR reviewed: the save refuses when the preview it computes now differs. */
  reviewed: z.object({ lapsingDays: z.number(), spendableAfter: z.number() }),
});

export interface ClassificationPreviewOutcome { error: string | null; preview: ClassificationPreview | null }
export interface FactsOutcome { error: string | null; facts: LeaveBalanceFacts | null }
export interface PreviewOutcome { error: string | null; preview: LeaveBalancePreview | null }
export interface ConfirmedKind { confirmation_id: string; kind: string; posted_delta: number; resulting_balance: number; ledger_entry_id: string | null; status: string; unclassified_days?: number }
export interface ConfirmResult { replayed: boolean; confirmed_through: string; annual: ConfirmedKind | null; recovery: ConfirmedKind | null }
export interface ConfirmOutcome { error: string | null; stale: boolean; result: ConfirmResult | null }
export interface ClassifyOutcome { error: string | null; stale: boolean; result: Record<string, unknown> | null }

type Failure = { error: string };
interface Prepared {
  userId: string;
  supabase: Awaited<ReturnType<typeof createClient>>;
  rpc: RpcClient;
  facts: LeaveBalanceFacts;
  employee: { id: string; company_id: string; hire_date: string; country_code: string };
  entitlement: EntitlementException | null;
}

const REVALIDATE = (id: string) => {
  revalidatePath(`/employees/${id}`);
  revalidatePath("/employees");
  revalidatePath("/leave");
  revalidatePath("/approvals");
};

/**
 * Session, employee read, HR Admin check of the employee's company, then (optionally) the early step, then the facts for the chosen date. Shared by every action here.
 * `early` runs after the person is verified and BEFORE the facts are read or any stale check: a retry of a call that already committed must be recognised first.
 */
function prepare(employeeId: string, confirmedThrough: string | null): Promise<Failure | Prepared>;
function prepare<E>(employeeId: string, confirmedThrough: string | null, early: (c: { userId: string; rpc: RpcClient }) => Promise<E | null>): Promise<Failure | { early: E } | Prepared>;
async function prepare<E>(employeeId: string, confirmedThrough: string | null, early?: (c: { userId: string; rpc: RpcClient }) => Promise<E | null>): Promise<Failure | { early: E } | Prepared> {
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  const supabase = await createClient();
  const { data: employee, error } = await supabase.from("employees").select("id, company_id, hire_date, country_code, employment_status, deleted_at").eq("id", employeeId).maybeSingle();
  if (error) return { error: "Could not load this employee. Nothing was saved. Try again." };
  if (!employee) return { error: "You cannot see this employee record." };
  if (!canEditEmployeeCore(session.grants, employee.company_id)) return { error: "Only an HR Admin of this employee's company can confirm leave balances." };
  const rpc = supabase as unknown as RpcClient;
  if (early) {
    const e = await early({ userId: session.userId, rpc });
    if (e !== null) return { early: e };
  }
  if (employee.deleted_at) return { error: "This employee record was removed. Restore it before confirming balances." };
  if (employee.employment_status === "terminated") return { error: "This person has left, so their balances are not confirmed here." };
  const read = await readLeaveBalanceFacts(rpc, employee.id, confirmedThrough);
  if (!read.facts) return { error: "Could not load the leave balances. Nothing was saved. Try again." };
  // A converted intern's Annual entitlement starts on the employment start date (row 110), not the date they first joined; an intern may have none.
  const entitled = await readEntitlementException(supabase as unknown as EntitlementClient, employee.id);
  if (entitled.error !== null) return { error: "Could not load this employee. Nothing was saved. Try again." };
  if (entitled.exception && entitled.exception.start > employee.hire_date) employee.hire_date = entitled.exception.start;
  return { userId: session.userId, supabase, rpc, facts: read.facts, employee, entitlement: entitled.exception };
}

type Replay = { replay: Record<string, unknown> } | { error: string };
/**
 * Asks the database whether THIS person already used this idempotency key for this employee (hr_replay_receipt, read-only). A committed call whose reply was lost is then answered
 * with the original receipt, before any balance or credit recheck that the commit itself changed. A key used for a different request is refused with words that send HR to the Leave card.
 * A receipt that cannot be read or understood is an error that says it is not known whether anything was saved: never "nothing saved".
 */
async function replayFirst(c: { rpc: RpcClient }, employeeId: string, kind: "confirm" | "classify", key: string, request: Record<string, unknown>): Promise<Replay | null> {
  const { data, error } = await c.rpc.rpc("hr_replay_receipt", { p_employee_id: employeeId, p_kind: kind, p_idempotency_key: key, p_request: request });
  if (error) return { error: "Could not check whether this was already saved. Open the Leave card to check the balances before trying again." };
  if (data === null || data === undefined) return null;
  const r = data as { status?: unknown; result?: unknown };
  if (r.status === "conflict") return { error: REPLAY_CONFLICT_MESSAGE };
  if (r.status === "replay" && r.result && typeof r.result === "object") return { replay: { ...(r.result as Record<string, unknown>), replayed: true } };
  return { error: "Could not check whether this was already saved. Open the Leave card to check the balances before trying again." };
}

/** The Annual basis for the chosen date: contract history is read (Poland only) with the viewer's session; a failed read is an error, never "no history". */
async function annualBasis(p: Prepared, mode: "fresh_start" | "imported_balance", confirmedThrough: string): Promise<Failure | { basis: ReturnType<typeof computeConfirmationBasis> }> {
  let history: FteFractionPeriod[] | undefined;
  if (p.employee.country_code === "PL") {
    const { data, error } = await p.supabase.from("employment_contracts").select("start_date, fte_fraction").eq("employee_id", p.employee.id);
    if (error || !data) return { error: "Could not load the contract history that Poland's entitlement needs. Nothing was saved. Try again." };
    history = data.map((c) => ({ effectiveFrom: c.start_date, fteFraction: Number(c.fte_fraction) }));
  }
  // Nothing has been earned by an intern without a mandatory entitlement, or before a converted intern's employment start: the database calculates 0 and refuses any other figure.
  const none = p.entitlement !== null && (!p.entitlement.eligible || confirmedThrough < p.entitlement.start) && ["AE", "SA", "PL"].includes(p.employee.country_code);
  if (none) {
    return { basis: { ok: true, entitlementCovered: 0, grantDue: 0, basis: { calculator: "computeAnnualLeaveEntitlementToDate", countryCode: p.employee.country_code, hireDate: p.employee.hire_date, asOf: confirmedThrough, mode, fteHistoryPeriods: history?.length ?? 0 } } };
  }
  return { basis: computeConfirmationBasis({ countryCode: p.employee.country_code, hireDate: p.employee.hire_date, confirmedThrough, mode, fteFractionHistory: history }) };
}

/** Refuses what the form must never send: a future date, a date before hire, a past date that cannot be reconstructed, a fresh start that is not allowed. */
function dateProblem(facts: LeaveBalanceFacts, confirmedThrough: string, annual: boolean, recovery: boolean, mode: string | null): string | null {
  const today = facts.employee.local_today;
  if (confirmedThrough > today) return "The confirmation date cannot be in the future.";
  if (confirmedThrough < facts.employee.hire_date) return "The confirmation date cannot be before the hire date: nothing accrues before employment.";
  if (confirmedThrough < today) {
    if (annual && !facts.annual.reconstructable) return facts.annual.reconstruct_note ?? "That date cannot be rebuilt reliably from the ledger. Confirm the figure the person has today instead.";
    if (recovery && !facts.recovery.reconstructable) return facts.recovery.reconstruct_note ?? "That date cannot be rebuilt reliably from the ledger. Confirm the figure the person has today instead.";
  }
  if (annual && mode === "fresh_start" && !facts.annual.fresh_start_allowed) return "A fresh start is only possible for someone with no Annual Leave history, confirmed on the joining date. Confirm the figure the person has instead.";
  return null;
}

function recoveryProblem(r: z.infer<typeof recoverySchema>, facts: LeaveBalanceFacts): string | null {
  const increase = Math.round((r.figure - facts.recovery.spendable) * 100) / 100;
  if (increase < 0) {
    // Same rule as the database: one spendable credit must hold the whole reduction. The refusal only names an alternative that exists for that kind of credit.
    const spendable = facts.recovery.credits.filter((c) => c.remaining > 0 && !c.will_expire_at_next_run);
    return spendable.length === 1 && spendable[0]!.remaining + 0.004 >= -increase ? null : reductionRefusal(facts, -increase);
  }
  if (increase === 0) return null;
  if (r.acknowledgeUnclassified) return null;
  return breakdownProblem(r.breakdown as BreakdownRow[], increase, facts.employee.local_today);
}

/** A Recovery figure above the spendable balance with dated rows (not the "I have no dates" choice): the case that carries per-part dates. */
function hasDatedParts(r: z.infer<typeof recoverySchema>, facts: LeaveBalanceFacts): boolean {
  return !r.acknowledgeUnclassified && r.breakdown.length > 0 && Math.round((r.figure - facts.recovery.spendable) * 100) > 0;
}

function reviewedOf(p: KindPreview | null): ReviewedKind | null {
  return p ? { difference: p.difference, resultingBalance: p.resultingBalance, entitlementCovered: p.entitlementCovered, grantDue: p.grantDue ?? 0 } : null;
}
const same = (a: number | null | undefined, b: number | null | undefined) => (a ?? null) === null || (b ?? null) === null ? (a ?? null) === (b ?? null) : cents(a as number) === cents(b as number);
function reviewedMatches(a: ReviewedKind | null, b: ReviewedKind | null): boolean {
  if (!a || !b) return a === b;
  return same(a.difference, b.difference) && same(a.resultingBalance, b.resultingBalance) && same(a.entitlementCovered ?? null, b.entitlementCovered ?? null) && same(a.grantDue ?? 0, b.grantDue ?? 0);
}

/** The Annual figure the database could not work out for this date (it refuses such a date): never preview or save against an unknown. */
function annualUnknown(facts: LeaveBalanceFacts, annual: boolean): string | null {
  if (annual && (facts.annual.figure_as_of_date === null || facts.annual.figure_as_of_date === undefined)) {
    return `The Annual Leave earned through ${facts.confirmed_through} could not be worked out reliably, so it cannot be confirmed for that date.${facts.annual.reasons.length ? ` ${facts.annual.reasons[0]}` : " Try the figure the person has today instead."}`;
  }
  return null;
}

function buildPreview(
  facts: LeaveBalanceFacts,
  d: z.infer<typeof previewSchema>,
  annualBasisResult: ReturnType<typeof computeConfirmationBasis> | null,
  basis: { id: string; expiresAt: string } | null,
  parts: ClassificationPart[] | null = null,
): LeaveBalancePreview {
  const annual = d.annual && annualBasisResult ? annualPreview(facts, d.annual, annualBasisResult.ok ? { ok: true, entitlementCovered: annualBasisResult.entitlementCovered, grantDue: annualBasisResult.grantDue } : annualBasisResult) : null;
  const recovery = d.recovery ? recoveryPreview(facts, { figure: d.recovery.figure, breakdown: d.recovery.breakdown as BreakdownRow[], acknowledgeUnclassified: d.recovery.acknowledgeUnclassified }, parts) : null;
  const exceptions: string[] = [];
  if (d.annual) for (const r of facts.annual.reasons) exceptions.push(`Annual Leave: ${r}`);
  if (d.recovery) for (const r of facts.recovery.reasons) exceptions.push(`Recovery Leave: ${r}`);
  if (facts.annual.pending_request_days > 0 && d.annual) exceptions.push(`${facts.annual.pending_request_days} Annual day${facts.annual.pending_request_days === 1 ? "" : "s"} of pending requests are not counted: they are not reserved or deducted yet.`);
  const why = reasonNeeded(facts, annual, recovery);
  return {
    confirmedThrough: facts.confirmed_through,
    evidenceToken: facts.evidence_token,
    basis,
    payload: { employeeId: d.employeeId, confirmedThrough: d.confirmedThrough, annual: d.annual, recovery: d.recovery },
    reviewed: { annual: reviewedOf(annual), recovery: reviewedOf(recovery) } satisfies ReviewedSummary,
    annual,
    recovery,
    reasonRequired: why.required,
    reasonWhy: why.why,
    exceptions,
    deductionStatement: DEDUCTION_STATEMENT,
    facts,
  };
}

/**
 * Has the database issue the entitlement basis for this preview, with the ADMIN client (the function is service-role only). The caller has already been verified
 * as a signed-in HR Admin of the employee's company (prepare), and the function re-checks the actor itself. A failure is an error, never a preview without a basis.
 */
async function issueBasis(p: Prepared, mode: "fresh_start" | "imported_balance", confirmedThrough: string, basis: ReturnType<typeof computeConfirmationBasis>): Promise<Failure | { id: string; expiresAt: string }> {
  try {
    const admin = createAdminClient() as unknown as RpcClient;
    const { data, error } = await admin.rpc("lbc_issue_entitlement_basis", {
      p_actor: p.userId,
      p_employee_id: p.employee.id,
      p_confirmed_through: confirmedThrough,
      p_mode: mode,
      p_entitlement_covered: basis.ok ? basis.entitlementCovered : null,
      p_grant_due: basis.ok ? basis.grantDue : 0,
      p_basis: basis.ok ? basis.basis : null,
      p_missing_reason: basis.ok ? null : basis.reason,
    });
    const r = data as { basis_id?: unknown; expires_at?: unknown } | null;
    if (error || !r || typeof r.basis_id !== "string" || typeof r.expires_at !== "string") {
      if (error) {
        const m = mapConfirmError(error, "Could not prepare the entitlement figures. Nothing was saved. Try again.");
        return { error: m.message };
      }
      return { error: "Could not prepare the entitlement figures. Nothing was saved. Try again." };
    }
    return { id: r.basis_id, expiresAt: r.expires_at };
  } catch {
    return { error: "Could not prepare the entitlement figures. Nothing was saved. Try again." };
  }
}

type DbPiece = { part?: number; days: number; earned_date: string | null; expiry_date: string; note?: string | null; lapsed?: boolean; will_expire_at_next_run?: boolean; needs_acknowledge_lapsed?: boolean };
/** A part that has expired and so needs the person's own tick. The database names it per part; the older field is read when the newer one is absent. */
const isLapsed = (p: DbPiece | undefined) => (p?.needs_acknowledge_lapsed ?? p?.lapsed ?? p?.will_expire_at_next_run) === true;
const toPart = (p: DbPiece): ClassificationPart => ({ days: Number(p.days), earnedDate: p.earned_date ?? null, expiryDate: String(p.expiry_date), note: p.note ?? null, lapsed: isLapsed(p) });

/**
 * The dated parts of a Recovery increase as the database derives them NOW (hr_preview_recovery_breakdown, read-only): the effective earned and expiry date of each part (an earned-only part
 * takes its expiry from the Recovery window rule), its amount and whether it has already expired. A part that has a problem of its own is refused here, in words, never saved.
 */
async function readBreakdownParts(prep: Prepared, confirmedThrough: string, rows: BreakdownRow[]): Promise<Failure | { parts: ClassificationPart[] }> {
  const { data, error } = await prep.rpc.rpc("hr_preview_recovery_breakdown", {
    p_employee_id: prep.employee.id,
    p_confirmed_through: confirmedThrough,
    p_breakdown: rows.map((r) => ({ days: r.days, earned_date: r.earned_date || null, expiry_date: r.expiry_date || null, note: r.note || null })),
  });
  if (error || !data || typeof data !== "object") return { error: mapConfirmError(error, "Could not check the dates of the Recovery parts. Nothing was saved. Try again.").message };
  const db = data as { problems?: unknown; pieces?: DbPiece[] };
  const probs = Array.isArray(db.problems) ? (db.problems as unknown[]).filter((x): x is string => typeof x === "string") : [];
  if (probs.length > 0) {
    // The database's wording about an acknowledgement belongs to the classification form: here an expired part simply cannot be added.
    const first = probs[0]!;
    const n = /^Part (\d+)/.exec(first)?.[1];
    return { error: /acknowledge_lapsed|would not be spendable/i.test(first) ? `Part ${n ?? "?"} has already expired and cannot be added here. Change its dates.` : first };
  }
  const pieces = Array.isArray(db.pieces) ? db.pieces : [];
  if (pieces.length !== rows.length) return { error: "Check each row: a date or an amount was not accepted." };
  const parts = pieces.map(toPart);
  const lapsed = parts.findIndex((p) => p.lapsed);
  if (lapsed >= 0) return { error: `Part ${lapsed + 1} expired on ${parts[lapsed]!.expiryDate}, so it cannot be added here. Change its dates.` };
  return { parts };
}

/** Loads the facts for an employee and date (the form calls this when the date changes or after a stale refusal). Read-only. */
export async function loadLeaveBalanceFacts(input: { employeeId: string; confirmedThrough?: string | null }): Promise<FactsOutcome> {
  const p = z.object({ employeeId: z.string().uuid(), confirmedThrough: date.nullish() }).safeParse(input);
  if (!p.success) return { error: "Invalid input.", facts: null };
  const prep = await prepare(p.data.employeeId, p.data.confirmedThrough ?? null);
  if ("error" in prep) return { error: prep.error, facts: null };
  return { error: null, facts: prep.facts };
}

/**
 * Preview BEFORE saving: current amount, HR figure, exact signed difference, effective date, resulting balance, exceptions and what automation does next. Posts
 * nothing; for Annual it has the database issue the entitlement basis (a short-lived, single-use record, not a balance). The reply carries the normalised input and the
 * basis id: the form freezes them, and the save sends exactly them. Uses the facts function for the figures and the shared domain calculator for the Annual basis.
 */
export async function previewLeaveBalanceConfirmation(input: z.input<typeof previewSchema>): Promise<PreviewOutcome> {
  const parsed = previewSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", preview: null };
  const d = parsed.data;
  if (!d.annual && !d.recovery) return { error: "Enter the remaining Annual days, the remaining Recovery days, or both. A blank field is left unconfirmed.", preview: null };
  const prep = await prepare(d.employeeId, d.confirmedThrough);
  if ("error" in prep) return { error: prep.error, preview: null };
  const problem = dateProblem(prep.facts, d.confirmedThrough, !!d.annual, !!d.recovery, d.annual?.mode ?? null) ?? annualUnknown(prep.facts, !!d.annual);
  if (problem) return { error: problem, preview: null };
  if (d.recovery) {
    const rp = recoveryProblem(d.recovery, prep.facts);
    if (rp) return { error: rp, preview: null };
  }
  // Dated Recovery parts: the database derives each part's effective dates now; the preview shows them and the frozen payload carries them back as `reviewed`.
  let parts: ClassificationPart[] | null = null;
  let pd = d;
  if (d.recovery && hasDatedParts(d.recovery, prep.facts)) {
    const rb = await readBreakdownParts(prep, d.confirmedThrough, d.recovery.breakdown as BreakdownRow[]);
    if ("error" in rb) return { error: rb.error, preview: null };
    parts = rb.parts;
    pd = { ...d, recovery: { ...d.recovery, breakdown: d.recovery.breakdown.map((r, i) => ({ ...r, reviewed: reviewedOfPart(parts![i]!) })) } };
  }
  let basis: ReturnType<typeof computeConfirmationBasis> | null = null;
  let issued: { id: string; expiresAt: string } | null = null;
  if (d.annual) {
    const b = await annualBasis(prep, d.annual.mode, d.confirmedThrough);
    if ("error" in b) return { error: b.error, preview: null };
    basis = b.basis;
    if (!basis.ok && d.annual.mode === "fresh_start") return { error: `A fresh start needs the entitlement due on the joining date, which could not be worked out: ${basis.reason}`, preview: null };
    const i = await issueBasis(prep, d.annual.mode, d.confirmedThrough, basis);
    if ("error" in i) return { error: i.error, preview: null };
    issued = i;
  }
  return { error: null, preview: buildPreview(prep.facts, pd, basis, issued, parts) };
}

/** The request as the database compares it for a retry (hr_replay_receipt): the figures, the mode, the date and the reason. Never the basis id or the evidence token (those change per preview). */
function confirmRequest(d: { confirmedThrough: string; annual: { figure: number; mode: string } | null; recovery: { figure: number; breakdown: { days: number; earned_date?: string | null; expiry_date?: string | null; note?: string | null }[]; acknowledgeUnclassified: boolean } | null; reason?: string }): Record<string, unknown> {
  return {
    confirmed_through: d.confirmedThrough,
    annual: d.annual ? { figure: d.annual.figure, mode: d.annual.mode } : null,
    recovery: d.recovery
      ? { figure: d.recovery.figure, acknowledge_unclassified: d.recovery.acknowledgeUnclassified, breakdown: d.recovery.acknowledgeUnclassified ? [] : d.recovery.breakdown.map((r) => ({ days: r.days, earned_date: r.earned_date || null, expiry_date: r.expiry_date || null, note: r.note || null })) }
      : null,
    reason: d.reason ?? null,
  };
}
function classifyRequest(d: { creditId: string; breakdown: { days: number; earned_date?: string | null; expiry_date?: string | null; note?: string | null; acknowledge_lapsed?: boolean }[]; reason: string }): Record<string, unknown> {
  return {
    credit_id: d.creditId,
    breakdown: d.breakdown.map((r) => ({ days: r.days, earned_date: r.earned_date || null, expiry_date: r.expiry_date || null, note: r.note || null, ...(r.acknowledge_lapsed ? { acknowledge_lapsed: true } : {}) })),
    reason: d.reason,
  };
}

/**
 * Saves the confirmation in ONE database call (hr_confirm_leave_balances): fresh access and evidence checks, locks, idempotency and the audit row all happen there,
 * so a failure leaves nothing partial. It saves the FROZEN preview: the input and basis id the preview was computed for, the evidence token it carried and its
 * idempotency key (the same key sent twice returns the same result). Before calling the database it recomputes the result and refuses, asking for a new preview, when
 * the result or the entitlement basis is no longer what HR reviewed. The entitlement numbers are never sent to the database by this function: only the basis id.
 * A stale evidence token or an expired basis is refused with plain words and the form offers a safe reload. Success is only reported when the database returned a result.
 */
export async function confirmLeaveBalances(input: z.input<typeof confirmSchema>): Promise<ConfirmOutcome> {
  const parsed = confirmSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", stale: false, result: null };
  const d = parsed.data;
  if (!d.annual && !d.recovery) return { error: "Enter the remaining Annual days, the remaining Recovery days, or both. A blank field is left unconfirmed.", stale: false, result: null };
  if (d.annual && !d.basisId) return { error: BASIS_STALE_MESSAGE, stale: true, result: null };
  // A retry of a call that already committed is recognised BEFORE anything the commit itself changed (the balance, the basis, the evidence) is rechecked.
  const prep = await prepare(d.employeeId, d.confirmedThrough, (c) => replayFirst(c, d.employeeId, "confirm", d.idempotencyKey, confirmRequest(d)));
  if ("early" in prep) {
    if ("error" in prep.early) return { error: prep.early.error, stale: false, result: null };
    REVALIDATE(d.employeeId);
    return { error: null, stale: false, result: prep.early.replay as unknown as ConfirmResult };
  }
  if ("error" in prep) return { error: prep.error, stale: false, result: null };

  const problem = dateProblem(prep.facts, d.confirmedThrough, !!d.annual, !!d.recovery, d.annual?.mode ?? null) ?? annualUnknown(prep.facts, !!d.annual);
  if (problem) return { error: problem, stale: false, result: null };
  if (d.recovery) {
    const rp = recoveryProblem(d.recovery, prep.facts);
    if (rp) return { error: rp, stale: false, result: null };
  }

  let pAnnual: Record<string, unknown> | null = null;
  let annualP: KindPreview | null = null;
  if (d.annual) {
    const b = await annualBasis(prep, d.annual.mode, d.confirmedThrough);
    if ("error" in b) return { error: b.error, stale: false, result: null };
    const basis = b.basis;
    if (!basis.ok && d.annual.mode === "fresh_start") return { error: `A fresh start needs the entitlement due on the joining date, which could not be worked out: ${basis.reason}`, stale: false, result: null };
    annualP = annualPreview(prep.facts, d.annual, basis.ok ? { ok: true, entitlementCovered: basis.entitlementCovered, grantDue: basis.grantDue } : basis);
    // Only the figure, the mode and the id of the basis the database issued: the database takes the entitlement numbers from that record, never from this call.
    pAnnual = { figure: d.annual.figure, mode: d.annual.mode, basis_id: d.basisId };
  }
  const recoveryP = d.recovery ? recoveryPreview(prep.facts, { figure: d.recovery.figure, breakdown: d.recovery.breakdown as BreakdownRow[], acknowledgeUnclassified: d.recovery.acknowledgeUnclassified }) : null;

  // The result or basis HR reviewed must still be the result computed now; otherwise a new preview is required (nothing is sent to the database).
  if (!reviewedMatches(d.reviewed.annual, reviewedOf(annualP)) || !reviewedMatches(d.reviewed.recovery, reviewedOf(recoveryP))) {
    return { error: RESULT_CHANGED_MESSAGE, stale: true, result: null };
  }

  // Each reviewed part is derived again now: a different effective date, amount or lapse state (for example a changed Recovery window rule) needs a new preview, with nothing sent.
  if (d.recovery && hasDatedParts(d.recovery, prep.facts)) {
    const rb = await readBreakdownParts(prep, d.confirmedThrough, d.recovery.breakdown as BreakdownRow[]);
    if ("error" in rb) return { error: rb.error, stale: false, result: null };
    if (rb.parts.some((p, i) => !reviewedPartMatches(d.recovery!.breakdown[i]?.reviewed, p))) return { error: PARTS_CHANGED_MESSAGE, stale: true, result: null };
  }

  const pRecovery = d.recovery
    ? {
        figure: d.recovery.figure,
        breakdown: d.recovery.acknowledgeUnclassified ? [] : d.recovery.breakdown.map((r) => ({ days: r.days, earned_date: r.earned_date || null, expiry_date: r.expiry_date || null, note: r.note || null, ...(r.reviewed ? { reviewed: r.reviewed } : {}) })),
        acknowledge_unclassified: d.recovery.acknowledgeUnclassified,
      }
    : null;

  const why = reasonNeeded(prep.facts, annualP, recoveryP);
  if (why.required && !d.reason) return { error: `A reason is required. ${why.why ?? ""}`.trim(), stale: false, result: null };

  const { data, error } = await prep.rpc.rpc("hr_confirm_leave_balances", {
    p_employee_id: d.employeeId,
    p_confirmed_through: d.confirmedThrough,
    p_annual: pAnnual,
    p_recovery: pRecovery,
    p_reason: d.reason ?? null,
    p_evidence_token: d.evidenceToken,
    p_idempotency_key: d.idempotencyKey,
  });
  if (error || !data || typeof data !== "object") {
    // HR Batch 1: the second-reviewer rules answer in their own plain words (a changed figure needs a different person; never one's own balance).
    const review = reviewRefusal(error);
    if (review) return { error: review, stale: /not what was sent for review/i.test(review), result: null };
    const m = mapConfirmError(error);
    // The database's own refusal of a Recovery reduction names an approval that exists only for window credits: say what really exists for these credits.
    if (/reduction approval|lower than the shared balance/i.test((error?.message ?? "")) && d.recovery) {
      return { error: reductionRefusal(prep.facts, Math.max(0, Math.round((prep.facts.recovery.spendable - d.recovery.figure) * 100) / 100)), stale: false, result: null };
    }
    return { error: m.message, stale: m.stale, result: null };
  }
  REVALIDATE(d.employeeId);
  return { error: null, stale: false, result: data as ConfirmResult };
}

interface DbClassPreview { valid?: boolean; problems?: unknown; credit_remaining?: number; pieces?: DbPiece[]; lapsing_days?: number; spendable_now?: number; spendable_after?: number; evidence_token?: string }

const LAPSED_PROBLEM = /acknowledge_lapsed|would not be spendable/i;

/** Reads hr_preview_recovery_classification (read-only) for the rows exactly as typed. Returns the database's answer or a plain error. */
async function readClassificationPreview(prep: Prepared, creditId: string, rows: { days: number; earned_date?: string | null; expiry_date?: string | null; note?: string | null; acknowledge_lapsed?: boolean }[]): Promise<Failure | { db: DbClassPreview }> {
  const { data, error } = await prep.rpc.rpc("hr_preview_recovery_classification", {
    p_employee_id: prep.employee.id,
    p_credit_id: creditId,
    p_breakdown: rows.map((r) => ({ days: r.days, earned_date: r.earned_date || null, expiry_date: r.expiry_date || null, note: r.note || null, ...(r.acknowledge_lapsed ? { acknowledge_lapsed: true } : {}) })),
  });
  if (error || !data || typeof data !== "object") return { error: mapConfirmError(error, "Could not prepare the classification preview. Nothing was changed. Try again.").message };
  return { db: data as DbClassPreview };
}

/**
 * Read-only preview of classifying an unclassified Recovery credit (hr_preview_recovery_classification): every part with its dates and amount, which parts have already
 * lapsed (they need the person's own explicit tick), the spendable total before and after, and what the later expiry run records. Posts nothing.
 */
export async function previewRecoveryClassification(input: z.input<typeof classifyPreviewSchema>): Promise<ClassificationPreviewOutcome> {
  const parsed = classifyPreviewSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", preview: null };
  const d = parsed.data;
  const prep = await prepare(d.employeeId, null);
  if ("error" in prep) return { error: prep.error, preview: null };
  const credit = prep.facts.recovery.credits.find((c) => c.id === d.creditId);
  if (!credit || !credit.unclassified) return { error: "That credit is not waiting for classification. Reload and check.", preview: null };
  const bp = breakdownProblem(d.breakdown as BreakdownRow[], credit.remaining, prep.facts.employee.local_today);
  if (bp) return { error: bp, preview: null };
  const r = await readClassificationPreview(prep, d.creditId, d.breakdown);
  if ("error" in r) return { error: r.error, preview: null };
  const db = r.db;
  const pieces = Array.isArray(db.pieces) ? db.pieces : [];
  const probs = Array.isArray(db.problems) ? (db.problems as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const other = probs.filter((x) => !LAPSED_PROBLEM.test(x));
  if (typeof db.spendable_now !== "number" || typeof db.spendable_after !== "number" || typeof db.evidence_token !== "string") return { error: "Could not prepare the classification preview. Nothing was changed. Try again.", preview: null };
  const parts: ClassificationPart[] = pieces.map(toPart);
  // Fewer parts than rows means the database refused a row for another reason: that reason is in `other`; there is nothing safe to tick yet.
  return {
    error: null,
    preview: { creditId: d.creditId, creditRemaining: Number(db.credit_remaining ?? credit.remaining), parts, lapsingDays: Number(db.lapsing_days ?? 0), spendableNow: db.spendable_now, spendableAfter: db.spendable_after, problems: parts.length === d.breakdown.length ? other : [...other, ...(other.length ? [] : ["Check each row: a date or an amount was not accepted."])], evidenceToken: db.evidence_token, rows: d.breakdown as BreakdownRow[] },
  };
}

/**
 * Classifies the REMAINING units of an unclassified Recovery credit once (hr_classify_recovery_credit): rows of days with an earned or documented expiry date that
 * add up to the credit's remaining days exactly. The balance is never duplicated; the database links the result to the credit and refuses a second classification.
 * A part whose expiry has already passed is saved only when HR ticked THAT part (`acknowledge_lapsed` on the row): the acknowledgement is sent per part, only for parts the
 * database's own preview identifies as lapsed, and never by default. The database rechecks everything on save.
 */
export async function classifyRecoveryCredit(input: z.input<typeof classifySchema>): Promise<ClassifyOutcome> {
  const parsed = classifySchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", stale: false, result: null };
  const d = parsed.data;
  const prep = await prepare(d.employeeId, null, (c) => replayFirst(c, d.employeeId, "classify", d.idempotencyKey, classifyRequest(d)));
  if ("early" in prep) {
    if ("error" in prep.early) return { error: prep.early.error, stale: false, result: null };
    REVALIDATE(d.employeeId);
    return { error: null, stale: false, result: prep.early.replay };
  }
  if ("error" in prep) return { error: prep.error, stale: false, result: null };
  const credit = prep.facts.recovery.credits.find((c) => c.id === d.creditId);
  if (!credit || !credit.unclassified) return { error: "That credit is not waiting for classification. Reload and check.", stale: false, result: null };
  const bp = breakdownProblem(d.breakdown as BreakdownRow[], credit.remaining, prep.facts.employee.local_today);
  if (bp) return { error: bp, stale: false, result: null };

  // Ask the database which parts are lapsed NOW (rows without any acknowledgement), so an acknowledgement is only ever sent for a part that is really lapsed and was ticked.
  const r = await readClassificationPreview(prep, d.creditId, d.breakdown.map((x) => ({ ...x, acknowledge_lapsed: false })));
  if ("error" in r) return { error: r.error, stale: false, result: null };
  const pieces = Array.isArray(r.db.pieces) ? r.db.pieces : [];
  const probs = Array.isArray(r.db.problems) ? (r.db.problems as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const other = probs.filter((x) => !LAPSED_PROBLEM.test(x));
  if (other.length > 0 || pieces.length !== d.breakdown.length) return { error: other[0] ?? "Check each row: a date or an amount was not accepted.", stale: false, result: null };
  if (typeof r.db.evidence_token === "string" && r.db.evidence_token !== d.evidenceToken) return { error: "The balances changed since you opened this. Reload and confirm again.", stale: true, result: null };
  if (cents(Number(r.db.lapsing_days ?? 0)) !== cents(d.reviewed.lapsingDays) || cents(Number(r.db.spendable_after ?? NaN)) !== cents(d.reviewed.spendableAfter)) return { error: RESULT_CHANGED_MESSAGE, stale: true, result: null };
  // Each part's effective dates, amount and lapse state as the database derives them now must be what HR reviewed (a changed Recovery window rule shows up here): otherwise preview again, nothing sent.
  const nowParts = pieces.map(toPart);
  if (nowParts.some((p, i) => !reviewedPartMatches(d.breakdown[i]?.reviewed, p))) return { error: PARTS_CHANGED_MESSAGE, stale: true, result: null };
  const rows: Record<string, unknown>[] = [];
  for (const [i, x] of d.breakdown.entries()) {
    const lapsed = isLapsed(pieces[i]);
    if (lapsed && x.acknowledge_lapsed !== true) {
      return { error: `Part ${i + 1} expired on ${pieces[i]!.expiry_date}. It would not be spendable, and the next expiry run would record its expiry. Tick that part to confirm you accept this, or change its dates.`, stale: false, result: null };
    }
    rows.push({ days: x.days, earned_date: x.earned_date || null, expiry_date: x.expiry_date || null, note: x.note || null, reviewed: reviewedOfPart(nowParts[i]!), ...(lapsed ? { acknowledge_lapsed: true } : {}) });
  }
  const { data, error } = await prep.rpc.rpc("hr_classify_recovery_credit", {
    p_employee_id: d.employeeId,
    p_credit_id: d.creditId,
    p_breakdown: rows,
    p_reason: d.reason,
    p_evidence_token: d.evidenceToken,
    p_idempotency_key: d.idempotencyKey,
  });
  if (error || !data || typeof data !== "object") {
    const m = mapConfirmError(error, "Could not classify these days. Nothing was changed that you can rely on; reload and check before trying again.");
    return { error: m.message, stale: m.stale, result: null };
  }
  REVALIDATE(d.employeeId);
  return { error: null, stale: false, result: data as Record<string, unknown> };
}
