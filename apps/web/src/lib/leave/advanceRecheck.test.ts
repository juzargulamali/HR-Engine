import { describe, expect, it } from "vitest";
import {
  advanceRecheckLine, calendarMissingMessage, confirmationLine, impactWarning, mapConfirmAdvanceError, mapSubmitLeaveError, parseAdvanceRecheck, parseLeaveRequestImpact,
  parseLeaveRequestPreview, parsePosition, type LeavePosition,
} from "./requestPreview";
import { calendarStatusText, parseCalendarStatus } from "./calendarStatus";

// HR Batch 1 round 2 (Q01, Q10, Q30; F7; LEAVE-02, 07, 12, 16). Pure functions over what leave_request_preview, leave_request_impact, hr_leave_advance_rechecks
// and leave_calendar_status return. Fictional figures only.

const position = (o: Record<string, unknown> = {}) => ({
  kind: "annual", days: 4, available: 2, pending: 0, booked: 0, projected: -2, confirmed: true, confirmed_through: "2027-01-01", confirmation_state: "confirmed", confirmation_reason: null,
  shortfall: 2, existing_advance: 0, advance_needed: 2, advance_after: 2, advance_limit: 10, over_limit: false, ...o,
});
const recheck = (o: Record<string, unknown> = {}) => ({
  state: "consent_needed", request_id: "r1", days: 4, balance: 2, existing_advance: 0, advance_needed: 2, advance_after: 2, advance_limit: 10, consented_days: 0,
  hr_status: null, confirmation_state: "confirmed", confirmation_reason: null, next_actor: "employee", ...o,
});
const impact = (o: Record<string, unknown> = {}) => ({ request_id: "r1", status: "submitted", waiting: true, total_days: 4, advance_days: null, position: position(), recheck: recheck(), ...o });

describe("the recheck is read defensively: an unknown state is null, never 'nothing holds this request' by accident", () => {
  it("reads every state and its figures", () => {
    expect(parseAdvanceRecheck(recheck())).toMatchObject({ state: "consent_needed", days: 4, balance: 2, advanceNeeded: 2, consentedDays: 0, advanceLimit: 10 });
    for (const state of ["covered", "balance_unknown", "confirmation_needed", "over_limit", "hr_declined", "hr_needed", "ready"]) expect(parseAdvanceRecheck(recheck({ state }))?.state).toBe(state);
  });
  // CHANGED (row 97): a state this page does not know used to read as null ("nothing holds the request"). It now reads as state "unknown", which is
  // held and said as "could not tell", so a newer database state can never be mistaken for a covered request.
  it("not applicable or missing is null; a state not understood is held as 'unknown', never covered", () => {
    for (const raw of [null, undefined, "x", {}, { state: "not_applicable" }]) expect(parseAdvanceRecheck(raw)).toBeNull();
    expect(parseAdvanceRecheck({ state: "something_new" })?.state).toBe("unknown");
    for (const who of ["reviewer", "hr", "requester"] as const) expect(advanceRecheckLine(parseAdvanceRecheck({ state: "something_new" }), who)).toMatch(/could not tell/);
    expect(parseLeaveRequestImpact(impact({ recheck: null }))?.recheck).toBeNull();
    expect(parseLeaveRequestImpact(impact())?.recheck?.state).toBe("consent_needed");
  });
});

