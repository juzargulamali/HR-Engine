/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/lib/actions/leaveDayReview", () => ({ getLeaveDayReview: vi.fn(), decideLeaveDayReview: vi.fn() }));
vi.mock("@/lib/actions/recoveryWindows", () => ({ correctAttendanceSession: vi.fn(), closeMissingClockOut: vi.fn(), addMissingAttendance: vi.fn(), listUncoveredDatesAfterClose: vi.fn() }));

import * as actions from "@/lib/actions/leaveDayReview";
import { LeaveDayReviewPanel } from "./leave-day-review-panel";
import { RegisterTable } from "./register-table";
import type { RegisterRowView } from "./register-types";
import type { LeaveDayReview } from "@/lib/attendance/leave-day-review";

afterEach(cleanup);
const REQ = "11111111-1111-4111-8111-111111111111";
const review = (over: Partial<LeaveDayReview> = {}): LeaveDayReview => ({
  request_id: REQ, employee_name: "Lena Leave", time_zone: "Asia/Dubai", local_date: "2027-01-12", leave_type_code: "annual", request_status: "approved",
  start_date: "2027-01-11", end_date: "2027-01-13", half_day_start: false, half_day_end: false, request_total_days: 3, eligibility: "actionable", review_only_reasons: [],
  original_charge: 1, funding: [{ source: "leave_ledger", ledger_id: "l1", entry_type: "deduction", amount_days: -3, restored_days: 0, remaining_days: -3 }],
  recorded_minutes: 490, open_clock: false, evidence_token: "tok-abc",
  work_segments: [{ session_id: "s1", segment_id: "g1", work_mode: "office", project_name: "Atlas", minutes_on_date: 490, segment_start: "2027-01-12T05:00:00Z", segment_end: "2027-01-12T13:10:00Z" }],
  related_recovery: [], previously_adjusted: false, restorable_days: 1, review: null, decided: false, ...over,
});
const mountPanel = async (r: LeaveDayReview) => {
  vi.mocked(actions.getLeaveDayReview).mockResolvedValue({ error: null, review: r });
  const onDone = vi.fn();
  render(<LeaveDayReviewPanel requestId={REQ} localDate="2027-01-12" onDone={onDone} />);
  await screen.findByTestId("leave-review-facts");
  return onDone;
};
beforeEach(() => { vi.mocked(actions.getLeaveDayReview).mockReset(); vi.mocked(actions.decideLeaveDayReview).mockReset(); });

describe("LeaveDayReviewPanel", () => {
  it("shows charge, funding, recorded time and the segment side by side", async () => {
    await mountPanel(review());
    expect(screen.getByTestId("leave-review-charge").textContent).toBe("1 day");
    expect(screen.getByTestId("leave-review-funding").textContent).toContain("Annual Leave balance");
    expect(screen.getByTestId("leave-review-recorded").textContent).toContain("8h 10m");
    expect(screen.getByTestId("leave-review-segments").textContent).toContain("Atlas");
  });

  it("actionable: choice, reason and confirmation come before one decision is sent", async () => {
    vi.mocked(actions.decideLeaveDayReview).mockResolvedValue({ error: null, result: { review_id: "r1", local_date: "2027-01-12", decision: "restore_half", restored_days: 0.5, reason: "Approved by manager", decided_at: "2027-01-13T00:00:00Z", replayed: false } });
    await mountPanel(review());
    fireEvent.click(screen.getByRole("button", { name: "Restore half (0.5 day)" }));
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true); // reason required
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Approved by manager" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(actions.decideLeaveDayReview).not.toHaveBeenCalled();
    expect(screen.getByTestId("leave-review-confirm").textContent).toContain("Restore 0.5 day of Annual Leave to Lena Leave for Tue, 12 Jan 2027? This cannot be undone.");
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await screen.findByTestId("leave-review-saved");
    expect(actions.decideLeaveDayReview).toHaveBeenCalledWith({ requestId: REQ, localDate: "2027-01-12", decision: "restore_half", reason: "Approved by manager", evidenceToken: "tok-abc" });
    expect(screen.getByTestId("leave-review-saved").textContent).toContain("Saved.");
  });

  it("a double click on Confirm sends one call", async () => {
    let release!: (v: Awaited<ReturnType<typeof actions.decideLeaveDayReview>>) => void;
    vi.mocked(actions.decideLeaveDayReview).mockImplementation(() => new Promise((r) => { release = r; }));
    await mountPanel(review());
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Worked by choice" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const confirm = screen.getByRole("button", { name: "Confirm" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(actions.decideLeaveDayReview).toHaveBeenCalledTimes(1);
    release({ error: null, result: { review_id: "r1", local_date: "2027-01-12", decision: "keep", restored_days: 0, reason: "Worked by choice", decided_at: "2027-01-13T00:00:00Z", replayed: false } });
    await screen.findByTestId("leave-review-saved");
  });

  it("a replayed result reads as already recorded, not an error", async () => {
    vi.mocked(actions.decideLeaveDayReview).mockResolvedValue({ error: null, result: { review_id: "r1", local_date: "2027-01-12", decision: "restore_one", restored_days: 1, reason: "Same", decided_at: "2027-01-13T00:00:00Z", replayed: true } });
    await mountPanel(review());
    fireEvent.click(screen.getByRole("button", { name: "Restore one day" }));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Same" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    const saved = await screen.findByTestId("leave-review-saved");
    expect(saved.textContent).toContain("Already recorded.");
    expect(screen.queryByTestId("leave-review-error")).toBeNull();
  });

  it("shows the database's exact message for a refusal and allows going back", async () => {
    vi.mocked(actions.decideLeaveDayReview).mockResolvedValue({ error: "Not enough charge is left on this day to restore that much.", result: null });
    await mountPanel(review());
    fireEvent.click(screen.getByRole("button", { name: "Restore one day" }));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect((await screen.findByTestId("leave-review-error")).textContent).toBe("Not enough charge is left on this day to restore that much.");
  });

  it("review-only: reasons in plain language, no action buttons", async () => {
    await mountPanel(review({ leave_type_code: "recovery", eligibility: "review_only", review_only_reasons: ["recovery_leave_review_only", "no_recorded_work"], restorable_days: 0, related_recovery: [{ window_id: "w1", window_index: 1, window_start: "2027-01-12T05:00:00Z", window_end: "2027-01-13T05:00:00Z", recorded_seconds: 3600, entitlement_days: 0, band: null, status: "closed", credited_days: 0 }] }));
    const box = screen.getByTestId("leave-review-only");
    expect(box.textContent).toContain("Review only — no change can be made here");
    expect(box.textContent).toContain("Recovery Leave days are review only.");
    expect(screen.queryByRole("button", { name: /Keep|Restore|Confirm|Continue/ })).toBeNull();
    expect(screen.getByTestId("leave-review-recovery").textContent).toContain("for information — this recorded time is not proof of an earned credit");
  });

  it("decided: shows the decision, reason, who, and no buttons even if still eligible", async () => {
    await mountPanel(review({ decided: true, restorable_days: 0.5, review: { id: "r1", status: "decided", decision: "restore_half", reason: "Manager asked", decided_by: "7c1f0000-0000-4000-8000-000000000001", decided_at: "2027-01-13T08:00:00Z", restored_days: 0.5 } }));
    const d = screen.getByTestId("leave-review-decided").textContent!;
    expect(d).toContain("Restored 0.5 day of Annual Leave");
    expect(d).toContain("Manager asked");
    expect(d).toContain("by HR");
    expect(d).not.toContain("7c1f0000");
    expect(screen.queryByRole("button", { name: /Keep|Restore|Confirm|Continue/ })).toBeNull();
  });

  it("a failed load says it could not load and offers a retry", async () => {
    vi.mocked(actions.getLeaveDayReview).mockResolvedValueOnce({ error: "Could not load this review. Try again.", review: null });
    render(<LeaveDayReviewPanel requestId={REQ} localDate="2027-01-12" onDone={() => {}} />);
    expect((await screen.findByTestId("leave-review-load-error")).textContent).toContain("Could not load");
    vi.mocked(actions.getLeaveDayReview).mockResolvedValueOnce({ error: null, review: review() });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByTestId("leave-review-facts")).toBeTruthy());
  });
});

