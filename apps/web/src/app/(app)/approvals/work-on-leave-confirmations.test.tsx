/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => ({ confirmLeaveDayWork: vi.fn() }));
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock("@/lib/actions/leaveDayReview", () => action);
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { WorkOnLeaveConfirmations } from "./work-on-leave-confirmations";
import { mapReviewError, parseManagerLeaveDayWork } from "@/lib/attendance/leave-day-review";

const REQ = "11111111-1111-4111-8111-111111111111";
const waiting = { request_id: REQ, employee_id: "e1", employee_name: "Test Person", local_date: "2026-11-03", recorded_minutes: 245, confirmed_days: null, confirmed_at: null, confirmed_by_me: null, note: null };
const confirmed = { ...waiting, local_date: "2026-11-04", confirmed_days: 0.5, confirmed_at: "2026-11-05T08:00:00Z", confirmed_by_me: true, note: "Covered the morning handover" };

beforeEach(() => { action.confirmLeaveDayWork.mockReset(); router.refresh.mockReset(); });
afterEach(() => cleanup());

describe("WorkOnLeaveConfirmations (Q20: the manager confirms the work before HR restores anything)", () => {
  it("shows the recorded time, says a clock-in restores nothing by itself, and needs both a choice and a note before it can be sent", () => {
    render(<WorkOnLeaveConfirmations rows={[waiting, confirmed]} />);
    expect(screen.getByText(/A recorded clock-in does not restore leave on its own/)).toBeTruthy();
    expect(screen.getByText(/Test Person, Tue,? 3 Nov 2026 · 4h 05m recorded/)).toBeTruthy();
    const send = screen.getByRole("button", { name: /Confirm \(cannot be changed afterwards\)/ }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Half a day" }));
    expect(send.disabled).toBe(true); // a note is required
    fireEvent.change(screen.getByLabelText(/What was the work/), { target: { value: "Fictional: covered the morning handover" } });
    expect(send.disabled).toBe(false);
    // the day already confirmed is shown as text, with no control
    expect(screen.getByTestId("work-on-leave-confirmed").textContent).toMatch(/Half a day worked \(confirmed by you\)\. HR reviews the day\./);
    expect(screen.getAllByTestId("work-on-leave-row")).toHaveLength(1);
  });

  it("sends ONE confirmation on a double submit and says that nothing was restored by this step", async () => {
    let finish: (v: { error: null; confirmedDays: number }) => void = () => undefined;
    action.confirmLeaveDayWork.mockReturnValue(new Promise((r) => { finish = r; }));
    render(<WorkOnLeaveConfirmations rows={[waiting]} />);
    fireEvent.click(screen.getByRole("button", { name: "The whole day" }));
    fireEvent.change(screen.getByLabelText(/What was the work/), { target: { value: "Fictional: site visit" } });
    const form = screen.getByTestId("work-on-leave-row");
    await act(async () => { fireEvent.submit(form); fireEvent.submit(form); });
    expect(action.confirmLeaveDayWork).toHaveBeenCalledTimes(1);
    expect(action.confirmLeaveDayWork).toHaveBeenCalledWith({ requestId: REQ, localDate: "2026-11-03", confirmedDays: 1, note: "Fictional: site visit" });
    await act(async () => { finish({ error: null, confirmedDays: 1 }); });
    await waitFor(() => expect(screen.getByTestId("work-on-leave-saved").textContent).toMatch(/The whole day worked for Test Person .* nothing was restored by this step/));
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("a refusal is shown as written and the choice stays; nothing is reported as saved", async () => {
    action.confirmLeaveDayWork.mockResolvedValue({ error: "Only the employee's manager may confirm work on a leave day.", confirmedDays: null });
    render(<WorkOnLeaveConfirmations rows={[waiting]} />);
    fireEvent.click(screen.getByRole("button", { name: "No work to count" }));
    fireEvent.change(screen.getByLabelText(/What was the work/), { target: { value: "Fictional" } });
    await act(async () => { fireEvent.submit(screen.getByTestId("work-on-leave-row")); });
    await waitFor(() => expect(screen.getByTestId("work-on-leave-error").textContent).toBe("Only the employee's manager may confirm work on a leave day."));
    expect(screen.queryByTestId("work-on-leave-saved")).toBeNull();
  });
});

describe("leave day review wording", () => {
  it("passes the database's manager-confirmation refusals through as written and hides anything else", () => {
    const missing = "The employee's manager has not confirmed the work on this day yet. Ask the manager to confirm it; then you can restore the confirmed part.";
    expect(mapReviewError(missing, "x")).toBe(missing);
    expect(mapReviewError("The manager confirmed 0.5 day of work on this day. You can restore at most that.", "x")).toMatch(/restore at most that/);
    expect(mapReviewError("You cannot review work on your own leave. Ask another HR Admin.", "x")).toMatch(/your own leave/);
    expect(mapReviewError('relation "leave_day_work_confirmations" does not exist', "Could not save.")).toBe("Could not save.");
  });
  it("the manager's list is a JSON array; anything else is a failed read, never an empty list", () => {
    expect(parseManagerLeaveDayWork([])).toEqual([]);
    expect(parseManagerLeaveDayWork([{ ...waiting, recorded_minutes: "245", confirmed_days: "0.5" }])![0]).toMatchObject({ recorded_minutes: 245, confirmed_days: 0.5 });
    expect(parseManagerLeaveDayWork(null)).toBeNull();
    expect(parseManagerLeaveDayWork({ rows: [] })).toBeNull();
  });
});