describe("Q01: what each person is told when a decision would be held", () => {
  const line = (o: Record<string, unknown>, who: "reviewer" | "hr" | "requester") => advanceRecheckLine(parseAdvanceRecheck(recheck(o)), who);
  it("nothing is said when the balance covers the days", () => {
    expect(line({ state: "covered", advance_needed: 0 }, "reviewer")).toBeNull();
    expect(advanceRecheckLine(null, "hr")).toBeNull();
  });
  it("an unknown shortfall: kept, nothing taken off, HR confirms the balance; the figure on record is shown, never zero by default", () => {
    const o = { state: "balance_unknown", balance: 1, days: 3, confirmation_state: "none", confirmation_reason: "HR has not confirmed this Annual Leave balance yet." };
    expect(line(o, "reviewer")).toBe("Cannot be approved yet: the balance on record (1 day) does not cover this request of 3 days, and the shortfall cannot be known: HR has not confirmed this Annual Leave balance yet. Nothing is taken off and the request is kept. An HR Admin of the employee's company confirms the balance on the employee's Leave tab.");
    expect(line(o, "hr")).toMatch(/Confirm the Annual Leave balance on the employee's Leave tab\.$/);
    expect(line(o, "requester")).toMatch(/Your request is kept\. HR Admin confirms your balance; you do not need to send it again\.$/);
    expect(line({ ...o, balance: null }, "reviewer")).toMatch(/balance on record \(not known\)/);
    expect(line({ ...o, confirmation_state: "stale", confirmation_reason: "The Annual Leave balance was changed after HR confirmed it, by an entry that was not reviewed." }, "hr")).toMatch(/cannot be known: The Annual Leave balance was changed after HR confirmed it, by an entry that was not reviewed\. Nothing is taken off/);
  });
  it("a grown advance: the new figure, what was agreed, and the order of who acts; never unpaid leave or a wage deduction", () => {
    expect(line({}, "reviewer")).toMatch(/It now needs 2 days of advance Annual Leave and the employee has agreed to 0 days\. The employee confirms the new figure on My Leave; then HR agrees; then it can be approved\. Nothing is taken off until then\.$/);
    const mine = line({ consented_days: 1, advance_needed: 3 }, "requester")!;
    expect(mine).toMatch(/It now needs 3 days of advance Annual Leave \(leave taken before it is earned\); you agreed to 1 day when you sent it\. Confirm the new figure below, or cancel the request\./);
    expect(mine).toMatch(/never turned into unpaid leave or a wage deduction automatically/);
  });
  it("the limit and HR's decision", () => {
    expect(line({ state: "over_limit", advance_after: 11 }, "reviewer")).toMatch(/would leave 11 days of advance Annual Leave outstanding, above the limit of 10 days/);
    expect(line({ state: "over_limit", advance_after: 11, advance_needed: 5 }, "requester")).toMatch(/now needs 5 days of advance Annual Leave, which would leave 11 days outstanding\. The limit is 10 days/);
    expect(line({ state: "hr_declined" }, "reviewer")).toMatch(/HR did not agree to the advance/);
    expect(line({ state: "hr_needed", consented_days: 2 }, "hr")).toMatch(/The employee has agreed to 2 days of advance Annual Leave\. It cannot be approved until an HR Admin agrees/);
    expect(line({ state: "ready", consented_days: 2 }, "reviewer")).toMatch(/The employee and HR have agreed to this amount\.$/);
    expect(line({ state: "ready" }, "requester")).toBeNull();
  });
  it("the approver's warning on a request follows the recheck when the database reports one", () => {
    expect(impactWarning(parseLeaveRequestImpact(impact())!)).toMatch(/^Cannot be approved yet: the balance changed while this request was waiting/);
    expect(impactWarning(parseLeaveRequestImpact(impact({ recheck: recheck({ state: "balance_unknown", confirmation_state: "none" }) }))!)).toMatch(/shortfall cannot be known/);
    // an older answer without the recheck keeps the earlier wording
    expect(impactWarning(parseLeaveRequestImpact(impact({ recheck: undefined }))!)).toMatch(/^Advance leave: approving this takes 2 days/);
  });
  it("a refused confirmation is shown in the function's own words; anything else is never echoed", () => {
    for (const m of [
      "This request needs 3 day(s) of advance Annual Leave now, not 2. Reload the page and confirm the figure shown. Nothing was changed.",
      "The advance cannot be worked out yet: HR has not confirmed this Annual Leave balance yet. Your request is kept. HR Admin confirms your balance; nothing was changed.",
      "Your Annual Leave balance covers this request now, so no advance leave is needed. Nothing was changed.",
    ]) expect(mapConfirmAdvanceError({ message: m })).toBe(m);
    expect(mapConfirmAdvanceError({ message: 'relation "x" does not exist' })).toMatch(/^Could not save your confirmation\. Nothing was changed\./);
  });
});

describe("Q30: a confirmation that is out of date is said, and gives no advance figures", () => {
  it("stale is told apart from never confirmed", () => {
    const stale = parsePosition(position({ confirmed: false, confirmation_state: "stale", confirmation_reason: "The Annual Leave balance was changed after HR confirmed it, by an entry that was not reviewed.", advance_needed: null })) as LeavePosition;
    expect(confirmationLine(stale)).toBe("Provisional: HR's confirmation of this Annual Leave balance is out of date (The Annual Leave balance was changed after HR confirmed it, by an entry that was not reviewed), so these figures may change. You can ask HR to review your balance.");
    const none = parsePosition(position({ confirmed: false, confirmation_state: "none", advance_needed: null })) as LeavePosition;
    expect(confirmationLine(none)).toMatch(/^Provisional: HR has not confirmed this Annual Leave balance yet/);
    expect(impactWarning(parseLeaveRequestImpact(impact({ position: position({ confirmed: false, confirmation_state: "stale", advance_needed: null }), recheck: undefined }))!)).toMatch(/HR's confirmation of this balance is out of date, so the figure is provisional/);
  });
});

describe("Q10 / LEAVE-16: a calendar that is not confirmed is said, with who puts it right", () => {
  const pv = (o: Record<string, unknown>) => parseLeaveRequestPreview({ leave_type_code: "annual", local_today: "2027-01-10", charge_days: null, calendar_missing_year: 2029, recovery_workdays_only: false, return_date: "2029-03-12", returns_same_day: false, position: null, next: { kind: "person", name: "Fictional Manager" }, ...o });
  it("reads the reason; an older answer without one means nothing is entered", () => {
    expect(pv({ calendar_missing_reason: "not_confirmed" })).toMatchObject({ calendarMissingYear: 2029, calendarMissingReason: "not_confirmed" });
    expect(pv({ calendar_missing_reason: "changed" })?.calendarMissingReason).toBe("changed");
    expect(pv({})?.calendarMissingReason).toBe("none_entered");
    expect(parseLeaveRequestPreview({ leave_type_code: "annual", local_today: "2027-01-10", charge_days: 4, calendar_missing_year: null, position: position(), next: null })?.calendarMissingReason).toBeNull();
  });
  it("each reason has its own sentence and names the Holidays page and who confirms", () => {
    expect(calendarMissingMessage(2029, "not_confirmed")).toMatch(/holidays are entered for 2029, but HR has not confirmed that the 2029 calendar is complete.*An HR Admin who manages public holidays does this on the Holidays page/);
    expect(calendarMissingMessage(2029, "changed")).toMatch(/the 2029 public holiday calendar was changed after HR confirmed it/);
    expect(calendarMissingMessage(2029)).toMatch(/no public holidays have been entered for 2029.*and confirms the calendar/);
    for (const r of ["none_entered", "not_confirmed", "changed"] as const) expect(calendarMissingMessage(2029, r)).toMatch(/Nothing was sent\.$/);
  });
  it("the database's own refusals for an unconfirmed calendar are shown as written", () => {
    for (const m of [
      "The 2029 public holiday calendar for your country has holidays entered but HR has not confirmed that it is complete, so the days of this request cannot be counted. An HR Admin who manages public holidays confirms it on the Holidays page. Then send the request again.",
      "The 2029 public holiday calendar for your country was changed after HR confirmed it, so the days of this request cannot be counted until HR confirms it again. An HR Admin who manages public holidays does this on the Holidays page. Then send the request again.",
      "The public holidays for 2028 have not been entered for your country yet, so the days of this request cannot be counted. Ask HR to add the 2028 public holidays and confirm the calendar, then send the request again.",
    ]) expect(mapSubmitLeaveError({ message: m })).toBe(m);
  });
  it("the status list: not understood is null; each state says what it means for leave", () => {
    expect(parseCalendarStatus(null)).toBeNull();
    expect(parseCalendarStatus([{ country_code: "PL", year: 2029, state: "something" }])).toBeNull();
    const rows = parseCalendarStatus([
      { country_code: "PL", year: 2029, state: "not_confirmed", holiday_count: 1, confirmed_at: null, confirmed_by_name: null, confirmed_holiday_count: null, may_confirm: true },
      { country_code: "PL", year: 2030, state: "confirmed", holiday_count: 2, confirmed_at: "2027-01-05T10:00:00Z", confirmed_by_name: "Fictional HR", confirmed_holiday_count: 2, may_confirm: false },
      { country_code: "AE", year: 2029, state: "changed", holiday_count: 3, confirmed_at: "2027-01-05T10:00:00Z", confirmed_by_name: "Fictional HR", confirmed_holiday_count: 2, may_confirm: true },
    ])!;
    expect(rows).toHaveLength(3);
    expect(calendarStatusText(rows[0]!)).toEqual({ text: "1 holiday entered, not confirmed as complete. Leave that is counted around public holidays cannot be requested for this year until the calendar is confirmed.", tone: "warning" });
    expect(calendarStatusText(rows[1]!)).toEqual({ text: "Confirmed by Fictional HR on 5 Jan 2027 (2 holidays). Leave for this year can be counted.", tone: "ok" });
    expect(calendarStatusText(rows[2]!).text).toMatch(/^Changed after it was confirmed on 5 Jan 2027 \(2 holidays then, 3 holidays now\)/);
  });
});
