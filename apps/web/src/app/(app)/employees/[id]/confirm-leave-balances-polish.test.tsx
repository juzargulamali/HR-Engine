/**
 * @vitest-environment jsdom
 */
// PR #131 final polish: a kind whose figures cannot be worked out for the chosen date shows no numbers and cannot be entered; the other kind is unaffected.
// Fictional data. MOCKED: next/navigation and the server actions.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeFacts } from "@/lib/hr/leaveBalanceFixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/actions/leaveBalanceConfirmation", () => ({
  previewLeaveBalanceConfirmation: vi.fn(), confirmLeaveBalances: vi.fn(), loadLeaveBalanceFacts: vi.fn(), classifyRecoveryCredit: vi.fn(), previewRecoveryClassification: vi.fn(),
}));
import { ConfirmLeaveBalancesCard } from "./confirm-leave-balances-form";

const T = (id: string) => screen.getByTestId(id);
const Q = (id: string) => screen.queryByTestId(id);
const renderCard = (facts = makeFacts()) => render(<ConfirmLeaveBalancesCard facts={facts} employeeName="Test Person" companyName="Test Co" open />);
afterEach(cleanup);

describe("unreconstructable Annual: no Annual numbers, the reason shown, Annual entry disabled, Recovery still usable", () => {
  const facts = () => makeFacts({
    confirmed_through: "2026-12-01",
    annual: { reconstructable: false, reconstruct_note: "A later confirmation (through 15 Dec 2026) already exists, so Annual cannot be rebuilt for this date.", figure_as_of_date: null, ledger_net: 17, future_deducted_days: 5, pending_request_days: 3 },
    recovery: { spendable: 4 },
  });
  it("shows the refusal reason and none of the Annual balances", () => {
    renderCard(facts());
    expect(T("basis-annual-unknown").textContent).toMatch(/later confirmation \(through 15 Dec 2026\)/);
    for (const id of ["basis-annual-reserved", "basis-annual-available", "basis-annual-pending", "annual-os-figure", "annual-difference"]) expect(Q(id)).toBeNull();
    expect(T("fact-annual-net").textContent).toMatch(/Not available for this date/);
    expect(T("fact-future-deducted").textContent).toMatch(/Not available/);
    expect(T("fact-pending-days").textContent).toMatch(/Not available/);
    expect(document.body.textContent).not.toMatch(/17 days|5 days|3 days/);
    expect((T("annual-figure") as HTMLInputElement).disabled).toBe(true);
  });
  it("Recovery is independent: its number is shown and its entry is enabled; preview stays available", () => {
    renderCard(facts());
    expect(T("basis-recovery-spendable").textContent).toBe("4 days");
    expect((T("recovery-figure") as HTMLInputElement).disabled).toBe(false);
    expect((T("preview-submit") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("unreconstructable Recovery: no Recovery numbers, the reason shown, Recovery entry disabled, Annual still usable", () => {
  const facts = () => makeFacts({
    confirmed_through: "2026-12-01",
    annual: { ledger_net: 17, future_deducted_days: 5, figure_as_of_date: 22 },
    recovery: { reconstructable: false, reconstruct_note: "Recovery rows were posted after that date, so it cannot be rebuilt.", spendable: 9, unclassified_days: 2, lapsing_days: 1 },
  });
  it("shows the reason and none of the Recovery balances", () => {
    renderCard(facts());
    expect(T("basis-recovery-unknown").textContent).toMatch(/Recovery rows were posted after that date/);
    for (const id of ["basis-recovery-spendable", "basis-recovery-unclassified", "basis-recovery-lapsing"]) expect(Q(id)).toBeNull();
    expect(T("fact-recovery-spendable").textContent).toMatch(/Not available for this date/);
    expect((T("recovery-figure") as HTMLInputElement).disabled).toBe(true);
    expect(T("recovery-entry").textContent).not.toMatch(/9 days/);
  });
  it("Annual is independent: its figures are shown and its entry is enabled", () => {
    renderCard(facts());
    expect(T("annual-os-figure").textContent).toMatch(/22 days/);
    expect(T("basis-annual-available").textContent).toBe("17 days");
    expect((T("annual-figure") as HTMLInputElement).disabled).toBe(false);
  });
});

describe("both kinds unreconstructable: nothing can be previewed", () => {
  it("disables Preview and shows both reasons", () => {
    renderCard(makeFacts({ annual: { reconstructable: false, reconstruct_note: "Annual note.", figure_as_of_date: null }, recovery: { reconstructable: false, reconstruct_note: "Recovery note." } }));
    expect((T("preview-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(T("basis-annual-unknown").textContent).toMatch(/Annual note/);
    expect(T("basis-recovery-unknown").textContent).toMatch(/Recovery note/);
  });
});

describe("card summary (closed): both kinds' status stay visible and the next unresolved kind is named", () => {
  it("Annual confirmed, Recovery pending: next is Recovery Leave and the Annual status is not lost", () => {
    renderCard(makeFacts({ annual: { status: "confirmed" }, recovery: { status: "pending" } }));
    expect(T("summary-annual").dataset.status).toBe("confirmed");
    expect(T("summary-recovery").dataset.status).toBe("pending");
    expect(T("next-balance").textContent).toBe("Next: Recovery Leave");
  });
  it("needs review outranks pending; both confirmed names no next kind", () => {
    renderCard(makeFacts({ annual: { status: "pending" }, recovery: { status: "needs_review" } }));
    expect(T("next-balance").textContent).toBe("Next: Recovery Leave");
    cleanup();
    renderCard(makeFacts({ annual: { status: "confirmed" }, recovery: { status: "confirmed" } }));
    expect(Q("next-balance")).toBeNull();
  });
});
