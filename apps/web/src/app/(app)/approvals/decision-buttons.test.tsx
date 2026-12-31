/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => ({ decideApproval: vi.fn() }));
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock("@/lib/actions/approvals", () => action);
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { DecisionButtons } from "./decision-buttons";
import { getWriteState, markWriteFailed, markWritesReconciled, resetWriteStateForTests } from "@/lib/pwa/write-tracker";

const STEP = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { resetWriteStateForTests(); action.decideApproval.mockReset(); router.replace.mockReset(); vi.spyOn(window, "confirm").mockReturnValue(true); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const approve = async () => { await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve" })); }); };

describe("DecisionButtons on an old page (Session C1, F-01)", () => {
  it("a request withdrawn after the page loaded: the list is reloaded with a short reason instead of leaving the row in place", async () => {
    action.decideApproval.mockResolvedValue({ error: "This request was cancelled by the person who sent it, so there is nothing to decide. Your list has been updated.", stale: "withdrawn" });
    render(<DecisionButtons approvalId={STEP} />);
    await approve();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/approvals?updated=withdrawn"));
    expect(action.decideApproval).toHaveBeenCalledTimes(1); // no retry
  });
  it("a request already decided elsewhere reloads the list the same way", async () => {
    action.decideApproval.mockResolvedValue({ error: "x", stale: "closed" });
    render(<DecisionButtons approvalId={STEP} />);
    await approve();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/approvals?updated=closed"));
  });
  it("an ordinary refusal stays on the row with its message; an ordinary approval asks once and shows nothing", async () => {
    action.decideApproval.mockResolvedValue({ error: "Only the assigned approver can decide this approval" });
    render(<DecisionButtons approvalId={STEP} />);
    await approve();
    await waitFor(() => expect(screen.getByText("Only the assigned approver can decide this approval")).toBeTruthy());
    expect(router.replace).not.toHaveBeenCalled();
    cleanup();
    action.decideApproval.mockResolvedValue({ error: null });
    render(<DecisionButtons approvalId={STEP} />);
    await approve();
    await waitFor(() => expect(action.decideApproval).toHaveBeenCalledTimes(2));
    expect(window.confirm).toHaveBeenCalledTimes(2); // the one existing confirmation per press, none added
    expect(router.replace).not.toHaveBeenCalled();
  });
});

// After integrating Stage 6A (main `deb172ca`): the interrupted-save lock and the C1 stale/withdrawn refresh live in the same two handlers.
// Every outcome, for Approve and for Reject.
describe.each([
  { name: "Approve", decision: "approved" },
  { name: "Reject", decision: "rejected" },
])("DecisionButtons: every outcome of $name (Stage 6A lock and C1 refresh together)", ({ name, decision }) => {
  const press = async () => {
    if (name === "Approve") return approve();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reject" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Confirm reject" })); });
  };
  const controls = () => screen.getAllByRole("button") as HTMLButtonElement[];
  const sentOnce = () => { expect(action.decideApproval).toHaveBeenCalledTimes(1); expect(action.decideApproval.mock.calls[0]![0]).toMatchObject({ approvalId: STEP, decision }); };

  it("saved: no message, no reload, the reject box closes", async () => {
    action.decideApproval.mockResolvedValue({ error: null });
    render(<DecisionButtons approvalId={STEP} />);
    await press();
    await waitFor(sentOnce);
    expect(router.replace).not.toHaveBeenCalled();
    expect(document.querySelector(".text-destructive")).toBeNull();
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy(); // back to the two buttons
    expect(controls().every((b) => !b.disabled)).toBe(true);
  });
  it("refused by the server: the message stays on the row, nothing reloads, the buttons stay usable", async () => {
    action.decideApproval.mockResolvedValue({ error: "Only the assigned approver can decide this approval" });
    render(<DecisionButtons approvalId={STEP} />);
    await press();
    await waitFor(() => expect(screen.getByText("Only the assigned approver can decide this approval")).toBeTruthy());
    expect(router.replace).not.toHaveBeenCalled();
    expect(controls().every((b) => !b.disabled)).toBe(true);
    if (name === "Reject") expect(screen.getByRole("button", { name: "Confirm reject" })).toBeTruthy(); // the reason is kept for another try
  });
  it.each(["withdrawn", "closed"] as const)("the request was %s meanwhile (C1): the list reloads with the reason, once", async (stale) => {
    action.decideApproval.mockResolvedValue({ error: "x", stale });
    render(<DecisionButtons approvalId={STEP} />);
    await press();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/approvals?updated=${stale}`));
    expect(router.replace).toHaveBeenCalledTimes(1);
    sentOnce();
    expect(getWriteState().held).toBe(false); // an answered call is not an interrupted save
  });
  it("the save was interrupted with the outcome unknown (Stage 6A): locked, told not to repeat it, no reload, not sent again; unlocked after the re-read", async () => {
    action.decideApproval.mockImplementation(async () => { markWriteFailed(false); throw new TypeError("Failed to fetch"); });
    render(<DecisionButtons approvalId={STEP} />);
    await press();
    await waitFor(() => expect(controls().every((b) => b.disabled)).toBe(true));
    // While it is being checked the page-wide notice is the one status (the row may be gone once checked): the row says nothing of its own.
    expect(document.body.textContent).not.toMatch(/decision/);
    expect(router.replace).not.toHaveBeenCalled();
    sentOnce();
    await act(async () => { markWritesReconciled(getWriteState().holdId); });
    expect(controls().every((b) => !b.disabled)).toBe(true);
    expect(screen.getByText("Your decision wasn’t saved. You can try again.")).toBeTruthy(); // the row is still here after the check
    sentOnce(); // nothing was resent by the unlock
  });
  it("offline, certainly not sent (Stage 6A): says nothing was sent, stays usable, no reload", async () => {
    action.decideApproval.mockImplementation(async () => { markWriteFailed(true); throw new TypeError("Failed to fetch"); });
    render(<DecisionButtons approvalId={STEP} />);
    await press();
    await waitFor(() => expect(screen.getByText(/your decision wasn’t sent/i)).toBeTruthy());
    expect(controls().every((b) => !b.disabled)).toBe(true);
    expect(router.replace).not.toHaveBeenCalled();
  });
  it("an interrupted save followed by a withdrawn answer on the next try: the old notice is cleared and the list reloads", async () => {
    action.decideApproval.mockImplementationOnce(async () => { markWriteFailed(true); throw new TypeError("Failed to fetch"); });
    action.decideApproval.mockResolvedValueOnce({ error: "x", stale: "withdrawn" });
    render(<DecisionButtons approvalId={STEP} />);
    await press();
    await waitFor(() => expect(screen.getByText(/wasn’t sent/)).toBeTruthy());
    if (name === "Approve") await approve(); else await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Confirm reject" })); });
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/approvals?updated=withdrawn"));
  });
});

describe("leave rejection reason", () => {
  const reject = async (value: string) => {
    fireEvent.change(screen.getByRole("textbox"), { target: { value } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Confirm reject" })); });
  };
  it("a blank reason sends nothing; a reason is sent", async () => {
    action.decideApproval.mockResolvedValue({ error: null });
    render(<DecisionButtons approvalId={STEP} reasonRequired />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reject" })); });
    await reject("  ");
    expect(screen.getByText(/Give a short reason/)).toBeTruthy();
    expect(action.decideApproval).not.toHaveBeenCalled();
    await reject("Cover is needed");
    await waitFor(() => expect(action.decideApproval).toHaveBeenCalledWith({ approvalId: STEP, decision: "rejected", comments: "Cover is needed" }));
  });
});
