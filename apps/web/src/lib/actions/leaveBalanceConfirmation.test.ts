import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFacts } from "@/lib/hr/leaveBalanceFixtures";

// MOCKED: the signed-in session and the Supabase client (employee read, contract read and the three RPCs). No database is involved; the real RPCs are W1's and are
// exercised by the lead's integration run.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const session = { userId: "u-hr", grants: [{ role: "hr_admin", companyId: "c1", countryCode: null }] as unknown[] };
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => session }));

type Resp = { data?: unknown; error?: { code?: string; message: string } | null };
const E = "11111111-1111-4111-8111-111111111111";
const CREDIT = "22222222-2222-4222-8222-222222222222";
const s: { employee: Resp; contracts: Resp; facts: Resp; confirm: Resp; classify: Resp; rpcCalls: { name: string; args: Record<string, unknown> }[] } = {
  employee: {}, contracts: {}, facts: {}, confirm: {}, classify: {}, rpcCalls: [],
};
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const q = { eq: () => q, maybeSingle: async () => s.employee, then: (ok: (v: unknown) => unknown) => ok(table === "employment_contracts" ? s.contracts : {}) };
      return { select: () => q };
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      s.rpcCalls.push({ name, args });
      return name === "hr_leave_balance_facts" ? s.facts : name === "hr_confirm_leave_balances" ? s.confirm : s.classify;
    },
  }),
}));

import { classifyRecoveryCredit, confirmLeaveBalances, loadLeaveBalanceFacts, previewLeaveBalanceConfirmation } from "./leaveBalanceConfirmation";

const base = { employeeId: E, confirmedThrough: "2026-12-19", annual: null, recovery: null } as const;
const confirmBase = { ...base, evidenceToken: "tok-1", idempotencyKey: "key-0001-abcd", understood: true as const };
const calls = (name: string) => s.rpcCalls.filter((c) => c.name === name);

beforeEach(() => {
  session.grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
  s.employee = { data: { id: E, company_id: "c1", hire_date: "2024-01-01", country_code: "AE", employment_status: "active", deleted_at: null }, error: null };
  s.contracts = { data: [], error: null };
  s.facts = { data: makeFacts(), error: null };
  s.confirm = { data: { replayed: false, confirmed_through: "2026-12-19", annual: { confirmation_id: "c-1", kind: "annual", posted_delta: 0, resulting_balance: 16, ledger_entry_id: null, status: "confirmed" }, recovery: null }, error: null };
  s.classify = { data: { ok: true }, error: null };
  s.rpcCalls = [];
});

describe("access", () => {
  it("refuses a user who is not an HR Admin of the employee's company, before any RPC", async () => {
    session.grants = [{ role: "hr_admin", companyId: "other", countryCode: null }];
    const r = await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } });
    expect(r.error).toMatch(/Only an HR Admin of this employee's company/);
    expect(s.rpcCalls).toEqual([]);
  });
  it("says it could not load when the employee read fails (never 'no access')", async () => {
    s.employee = { data: null, error: { message: "boom" } };
    expect((await loadLeaveBalanceFacts({ employeeId: E })).error).toMatch(/Could not load this employee/);
  });
  it("refuses a removed or departed employee", async () => {
    s.employee = { data: { id: E, company_id: "c1", hire_date: "2024-01-01", country_code: "AE", employment_status: "active", deleted_at: "2026-01-01" }, error: null };
    expect((await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 1, mode: "imported_balance" } })).error).toMatch(/removed/);
    s.employee = { data: { id: E, company_id: "c1", hire_date: "2024-01-01", country_code: "AE", employment_status: "terminated", deleted_at: null }, error: null };
    expect((await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 1, mode: "imported_balance" } })).error).toMatch(/has left/);
  });
  it("a failed facts read says it could not load", async () => {
    s.facts = { data: null, error: { message: "boom" } };
    const r = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 1, mode: "imported_balance" } });
    expect(r.error).toMatch(/Could not load the leave balances/);
    expect(r.preview).toBeNull();
  });
});

