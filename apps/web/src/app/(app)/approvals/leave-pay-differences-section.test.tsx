/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

// Late leave payroll corrections: the "Leave pay differences" section of Approvals. Fictional data only. What each role is shown, what
// it is offered next, and that a read which failed or could not be understood is said as such (never an empty list).
vi.mock("@/lib/actions/leavePayFindings", () => ({ resolveLeavePayFinding: vi.fn(), confirmLeavePayFindingAsHr: vi.fn(), withdrawCarriedCorrection: vi.fn() }));
vi.mock("@/lib/actions/payrollReleaseException", () => ({ requestPayrollReleaseException: vi.fn() }));

import { LeavePayDifferences, loadLeavePayDifferences } from "./leave-pay-differences-section";
import { parseLeavePayFindings } from "@/lib/leave/payFindings";

afterEach(cleanup);
const base = { employee_name: "Fictional Noor", leave_type_code: "sick", start_date: "2041-04-10", end_date: "2041-04-10", total_days: 1, leave_status: "approved", month: "2041-04" };
const fin = (o: Record<string, unknown>) => ({ ...base, finding_id: "f1", role: "finance", finding: "to_reconcile", status: "open", run_id: "r1", run_state: "sent", reviewed_run_id: "r1", released: false, amount: null, currency: null,
  reason: "Fictional: bank confirmation not received", authorisation: null, payment_confirmed: false, can_hr_confirm: false, hr_decision: null, hr_note: null, hr_by: null, hr_evidence: false, needs: "reconcile", carried: null, ...o });
const client = (answer: unknown) => ({ rpc: async () => answer }) as never;
const show = async (rows: unknown[]) => render(<LeavePayDifferences load={await loadLeavePayDifferences(client({ data: rows, error: null }))} />);
const options = (label: string) => [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.value);

