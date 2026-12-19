/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor as rtlWaitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFacts } from "@/lib/hr/leaveBalanceFixtures";
import type { LeaveBalancePreview } from "@/lib/hr/leaveBalances";

// MOCKED: next/navigation's router and the three server actions (their real behaviour is tested in leaveBalanceConfirmation.test.ts). No database is involved.
vi.setConfig({ testTimeout: 20000 });   // the workers share one machine; the async action round trips can be slow under load
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const preview = vi.fn();
const confirm = vi.fn();
const load = vi.fn();
const classify = vi.fn();
vi.mock("@/lib/actions/leaveBalanceConfirmation", () => ({
  previewLeaveBalanceConfirmation: (...a: unknown[]) => preview(...a),
  confirmLeaveBalances: (...a: unknown[]) => confirm(...a),
  loadLeaveBalanceFacts: (...a: unknown[]) => load(...a),
  classifyRecoveryCredit: (...a: unknown[]) => classify(...a),
}));

import { ConfirmLeaveBalancesCard } from "./confirm-leave-balances-form";

// Generous timeout: the workers share one machine and the first action round trip can be slow under load.
const waitFor = <R,>(fn: () => R | Promise<R>) => rtlWaitFor(fn, { timeout: 5000 });
const T = (id: string) => screen.getByTestId(id);
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

function previewFor(facts = makeFacts(), over: Partial<LeaveBalancePreview> = {}): LeaveBalancePreview {
  return {
    confirmedThrough: facts.confirmed_through, evidenceToken: "tok-1", reasonRequired: false, reasonWhy: null, exceptions: [],
    deductionStatement: "Leave already deducted for approved future absences is not subtracted again: only the difference is posted.", facts,
    annual: { kind: "annual", title: "Annual Leave", current: 18, hrFigure: 20, difference: 2, effectiveDate: "2026-12-19", resultingBalance: 18, alreadyDeducted: 2, grantDue: null, entitlementCovered: 60, basisMissingReason: null, mode: "imported_balance", notes: ["Imported balance: the figure already includes any entitlement."], automationNext: "Only entitlement earned after 19 Dec 2026 is added." },
    recovery: null,
    ...over,
  };
}
const renderCard = (facts = makeFacts(), extra: Partial<Parameters<typeof ConfirmLeaveBalancesCard>[0]> = {}) =>
  render(<ConfirmLeaveBalancesCard facts={facts} employeeName="Test Person" companyName="Test Co" open {...extra} />);

beforeEach(() => {
  refresh.mockReset(); preview.mockReset(); confirm.mockReset(); load.mockReset(); classify.mockReset();
  preview.mockResolvedValue({ error: null, preview: previewFor() });
  confirm.mockResolvedValue({ error: null, stale: false, result: { replayed: false, confirmed_through: "2026-12-19", annual: { confirmation_id: "c1", kind: "annual", posted_delta: 2, resulting_balance: 18, ledger_entry_id: "l1", status: "confirmed" }, recovery: null } });
});
afterEach(cleanup);

describe("facts the form shows", () => {
  it("hire date, country, balances, already-deducted days and pending requests (separately) come from the facts", () => {
    renderCard();
    expect(T("fact-hire-date").textContent).toBe("1 Jan 2024");
    expect(T("fact-country").textContent).toBe("AE");
    expect(T("fact-annual-net").textContent).toBe("16 days");
    expect(T("fact-recovery-spendable").textContent).toBe("25 days");
    expect(T("fact-future-deducted").textContent).toBe("2 days");
    expect(T("fact-pending-days").textContent).toBe("1 day");
    expect(T("opening-balances-card").getAttribute("id")).toBe("opening-balances");
    expect(T("opening-balances-card").textContent).toContain("Confirm leave balances");
  });
  it("shows Pending, Confirmed and Needs review in words, with the reasons", () => {
    renderCard(makeFacts({ annual: { status: "confirmed" }, recovery: { status: "needs_review", reasons: ["Some Recovery days have no dates."] } }));
    expect(T("status-annual").textContent).toContain("Confirmed");
    expect(T("status-recovery").textContent).toContain("Needs review");
    expect(T("status-overall").textContent).toContain("Needs review");
    expect(screen.getByText("Some Recovery days have no dates.")).toBeTruthy();
    cleanup();
    renderCard(makeFacts());
    expect(T("status-annual").textContent).toContain("Pending");
  });
  it("defaults the confirmation date to the facts' date and limits it to hire..local today", () => {
    renderCard();
    const d = T("confirm-date") as HTMLInputElement;
    expect(d.value).toBe("2026-12-19");
    expect(d.min).toBe("2024-01-01");
    expect(d.max).toBe("2026-12-19");
  });
  it("shows the automation status line and says when it could not load", () => {
    renderCard(makeFacts(), { automationLines: ["Annual Leave accrual: off. Nothing is posted automatically until the owner switches it on."] });
    expect(T("automation-status").textContent).toMatch(/off\. Nothing is posted automatically/);
    cleanup();
    renderCard(makeFacts(), { automationError: "Could not load the automation status." });
    expect(T("automation-error").textContent).toMatch(/Could not load/);
  });
});