describe("preview", () => {
  it("shows the signed difference against the balance before already-deducted leave, and the resulting balance", async () => {
    const r = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 20, mode: "imported_balance" } });
    expect(r.error).toBeNull();
    const a = r.preview!.annual!;
    expect(a).toMatchObject({ current: 18, hrFigure: 20, difference: 2, resultingBalance: 18, alreadyDeducted: 2, effectiveDate: "2026-12-19" });
    expect(r.preview!.deductionStatement).toMatch(/not subtracted again/);
    expect(r.preview!.evidenceToken).toBe("tok-1");
    expect(calls("hr_confirm_leave_balances")).toEqual([]);
  });
  it("0 is confirmed and blank is not: only the kind with a figure is previewed", async () => {
    const r = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 0, mode: "imported_balance" } });
    expect(r.preview!.annual).not.toBeNull();
    expect(r.preview!.recovery).toBeNull();
    expect((await previewLeaveBalanceConfirmation({ ...base })).error).toMatch(/blank field is left unconfirmed/);
  });
  it("uses the shared domain calculator for the entitlement covered (AE, hired 2024-01-01, through 2026-12-19 = 60)", async () => {
    const r = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } });
    expect(r.preview!.annual!.entitlementCovered).toBe(60);
    expect(r.preview!.annual!.difference).toBe(0);
  });
  it("fresh start: the entitlement due on the joining date is granted, distinguished from an imported balance", async () => {
    s.facts = { data: makeFacts({ confirmed_through: "2026-12-01", annual: { has_ledger_history: false, fresh_start_allowed: true, ledger_net: 0, figure_as_of_date: 0, future_deducted_days: 0, pending_request_days: 0 }, employee: { hire_date: "2026-12-01" } }), error: null };
    s.employee = { data: { id: E, company_id: "c1", hire_date: "2026-12-01", country_code: "AE", employment_status: "active", deleted_at: null }, error: null };
    const fresh = await previewLeaveBalanceConfirmation({ ...base, confirmedThrough: "2026-12-01", annual: { figure: 0, mode: "fresh_start" } });
    expect(fresh.error).toBeNull();
    expect(fresh.preview!.annual!.mode).toBe("fresh_start");
    expect(fresh.preview!.annual!.notes[0]).toMatch(/Fresh start/);
    const imported = await previewLeaveBalanceConfirmation({ ...base, confirmedThrough: "2026-12-01", annual: { figure: 0, mode: "imported_balance" } });
    expect(imported.preview!.annual!.grantDue).toBeNull();
    expect(imported.preview!.annual!.notes[0]).toMatch(/already includes any entitlement/);
  });
  it("refuses a fresh start when it is not allowed (existing history)", async () => {
    expect((await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 0, mode: "fresh_start" } })).error).toMatch(/fresh start is only possible/i);
  });
  it("refuses a future date, a date before hire and a past date that cannot be rebuilt (with the note)", async () => {
    expect((await previewLeaveBalanceConfirmation({ ...base, confirmedThrough: "2027-01-01", annual: { figure: 1, mode: "imported_balance" } })).error).toMatch(/future/);
    expect((await previewLeaveBalanceConfirmation({ ...base, confirmedThrough: "2023-12-31", annual: { figure: 1, mode: "imported_balance" } })).error).toMatch(/before the hire date/);
    s.facts = { data: makeFacts({ annual: { reconstructable: false, reconstruct_note: "Later leave exists, so confirm the figure the person has today instead." } }), error: null };
    const r = await previewLeaveBalanceConfirmation({ ...base, confirmedThrough: "2026-06-01", annual: { figure: 1, mode: "imported_balance" } });
    expect(r.error).toBe("Later leave exists, so confirm the figure the person has today instead.");
  });
  it("Poland: reads the contract history with the session and, when it blocks the entitlement, marks the basis missing (still previewed, needs review)", async () => {
    s.employee = { data: { id: E, company_id: "c1", hire_date: "2024-01-01", country_code: "PL", employment_status: "active", deleted_at: null }, error: null };
    s.contracts = { data: [], error: null };
    const r = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 10, mode: "imported_balance" } });
    expect(r.error).toBeNull();
    expect(r.preview!.annual!.entitlementCovered).toBeNull();
    expect(r.preview!.annual!.basisMissingReason).toBeTruthy();
    expect(r.preview!.annual!.notes.join(" ")).toMatch(/Needs review/);
  });
  it("Poland: a failed contract read is an error, never an empty history", async () => {
    s.employee = { data: { id: E, company_id: "c1", hire_date: "2024-01-01", country_code: "PL", employment_status: "active", deleted_at: null }, error: null };
    s.contracts = { data: null, error: { message: "boom" } };
    expect((await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 10, mode: "imported_balance" } })).error).toMatch(/contract history/);
  });
  it("requires a reason when a current confirmation exists or a non-zero change touches history; not for an unchanged figure", async () => {
    const change = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 20, mode: "imported_balance" } });
    expect(change.preview!.reasonRequired).toBe(true);
    const same = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } });
    expect(same.preview!.reasonRequired).toBe(false);
    s.facts = { data: makeFacts({ annual: { current: { id: "c0", confirmed_through: "2026-11-01", hr_figure: 18, posted_delta: 0, resulting_balance: 16, created_at: "2026-11-01T00:00:00Z" } } }), error: null };
    expect((await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } })).preview!.reasonRequired).toBe(true);
  });
  it("Recovery: figure equal to spendable posts nothing; above needs a breakdown that sums exactly or the unclassified choice", async () => {
    expect((await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 25, breakdown: [], acknowledgeUnclassified: false } })).preview!.recovery!.difference).toBe(0);
    const bad = await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 30, breakdown: [{ days: 4, earned_date: "2026-06-01" }], acknowledgeUnclassified: false } });
    expect(bad.error).toMatch(/add up to 4 days but 5 days must be classified/);
    const none = await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 30, breakdown: [], acknowledgeUnclassified: false } });
    expect(none.error).toMatch(/Add at least one row/);
    const ok = await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 30, breakdown: [{ days: 2, earned_date: "2026-06-01" }, { days: 3, expiry_date: "2027-03-01" }], acknowledgeUnclassified: false } });
    expect(ok.error).toBeNull();
    expect(ok.preview!.recovery).toMatchObject({ difference: 5, resultingBalance: 30 });
    const unclassified = await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 30, breakdown: [], acknowledgeUnclassified: true } });
    expect(unclassified.preview!.recovery!.notes[0]).toMatch(/unclassified/);
  });
  it("a row needs an earned or expiry date and an earned date cannot be in the future", async () => {
    expect((await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 26, breakdown: [{ days: 1 }], acknowledgeUnclassified: false } })).error).toMatch(/earned or the documented expiry/);
    expect((await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 26, breakdown: [{ days: 1, earned_date: "2027-01-01" }], acknowledgeUnclassified: false } })).error).toMatch(/future/);
  });
});

