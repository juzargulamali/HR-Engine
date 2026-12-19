import { beforeEach, describe, expect, it, vi } from "vitest";

// MOCKED: the two actions this wrapper delegates to (their own behaviour is tested in leaveBalanceConfirmation.test.ts). No database is involved.
const facts = { confirmed_through: "2026-12-19", evidence_token: "tok-1", recovery: { spendable: 25 } };
const state: { load: { error: string | null; facts: unknown }; confirm: { error: string | null; stale: boolean; result: unknown }; calls: Record<string, unknown>[]; previews: Record<string, unknown>[] } = {
  load: { error: null, facts }, confirm: { error: null, stale: false, result: { replayed: false } }, calls: [], previews: [],
};
vi.mock("./leaveBalanceConfirmation", () => ({
  loadLeaveBalanceFacts: async () => state.load,
  // The preview is what the wrapper freezes: it echoes the input as the payload and carries a basis id and the reviewed summary (the real action is tested elsewhere).
  previewLeaveBalanceConfirmation: async (i: Record<string, unknown>) => { state.previews.push(i); return { error: null, preview: { payload: i, evidenceToken: "tok-1", basis: { id: "99999999-9999-4999-8999-999999999999", expiresAt: "x" }, reviewed: { annual: null, recovery: null } } }; },
  confirmLeaveBalances: async (i: Record<string, unknown>) => { state.calls.push(i); return state.confirm; },
}));

import { recordOpeningBalances } from "./employeeSetup";

const E = "11111111-1111-4111-8111-111111111111";
const fd = (o: Record<string, string>) => { const f = new FormData(); f.append("employeeId", E); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };

beforeEach(() => {
  state.load = { error: null, facts };
  state.confirm = { error: null, stale: false, result: { replayed: false } };
  state.calls = [];
  state.previews = [];
});

describe("recordOpeningBalances (retired: a thin wrapper onto Confirm leave balances)", () => {
  it("never writes to a ledger itself: it confirms through the one action, as an imported balance, with the evidence it just read", async () => {
    const r = await recordOpeningBalances({ error: null }, fd({ openingAnnualLeaveDays: "12", openingCompDays: "2" }));
    expect(r).toEqual({ error: null, warning: null });
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]).toMatchObject({
      employeeId: E, confirmedThrough: "2026-12-19", evidenceToken: "tok-1", understood: true,
      annual: { figure: 12, mode: "imported_balance" },
      recovery: { figure: 2, breakdown: [], acknowledgeUnclassified: false },
    });
    expect(String(state.calls[0]!.idempotencyKey).length).toBeGreaterThan(8);
    // it saves what it previewed: the preview's basis id and reviewed summary travel, and no entitlement number is made up here
    expect(state.calls[0]).toMatchObject({ basisId: "99999999-9999-4999-8999-999999999999", reviewed: { annual: null, recovery: null } });
    expect(state.previews).toHaveLength(1);
  });
  it("blank is unconfirmed (null) and an explicit 0 is a confirmed zero", async () => {
    await recordOpeningBalances({ error: null }, fd({ openingAnnualLeaveDays: "0", openingCompDays: "" }));
    expect(state.calls[0]).toMatchObject({ annual: { figure: 0, mode: "imported_balance" }, recovery: null });
  });
  it("keeps a Recovery figure above the spendable balance as unclassified instead of inventing dates", async () => {
    await recordOpeningBalances({ error: null }, fd({ openingCompDays: "30" }));
    expect(state.calls[0]).toMatchObject({ annual: null, recovery: { figure: 30, acknowledgeUnclassified: true } });
  });
  it("needs at least one figure", async () => {
    expect((await recordOpeningBalances({ error: null }, fd({}))).error).toMatch(/Enter the remaining annual leave days/);
    expect(state.calls).toEqual([]);
  });
  it("says it could not load when the figures cannot be read, and saves nothing", async () => {
    state.load = { error: "Could not load the leave balances. Nothing was saved. Try again.", facts: null };
    const r = await recordOpeningBalances({ error: null }, fd({ openingAnnualLeaveDays: "1" }));
    expect(r.error).toMatch(/Could not load/);
    expect(state.calls).toEqual([]);
  });
  it("passes the confirm action's refusal through and never shows success on failure", async () => {
    state.confirm = { error: "The balances changed since you opened this. Reload and confirm again.", stale: true, result: null };
    const r = await recordOpeningBalances({ error: null }, fd({ openingAnnualLeaveDays: "1" }));
    expect(r.error).toMatch(/balances changed/);
  });
  it("reports a replay honestly", async () => {
    state.confirm = { error: null, stale: false, result: { replayed: true } };
    expect((await recordOpeningBalances({ error: null }, fd({ openingAnnualLeaveDays: "1" }))).warning).toMatch(/already confirmed/);
  });
});
