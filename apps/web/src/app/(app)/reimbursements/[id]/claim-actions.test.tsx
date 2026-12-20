/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => ({ submitClaim: vi.fn(), cancelClaim: vi.fn() }));
vi.mock("@/lib/actions/reimbursements", () => action);

import { ClaimActions } from "./claim-actions";

const CLAIM = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { action.submitClaim.mockReset().mockResolvedValue({ error: null }); action.cancelClaim.mockReset().mockResolvedValue({ error: null }); });
afterEach(() => cleanup());
const press = async (name: RegExp) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); };

describe("ClaimActions (Session C1, F-02)", () => {
  it("an empty draft is not sent: it says 'Add an expense before submitting.' and stays a draft that can still be submitted", async () => {
    render(<ClaimActions claimId={CLAIM} isDraft isCancellable={false} hasExpense={false} />);
    await press(/submit for approval/i);
    expect(screen.getByText("Add an expense before submitting.")).toBeTruthy();
    expect(action.submitClaim).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: /submit for approval/i }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("a draft with an expense is submitted in one press, with no extra confirmation step", async () => {
    render(<ClaimActions claimId={CLAIM} isDraft isCancellable={false} hasExpense />);
    await press(/submit for approval/i);
    await waitFor(() => expect(action.submitClaim).toHaveBeenCalledTimes(1));
    expect(action.submitClaim).toHaveBeenCalledWith(CLAIM);
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("shows the database's refusal when the last expense was removed elsewhere (the page still believed there was one)", async () => {
    action.submitClaim.mockResolvedValue({ error: "Add an expense before submitting." });
    render(<ClaimActions claimId={CLAIM} isDraft isCancellable={false} hasExpense />);
    await press(/submit for approval/i);
    await waitFor(() => expect(screen.getByText("Add an expense before submitting.")).toBeTruthy());
  });
  it("a cancel that was refused says why and never looks like a success", async () => {
    action.cancelClaim.mockResolvedValue({ error: "This claim can no longer be cancelled (status: approved)." });
    render(<ClaimActions claimId={CLAIM} isDraft={false} isCancellable hasExpense />);
    await press(/cancel claim/i);
    await waitFor(() => expect(screen.getByText("This claim can no longer be cancelled (status: approved).")).toBeTruthy());
    expect(action.cancelClaim).toHaveBeenCalledWith(CLAIM);
  });
});
