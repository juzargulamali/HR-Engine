/**
 * @vitest-environment jsdom
 */
// PR #131 focused closeout, web items B1 (HR figure wording), B2 (failed date refresh), B3 (reversed dates in the editor), B4 (the "Already saved" screen).
// Fictional data (Test Person, Test Co). MOCKED: next/navigation and the server actions (the real actions are in src/lib/actions/leaveBalanceCloseout.test.ts).
import { cleanup, fireEvent, render, screen, waitFor as rtlWaitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFacts } from "@/lib/hr/leaveBalanceFixtures";
import type { LeaveBalancePreview } from "@/lib/hr/leaveBalances";

vi.setConfig({ testTimeout: 20000 });
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const preview = vi.fn();
const confirm = vi.fn();
const load = vi.fn();
const classify = vi.fn();
const classifyPreview = vi.fn();
vi.mock("@/lib/actions/leaveBalanceConfirmation", () => ({
  previewLeaveBalanceConfirmation: (...a: unknown[]) => preview(...a),
  confirmLeaveBalances: (...a: unknown[]) => confirm(...a),
  loadLeaveBalanceFacts: (...a: unknown[]) => load(...a),
  classifyRecoveryCredit: (...a: unknown[]) => classify(...a),
  previewRecoveryClassification: (...a: unknown[]) => classifyPreview(...a),
}));
import { ConfirmLeaveBalancesCard } from "./confirm-leave-balances-form";

const waitFor = <R,>(fn: () => R | Promise<R>) => rtlWaitFor(fn, { timeout: 5000 });
const T = (id: string) => screen.getByTestId(id);
const Q = (id: string) => screen.queryByTestId(id);
const typeInto = (id: string, value: string) => fireEvent.change(T(id), { target: { value } });
const deferred = <V,>() => { let resolve!: (v: V) => void; const promise = new Promise<V>((r) => { resolve = r; }); return { promise, resolve }; };
const renderCard = (facts = makeFacts()) => render(<ConfirmLeaveBalancesCard facts={facts} employeeName="Test Person" companyName="Test Co" open />);
const text = (id: string) => (T(id).textContent ?? "").replace(/\s+/g, " ");

beforeEach(() => { preview.mockReset(); confirm.mockReset(); load.mockReset(); classify.mockReset(); classifyPreview.mockReset(); });
afterEach(cleanup);

// 30 credited, 8 used, 5 approved for later: ledger net 17, 5 reserved, the figure HR types is 22.
const f22 = () => makeFacts({ annual: { ledger_net: 17, future_deducted_days: 5, figure_as_of_date: 22, pending_request_days: 3 } });

describe("B1: the Annual figure is the balance left after leave already taken and before approved future leave", () => {
  it("never says 'total earned' or 'the figure to type'; says what the figure is", () => {
    renderCard(f22());
    const all = document.body.textContent ?? "";
    expect(all).not.toMatch(/total earned/i);
    expect(all).not.toMatch(/the figure to type/i);
    expect(all).not.toMatch(/days earned through/i);
    expect(T("annual-entry").textContent).toMatch(/balance left after leave already taken and before approved future leave/);
  });
  it("30 credited, 8 used, 5 approved for later: OS shows 22 beside the entry, available now 17, pending separate", () => {
    renderCard(f22());
    expect(text("annual-os-figure")).toMatch(/22 days/);
    expect(T("basis-annual-reserved").textContent).toBe("5 days");
    expect(T("basis-annual-available").textContent).toBe("17 days");
    expect(T("basis-annual-pending").textContent).toBe("3 days");
    expect(text("annual-basis")).toMatch(/Pending requests \(separate, not reserved, not counted\)/);
  });
  it("typing 22 shows a zero difference; another amount shows the exact signed difference; an intentional 0 is kept", () => {
    renderCard(f22());
    typeInto("annual-figure", "22");
    expect(text("annual-difference")).toMatch(/Posts nothing \(0 days\)/);
    typeInto("annual-figure", "25");
    expect(text("annual-difference")).toMatch(/\+3 days/);
    typeInto("annual-figure", "20.5");
    expect(text("annual-difference")).toMatch(/-1\.5 days/);
    typeInto("annual-figure", "0");
    expect(text("annual-difference")).toMatch(/-22 days/);
    typeInto("annual-figure", "");
    expect(Q("annual-difference")).toBeNull();
  });
  it("blank is still unconfirmed: Annual blank with Recovery typed previews Recovery only", async () => {
    preview.mockResolvedValue({ error: "stop", preview: null });
    renderCard(f22());
    typeInto("recovery-figure", "25");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalled());
    expect(preview.mock.calls[0]![0]).toMatchObject({ annual: null, recovery: { figure: 25 } });
  });
  it("no history: says the starting figure is unknown and HR must check its own records, with no suggested number", () => {
    renderCard(makeFacts({ annual: { has_ledger_history: false, has_opening_balance: false, ledger_net: 0, future_deducted_days: 0, figure_as_of_date: 0, pending_request_days: 0 } }));
    expect(text("basis-annual-nohistory")).toMatch(/starting figure is unknown/i);
    expect(text("basis-annual-nohistory")).toMatch(/check your own records/i);
    expect(Q("basis-annual-earned")).toBeNull();
    expect(Q("annual-os-figure")).toBeNull();
    expect(Q("annual-hint")?.textContent ?? "").not.toMatch(/\d+ days/);
    typeInto("annual-figure", "12");
    expect(Q("annual-difference")).toBeNull();
  });
});

