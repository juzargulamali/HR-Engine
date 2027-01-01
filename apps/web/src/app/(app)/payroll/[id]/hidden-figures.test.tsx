/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Hide figures": no amount stays readable and nothing that records or approves an amount can be sent until Show figures is pressed. MOCKED actions; fictional data.
const action = vi.hoisted(() => ({ decidePayrollRun: vi.fn(), recordPayrollReviewDecision: vi.fn(), checkFirstSalary: vi.fn(), confirmPaidBefore: vi.fn(), recordSalarySplit: vi.fn() }));
vi.mock("@/lib/actions/payroll", () => action);
vi.mock("@/lib/actions/roundA", () => action);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

import { RunDecision } from "./run-decision";
import { ReviewDecisionForm } from "./review-decision-form";
import { FirstSalaryForm } from "./first-salary-form";
import { FiguresToggle, TypedText } from "@/components/payroll/figures";

beforeEach(() => { sessionStorage.clear(); document.documentElement.removeAttribute("data-figures-hidden"); Object.values(action).forEach((f) => f.mockReset().mockResolvedValue({ error: null })); });
afterEach(cleanup);
const toggle = (name: RegExp) => fireEvent.click(screen.getAllByRole("button", { name })[0]!);
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("hidden figures", () => {
  it("the decision card masks both currencies and cannot be decided until they are shown", async () => {
    render(<><FiguresToggle /><RunDecision runId="r" canDecide stage="finance" version="v" canApprove blockedBecause={null} alternates={null} openReviews={0} leaveReviewsWaiting={0} changedAfterCheck={false} materialChanges={0} onHold={false} totalsText="AED 4000.00 (2 people) · USD 900.00 (1 person)" /></>);
    toggle(/hide figures/i);
    expect(screen.getByTestId("decision-figures").textContent).toBe("On this run: AED hidden (2 people) · USD hidden (1 person)");
    expect(button("Checked: forward to the CEO or CTO").disabled).toBe(true);
    fireEvent.click(button("Checked: forward to the CEO or CTO"));
    expect(action.decidePayrollRun).not.toHaveBeenCalled();
    toggle(/show figures/i);
    expect(screen.getByTestId("decision-figures").textContent).toContain("USD 900.00");
    await act(async () => { fireEvent.click(button("Checked: forward to the CEO or CTO")); });
    expect(action.decidePayrollRun).toHaveBeenCalledTimes(1);
  });

  it("a typed salary check survives hide and show, and is not sent while hidden, by button or by Enter", async () => {
    const row = { employee_id: "e", employee_name: "Fictional One", terms_key: "k", period_start: "2031-01-01", terms: { base_salary: 4000, basic_line: 4000, currency: "AED" } } as never;
    const { container } = render(<><FiguresToggle /><FirstSalaryForm runId="r" row={row} /></>);
    const salary = () => screen.getByLabelText("Monthly salary in the terms") as HTMLInputElement;
    fireEvent.change(salary(), { target: { value: "4000" } });
    toggle(/hide figures/i);
    expect(salary().closest("[hidden]")).not.toBeNull();
    expect(button("Record the check").disabled).toBe(true);
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    expect(action.checkFirstSalary).not.toHaveBeenCalled();
    toggle(/show figures/i);
    expect(salary().value).toBe("4000");
    expect(salary().closest("[hidden]")).toBeNull();
  });

  it("a review decision cannot be recorded while hidden, and its typed reason is closed", async () => {
    const { container } = render(<><FiguresToggle /><ReviewDecisionForm runId="r" employeeId="e" currency="AED" decided={{ decision: "pay_amount", amount: "1234.50", reason: "Fictional: half of 2469" }} /></>);
    toggle(/hide figures/i);
    expect((screen.getByLabelText("Reason") as HTMLInputElement).closest("[hidden]")).not.toBeNull();
    expect(button("Replace the decision").disabled).toBe(true);
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    expect(action.recordPayrollReviewDecision).not.toHaveBeenCalled();
  });

  it("typed text is closed as a whole, and a choice already made applies from the first render", () => {
    sessionStorage.setItem("os-payroll-figures-hidden", "1");
    render(<p data-testid="t"><TypedText>Fictional: four thousand agreed</TypedText></p>);
    expect(screen.getByTestId("t").textContent).toBe("hidden with the figures");
  });
});
