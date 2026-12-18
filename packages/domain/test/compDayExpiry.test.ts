import { describe, expect, it } from "vitest";
import { computeCompDayExpiry, type CompDayLedgerEntryLike } from "../src/compDayExpiry";

describe("computeCompDayExpiry", () => {
  it("expires an untouched earned entry once its expiry date has passed", () => {
    const entries: CompDayLedgerEntryLike[] = [
      { id: "e1", entryType: "earned", days: 2, txnDate: "2026-01-01", expiryDate: "2026-03-01" },
    ];
    expect(computeCompDayExpiry(entries, "2026-04-01")).toEqual([{ earnedEntryId: "e1", expiredDays: 2 }]);
  });

  it("does not expire an entry before its expiry date arrives", () => {
    const entries: CompDayLedgerEntryLike[] = [
      { id: "e1", entryType: "earned", days: 2, txnDate: "2026-01-01", expiryDate: "2026-03-01" },
    ];
    expect(computeCompDayExpiry(entries, "2026-02-01")).toEqual([]);
  });

  it("fully consumes an earned entry via redemption before expiry — nothing left to expire", () => {
    const entries: CompDayLedgerEntryLike[] = [
      { id: "e1", entryType: "earned", days: 2, txnDate: "2026-01-01", expiryDate: "2026-03-01" },
      { id: "r1", entryType: "redeemed", days: -2, txnDate: "2026-02-01", expiryDate: null },
    ];
    expect(computeCompDayExpiry(entries, "2026-04-01")).toEqual([]);
  });

  it("consumes the earliest-expiring entry first (FIFO), expiring only what's left unconsumed", () => {
    const entries: CompDayLedgerEntryLike[] = [
      { id: "e1", entryType: "earned", days: 2, txnDate: "2026-01-01", expiryDate: "2026-02-01" }, // expires first
      { id: "e2", entryType: "earned", days: 2, txnDate: "2026-01-15", expiryDate: "2026-05-01" }, // expires later
      { id: "r1", entryType: "redeemed", days: -1, txnDate: "2026-01-20", expiryDate: null },
    ];
    // The 1-day redemption should draw from e1 (FIFO by expiry date) first,
    // leaving e1 with 1 unconsumed day that expires on 2026-02-01, and e2
    // fully intact (not yet expired as of the asOf date used below).
    expect(computeCompDayExpiry(entries, "2026-03-01")).toEqual([{ earnedEntryId: "e1", expiredDays: 1 }]);
  });

  it("never double-expires the same shortfall across two separately-expiring entries", () => {
    const entries: CompDayLedgerEntryLike[] = [
      { id: "e1", entryType: "earned", days: 2, txnDate: "2026-01-01", expiryDate: "2026-02-01" },
      { id: "e2", entryType: "earned", days: 2, txnDate: "2026-01-15", expiryDate: "2026-02-15" },
      { id: "r1", entryType: "redeemed", days: -3, txnDate: "2026-01-20", expiryDate: null },
    ];
    // 3 days redeemed consumes all of e1 (2) plus 1 of e2's 2, leaving e2
    // with exactly 1 unconsumed day.
    expect(computeCompDayExpiry(entries, "2026-03-01")).toEqual([{ earnedEntryId: "e2", expiredDays: 1 }]);
  });

  it("returns nothing for an employee with no earned entries", () => {
    expect(computeCompDayExpiry([], "2026-01-01")).toEqual([]);
  });

  describe("restored credits keep their original expiry (positive reversal nets against consumption)", () => {
    const earned1 = { id: "e1", entryType: "earned", days: 1, txnDate: "2026-01-01", expiryDate: "2026-06-30" } as const;

    it("earn 1, redeem 1, cancel before start: the restored day expires after the ORIGINAL expiry (0 remaining)", () => {
      const entries: CompDayLedgerEntryLike[] = [
        earned1,
        { id: "r1", entryType: "redeemed", days: -1, txnDate: "2026-02-01", expiryDate: null },
        { id: "v1", entryType: "reversal", days: 1, txnDate: "2026-02-02", expiryDate: null },
      ];
      expect(computeCompDayExpiry(entries, "2026-06-29")).toEqual([]);
      expect(computeCompDayExpiry(entries, "2026-06-30")).toEqual([{ earnedEntryId: "e1", expiredDays: 1 }]);
    });

    it("a redemption that is NOT cancelled still consumes the credit (no expiry posting)", () => {
      const entries: CompDayLedgerEntryLike[] = [earned1, { id: "r1", entryType: "redeemed", days: -1, txnDate: "2026-02-01", expiryDate: null }];
      expect(computeCompDayExpiry(entries, "2026-12-01")).toEqual([]);
    });

    it("redeem 0.5, cancel: nothing consumed, the full original credit expires", () => {
      const entries: CompDayLedgerEntryLike[] = [
        earned1,
        { id: "r1", entryType: "redeemed", days: -0.5, txnDate: "2026-02-01", expiryDate: null },
        { id: "v1", entryType: "reversal", days: 0.5, txnDate: "2026-02-02", expiryDate: null },
      ];
      expect(computeCompDayExpiry(entries, "2026-07-01")).toEqual([{ earnedEntryId: "e1", expiredDays: 1 }]);
    });

    it("two credits: redeem 1 from the earlier-expiring, cancel it; the earlier credit expires first and the later one is untouched", () => {
      const entries: CompDayLedgerEntryLike[] = [
        { id: "e1", entryType: "earned", days: 1, txnDate: "2026-01-01", expiryDate: "2026-06-30" },
        { id: "e2", entryType: "earned", days: 1, txnDate: "2026-02-01", expiryDate: "2026-08-01" },
        { id: "r1", entryType: "redeemed", days: -1, txnDate: "2026-03-01", expiryDate: null },
        { id: "v1", entryType: "reversal", days: 1, txnDate: "2026-03-02", expiryDate: null },
      ];
      expect(computeCompDayExpiry(entries, "2026-07-01")).toEqual([{ earnedEntryId: "e1", expiredDays: 1 }]);
      expect(computeCompDayExpiry(entries, "2026-08-02")).toEqual([
        { earnedEntryId: "e1", expiredDays: 1 },
        { earnedEntryId: "e2", expiredDays: 1 },
      ]);
    });

    it("opening 25 (no expiry) plus a credit: a cancelled redemption never expires the opening days", () => {
      const entries: CompDayLedgerEntryLike[] = [
        { id: "o", entryType: "earned", days: 25, txnDate: "2026-01-01", expiryDate: null },
        earned1,
        { id: "r1", entryType: "redeemed", days: -1, txnDate: "2026-02-01", expiryDate: null },
        { id: "v1", entryType: "reversal", days: 1, txnDate: "2026-02-02", expiryDate: null },
      ];
      expect(computeCompDayExpiry(entries, "2027-01-01")).toEqual([{ earnedEntryId: "e1", expiredDays: 1 }]);
    });

    it("cancel AFTER expiry does not leave a non-expiring day: the next sweep expires it, and the sweep is then idempotent", () => {
      const base: CompDayLedgerEntryLike[] = [
        earned1,
        { id: "r1", entryType: "redeemed", days: -1, txnDate: "2026-02-01", expiryDate: null },
        { id: "v1", entryType: "reversal", days: 1, txnDate: "2026-07-05", expiryDate: null },
      ];
      expect(computeCompDayExpiry(base, "2026-07-06")).toEqual([{ earnedEntryId: "e1", expiredDays: 1 }]);
      const afterSweep: CompDayLedgerEntryLike[] = [...base, { id: "x1", entryType: "expired", days: -1, txnDate: "2026-07-06", expiryDate: null }];
      expect(computeCompDayExpiry(afterSweep, "2026-07-07")).toEqual([]);
    });
  });
});