describe("B2: a failed date refresh never leaves old figures under a new date", () => {
  const changeDate = (v: string) => fireEvent.change(T("confirm-date"), { target: { value: v } });
  it("shows 'Could not load the balances for <date>', hides the basis, disables preview, and Retry loads them", async () => {
    load.mockResolvedValueOnce({ error: "Could not load the leave balances. Nothing was saved. Try again.", facts: null });
    renderCard(f22());
    expect(Q("annual-basis")).not.toBeNull();
    changeDate("2026-12-01");
    await waitFor(() => T("date-load-failed"));
    expect(text("date-load-failed")).toMatch(/Could not load the balances for 1 Dec 2026/);
    expect(Q("annual-basis")).toBeNull();
    expect(Q("recovery-basis")).toBeNull();
    expect(Q("annual-figure")).toBeNull();
    expect((Q("preview-submit") as HTMLButtonElement | null)?.disabled ?? true).toBe(true);
    expect(document.body.textContent).not.toMatch(/22 days/);
    load.mockResolvedValueOnce({ error: null, facts: makeFacts({ confirmed_through: "2026-12-01", annual: { figure_as_of_date: 9, ledger_net: 9, future_deducted_days: 0 } }) });
    await waitFor(() => { if ((T("date-load-retry") as HTMLButtonElement).disabled) throw new Error("still busy"); });
    fireEvent.click(T("date-load-retry"));
    await new Promise((r) => setTimeout(r, 50));
    await waitFor(() => expect(Q("date-load-failed")).toBeNull());
    expect(load).toHaveBeenLastCalledWith({ employeeId: "11111111-1111-4111-8111-111111111111", confirmedThrough: "2026-12-01" });
    expect(text("annual-os-figure")).toMatch(/9 days/);
    expect((T("confirm-date") as HTMLInputElement).value).toBe("2026-12-01");
  });
  it("while the new date is loading the old figures are not shown under it and preview cannot proceed", async () => {
    const d = deferred<{ error: null; facts: ReturnType<typeof makeFacts> }>();
    load.mockReturnValueOnce(d.promise);
    renderCard(f22());
    changeDate("2026-12-01");
    await waitFor(() => T("date-loading"));
    expect(Q("annual-basis")).toBeNull();
    expect((Q("preview-submit") as HTMLButtonElement | null)?.disabled ?? true).toBe(true);
    d.resolve({ error: null, facts: makeFacts({ confirmed_through: "2026-12-01" }) });
    await waitFor(() => T("annual-basis"));
  });
  it("a lost connection (the call rejects) is a failed load on screen, not an error page", async () => {
    load.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderCard(f22());
    changeDate("2026-12-01");
    await waitFor(() => T("date-load-failed"));
    expect(Q("annual-figure")).toBeNull();
    expect((Q("preview-submit") as HTMLButtonElement | null)?.disabled ?? true).toBe(true);
  });
  it("a late failure for an older date cannot overwrite a newer date's good facts", async () => {
    const slowFail = deferred<{ error: string; facts: null }>();
    load.mockReturnValueOnce(slowFail.promise);
    load.mockResolvedValueOnce({ error: null, facts: makeFacts({ confirmed_through: "2026-12-05", annual: { figure_as_of_date: 7, ledger_net: 7, future_deducted_days: 0 } }) });
    renderCard(f22());
    changeDate("2026-12-01");
    changeDate("2026-12-05");
    await waitFor(() => expect(text("annual-os-figure")).toMatch(/7 days/));
    slowFail.resolve({ error: "boom", facts: null });
    await new Promise((r) => setTimeout(r, 30));
    expect(Q("date-load-failed")).toBeNull();
    expect(text("annual-os-figure")).toMatch(/7 days/);
  });
  it("a failed reload with a preview on screen cannot confirm: the confirm button is gone", async () => {
    load.mockResolvedValueOnce({ error: "x", facts: null });
    renderCard(f22());
    changeDate("2026-12-02");
    await waitFor(() => T("date-load-failed"));
    expect(Q("confirm-submit")).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });
  it("historical Recovery values carry their date; today's say now", () => {
    renderCard(makeFacts({ confirmed_through: "2026-12-01" }));
    expect(text("balance-facts")).toMatch(/Recovery Leave spendable on 1 Dec 2026/);
    expect(text("balance-facts")).not.toMatch(/Recovery Leave spendable now/);
    expect(text("balance-facts")).toMatch(/Annual Leave available on 1 Dec 2026/);
    cleanup();
    renderCard(makeFacts());
    expect(text("balance-facts")).toMatch(/Recovery Leave spendable now/);
  });
  it("the form opens on the date the server's facts give and follows the facts' confirmed_through (no client default)", async () => {
    renderCard(makeFacts({ confirmed_through: "2026-12-01" }));
    expect((T("confirm-date") as HTMLInputElement).value).toBe("2026-12-01");
    load.mockResolvedValueOnce({ error: null, facts: makeFacts({ confirmed_through: "2026-12-19" }) });
    changeDate("2026-12-19");
    await waitFor(() => expect((T("confirm-date") as HTMLInputElement).value).toBe("2026-12-19"));
    expect(document.body.textContent).not.toMatch(/or the joining date for a new starter/);
  });
});

