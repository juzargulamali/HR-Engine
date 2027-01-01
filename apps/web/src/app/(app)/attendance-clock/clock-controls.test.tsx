/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ clockIn: vi.fn(), clockOut: vi.fn(), switchWorkSegment: vi.fn() }));
vi.mock("@/lib/actions/attendanceClocking", () => actions);

import { ClockControls } from "./clock-controls";
import { getWriteState, markWriteFailed, markWritesReconciled, resetWriteStateForTests } from "@/lib/pwa/write-tracker";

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

describe("a lost answer to a work mode switch", () => {
  const A = { id: "seg-a", workMode: "site_work", projectName: "Fictional Site A", leadId: "lead-1" };
  const colleagues = [{ id: "lead-1", name: "Fictional Lead One" }, { id: "lead-2", name: "Fictional Lead Two" }];
  const view = (segment: typeof A, sessionId: string | null = "shift-1") => <ClockControls isClockedIn={!!sessionId} sessionId={sessionId} currentWorkMode={sessionId ? segment.workMode : null} segment={sessionId ? segment : null} colleagues={colleagues} />;
  async function switchToSiteB() {
    actions.switchWorkSegment.mockImplementation(async () => { markWriteFailed(false); throw new TypeError("lost"); });
    const shown = render(view(A));
    await press("Switch work mode");
    fireEvent.change(screen.getByLabelText("Work mode"), { target: { value: "site_work" } });
    fireEvent.change(screen.getByLabelText(/^Project \(/), { target: { value: "Fictional Site B" } });
    fireEvent.change(screen.getByLabelText(/Project lead/), { target: { value: "lead-2" } });
    await press("Switch work mode");
    return shown;
  }
  const reread = async (shown: ReturnType<typeof render>, segment: typeof A, sessionId: string | null = "shift-1") => { await act(async () => { markWritesReconciled(getWriteState().holdId); shown.rerender(view(segment, sessionId)); }); };
  const said = () => screen.getByTestId("clock-recovery").textContent;

  it("the same entry still open is not a success, though the mode is the one asked for; the choice is kept and nothing is re-sent", async () => {
    const shown = await switchToSiteB(); await reread(shown, A);
    expect(said()).toBe("Your work mode hasn’t changed. Press Switch work mode to try again.");
    expect((screen.getByLabelText(/^Project \(/) as HTMLInputElement).value).toBe("Fictional Site B");
    expect(actions.switchWorkSegment).toHaveBeenCalledTimes(1);
  });
  it("a new entry with the asked project and lead is the change; the form closes", async () => {
    const shown = await switchToSiteB(); await reread(shown, { id: "seg-b", workMode: "site_work", projectName: "Fictional Site B", leadId: "lead-2" });
    expect(said()).toBe("Your work mode changed.");
    expect(screen.queryByLabelText(/^Project \(/)).toBeNull();
    expect(actions.switchWorkSegment).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["another project", { id: "seg-c", workMode: "site_work", projectName: "Fictional Site C", leadId: "lead-2" }],
    ["another lead", { id: "seg-c", workMode: "site_work", projectName: "Fictional Site B", leadId: "lead-1" }],
  ])("a different entry with %s confirms nothing", async (_, other) => {
    const shown = await switchToSiteB(); await reread(shown, other);
    expect(said()).toBe("We couldn’t confirm the change. Check the current work shown above before you switch again.");
  });
  it.each([
    ["a new shift holding exactly what was asked", "shift-2"],
    ["no open shift", null],
  ])("the shift the switch was sent from has ended: %s confirms nothing and nothing is re-sent", async (_, session) => {
    const shown = await switchToSiteB(); await reread(shown, { id: "seg-z", workMode: "site_work", projectName: "Fictional Site B", leadId: "lead-2" }, session);
    expect(said()).toBe("We couldn’t confirm that change: the shift you were switching has ended. Check your current shift.");
    expect(actions.switchWorkSegment).toHaveBeenCalledTimes(1);
  });
});
