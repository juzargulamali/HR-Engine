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
const BASIS = "99999999-9999-4999-8999-999999999999";
const s: { entitlement: Resp; selects: string[]; employee: Resp; contracts: Resp; facts: Resp; confirm: Resp; classify: Resp; classPreview: Resp; breakdown: unknown; issue: Resp; rpcCalls: { name: string; args: Record<string, unknown> }[]; adminCalls: { name: string; args: Record<string, unknown> }[] } = {
  entitlement: {}, selects: [], employee: {}, contracts: {}, facts: {}, confirm: {}, classify: {}, classPreview: {}, breakdown: null, issue: {}, rpcCalls: [], adminCalls: [],
};
// MOCKED: the service-role client. The entitlement basis is issued ONLY through it (lbc_issue_entitlement_basis); the user-client mock below refuses that function.
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: async (name: string, args: Record<string, unknown>) => { s.adminCalls.push({ name, args }); return s.issue; } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const q = { eq: () => q, maybeSingle: async () => s.employee, then: (ok: (v: unknown) => unknown) => ok(table === "employment_contracts" ? s.contracts : {}) };
      return { select: (columns: string) => { s.selects.push(columns); return q; } };
    },
    rpc: (name: string, args: Record<string, unknown>) => (name === "ic_entitlement_exceptions" ? { eq: (column: string, value: string) => ({ maybeSingle: async () => { s.rpcCalls.push({ name, args: { [column]: value } }); return s.entitlement; } }) } : (async () => {
      s.rpcCalls.push({ name, args });
      if (name === "lbc_issue_entitlement_basis") throw new Error("the entitlement basis must never be issued with the user's own client");
      if (name === "hr_preview_recovery_breakdown") {
        const rowsIn = args.p_breakdown as { days: number; earned_date: string | null; expiry_date: string | null }[];
        const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
        return { data: s.breakdown ?? { valid: true, problems: [], sum: rowsIn.reduce((t, r) => t + r.days, 0), pieces: rowsIn.map((r, i) => ({ part: i + 1, days: r.days, earned_date: r.earned_date, expiry_date: r.expiry_date ?? plus(r.earned_date!, 180), lapsed: false, note: null })) }, error: null };
      }
      if (name === "hr_replay_receipt") return { data: null, error: null }; // no earlier use of the key (the replay path has its own tests in leaveBalanceCloseout.test.ts)
      return name === "hr_leave_balance_facts" ? s.facts : name === "hr_confirm_leave_balances" ? s.confirm : name === "hr_preview_recovery_classification" ? s.classPreview : s.classify;
    })()),
  }),
}));

import { classifyRecoveryCredit, confirmLeaveBalances, loadLeaveBalanceFacts, previewLeaveBalanceConfirmation, previewRecoveryClassification } from "./leaveBalanceConfirmation";

const base = { employeeId: E, confirmedThrough: "2026-12-19", annual: null, recovery: null } as const;
const confirmBase = { ...base, evidenceToken: "tok-1", idempotencyKey: "key-0001-abcd", understood: true as const, basisId: BASIS, reviewed: { annual: null, recovery: null } };
const calls = (name: string) => s.rpcCalls.filter((c) => c.name === name);
type FigureInput = { annual?: { figure: number; mode: "fresh_start" | "imported_balance" } | null; recovery?: { figure: number; breakdown: { days: number; earned_date?: string; expiry_date?: string }[]; acknowledgeUnclassified: boolean } | null; confirmedThrough?: string };
/** What the form does: preview first, freeze it, then confirm exactly that (payload, basis id, token and what was reviewed). */
async function frozenFor(x: FigureInput) {
  const r = await previewLeaveBalanceConfirmation({ ...base, ...x });
  if (!r.preview) throw new Error(`no preview: ${r.error}`);
  s.rpcCalls = []; s.adminCalls = [];
  return { ...r.preview.payload, basisId: r.preview.basis?.id ?? null, reviewed: r.preview.reviewed, evidenceToken: r.preview.evidenceToken };
}
const confirmOf = async (x: FigureInput, extra: Record<string, unknown> = {}) => confirmLeaveBalances({ ...(await frozenFor(x)), idempotencyKey: "key-0001-abcd", understood: true as const, ...extra } as Parameters<typeof confirmLeaveBalances>[0]);

