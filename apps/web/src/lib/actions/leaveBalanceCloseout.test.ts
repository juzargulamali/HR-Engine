import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFacts } from "@/lib/hr/leaveBalanceFixtures";

// PR #131 focused closeout (B3, B4). Fictional data. MOCKED: the session and the Supabase clients. The stub below models what the database does for a retry:
// a call COMMITS and the reply is LOST; the facts afterwards show the new state; hr_replay_receipt answers from what was committed (same actor, employee, key).
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const session = { userId: "u-hr", grants: [{ role: "hr_admin", companyId: "c1", countryCode: null }] as unknown[] };
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => session }));

const E = "11111111-1111-4111-8111-111111111111";
const CREDIT = "22222222-2222-4222-8222-222222222222";
const BASIS = "99999999-9999-4999-8999-999999999999";

type Call = { name: string; args: Record<string, unknown> };
interface Committed { key: string; kind: "confirm" | "classify"; request: Record<string, unknown>; result: Record<string, unknown> }
const db: { facts: unknown; classPreview: unknown; committed: Committed[]; calls: Call[]; loseReply: boolean; writes: number; receiptOverride: unknown | undefined } = {
  facts: null, classPreview: null, committed: [], calls: [], loseReply: false, writes: 0, receiptOverride: undefined,
};
const requestOfConfirm = (a: Record<string, unknown>) => {
  const an = a.p_annual as { figure: number; mode: string } | null;
  return { confirmed_through: a.p_confirmed_through, annual: an ? { figure: an.figure, mode: an.mode } : null, recovery: a.p_recovery, reason: a.p_reason ?? null };
};
const requestOfClassify = (a: Record<string, unknown>) => ({ credit_id: a.p_credit_id, breakdown: a.p_breakdown, reason: a.p_reason });
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v);
const sameJson = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: async () => ({ data: { basis_id: BASIS, expires_at: "2026-12-19T12:00:00Z" }, error: null }) }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from() { const q = { eq: () => q, maybeSingle: async () => ({ data: { id: E, company_id: "c1", hire_date: "2024-01-01", country_code: "AE", employment_status: "active", deleted_at: null }, error: null }), then: (ok: (v: unknown) => unknown) => ok({ data: [], error: null }) }; return { select: () => q }; },
    rpc: async (name: string, args: Record<string, unknown>) => {
      db.calls.push({ name, args });
      if (name === "hr_leave_balance_facts") return { data: db.facts, error: null };
      if (name === "hr_preview_recovery_classification") return { data: db.classPreview, error: null };
      if (name === "hr_replay_receipt") {
        if (db.receiptOverride !== undefined) return { data: db.receiptOverride, error: null };
        const c = db.committed.find((x) => x.key === args.p_idempotency_key && x.kind === args.p_kind);
        if (!c) return { data: null, error: null };
        return { data: sameJson(c.request, args.p_request) ? { status: "replay", result: { ...c.result, replayed: true } } : { status: "conflict" }, error: null };
      }
      if (name === "hr_confirm_leave_balances" || name === "hr_classify_recovery_credit") {
        const confirm = name === "hr_confirm_leave_balances";
        const result = confirm ? (args.p_annual as { figure: number }) && { replayed: false, confirmed_through: args.p_confirmed_through, annual: { confirmation_id: "c-2", kind: "annual", posted_delta: 2, resulting_balance: 12, ledger_entry_id: "l-2", status: "confirmed" }, recovery: null } : { ok: true, classified_days: 5 };
        db.writes += 1;
        db.committed.push({ key: String(args.p_idempotency_key), kind: confirm ? "confirm" : "classify", request: confirm ? requestOfConfirm(args) : requestOfClassify(args), result: result as Record<string, unknown> });
        // The write is committed. The reply may be lost on the way back.
        return db.loseReply ? { data: null, error: { message: "TypeError: fetch failed" } } : { data: result, error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
  }),
}));

import { classifyRecoveryCredit, confirmLeaveBalances, previewLeaveBalanceConfirmation, previewRecoveryClassification } from "./leaveBalanceConfirmation";