describe("B3: reversed dates are shown in the editor and stop the preview", () => {
  const CREDIT = "22222222-2222-4222-8222-222222222222";
  const unclassified = () => makeFacts({ recovery: { spendable: 30, unclassified_days: 5, credits: [{ id: CREDIT, remaining: 5, earned_date: null, expiry_date: null, undated: true, unclassified: true }, { id: "33333333-3333-4333-8333-333333333333", remaining: 25, earned_date: null, expiry_date: null, undated: true, unclassified: false }] } });
  it("classification: earned 10 Dec, expiry 9 Dec shows the problem and never calls the preview", async () => {
    renderCard(unclassified());
    const id = `classify-${CREDIT}`;
    typeInto(`${id}-days-0`, "5");
    typeInto(`${id}-earned-0`, "2026-12-10");
    typeInto(`${id}-expiry-0`, "2026-12-09");
    expect(text(`${id}-row-problem-0`)).toMatch(/earned date \(10 Dec 2026\) is after the expiry date \(9 Dec 2026\)/);
    fireEvent.click(T(`${id}-preview-btn`));
    await waitFor(() => T(`${id}-error`));
    expect(classifyPreview).not.toHaveBeenCalled();
  });
  it("expiry-only and earned-only rows show no problem", () => {
    renderCard(unclassified());
    const id = `classify-${CREDIT}`;
    typeInto(`${id}-days-0`, "5");
    typeInto(`${id}-expiry-0`, "2026-12-09");
    expect(Q(`${id}-row-problem-0`)).toBeNull();
  });
  it("initial entry: a reversed row in the Recovery breakdown is flagged and blocks the preview", async () => {
    renderCard(makeFacts());
    typeInto("recovery-figure", "30");
    typeInto("recovery-days-0", "5");
    typeInto("recovery-earned-0", "2026-12-10");
    typeInto("recovery-expiry-0", "2026-12-09");
    expect(text("recovery-row-problem-0")).toMatch(/after the expiry date/);
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("confirm-error"));
    expect(preview).not.toHaveBeenCalled();
  });
});

