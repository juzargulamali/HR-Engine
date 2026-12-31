/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ clockIn: vi.fn(), clockOut: vi.fn(), switchWorkSegment: vi.fn() }));
vi.mock("@/lib/actions/attendanceClocking", () => actions);

import { ClockControls } from "./clock-controls";
import { resetWriteStateForTests } from "@/lib/pwa/write-tracker";

beforeEach(() => { resetWriteStateForTests(); Object.values(actions).forEach((a) => a.mockReset()); });
afterEach(cleanup);
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); };

describe("clock confirmations", () => {
  it("says the recorded time in the employee's country zone, once", async () => {
    actions.clockIn.mockResolvedValue({ error: null, at: "2026-05-11T05:05:00Z" });
    render(<ClockControls isClockedIn={false} currentWorkMode={null} colleagues={[]} timeZone="Asia/Dubai" />);
    await press("Clock In");
    expect(screen.getByRole("status").textContent).toBe("You clocked in at 9:05 am.");
  });
  it.each([["Asia/Riyadh", "8:05 am"], ["Europe/Warsaw", "7:05 am"]])("uses %s", async (zone, time) => {
    actions.clockOut.mockResolvedValue({ error: null, at: "2026-05-11T05:05:00Z" });
    render(<ClockControls isClockedIn currentWorkMode="office" colleagues={[]} timeZone={zone} />);
    await press("Clock Out");
    expect(screen.getByRole("status").textContent).toBe(`You clocked out at ${time}.`);
  });
  it("confirms without a time when the time could not be read, and shows only the refusal when refused", async () => {
    actions.clockIn.mockResolvedValue({ error: null });
    render(<ClockControls isClockedIn={false} currentWorkMode={null} colleagues={[]} />);
    await press("Clock In");
    expect(screen.getByRole("status").textContent).toBe("You clocked in.");
    actions.clockIn.mockResolvedValue({ error: "You’re already clocked in." });
    await press("Clock In");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("You’re already clocked in.")).toBeTruthy();
  });
});