const before10 = () => makeFacts({ annual: { ledger_net: 10, future_deducted_days: 0, figure_as_of_date: 10, pending_request_days: 0, has_ledger_history: true, current: { id: "c-1", confirmed_through: "2026-12-01", hr_figure: 10, posted_delta: 0, resulting_balance: 10, created_at: "2026-12-01T00:00:00Z" } } });
const after12 = () => makeFacts({ annual: { ledger_net: 12, future_deducted_days: 0, figure_as_of_date: 12, pending_request_days: 0, has_ledger_history: true, current: { id: "c-2", confirmed_through: "2026-12-19", hr_figure: 12, posted_delta: 2, resulting_balance: 12, created_at: "2026-12-19T00:00:00Z" } } });
const base = { employeeId: E, confirmedThrough: "2026-12-19" };

beforeEach(() => {
  session.grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
  db.committed = []; db.calls = []; db.loseReply = false; db.writes = 0; db.receiptOverride = undefined;
  db.facts = before10();
});

describe("B4 (i): Annual correction 10 -> 12, commit then lost response, identical retry through the real action", () => {
  async function firstAttempt() {
    const pv = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 12, mode: "imported_balance" }, recovery: null });
    const p = pv.preview!;
    const req = { ...p.payload, reason: "Corrected after the paper record.", basisId: p.basis!.id, evidenceToken: p.evidenceToken, reviewed: p.reviewed, idempotencyKey: "key-corr-0001", understood: true as const };
    db.loseReply = true;
    const lost = await confirmLeaveBalances(req);
    expect(lost.result).toBeNull(); // the browser never saw the reply
    db.loseReply = false;
    db.facts = after12(); // the commit is real: the balance is now 12
    return req;
  }
  it("the identical retry returns the ORIGINAL receipt flagged replayed, with no second write", async () => {
    const req = await firstAttempt();
    const writesBefore = db.writes;
    const again = await confirmLeaveBalances(req);
    expect(again.error).toBeNull();
    expect(again.stale).toBe(false);
    expect(again.result).toMatchObject({ replayed: true, annual: { confirmation_id: "c-2", posted_delta: 2, resulting_balance: 12 } });
    expect(db.writes).toBe(writesBefore);
    expect(db.calls.filter((c) => c.name === "hr_replay_receipt").length).toBeGreaterThan(0);
  });
  it("the replay is asked BEFORE any stale or balance recheck (before the facts are even read)", async () => {
    const req = await firstAttempt();
    db.calls = [];
    await confirmLeaveBalances(req);
    const names = db.calls.map((c) => c.name);
    expect(names[0]).toBe("hr_replay_receipt");
    expect(names).not.toContain("hr_confirm_leave_balances");
  });
  it("a changed request under the same key is refused with the check-the-Leave-card sentence (never 'nothing saved')", async () => {
    const req = await firstAttempt();
    const r = await confirmLeaveBalances({ ...req, annual: { figure: 13, mode: "imported_balance" } });
    expect(r.result).toBeNull();
    expect(r.error).toMatch(/already used for different figures/i);
    expect(r.error).toMatch(/Leave card/);
    expect(r.error).not.toMatch(/nothing (was )?saved/i);
  });
  it("a new key with the same figures is NOT a replay: it stays on the normal flow and is stale against the new balance", async () => {
    const req = await firstAttempt();
    db.receiptOverride = null;
    const r = await confirmLeaveBalances({ ...req, idempotencyKey: "key-corr-0002" });
    expect(r.result).toBeNull();
    expect(r.stale).toBe(true);
  });
  it("a receipt that is not understood is never shown as saved (falls through to the normal checks)", async () => {
    const req = await firstAttempt();
    db.receiptOverride = { status: "surprise" };
    const r = await confirmLeaveBalances(req);
    expect(r.result).toBeNull();
  });
});