beforeEach(() => {
  session.grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
  s.employee = { data: { id: E, company_id: "c1", hire_date: "2024-01-01", country_code: "AE", employment_status: "active", deleted_at: null }, error: null };
  s.contracts = { data: [], error: null };
  s.facts = { data: makeFacts(), error: null };
  s.confirm = { data: { replayed: false, confirmed_through: "2026-12-19", annual: { confirmation_id: "c-1", kind: "annual", posted_delta: 0, resulting_balance: 16, ledger_entry_id: null, status: "confirmed" }, recovery: null }, error: null };
  s.classify = { data: { ok: true }, error: null };
  s.classPreview = { data: null, error: null };
  s.issue = { data: { basis_id: BASIS, expires_at: "2026-12-19T12:00:00Z" }, error: null };
  s.rpcCalls = []; s.breakdown = null;
  s.entitlement = { data: null, error: null };
  s.selects = [];
  s.adminCalls = [];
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

describe("entitlement basis (D1): issued with the ADMIN client after the HR user is verified; the user-client RPC never gets entitlement numbers", () => {
  it("the preview issues the basis with the service client, bound to the verified session user, and returns its id", async () => {
    const r = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } });
    expect(r.preview!.basis).toEqual({ id: BASIS, expiresAt: "2026-12-19T12:00:00Z" });
    expect(s.adminCalls).toHaveLength(1);
    expect(s.adminCalls[0]).toMatchObject({ name: "lbc_issue_entitlement_basis", args: { p_actor: "u-hr", p_employee_id: E, p_confirmed_through: "2026-12-19", p_mode: "imported_balance", p_entitlement_covered: 60, p_grant_due: 0, p_missing_reason: null } });
  });
  it("is never called for someone who is not an HR Admin of the company (the session is verified first)", async () => {
    session.grants = [{ role: "hr_admin", companyId: "other", countryCode: null }];
    await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } });
    await confirmLeaveBalances({ ...confirmBase, annual: { figure: 18, mode: "imported_balance" } });
    session.grants = [];
    await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } });
    expect(s.adminCalls).toEqual([]);
    expect(s.rpcCalls).toEqual([]);
  });
  it("a Recovery-only preview issues no basis; a missing entitlement is passed with its reason, not invented", async () => {
    await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 25, breakdown: [], acknowledgeUnclassified: false } });
    expect(s.adminCalls).toEqual([]);
    s.employee = { data: { id: E, company_id: "c1", hire_date: "2024-01-01", country_code: "PL", employment_status: "active", deleted_at: null }, error: null };
    s.contracts = { data: [], error: null };
    await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 10, mode: "imported_balance" } });
    expect(s.adminCalls[0]!.args).toMatchObject({ p_entitlement_covered: null, p_grant_due: 0, p_basis: null });
    expect(String(s.adminCalls[0]!.args.p_missing_reason)).toMatch(/./);
  });
  it("a failed or malformed basis issue is an error, never a preview without a basis", async () => {
    s.issue = { data: null, error: { message: "boom" } };
    const a = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } });
    expect(a.preview).toBeNull();
    expect(a.error).toMatch(/Could not prepare the entitlement figures/);
    s.issue = { data: { nothing: true }, error: null };
    expect((await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } })).preview).toBeNull();
  });
  it("the confirm RPC gets ONLY {figure, mode, basis_id} for Annual: no entitlement_covered, grant_due or basis", async () => {
    const r = await confirmOf({ annual: { figure: 18, mode: "imported_balance" } });
    expect(r.error).toBeNull();
    const args = calls("hr_confirm_leave_balances")[0]!.args;
    expect(args.p_annual).toEqual({ figure: 18, mode: "imported_balance", basis_id: BASIS });
    expect(JSON.stringify(args)).not.toMatch(/entitlement_covered|grant_due|basis_missing/);
    expect(s.adminCalls).toEqual([]);   // the confirm does not issue a second basis: the frozen preview's is used
  });
  it("an Annual confirm without a basis id asks for a new preview and sends nothing", async () => {
    const r = await confirmLeaveBalances({ ...confirmBase, basisId: null, annual: { figure: 18, mode: "imported_balance" } });
    expect(r).toMatchObject({ stale: true, result: null });
    expect(r.error).toMatch(/Preview again/);
    expect(s.rpcCalls).toEqual([]);
  });
  it("a stale or expired basis refused by the database becomes a plain 'preview again' message", async () => {
    s.confirm = { data: null, error: { code: "40001", message: "The entitlement basis has expired or is no longer current. Preview again." } };
    const r = await confirmOf({ annual: { figure: 18, mode: "imported_balance" } });
    expect(r).toEqual({ error: "The entitlement figures changed or expired since the preview. Preview again before confirming.", stale: true, result: null });
  });
});

