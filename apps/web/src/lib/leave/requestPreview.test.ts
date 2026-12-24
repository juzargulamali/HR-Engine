import { describe, expect, it } from "vitest";
import {
  advanceState, calendarMissingMessage, confirmationLine, impactWarning, mapSubmitLeaveError, nextDeciderText, parseLeaveRequestImpact, parseLeaveRequestPreview, parsePosition,
  pastDateNotice, pastDateRule, planningNotice, positionLines, sentLateLine, type LeavePosition,
} from "./requestPreview";

// HR Batch 1 (Q01, Q12, Q28; LEAVE-07, LEAVE-12). Pure functions over the shapes leave_request_preview / leave_request_impact return. Fictional figures only.

const position = (o: Record<string, unknown> = {}) => ({
  kind: "annual", days: 5, available: 19, pending: 0, booked: 2, projected: 14, confirmed: true, confirmed_through: "2027-01-01", shortfall: 0,
  existing_advance: 0, advance_needed: 0, advance_after: 0, advance_limit: 10, over_limit: false, ...o,
});
const preview = (o: Record<string, unknown> = {}) => ({
  leave_type_code: "annual", local_today: "2027-01-10", charge_days: 5, calendar_missing_year: null, recovery_workdays_only: false, return_date: "2027-02-10",
  returns_same_day: false, position: position(), next: { kind: "person", name: "Fictional Manager" }, ...o,
});
const pos = (o: Record<string, unknown> = {}) => parsePosition(position(o)) as LeavePosition;

describe("reading the preview: an answer that is not understood is null (the form says it could not load), never a zero", () => {
  it("reads a full preview", () => {
    const p = parseLeaveRequestPreview(preview())!;
    expect(p.chargeDays).toBe(5);
    expect(p.returnDate).toBe("2027-02-10");
    expect(p.position).toMatchObject({ available: 19, pending: 0, booked: 2, projected: 14, confirmed: true, confirmedThrough: "2027-01-01" });
    expect(p.next).toEqual({ kind: "person", name: "Fictional Manager" });
  });
  it("numeric text from the database is read as a number; a missing figure stays null", () => {
    const p = parsePosition(position({ available: "19.50", pending: null }))!;
    expect(p.available).toBe(19.5);
    expect(p.pending).toBeNull();
    expect(positionLines(p).find((l) => l.testId === "pos-pending")!.value).toBe("not known");
  });
  it.each([null, undefined, "x", {}, { leave_type_code: "annual" }, preview({ charge_days: null }), preview({ position: null }), preview({ position: { kind: "weird" } }), preview({ local_today: "today" })])("rejects %j", (raw) => {
    expect(parseLeaveRequestPreview(raw)).toBeNull();
  });
  it("a missing calendar year is a valid answer with no day count and no position", () => {
    const p = parseLeaveRequestPreview(preview({ charge_days: null, calendar_missing_year: 2028, position: null }))!;
    expect(p.chargeDays).toBeNull();
    expect(p.calendarMissingYear).toBe(2028);
    expect(calendarMissingMessage(2028)).toMatch(/no public holidays have been entered for 2028/);
    expect(calendarMissingMessage(2028)).toMatch(/HR Admin enters the 2028 holidays/);
  });
  it("reads the impact of a request, and refuses a shape it does not understand", () => {
    const i = parseLeaveRequestImpact({ request_id: "r1", status: "submitted", waiting: true, total_days: 5, advance_days: null, position: position() })!;
    expect(i).toMatchObject({ requestId: "r1", waiting: true, totalDays: 5, advanceDays: null });
    expect(parseLeaveRequestImpact({ request_id: "r1", status: "submitted" })).toBeNull();
    expect(parseLeaveRequestImpact(null)).toBeNull();
  });
});

describe("Q28: what the person sees before sending", () => {
  it("available, waiting, booked and left, in days", () => {
    const lines = positionLines(pos());
    expect(lines.map((l) => l.value)).toEqual(["19 days", "0 days", "2 days", "14 days"]);
    expect(lines[0]!.label).toBe("Annual Leave available now");
  });
  it("the owner's example: a 45-day request against 19 days shows the actual shortfall, 26 days, before it is sent", () => {
    const p = pos({ days: 45, projected: -26, shortfall: 26, confirmed: false, confirmed_through: null, existing_advance: null, advance_needed: null, advance_after: null, over_limit: null });
    const left = positionLines(p).find((l) => l.testId === "pos-projected")!;
    expect(left.value).toBe("26 days short");
    expect(left.tone).toBe("warning");
    // HR has not confirmed the 19 days: they are labelled provisional, and no advance figure is offered on an unconfirmed balance
    expect(confirmationLine(p)).toMatch(/^Provisional: HR has not confirmed this Annual Leave balance yet/);
    expect(advanceState(p)).toEqual({ kind: "none" });
  });
  it("a confirmed balance says so, with the date", () => {
    expect(confirmationLine(pos())).toBe("HR has confirmed this Annual Leave balance through Fri, 1 Jan 2027.");
  });
  it("a leave type with no balance shows no balance lines and no confirmation line", () => {
    const p = pos({ kind: "none", available: null, pending: 0, booked: 0, projected: null, confirmed: null });
    expect(positionLines(p)).toEqual([]);
    expect(confirmationLine(p)).toBeNull();
  });
  it("who decides next: a person, nobody (with the reason), an executive, or could not load", () => {
    expect(nextDeciderText({ kind: "person", name: "Fictional Manager" })).toEqual({ text: "Fictional Manager decides this request first.", problem: false });
    expect(nextDeciderText({ kind: "none", why: "Nobody can be found." })).toEqual({ text: "Nobody can be found.", problem: true });
    // HR Batch 1 round 2 (Q13): a missing or inactive manager no longer stops the request; it is kept for HR, so this is a route, not a problem
    expect(nextDeciderText({ kind: "none", why: "Nobody can be found to decide your leave (no manager is assigned, or the person is not active). HR Admin can assign one." })).toEqual({
      text: "Nobody can decide your leave yet (no manager is recorded for you, or that person's account is not active). You can still send the request: it is kept, and an HR Admin of your company names a reviewer.", problem: false });
    expect(nextDeciderText({ kind: "auto" }).problem).toBe(false);
    expect(nextDeciderText(null)).toEqual({ text: "Could not load who decides this request.", problem: true });
  });
});