describe("entering figures", () => {
  it("blank is not confirmed: with nothing typed it refuses and never calls the preview", async () => {
    renderCard();
    fireEvent.click(T("preview-submit"));
    expect(T("confirm-error").textContent).toMatch(/A blank field is left unconfirmed; type 0 to confirm zero/);
    expect(preview).not.toHaveBeenCalled();
  });
  it("an explicit 0 is a confirmed zero and is sent; the blank kind is sent as null", async () => {
    renderCard();
    type(/Annual Leave days remaining/, "0");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalled());
    expect(preview.mock.calls[0]![0]).toMatchObject({ annual: { figure: 0, mode: "imported_balance" }, recovery: null, confirmedThrough: "2026-12-19" });
  });
  it("a figure that is not a number is refused in words", () => {
    renderCard();
    type(/Annual Leave days remaining/, "-3");
    fireEvent.click(T("preview-submit"));
    expect(T("confirm-error").textContent).toMatch(/Annual days: enter a number/);
  });
  it("a fresh starter gets the 0 and 0 shortcut and an explicit fresh-start versus imported choice in plain words", async () => {
    const f = makeFacts({ confirmed_through: "2026-12-19", employee: { hire_date: "2026-12-19" }, annual: { has_ledger_history: false, fresh_start_allowed: true, ledger_net: 0, figure_as_of_date: 0, future_deducted_days: 0 }, recovery: { spendable: 0, credits: [], undated_days: 0 } });
    renderCard(f);
    fireEvent.click(T("fresh-start-shortcut"));
    expect((screen.getByLabelText(/Annual Leave days remaining/) as HTMLInputElement).value).toBe("0");
    expect((screen.getByLabelText(/Recovery Leave days remaining/) as HTMLInputElement).value).toBe("0");
    expect(T("mode-choice").textContent).toMatch(/already include the entitlement due on the joining date/);
    expect(T("mode-choice").textContent).toMatch(/Add the entitlement due on the joining date/);
    expect((T("mode-fresh") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalled());
    expect(preview.mock.calls[0]![0]).toMatchObject({ annual: { figure: 0, mode: "fresh_start" }, recovery: { figure: 0 } });
  });
  it("requires the person to choose when a fresh start is possible", () => {
    const f = makeFacts({ employee: { hire_date: "2026-12-19" }, annual: { has_ledger_history: false, fresh_start_allowed: true } });
    renderCard(f);
    type(/Annual Leave days remaining/, "0");
    fireEvent.click(T("preview-submit"));
    expect(T("confirm-error").textContent).toMatch(/Choose whether the Annual figure already includes/);
  });
  it("an ordinary form does not offer fresh start or a Recovery breakdown", () => {
    renderCard();
    expect(screen.queryByTestId("mode-choice")).toBeNull();
    type(/Recovery Leave days remaining/, "25");
    expect(screen.queryByTestId("recovery-breakdown-section")).toBeNull();
    type(/Recovery Leave days remaining/, "20");
    expect(screen.queryByTestId("recovery-breakdown-section")).toBeNull();
  });
  it("explains a past date that cannot be rebuilt, and offers to confirm today's figure", async () => {
    load.mockResolvedValue({ error: null, facts: makeFacts({ confirmed_through: "2026-06-01", annual: { reconstructable: false, reconstruct_note: "Later leave exists, so confirm the figure the person has today instead." } }) });
    renderCard();
    fireEvent.change(T("confirm-date"), { target: { value: "2026-06-01" } });
    await waitFor(() => expect(T("past-date-note").textContent).toMatch(/confirm the figure the person has today instead/));
    expect(load).toHaveBeenCalledWith({ employeeId: "11111111-1111-4111-8111-111111111111", confirmedThrough: "2026-06-01" });
  });
});

