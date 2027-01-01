/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => ({ saveExpense: vi.fn(), findColleague: vi.fn(), jobsOn: vi.fn(), routePreview: vi.fn(), prepareExpenseReceipt: vi.fn() }));
vi.mock("@/lib/actions/expenses", () => action);

const upload = vi.hoisted(() => ({ uploadChosenFile: vi.fn() }));
vi.mock("@/lib/hr-upload-client", () => upload);

import { getWriteState, markWriteFailed, resetWriteStateForTests, unclaimedLoss } from "@/lib/pwa/write-tracker";
import { ExpenseForm } from "./expense-form";

const A = { employee_id: "11111111-1111-4111-8111-111111111111", name: "Fictional Current", employee_number: "F-1" };
const B = { employee_id: "22222222-2222-4222-8222-222222222222", name: "Fictional Former, left 15 Dec 2026", employee_number: "F-2" };
const CLAIM = "33333333-3333-4333-8333-333333333333";
const saved = { claimId: CLAIM, version: 1, stage: "waiting_confirmation", error: null };
const duplicate = { claimId: CLAIM, version: 1, stage: "draft", error: "A similar expense exists.", duplicate: true };

beforeEach(() => {
  action.saveExpense.mockReset().mockResolvedValue(saved); action.findColleague.mockReset().mockResolvedValue([B]);
  action.jobsOn.mockReset().mockResolvedValue([]); action.routePreview.mockReset().mockResolvedValue(null);
});
afterEach(() => cleanup());

const who = () => screen.getByLabelText("Entering for") as HTMLSelectElement;
const submitButton = () => screen.getByRole("button", { name: /^submit$|sending/i }) as HTMLButtonElement;
const choose = (value: string) => act(async () => { fireEvent.change(who(), { target: { value } }); });
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => act(async () => { fireEvent.submit(screen.getByTestId("expense-form")); });
const press = (name: RegExp) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
function show() {
  render(<ExpenseForm jobs={[]} colleagues={[A]} canFindOthers defaultCurrency="AED" today="2026-12-30" />);
  type(/^amount/i, "21"); type(/what was it for/i, "Fictional parking");
}
const sent = () => action.saveExpense.mock.calls.map((c) => c[0].employeeId);

describe("ExpenseForm: a failed attachment says what was saved", () => {
  const attach = () => fireEvent.change(document.querySelector("#receipt")!, { target: { files: [new File(["x"], "receipt.png", { type: "image/png" })] } });
  const shown = () => screen.getAllByRole("alert").map((a) => a.textContent).join(" | ");
  beforeEach(() => upload.uploadChosenFile.mockReset().mockResolvedValue("The file could not be uploaded."));

  it("a cut-off upload has one status: the form takes it, so the page-wide notice stays quiet", async () => {
    resetWriteStateForTests();
    upload.uploadChosenFile.mockImplementationOnce(async () => { markWriteFailed(false); return "The file could not be uploaded."; });
    show(); attach(); await submit();
    expect(getWriteState().open).toHaveLength(1);
    expect(unclaimedLoss(getWriteState())).toBeUndefined();
    resetWriteStateForTests();
  });

  it("nothing saved yet, and no save is attempted", async () => {
    show(); attach(); await submit();
    expect(shown()).toContain("Your expense hasn’t been saved yet.");
    expect(action.saveExpense).not.toHaveBeenCalled();
  });

  it("an earlier saved draft is named as unchanged", async () => {
    action.saveExpense.mockResolvedValueOnce(duplicate);
    show(); await submit(); attach(); await submit();
    expect(shown()).toContain("Your saved draft is unchanged.");
  });

  it("after an unanswered save, nothing is claimed about it", async () => {
    action.saveExpense.mockRejectedValueOnce(new Error("connection lost"));
    show(); await submit(); attach(); await submit();
    expect(shown()).toContain("The file could not be uploaded.");
    expect(shown()).not.toMatch(/saved yet|unchanged/);
  });
});