describe("Q01: advance Annual Leave, at most 10 days outstanding at any one time", () => {
  it("no advance when the balance covers the request", () => {
    expect(advanceState(pos())).toEqual({ kind: "none" });
    expect(advanceState(null)).toEqual({ kind: "none" });
  });
  it("within the limit the person must say so explicitly; existing debt is shown", () => {
    const a = advanceState(pos({ available: -6, projected: -9, shortfall: 9, existing_advance: 6, advance_needed: 3, advance_after: 9 }));
    expect(a.kind).toBe("needs_confirmation");
    if (a.kind !== "needs_confirmation") throw new Error("unreachable");
    expect(a.message).toMatch(/uses 3 days more Annual Leave than you have/);
    expect(a.message).toMatch(/you already have 6 days of advance outstanding/);
    expect(a.message).toMatch(/9 days would be outstanding \(the limit is 10 days at any one time\)/);
    expect(a.message).toMatch(/never turned into unpaid leave or a wage deduction automatically/);
  });
  it("the owner's example: six days outstanding leave at most four more; five is refused with the figures", () => {
    const a = advanceState(pos({ available: -6, projected: -11, shortfall: 11, existing_advance: 6, advance_needed: 5, advance_after: 11, over_limit: true }));
    expect(a.kind).toBe("over_limit");
    if (a.kind !== "over_limit") throw new Error("unreachable");
    expect(a.allowedMore).toBe(4);
    expect(a.message).toMatch(/needs 5 days of advance Annual Leave/);
    expect(a.message).toMatch(/already have 6 days of advance outstanding and the limit is 10 days at any one time, so at most 4 days more can be asked for/);
  });
  it("no advance figures are offered for Recovery Leave or for a balance HR has not confirmed", () => {
    expect(advanceState(pos({ kind: "recovery", projected: -2, shortfall: 2 }))).toEqual({ kind: "none" });
    expect(advanceState(pos({ confirmed: false, projected: -2, shortfall: 2, advance_needed: null, advance_after: null }))).toEqual({ kind: "none" });
  });
});

describe("LEAVE-07 / LEAVE-12: what the approver and HR read on the request", () => {
  const impact = (o: Record<string, unknown>, extra: Record<string, unknown> = {}) => parseLeaveRequestImpact({ request_id: "r1", status: "submitted", waiting: true, total_days: 3, advance_days: null, position: position(o), ...extra })!;
  it("nothing to flag when the balance covers it", () => {
    expect(impactWarning(impact({}))).toBeNull();
  });
  it("an advance is named as an advance, with the existing debt and the limit", () => {
    const w = impactWarning(impact({ available: -6, projected: -9, shortfall: 9, existing_advance: 6, advance_needed: 3, advance_after: 9 }, { advance_days: 3 }))!;
    expect(w).toMatch(/^Advance leave: approving this takes 3 days before they are earned \(6 days already outstanding\); 9 days would then be outstanding \(limit 10 days\)/);
    expect(w).toMatch(/HR must also agree to an advance/);
  });
  it("above the limit it says it cannot be approved as it is", () => {
    expect(impactWarning(impact({ existing_advance: 6, advance_needed: 5, advance_after: 11, over_limit: true, projected: -11, shortfall: 11 }))).toMatch(/above the limit of 10 days\. It cannot be approved as it is/);
  });
  it("a shortfall on an unconfirmed balance is said to be provisional", () => {
    expect(impactWarning(impact({ confirmed: false, projected: -26, shortfall: 26, advance_needed: null, advance_after: null, existing_advance: null }))).toBe("The balance is 26 days short for this request, and HR has not confirmed this balance yet, so the figure is provisional.");
  });
  it("after the decision an outstanding advance is still named", () => {
    expect(impactWarning(impact({ available: -4, projected: -4 }, { waiting: false, status: "approved" }))).toBe("4 days of advance Annual Leave are outstanding for this person.");
  });
});