describe("frozen preview (D6): the save refuses when the result or basis is no longer what HR reviewed", () => {
  it("different figures than the preview's reviewed result need a new preview and send nothing", async () => {
    const f = await frozenFor({ annual: { figure: 12, mode: "imported_balance" } });
    // the figure was changed after the preview (11 instead of 12) but the reviewed summary is still 12's
    const r = await confirmLeaveBalances({ ...f, annual: { figure: 11, mode: "imported_balance" }, idempotencyKey: "key-0001-abcd", understood: true });
    expect(r).toMatchObject({ stale: true, result: null });
    expect(r.error).toMatch(/Preview again/);
    expect(calls("hr_confirm_leave_balances")).toEqual([]);
  });
  it("an entitlement basis that now computes differently (a different hire date) needs a new preview", async () => {
    const f = await frozenFor({ annual: { figure: 18, mode: "imported_balance" } });
    s.employee = { data: { id: E, company_id: "c1", hire_date: "2025-01-01", country_code: "AE", employment_status: "active", deleted_at: null }, error: null };
    s.facts = { data: makeFacts({ employee: { hire_date: "2025-01-01" } }), error: null };
    const r = await confirmLeaveBalances({ ...f, idempotencyKey: "key-0001-abcd", understood: true });
    expect(r.stale).toBe(true);
    expect(calls("hr_confirm_leave_balances")).toEqual([]);
  });
  it("when nothing changed the same frozen preview saves, and a retry sends the same key and basis", async () => {
    const f = await frozenFor({ annual: { figure: 18, mode: "imported_balance" } });
    const a = await confirmLeaveBalances({ ...f, idempotencyKey: "key-0001-abcd", understood: true });
    const b = await confirmLeaveBalances({ ...f, idempotencyKey: "key-0001-abcd", understood: true });
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    const sent = calls("hr_confirm_leave_balances").map((c) => [c.args.p_idempotency_key, (c.args.p_annual as { basis_id: string }).basis_id]);
    expect(sent).toEqual([["key-0001-abcd", BASIS], ["key-0001-abcd", BASIS]]);
  });
  it("the Annual figure the database could not work out is refused instead of previewed (no guessed number)", async () => {
    s.facts = { data: makeFacts({ annual: { figure_as_of_date: null, reasons: ["Some leave days could not be attributed to a date."] } }), error: null };
    const r = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } });
    expect(r.preview).toBeNull();
    expect(r.error).toMatch(/could not be worked out reliably/);
    expect(s.adminCalls).toEqual([]);
  });
});

describe("limits (3): 400 everywhere, as in the database", () => {
  it("the action refuses a figure above 400 and accepts exactly 400", async () => {
    const over = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 401, mode: "imported_balance" } });
    expect(over.error).toBe("Days must be between 0 and 400.");
    const rec = await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 1000, breakdown: [], acknowledgeUnclassified: true } });
    expect(rec.error).toBe("Days must be between 0 and 400.");
    const exact = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 400, mode: "imported_balance" } });
    expect(exact.error).toBeNull();
  });
});

