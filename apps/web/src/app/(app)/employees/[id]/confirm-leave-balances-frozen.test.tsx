/**
 * @vitest-environment jsdom
 */
// QA 1a (PR #131): HR must never be able to save figures other than the ones the preview showed. Fictional data. MOCKED: next/navigation and the server actions
// (the real actions are tested in leaveBalanceConfirmation.test.ts); the preview and facts replies are held back by hand to reproduce the race.
import { cleanup, fireEvent, render, screen, waitFor as rtlWaitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFacts } from "@/lib/hr/leaveBalanceFixtures";
import type { LeaveBalancePreview } from "@/lib/hr/leaveBalances";

vi.setConfig({ testTimeout: 20000 });
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const preview = vi.fn();
const confirm = vi.fn();
const load = vi.fn();
vi.mock("@/lib/actions/leaveBalanceConfirmation", () => ({
  previewLeaveBalanceConfirmation: (...a: unknown[]) => preview(...a),
  confirmLeaveBalances: (...a: unknown[]) => confirm(...a),
  loadLeaveBalanceFacts: (...a: unknown[]) => load(...a),
  classifyRecoveryCredit: vi.fn(),
  previewRecoveryClassification: vi.fn(),
}));
import { ConfirmLeaveBalancesCard } from "./confirm-leave-balances-form";

const waitFor = <R,>(fn: () => R | Promise<R>) => rtlWaitFor(fn, { timeout: 5000 });
const T = (id: string) => screen.getByTestId(id);
const FIELD: Record<string, string> = { annual: "annual-figure", recovery: "recovery-figure" };
const type = (field: "annual" | "recovery", value: string) => fireEvent.change(T(FIELD[field]!), { target: { value } });
const enabled = (id: string) => waitFor(() => { if ((T(id) as HTMLButtonElement).disabled) throw new Error("still disabled"); });
const deferred = <V,>() => { let resolve!: (v: V) => void; const promise = new Promise<V>((r) => { resolve = r; }); return { promise, resolve }; };

function previewFor(figure: number, facts = makeFacts(), over: Partial<LeaveBalancePreview> = {}): LeaveBalancePreview {
  return {
    confirmedThrough: facts.confirmed_through, evidenceToken: "tok-1", reasonRequired: false, reasonWhy: null, exceptions: [], deductionStatement: "x", facts,
    annual: { kind: "annual", title: "Annual Leave", current: 18, hrFigure: figure, difference: figure - 18, effectiveDate: facts.confirmed_through, resultingBalance: figure - 2, alreadyDeducted: 2, grantDue: null, entitlementCovered: 60, basisMissingReason: null, mode: "imported_balance", notes: [], automationNext: "n" },
    recovery: null,
    basis: { id: "basis-1", expiresAt: "2026-12-19T12:00:00Z" },
    payload: { employeeId: facts.employee.id, confirmedThrough: facts.confirmed_through, annual: { figure, mode: "imported_balance" }, recovery: null },
    reviewed: { annual: { difference: figure - 18, resultingBalance: figure - 2, entitlementCovered: 60, grantDue: 0 }, recovery: null },
    ...over,
  };
}
const ok = { error: null, stale: false, result: { replayed: false, confirmed_through: "2026-12-19", annual: { confirmation_id: "c1", kind: "annual", posted_delta: 0, resulting_balance: 18, ledger_entry_id: null, status: "confirmed" }, recovery: null } };
const renderCard = (facts = makeFacts()) => render(<ConfirmLeaveBalancesCard facts={facts} employeeName="Test Person" companyName="Test Co" open />);

beforeEach(() => { preview.mockReset(); confirm.mockReset(); load.mockReset(); confirm.mockResolvedValue(ok); });
afterEach(cleanup);

describe("a preview reply that arrives after an edit", () => {
  it("is discarded: preview 12, edit to 11 before the reply, and 11 can never be saved after reviewing 12", async () => {
    const d = deferred<{ error: null; preview: LeaveBalancePreview }>();
    preview.mockReturnValueOnce(d.promise);
    renderCard();
    type("annual", "12");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview.mock.calls[0]![0]).toMatchObject({ annual: { figure: 12 } });
    type("annual", "11");
    d.resolve({ error: null, preview: previewFor(12) });
    await waitFor(() => T("confirm-notice"));
    // The stale 12 is never shown as something to confirm, and the typed 11 is still in the field.
    expect(screen.queryByTestId("confirm-preview")).toBeNull();
    expect(screen.queryByTestId("preview-annual-hr")).toBeNull();
    expect((T("annual-figure") as HTMLInputElement).value).toBe("11");
    expect(T("confirm-notice").textContent).toMatch(/changed .* preview again/i);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("a fresh preview of 11 is then the only thing that can be confirmed, with exactly the frozen payload", async () => {
    const d = deferred<{ error: null; preview: LeaveBalancePreview }>();
    preview.mockReturnValueOnce(d.promise).mockResolvedValueOnce({ error: null, preview: previewFor(11) });
    renderCard();
    type("annual", "12");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    type("annual", "11");
    d.resolve({ error: null, preview: previewFor(12) });
    await waitFor(() => T("confirm-notice"));
    await enabled("preview-submit");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("preview-annual-hr"));
    expect(T("preview-annual-hr").textContent).toBe("11 days");
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]![0]).toMatchObject({ annual: { figure: 11, mode: "imported_balance" }, basisId: "basis-1", evidenceToken: "tok-1" });
  });

  it("an edit of the mode, the Recovery figure or the breakdown during the wait also discards the reply", async () => {
    const d = deferred<{ error: null; preview: LeaveBalancePreview }>();
    preview.mockReturnValueOnce(d.promise);
    renderCard();
    type("annual", "12");
    type("recovery", "25");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    type("recovery", "24");
    d.resolve({ error: null, preview: previewFor(12) });
    await waitFor(() => expect(screen.queryByTestId("confirm-notice")).not.toBeNull());
    expect(screen.queryByTestId("confirm-preview")).toBeNull();
  });
});