describe("Recovery breakdown", () => {
  const raise = () => { renderCard(); type(/Recovery Leave days remaining/, "30"); };
  it("appears only when the HR figure exceeds the spendable balance, and shows what is still to allocate", () => {
    raise();
    expect(T("recovery-breakdown-section").textContent).toMatch(/5 days more Recovery days than are spendable/);
    expect(T("recovery-allocated").textContent).toMatch(/0 days of 5 days classified, 5 days still to allocate/);
    fireEvent.change(T("recovery-days-0"), { target: { value: "3" } });
    expect(T("recovery-allocated").textContent).toMatch(/3 days of 5 days classified, 2 days still to allocate/);
    fireEvent.click(screen.getByText("Add a row"));
    fireEvent.change(T("recovery-days-1"), { target: { value: "2" } });
    expect(T("recovery-allocated").textContent).toMatch(/matches/);
  });
  it("the 'I have no dates' choice replaces the rows and is sent as acknowledge_unclassified", async () => {
    raise();
    fireEvent.click(T("recovery-unclassified"));
    expect(screen.queryByTestId("recovery-breakdown")).toBeNull();
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalled());
    expect(preview.mock.calls[0]![0].recovery).toEqual({ figure: 30, breakdown: [], acknowledgeUnclassified: true });
  });
  it("sends the rows with earned and expiry dates", async () => {
    raise();
    fireEvent.change(T("recovery-days-0"), { target: { value: "5" } });
    fireEvent.change(T("recovery-earned-0"), { target: { value: "2026-06-01" } });
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalled());
    expect(preview.mock.calls[0]![0].recovery.breakdown).toEqual([{ days: 5, earned_date: "2026-06-01", expiry_date: null, note: null }]);
  });
  it("refuses to preview with no rows and no unclassified choice", () => {
    raise();
    fireEvent.click(T("preview-submit"));
    expect(T("confirm-error").textContent).toMatch(/5 days higher than the spendable balance/);
    expect(preview).not.toHaveBeenCalled();
  });
});

