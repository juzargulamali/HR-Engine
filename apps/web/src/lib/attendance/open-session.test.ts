import { describe, expect, it } from "vitest";
import { segmentLocalDates, checkFinish, closeErrorMessage, formatOpenFor, formatSince, leaveOverlapReason, leaveWorkOverlap, localMidnightMs, openSessionCue, secondsOnLocalDate, uncoveredDates } from "./open-session";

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
  it("a same-day open session is not cued, however long; a previous-day one is, however young", () => {
    expect(openSessionCue("2026-12-18T05:00:00Z", "2026-12-18T07:00:00Z", DUBAI)).toBeNull();
    expect(openSessionCue("2026-12-17T20:00:00Z", "2026-12-18T19:00:00Z", DUBAI)).toBeNull(); // 00:00 to 23:00 Dubai, same local day (23 h)
    const young = openSessionCue("2026-12-17T19:50:00Z", "2026-12-17T20:10:00Z", DUBAI); // 23:50 yesterday, 00:10 today
    expect(young?.since).toBe("Since 17 Dec, 11:50 PM");
    expect(young?.open).toBe("Open 20m");
    expect(openSessionCue("2026-12-17T14:00:00Z", "2026-12-18T07:00:00Z", DUBAI)?.open).toBe("Open 17h 00m"); // 18:00 yesterday
    expect(openSessionCue("2026-12-17T18:00:00Z", "2026-12-18T07:00:00Z", DUBAI)?.open).toBe("Open 13h 00m"); // 22:00 yesterday: cued below 16 h
  });
  it("is judged in the employee's zone and is daylight-saving safe", () => {
    // 23:30 Warsaw on 27 Mar 2027 (CET) to 00:30 on 28 Mar: same instants are different local dates in UTC terms.
    expect(openSessionCue("2027-03-27T22:30:00Z", "2027-03-27T23:30:00Z", "Europe/Warsaw")).not.toBeNull(); // 23:30 -> 00:30 Warsaw
    expect(openSessionCue("2027-03-27T22:30:00Z", "2027-03-27T23:30:00Z", "UTC")).toBeNull();
    // spring-forward night (clocks 02:00 -> 03:00 on 28 Mar): clock-in 28 Mar 01:30 CET, now 28 Mar 03:30 CEST, still the same local day
    expect(openSessionCue("2027-03-28T00:30:00Z", "2027-03-28T01:30:00Z", "Europe/Warsaw")).toBeNull();
    // fall-back (31 Oct 2027): clock-in 30 Oct 23:30 CEST, now 31 Oct 00:10 CEST
    expect(openSessionCue("2027-10-30T21:30:00Z", "2027-10-30T22:10:00Z", "Europe/Warsaw")).not.toBeNull();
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

describe("local-date splitting", () => {
  it("finds real local midnights, including 23 and 25 hour days", () => {
    expect(localMidnightMs("2026-12-15", DUBAI)).toBe(Date.parse("2026-12-14T20:00:00Z"));
    expect(localMidnightMs("2027-03-28", "Europe/Warsaw")).toBe(Date.parse("2027-03-27T23:00:00Z"));
    expect(localMidnightMs("2027-03-29", "Europe/Warsaw")).toBe(Date.parse("2027-03-28T22:00:00Z")); // CEST
    expect(secondsOnLocalDate("2027-03-27T00:00:00Z", "2027-03-30T00:00:00Z", "2027-03-28", "Europe/Warsaw")).toBe(23 * 3600);
    expect(secondsOnLocalDate("2027-10-30T00:00:00Z", "2027-11-02T00:00:00Z", "2027-10-31", "Europe/Warsaw")).toBe(25 * 3600);
  });
  it("splits a segment across midnight", () => {
    // 22:00 Dubai 14 Dec to 04:00 Dubai 15 Dec
    expect(secondsOnLocalDate("2026-12-14T18:00:00Z", "2026-12-15T00:00:00Z", "2026-12-14", DUBAI)).toBe(2 * 3600);
    expect(secondsOnLocalDate("2026-12-14T18:00:00Z", "2026-12-15T00:00:00Z", "2026-12-15", DUBAI)).toBe(4 * 3600);
    expect(secondsOnLocalDate("2026-12-14T18:00:00Z", "2026-12-15T00:00:00Z", "2026-12-16", DUBAI)).toBe(0);
  });
});

describe("leaveWorkOverlap", () => {
  const NOW = "2026-12-18T07:00:00Z";
  const annual = { leaveTypeCode: "annual", startDate: "2026-12-14", endDate: "2026-12-16", halfDayStart: false, halfDayEnd: false };
  // 09:00-17:00 Dubai on 15 Dec
  const day15 = [{ start: "2026-12-15T05:00:00Z", end: "2026-12-15T13:00:00Z" }];
  const run = (date: string, segs: { start: string; end: string | null }[], reqs = [annual]) => leaveWorkOverlap(date, segs, NOW, DUBAI, reqs);
  it("flags completed work on a full Annual or Recovery Leave day with the type and the hours of that date", () => {
    expect(run("2026-12-15", day15)).toMatchObject({ leaveTypeCode: "annual", label: "Annual Leave", kind: "recorded", recordedSeconds: 8 * 3600, openSeconds: 0 });
    expect(run("2026-12-15", day15, [{ ...annual, leaveTypeCode: "recovery" }])?.label).toBe("Recovery Leave");
  });
  it("does not flag a legitimate half day, no work, outside the dates, or another leave type", () => {
    expect(run("2026-12-14", [{ start: "2026-12-14T05:00:00Z", end: "2026-12-14T09:00:00Z" }], [{ ...annual, halfDayStart: true }])).toBeNull();
    expect(run("2026-12-16", [{ start: "2026-12-16T05:00:00Z", end: "2026-12-16T09:00:00Z" }], [{ ...annual, halfDayEnd: true }])).toBeNull();
    expect(run("2026-12-15", day15, [{ ...annual, halfDayStart: true, halfDayEnd: true }])).not.toBeNull();
    expect(run("2026-12-15", [])).toBeNull();
    expect(run("2026-12-17", day15)).toBeNull();
    expect(run("2026-12-15", day15, [{ ...annual, leaveTypeCode: "sick" }])).toBeNull();
  });
  it("one result per employee and date, however many segments and requests", () => {
    const two = [...day15, { start: "2026-12-15T14:00:00Z", end: "2026-12-15T15:00:00Z" }];
    expect(run("2026-12-15", two, [annual, { ...annual, leaveTypeCode: "recovery" }])).toMatchObject({ leaveTypeCode: "annual", recordedSeconds: 9 * 3600 });
  });
  it("overnight work that starts the day BEFORE leave counts only its portion on the leave day", () => {
    // leave 15-16 Dec; work 22:00 Dubai 14 Dec to 02:00 15 Dec
    const segs = [{ start: "2026-12-14T18:00:00Z", end: "2026-12-14T22:00:00Z" }];
    const leave = [{ ...annual, startDate: "2026-12-15", endDate: "2026-12-16" }];
    expect(run("2026-12-15", segs, leave)).toMatchObject({ recordedSeconds: 2 * 3600 });
    expect(run("2026-12-14", segs, leave)).toBeNull(); // 14 Dec is not a leave day
  });
  it("overnight work that starts ON the leave day and crosses midnight counts only the part before midnight", () => {
    const segs = [{ start: "2026-12-16T18:00:00Z", end: "2026-12-17T00:00:00Z" }]; // 22:00 16 Dec to 04:00 17 Dec Dubai
    expect(run("2026-12-16", segs)).toMatchObject({ recordedSeconds: 2 * 3600 });
    expect(run("2026-12-17", segs)).toBeNull(); // 17 Dec is not leave
  });
  it("work that only touches the leave day after midnight is not flagged when the leave day is the earlier date alone", () => {
    const segs = [{ start: "2026-12-13T18:00:00Z", end: "2026-12-14T00:00:00Z" }]; // 22:00 13 Dec to 04:00 14 Dec
    expect(run("2026-12-14", segs, [{ ...annual, startDate: "2026-12-13", endDate: "2026-12-13" }])).toBeNull();
  });
  it("an open clock is a separate cue and is never counted as recorded hours", () => {
    const open = [{ start: "2026-12-15T05:00:00Z", end: null }];
    const o = run("2026-12-15", open)!;
    expect(o).toMatchObject({ kind: "open", recordedSeconds: 0 });
    expect(o.openSeconds).toBe(15 * 3600); // 09:00 to local midnight
    expect(leaveOverlapReason(o)).toMatch(/^Open clock \(15h 00m so far, not counted as worked hours\) on approved Annual Leave\./);
    expect(leaveOverlapReason(o)).not.toMatch(/Recorded work/);
    // completed work plus an open clock on the same date: still ONE cue, recorded wording, open part labelled
    const both = run("2026-12-15", [...day15, { start: "2026-12-15T14:00:00Z", end: null }])!;
    expect(both.kind).toBe("recorded");
    expect(leaveOverlapReason(both)).toMatch(/^Recorded work \(8h 00m\) on approved Annual Leave\. Clock also still open/);
  });
});

describe("segmentLocalDates (real overlap, exclusive end)", () => {
  it("a segment ending exactly at local midnight does not touch the new day", () => {
    expect(segmentLocalDates("2026-12-14T05:00:00Z", "2026-12-14T20:00:00Z", DUBAI, "2026-12-18")).toEqual(["2026-12-14"]);
  });
  it("one minute past midnight touches the new day", () => {
    expect(segmentLocalDates("2026-12-14T05:00:00Z", "2026-12-14T20:01:00Z", DUBAI, "2026-12-18")).toEqual(["2026-12-14", "2026-12-15"]);
  });
  it("Dubai 22:00-06:00 covers two days; an open segment runs through today", () => {
    expect(segmentLocalDates("2026-12-14T18:00:00Z", "2026-12-15T02:00:00Z", DUBAI, "2026-12-18")).toEqual(["2026-12-14", "2026-12-15"]);
    expect(segmentLocalDates("2026-12-16T05:00:00Z", null, DUBAI, "2026-12-18")).toEqual(["2026-12-16", "2026-12-17", "2026-12-18"]);
  });
  it("is daylight-saving safe (Warsaw 25-hour day)", () => {
    expect(segmentLocalDates("2026-10-24T22:00:00Z", "2026-10-25T23:00:00Z", "Europe/Warsaw", "2026-11-01")).toEqual(["2026-10-25"]);
  });
});
