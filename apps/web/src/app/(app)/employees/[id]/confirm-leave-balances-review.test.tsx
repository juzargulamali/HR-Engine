/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor as rtlWaitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFacts } from "@/lib/hr/leaveBalanceFixtures";
import type { LeaveBalancePreview } from "@/lib/hr/leaveBalances";
import { parseReviews, type BalanceChangeReviews } from "@/lib/hr/leaveBalanceReview";

// HR Batch 1 (Q27, Session A F3, LEAVE-13): the second-reviewer step on the Confirm leave balances card.
// MOCKED: next/navigation's router and the server actions. The database rules (one person can never both prepare and approve, nobody decides their own
// balance, another company's HR is refused, a change posts once) are proven in packages/rls-tests/test/hr_leave_balance_change_review.rls.test.ts.
vi.setConfig({ testTimeout: 20000 });
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const preview = vi.fn();
const confirm = vi.fn();
vi.mock("@/lib/actions/leaveBalanceConfirmation", () => ({
  previewLeaveBalanceConfirmation: (...a: unknown[]) => preview(...a),
  confirmLeaveBalances: (...a: unknown[]) => confirm(...a),
  loadLeaveBalanceFacts: vi.fn(),
  classifyRecoveryCredit: vi.fn(),
  previewRecoveryClassification: vi.fn(),
}));
const prepare = vi.fn();
const decide = vi.fn();
vi.mock("@/lib/actions/leaveBalanceReview", () => ({
  prepareLeaveBalanceChange: (...a: unknown[]) => prepare(...a),
  decideLeaveBalanceChange: (...a: unknown[]) => decide(...a),
  prepareLeaveAdjustment: vi.fn(),
  loadLeaveBalanceChangeReviews: vi.fn(),
}));

import { ConfirmLeaveBalancesCard } from "./confirm-leave-balances-form";

const waitFor = <R,>(fn: () => R | Promise<R>) => rtlWaitFor(fn, { timeout: 5000 });
const T = (id: string) => screen.getByTestId(id);
const Q = (id: string) => screen.queryByTestId(id);
const facts = makeFacts();

function previewFor(over: Partial<LeaveBalancePreview> = {}): LeaveBalancePreview {
  return {
    confirmedThrough: facts.confirmed_through, evidenceToken: "tok-1", reasonRequired: false, reasonWhy: null, exceptions: [],
    deductionStatement: "Leave already deducted for approved future absences is not subtracted again: only the difference is posted.", facts,
    annual: { kind: "annual", title: "Annual Leave", current: 18, hrFigure: 16, difference: -2, effectiveDate: facts.confirmed_through, resultingBalance: 18, alreadyDeducted: 2, grantDue: null, entitlementCovered: 60, basisMissingReason: null, mode: "imported_balance", notes: [], automationNext: "" },
    recovery: null,
    basis: { id: "11111111-aaaa-4aaa-8aaa-111111111111", expiresAt: "2026-12-19T12:00:00Z" },
    payload: { employeeId: facts.employee.id, confirmedThrough: facts.confirmed_through, annual: { figure: 16, mode: "imported_balance" }, recovery: null },
    reviewed: { annual: { difference: 2, resultingBalance: 18, entitlementCovered: 60, grantDue: 0 }, recovery: null },
    ...over,
  } as LeaveBalancePreview;
}
const waitingRow = (o: Record<string, unknown> = {}) => ({
  id: "rv-1", employee_id: facts.employee.id, source: "confirmation", leave_kind: "annual", leave_type_code: "annual", effective_date: facts.confirmed_through, mode: "imported_balance",
  current_figure: 18, proposed_figure: 16, difference: -2, request: null, leave_request_id: null, reason: "Fictional reason", reference: "Fictional leave card 12", status: "waiting",
  prepared_by: "u-1", prepared_at: "2027-01-10T08:00:00Z", prepared_by_name: "Fictional Preparer", decided_by: null, decided_at: null, decided_by_name: null, decision_note: null,
  viewer_is_preparer: false, viewer_is_employee: false, advance_outstanding: null, ...o,
});
const reviews = (waiting: unknown[] = [], recent: unknown[] = [], other = true) => parseReviews({ waiting, recent, other_reviewer_exists: other }) as BalanceChangeReviews;
const renderCard = (extra: Partial<Parameters<typeof ConfirmLeaveBalancesCard>[0]> = {}) =>
  render(<ConfirmLeaveBalancesCard facts={facts} employeeName="Test Person" companyName="Test Co" open reviews={reviews()} {...extra} />);
const toPreview = async () => {
  fireEvent.change(screen.getByLabelText(/Annual Leave balance through/), { target: { value: "20" } });
  fireEvent.click(T("preview-submit"));
  await waitFor(() => expect(T("confirm-preview")).toBeTruthy());
};

beforeEach(() => {
  refresh.mockReset(); preview.mockReset(); confirm.mockReset(); prepare.mockReset(); decide.mockReset();
  preview.mockResolvedValue({ error: null, preview: previewFor() });
  confirm.mockResolvedValue({ error: null, stale: false, result: { replayed: false, confirmed_through: facts.confirmed_through, annual: { confirmation_id: "c1", kind: "annual", posted_delta: 2, resulting_balance: 18, ledger_entry_id: "l1", status: "confirmed" }, recovery: null } });
  prepare.mockResolvedValue({ error: null, review: reviews([waitingRow({ viewer_is_preparer: true })]).waiting[0], reviews: reviews([waitingRow({ viewer_is_preparer: true })]).waiting });
  decide.mockResolvedValue({ error: null, review: null });
});
afterEach(cleanup);

