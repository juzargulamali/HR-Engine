import { describe, expect, it } from "vitest";
import { creditReminder } from "./creditReminder";

// HR Batch 1 round 2 (owner answer Q17): reminders 30, 15 and 7 days ahead of a Recovery credit's last usable date. On screen only; nothing is sent. Fictional data.
const TODAY = "2027-03-01";
const lot = (final: string | null, o: Partial<{ state: string; days_remaining: number }> = {}) => ({ final_usable_date: final, state: "usable", days_remaining: 1, ...o });

describe("Q17: the on-screen reminder before a Recovery credit's last usable date", () => {
  it("nothing more than 30 days ahead; the 30-day stage from 30 down to 16 days", () => {
    expect(creditReminder(lot("2027-04-01"), TODAY)).toBeNull(); // 31 days
    expect(creditReminder(lot("2027-03-31"), TODAY)).toMatchObject({ stage: 30, daysLeft: 30 });
    expect(creditReminder(lot("2027-03-17"), TODAY)).toMatchObject({ stage: 30, daysLeft: 16 });
  });
  it("the 15-day stage from 15 down to 8 days, the 7-day stage from 7 down to the last day itself", () => {
    expect(creditReminder(lot("2027-03-16"), TODAY)).toMatchObject({ stage: 15, daysLeft: 15 });
    expect(creditReminder(lot("2027-03-09"), TODAY)).toMatchObject({ stage: 15, daysLeft: 8 });
    expect(creditReminder(lot("2027-03-08"), TODAY)).toMatchObject({ stage: 7, daysLeft: 7 });
    expect(creditReminder(lot("2027-03-02"), TODAY)!.text).toMatch(/^1 day left to use it \(tomorrow is the last day\)/);
    expect(creditReminder(lot(TODAY), TODAY)).toMatchObject({ stage: 7, daysLeft: 0 });
    expect(creditReminder(lot(TODAY), TODAY)!.text).toMatch(/^Today is the last day to use it\. Request Recovery Leave .* or ask HR about an extension\.$/);
  });
  it("no reminder once the date has passed, for a credit with no date, one on hold, one already lapsed or one with nothing left", () => {
    expect(creditReminder(lot("2027-02-28"), TODAY)).toBeNull();
    expect(creditReminder(lot(null, { state: "no_date" }), TODAY)).toBeNull();
    expect(creditReminder(lot("2027-03-05", { state: "on_hold" }), TODAY)).toBeNull();
    expect(creditReminder(lot("2027-03-05", { state: "lapsed" }), TODAY)).toBeNull();
    expect(creditReminder(lot("2027-03-05", { days_remaining: 0 }), TODAY)).toBeNull();
  });
  it("an unreadable date gives no reminder rather than a guess", () => {
    expect(creditReminder(lot("soon"), TODAY)).toBeNull();
    expect(creditReminder(lot("2027-03-05"), "")).toBeNull();
  });
});
