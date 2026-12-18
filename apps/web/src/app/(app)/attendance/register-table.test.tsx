/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/lib/actions/recoveryWindows", () => ({
  correctAttendanceSession: vi.fn(),
  closeMissingClockOut: vi.fn(),
  addMissingAttendance: vi.fn(),
  listUncoveredDatesAfterClose: vi.fn(),
}));

import { RegisterTable } from "./register-table";
import type { RegisterDetail, RegisterRowView } from "./register-types";

afterEach(cleanup);

const base: RegisterRowView = {
  employeeId: "e1",
  name: "Alice Clocked",
  timeZone: "Asia/Dubai",
  clockStatus: "clocked_in",
  attendanceStatus: "present",
  attendanceSource: "self_clock",
  workModes: ["office"],
  firstClockIn: "2027-01-12T05:00:00.000Z",
  lastClockOut: null,
  recordedSeconds: 4 * 3600 + 5 * 60,
  isProvisional: true,
  openSince: "2027-01-12T05:00:00.000Z",
  sessionCount: 1,
  recoverySummary: "none",
  reviewFlags: [],
  openAlertCount: 0,
  presenceConflict: null,
  onLeave: false,
  hrRecorded: false,
  manualHours: null,
  openSession: null,
  leaveOverlap: null,
};
const NOW = "2027-01-12T09:15:00.000Z";
const rows: RegisterRowView[] = [
  base,
  { ...base, employeeId: "e2", name: "Bob Out", clockStatus: "clocked_out", lastClockOut: "2027-01-12T09:00:00.000Z", isProvisional: false, openSince: null, workModes: ["office", "wfh"], recordedSeconds: 8 * 3600 },
  { ...base, employeeId: "e3", name: "Cara Nothing", clockStatus: "not_started", attendanceStatus: "not_recorded", attendanceSource: null, workModes: [], firstClockIn: null, lastClockOut: null, recordedSeconds: 0, isProvisional: false, openSince: null, sessionCount: 0 },
  { ...base, employeeId: "e4", name: "Dan HrAdded", clockStatus: "clocked_out", lastClockOut: "2027-01-12T08:00:00.000Z", isProvisional: false, openSince: null, hrRecorded: true, recoverySummary: "needs_review", reviewFlags: ["hr_recorded", "unusual_long_work"], openAlertCount: 1 },
];
const details: Record<string, RegisterDetail> = {
  e1: {
    sessions: [
      {
        id: "s1",
        clockIn: "2027-01-12T05:00:00.000Z",
        clockOut: null,
        status: "open",
        hrClosedReason: null,
        recordedByHr: false,
        recordedByHrReason: null,
        recoveryModel: "windowed",
        segments: [{ id: "g1", mode: "site_work", projectName: "Tower", leadName: "Leo Lead", start: "2027-01-12T05:00:00.000Z", end: null, location: "start captured" }],
        corrections: [],
      },
    ],
    windows: [],
  },
};

function renderTable(canEdit = true) {
  return render(<RegisterTable rows={rows} details={details} colleagues={[{ id: "l1", name: "Leo Lead" }]} workDate="2027-01-12" canEdit={canEdit} nowIso={NOW} />);
}