describe("Recovery reductions name only an alternative that exists for that credit type", () => {
  const credits = (...c: { remaining: number; source: string }[]) => c.map((x, i) => ({ id: `0000000${i}-0000-4000-8000-000000000000`, remaining: x.remaining, earned_date: null, expiry_date: null, undated: true, unclassified: false, source: x.source }));
  it("one spendable credit holding the reduction is allowed (the database matches it)", async () => {
    s.facts = { data: makeFacts({ recovery: { spendable: 10, credits: credits({ remaining: 10, source: "opening_balance" }) } }), error: null };
    const r = await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 8, breakdown: [], acknowledgeUnclassified: false } });
    expect(r.error).toBeNull();
    expect(r.preview!.recovery!.notes[0]).toMatch(/taken off one credit \(an opening balance\)/);
  });
  it("opening-balance or confirmation credits: no reduction approval exists, so none is named", async () => {
    s.facts = { data: makeFacts({ recovery: { spendable: 10, credits: credits({ remaining: 6, source: "opening_balance" }, { remaining: 4, source: "confirmation_dated" }) } }), error: null };
    const r = await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 8, breakdown: [], acknowledgeUnclassified: false } });
    expect(r.error).toMatch(/cannot be matched to a single credit/);
    expect(r.error).toMatch(/OS has no reduction action for days recorded by an opening balance, a leave balance confirmation/);
    expect(r.error).not.toMatch(/reduction approval/i);
  });
  it("window credits: the Recovery window reduction approval is named, as something this form cannot start", async () => {
    s.facts = { data: makeFacts({ recovery: { spendable: 10, credits: credits({ remaining: 6, source: "recovery_window" }, { remaining: 4, source: "recovery_window_top_up" }) } }), error: null };
    const r = await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 8, breakdown: [], acknowledgeUnclassified: false } });
    expect(r.error).toMatch(/Recovery window reduction approval in Approvals, which this form cannot start/);
  });
  it("a mix names the approval only for the window days", async () => {
    s.facts = { data: makeFacts({ recovery: { spendable: 10, credits: credits({ remaining: 6, source: "recovery_window" }, { remaining: 4, source: "holiday_worked" }) } }), error: null };
    const r = await previewLeaveBalanceConfirmation({ ...base, recovery: { figure: 8, breakdown: [], acknowledgeUnclassified: false } });
    expect(r.error).toMatch(/Days credited by an approved Recovery window can only be lowered by the Recovery window reduction approval/);
    expect(r.error).toMatch(/For the other days \(from a worked holiday\) OS has no reduction action/);
  });
  it("the database's own refusal text (which names an approval) is replaced by the accurate one", async () => {
    s.facts = { data: makeFacts({ recovery: { spendable: 10, credits: credits({ remaining: 10, source: "opening_balance" }) } }), error: null };
    s.confirm = { data: null, error: { message: "The Recovery figure is 2 lower than the shared balance and that reduction cannot be matched to a single credit without guessing. Use the Recovery credit reduction approval instead. Nothing was saved." } };
    const r = await confirmOf({ recovery: { figure: 8, breakdown: [], acknowledgeUnclassified: false } }, { reason: "Checked against the register." });
    expect(r.error).toMatch(/OS has no reduction action/);
    expect(r.error).not.toMatch(/credit reduction approval/i);
  });
});

