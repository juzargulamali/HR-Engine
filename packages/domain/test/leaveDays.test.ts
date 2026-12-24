import { describe, expect, it } from "vitest";
import { leaveChargeNeedsHolidayCalendar, leaveChargeRule, computeLeaveDays, isWeekend } from "../src/leaveDays";

describe("computeLeaveDays", () => {
  it("counts a plain work week correctly for a Sun-Thu week (UAE/KSA, weekStartDay=0)", () => {
    // Sunday 2026-03-01 through Thursday 2026-03-05 — 5 working days, no weekend inside.
    expect(computeLeaveDays({ startDate: "2026-03-01", endDate: "2026-03-05", weekStartDay: 0, holidays: [] })).toBe(5);
  });

  it("excludes the weekend for a Sun-Thu work week", () => {
    // 2026-03-01 (Sun) through 2026-03-07 (Sat) — a full week: Fri/Sat (03-06, 03-07) are weekend.
    expect(computeLeaveDays({ startDate: "2026-03-01", endDate: "2026-03-07", weekStartDay: 0, holidays: [] })).toBe(5);
  });

  it("excludes the weekend for a Mon-Fri work week (Poland, weekStartDay=1)", () => {
    // 2026-03-02 (Mon) through 2026-03-08 (Sun) — Sat/Sun are weekend.
    expect(computeLeaveDays({ startDate: "2026-03-02", endDate: "2026-03-08", weekStartDay: 1, holidays: [] })).toBe(5);
  });

  it("does not consume a leave day for a public holiday inside the range", () => {
    const withoutHoliday = computeLeaveDays({ startDate: "2026-03-01", endDate: "2026-03-05", weekStartDay: 0, holidays: [] });
    const withHoliday = computeLeaveDays({
      startDate: "2026-03-01",
      endDate: "2026-03-05",
      weekStartDay: 0,
      holidays: ["2026-03-03"],
    });
    expect(withHoliday).toBe(withoutHoliday - 1);
  });

  it("treats a single-day request with either half-day flag as 0.5, not 0", () => {
    expect(computeLeaveDays({ startDate: "2026-03-02", endDate: "2026-03-02", weekStartDay: 0, halfDayStart: true, holidays: [] })).toBe(0.5);
    expect(computeLeaveDays({ startDate: "2026-03-02", endDate: "2026-03-02", weekStartDay: 0, halfDayEnd: true, holidays: [] })).toBe(0.5);
  });

  it("applies half-day discounts independently at the start and end of a multi-day range", () => {
    // Sun-Tue (3 working days), half day at the start and half day at the end -> 3 - 0.5 - 0.5 = 2
    expect(
      computeLeaveDays({
        startDate: "2026-03-01",
        endDate: "2026-03-03",
        weekStartDay: 0,
        halfDayStart: true,
        halfDayEnd: true,
        holidays: [],
      }),
    ).toBe(2);
  });

  it("returns 0 for a range that's entirely weekend", () => {
    expect(computeLeaveDays({ startDate: "2026-03-06", endDate: "2026-03-07", weekStartDay: 0, holidays: [] })).toBe(0);
  });
});

describe("computeLeaveDays — calendarDays mode (UAE/Saudi Annual Leave)", () => {
  it("counts weekends as leave days, unlike workingDays mode", () => {
    // 2026-03-01 (Sun) through 2026-03-07 (Sat), Sun-Thu work week: 7 calendar days total.
    expect(
      computeLeaveDays({ startDate: "2026-03-01", endDate: "2026-03-07", weekStartDay: 0, holidays: [], deductionMode: "calendarDays" }),
    ).toBe(7);
  });

  it("counts a holiday inside the range as a leave day when extendForHolidays is not set (UAE rule)", () => {
    expect(
      computeLeaveDays({
        startDate: "2026-03-01",
        endDate: "2026-03-05",
        weekStartDay: 0,
        holidays: ["2026-03-03"],
        deductionMode: "calendarDays",
      }),
    ).toBe(5);
  });

  it("excludes a holiday inside the range — extending the leave — when extendForHolidays is set (Saudi rule)", () => {
    const withoutHoliday = computeLeaveDays({
      startDate: "2026-03-01",
      endDate: "2026-03-05",
      weekStartDay: 0,
      holidays: [],
      deductionMode: "calendarDays",
      extendForHolidays: true,
    });
    const withHoliday = computeLeaveDays({
      startDate: "2026-03-01",
      endDate: "2026-03-05",
      weekStartDay: 0,
      holidays: ["2026-03-03"],
      deductionMode: "calendarDays",
      extendForHolidays: true,
    });
    expect(withHoliday).toBe(withoutHoliday - 1);
  });

  it("still applies half-day discounts in calendarDays mode", () => {
    expect(
      computeLeaveDays({
        startDate: "2026-03-01",
        endDate: "2026-03-01",
        weekStartDay: 0,
        holidays: [],
        deductionMode: "calendarDays",
        halfDayStart: true,
      }),
    ).toBe(0.5);
  });
});