describe("preview and deliberate confirmation", () => {
  const toPreview = async (p: LeaveBalancePreview = previewFor()) => {
    preview.mockResolvedValue({ error: null, preview: p });
    renderCard();
    type(/Annual Leave days remaining/, "20");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => { T("confirm-preview"); expect((T("confirm-submit") as HTMLButtonElement).disabled).toBe(false); });
  };
  it("shows current amount, HR figure, signed difference, effective date, resulting balance and the already-deducted wording", async () => {
    await toPreview();
    expect(T("preview-annual-current").textContent).toBe("18 days");
    expect(T("preview-annual-hr").textContent).toBe("20 days");
    expect(T("preview-annual-difference").textContent).toBe("+2 days");
    expect(T("preview-annual-date").textContent).toBe("19 Dec 2026");
    expect(T("preview-annual-result").textContent).toBe("18 days");
    expect(T("preview-already-deducted").textContent).toBe("2 days (not subtracted again)");
    expect(T("deduction-statement").textContent).toMatch(/not subtracted again/);
    expect(T("preview-annual-next").textContent).toMatch(/Only entitlement earned after/);
    expect(T("confirm-preview").textContent).toMatch(/Do not approve a real leave request to test this/);
  });
  it("shows a negative signed difference and a zero difference in words", async () => {
    await toPreview(previewFor(makeFacts(), { annual: { ...previewFor().annual!, difference: -3, hrFigure: 15 } }));
    expect(T("preview-annual-difference").textContent).toBe("-3 days");
    cleanup();
    await toPreview(previewFor(makeFacts(), { annual: { ...previewFor().annual!, difference: 0 } }));
    expect(T("preview-annual-difference").textContent).toMatch(/nothing is posted; the confirmation is still recorded/);
  });
  it("lists exceptions", async () => {
    await toPreview(previewFor(makeFacts(), { exceptions: ["Annual Leave: a manual adjustment has no explanation."] }));
    expect(T("preview-exceptions").textContent).toMatch(/manual adjustment/);
  });
  it("nothing is saved until the box is ticked; ticking it saves once with the evidence token, the reason and a stable idempotency key", async () => {
    await toPreview();
    fireEvent.click(T("confirm-submit"));
    expect(confirm).not.toHaveBeenCalled();
    expect(T("confirm-error").textContent).toMatch(/Tick the box/);
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    fireEvent.click(T("confirm-submit"));   // a double tap
    await waitFor(() => T("confirm-saved"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]![0]).toMatchObject({ evidenceToken: "tok-1", understood: true, annual: { figure: 20, mode: "imported_balance" } });
    expect(String(confirm.mock.calls[0]![0].idempotencyKey).length).toBeGreaterThan(8);
    expect(T("confirm-saved").textContent).toMatch(/Saved\..*\+2 days posted, balance 18 days/);
    expect(refresh).toHaveBeenCalled();
  });
  it("a required reason blocks saving until it is typed", async () => {
    await toPreview(previewFor(makeFacts(), { reasonRequired: true, reasonWhy: "This changes an Annual Leave balance that already has history." }));
    expect(T("confirm-preview").textContent).toMatch(/Reason \(required, kept in the audit history\)/);
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    expect(confirm).not.toHaveBeenCalled();
    expect(T("confirm-error").textContent).toMatch(/A reason is required/);
    fireEvent.change(T("confirm-reason"), { target: { value: "Checked with the signed paper record." } });
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => T("confirm-saved"));
    expect(confirm.mock.calls[0]![0].reason).toBe("Checked with the signed paper record.");
  });
  it("a failed save shows the error, never success, and the same key is reused on retry", async () => {
    await toPreview();
    confirm.mockResolvedValueOnce({ error: "Could not save. Nothing was changed that you can rely on.", stale: false, result: null });
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => expect(T("confirm-error").textContent).toMatch(/Could not save/));
    expect(screen.queryByTestId("confirm-saved")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() => expect((T("confirm-submit") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => T("confirm-saved"));
    expect(confirm.mock.calls[0]![0].idempotencyKey).toBe(confirm.mock.calls[1]![0].idempotencyKey);
  });
  it("a stale refusal shows the database's reason and a safe reload that keeps the typed figures", async () => {
    await toPreview();
    confirm.mockResolvedValueOnce({ error: "The balances changed since you opened this. Reload and confirm again.", stale: true, result: null });
    load.mockResolvedValue({ error: null, facts: makeFacts({ annual: { ledger_net: 17, figure_as_of_date: 19 } }) });
    fireEvent.click(T("confirm-understood"));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => T("confirm-stale"));
    expect(T("confirm-error").textContent).toMatch(/The balances changed since you opened this/);
    expect(screen.queryByTestId("confirm-saved")).toBeNull();
    await waitFor(() => expect((screen.getByText("Reload the latest balances") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText("Reload the latest balances"));
    await waitFor(() => T("confirm-edit"));
    expect((screen.getByLabelText(/Annual Leave days remaining/) as HTMLInputElement).value).toBe("20");   // the typed figure survives
    expect(T("fact-annual-net").textContent).toBe("17 days");   // the facts were replaced by the reload
    expect(load).toHaveBeenCalled();
    expect(T("confirm-notice").textContent).toMatch(/preview them again before confirming/);
  });
  it("the preview refusal (for example an unsummed breakdown) is shown and nothing is previewed", async () => {
    preview.mockResolvedValue({ error: "The rows add up to 4 days but 5 days must be classified. They must match exactly.", preview: null });
    renderCard();
    type(/Annual Leave days remaining/, "20");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(T("confirm-error").textContent).toMatch(/must match exactly/));
    expect(screen.queryByTestId("confirm-preview")).toBeNull();
  });
});