describe("confirmLeaveBalances", () => {
  it("makes ONE RPC call carrying the evidence token, the idempotency key and the basis id", async () => {
    const r = await confirmOf({ annual: { figure: 18, mode: "imported_balance" } });
    expect(r.error).toBeNull();
    expect(r.result!.annual!.posted_delta).toBe(0);
    expect(calls("hr_confirm_leave_balances")).toHaveLength(1);
    expect(calls("hr_confirm_leave_balances")[0]!.args).toMatchObject({
      p_employee_id: E, p_confirmed_through: "2026-12-19", p_evidence_token: "tok-1", p_idempotency_key: "key-0001-abcd", p_recovery: null, p_reason: null,
      p_annual: { figure: 18, mode: "imported_balance", basis_id: BASIS },
    });
  });
  it("2a: 30 earned through today with 5 future days reserved: confirming the matching 30 posts zero and leaves 25 available", async () => {
    s.facts = { data: makeFacts({ annual: { ledger_net: 25, future_deducted_days: 5, figure_as_of_date: 30 } }), error: null };
    const p = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 30, mode: "imported_balance" } });
    expect(p.preview!.annual).toMatchObject({ current: 30, hrFigure: 30, difference: 0, resultingBalance: 25, alreadyDeducted: 5 });
    const wrong = await previewLeaveBalanceConfirmation({ ...base, annual: { figure: 25, mode: "imported_balance" } });
    expect(wrong.preview!.annual).toMatchObject({ difference: -5, resultingBalance: 20 });
  });
  it("0/0 on a fresh start is one call confirming both kinds", async () => {
    s.facts = { data: makeFacts({ confirmed_through: "2026-12-19", employee: { hire_date: "2026-12-19" }, annual: { has_ledger_history: false, fresh_start_allowed: true, ledger_net: 0, figure_as_of_date: 0, future_deducted_days: 0 }, recovery: { spendable: 0, undated_days: 0, credits: [] } }), error: null };
    s.employee = { data: { id: E, company_id: "c1", hire_date: "2026-12-19", country_code: "AE", employment_status: "active", deleted_at: null }, error: null };
    const r = await confirmOf({ annual: { figure: 0, mode: "fresh_start" }, recovery: { figure: 0, breakdown: [], acknowledgeUnclassified: false } });
    expect(r.error).toBeNull();
    expect(calls("hr_confirm_leave_balances")).toHaveLength(1);
    expect(calls("hr_confirm_leave_balances")[0]!.args).toMatchObject({ p_annual: { figure: 0, mode: "fresh_start", basis_id: BASIS }, p_recovery: { figure: 0, breakdown: [], acknowledge_unclassified: false } });
  });
  it("blank stays null: an untouched kind is not sent", async () => {
    await confirmOf({ recovery: { figure: 25, breakdown: [], acknowledgeUnclassified: false } });
    expect(calls("hr_confirm_leave_balances")[0]!.args).toMatchObject({ p_annual: null });
  });
  it("sends the breakdown (or an empty one with the unclassified flag)", async () => {
    await confirmOf({ recovery: { figure: 30, breakdown: [{ days: 5, earned_date: "2026-06-01" }], acknowledgeUnclassified: false } }, { reason: "Paper record." });
    expect(calls("hr_confirm_leave_balances")[0]!.args.p_recovery).toEqual({ figure: 30, breakdown: [{ days: 5, earned_date: "2026-06-01", expiry_date: null, note: null, reviewed: { days: 5, earned_date: "2026-06-01", expiry_date: "2026-11-28", lapsed: false } }], acknowledge_unclassified: false });
    s.rpcCalls = [];
    await confirmOf({ recovery: { figure: 30, breakdown: [], acknowledgeUnclassified: true } }, { reason: "Paper record." });
    expect(calls("hr_confirm_leave_balances")[0]!.args.p_recovery).toEqual({ figure: 30, breakdown: [], acknowledge_unclassified: true });
  });
  it("refuses an unsummed breakdown before any write", async () => {
    const r = await confirmLeaveBalances({ ...confirmBase, recovery: { figure: 30, breakdown: [{ days: 4, earned_date: "2026-06-01" }], acknowledgeUnclassified: false } });
    expect(r.error).toMatch(/must match exactly|They must match/);
    expect(calls("hr_confirm_leave_balances")).toEqual([]);
  });
  it("requires a reason for a change to existing history, and none for an unchanged figure", async () => {
    const noReason = await confirmOf({ annual: { figure: 20, mode: "imported_balance" } });
    expect(noReason.error).toMatch(/A reason is required/);
    expect(calls("hr_confirm_leave_balances")).toEqual([]);
    const withReason = await confirmOf({ annual: { figure: 20, mode: "imported_balance" } }, { reason: "Balance checked against the paper record." });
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
    const r = await confirmOf({ annual: { figure: 18, mode: "imported_balance" } });
    expect(r).toEqual({ error: "The balances changed since you opened this. Reload and confirm again.", stale: true, result: null });
  });
  it("maps access, idempotency-mismatch and unknown database errors to plain words, never echoing raw text", async () => {
    const f = await frozenFor({ annual: { figure: 18, mode: "imported_balance" } });
    const go = () => confirmLeaveBalances({ ...f, idempotencyKey: "key-0001-abcd", understood: true });
    s.confirm = { data: null, error: { code: "42501", message: "permission denied for table leave_balance_confirmations" } };
    expect((await go()).error).toMatch(/Only an active HR Admin/);
    s.confirm = { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"x_idempotency_key_key\"" } };
    expect((await go()).error).toMatch(/already used for different figures/);
    s.confirm = { data: null, error: { message: "relation \"secret_table\" does not exist" } };
    const r = await go();
    expect(r.error).not.toMatch(/secret_table/);
    expect(r.error).toMatch(/Could not save/);
    expect(r.result).toBeNull();
  });
  it("an idempotency replay returns the database's replayed result unchanged", async () => {
    s.confirm = { data: { replayed: true, confirmed_through: "2026-12-19", annual: null, recovery: null }, error: null };
    const r = await confirmOf({ annual: { figure: 18, mode: "imported_balance" } });
    expect(r.result!.replayed).toBe(true);
  });
  it("a missing result with no error is a failure, never a success", async () => {
    s.confirm = { data: null, error: null };
    const r = await confirmOf({ annual: { figure: 18, mode: "imported_balance" } });
    expect(r.result).toBeNull();
    expect(r.error).toBeTruthy();
  });
});

