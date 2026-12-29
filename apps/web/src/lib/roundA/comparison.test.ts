import { describe, expect, it } from "vitest";
import { noticeComparison } from "./comparison";
import { gapWaiting, type AttendanceGap, type CorrectionNotice } from "./data";

const notice = (o: Partial<CorrectionNotice>): CorrectionNotice => ({
  id: "n", revision: 1, kind: "attendance", employee_name: "Fictional Person", mine: true, reason: "Fictional", effect: "Not applied yet; pay and days stay as they are.", adverse: true, effective: false,
  status: "awaiting_employee", changed_by: "HR", changed_at: "2026-03-03T10:00:00Z", response_note: null, response_suggestion: null, resolution_note: null, resolved_by: null,
  can_respond: true, can_record_answer: false, can_resolve: false, can_refer: false, time_zone: "Asia/Dubai", work_date: "2026-03-02", ...o,
});

describe("noticeComparison", () => {
  it("shows both local dates of an overnight correction, and says the pay effect is unknown rather than zero", () => {
    const c = noticeComparison(notice({ old: { clock_in: "2026-03-02T14:00:00Z", clock_out: "2026-03-02T22:00:00Z" }, new: { clock_in: "2026-03-02T16:00:00Z", clock_out: "2026-03-02T21:00:00Z" } }))!;
    expect(c.rows.before).toMatch(/2 Mar 2026.*18:00.*3 Mar 2026.*02:00 \(8 h\)/);
    expect(c.rows.after).toMatch(/2 Mar 2026.*20:00.*3 Mar 2026.*01:00 \(5 h\)/);
    expect(c.effects).toEqual(["Effect on pay and Recovery days: not calculated here."]);
    expect(c.state).toMatch(/^Pending: not applied/);
  });
  it("names a removal and a missing prior record", () => {
    expect(noticeComparison(notice({ old: { status: "present", hours: 8, work_mode: "office" }, new: { removed: true } }))!.rows).toMatchObject({ before: "Present · 8 h · Office", after: "No entry (the entry is removed)" });
    expect(noticeComparison(notice({ old: { status: "no record" }, new: { status: "absent", hours: null } }))!.rows).toMatchObject({ before: "No record", after: "Absent · hours not stated" });
  });
  it("shows the resulting leave balance", () => {
    const c = noticeComparison(notice({ kind: "leave_balance", work_date: null, old: { days: 10, balance: "annual" }, new: { days: 7, balance: "annual" } }))!;
    expect(c.rows.before).toMatch(/^10 days of Annual/);
    expect(c.effects[0]).toBe("Balance effect: -3 days. Balance if it is applied: 7 days.");
  });
  it("shows both dates of a corrected last working day, never an attendance placeholder", () => {
    const c = noticeComparison(notice({ kind: "exit_date", work_date: null, effective: true, old: { last_day: "2026-03-10" }, new: { last_day: "2026-03-12" } }))!;
    expect(c.rows).toMatchObject({ before: "Last working day Tue, 10 Mar 2026", after: "Last working day Thu, 12 Mar 2026", beforeLabel: "Before", afterLabel: "After" });
  });
  it("returns nothing, never an empty comparison, when the values cannot be read", () => {
    expect(noticeComparison(notice({ old: null, new: null }))).toBeNull();
    expect(noticeComparison(notice({ kind: "leave_balance", old: { days: null }, new: { days: 1 } }))).toBeNull();
  });
});

describe("gapWaiting", () => {
  const gap = (o: Partial<AttendanceGap>) => ({ status: "waiting_hr", next_role: "hr", next_names: ["Ann", "Bo"], ...o }) as AttendanceGap;
  it("names the next people with 'or', and keeps unavailable and unchecked apart", () => {
    expect(gapWaiting(gap({}))).toBe("Waiting for Ann or Bo · HR to record or decline it");
    expect(gapWaiting(gap({ status: "waiting_reviewer", next_role: "site_lead", next_names: ["Cy"] }))).toBe("Waiting for Cy · Site lead to confirm the facts");
    expect(gapWaiting(gap({ next_names: [] }))).toMatch(/^No HR Admin is available/);
    expect(gapWaiting(gap({ next_names: null }))).toMatch(/^We could not check who is next/);
  });
});