describe("what is confirmed is the frozen preview, not the live form", () => {
  it("sends the payload, basis, evidence token and the reviewed results of the preview that was shown", async () => {
    preview.mockResolvedValueOnce({ error: null, preview: previewFor(12) });
    renderCard();
    type("annual", "12");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("confirm-preview"));
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    const sent = confirm.mock.calls[0]![0];
    expect(sent).toMatchObject({ employeeId: previewFor(12).payload.employeeId, confirmedThrough: "2026-12-19", annual: { figure: 12, mode: "imported_balance" }, recovery: null, basisId: "basis-1", evidenceToken: "tok-1", understood: true });
    expect(sent.reviewed).toEqual(previewFor(12).reviewed);
    // The browser never names the database's entitlement fields: only the basis id travels.
    expect(JSON.stringify(sent)).not.toMatch(/entitlement_covered|grant_due/);
  });

  it("a retry of the same frozen preview reuses the idempotency key; a new preview gets a new one", async () => {
    preview.mockResolvedValue({ error: null, preview: previewFor(12) });
    confirm.mockResolvedValueOnce({ error: "Could not save. Try again.", stale: false, result: null }).mockResolvedValueOnce(ok);
    renderCard();
    type("annual", "12");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("confirm-preview"));
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((T("confirm-submit") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(confirm.mock.calls[1]![0].idempotencyKey).toBe(confirm.mock.calls[0]![0].idempotencyKey);
    expect(confirm.mock.calls[1]![0]).toMatchObject({ annual: { figure: 12 }, basisId: "basis-1" });
  });

  it("going back to edit discards the frozen preview: confirming needs a new preview with a new key", async () => {
    preview.mockResolvedValue({ error: null, preview: previewFor(12) });
    renderCard();
    type("annual", "12");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("confirm-preview"));
    await waitFor(() => expect((screen.getByRole("button", { name: /Back to edit/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: /Back to edit/ }));
    expect(screen.queryByTestId("confirm-submit")).toBeNull();
    type("annual", "11");
    await enabled("preview-submit");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
    expect(preview.mock.calls[1]![0]).toMatchObject({ annual: { figure: 11 } });
  });

  it("a refusal that says the result or entitlement basis changed returns to the form and asks for a new preview", async () => {
    preview.mockResolvedValueOnce({ error: null, preview: previewFor(12) });
    confirm.mockResolvedValueOnce({ error: "The entitlement figures changed or expired since the preview. Preview again before confirming.", stale: true, result: null });
    renderCard();
    type("annual", "12");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("confirm-preview"));
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => T("confirm-stale"));
    expect(T("confirm-error").textContent).toMatch(/Preview again/);
    expect(screen.queryByTestId("confirm-submit")).toBeNull();
  });
});

describe("date-facts loads are sequenced", () => {
  it("a slow load for an older date cannot overwrite a newer one", async () => {
    const slow = deferred<{ error: null; facts: ReturnType<typeof makeFacts> }>();
    const fast = deferred<{ error: null; facts: ReturnType<typeof makeFacts> }>();
    load.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    renderCard();
    fireEvent.change(T("confirm-date"), { target: { value: "2026-12-10" } });
    fireEvent.change(T("confirm-date"), { target: { value: "2026-12-15" } });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    fast.resolve({ error: null, facts: makeFacts({ confirmed_through: "2026-12-15" }) });
    await waitFor(() => expect((T("confirm-date") as HTMLInputElement).value).toBe("2026-12-15"));
    slow.resolve({ error: null, facts: makeFacts({ confirmed_through: "2026-12-10" }) });
    await new Promise((r) => setTimeout(r, 50));
    expect((T("confirm-date") as HTMLInputElement).value).toBe("2026-12-15");
  });

  it("a date load that returns while a preview is in flight does not let that preview win", async () => {
    const d = deferred<{ error: null; preview: LeaveBalancePreview }>();
    preview.mockReturnValueOnce(d.promise);
    load.mockResolvedValueOnce({ error: null, facts: makeFacts({ confirmed_through: "2026-12-10" }) });
    renderCard();
    type("annual", "12");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    fireEvent.change(T("confirm-date"), { target: { value: "2026-12-10" } });
    d.resolve({ error: null, preview: previewFor(12) });
    await waitFor(() => expect(load).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("confirm-preview")).toBeNull();
  });
});
