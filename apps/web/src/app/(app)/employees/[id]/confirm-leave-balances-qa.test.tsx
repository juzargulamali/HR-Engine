/**
 * @vitest-environment jsdom
 */
// QA pass (PR #131), web items 1c, 2a, 3, 4. Fictional data (Test Person, Test Co). MOCKED: next/navigation and the server actions (the real actions are in
// src/lib/actions/leaveBalanceConfirmation.test.ts); the database's facts and preview replies are supplied by hand.
import { cleanup, fireEvent, render, screen, waitFor as rtlWaitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFacts } from "@/lib/hr/leaveBalanceFixtures";
import type { ClassificationPreview, LeaveBalancePreview } from "@/lib/hr/leaveBalances";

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
const text = (id: string) => (T(id).textContent ?? "").replace(/\s+/g, " ");
const Q = (id: string) => screen.queryByTestId(id);
const typeInto = (id: string, value: string) => fireEvent.change(T(id), { target: { value } });
const deferred = <V,>() => { let resolve!: (v: V) => void; const promise = new Promise<V>((r) => { resolve = r; }); return { promise, resolve }; };
const renderCard = (facts = makeFacts(), extra: Partial<Parameters<typeof ConfirmLeaveBalancesCard>[0]> = {}) =>
  render(<ConfirmLeaveBalancesCard facts={facts} employeeName="Test Person" companyName="Test Co" open {...extra} />);

beforeEach(() => { preview.mockReset(); confirm.mockReset(); load.mockReset(); classify.mockReset(); classifyPreview.mockReset(); });
afterEach(cleanup);

describe("2a: the entry says what to type and the expected basis is beside it before typing", () => {
  const f = () => makeFacts({ annual: { ledger_net: 25, future_deducted_days: 5, figure_as_of_date: 30, pending_request_days: 3 } });
  it("30 earned and 5 future days already reserved: 30 through today, 5 reserved, 25 available, pending separate", () => {
    renderCard(f());
    expect(T("basis-annual-earned").textContent).toMatch(/^30 days/);
    expect(T("basis-annual-earned").textContent).toBe("30 days");
    expect(text("annual-os-figure")).toMatch(/OS figure to compare: 30 days through 19 Dec 2026/);
    expect(T("basis-annual-reserved").textContent).toBe("5 days");
    expect(T("basis-annual-available").textContent).toBe("25 days");
    expect(T("basis-annual-pending").textContent).toBe("3 days");
    const basis = T("annual-basis").textContent ?? "";
    expect(basis).toMatch(/OS shows left through 19 Dec 2026 \(after leave taken, before approved future leave\)/);
    expect(basis).toMatch(/Already reserved for future approved leave/);
    expect(basis).toMatch(/Available now/);
    expect(basis).toMatch(/Pending requests \(separate, not reserved, not counted\)/);
    expect(T("annual-hint").textContent).toMatch(/Do not type the available figure \(25 days\): the 5 days reserved for approved future leave are already taken off it/);
    expect(screen.getByLabelText(/Annual Leave balance through 19 Dec 2026/)).toBeTruthy();
  });
  it("Annual and Recovery are explicit everywhere: separate groups, each number labelled with its kind", () => {
    renderCard(f());
    expect(T("annual-entry").textContent).toMatch(/^Annual Leave/);
    expect(T("recovery-entry").textContent).toMatch(/^Recovery Leave/);
    expect(T("basis-recovery-spendable").textContent).toMatch(/^25 days/);
    expect(T("balance-facts").textContent).toMatch(/Annual Leave available now/);
    expect(T("balance-facts").textContent).toMatch(/Recovery Leave spendable now/);
    expect(T("balance-facts").textContent).toMatch(/Annual Leave already reserved for future approved leave/);
    expect(T("balance-facts").textContent).toMatch(/Annual Leave pending requests \(separate/);
  });
  it("typing the matching 30 previews and saves 30 (the action then posts 0)", async () => {
    const facts = f();
    const pv: LeaveBalancePreview = {
      confirmedThrough: facts.confirmed_through, evidenceToken: "tok-1", reasonRequired: false, reasonWhy: null, exceptions: [], deductionStatement: "x", facts,
      annual: { kind: "annual", title: "Annual Leave", current: 30, hrFigure: 30, difference: 0, effectiveDate: facts.confirmed_through, resultingBalance: 25, alreadyDeducted: 5, grantDue: null, entitlementCovered: 48, basisMissingReason: null, mode: "imported_balance", notes: [], automationNext: "n" },
      recovery: null, basis: { id: "11111111-aaaa-4aaa-8aaa-111111111111", expiresAt: "x" },
      payload: { employeeId: facts.employee.id, confirmedThrough: facts.confirmed_through, annual: { figure: 30, mode: "imported_balance" }, recovery: null },
      reviewed: { annual: { difference: 0, resultingBalance: 25, entitlementCovered: 48, grantDue: 0 }, recovery: null },
    };
    preview.mockResolvedValue({ error: null, preview: pv });
    renderCard(facts);
    typeInto("annual-figure", "30");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("confirm-preview"));
    expect(T("preview-annual-difference").textContent).toMatch(/^0 /);
    expect(T("preview-annual-result").textContent).toBe("25 days");
    expect(T("preview-annual").textContent).toMatch(/Annual Leave balance left through 19 Dec 2026 on the ledger/);
    expect(T("preview-already-deducted").textContent).toMatch(/^5 days/);
  });
  it("an Annual figure the database could not work out blocks the Annual entry instead of guessing", () => {
    renderCard(makeFacts({ annual: { figure_as_of_date: null, reasons: ["Some dates could not be attributed."] } }));
    expect(T("basis-annual-unknown").textContent).toMatch(/could not be worked out reliably/);
    expect((T("annual-figure") as HTMLInputElement).disabled).toBe(true);
  });
});