describe("confirmLeaveBalances", () => {
  it("makes ONE RPC call carrying the evidence token, idempotency key, domain-computed entitlement and no form-sent entitlement", async () => {
    const r = await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } });
    expect(r.error).toBeNull();
    expect(r.result!.annual!.posted_delta).toBe(0);
    expect(calls("hr_confirm_leave_balances")).toHaveLength(1);
    expect(calls("hr_confirm_leave_balances")[0]!.args).toMatchObject({
      p_employee_id: E, p_confirmed_through: "2026-12-19", p_evidence_token: "tok-1", p_idempotency_key: "key-0001-abcd", p_recovery: null, p_reason: null,
      p_annual: { figure: 18, mode: "imported_balance", entitlement_covered: 60, grant_due: 0, basis_missing_reason: null },
    });
  });
  it("0/0 on a fresh start is one call confirming both kinds", async () => {
    s.facts = { data: makeFacts({ confirmed_through: "2026-12-19", employee: { hire_date: "2026-12-19" }, annual: { has_ledger_history: false, fresh_start_allowed: true, ledger_net: 0, figure_as_of_date: 0, future_deducted_days: 0 }, recovery: { spendable: 0, undated_days: 0, credits: [] } }), error: null };
    s.employee = { data: { id: E, company_id: "c1", hire_date: "2026-12-19", country_code: "AE", employment_status: "active", deleted_at: null }, error: null };
    const r = await confirmLeaveBalances({ ...confirmBase, annual: { figure: 0, mode: "fresh_start" }, recovery: { figure: 0, breakdown: [], acknowledgeUnclassified: false } });
    expect(r.error).toBeNull();
    expect(calls("hr_confirm_leave_balances")).toHaveLength(1);
    expect(calls("hr_confirm_leave_balances")[0]!.args).toMatchObject({ p_annual: { figure: 0, mode: "fresh_start" }, p_recovery: { figure: 0, breakdown: [], acknowledge_unclassified: false } });
  });
  it("blank stays null: an untouched kind is not sent", async () => {
    await confirmLeaveBalances({ ...confirmBase, recovery: { figure: 25, breakdown: [], acknowledgeUnclassified: false } });
    expect(calls("hr_confirm_leave_balances")[0]!.args).toMatchObject({ p_annual: null });
  });
  it("sends the breakdown (or an empty one with the unclassified flag)", async () => {
    await confirmLeaveBalances({ ...confirmBase, reason: "Paper record.", recovery: { figure: 30, breakdown: [{ days: 5, earned_date: "2026-06-01" }], acknowledgeUnclassified: false } });
    expect(calls("hr_confirm_leave_balances")[0]!.args.p_recovery).toEqual({ figure: 30, breakdown: [{ days: 5, earned_date: "2026-06-01", expiry_date: null, note: null }], acknowledge_unclassified: false });
    s.rpcCalls = [];
    await confirmLeaveBalances({ ...confirmBase, reason: "Paper record.", recovery: { figure: 30, breakdown: [], acknowledgeUnclassified: true } });
    expect(calls("hr_confirm_leave_balances")[0]!.args.p_recovery).toEqual({ figure: 30, breakdown: [], acknowledge_unclassified: true });
  });
  it("refuses an unsummed breakdown before any write", async () => {
    const r = await confirmLeaveBalances({ ...confirmBase, recovery: { figure: 30, breakdown: [{ days: 4, earned_date: "2026-06-01" }], acknowledgeUnclassified: false } });
    expect(r.error).toMatch(/must match exactly|They must match/);
    expect(calls("hr_confirm_leave_balances")).toEqual([]);
  });
  it("requires a reason for a change to existing history, and none for an unchanged figure", async () => {
    const noReason = await confirmLeaveBalances({ ...confirmBase, annual: { figure: 20, mode: "imported_balance" } });
    expect(noReason.error).toMatch(/A reason is required/);
    expect(calls("hr_confirm_leave_balances")).toEqual([]);
    const withReason = await confirmLeaveBalances({ ...confirmBase, annual: { figure: 20, mode: "imported_balance" }, reason: "Balance checked against the paper record." });
    expect(withReason.error).toBeNull();
    expect(calls("hr_confirm_leave_balances")[0]!.args.p_reason).toBe("Balance checked against the paper record.");
  });
  it("needs the deliberate confirmation (understood) and an evidence token", async () => {
    expect((await confirmLeaveBalances({ ...confirmBase, understood: false as unknown as true, annual: { figure: 18, mode: "imported_balance" } })).error).toMatch(/Tick the box/);
    expect((await confirmLeaveBalances({ ...confirmBase, evidenceToken: "", annual: { figure: 18, mode: "imported_balance" } })).error).toMatch(/Reload/);
    expect(s.rpcCalls).toEqual([]);
  });
  it("a stale save (SQLSTATE 40001) is refused with the database's message and flagged stale; no success", async () => {
    s.confirm = { data: null, error: { code: "40001", message: "The balances changed since you opened this. Reload and confirm again." } };
    const r = await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } });
    expect(r).toEqual({ error: "The balances changed since you opened this. Reload and confirm again.", stale: true, result: null });
  });
  it("maps access, idempotency-mismatch and unknown database errors to plain words, never echoing raw text", async () => {
    s.confirm = { data: null, error: { code: "42501", message: "permission denied for table leave_balance_confirmations" } };
    expect((await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } })).error).toMatch(/Only an active HR Admin/);
    s.confirm = { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"x_idempotency_key_key\"" } };
    expect((await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } })).error).toMatch(/already saved with different figures/);
    s.confirm = { data: null, error: { message: "relation \"secret_table\" does not exist" } };
    const r = await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } });
    expect(r.error).not.toMatch(/secret_table/);
    expect(r.error).toMatch(/Could not save/);
    expect(r.result).toBeNull();
  });
  it("an idempotency replay returns the database's replayed result unchanged", async () => {
    s.confirm = { data: { replayed: true, confirmed_through: "2026-12-19", annual: null, recovery: null }, error: null };
    const r = await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } });
    expect(r.result!.replayed).toBe(true);
  });
  it("a missing result with no error is a failure, never a success", async () => {
    s.confirm = { data: null, error: null };
    const r = await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } });
    expect(r.result).toBeNull();
    expect(r.error).toBeTruthy();
  });
  it("sends the same key on a retry of the same form instance (the database makes the retry safe)", async () => {
    await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } });
    await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } });
    const keys = calls("hr_confirm_leave_balances").map((c) => c.args.p_idempotency_key);
    expect(keys).toEqual(["key-0001-abcd", "key-0001-abcd"]);
  });
});

