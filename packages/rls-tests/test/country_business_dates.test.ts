import { describe, expect, it } from "vitest";
import { getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";

/**
 * Deterministic boundary checks for the business dates the leave RLS fixtures rely on (no database, no clock): every instant is fixed, every zone is the named IANA zone of the
 * country (never a hard-coded offset), so Poland's daylight-saving changes are covered. These are the dates the confirmation functions and the accrual planner use for an
 * employee: the employee's OWN country.
 */
const on = (cc: string, iso: string) => getBusinessDateString(resolveCountryTimeZone(cc), new Date(iso));

describe("country business dates used by the leave fixtures", () => {
  it("the three countries resolve to their named zones", () => {
    expect([resolveCountryTimeZone("AE"), resolveCountryTimeZone("SA"), resolveCountryTimeZone("PL")]).toEqual(["Asia/Dubai", "Asia/Riyadh", "Europe/Warsaw"]);
  });
  it("Dubai is a calendar day ahead of Warsaw in the late evening (the failed CI hour: 20 December in Dubai, 19 December in Warsaw)", () => {
    expect([on("AE", "2026-12-19T20:57:00Z"), on("PL", "2026-12-19T20:57:00Z"), on("SA", "2026-12-19T20:57:00Z")]).toEqual(["2026-12-20", "2026-12-19", "2026-12-19"]);
  });
  it("Dubai and Riyadh differ for the hour between 20:00 and 21:00 UTC; Riyadh and Warsaw differ until 23:00 UTC in winter", () => {
    expect([on("AE", "2026-12-19T20:30:00Z"), on("SA", "2026-12-19T20:30:00Z")]).toEqual(["2026-12-20", "2026-12-19"]);
    expect([on("SA", "2026-12-19T21:30:00Z"), on("PL", "2026-12-19T21:30:00Z")]).toEqual(["2026-12-20", "2026-12-19"]);
    expect([on("PL", "2026-12-19T23:30:00Z")]).toEqual(["2026-12-20"]);
  });
  it("all three share a calendar date around midday UTC", () => {
    expect(new Set(["AE", "SA", "PL"].map((c) => on(c, "2026-12-19T09:00:00Z"))).size).toBe(1);
  });
  it("month and year boundaries: the same instant is January in Dubai and still December in Warsaw, so the monthly idempotency key month differs by country", () => {
    const i = "2026-12-31T21:30:00Z";
    expect([on("AE", i), on("PL", i)]).toEqual(["2027-01-01", "2026-12-31"]);
    expect([on("AE", i).slice(0, 7), on("PL", i).slice(0, 7)]).toEqual(["2027-01", "2026-12"]);
    expect(on("PL", "2026-12-31T23:00:00Z")).toBe("2027-01-01");
  });
  it("Poland's daylight-saving changes move the Warsaw midnight by an hour, using the named zone (2026: spring forward 29 March, fall back 25 October)", () => {
    // winter (UTC+1): midnight Warsaw is 23:00 UTC; summer (UTC+2): midnight Warsaw is 22:00 UTC
    expect([on("PL", "2026-03-28T22:59:00Z"), on("PL", "2026-03-28T23:00:00Z")]).toEqual(["2026-03-28", "2026-03-29"]);
    expect([on("PL", "2026-03-29T21:59:00Z"), on("PL", "2026-03-29T22:00:00Z")]).toEqual(["2026-03-29", "2026-03-30"]);
    expect([on("PL", "2026-10-24T21:59:00Z"), on("PL", "2026-10-24T22:00:00Z")]).toEqual(["2026-10-24", "2026-10-25"]);
    expect([on("PL", "2026-10-25T22:59:00Z"), on("PL", "2026-10-25T23:00:00Z")]).toEqual(["2026-10-25", "2026-10-26"]);
    // Dubai has no daylight saving: the same instants never shift its date boundary
    expect([on("AE", "2026-03-28T19:59:00Z"), on("AE", "2026-03-28T20:00:00Z")]).toEqual(["2026-03-28", "2026-03-29"]);
  });
});