describe("B4 (ii): Recovery classification, commit then lost response, identical retry", () => {
  const unclassified = () => makeFacts({ recovery: { spendable: 30, unclassified_days: 5, credits: [{ id: CREDIT, remaining: 5, earned_date: null, expiry_date: null, undated: true, unclassified: true }, { id: "33333333-3333-4333-8333-333333333333", remaining: 25, earned_date: null, expiry_date: null, undated: true, unclassified: false }] } });
  const classified = () => makeFacts({ recovery: { spendable: 30, unclassified_days: 0, credits: [{ id: "33333333-3333-4333-8333-333333333333", remaining: 25, earned_date: null, expiry_date: null, undated: true, unclassified: false }] } });
  const rows = [{ days: 3, earned_date: "2026-11-20" }, { days: 2, earned_date: "2026-11-25" }];
  const pieces = [{ days: 3, earned_date: "2026-11-20", expiry_date: "2027-05-19", needs_acknowledge_lapsed: false }, { days: 2, earned_date: "2026-11-25", expiry_date: "2027-05-24", needs_acknowledge_lapsed: false }];
  const dbPreview = { valid: true, problems: [], credit_remaining: 5, lapsing_days: 0, spendable_now: 30, spendable_after: 30, evidence_token: "tok-1", pieces };
  async function firstAttempt() {
    db.facts = unclassified(); db.classPreview = dbPreview;
    const pv = await previewRecoveryClassification({ employeeId: E, creditId: CREDIT, breakdown: rows });
    expect(pv.error).toBeNull();
    const req = { employeeId: E, creditId: CREDIT, breakdown: rows, reason: "Dates found in the paper record.", evidenceToken: pv.preview!.evidenceToken, idempotencyKey: "key-class-0001", reviewed: { lapsingDays: 0, spendableAfter: 30 } };
    db.loseReply = true;
    const lost = await classifyRecoveryCredit(req);
    expect(lost.result).toBeNull();
    db.loseReply = false;
    db.facts = classified(); // the credit is no longer waiting for classification
    return req;
  }
  it("the identical retry returns the original receipt flagged replayed, not 'nothing to classify'", async () => {
    const req = await firstAttempt();
    const writes = db.writes;
    const again = await classifyRecoveryCredit(req);
    expect(again.error).toBeNull();
    expect(again.result).toMatchObject({ ok: true, replayed: true });
    expect(db.writes).toBe(writes);
  });
  it("a changed request under the same key is refused with the check-the-Leave-card sentence", async () => {
    const req = await firstAttempt();
    const r = await classifyRecoveryCredit({ ...req, breakdown: [{ days: 3, earned_date: "2026-11-20" }, { days: 2, earned_date: "2026-11-26" }] });
    expect(r.result).toBeNull();
    expect(r.error).toMatch(/Leave card/);
  });
  it("a different request with a new key stays 'not waiting for classification'", async () => {
    const req = await firstAttempt();
    db.receiptOverride = null;
    const r = await classifyRecoveryCredit({ ...req, idempotencyKey: "key-class-0002" });
    expect(r.error).toMatch(/not waiting for classification/);
  });
});

describe("B3: reversed dates (earned after expiry) are refused in the web checks, expiry-only and unknown dates stay allowed", () => {
  const facts = () => makeFacts({ recovery: { spendable: 25, unclassified_days: 5, credits: [{ id: CREDIT, remaining: 5, earned_date: null, expiry_date: null, undated: true, unclassified: true }] } });
  const reversed = [{ days: 5, earned_date: "2026-12-10", expiry_date: "2026-12-09" }];
  it("initial entry: Recovery above the spendable balance with a reversed row is refused at preview, naming the row", async () => {
    db.facts = makeFacts();
    const r = await previewLeaveBalanceConfirmation({ ...base, annual: null, recovery: { figure: 30, breakdown: reversed, acknowledgeUnclassified: false } });
    expect(r.preview).toBeNull();
    expect(r.error).toMatch(/Row 1: the earned date \(.*\) is after the expiry date/);
  });
  it("later classification: refused at preview and at save, before any database write, also with a lapsed acknowledgement", async () => {
    db.facts = facts();
    const p = await previewRecoveryClassification({ employeeId: E, creditId: CREDIT, breakdown: reversed });
    expect(p.preview).toBeNull();
    expect(p.error).toMatch(/earned date .* is after the expiry date/);
    const s = await classifyRecoveryCredit({ employeeId: E, creditId: CREDIT, breakdown: [{ ...reversed[0]!, acknowledge_lapsed: true }], reason: "x", evidenceToken: "tok-1", idempotencyKey: "key-rev-00001", reviewed: { lapsingDays: 5, spendableAfter: 25 } });
    expect(s.result).toBeNull();
    expect(s.error).toMatch(/earned date .* is after the expiry date/);
    expect(db.writes).toBe(0);
  });
  it("expiry-only and unknown-earned rows still pass the web check", async () => {
    db.facts = facts();
    db.classPreview = { valid: true, problems: [], credit_remaining: 5, lapsing_days: 0, spendable_now: 25, spendable_after: 30, evidence_token: "tok-1", pieces: [{ days: 5, earned_date: null, expiry_date: "2027-03-01", needs_acknowledge_lapsed: false }] };
    const p = await previewRecoveryClassification({ employeeId: E, creditId: CREDIT, breakdown: [{ days: 5, expiry_date: "2027-03-01" }] });
    expect(p.error).toBeNull();
  });
});