describe("B4: the screen after a replay says Already saved with the saved figures", () => {
  const facts = () => makeFacts({ annual: { ledger_net: 10, future_deducted_days: 0, figure_as_of_date: 10, pending_request_days: 0, current: { id: "c-1", confirmed_through: "2026-12-01", hr_figure: 10, posted_delta: 0, resulting_balance: 10, created_at: "2026-12-01T00:00:00Z" } } });
  const pv = (): LeaveBalancePreview => ({
    confirmedThrough: "2026-12-19", evidenceToken: "tok-1", reasonRequired: true, reasonWhy: "Annual Leave already has a confirmation, so this is a correction.", exceptions: [], deductionStatement: "x", facts: facts(),
    annual: { kind: "annual", title: "Annual Leave", current: 10, hrFigure: 12, difference: 2, effectiveDate: "2026-12-19", resultingBalance: 12, alreadyDeducted: 0, grantDue: null, entitlementCovered: 60, basisMissingReason: null, mode: "imported_balance", notes: [], automationNext: "x" },
    recovery: null, basis: { id: "11111111-aaaa-4aaa-8aaa-111111111111", expiresAt: "x" },
    payload: { employeeId: "11111111-1111-4111-8111-111111111111", confirmedThrough: "2026-12-19", annual: { figure: 12, mode: "imported_balance" }, recovery: null },
    reviewed: { annual: { difference: 2, resultingBalance: 12, entitlementCovered: 60, grantDue: 0 }, recovery: null },
  });
  const goToPreview = async () => {
    preview.mockResolvedValue({ error: null, preview: pv() });
    renderCard(facts());
    typeInto("annual-figure", "12");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("confirm-preview"));
    typeInto("confirm-reason", "Corrected after the paper record.");
    fireEvent.click(T("confirm-understood"));
  };
  it("a lost connection on save keeps the same key; the retry that returns the original receipt reads 'Already saved' with the saved figures", async () => {
    await goToPreview();
    confirm.mockRejectedValueOnce(new Error("fetch failed"));
    confirm.mockResolvedValueOnce({ error: null, stale: false, result: { replayed: true, confirmed_through: "2026-12-19", annual: { confirmation_id: "c-2", kind: "annual", posted_delta: 2, resulting_balance: 12, ledger_entry_id: "l-2", status: "confirmed" }, recovery: null } });
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => T("confirm-error"));
    expect(text("confirm-error")).toMatch(/connection was lost/i);
    expect(text("confirm-error")).toMatch(/Press Confirm again/);
    // The button is disabled while the lost save is still settling; under load a click made too early is ignored.
    await waitFor(() => { if ((T("confirm-submit") as HTMLButtonElement).disabled) throw new Error("still settling"); });
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => T("confirm-saved"));
    expect(text("confirm-saved")).toMatch(/Already saved/);
    expect(text("confirm-saved")).toMatch(/\+2 days posted/);
    expect(text("confirm-saved")).toMatch(/balance 12 days/);
    expect(text("confirm-saved")).not.toMatch(/nothing was saved/i);
    expect(confirm.mock.calls[0]![0].idempotencyKey).toBe(confirm.mock.calls[1]![0].idempotencyKey);
  });
  it("a refused changed request shows the sentence and no success", async () => {
    await goToPreview();
    confirm.mockResolvedValueOnce({ error: "This request was already used for different figures: open the Leave card to check what was saved before trying again.", stale: false, result: null });
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => T("confirm-error"));
    expect(text("confirm-error")).toMatch(/open the Leave card to check what was saved/);
    expect(Q("confirm-saved")).toBeNull();
  });
});

describe("B3: the preview of dated Recovery parts shows each part's effective dates", () => {
  it("an earned-only part shows the expiry the database derived, marked as coming from the Recovery window rule", async () => {
    const facts = makeFacts();
    const pv: LeaveBalancePreview = {
      confirmedThrough: "2026-12-19", evidenceToken: "tok-1", reasonRequired: true, reasonWhy: "This changes a Recovery Leave balance that already has history.", exceptions: [], deductionStatement: "x", facts, annual: null, basis: null,
      recovery: { kind: "recovery", title: "Recovery Leave", current: 25, hrFigure: 30, difference: 5, effectiveDate: "2026-12-19", resultingBalance: 30, alreadyDeducted: null, grantDue: null, entitlementCovered: null, basisMissingReason: null, mode: null, notes: [], automationNext: "x",
        parts: [{ days: 5, earnedDate: "2026-11-20", expiryDate: "2027-05-19", note: null, lapsed: false }] },
      payload: { employeeId: facts.employee.id, confirmedThrough: "2026-12-19", annual: null, recovery: { figure: 30, breakdown: [{ days: 5, earned_date: "2026-11-20", expiry_date: null, note: null, reviewed: { days: 5, earned_date: "2026-11-20", expiry_date: "2027-05-19", lapsed: false } }], acknowledgeUnclassified: false } },
      reviewed: { annual: null, recovery: { difference: 5, resultingBalance: 30 } },
    };
    preview.mockResolvedValue({ error: null, preview: pv });
    renderCard(facts);
    typeInto("recovery-figure", "30");
    typeInto("recovery-days-0", "5");
    typeInto("recovery-earned-0", "2026-11-20");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("preview-recovery-part-0"));
    expect(text("preview-recovery-part-0")).toMatch(/Part 1: 5 days, earned 20 Nov 2026, expires 19 May 2027 \(from the Recovery window rule\)/);
    // the save sends the frozen payload, which carries the reviewed dates
    confirm.mockResolvedValue({ error: null, stale: false, result: { replayed: false, confirmed_through: "2026-12-19", annual: null, recovery: { confirmation_id: "c", kind: "recovery", posted_delta: 5, resulting_balance: 30, ledger_entry_id: "l", status: "confirmed" } } });
    typeInto("confirm-reason", "Paper record.");
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0]![0].recovery.breakdown[0].reviewed).toEqual({ days: 5, earned_date: "2026-11-20", expiry_date: "2027-05-19", lapsed: false });
  });
});