describe("Recovery classification of an unclassified amount", () => {
  const withUnclassified = () => makeFacts({ recovery: { unclassified_days: 4, credits: [{ id: "22222222-2222-4222-8222-222222222222", remaining: 4, earned_date: null, expiry_date: null, undated: true, unclassified: true }] } });
  it("shows the unclassified amount and classifies the remaining units once with a reason", async () => {
    classify.mockResolvedValue({ error: null, stale: false, result: { ok: true } });
    load.mockResolvedValue({ error: null, facts: makeFacts() });
    renderCard(withUnclassified());
    expect(T("unclassified-credits").textContent).toMatch(/Unclassified Recovery Leave: 4 days for review/);
    const form = T("classify-22222222-2222-4222-8222-222222222222");
    fireEvent.change(T("classify-22222222-2222-4222-8222-222222222222-days-0"), { target: { value: "4" } });
    fireEvent.change(T("classify-22222222-2222-4222-8222-222222222222-earned-0"), { target: { value: "2026-05-01" } });
    fireEvent.submit(form);
    expect(classify).not.toHaveBeenCalled();   // a reason is required
    fireEvent.change(form.querySelector('input[maxlength="500"]')!, { target: { value: "Found in the 2026 register." } });
    fireEvent.submit(form);
    await waitFor(() => expect(classify).toHaveBeenCalledTimes(1));
    expect(classify.mock.calls[0]![0]).toMatchObject({ creditId: "22222222-2222-4222-8222-222222222222", reason: "Found in the 2026 register.", evidenceToken: "tok-1", breakdown: [{ days: 4, earned_date: "2026-05-01", expiry_date: null, note: null }] });
  });
  it("a failed classification shows the error and no success", async () => {
    classify.mockResolvedValue({ error: "The breakdown must add up to the remaining days.", stale: false, result: null });
    renderCard(withUnclassified());
    const form = T("classify-22222222-2222-4222-8222-222222222222");
    fireEvent.change(form.querySelector('input[maxlength="500"]')!, { target: { value: "Reason." } });
    fireEvent.submit(form);
    await waitFor(() => expect(form.textContent).toMatch(/must add up to the remaining days/));
    expect(load).not.toHaveBeenCalled();
  });
});

describe("phone layout (390px): stacked, 44px touch targets, no horizontal scroll", () => {
  it("every control carries the 44px height class and buttons go full width on a phone", () => {
    renderCard();
    expect(T("confirm-date").className).toMatch(/\bh-11\b/);
    expect(T("annual-figure").className).toMatch(/\bh-11\b/);
    expect(T("recovery-figure").className).toMatch(/\bh-11\b/);
    expect(T("preview-submit").className).toMatch(/\bmin-h-11\b/);
    expect(T("preview-submit").className).toMatch(/\bw-full\b/);
    expect(T("opening-balances-card").querySelector("summary")!.className).toMatch(/\bmin-h-11\b/);
    // two columns only from the sm breakpoint; one stacked column below it
    expect(T("balance-facts").className).toMatch(/\bsm:grid-cols-2\b/);
    expect(T("balance-facts").className).not.toMatch(/(^|\s)grid-cols-2/);
    // nothing forces a width wider than the screen
    expect(T("opening-balances-card").outerHTML).not.toMatch(/min-w-\[|w-\[\d{3,}px\]/);
  });
  it("the preview's controls are 44px too (checkbox row, confirm and back)", async () => {
    preview.mockResolvedValue({ error: null, preview: previewFor() });
    renderCard();
    type(/Annual Leave days remaining/, "20");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => { T("confirm-preview"); expect((T("confirm-submit") as HTMLButtonElement).disabled).toBe(false); });
    expect(T("confirm-understood").closest("label")!.className).toMatch(/\bmin-h-11\b/);
    expect(T("confirm-submit").className).toMatch(/\bmin-h-11\b/);
    expect(screen.getByText("Back to edit").className).toMatch(/\bmin-h-11\b/);
    // the checkbox is labelled and the reason field has a label (keyboard and screen-reader access)
    expect(screen.getByLabelText(/I have checked these figures/)).toBeTruthy();
    expect(screen.getByLabelText(/Reason/)).toBeTruthy();
  });
  it("the breakdown editor stacks, labels every field and announces the running total", () => {
    renderCard();
    type(/Recovery Leave days remaining/, "30");
    expect(screen.getByLabelText("Days")).toBeTruthy();
    expect(screen.getByLabelText("Date earned")).toBeTruthy();
    expect(screen.getByLabelText("Or documented expiry date")).toBeTruthy();
    expect(T("recovery-allocated").getAttribute("aria-live")).toBe("polite");
    expect(T("recovery-days-0").className).toMatch(/\bh-11\b/);
  });
});