// HR Batch 1 correction: with no manager on record nobody can confirm the work, and the panel says who puts that right.
describe("no manager on record", () => {
  const mount = async (noManager: boolean | null) => {
    vi.mocked(actions.getLeaveDayReview).mockResolvedValue({ error: null, review: review(), confirmation: null, confirmationFailed: false, noManager });
    render(<LeaveDayReviewPanel requestId={REQ} localDate="2027-01-12" onDone={vi.fn()} />);
    await screen.findByTestId("leave-review-facts");
    return screen.getByTestId("leave-review-manager-confirmation").textContent ?? "";
  };

  it("says a manager must be assigned first and that an HR Admin records it on the person's profile", async () => {
    const text = await mount(true);
    expect(text).toContain("no manager is recorded for this person");
    expect(text).toContain("A manager must be assigned first: an HR Admin of the company records it in the Manager field on the person's employee profile.");
    expect(text).toContain("leave can be kept but not restored");
  });

  it("with a manager on record the ordinary line stays; a manager that could not be checked is said, never guessed", async () => {
    expect(await mount(false)).toContain("Not confirmed yet. The employee's manager confirms the work on Approvals");
    cleanup();
    const unknown = await mount(null);
    expect(unknown).toContain("could not be checked");
    expect(unknown).not.toContain("no manager is recorded");
  });
});

describe("register wiring", () => {
  const row = (requestId?: string): RegisterRowView => ({
    employeeId: "l1", name: "Lena Leave", timeZone: "Asia/Dubai", clockStatus: "clocked_out", attendanceStatus: "present", attendanceSource: "self_clock", workModes: ["office"],
    firstClockIn: null, lastClockOut: null, recordedSeconds: 29400, isProvisional: false, openSince: null, sessionCount: 1, recoverySummary: "none", reviewFlags: [], openAlertCount: 0,
    presenceConflict: null, onLeave: true, hrRecorded: false, manualHours: null, openSession: null,
    leaveOverlap: { leaveTypeCode: "annual", label: "Annual Leave", kind: "recorded", recordedSeconds: 29400, openSeconds: 0, requestId, localDate: "2027-01-12" },
  });
  const table = (r: RegisterRowView, canEdit = true) => render(<RegisterTable rows={[r]} details={{}} colleagues={[]} workDate="2027-01-12" canEdit={canEdit} nowIso="2027-01-12T10:00:00.000Z" />);

  it("Review opens the panel on the same screen and Close dismisses it", async () => {
    vi.mocked(actions.getLeaveDayReview).mockResolvedValue({ error: null, review: review() });
    table(row(REQ));
    fireEvent.click(screen.getByTestId("leave-review-open"));
    await screen.findByTestId("leave-review-facts");
    expect(actions.getLeaveDayReview).toHaveBeenCalledWith({ requestId: REQ, localDate: "2027-01-12" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("leave-review-panel")).toBeNull();
  });

  it("no Review control without edit rights or without a request id", () => {
    table(row(REQ), false);
    expect(screen.queryByTestId("leave-review-open")).toBeNull();
    cleanup();
    table(row(undefined));
    expect(screen.queryByTestId("leave-review-open")).toBeNull();
  });
});