describe("ExpenseForm: the person shown is the person saved", () => {
  it("a saved draft keeps its person: no other choice, and a way to open it or start a separate entry", async () => {
    action.saveExpense.mockResolvedValueOnce(duplicate);
    show(); await choose(A.employee_id); await submit();
    expect(who().disabled).toBe(true);
    expect(who().value).toBe(A.employee_id);
    expect(screen.queryByRole("button", { name: /^find$/i })).toBeNull();
    expect(screen.getByTestId("expense-held").textContent).toContain("Fictional Current");
    expect((screen.getByRole("link", { name: /open the saved draft/i }) as HTMLAnchorElement).getAttribute("href")).toBe(`/reimbursements/${CLAIM}`);
    type(/separate purchase/i, "Fictional: a second purchase"); await submit();
    expect(sent()).toEqual([A.employee_id, A.employee_id]);
    expect(action.saveExpense.mock.calls[1]![0].claimId).toBe(CLAIM);
  });

  it("a separate entry is blank, for Myself, with new keys: nothing of the draft moves to it", async () => {
    action.saveExpense.mockResolvedValueOnce(duplicate);
    show(); await choose(A.employee_id); await submit();
    await press(/start a separate entry/i);
    expect(who().disabled).toBe(false);
    expect(who().value).toBe("");
    expect((screen.getByLabelText(/what was it for/i) as HTMLInputElement).value).toBe("");
    type(/^amount/i, "21"); type(/what was it for/i, "Fictional parking"); await submit();
    const [first, second] = action.saveExpense.mock.calls.map((c) => c[0]);
    expect([second.claimId, second.receiptPath, second.employeeId]).toEqual([null, null, null]);
    expect(second.clientKey).not.toBe(first.clientKey);
  });

  it("a lost answer also keeps the person, and Submit finishes it with the same key", async () => {
    action.saveExpense.mockRejectedValueOnce(new Error("connection lost"));
    show(); await choose(A.employee_id); await submit();
    expect(who().disabled).toBe(true);
    expect(screen.getByTestId("expense-held").textContent).toContain("may have been saved");
    await submit();
    const [first, second] = action.saveExpense.mock.calls.map((c) => c[0]);
    expect([second.employeeId, second.clientKey]).toEqual([A.employee_id, first.clientKey]);
  });

  it("an answer that says the save is unknown holds the person; a plain refusal does not", async () => {
    action.saveExpense.mockResolvedValueOnce({ claimId: null, version: null, stage: null, error: "That job cannot be used." });
    show(); await choose(A.employee_id); await submit();
    expect(who().disabled).toBe(false);
    action.saveExpense.mockResolvedValueOnce({ claimId: null, version: null, stage: null, error: "We couldn't confirm the change.", uncertain: true });
    await submit();
    expect(who().disabled).toBe(true);
  });

  it("a late search result does not replace a later choice, and Submit waits for a search in progress", async () => {
    let answer!: (v: unknown) => void;
    action.findColleague.mockImplementation(() => new Promise((r) => { answer = r; }));
    show(); type(/exact name or employee number/i, "F-2"); await press(/^find$/i);
    expect(submitButton().disabled).toBe(true);
    await submit();
    expect(action.saveExpense).not.toHaveBeenCalled();
    await choose(A.employee_id);
    expect(submitButton().disabled).toBe(false);
    await act(async () => { answer([B]); });
    expect(who().value).toBe(A.employee_id);
    expect(screen.queryByText(/entering for fictional former/i)).toBeNull();
  });

  it("changing what is searched for drops the pending result and the old message", async () => {
    show(); type(/exact name or employee number/i, "F-2"); await press(/^find$/i);
    await waitFor(() => expect(screen.getByText(/^Entering for Fictional Former/)).toBeTruthy());
    type(/exact name or employee number/i, "F-9");
    expect(screen.queryByText(/^Entering for Fictional Former/)).toBeNull();
  });

  it("the next claim after a success is for Myself, with the found name and search cleared", async () => {
    show(); type(/exact name or employee number/i, "F-2"); await press(/^find$/i);
    await waitFor(() => expect(who().value).toBe(B.employee_id));
    await submit();
    expect(who().value).toBe("");
    expect([...who().options].map((o) => o.value)).toEqual(["", A.employee_id]);
    expect((screen.getByLabelText(/exact name or employee number/i) as HTMLInputElement).value).toBe("");
    type(/^amount/i, "5"); type(/what was it for/i, "Fictional tea"); await submit();
    expect(sent()).toEqual([B.employee_id, null]);
  });

  it("editing a saved claim names whose it is and offers no other person", async () => {
    render(<ExpenseForm jobs={[]} defaultCurrency="AED" today="2026-12-30" initial={{ claimId: CLAIM, version: 2, kind: "internal", projectId: null, jobReference: null, expenseDate: "2026-12-12", amount: 21,
      currency: "AED", purpose: "Fictional parking", category: "travel", paidBy: "employee", missingReceiptReason: "", hasReceipt: true, claimant: A.name, delegated: true }} />);
    expect(screen.getByTestId("expense-claimant").textContent).toContain("Fictional Current");
    expect(screen.queryByLabelText("Entering for")).toBeNull();
    expect(screen.getByRole("option", { name: "Fictional Current, with their own money" })).toBeTruthy();
  });
});