describe("RegisterTable", () => {
  it("has the columns the register is specified to have, in order", () => {
    renderTable();
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual([
      "Employee",
      "Clock status",
      "Attendance for 2027-01-12",
      "Work mode",
      "First clock-in",
      "Last clock-out",
      "Recorded hours",
      "Recovery / review",
      "Edit",
    ]);
  });

  it("shows clock status as text for each real state, and keeps a clocked-out person Present", () => {
    renderTable();
    const alice = screen.getByText("Alice Clocked").closest("tr")!;
    expect(within(alice).getByText("Clocked in")).toBeTruthy();
    expect(within(alice).getByText("so far — still clocked in")).toBeTruthy(); // provisional while open
    const bob = screen.getByText("Bob Out").closest("tr")!;
    expect(within(bob).getByText("Clocked out")).toBeTruthy();
    expect(within(bob).getByText("Present")).toBeTruthy(); // presence stays Present after clock-out
    expect(within(bob).getByText("Office, Work from home")).toBeTruthy(); // every mode shown
  });

  it("shows no evidence as No record (or Rest day on a rest day), never as absent; the live clock state is its own column", () => {
    renderTable();
    const cara = screen.getByText("Cara Nothing").closest("tr")!;
    expect(within(cara).getByText("Not started")).toBeTruthy();
    expect(within(cara).getByText("No record")).toBeTruthy();
    expect(within(cara).queryByText(/absent/i)).toBeNull();
  });

  it("marks HR-recorded evidence and raises review conditions in plain English, without a Clocked-in state", () => {
    renderTable();
    const dan = screen.getByText("Dan HrAdded").closest("tr")!;
    expect(within(dan).getByText("Recorded by HR")).toBeTruthy();
    expect(within(dan).queryByText("Clocked in")).toBeNull();
    expect(within(dan).getByText("Needs review")).toBeTruthy();
    expect(within(dan).getByText("HR alert")).toBeTruthy();
    expect(within(dan).getByText(/Unusually long recorded work/)).toBeTruthy();
  });

  it("expands a row to show sessions, modes, project, lead and location evidence", () => {
    renderTable();
    fireEvent.click(screen.getByRole("button", { name: /Alice Clocked/ }));
    expect(screen.getByText(/Site work \/ Installation · Tower · lead Leo Lead · location: start captured/)).toBeTruthy();
    expect(screen.getByText(/still clocked in/, { selector: "span" })).toBeTruthy();
  });

  it("offers the Edit control (with the required-reason forms behind it) to HR only", () => {
    renderTable(true);
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(4);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]!);
    expect(screen.getByText("Close a missing clock-out")).toBeTruthy();
    expect(screen.getByText("Add missing attendance (recorded by HR)")).toBeTruthy();
    expect(screen.getAllByLabelText(/Reason/).length).toBeGreaterThan(0);
    cleanup();
    renderTable(false);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("requires a reason before an HR edit can be saved", () => {
    renderTable(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]!);
    const save = screen.getByRole("button", { name: "Close session" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getAllByLabelText(/^Reason/)[0]!, { target: { value: "Left at five" } });
    expect(save.disabled).toBe(false);
  });

  it("on a rest day, a day with nothing recorded says Rest day (not No record, not absent), and a recorded absence still says Absent", () => {
    const rest = { ...base, employeeId: "e9", name: "Rae Rest", clockStatus: "not_started" as const, attendanceStatus: "not_recorded" as const, sessionCount: 0, firstClockIn: null, openSince: null, recordedSeconds: 0, isProvisional: false };
    const absent = { ...rest, employeeId: "e10", name: "Abe Absent", attendanceStatus: "absent" as const };
    render(<RegisterTable rows={[rest, absent]} details={{}} colleagues={[]} workDate="2027-01-15" canEdit isRestDay nowIso={NOW} />);
    expect(within(screen.getByText("Rae Rest").closest("tr")!).getByText("Rest day")).toBeTruthy();
    expect(within(screen.getByText("Abe Absent").closest("tr")!).getByText("Absent")).toBeTruthy();
  });

  it("the employee a link asked for is open and marked when the page loads", () => {
    render(<RegisterTable rows={rows} details={details} colleagues={[]} workDate="2027-01-12" canEdit focusEmployeeId="e1" nowIso={NOW} />);
    const alice = screen.getByText("Alice Clocked").closest("tr")!;
    expect(alice.getAttribute("aria-current")).toBe("true");
    expect(alice.getAttribute("id")).toBe("row-e1");
    expect(document.getElementById("detail-e1")).not.toBeNull();
  });

  describe("old open session: Since ... Open ... Resolve", () => {
    // 14 Dec 2026 09:00 Dubai = 05:00Z; 18 Dec 2026 11:00 Dubai = 07:00Z.
    const old: RegisterRowView = { ...base, employeeId: "o1", name: "Olga Old", openSince: "2026-12-14T05:00:00.000Z", firstClockIn: null, recordedSeconds: 0, sessionCount: 0, openSession: { id: "so1", clockIn: "2026-12-14T05:00:00.000Z" } };
    const renderOld = (r: RegisterRowView, extra: Partial<React.ComponentProps<typeof RegisterTable>> = {}) =>
      render(<RegisterTable rows={[r]} details={{}} colleagues={[]} workDate="2026-12-18" canEdit nowIso="2026-12-18T07:00:00.000Z" {...extra} />);

    it("shows the cue from the clock-in alone, in the employee's time zone", () => {
      renderOld(old);
      expect(screen.getByTestId("open-cue").textContent).toContain("Since 14 Dec, 9 AM · Open 4d 2h");
      expect(screen.getByRole("button", { name: "Resolve" })).toBeTruthy();
    });

    it("is the same for any work mode (no work mode, or one segment mode) and for a different date filter", () => {
      renderOld({ ...old, workModes: [] });
      expect(screen.getByTestId("open-cue").textContent).toContain("Open 4d 2h");
      cleanup();
      renderOld({ ...old, workModes: ["site_work"] }, { workDate: "2026-12-16" });
      expect(screen.getByTestId("open-cue").textContent).toContain("Since 14 Dec, 9 AM · Open 4d 2h");
    });

    it("keeps an ordinary same-day row compact: no cue, no Resolve", () => {
      renderOld({ ...old, openSince: "2026-12-18T05:00:00.000Z", openSession: { id: "sn", clockIn: "2026-12-18T05:00:00.000Z" } });
      expect(screen.queryByTestId("open-cue")).toBeNull();
      expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
      expect(screen.getByText(/since 09:00/)).toBeTruthy();
    });

    it("a clock-in at 23:50 yesterday is cued at 00:10 today, even though it is only 20 minutes old", () => {
      // 23:50 Dubai 17 Dec = 19:50Z; now 00:10 Dubai 18 Dec = 20:10Z
      renderOld({ ...old, openSince: "2026-12-17T19:50:00.000Z", openSession: { id: "sy", clockIn: "2026-12-17T19:50:00.000Z" } }, { nowIso: "2026-12-17T20:10:00.000Z" });
      expect(screen.getByTestId("open-cue").textContent).toContain("Since 17 Dec, 11:50 PM · Open 20m");
      expect(screen.getByRole("button", { name: "Resolve" })).toBeTruthy();
    });

    it("shows no Resolve control to a viewer who cannot edit", () => {
      renderOld(old, { canEdit: false });
      expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
    });

    it("opens the original session on the same screen: date defaults to the original day, finish time is blank, reason is required", () => {
      renderOld(old);
      fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
      const panel = screen.getByTestId("resolve-panel");
      expect(panel.getAttribute("data-session-id")).toBe("so1");
      expect((screen.getByLabelText(/Finish date/) as HTMLInputElement).value).toBe("2026-12-14");
      expect((screen.getByLabelText(/Actual finish time/) as HTMLInputElement).value).toBe("");
      const save = screen.getByRole("button", { name: "Close session" }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      fireEvent.change(screen.getByLabelText(/Actual finish time/), { target: { value: "18:00" } });
      expect(save.disabled).toBe(true); // still no reason
      fireEvent.click(screen.getByRole("button", { name: "Forgot to clock out" }));
      expect((screen.getByLabelText(/^Reason/) as HTMLTextAreaElement).value).toBe("Forgot to clock out");
      expect(save.disabled).toBe(false);
      expect(screen.getByTestId("resolve-duration").textContent).toContain("9h");
    });

    it("refuses a finish before the clock-in and one in the future, in words", () => {
      renderOld(old);
      fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
      fireEvent.change(screen.getByLabelText(/Actual finish time/), { target: { value: "08:00" } });
      expect(screen.getByTestId("resolve-check").textContent).toContain("after the clock-in");
      fireEvent.change(screen.getByLabelText(/Finish date/), { target: { value: "2027-06-01" } });
      expect(screen.getByTestId("resolve-check").textContent).toContain("future");
    });

    it("saves once for a double click, closes exactly the original session, then offers Done and optional later dates", async () => {
      const actions = await import("@/lib/actions/recoveryWindows");
      let release: (v: { error: null }) => void = () => {};
      vi.mocked(actions.closeMissingClockOut).mockImplementation(() => new Promise((r) => { release = r; }));
      vi.mocked(actions.listUncoveredDatesAfterClose).mockResolvedValue({ error: null, dates: ["2026-12-15", "2026-12-16"], truncated: false });
      renderOld(old);
      fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
      fireEvent.change(screen.getByLabelText(/Finish date/), { target: { value: "2026-12-15" } });
      fireEvent.change(screen.getByLabelText(/Actual finish time/), { target: { value: "02:30" } });
      fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "Forgot to clock out" } });
      const form = screen.getByRole("button", { name: "Close session" }).closest("form")!;
      fireEvent.submit(form);
      fireEvent.submit(form);
      expect(actions.closeMissingClockOut).toHaveBeenCalledTimes(1);
      expect(actions.closeMissingClockOut).toHaveBeenCalledWith({ sessionId: "so1", clockOutLocal: "2026-12-15T02:30", reason: "Forgot to clock out" });
      release({ error: null });
      expect(await screen.findByTestId("resolve-saved")).toBeTruthy();
      expect(await screen.findByText(/Add attendance for Tue, 15 Dec|Add attendance for Tue 15 Dec/)).toBeTruthy();
      expect(actions.listUncoveredDatesAfterClose).toHaveBeenCalledWith({ employeeId: "o1", finishLocalDate: "2026-12-15" });
      // The later-date form opens with the chosen DATE filled in and EMPTY times, never pre-filled hours.
      fireEvent.click(screen.getAllByRole("button", { name: /Add attendance for/ })[0]!);
      expect((screen.getByLabelText(/^Clock-in date/) as HTMLInputElement).value).toBe("2026-12-15");
      expect((screen.getByLabelText(/^Clock-out date/) as HTMLInputElement).value).toBe("2026-12-15");
      expect((screen.getByLabelText(/^Clock-in time/) as HTMLInputElement).value).toBe("");
      expect((screen.getByLabelText(/^Clock-out time/) as HTMLInputElement).value).toBe("");
      // Choosing another date shortcut re-targets the form and again leaves the times blank.
      fireEvent.click(screen.getAllByRole("button", { name: /Add attendance for/ })[1]!);
      expect((screen.getByLabelText(/^Clock-in date/) as HTMLInputElement).value).toBe("2026-12-16");
      expect((screen.getByLabelText(/^Clock-in time/) as HTMLInputElement).value).toBe("");
      // With blank times the form cannot invent hours: submitting sends empty times until HR types them.
      const add = vi.mocked(actions.addMissingAttendance);
      add.mockResolvedValue({ error: null });
      fireEvent.change(screen.getByLabelText(/^Clock-in time/), { target: { value: "08:15" } });
      fireEvent.change(screen.getByLabelText(/^Clock-out time/), { target: { value: "16:45" } });
      fireEvent.change(screen.getAllByLabelText(/^Reason/).at(-1)!, { target: { value: "Worked, confirmed with lead" } });
      fireEvent.submit(screen.getByRole("button", { name: "Add attendance" }).closest("form")!);
      expect(add).toHaveBeenCalledWith(expect.objectContaining({ employeeId: "o1", clockInLocal: "2026-12-16T08:15", clockOutLocal: "2026-12-16T16:45" }));
      fireEvent.click(screen.getByTestId("resolve-done"));
      expect(screen.queryByTestId("resolve-panel")).toBeNull();
    });

    it("a stale save (the session is no longer open) says so, saves nothing more and cannot be retried into a newer session", async () => {
      const actions = await import("@/lib/actions/recoveryWindows");
      vi.mocked(actions.closeMissingClockOut).mockReset();
      vi.mocked(actions.closeMissingClockOut).mockResolvedValue({ error: "Open attendance session not found." });
      renderOld(old);
      fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
      fireEvent.change(screen.getByLabelText(/Actual finish time/), { target: { value: "18:00" } });
      fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "Forgot to clock out" } });
      fireEvent.submit(screen.getByRole("button", { name: "Close session" }).closest("form")!);
      expect((await screen.findByTestId("resolve-error")).textContent).toContain("no longer open");
      // The error can appear a moment before the pending label ("Saving…") clears, so wait for the button.
      const closeButton = (await screen.findByRole("button", { name: "Close session" })) as HTMLButtonElement;
      expect(closeButton.disabled).toBe(true);
      fireEvent.submit(closeButton.closest("form")!);
      expect(actions.closeMissingClockOut).toHaveBeenCalledTimes(1);
    });

    it("a link naming a session that is no longer open shows a notice and no panel", () => {
      renderOld({ ...old, openSession: null, clockStatus: "clocked_out" }, { resolveSessionId: "gone-session", resolveGone: true });
      expect(screen.getByTestId("resolve-session-gone")).toBeTruthy();
      expect(screen.queryByTestId("resolve-panel")).toBeNull();
    });

    it("opens Resolve on the session a missed-clock alert named, and on no other", () => {
      renderOld(old, { resolveSessionId: "so1" });
      expect(screen.getByTestId("resolve-panel").getAttribute("data-session-id")).toBe("so1");
      cleanup();
      renderOld(old, { resolveSessionId: "some-other-session" });
      expect(screen.queryByTestId("resolve-panel")).toBeNull();
    });
  describe("Resolve: after save", () => {
    it("drops the still-open prompt after a successful save and re-reads the optional dates after a successful Add", async () => {
      const actions = await import("@/lib/actions/recoveryWindows");
      vi.mocked(actions.closeMissingClockOut).mockReset().mockResolvedValue({ error: null });
      const gaps = vi.mocked(actions.listUncoveredDatesAfterClose).mockReset();
      gaps.mockResolvedValueOnce({ error: null, dates: ["2026-12-15", "2026-12-16"], truncated: false });
      gaps.mockResolvedValueOnce({ error: null, dates: ["2026-12-17"], truncated: false });
      vi.mocked(actions.addMissingAttendance).mockReset().mockResolvedValue({ error: null });
      renderOld(old);
      fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
      expect(screen.getByTestId("resolve-panel").textContent).toContain("still open for");
      fireEvent.change(screen.getByLabelText(/Finish date/), { target: { value: "2026-12-15" } });
      fireEvent.change(screen.getByLabelText(/Actual finish time/), { target: { value: "00:00" } });
      fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "Forgot to clock out" } });
      fireEvent.submit(screen.getByRole("button", { name: "Close session" }).closest("form")!);
      await screen.findByTestId("resolve-saved");
      expect(screen.getByTestId("resolve-panel").textContent).not.toContain("still open for");
      fireEvent.click((await screen.findAllByRole("button", { name: /Add attendance for/ }))[0]!);
      expect((screen.getByLabelText(/^Clock-in time/) as HTMLInputElement).value).toBe("");
      fireEvent.change(screen.getByLabelText(/^Clock-in time/), { target: { value: "22:00" } });
      fireEvent.change(screen.getByLabelText(/^Clock-out date/), { target: { value: "2026-12-16" } });
      fireEvent.change(screen.getByLabelText(/^Clock-out time/), { target: { value: "06:00" } });
      fireEvent.change(screen.getAllByLabelText(/^Reason/).at(-1)!, { target: { value: "Worked overnight" } });
      fireEvent.submit(screen.getByRole("button", { name: "Add attendance" }).closest("form")!);
      await vi.waitFor(() => expect(gaps).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(screen.queryByRole("button", { name: /Add attendance for Wed, 16 Dec|Add attendance for Wed 16 Dec/ })).toBeNull());
      expect(screen.getByRole("button", { name: /Add attendance for Thu, 17 Dec|Add attendance for Thu 17 Dec/ })).toBeTruthy();
    });
  });

  it("shows the work-on-approved-leave cue with both facts, once per row", () => {
    const row: RegisterRowView = { ...base, employeeId: "l1", name: "Lena Leave", clockStatus: "clocked_out", openSince: null, isProvisional: false, onLeave: true, recordedSeconds: 8 * 3600 + 10 * 60, leaveOverlap: { leaveTypeCode: "annual", label: "Annual Leave", kind: "recorded", recordedSeconds: 8 * 3600 + 10 * 60, openSeconds: 0 } };
    render(<RegisterTable rows={[row]} details={{}} colleagues={[]} workDate="2027-01-12" canEdit nowIso={NOW} />);
    const cues = screen.getAllByTestId("leave-overlap-cue");
    expect(cues).toHaveLength(1);
    expect(cues[0]!.textContent).toContain("8h 10m");
    expect(cues[0]!.textContent).toContain("Annual Leave");
    expect(cues[0]!.textContent).toContain("Recorded work");
  });

  it("an open clock on an approved leave day reads as an open clock, never as recorded work", () => {
    const row: RegisterRowView = { ...base, employeeId: "l2", name: "Omar Open", onLeave: true, leaveOverlap: { leaveTypeCode: "annual", label: "Annual Leave", kind: "open", recordedSeconds: 0, openSeconds: 5 * 3600 } };
    render(<RegisterTable rows={[row]} details={{}} colleagues={[]} workDate="2027-01-12" canEdit nowIso={NOW} />);
    const cue = screen.getByTestId("leave-overlap-cue").textContent!;
    expect(cue).toContain("Open clock (5h 00m so far, not counted as worked hours) on approved Annual Leave");
    expect(cue).not.toContain("Recorded work");
  });

  describe("reviewed work-on-leave days", () => {
    const ov = { leaveTypeCode: "annual" as const, label: "Annual Leave", kind: "recorded" as const, recordedSeconds: 3600, openSeconds: 0, requestId: "r1", localDate: "2027-01-12" };
    const mk = (leaveReview: RegisterRowView["leaveReview"]): RegisterRowView => ({ ...base, employeeId: "l3", name: "Rita Reviewed", onLeave: true, leaveOverlap: ov, leaveReview });
    it("shows a decided review as reviewed, keeps the history line and offers no Review button", () => {
      render(<RegisterTable rows={[mk({ kind: "decided", decision: "restore_half" })]} details={{}} colleagues={[]} workDate="2027-01-12" canEdit nowIso={NOW} />);
      expect(screen.getByTestId("leave-reviewed").textContent).toContain("Reviewed: restored half a day");
      expect(screen.queryByTestId("leave-overlap-cue")).toBeNull();
      expect(screen.queryByTestId("leave-review-open")).toBeNull();
    });
    it("an open review keeps the cue and the Review button; an unreadable status says it could not load", () => {
      render(<RegisterTable rows={[mk({ kind: "unknown" })]} details={{}} colleagues={[]} workDate="2027-01-12" canEdit nowIso={NOW} />);
      expect(screen.getByTestId("leave-overlap-cue")).toBeTruthy();
      expect(screen.getByTestId("leave-review-unknown").textContent).toContain("Could not load review status");
      expect(screen.getByTestId("leave-review-open")).toBeTruthy();
    });
    it("a completed Annual decision removes only the Annual action: the independent Recovery verification stays in Needs review", () => {
      const row = { ...mk({ kind: "decided", decision: "keep" }), recoverySummary: "needs_review" as const };
      render(<RegisterTable rows={[row]} details={{}} colleagues={[]} workDate="2027-01-12" canEdit nowIso={NOW} />);
      const tr = screen.getByText("Rita Reviewed").closest("tr")!;
      // The reviewed work-on-leave reason is gone: no open cue, no Review action, only the history line.
      expect(screen.queryByTestId("leave-overlap-cue")).toBeNull();
      expect(screen.queryByTestId("leave-review-open")).toBeNull();
      expect(screen.getByTestId("leave-reviewed").textContent).toContain("Reviewed: kept");
      // The Recovery verification reason remains.
      expect(within(tr).getByText("Needs review")).toBeTruthy();
    });
    it("a reviewed day keeps unrelated alerts", () => {
      render(<RegisterTable rows={[{ ...mk({ kind: "decided", decision: "keep" }), openAlertCount: 1 }]} details={{}} colleagues={[]} workDate="2027-01-12" canEdit nowIso={NOW} />);
      expect(screen.getByText("HR alert")).toBeTruthy();
      expect(screen.getByTestId("leave-reviewed").textContent).toContain("Reviewed: kept");
    });
  });

  });
});
