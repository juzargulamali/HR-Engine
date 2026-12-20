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

const STEP = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { action.decideApproval.mockReset(); router.replace.mockReset(); vi.spyOn(window, "confirm").mockReturnValue(true); });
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