// Database update 114 (Round A decision 3): a second HR Admin is no longer required. A loss of days is sent for the employee's review; an increase is confirmed directly.
describe("a figure that takes days away is sent for review; the person who typed it cannot post it yet", () => {
  it("the preview offers Send for the employee's review (no Confirm button), needs a reason and a reference, and sends exactly the previewed figures", async () => {
    renderCard();
    await toPreview();
    expect(T("review-needed").textContent).toMatch(/Annual Leave: .2 days against the ledger\..*takes days away, so the employee reviews it.*Sending posts nothing/);
    expect(Q("confirm-submit")).toBeNull();
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-send-review"));
    expect(T("confirm-error").textContent).toMatch(/A reason is required/);
    fireEvent.change(T("confirm-reason"), { target: { value: "Fictional: card shows 16" } });
    fireEvent.click(T("confirm-send-review"));
    expect(T("confirm-error").textContent).toMatch(/A reference is required/);
    expect(prepare).not.toHaveBeenCalled();
    fireEvent.change(T("confirm-reference"), { target: { value: "Fictional leave card 12" } });
    fireEvent.click(T("confirm-send-review"));
    await waitFor(() => expect(T("confirm-sent-for-review")).toBeTruthy());
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0]![0]).toMatchObject({ employeeId: facts.employee.id, confirmedThrough: facts.confirmed_through, annual: { figure: 16, mode: "imported_balance" }, recovery: null, reason: "Fictional: card shows 16", reference: "Fictional leave card 12", evidenceToken: "tok-1" });
    expect(confirm).not.toHaveBeenCalled();           // nothing is confirmed or posted by the person who prepared it
    expect(T("confirm-sent-for-review").textContent).toMatch(/employee's review/i);
  });

  it("a refused send keeps everything typed and shows the refusal", async () => {
    prepare.mockResolvedValue({ error: "You cannot confirm or change your own leave balance. Another HR Admin of your company must do it.", review: null });
    renderCard();
    await toPreview();
    fireEvent.click(T("confirm-understood"));
    fireEvent.change(T("confirm-reason"), { target: { value: "Fictional reason" } });
    fireEvent.change(T("confirm-reference"), { target: { value: "Fictional ref" } });
    fireEvent.click(T("confirm-send-review"));
    await waitFor(() => expect(T("confirm-error").textContent).toMatch(/your own leave balance/));
    expect((T("confirm-reason") as HTMLTextAreaElement).value).toBe("Fictional reason");
    expect((T("confirm-reference") as HTMLInputElement).value).toBe("Fictional ref");
    expect(Q("confirm-sent-for-review")).toBeNull();
  });

  it("a figure that matches the ledger needs no second reviewer", async () => {
    preview.mockResolvedValue({ error: null, preview: previewFor({ annual: { ...previewFor().annual!, hrFigure: 18, difference: 0 } }) });
    renderCard();
    await toPreview();
    expect(Q("review-needed")).toBeNull();
    await waitFor(() => expect(T("confirm-submit").textContent).toBe("Confirm leave balances"));
  });

  it("the preparer sees their own change waiting on the same card and cannot confirm it", async () => {
    renderCard({ reviews: reviews([waitingRow({ viewer_is_preparer: true })]) });
    expect(T("balance-review-what").textContent).toBe("Annual Leave balance confirmed at 16 days: 18 to 16 days (−2 days).");
    expect(T("balance-review-next").textContent).toMatch(/^This takes days away, so it waits for the employee to confirm it/);
    await toPreview();
    expect(T("review-own").textContent).toMatch(/waiting for the employee to confirm it, or for an independent review/);
    expect(Q("confirm-submit")).toBeNull();
    expect(Q("confirm-send-review")).toBeNull();
  });

  it("the second reviewer confirming the same figures approves them", async () => {
    renderCard({ reviews: reviews([waitingRow()]) });
    expect(T("balance-review-next").textContent).toMatch(/^You can review this/);
    await toPreview();
    expect(T("review-approving").textContent).toMatch(/Fictional Preparer prepared this Annual Leave figure \(reason: Fictional reason; reference: Fictional leave card 12\)/);
    await waitFor(() => expect(T("confirm-submit").textContent).toBe("Approve and confirm")); // "Saving…" while the preview call is still settling
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(prepare).not.toHaveBeenCalled();
  });

  it("a second reviewer who types another figure is told so and cannot confirm it", async () => {
    renderCard({ reviews: reviews([waitingRow({ proposed_figure: 21, difference: 3 })]) });
    await toPreview();
    expect(T("review-different").textContent).toMatch(/Fictional Preparer sent a different Annual Leave figure for review \(21 days/);
    expect(Q("confirm-submit")).toBeNull();
  });
});

describe("could not load is never shown as nothing waiting", () => {
  it("a failed read of the waiting changes says so on the card", () => {
    renderCard({ reviews: null, reviewsError: "Could not load the balance changes waiting for review." });
    expect(T("balance-reviews-load-failed").textContent).toMatch(/Could not load the balance changes waiting for review/);
    expect(Q("balance-review-what")).toBeNull();
  });
  it("with nothing waiting the panel shows no waiting change", () => {
    renderCard();
    expect(Q("balance-review-what")).toBeNull();
    expect(Q("balance-reviews-load-failed")).toBeNull();
  });

  it("an increase is confirmed by the one HR Admin, with no review step", async () => {
    preview.mockResolvedValue({ error: null, preview: previewFor({ annual: { ...previewFor().annual!, hrFigure: 20, difference: 2 } }) });
    renderCard();
    await toPreview();
    expect(Q("review-needed")).toBeNull();
    await waitFor(() => expect(T("confirm-submit").textContent).toBe("Confirm leave balances"));
  });
});
