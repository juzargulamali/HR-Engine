import { describe, expect, it } from "vitest";
import { effectiveEnd, leaveCovers } from "./effective";

const booking = { start_date: "2027-03-01", end_date: "2027-03-04" };

describe("effective leave dates", () => {
  it("keeps the booked dates for a current request", () => {
    expect(effectiveEnd(booking)).toBe("2027-03-04");
    expect(leaveCovers(booking, "2027-03-02", "2027-03-02")).toBe(true);
    expect(leaveCovers(booking, "2027-03-05", "2027-03-09")).toBe(false);
  });
  it("covers nothing when the whole request is after the earlier last day", () => {
    expect(leaveCovers({ ...booking, employment_ended_on: "2026-09-30" }, "2027-03-02", "2027-03-02")).toBe(false);
  });
  it("stops a spanning request at the last day, which still counts", () => {
    const r = { start_date: "2026-09-29", end_date: "2026-10-02", employment_ended_on: "2026-09-30" };
    expect(effectiveEnd(r)).toBe("2026-09-30");
    expect(leaveCovers(r, "2026-09-30", "2026-09-30")).toBe(true);
    expect(leaveCovers(r, "2026-10-01", "2026-10-02")).toBe(false);
  });
});
