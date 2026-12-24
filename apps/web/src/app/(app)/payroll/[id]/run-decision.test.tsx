/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Payroll roles (row 96 block B10): the Finance check and the CEO-or-CTO decision on the run page. MOCKED: the server action (its own
// test is src/lib/actions/payroll-decide.test.ts; the database side is packages/rls-tests/test/payroll_roles_workflow.rls.test.ts).
const action = vi.fn();
const refresh = vi.fn();
vi.mock("@/lib/actions/payroll", () => ({ decidePayrollRun: (...a: unknown[]) => action(...a) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { RunDecision } from "./run-decision";

const props = (over: Partial<Parameters<typeof RunDecision>[0]> = {}) => ({
  runId: "run-1", canDecide: true, stage: "finance" as const, version: "v-shown", canApprove: true, blockedBecause: null, alternates: null, openReviews: 0, leaveReviewsWaiting: 0, changedAfterCheck: false, materialChanges: 0, onHold: false, ...over,
});
beforeEach(() => { action.mockReset(); refresh.mockReset(); });
afterEach(cleanup);

describe("RunDecision", () => {
  it("Finance: ONE press forwards exactly the version on the page, the result is confirmed once, and no second signature is asked", async () => {
    action.mockResolvedValue({ error: null });
    render(<RunDecision {...props()} />);
    expect(screen.getByText(/No second Finance signature is needed\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Checked: forward to the CEO or CTO" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action).toHaveBeenCalledWith({ runId: "run-1", stage: "finance", decision: "approved", reason: undefined, version: "v-shown" });
    await waitFor(() => expect(screen.getByTestId("decision-done").textContent).toMatch(/^Checked and forwarded\./));
    expect(screen.queryByRole("button", { name: /forward|Return/ })).toBeNull(); // nothing left to press twice
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("executive: one approval, said to be final for whichever of the CEO or CTO decides first", async () => {
    action.mockResolvedValue({ error: null });
    render(<RunDecision {...props({ stage: "executive" })} />);
    expect(screen.getByText(/One approval is final: the CEO or the CTO, whoever decides first\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve this payroll run" }));
    await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ stage: "executive", decision: "approved", version: "v-shown" })));
    await waitFor(() => expect(screen.getByTestId("decision-done")).toBeTruthy());
  });

  it("returning needs a reason of the person's own; the reason travels and the page says what happens to the run", async () => {
    action.mockResolvedValue({ error: null });
    render(<RunDecision {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Return with a reason" }));
    const send = screen.getByRole("button", { name: "Return this run" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(screen.getByText(/A returned run pays nothing and stays on record\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Reason for returning this run/), { target: { value: "Fictional: allowance for F-002 is doubled" } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(action).toHaveBeenCalledWith({ runId: "run-1", stage: "finance", decision: "rejected", reason: "Fictional: allowance for F-002 is doubled", version: "v-shown" }));
    await waitFor(() => expect(screen.getByTestId("decision-done").textContent).toBe("Returned with your reason. HR sees it on the run."));
  });

  it("a conflicted person (own pay, or prepared the run) gets no approve button, is told why and who else can decide, and can still return it", () => {
    render(<RunDecision {...props({ canApprove: false, blockedBecause: "this run carries a change to your own pay", alternates: "Fictional Other can give it." })} />);
    expect(screen.getByTestId("decision-conflict").textContent).toBe("You can return this run, but not give its Finance check: this run carries a change to your own pay. Fictional Other can give it.");
    expect(screen.queryByRole("button", { name: /forward/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Return with a reason" })).toBeTruthy();
  });

  it.each([
    ["open Finance review cases", { openReviews: 2 }, "Every Finance review case above needs a decision first."],
    ["a leave review still waiting for this month", { leaveReviewsWaiting: 1 }, "A leave request for this month is still waiting for a Finance review."],
    ["records changed after the check", { materialChanges: 1 }, "The records changed after this run was checked. It can only be returned."],
    ["the encashment hold", { onHold: true }, "On hold: an approved monetary basis for leave encashment is pending."],
    ["an unreadable version", { version: null }, "The version of these figures could not be read. Reload the page."],
  ])("Finance cannot forward with %s: the button is off, the reason is on the page, returning stays open", (_n, over, why) => {
    render(<RunDecision {...props(over)} />);
    expect((screen.getByRole("button", { name: "Checked: forward to the CEO or CTO" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("decision-why-not").textContent).toBe(why);
    expect((screen.getByRole("button", { name: "Return with a reason" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("the leave review that holds the forward is linked, so Finance is never sent in a circle", () => {
    render(<RunDecision {...props({ leaveReviewsWaiting: 2 })} />);
    expect(screen.getByTestId("leave-reviews-waiting").textContent).toMatch(/^2 leave requests for this month are waiting for a Finance review\. Decide in Approvals/);
    expect(screen.getByRole("link", { name: /Decide in Approvals/ }).getAttribute("href")).toBe("/approvals");
  });

  it("executive: figures changed after Finance checked them can only be returned; open review cases are Finance's and do not block here", () => {
    render(<RunDecision {...props({ stage: "executive", changedAfterCheck: true })} />);
    expect((screen.getByRole("button", { name: "Approve this payroll run" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("decision-why-not").textContent).toBe("The figures changed after Finance checked them. It can only be returned.");
    cleanup();
    render(<RunDecision {...props({ stage: "executive", openReviews: 1 })} />);
    expect((screen.getByRole("button", { name: "Approve this payroll run" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("the other executive decided first, or the figures changed: one message, a working refresh, NO success message, and the decision is not resent", async () => {
    const message = "This step of the payroll run was already decided: approved by Fictional Cto on 02 Jun 2041 09:00 UTC. Nothing was changed. Refresh to see where the run stands.";
    action.mockResolvedValue({ error: message, stale: true });
    render(<RunDecision {...props({ stage: "executive" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve this payroll run" }));
    await waitFor(() => expect(screen.getByTestId("decision-error").textContent).toContain(message));
    expect(screen.queryByTestId("decision-done")).toBeNull();
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Refresh this run" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("decision-error")).toBeNull();
  });

  // Found in the browser walk: the page re-renders after an action, and by then the step is no longer this person's to decide.
  it("when the re-rendered page says there is nothing left to decide, the message is still there to read, with the refresh; with no message the card draws nothing", async () => {
    const message = "This step of the payroll run was already decided: approved by Fictional Ceo on 02 Jun 2041 09:00 UTC. Nothing was changed. Refresh to see where the run stands.";
    action.mockResolvedValue({ error: message, stale: true });
    const view = render(<RunDecision {...props({ stage: "executive" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve this payroll run" }));
    await waitFor(() => expect(screen.getByTestId("decision-error")).toBeTruthy());
    view.rerender(<RunDecision {...props({ stage: "executive", canDecide: false })} />);
    expect(screen.getByTestId("decision-error").textContent).toContain(message);
    expect(screen.queryByRole("button", { name: "Approve this payroll run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Return with a reason" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh this run" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(view.container.innerHTML).toBe("");
    cleanup();
    // success, then the re-render: the one completion message stays
    action.mockResolvedValue({ error: null });
    const ok = render(<RunDecision {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Checked: forward to the CEO or CTO" }));
    await waitFor(() => expect(screen.getByTestId("decision-done")).toBeTruthy());
    ok.rerender(<RunDecision {...props({ stage: "executive", canDecide: false })} />);
    expect(screen.getByTestId("decision-done").textContent).toMatch(/^Checked and forwarded\./);
    cleanup();
    expect(render(<RunDecision {...props({ canDecide: false })} />).container.innerHTML).toBe("");
  });

  it("a second tab of the same person: 'already recorded', never a second decision", async () => {
    action.mockResolvedValue({ error: null, already: true });
    render(<RunDecision {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Checked: forward to the CEO or CTO" }));
    await waitFor(() => expect(screen.getByTestId("decision-done").textContent).toBe("Your decision was already recorded. Nothing new was saved."));
  });

  it("an ordinary refusal keeps the buttons and offers no refresh", async () => {
    action.mockResolvedValue({ error: "This decision was refused. Nothing was changed. Reload the page.", stale: false });
    render(<RunDecision {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Checked: forward to the CEO or CTO" }));
    await waitFor(() => expect(screen.getByTestId("decision-error")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Refresh this run" })).toBeNull();
    expect(screen.getByRole("button", { name: "Checked: forward to the CEO or CTO" })).toBeTruthy();
  });
});