describe("previewRecoveryClassification and classifyRecoveryCredit (3)", () => {
  const unclassified = () => makeFacts({ recovery: { spendable: 30, unclassified_days: 5, credits: [{ id: "33333333-3333-4333-8333-333333333333", remaining: 25, earned_date: null, expiry_date: null, undated: true, unclassified: false }, { id: CREDIT, remaining: 5, earned_date: null, expiry_date: null, undated: true, unclassified: true }] } });
  const rows = [{ days: 3, earned_date: "2026-11-20", reviewed: { days: 3, earned_date: "2026-11-20", expiry_date: "2027-05-19", lapsed: false } }, { days: 2, expiry_date: "2026-06-01", reviewed: { days: 2, earned_date: null, expiry_date: "2026-06-01", lapsed: true } }];
  const dbPreview = (over: Record<string, unknown> = {}) => ({ valid: false, problems: ["Part 2 expired on 2026-06-01. It would not be spendable and the next expiry run would post its expiry. Confirm that part explicitly (acknowledge_lapsed) to continue."], credit_remaining: 5, lapsing_days: 2, spendable_now: 30, spendable_after: 28, evidence_token: "tok-1",
    pieces: [{ days: 3, earned_date: "2026-11-20", expiry_date: "2027-05-19", will_expire_at_next_run: false }, { days: 2, earned_date: null, expiry_date: "2026-06-01", will_expire_at_next_run: true }], ...over });
  const input = { employeeId: E, creditId: CREDIT, reason: "Dates found in the paper record.", evidenceToken: "tok-1", idempotencyKey: "key-0002-abcd", reviewed: { lapsingDays: 2, spendableAfter: 28 } };

  it("the preview shows each part, which are lapsed, 30 before and 28 after, and hides the database's raw acknowledgement instruction", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: dbPreview(), error: null };
    const r = await previewRecoveryClassification({ employeeId: E, creditId: CREDIT, breakdown: rows });
    expect(r.error).toBeNull();
    expect(r.preview).toMatchObject({ spendableNow: 30, spendableAfter: 28, lapsingDays: 2, problems: [], evidenceToken: "tok-1" });
    expect(r.preview!.parts.map((p) => p.lapsed)).toEqual([false, true]);
    expect(JSON.stringify(r.preview)).not.toMatch(/acknowledge_lapsed/);
    expect(calls("hr_preview_recovery_classification")[0]!.args.p_breakdown).toEqual([
      { days: 3, earned_date: "2026-11-20", expiry_date: null, note: null }, { days: 2, earned_date: null, expiry_date: "2026-06-01", note: null }]);
  });
  it("other database problems are shown in words and block the preview from being saved", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: dbPreview({ problems: ["Part 1 has an earned date outside the hire date and today."], pieces: [] }), error: null };
    const r = await previewRecoveryClassification({ employeeId: E, creditId: CREDIT, breakdown: rows });
    expect(r.preview!.problems).toEqual(["Part 1 has an earned date outside the hire date and today."]);
  });
  it("a failed preview read is an error, never an empty preview", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: null, error: { message: "boom" } };
    const r = await previewRecoveryClassification({ employeeId: E, creditId: CREDIT, breakdown: rows });
    expect(r.preview).toBeNull();
    expect(r.error).toMatch(/Could not prepare the classification preview/);
  });
  it("saving sends acknowledge_lapsed ONLY on the part that is lapsed and was ticked", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: dbPreview(), error: null };
    const r = await classifyRecoveryCredit({ ...input, breakdown: [rows[0]!, { ...rows[1]!, acknowledge_lapsed: true }] });
    expect(r.error).toBeNull();
    expect(calls("hr_classify_recovery_credit")[0]!.args.p_breakdown).toEqual([
      { days: 3, earned_date: "2026-11-20", expiry_date: null, note: null, reviewed: { days: 3, earned_date: "2026-11-20", expiry_date: "2027-05-19", lapsed: false } },
      { days: 2, earned_date: null, expiry_date: "2026-06-01", note: null, reviewed: { days: 2, earned_date: null, expiry_date: "2026-06-01", lapsed: true }, acknowledge_lapsed: true },
    ]);
  });
  it("reads the per-part needs_acknowledge_lapsed field the database now returns", async () => {
    s.facts = { data: unclassified(), error: null };
    const pieces = [{ days: 3, earned_date: "2026-11-20", expiry_date: "2027-05-19", needs_acknowledge_lapsed: false }, { days: 2, earned_date: null, expiry_date: "2026-06-01", needs_acknowledge_lapsed: true }];
    s.classPreview = { data: dbPreview({ pieces }), error: null };
    const r = await previewRecoveryClassification({ employeeId: E, creditId: CREDIT, breakdown: rows });
    expect(r.preview!.parts.map((p) => p.lapsed)).toEqual([false, true]);
  });
  it("an acknowledgement on a part that is NOT lapsed is dropped, never forwarded", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: dbPreview(), error: null };
    await classifyRecoveryCredit({ ...input, breakdown: [{ ...rows[0]!, acknowledge_lapsed: true }, { ...rows[1]!, acknowledge_lapsed: true }] });
    const sent = calls("hr_classify_recovery_credit")[0]!.args.p_breakdown as Record<string, unknown>[];
    expect(sent[0]).not.toHaveProperty("acknowledge_lapsed");
    expect(sent[1]).toHaveProperty("acknowledge_lapsed", true);
  });
  it("a lapsed part without the person's own tick is refused before any write: no automatic acknowledgement", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: dbPreview(), error: null };
    const r = await classifyRecoveryCredit({ ...input, breakdown: rows });
    expect(r.error).toMatch(/Part 2 expired on 2026-06-01\. It would not be spendable/);
    expect(calls("hr_classify_recovery_credit")).toEqual([]);
    // the preview call itself never carried an acknowledgement either
    expect(JSON.stringify(calls("hr_preview_recovery_classification")[0]!.args)).not.toMatch(/acknowledge_lapsed/);
  });
  it("a preview that no longer matches what HR reviewed (stale preview) is refused with a request to preview again", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: dbPreview({ lapsing_days: 3, spendable_after: 27 }), error: null };
    const r = await classifyRecoveryCredit({ ...input, breakdown: [rows[0]!, { ...rows[1]!, acknowledge_lapsed: true }] });
    expect(r).toMatchObject({ stale: true, result: null });
    expect(r.error).toMatch(/Preview again/);
    expect(calls("hr_classify_recovery_credit")).toEqual([]);
  });
  it("a changed evidence token is a stale refusal before any write", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: dbPreview({ evidence_token: "tok-2" }), error: null };
    const r = await classifyRecoveryCredit({ ...input, breakdown: [rows[0]!, { ...rows[1]!, acknowledge_lapsed: true }] });
    expect(r.stale).toBe(true);
    expect(calls("hr_classify_recovery_credit")).toEqual([]);
  });
  it("classifies the remaining units once, with rows that equal the credit's remaining days", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: dbPreview({ problems: [], lapsing_days: 0, spendable_after: 30, pieces: [{ days: 3, earned_date: "2026-11-20", expiry_date: "2027-05-19", will_expire_at_next_run: false }, { days: 2, earned_date: "2026-11-21", expiry_date: "2027-05-20", will_expire_at_next_run: false }] }), error: null };
    const r = await classifyRecoveryCredit({ ...input, reviewed: { lapsingDays: 0, spendableAfter: 30 }, breakdown: [{ days: 3, earned_date: "2026-11-20", reviewed: { days: 3, earned_date: "2026-11-20", expiry_date: "2027-05-19", lapsed: false } }, { days: 2, earned_date: "2026-11-21", reviewed: { days: 2, earned_date: "2026-11-21", expiry_date: "2027-05-20", lapsed: false } }] });
    expect(r.error).toBeNull();
    expect(calls("hr_classify_recovery_credit")[0]!.args).toMatchObject({ p_credit_id: CREDIT, p_reason: "Dates found in the paper record.", p_idempotency_key: "key-0002-abcd" });
    expect(JSON.stringify(calls("hr_classify_recovery_credit")[0]!.args.p_breakdown)).not.toMatch(/acknowledge_lapsed/);
  });
  it("refuses rows that do not equal the remaining days, or a credit that is not unclassified", async () => {
    s.facts = { data: unclassified(), error: null };
    expect((await classifyRecoveryCredit({ ...input, breakdown: [{ days: 2, earned_date: "2026-05-01" }] })).error).toMatch(/must match/);
    s.facts = { data: makeFacts(), error: null };
    expect((await classifyRecoveryCredit({ ...input, breakdown: [{ days: 4, earned_date: "2026-05-01" }] })).error).toMatch(/not waiting for classification/);
    expect(calls("hr_classify_recovery_credit")).toEqual([]);
  });
  it("needs a reason and maps a stale refusal from the database", async () => {
    s.facts = { data: unclassified(), error: null };
    s.classPreview = { data: dbPreview({ problems: [], lapsing_days: 0, spendable_after: 30, pieces: [{ days: 5, earned_date: "2026-11-20", expiry_date: "2027-05-19", will_expire_at_next_run: false }] }), error: null };
    const one = [{ days: 5, earned_date: "2026-11-20" }];
    expect((await classifyRecoveryCredit({ ...input, reason: " ", reviewed: { lapsingDays: 0, spendableAfter: 30 }, breakdown: one })).error).toMatch(/reason is required/);
    s.classify = { data: null, error: { code: "40001", message: "x" } };
    expect((await classifyRecoveryCredit({ ...input, reviewed: { lapsingDays: 0, spendableAfter: 30 }, breakdown: one })).stale).toBe(true);
  });
});

