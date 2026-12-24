/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HR Batch 1 correction (Q13, Q01, Recovery limit): HR's three small controls on Approvals. MOCKED: the server actions (their database side is proven in
// packages/rls-tests/test/hr_leave_routing_checks.rls.test.ts and hr_recovery_integrity.rls.test.ts). Fictional data only.
const nameAction = vi.fn();
const advanceAction = vi.fn();
const exceptionAction = vi.fn();
vi.mock("@/lib/actions/leaveHr", () => ({
  nameLeaveReviewer: (...a: unknown[]) => nameAction(...a),
  decideLeaveAdvance: (...a: unknown[]) => advanceAction(...a),
  decideLeaveRecoveryException: (...a: unknown[]) => exceptionAction(...a),
}));

import { DecideLeaveAdvance, DecideLeaveRecoveryException, NameLeaveReviewer } from "./leave-hr-controls";

const sent = (fn: ReturnType<typeof vi.fn>) => Object.fromEntries((fn.mock.calls[0]![1] as FormData).entries());
beforeEach(() => { nameAction.mockReset(); advanceAction.mockReset(); exceptionAction.mockReset(); });
afterEach(cleanup);

describe("HR names a reviewer for a leave request nobody can decide", () => {
  const candidates = [{ employeeId: "e9", name: "Fictional Chief" }, { employeeId: "e8", name: "Fictional Lead" }];

  it("sends the chosen person and the reason, and after a refusal the choice and the reason are still there", async () => {
    nameAction.mockResolvedValue({ error: "Enter why a reviewer is being named (at least 5 characters)." });
    render(<NameLeaveReviewer approvalId="a1" candidates={candidates} />);
    fireEvent.change(screen.getByLabelText("Reviewer"), { target: { value: "e8" } });
    fireEvent.change(screen.getByLabelText("Why a reviewer is being named"), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Name reviewer" }));
    await waitFor(() => expect(screen.getByText(/at least 5 characters/)).toBeTruthy());
    expect(sent(nameAction)).toEqual({ approvalId: "a1", reviewerEmployeeId: "e8", reason: "abc" });
    expect((screen.getByLabelText("Reviewer") as HTMLSelectElement).value).toBe("e8");
    expect((screen.getByLabelText("Why a reviewer is being named") as HTMLInputElement).value).toBe("abc");
  });

  it("after it is saved the form is replaced by who now decides, so it cannot be sent twice", async () => {
    nameAction.mockResolvedValue({ error: null, saved: "Fictional Lead now decides this request." });
    render(<NameLeaveReviewer approvalId="a1" candidates={candidates} />);
    fireEvent.change(screen.getByLabelText("Reviewer"), { target: { value: "e8" } });
    fireEvent.change(screen.getByLabelText("Why a reviewer is being named"), { target: { value: "The reviewer has left." } });
    fireEvent.click(screen.getByRole("button", { name: "Name reviewer" }));
    await waitFor(() => expect(screen.getByText("Fictional Lead now decides this request.")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Name reviewer" })).toBeNull();
  });

  it("with nobody eligible it says so and who can put that right, instead of an empty list", () => {
    render(<NameLeaveReviewer approvalId="a1" candidates={[]} />);
    expect(screen.getByTestId("no-reviewer-a1").textContent).toMatch(/Nobody can be named yet/);
    expect(screen.queryByRole("button", { name: "Name reviewer" })).toBeNull();
  });
});

describe("round 2 (Q13): an executive's own leave", () => {
  it("with nobody eligible it says only a CEO or CTO for all companies can decide it, that the request is kept and that no other role stands in; no picker is drawn", () => {
    render(<NameLeaveReviewer approvalId="a1" candidates={[]} rule="global_executive" />);
    const text = screen.getByTestId("no-reviewer-a1").textContent ?? "";
    expect(text).toContain("can only be decided by a different, active CEO or CTO for all companies");
    expect(text).toContain("The request is kept and stays on this list");
    expect(text).toContain("a CEO or CTO of one company, a manager or HR cannot decide it instead");
    expect(screen.queryByRole("button", { name: "Name reviewer" })).toBeNull();
  });

  it("with someone eligible the picker says who may be named and that they are checked again when they decide", () => {
    render(<NameLeaveReviewer approvalId="a1" candidates={[{ employeeId: "e9", name: "Fictional Global Chief" }]} rule="global_executive" />);
    expect(screen.getByText(/only a different, active CEO or CTO for all companies can be named\. They are checked again when they decide\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Name reviewer" })).toBeTruthy();
  });

  it("for everyone else the earlier wording stays", () => {
    render(<NameLeaveReviewer approvalId="a1" candidates={[]} rule="line_or_executive" />);
    expect(screen.getByTestId("no-reviewer-a1").textContent).toContain("nobody above this person in the reporting line");
  });
});

describe("HR decides the advance and the Recovery Leave exception", () => {
  it("the pressed button is the decision that is sent, and a refused decline keeps the note", async () => {
    advanceAction.mockResolvedValue({ error: "Give a reason for declining: the employee and the manager see it." });
    render(<DecideLeaveAdvance requestId="r1" />);
    fireEvent.click(screen.getByRole("button", { name: "Decline the advance" }));
    await waitFor(() => expect(screen.getByText(/Give a reason for declining/)).toBeTruthy());
    expect(sent(advanceAction)).toEqual({ requestId: "r1", note: "", decision: "declined" });
    advanceAction.mockReset();
    advanceAction.mockResolvedValue({ error: "Could not save the decision on the advance. Nothing was changed. Try again." });
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: "Fictional note" } });
    fireEvent.click(screen.getByRole("button", { name: "Agree to the advance" }));
    await waitFor(() => expect(screen.getByText(/Nothing was changed/)).toBeTruthy());
    expect(sent(advanceAction)).toEqual({ requestId: "r1", note: "Fictional note", decision: "agreed" });
    expect((screen.getByLabelText(/^Note/) as HTMLInputElement).value).toBe("Fictional note");
  });

  it("the exception decision carries its reason, and once saved the buttons are gone", async () => {
    exceptionAction.mockResolvedValue({ error: null, saved: "You approved the exception. The request still needs its reviewer's decision." });
    render(<DecideLeaveRecoveryException requestId="r2" />);
    fireEvent.change(screen.getByLabelText("Reason for your decision"), { target: { value: "Fictional project close" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve the exception" }));
    await waitFor(() => expect(screen.getByText(/You approved the exception/)).toBeTruthy());
    expect(sent(exceptionAction)).toEqual({ requestId: "r2", note: "Fictional project close", decision: "approved" });
    expect(screen.queryByRole("button", { name: "Approve the exception" })).toBeNull();
  });
});