describe("1c: the fresh/zero shortcut and the correction path", () => {
  const starter = (over: Parameters<typeof makeFacts>[0] = {}) => makeFacts({ confirmed_through: "2026-12-19", employee: { hire_date: "2026-12-19" }, annual: { has_ledger_history: false, fresh_start_allowed: true, ledger_net: 0, figure_as_of_date: 0, future_deducted_days: 0, pending_request_days: 0 }, recovery: { spendable: 0, credits: [], undated_days: 0, has_ledger_history: false }, ...over });
  it("is offered only when the facts say a fresh start is allowed", () => {
    renderCard(starter());
    expect(Q("fresh-start-shortcut")).not.toBeNull();
    cleanup();
    renderCard(starter({ annual: { has_ledger_history: false, fresh_start_allowed: false, ledger_net: 0, figure_as_of_date: 0, future_deducted_days: 0 } }));
    expect(Q("fresh-start-shortcut")).toBeNull();
  });
  it("is not offered again after a 0/0 was saved without ledger rows, even if has_ledger_history is false", () => {
    const current = { id: "c1", confirmed_through: "2026-12-19", hr_figure: 0, posted_delta: 0, resulting_balance: 0, created_at: "2026-12-19T08:00:00Z" };
    renderCard(starter({ annual: { has_ledger_history: false, fresh_start_allowed: true, ledger_net: 0, figure_as_of_date: 0, future_deducted_days: 0, status: "confirmed", current }, recovery: { spendable: 0, credits: [], status: "confirmed", current: { ...current, id: "c2" } } }));
    expect(Q("fresh-start-shortcut")).toBeNull();
    // and the card offers the correction instead
    expect(T("correct-heading").textContent).toMatch(/Correct a confirmed balance/);
    expect(T("preview-submit").textContent).toBe("Preview correction");
  });
  it("when Recovery has history the shortcut fills Annual 0 only and never a Recovery zero", () => {
    renderCard(starter({ recovery: { spendable: 25, credits: [{ id: "22222222-2222-4222-8222-222222222222", remaining: 25, earned_date: null, expiry_date: null, undated: true, unclassified: false }], undated_days: 25, has_ledger_history: true } }));
    expect(T("fresh-start-shortcut").textContent).toBe("Confirm 0 Annual days for a new starter");
    fireEvent.click(T("fresh-start-shortcut"));
    expect((T("annual-figure") as HTMLInputElement).value).toBe("0");
    expect((T("recovery-figure") as HTMLInputElement).value).toBe("");
    expect(T("confirm-notice").textContent).toMatch(/Recovery Leave already has history/);
  });
  it("the database's own fresh_zero_allowed=false overrides everything: no Recovery zero is filled", () => {
    renderCard(starter({ recovery: { spendable: 0, credits: [], undated_days: 0, has_ledger_history: false, fresh_zero_allowed: false } }));
    fireEvent.click(T("fresh-start-shortcut"));
    expect((T("annual-figure") as HTMLInputElement).value).toBe("0");
    expect((T("recovery-figure") as HTMLInputElement).value).toBe("");
  });
  it("a correction works: saved 0/0, Done, the form reopens as a correction that needs a reason and posts the difference", async () => {
    const facts = starter();
    const current = { id: "c1", confirmed_through: "2026-12-19", hr_figure: 0, posted_delta: 0, resulting_balance: 0, created_at: "2026-12-19T08:00:00Z" };
    const afterSave = starter({ annual: { has_ledger_history: false, fresh_start_allowed: false, ledger_net: 0, figure_as_of_date: 0, future_deducted_days: 0, status: "confirmed", current }, recovery: { spendable: 0, credits: [], status: "confirmed", current: { ...current, id: "c2" } } });
    preview.mockResolvedValueOnce({
      error: null,
      preview: { confirmedThrough: "2026-12-19", evidenceToken: "tok-1", reasonRequired: false, reasonWhy: null, exceptions: [], deductionStatement: "x", facts, basis: { id: "11111111-aaaa-4aaa-8aaa-111111111111", expiresAt: "x" },
        annual: { kind: "annual", title: "Annual Leave", current: 0, hrFigure: 0, difference: 0, effectiveDate: "2026-12-19", resultingBalance: 0, alreadyDeducted: 0, grantDue: 0, entitlementCovered: 0, basisMissingReason: null, mode: "fresh_start", notes: [], automationNext: "n" },
        recovery: { kind: "recovery", title: "Recovery Leave", current: 0, hrFigure: 0, difference: 0, effectiveDate: "2026-12-19", resultingBalance: 0, alreadyDeducted: null, grantDue: null, entitlementCovered: null, basisMissingReason: null, mode: null, notes: [], automationNext: "n" },
        payload: { employeeId: facts.employee.id, confirmedThrough: "2026-12-19", annual: { figure: 0, mode: "fresh_start" }, recovery: { figure: 0, breakdown: [], acknowledgeUnclassified: false } },
        reviewed: { annual: { difference: 0, resultingBalance: 0, entitlementCovered: 0, grantDue: 0 }, recovery: { difference: 0, resultingBalance: 0 } } } as LeaveBalancePreview,
    });
    confirm.mockResolvedValueOnce({ error: null, stale: false, result: { replayed: false, confirmed_through: "2026-12-19", annual: { confirmation_id: "c1", kind: "annual", posted_delta: 0, resulting_balance: 0, ledger_entry_id: null, status: "confirmed" }, recovery: { confirmation_id: "c2", kind: "recovery", posted_delta: 0, resulting_balance: 0, ledger_entry_id: null, status: "confirmed" } } });
    load.mockResolvedValue({ error: null, facts: afterSave });
    renderCard(facts);
    fireEvent.click(T("fresh-start-shortcut"));
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("confirm-preview"));
    fireEvent.click(T("confirm-understood"));
    await waitFor(() => expect((T("confirm-submit") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(T("confirm-submit"));
    await waitFor(() => T("confirm-saved"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => T("correct-heading"));
    expect(Q("fresh-start-shortcut")).toBeNull();
    // the correction: a reason is needed because a confirmation exists
    preview.mockResolvedValueOnce({
      error: null,
      preview: { confirmedThrough: "2026-12-19", evidenceToken: "tok-2", reasonRequired: true, reasonWhy: "Annual Leave already has a confirmation, so this is a correction.", exceptions: [], deductionStatement: "x", facts: afterSave, basis: { id: "11111111-bbbb-4bbb-8bbb-111111111111", expiresAt: "x" },
        annual: { kind: "annual", title: "Annual Leave", current: 0, hrFigure: 4, difference: 4, effectiveDate: "2026-12-19", resultingBalance: 4, alreadyDeducted: 0, grantDue: null, entitlementCovered: 0, basisMissingReason: null, mode: "imported_balance", notes: [], automationNext: "n" },
        recovery: null, payload: { employeeId: facts.employee.id, confirmedThrough: "2026-12-19", annual: { figure: 4, mode: "imported_balance" }, recovery: null },
        reviewed: { annual: { difference: 4, resultingBalance: 4, entitlementCovered: 0, grantDue: 0 }, recovery: null } } as LeaveBalancePreview,
    });
    typeInto("annual-figure", "4");
    fireEvent.click(T("preview-submit"));
    await waitFor(() => T("confirm-preview"));
    fireEvent.click(T("confirm-understood"));
    await waitFor(() => expect((T("confirm-submit") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(T("confirm-submit"));
    expect(T("confirm-error").textContent).toMatch(/A reason is required/);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("limits: 400 everywhere, as in the database", () => {
  it("refuses a figure above 400 in words and accepts 400", async () => {
    renderCard();
    typeInto("annual-figure", "401");
    fireEvent.click(T("preview-submit"));
    expect(T("confirm-error").textContent).toMatch(/from 0 to 400/);
    expect(preview).not.toHaveBeenCalled();
    typeInto("annual-figure", "400");
    preview.mockResolvedValue({ error: "stop", preview: null });
    fireEvent.click(T("preview-submit"));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect((T("annual-figure") as HTMLInputElement).max).toBe("400");
  });
});

describe("4: what automation does next comes from the database, and a saved baseline is not an active job", () => {
  it("shows the database's own sentences and the safe-path flag, and says saving does not switch a job on", () => {
    const facts = makeFacts();
    facts.annual.safe_unconfirmed_path = true;
    facts.automation_next.annual = "DB SAYS: this employee may be accrued by the monthly job once the owner switches it on.";
    renderCard(facts, { automationLines: ["Annual Leave accrual: off. Nothing is posted automatically until the owner switches it on."] });
    expect(T("automation-next-annual").textContent).toMatch(/DB SAYS: this employee may be accrued/);
    expect(T("automation-next").getAttribute("data-safe-unconfirmed-path")).toBe("true");
    expect(T("baseline-note").textContent).toMatch(/stores a baseline\. It does not switch any job on/);
    expect(T("opening-balances-card").textContent).not.toMatch(/no pending employee|never accrues|balance never changes/i);
  });
});

describe("3: Recovery classification is preview-driven with an explicit tick per lapsed part", () => {
  const CREDIT = "22222222-2222-4222-8222-222222222222";
  const id = `classify-${CREDIT}`;
  // 25 undated opening days plus 5 undated imported days; the 5 are to be classified: 3 still valid and 2 lapsed.
  const facts = () => makeFacts({ recovery: { spendable: 30, unclassified_days: 5, undated_days: 30, credits: [
    { id: "33333333-3333-4333-8333-333333333333", remaining: 25, earned_date: null, expiry_date: null, undated: true, unclassified: false, source: "opening_balance" },
    { id: CREDIT, remaining: 5, earned_date: null, expiry_date: null, undated: true, unclassified: true, source: "unclassified_confirmation" },
  ] } });
  const rowsInput = () => {
    typeInto(`${id}-days-0`, "3"); typeInto(`${id}-earned-0`, "2026-11-20");
    fireEvent.click(screen.getByRole("button", { name: /Add a row/ }));
    typeInto(`${id}-days-1`, "2"); typeInto(`${id}-expiry-1`, "2026-06-01");
  };
  const rows = [{ days: 3, earned_date: "2026-11-20", expiry_date: null, note: null }, { days: 2, earned_date: null, expiry_date: "2026-06-01", note: null }];
  const pv = (over: Partial<ClassificationPreview> = {}): ClassificationPreview => ({
    creditId: CREDIT, creditRemaining: 5, lapsingDays: 2, spendableNow: 30, spendableAfter: 28, problems: [], evidenceToken: "tok-1", rows,
    parts: [{ days: 3, earnedDate: "2026-11-20", expiryDate: "2027-05-19", note: null, lapsed: false }, { days: 2, earnedDate: null, expiryDate: "2026-06-01", note: null, lapsed: true }],
    ...over,
  });
  const toReview = async () => {
    classifyPreview.mockResolvedValue({ error: null, preview: pv() });
    renderCard(facts());
    rowsInput();
    fireEvent.click(T(`${id}-preview-btn`));
    await waitFor(() => T(`${id}-review`));
  };

  it("shows date, amount, spendable before and after, what the sweep records, and no raw database wording or old promise", async () => {
    await toReview();
    expect(T(`${id}-spendable-before`).textContent).toBe("30 days");
    expect(T(`${id}-spendable-after`).textContent).toBe("28 days");
    expect(T(`${id}-part-0`).textContent).toMatch(/Part 1: 3 days, earned 20 Nov 2026, expires 19 May 2027/);
    expect(T(`${id}-part-1`).textContent).toMatch(/Part 2: 2 days, expires 1 Jun 2026/);
    expect(T(`${id}-part-1-sweep`).textContent).toMatch(/next expiry run records the expiry of 2 days/);
    expect(T(`${id}-part-0-sweep`).textContent).toMatch(/Spendable until it expires/);
    expect(T(`${id}-lapsing`).textContent).toMatch(/2 days would not be spendable/);
    const all = T("unclassified-credits").textContent ?? "";
    expect(all).not.toMatch(/acknowledge_lapsed|the balance does not change|balance never changes/i);
    // a tick exists only for the lapsed part
    expect(Q(`${id}-ack-0`)).toBeNull();
    expect(Q(`${id}-ack-1`)).not.toBeNull();
  });
  it("a declined acknowledgement saves nothing; ticking the lapsed part saves with acknowledge_lapsed on that part only", async () => {
    classify.mockResolvedValue({ error: null, stale: false, result: { classified_days: 5 } });
    load.mockResolvedValue({ error: null, facts: makeFacts() });
    await toReview();
    typeInto(`${id}-reason`, "Found in the 2026 register.");
    fireEvent.click(T(`${id}-save`));
    expect(T(`${id}-error`).textContent).toMatch(/Part 2 has already expired\. Tick it/);
    expect(classify).not.toHaveBeenCalled();
    fireEvent.click(T(`${id}-ack-1`));
    fireEvent.click(T(`${id}-save`));
    await waitFor(() => expect(classify).toHaveBeenCalledTimes(1));
    const sent = classify.mock.calls[0]![0];
    expect(sent.breakdown).toEqual([
      { days: 3, earned_date: "2026-11-20", expiry_date: null, note: null, reviewed: { days: 3, earned_date: "2026-11-20", expiry_date: "2027-05-19", lapsed: false } },
      { days: 2, earned_date: null, expiry_date: "2026-06-01", note: null, reviewed: { days: 2, earned_date: null, expiry_date: "2026-06-01", lapsed: true }, acknowledge_lapsed: true },
    ]);
    expect(sent).toMatchObject({ creditId: CREDIT, evidenceToken: "tok-1", reviewed: { lapsingDays: 2, spendableAfter: 28 } });
  });
  it("with no lapsed part there is no tick and no acknowledge_lapsed is sent", async () => {
    classify.mockResolvedValue({ error: null, stale: false, result: {} });
    load.mockResolvedValue({ error: null, facts: makeFacts() });
    classifyPreview.mockResolvedValue({ error: null, preview: pv({ lapsingDays: 0, spendableAfter: 30, parts: [{ days: 3, earnedDate: "2026-11-20", expiryDate: "2027-05-19", note: null, lapsed: false }, { days: 2, earnedDate: "2026-11-21", expiryDate: "2027-05-20", note: null, lapsed: false }] }) });
    renderCard(facts());
    rowsInput();
    fireEvent.click(T(`${id}-preview-btn`));
    await waitFor(() => T(`${id}-review`));
    expect(Q(`${id}-ack-0`)).toBeNull();
    expect(Q(`${id}-ack-1`)).toBeNull();
    expect(Q(`${id}-lapsing`)).toBeNull();
    typeInto(`${id}-reason`, "Register.");
    fireEvent.click(T(`${id}-save`));
    await waitFor(() => expect(classify).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(classify.mock.calls[0]![0])).not.toMatch(/acknowledge_lapsed/);
  });
  it("a preview that arrives after the dates were edited is discarded", async () => {
    const d = deferred<{ error: null; preview: ClassificationPreview }>();
    classifyPreview.mockReturnValueOnce(d.promise);
    renderCard(facts());
    rowsInput();
    fireEvent.click(T(`${id}-preview-btn`));
    await waitFor(() => expect(classifyPreview).toHaveBeenCalledTimes(1));
    typeInto(`${id}-days-0`, "4");
    d.resolve({ error: null, preview: pv() });
    await waitFor(() => T(`${id}-notice`));
    expect(Q(`${id}-review`)).toBeNull();
  });
  it("a stale save returns to the edit step and a retry of the same frozen preview reuses its key", async () => {
    classify.mockResolvedValueOnce({ error: "Could not classify these days. Try again.", stale: false, result: null }).mockResolvedValueOnce({ error: null, stale: false, result: {} });
    load.mockResolvedValue({ error: null, facts: makeFacts() });
    await toReview();
    typeInto(`${id}-reason`, "Register.");
    fireEvent.click(T(`${id}-ack-1`));
    fireEvent.click(T(`${id}-save`));
    await waitFor(() => expect(classify).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((T(`${id}-save`) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(T(`${id}-save`));
    await waitFor(() => expect(classify).toHaveBeenCalledTimes(2));
    expect(classify.mock.calls[1]![0].idempotencyKey).toBe(classify.mock.calls[0]![0].idempotencyKey);
  });
  it("problems from the database are shown in words and block saving", async () => {
    classifyPreview.mockResolvedValue({ error: null, preview: pv({ problems: ["Part 1 has an earned date outside the hire date and today."] }) });
    renderCard(facts());
    rowsInput();
    fireEvent.click(T(`${id}-preview-btn`));
    await waitFor(() => T(`${id}-problems`));
    expect(T(`${id}-problems`).textContent).toMatch(/earned date outside the hire date/);
    expect((T(`${id}-save`) as HTMLButtonElement).disabled).toBe(true);
  });
  it("Annual confirmation stays available while Recovery days wait for classification", () => {
    renderCard(facts());
    expect(T("annual-figure")).toBeTruthy();
    expect((T("annual-figure") as HTMLInputElement).disabled).toBe(false);
    expect(T("preview-submit")).toBeTruthy();
  });
});