describe("entitlement start of an intern or a converted intern", () => {
  const preview = () => previewLeaveBalanceConfirmation({ ...base, annual: { figure: 18, mode: "imported_balance" } });
  const issued = () => s.adminCalls.find((c) => c.name === "lbc_issue_entitlement_basis")?.args as { p_entitlement_covered: number; p_grant_due: number; p_basis: { hireDate: string } } | undefined;

  it("never selects the restricted column, and asks the database about this one person", async () => {
    await preview();
    expect(s.selects.join(" ")).not.toContain("employment_start_date");
    expect(calls("ic_entitlement_exceptions")).toEqual([{ name: "ic_entitlement_exceptions", args: { employee_id: E } }]);
  });

  it("no exception: counts from the hire date", async () => {
    await preview();
    expect(issued()!.p_basis.hireDate).toBe("2024-01-01");
    expect(issued()!.p_entitlement_covered).toBeGreaterThan(0);
  });

  it("a converted intern counts from the employment start", async () => {
    s.entitlement = { data: { employee_id: E, entitlement_start: "2026-01-01", eligible: true }, error: null };
    await preview();
    expect(issued()!.p_basis.hireDate).toBe("2026-01-01");
  });

  it("an ineligible intern has no entitlement at all", async () => {
    s.entitlement = { data: { employee_id: E, entitlement_start: "2024-01-01", eligible: false }, error: null };
    await preview();
    expect(issued()).toMatchObject({ p_entitlement_covered: 0, p_grant_due: 0 });
  });

  it("a date before the employment start has earned nothing", async () => {
    s.entitlement = { data: { employee_id: E, entitlement_start: "2026-12-20", eligible: true }, error: null };
    await preview();
    expect(issued()).toMatchObject({ p_entitlement_covered: 0, p_grant_due: 0 });
  });

  it.each([[{ code: "42501", message: "permission denied" }], [{ message: "network" }]])("a failed read saves nothing and never falls back to the hire date (%j)", async (error) => {
    s.entitlement = { data: null, error };
    expect((await preview()).error).toBe("Could not load this employee. Nothing was saved. Try again.");
    expect(issued()).toBeUndefined();
  });

  it("a database without the function (before row 110) counts from the hire date", async () => {
    s.entitlement = { data: null, error: { code: "PGRST202", message: "not found" } };
    await preview();
    expect(issued()!.p_basis.hireDate).toBe("2024-01-01");
  });
});
