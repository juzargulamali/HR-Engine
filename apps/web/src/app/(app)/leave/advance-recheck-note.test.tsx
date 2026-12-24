/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HR Batch 1 round 2 (Q01): the person's own waiting request when the advance has to be worked out again, and HR's list of requests held for a balance check.
// MOCKED: the server action (its database side is proven in packages/rls-tests/test/hr_leave_advance_recheck.rls.test.ts). Fictional data only.
const confirmAction = vi.fn();
vi.mock("@/lib/actions/leave", () => ({ confirmLeaveAdvance: (...a: unknown[]) => confirmAction(...a) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import type { AdvanceRecheck } from "@/lib/leave/requestPreview";
import { LeaveAdvanceRechecksForHr, parseHrAdvanceRechecks } from "../approvals/leave-advance-recheck-section";
import { AdvanceRecheckNote } from "./advance-recheck-note";

const recheck = (o: Partial<AdvanceRecheck> = {}): AdvanceRecheck => ({
  state: "consent_needed", days: 4, balance: 2, existingAdvance: 0, advanceNeeded: 2, advanceAfter: 2, advanceLimit: 10, consentedDays: 0, confirmationReason: null, ...o,
});
let confirmSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { confirmAction.mockReset(); confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true); });
afterEach(() => { cleanup(); confirmSpy.mockRestore(); });

describe("My Leave: a waiting request whose advance has changed", () => {
  it("shows the new figure and sends exactly that figure only after the person agrees; then says who decides next", async () => {
    confirmAction.mockResolvedValue({ error: null });
    render(<AdvanceRecheckNote requestId="11111111-1111-4111-8111-111111111111" recheck={recheck()} />);
    expect(screen.getByTestId("advance-recheck").textContent).toMatch(/It now needs 2 days of advance Annual Leave/);
    fireEvent.click(screen.getByRole("button", { name: "I am asking for 2 days as advance leave" }));
    expect(confirmSpy.mock.calls[0]![0]).toMatch(/Ask for 2 days of advance Annual Leave on this request\? After it, 2 days of advance leave would be outstanding \(the limit is 10 days\)\. HR and your approver still decide\. Nothing is taken off your balance now\./);
    await waitFor(() => expect(screen.getByTestId("advance-recheck-done")).toBeTruthy());
    expect(confirmAction).toHaveBeenCalledTimes(1);
    expect(confirmAction).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", 2);
    expect(screen.queryByTestId("advance-recheck-confirm")).toBeNull();     // it cannot be sent twice
  });
  it("declining the question sends nothing; a refusal is shown and the button stays", async () => {
    confirmSpy.mockReturnValue(false);
    render(<AdvanceRecheckNote requestId="r1" recheck={recheck()} />);
    fireEvent.click(screen.getByTestId("advance-recheck-confirm"));
    expect(confirmAction).not.toHaveBeenCalled();
    confirmSpy.mockReturnValue(true);
    confirmAction.mockResolvedValue({ error: "This request needs 3 day(s) of advance Annual Leave now, not 2. Reload the page and confirm the figure shown. Nothing was changed." });
    fireEvent.click(screen.getByTestId("advance-recheck-confirm"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/now, not 2\. Reload the page/));
    expect(screen.getByTestId("advance-recheck-confirm")).toBeTruthy();
  });
  it("an unknown shortfall offers no button: the request is kept and HR confirms the balance", () => {
    render(<AdvanceRecheckNote requestId="r1" recheck={recheck({ state: "balance_unknown", balance: 1, days: 3, confirmationReason: "HR has not confirmed this Annual Leave balance yet." })} />);
    expect(screen.getByTestId("advance-recheck").textContent).toMatch(/Your request is kept\. HR Admin confirms your balance/);
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("a failed read says so; states the waiting lines already cover, or that hold nothing, show nothing", () => {
    expect(renderToStaticMarkup(<AdvanceRecheckNote requestId="r1" recheck={undefined} />)).toContain("Could not load whether this request needs advance leave");
    for (const state of ["covered", "ready", "hr_needed", "hr_declined"] as const) expect(renderToStaticMarkup(<AdvanceRecheckNote requestId="r1" recheck={recheck({ state })} />)).toBe("");
    expect(renderToStaticMarkup(<AdvanceRecheckNote requestId="r1" recheck={null} />)).toBe("");
  });
});

describe("Approvals, HR: leave requests held for a balance check", () => {
  const raw = [
    { state: "balance_unknown", request_id: "r1", employee_id: "e1", employee_name: "Fictional Person", start_date: "2027-03-01", end_date: "2027-03-03", total_days: 3, days: 3, balance: 1, advance_needed: 2, advance_after: 2, advance_limit: 10, consented_days: 0, confirmation_reason: "HR has not confirmed this Annual Leave balance yet." },
    { state: "consent_needed", request_id: "r2", employee_id: "e2", employee_name: "Fictional Other", start_date: "2027-04-05", end_date: "2027-04-08", total_days: 4, days: 4, balance: 2, advance_needed: 2, advance_after: 2, advance_limit: 10, consented_days: 0 },
  ];
  it("says nothing was taken off, why each is held, and gives HR the way to the balance confirmation", () => {
    const html = renderToStaticMarkup(<LeaveAdvanceRechecksForHr load={{ state: "ok", rows: parseHrAdvanceRechecks(raw)! }} />);
    expect(html).toContain("Leave requests held for a balance check");
    expect(html).toContain("Nothing has been taken off any balance");
    expect(html).toContain("Fictional Person");
    expect(html).toContain("the shortfall cannot be known: HR has not confirmed this Annual Leave balance yet");
    expect(html).toContain('href="/employees/e1?tab=leave"');
    expect(html).toContain("Next: the employee confirms the figure on My Leave");
    expect(html).not.toMatch(/Approve|Reject<\/button/);
  });
  it("a failed read is 'could not load', never an empty list; nothing to show draws nothing", () => {
    expect(parseHrAdvanceRechecks({})).toBeNull();
    expect(parseHrAdvanceRechecks([{ state: "balance_unknown" }])).toBeNull();
    expect(renderToStaticMarkup(<LeaveAdvanceRechecksForHr load={{ state: "failed" }} />)).toContain("Could not load the leave requests held for a balance check");
    expect(renderToStaticMarkup(<LeaveAdvanceRechecksForHr load={{ state: "ok", rows: [] }} />)).toBe("");
    expect(renderToStaticMarkup(<LeaveAdvanceRechecksForHr load={{ state: "absent" }} />)).toBe("");
  });
});