describe("Q12: planning reminders are advice only", () => {
  const today = "2027-01-10";
  it.each([
    [2, "2027-01-11", null],            // short requests: no reminder at all
    [3, "2027-01-17", null],            // 3 to 5 days: 7 days' notice given
    [5, "2027-01-16", 7],
    [6, "2027-01-24", null],            // 6 to 14 days: 14
    [14, "2027-01-23", 14],
    [15, "2027-02-09", null],           // 15 or more: 30
    [20, "2027-02-08", 30],
  ] as const)("%s day(s) starting %s", (days, start, wanted) => {
    const n = planningNotice(days, start, today);
    if (wanted === null) expect(n).toBeNull();
    else expect(n).toMatch(new RegExp(`${wanted} days' notice helps your team plan`));
  });
  it("a same-day or late request is still allowed, and the reminder says so", () => {
    expect(planningNotice(4, today, today)).toMatch(/gives none \(it starts today\)\. You can still send it: urgent and short-notice requests are allowed/);
    expect(planningNotice(4, "2027-01-08", today)).toMatch(/it starts in the past/);
  });
  it("says nothing when the days are not known", () => {
    expect(planningNotice(null, "2027-01-20", today)).toBeNull();
    expect(planningNotice(5, "", today)).toBeNull();
  });
});

describe("a refused submit is put in plain words; an unknown database error is never echoed", () => {
  it("the function's own refusals are shown as written", () => {
    for (const m of [
      "This request needs 5 day(s) of advance Annual Leave. You already have 6 day(s) of advance outstanding and the limit is 10 at any one time, so at most 4 more can be asked for. Shorten the request or speak to HR. Nothing was sent.",
      "This request uses 3 day(s) more Annual Leave than you have after your existing bookings. Confirm on the form that you are asking for those days as advance leave, then send it again.",
      "The public holidays for 2028 have not been entered for your country yet, so the days of this request cannot be counted. Ask HR to add the 2028 public holidays, then send the request again.",
      "No approver could be resolved (e.g. no manager assigned, or no one holds the required role). Contact HR Admin.",
    ]) expect(mapSubmitLeaveError({ message: m })).toBe(m);
  });
  it("an overlap is named; anything else gets the plain fallback", () => {
    expect(mapSubmitLeaveError({ message: 'conflicting key value violates exclusion constraint "leave_requests_no_overlap"' })).toBe("You already have a leave request that overlaps these dates.");
    expect(mapSubmitLeaveError({ message: 'relation "x" does not exist', code: "42P01" })).toMatch(/^Could not submit the leave request\. Nothing was sent\./);
    expect(mapSubmitLeaveError(null)).toMatch(/^Could not submit the leave request/);
  });
});

// HR Batch 1 round 2 (owner answer Q12): "Allow a reasoned correction up to seven calendar days back. HR handles older requests."
describe("Q12: dates that have already begun", () => {
  const today = "2027-01-10";
  it("today and the future need nothing", () => {
    expect(pastDateRule(today, today)).toEqual({ kind: "none" });
    expect(pastDateRule("2027-01-11", today)).toEqual({ kind: "none" });
    expect(pastDateNotice(pastDateRule(today, today))).toBeNull();
  });
  it("one to seven calendar days back is a correction that needs a reason and goes to the approver as usual", () => {
    expect(pastDateRule("2027-01-09", today)).toEqual({ kind: "reason_required", daysBack: 1 });
    expect(pastDateRule("2027-01-03", today)).toEqual({ kind: "reason_required", daysBack: 7 });
    expect(pastDateNotice(pastDateRule("2027-01-03", today))).toMatch(/began 7 days ago.*give the reason below\. It goes to your approver as usual/);
  });
  it("eight days back or more is for HR: it is never called refused, and the form says where it goes", () => {
    expect(pastDateRule("2027-01-02", today)).toEqual({ kind: "hr_review", daysBack: 8 });
    expect(pastDateRule("2026-11-01", today).kind).toBe("hr_review"); // across a year end
    const text = pastDateNotice(pastDateRule("2027-01-02", today))!;
    expect(text).toMatch(/more than seven days back\. It is not refused: give the reason below and send it/);
    expect(text).toMatch(/HR's work list, because HR handles requests this far back/);
  });
  it("an unreadable date says nothing rather than guessing", () => {
    expect(pastDateRule("", today)).toEqual({ kind: "none" });
    expect(pastDateRule("2027-01-02", "")).toEqual({ kind: "none" });
  });
  it("the planning reminder still never blocks a request for past dates", () => {
    expect(planningNotice(4, "2027-01-08", today)).toMatch(/You can still send it/);
  });
  it("the line shown on a waiting request that was sent after its first day", () => {
    expect(sentLateLine("2027-01-10", "2027-01-10")).toBeNull();
    expect(sentLateLine("2027-01-08", "2027-01-10")).toBe("Sent 2 days after its first day (a correction within seven days).");
    expect(sentLateLine("2027-01-01", "2027-01-10")).toMatch(/Sent 9 days after its first day, which is more than seven days back: HR handles requests this far back/);
  });
});
