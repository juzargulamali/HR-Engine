import { describe, expect, it } from "vitest";
import { checkFinish, closeErrorMessage, formatOpenFor, formatSince, leaveWorkOverlap, openSessionCue, uncoveredDates } from "./open-session";

const DUBAI = "Asia/Dubai";

describe("openSessionCue", () => {
  it("14 Dec 09:00 Dubai, still open at 18 Dec 11:00 Dubai: Since 14 Dec, 9 AM, Open 4d 2h", () => {
    const cue = openSessionCue("2026-12-14T05:00:00Z", "2026-12-18T07:00:00Z", DUBAI);
    expect(cue?.since).toBe("Since 14 Dec, 9 AM");
    expect(cue?.open).toBe("Open 4d 2h");
  });
  it("uses the employee's own zone (not the server's) and shows minutes only when there are some", () => {
    expect(formatSince("2026-12-14T05:30:00Z", DUBAI)).toBe("14 Dec, 9:30 AM");
    expect(formatSince("2026-12-14T05:30:00Z", "Europe/Warsaw")).toBe("14 Dec, 6:30 AM");
    expect(formatSince("2026-12-14T20:05:00Z", DUBAI)).toBe("15 Dec, 12:05 AM");
    expect(formatSince("2026-12-14T08:00:00Z", DUBAI)).toBe("14 Dec, 12 PM");
  });
  it("an ordinary shift, and one running overnight, is not cued", () => {
    expect(openSessionCue("2026-12-18T05:00:00Z", "2026-12-18T07:00:00Z", DUBAI)).toBeNull();
    expect(openSessionCue("2026-12-17T18:00:00Z", "2026-12-18T07:00:00Z", DUBAI)).toBeNull(); // 13 h
    expect(openSessionCue("2026-12-17T14:00:00Z", "2026-12-18T07:00:00Z", DUBAI)?.open).toBe("Open 17h 00m");
  });
  it("depends on nothing but the clock-in and now", () => {
    expect(openSessionCue(null, "2026-12-18T07:00:00Z", DUBAI)).toBeNull();
    expect(openSessionCue("2026-12-14T05:00:00Z", "2026-12-18T07:00:00Z", DUBAI)).toEqual(openSessionCue("2026-12-14T05:00:00Z", "2026-12-18T07:00:00Z", DUBAI));
  });
  it("formats whole days, hours and minutes", () => {
    expect(formatOpenFor(4 * 86_400_000)).toBe("4d");
    expect(formatOpenFor(86_400_000 + 3_600_000 + 59_000)).toBe("1d 1h");
    expect(formatOpenFor(59 * 60_000)).toBe("59m");
    expect(formatOpenFor(-5)).toBe("0m");
  });
});

describe("checkFinish", () => {
  const clockIn = "2026-12-14T05:00:00Z";
  const nowIso = "2026-12-18T07:00:00Z";
  it("requires an actual finish time", () => expect(checkFinish({ clockInIso: clockIn, finishUtcIso: null, finishTyped: false, nowIso }).message).toMatch(/Enter the actual finish/));
  it("rejects a finish at or before the clock-in and one in the future", () => {
    expect(checkFinish({ clockInIso: clockIn, finishUtcIso: "2026-12-14T04:00:00Z", finishTyped: true, nowIso }).ok).toBe(false);
    expect(checkFinish({ clockInIso: clockIn, finishUtcIso: "2026-12-19T00:00:00Z", finishTyped: true, nowIso }).message).toMatch(/future/);
  });
  it("accepts an overnight finish and reports the duration", () => {
    const r = checkFinish({ clockInIso: "2026-12-14T18:00:00Z", finishUtcIso: "2026-12-14T22:30:00Z", finishTyped: true, nowIso });
    expect(r.ok).toBe(true);
    expect(r.durationMs).toBe(4.5 * 3_600_000);
  });
  it("names a daylight-saving gap", () => expect(checkFinish({ clockInIso: clockIn, finishUtcIso: null, finishTyped: true, nowIso }).message).toMatch(/does not exist/));
});

describe("closeErrorMessage", () => {
  it("explains a stale save and passes other errors through", () => {
    expect(closeErrorMessage("Open attendance session not found.")).toMatch(/no longer open/);
    expect(closeErrorMessage("A clock-out time cannot be in the future.")).toBe("A clock-out time cannot be in the future.");
  });
});

describe("uncoveredDates", () => {
  const base = { from: "2026-12-15", to: "2026-12-17", workDates: new Set<string>(), recordDates: new Set<string>(), leave: [], isRestDay: () => false };
  it("lists later dates with nothing recorded", () => expect(uncoveredDates(base).dates).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]));
  it("skips dates with work (including overnight), a record, approved leave, a rest day or a holiday", () => {
    const r = uncoveredDates({ ...base, from: "2026-12-14", to: "2026-12-20", workDates: new Set(["2026-12-15", "2026-12-16"]), recordDates: new Set(["2026-12-17"]), leave: [{ start: "2026-12-18", end: "2026-12-18" }], isRestDay: (d) => d === "2026-12-19" });
    expect(r.dates).toEqual(["2026-12-14", "2026-12-20"]);
  });
  it("lists nothing when the range is empty and caps a long range", () => {
    expect(uncoveredDates({ ...base, from: "2026-12-18", to: "2026-12-17" }).dates).toEqual([]);
    const capped = uncoveredDates({ ...base, from: "2026-11-01", to: "2026-12-17", max: 5 });
    expect(capped.dates).toHaveLength(5);
    expect(capped.truncated).toBe(true);
  });
});

describe("leaveWorkOverlap", () => {
  const annual = { leaveTypeCode: "annual", startDate: "2026-12-14", endDate: "2026-12-16", halfDayStart: false, halfDayEnd: false };
  it("flags recorded work on a full Annual or Recovery Leave day with the type", () => {
    expect(leaveWorkOverlap("2026-12-15", 8 * 3600, [annual])).toEqual({ leaveTypeCode: "annual", label: "Annual Leave" });
    expect(leaveWorkOverlap("2026-12-15", 3600, [{ ...annual, leaveTypeCode: "recovery" }])?.label).toBe("Recovery Leave");
  });
  it("does not flag a legitimate half day, no recorded work, outside the dates, or another leave type", () => {
    expect(leaveWorkOverlap("2026-12-14", 4 * 3600, [{ ...annual, halfDayStart: true }])).toBeNull();
    expect(leaveWorkOverlap("2026-12-16", 4 * 3600, [{ ...annual, halfDayEnd: true }])).toBeNull();
    expect(leaveWorkOverlap("2026-12-15", 4 * 3600, [{ ...annual, halfDayStart: true, halfDayEnd: true }])).toEqual({ leaveTypeCode: "annual", label: "Annual Leave" });
    expect(leaveWorkOverlap("2026-12-15", 0, [annual])).toBeNull();
    expect(leaveWorkOverlap("2026-12-17", 3600, [annual])).toBeNull();
    expect(leaveWorkOverlap("2026-12-15", 3600, [{ ...annual, leaveTypeCode: "sick" }])).toBeNull();
  });
  it("gives one result per employee and date, however many requests", () => {
    expect(leaveWorkOverlap("2026-12-15", 3600, [annual, { ...annual, leaveTypeCode: "recovery" }])).toEqual({ leaveTypeCode: "annual", label: "Annual Leave" });
  });
});