describe("Leave pay differences", () => {
  it("nothing to do draws nothing; not installed draws nothing; a failed or unreadable read says it could not load", async () => {
    expect((await show([])).container.innerHTML).toBe("");
    cleanup();
    expect(render(<LeavePayDifferences load={await loadLeavePayDifferences(client({ data: null, error: { code: "PGRST202", message: "x" } }))} />).container.innerHTML).toBe("");
    cleanup();
    render(<LeavePayDifferences load={await loadLeavePayDifferences(client({ data: null, error: { code: "57014", message: "timeout" } }))} />);
    expect(document.body.textContent).toMatch(/the leave pay differences/);
    expect(document.body.textContent).toContain("This is a problem loading the list, not an empty one.");
    cleanup();
    await show([fin({ needs: "something_new" })]); // a row this page does not understand is not shown as a shorter list
    expect(document.body.textContent).toContain("This is a problem loading the list, not an empty one.");
    expect(screen.queryByTestId("pay-finding-f1")).toBeNull();
    expect(parseLeavePayFindings([{ ...base, finding_id: "f1", role: "hr", direction: "sideways" }])).toBeNull();
    expect(parseLeavePayFindings({})).toBeNull();
  });

  it("one person, both roles: the HR side of a correction is told who acts next and is offered no figure to settle; a colleague keeps the form", async () => {
    const proposal = { finding: "recover", amount: 300, currency: "AED", reason: "Fictional: unpaid day paid", authorisation: "Fictional consent", payment_confirmed: true, needs: "verify", hr_decision: "confirmed", hr_by: "Fictional Dana", hr_evidence: true };
    await show([fin({ ...proposal, conflict: "hr_confirmed_by_you" })]);
    expect(screen.getByTestId("finding-conflict").textContent).toBe("You confirmed this leave as HR, so another Finance person of your company settles the figure. It is in their list; there is nothing for you to do here.");
    expect(screen.getByTestId("finding-next").textContent).toBe("Waiting for another Finance person.");
    expect(screen.queryByLabelText("What you found")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Confirm: recorded correctly" })).toBeNull();
    cleanup();
    await show([fin({ needs: "reconcile", conflict: "hr_agreement_is_yours" })]);
    expect(screen.getByTestId("finding-conflict").textContent).toMatch(/^The HR agreement on this leave is yours, so another Finance person of your company verifies the figure\./);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    cleanup();
    await show([fin({ ...proposal, conflict: null })]); // the colleague: the form is there
    expect(screen.queryByTestId("finding-conflict")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    cleanup();
    await show([fin({ ...proposal })]); // a database that does not send the key yet: no conflict, the database still refuses
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    cleanup();
    await show([fin({ ...proposal, conflict: "something_new" })]); // not understood: said, never guessed
    expect(document.body.textContent).toContain("This is a problem loading the list, not an empty one.");
  });

  it("Finance, a sent month to reconcile: the case is findable after the leave is approved, and the route to a verified figure is offered without assuming payment", async () => {
    await show([fin({})]);
    const row = within(screen.getByTestId("pay-finding-f1"));
    expect(row.getByText("Fictional Noor")).toBeTruthy();
    expect(screen.getByTestId("pay-finding-f1").textContent).toMatch(/payroll month 2041-04 · sick · 2041-04-10 · 1 day · leave approved/);
    expect(screen.getByTestId("pay-finding-f1").textContent).toMatch(/Recorded: To reconcile outside the app\. Fictional: bank confirmation not received/);
    expect(row.getByTestId("finding-next").textContent).toBe("Payroll for this month was sent. Once you know from whoever pays what was paid, record what you found.");
    expect(options("What you found")).toEqual(["", "underpaid", "recover", "no_difference"]);
    expect((screen.getByLabelText("What you found") as HTMLSelectElement).value).toBe(""); // nothing chosen for the person
    expect(screen.getByText(/What you recorded about payroll while reviewing leave.*works out no amount, pays nothing and deducts nothing by itself.*Sent is not paid\./)).toBeTruthy();
  });

  // CHANGED (row 97): "release as approved" is no longer a choice that releases anything by itself. The select offers only "no difference"; the way to
  // send the unchanged approved figures is a separate request for an exception (reason required), which the CEO or CTO decides on the run.
  it("Finance, a held approved month: settle as no difference or request an exception (releases nothing by itself); never 'prepared again'; the run is linked", async () => {
    await show([fin({ finding: "difference", needs: "hold", run_state: "approved_unsent", reason: "Fictional: one unpaid day is missing" })]);
    expect(options("What you found")).toEqual(["", "no_difference"]);
    expect(screen.getByTestId("finding-next").textContent).toMatch(/The approved run of this month is on hold: its file cannot be downloaded and it cannot be marked as sent\. Settle it with HR, or request an exception to send it as approved\./);
    const request = within(screen.getByTestId("request-exception-r1"));
    expect(request.getByLabelText(/your reason/)).toBeTruthy();
    expect((request.getByRole("button", { name: "Request an exception to send as approved" }) as HTMLButtonElement).disabled).toBe(true); // a reason is required
    expect(screen.getByTestId("request-exception-r1").textContent).toMatch(/sends nothing by itself.*CEO or the CTO.*stays open/);
    expect((screen.getByRole("link", { name: "Open the payroll run" }) as HTMLAnchorElement).getAttribute("href")).toBe("/payroll/r1");
    cleanup();
    await show([fin({ finding: "unresolved", needs: "hold", run_state: "with_approvers" })]);
    expect(options("What you found")).toEqual(["", "no_difference", "settled_on_run"]);
    expect(screen.queryByTestId("request-exception-r1")).toBeNull(); // no exception while the run is not approved and unsent
  });

  it("Finance, a figure waiting for HR, confirmed by HR, or disputed: the proposal and HR's answer are shown; nothing claims it is carried", async () => {
    const proposal = { finding: "recover", amount: 300, currency: "AED", reason: "Fictional: unpaid day paid", authorisation: "Fictional consent" };
    await show([fin({ ...proposal, needs: "hr_classification" })]);
    expect(screen.getByTestId("pay-finding-f1").textContent).toMatch(/Recorded: Proposed: an amount to recover from pay, AED 300\.00\. Fictional: unpaid day paid Authorised by: Fictional consent/);
    expect(screen.getByTestId("finding-next").textContent).toBe("Waiting for HR to confirm how this leave is recorded. Nothing is carried until then.");
    expect(screen.queryByTestId("carried-figure")).toBeNull();
    expect(screen.queryByText("Confirm: recorded correctly")).toBeNull(); // Finance is not offered HR's step
    cleanup();
    await show([fin({ ...proposal, needs: "verify", hr_decision: "confirmed", hr_by: "Fictional Hana", hr_evidence: true })]);
    expect(screen.getByTestId("hr-answer").textContent).toBe("HR (Fictional Hana): confirmed how the leave is recorded");
    expect((screen.getByLabelText("What you found") as HTMLSelectElement).value).toBe("recover"); // the proposal is offered for verification
    expect((screen.getByLabelText("Amount (your own figure)") as HTMLInputElement).value).toBe("300");
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false); // payment is confirmed by the person, every time
    cleanup();
    await show([fin({ ...proposal, needs: "hr_disputed", hr_decision: "disputed", hr_by: "Fictional Hana", hr_note: "Fictional: recorded as the wrong type" })]);
    expect(screen.getByTestId("hr-answer").textContent).toBe("HR (Fictional Hana): disputed how the leave is recorded. Fictional: recorded as the wrong type");
    expect(screen.getByTestId("finding-next").textContent).toMatch(/HR disputed how this leave is recorded\. Nothing is carried\./);
  });

  it("Finance, a carried figure: where it is, and a withdrawal with a reason that says what happens to the run; one on an approved run offers none", async () => {
    const carried = { adjustment_id: "a1", direction: "recover", amount: 300, currency: "AED", on_run_id: "r2", on_run_status: "draft", can_withdraw: true };
    await show([fin({ finding: "recover", status: "settled", needs: "none", carried })]);
    expect(screen.getByTestId("carried-figure").textContent).toBe("Carried: recovery from pay, AED 300.00 · on a payroll run (draft)");
    expect(screen.getByLabelText("If this figure is wrong: why it is withdrawn")).toBeTruthy();
    expect(screen.getByText(/This figure is on a draft payroll run\. Withdrawing it removes its line from that draft\..*The withdrawn figure stays on record\./)).toBeTruthy();
    expect(screen.queryByLabelText("What you found")).toBeNull(); // a carried figure is withdrawn, not edited
    cleanup();
    await show([fin({ finding: "recover", status: "settled", needs: "none", carried: { ...carried, on_run_status: "pending_approval" } })]);
    expect(screen.getByText(/Withdrawing it stops that run from being forwarded or approved; it must be returned and prepared again\./)).toBeTruthy();
    cleanup();
    await show([fin({ finding: "underpaid", status: "settled", needs: "none", carried: { ...carried, direction: "pay_employee", on_run_id: null, on_run_status: null } })]);
    expect(screen.getByTestId("carried-figure").textContent).toBe("Carried: owed to the employee, AED 300.00 · not on a payroll run yet");
  });

  it("HR sees the leave it is asked to classify and nothing of the figure: no amount, no reason, no authorisation, no settle form", async () => {
    await show([{ ...base, finding_id: "f2", role: "hr", direction: "recover", needs: "hr_classification", leave_status: "submitted" }]);
    const text = screen.getByTestId("leave-pay-differences").textContent ?? "";
    expect(text).toMatch(/Leave whose record HR is asked to confirm before Finance carries a pay difference to payroll\. You approve no amount here\./);
    expect(text).toMatch(/Finance found a pay difference for this month, which was already paid \(an amount to recover from pay\)\./);
    expect(text).toMatch(/You confirm the leave record only\. The amount is Finance's to verify and is not shown to HR\./);
    expect(text).not.toMatch(/AED|300|Authorised by|Recorded:/);
    expect(screen.getByRole("button", { name: "Confirm: recorded correctly" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dispute" })).toBeTruthy();
    expect(screen.queryByLabelText("What you found")).toBeNull();
  });
});