describe("isWeekend", () => {
  it("flags Fri/Sat for a Sun-Thu work week (UAE/KSA, weekStartDay=0)", () => {
    expect(isWeekend("2026-03-06", 0)).toBe(true); // Friday
    expect(isWeekend("2026-03-07", 0)).toBe(true); // Saturday
    expect(isWeekend("2026-03-05", 0)).toBe(false); // Thursday
  });

  it("flags Sat/Sun for a Mon-Fri work week (Poland, weekStartDay=1)", () => {
    expect(isWeekend("2026-03-07", 1)).toBe(true); // Saturday
    expect(isWeekend("2026-03-08", 1)).toBe(true); // Sunday
    expect(isWeekend("2026-03-06", 1)).toBe(false); // Friday
  });

  it("uses an explicit workingWeekdays set instead of weekStartDay when given, even if it disagrees with weekStartDay", () => {
    const mondayToFriday = [1, 2, 3, 4, 5];
    expect(isWeekend("2026-03-06", 0, mondayToFriday)).toBe(false); // Friday, day 5, is in the set
    expect(isWeekend("2026-03-07", 0, mondayToFriday)).toBe(true); // Saturday, day 6, not in the set
    expect(isWeekend("2026-03-08", 0, mondayToFriday)).toBe(true); // Sunday, day 0, not in the set
    expect(isWeekend("2026-03-02", 0, mondayToFriday)).toBe(false); // Monday, day 1, in the set
  });

  it("falls back to weekStartDay when workingWeekdays is null or empty", () => {
    expect(isWeekend("2026-03-06", 0, null)).toBe(true); // Friday, Sun-Thu week
    expect(isWeekend("2026-03-06", 0, [])).toBe(true);
  });
});

// HR Batch 1 (audit LEAVE-02, owner brief R0D): Recovery Leave is charged on scheduled workdays only; Annual Leave is unchanged.
describe("leaveChargeRule: Recovery Leave counts scheduled workdays, Annual Leave follows the policy", () => {
  const uaePolicy = { deduction_mode: "calendarDays", extend_for_holidays: false };
  const uae = { weekStartDay: 1, workingWeekdays: [1, 2, 3, 4, 5], holidays: [] as string[] };
  const count = (type: string, policy: Record<string, unknown> | null, start: string, end: string, extra: Partial<Parameters<typeof computeLeaveDays>[0]> = {}) =>
    computeLeaveDays({ startDate: start, endDate: end, ...uae, ...leaveChargeRule(type, policy), ...extra });

  it("UAE roster, Friday 5 to Monday 8 February 2027: four Annual days, two Recovery days", () => {
    expect(count("annual", uaePolicy, "2027-02-05", "2027-02-08")).toBe(4);
    expect(count("recovery", uaePolicy, "2027-02-05", "2027-02-08")).toBe(2);
  });

  it("Recovery never charges a public holiday or a rest day, even under a calendar-day policy; Annual under that policy still does", () => {
    // fixture holiday (not a live date): Wednesday 10 February 2027
    const holidays = ["2027-02-10"];
    expect(count("recovery", uaePolicy, "2027-02-08", "2027-02-14", { holidays })).toBe(4);
    expect(count("annual", uaePolicy, "2027-02-08", "2027-02-14", { holidays })).toBe(7);
    expect(count("recovery", uaePolicy, "2027-02-06", "2027-02-07")).toBe(0);
  });

  it("a half day of Recovery on a workday is half a day", () => {
    expect(count("recovery", uaePolicy, "2027-02-08", "2027-02-08", { halfDayStart: true })).toBe(0.5);
  });

  it("other leave types and a missing policy keep the existing rules", () => {
    expect(leaveChargeRule("annual", null)).toEqual({ deductionMode: "workingDays", extendForHolidays: false });
    expect(leaveChargeRule("sick", { deduction_mode: "calendarDays", extend_for_holidays: true })).toEqual({ deductionMode: "calendarDays", extendForHolidays: true });
    expect(leaveChargeRule("recovery", { deduction_mode: "calendarDays", extend_for_holidays: true })).toEqual({ deductionMode: "workingDays", extendForHolidays: false });
  });

  it("says when the count depends on the holiday calendar", () => {
    expect(leaveChargeNeedsHolidayCalendar(leaveChargeRule("annual", uaePolicy))).toBe(false);
    expect(leaveChargeNeedsHolidayCalendar(leaveChargeRule("recovery", uaePolicy))).toBe(true);
    expect(leaveChargeNeedsHolidayCalendar(leaveChargeRule("annual", { deduction_mode: "calendarDays", extend_for_holidays: true }))).toBe(true);
    expect(leaveChargeNeedsHolidayCalendar(leaveChargeRule("annual", null))).toBe(true);
  });
});