describe("classifyRecoveryCredit", () => {
  const unclassified = () => makeFacts({ recovery: { unclassified_days: 4, credits: [{ id: CREDIT, remaining: 4, earned_date: null, expiry_date: null, undated: true, unclassified: true }] } });
  const input = { employeeId: E, creditId: CREDIT, reason: "Dates found in the paper record.", evidenceToken: "tok-1", idempotencyKey: "key-0002-abcd" };
  it("classifies the remaining units once, with rows that equal the credit's remaining days", async () => {
    s.facts = { data: unclassified(), error: null };
    const r = await classifyRecoveryCredit({ ...input, breakdown: [{ days: 1, earned_date: "2026-05-01" }, { days: 3, expiry_date: "2027-02-01" }] });
    expect(r.error).toBeNull();
    expect(calls("hr_classify_recovery_credit")[0]!.args).toMatchObject({ p_credit_id: CREDIT, p_reason: "Dates found in the paper record.", p_idempotency_key: "key-0002-abcd" });
  });
  it("refuses rows that do not equal the remaining days, or a credit that is not unclassified", async () => {
    s.facts = { data: unclassified(), error: null };
    expect((await classifyRecoveryCredit({ ...input, breakdown: [{ days: 2, earned_date: "2026-05-01" }] })).error).toMatch(/must match/);
    s.facts = { data: makeFacts(), error: null };
    expect((await classifyRecoveryCredit({ ...input, breakdown: [{ days: 4, earned_date: "2026-05-01" }] })).error).toMatch(/not waiting for classification/);
    expect(calls("hr_classify_recovery_credit")).toEqual([]);
  });
  it("needs a reason and maps a stale refusal", async () => {
    s.facts = { data: unclassified(), error: null };
    expect((await classifyRecoveryCredit({ ...input, reason: " ", breakdown: [{ days: 4, earned_date: "2026-05-01" }] })).error).toMatch(/reason is required/);
    s.classify = { data: null, error: { code: "40001", message: "x" } };
    expect((await classifyRecoveryCredit({ ...input, breakdown: [{ days: 4, earned_date: "2026-05-01" }] })).stale).toBe(true);
  });
});
