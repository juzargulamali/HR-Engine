/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Row 97, provisional Annual Leave: the recheck state "confirmation_needed" means the balance on record covers the days but HR's confirmation is
// absent, out of date or held. It is never worded as a shortfall or an advance, and an unknown state is held, never covered. Fictional data only.
vi.mock("@/lib/actions/leave", () => ({ confirmLeaveAdvance: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { advanceRecheckLine, impactWarning, parseAdvanceRecheck, parseLeaveRequestImpact } from "./requestPreview";
import { LeaveAdvanceRechecksForHr, parseHrAdvanceRechecks } from "@/app/(app)/approvals/leave-advance-recheck-section";
import { AdvanceRecheckNote } from "@/app/(app)/leave/advance-recheck-note";

afterEach(cleanup);
const raw = (o: Record<string, unknown> = {}) => ({ state: "confirmation_needed", balance: 12, days: 4, confirmation_state: "stale", confirmation_reason: "HR has not confirmed this balance", confirmed_through: "2041-01-01", next_actor: "hr", advance_needed: 0, ...o });

describe("confirmation_needed", () => {
  it("the reviewer is told HR confirms first; no shortfall, no advance wording", () => {
    const c = parseAdvanceRecheck(raw())!;
    expect(c.state).toBe("confirmation_needed");
    const line = advanceRecheckLine(c, "reviewer")!;
    expect(line).toBe("Next: HR confirms this Annual Leave balance, then you can approve. The balance on record is provisional.");
    for (const who of ["reviewer", "hr", "requester"] as const) expect(advanceRecheckLine(c, who)).not.toMatch(/shortfall|advance|short\b|does not cover/i);
    const impact = parseLeaveRequestImpact({ request_id: "r1", status: "submitted", waiting: true, total_days: 4, advance_days: null, position: { kind: "annual", days: 4, available: 12, pending: 0, booked: 0, projected: 8, confirmed: false, confirmation_state: "stale" }, recheck: raw() });
    expect(impactWarning(impact!)).toBe(line);
  });
  it("the employee's note says the request waits for HR and is kept, and offers no advance button", () => {
    render(<AdvanceRecheckNote requestId="r1" recheck={parseAdvanceRecheck(raw())} />);
    expect(screen.getByTestId("advance-recheck").textContent).toMatch(/waiting for HR to confirm your Annual Leave balance.*kept/);
    expect(screen.queryByTestId("advance-recheck-confirm")).toBeNull();
  });
  it("HR's list shows it with a link to the Leave tab and a 'then retry' note", () => {
    const rows = parseHrAdvanceRechecks([{ ...raw(), request_id: "r1", employee_id: "e1", employee_name: "Fictional Noor", start_date: "2041-04-10", end_date: "2041-04-13", total_days: 4 }])!;
    render(<LeaveAdvanceRechecksForHr load={{ state: "ok", rows }} />);
    expect(screen.getByTestId("leave-advance-recheck-confirmation_needed")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Confirm leave balances/ }).getAttribute("href")).toBe("/employees/e1?tab=leave");
    expect(screen.getByTestId("recheck-then-retry").textContent).toMatch(/reviewer approves again/);
  });
  it("an unknown future state is held and says it could not tell, on every screen; it is never covered", () => {
    const c = parseAdvanceRecheck({ state: "from_the_future" })!;
    expect(c.state).toBe("unknown");
    expect(advanceRecheckLine(c, "reviewer")).toMatch(/could not tell.*held/);
    render(<AdvanceRecheckNote requestId="r1" recheck={c} />);
    expect(screen.getByTestId("advance-recheck").textContent).toMatch(/could not tell/);
  });
});
