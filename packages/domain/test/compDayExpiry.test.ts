import { describe, expect, it } from "vitest";
import { computeCompDayExpiry, replayCompDayLedger, type CompDayLedgerEntryLike } from "../src/compDayExpiry";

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
        { id: "v1", entryType: "reversal", reversalOfId: "r1", days: 1, txnDate: "2026-02-02", expiryDate: null },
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
        { id: "v1", entryType: "reversal", reversalOfId: "r1", days: 0.5, txnDate: "2026-02-02", expiryDate: null },
      ];
      expect(computeCompDayExpiry(entries, "2026-07-01")).toEqual([{ earnedEntryId: "e1", expiredDays: 1 }]);
    });

    it("two credits: redeem 1 from the earlier-expiring, cancel it; the earlier credit expires first and the later one is untouched", () => {
      const entries: CompDayLedgerEntryLike[] = [
        { id: "e1", entryType: "earned", days: 1, txnDate: "2026-01-01", expiryDate: "2026-06-30" },
        { id: "e2", entryType: "earned", days: 1, txnDate: "2026-02-01", expiryDate: "2026-08-01" },
        { id: "r1", entryType: "redeemed", days: -1, txnDate: "2026-03-01", expiryDate: null },
        { id: "v1", entryType: "reversal", reversalOfId: "r1", days: 1, txnDate: "2026-03-02", expiryDate: null },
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
        { id: "v1", entryType: "reversal", reversalOfId: "r1", days: 1, txnDate: "2026-02-02", expiryDate: null },
      ];
      expect(computeCompDayExpiry(entries, "2027-01-01")).toEqual([{ earnedEntryId: "e1", expiredDays: 1 }]);
    });

    it("cancel AFTER expiry does not leave a non-expiring day: the next sweep expires it, and the sweep is then idempotent", () => {
      const base: CompDayLedgerEntryLike[] = [
        earned1,
        { id: "r1", entryType: "redeemed", days: -1, txnDate: "2026-02-01", expiryDate: null },
        { id: "v1", entryType: "reversal", reversalOfId: "r1", days: 1, txnDate: "2026-07-05", expiryDate: null },
      ];
      expect(computeCompDayExpiry(base, "2026-07-06")).toEqual([{ earnedEntryId: "e1", expiredDays: 1 }]);
      const afterSweep: CompDayLedgerEntryLike[] = [...base, { id: "x1", entryType: "expired", referenceId: "e1", days: -1, txnDate: "2026-07-06", expiryDate: null }];
      expect(computeCompDayExpiry(afterSweep, "2026-07-07")).toEqual([]);
    });
  });

  describe("QA item 1: spends are decided on their own date and cancellations return to the credit they consumed", () => {
    const row = (id: string, entryType: CompDayLedgerEntryLike["entryType"], days: number, createdAt: string, extra: Partial<CompDayLedgerEntryLike> = {}): CompDayLedgerEntryLike => ({
      id, entryType, days, txnDate: createdAt.slice(0, 10), expiryDate: null, createdAt: `${createdAt}T08:00:00Z`, eventDate: createdAt.slice(0, 10), ...extra,
    });

    it("a day that expired the day before the spend is not charged: the valid day is spent, nothing spendable remains and the expired day is scheduled for expiry", () => {
      const entries = [
        row("lapsed", "earned", 1, "2026-11-01", { expiryDate: "2026-12-17" }),
        row("valid", "earned", 1, "2026-11-02", { expiryDate: "2027-03-01" }),
        row("spend", "redeemed", -1, "2026-12-18", { txnDate: "2027-01-20" }), // leave start differs from the approval date
      ];
      const r = replayCompDayLedger(entries, "2026-12-18");
      expect(r.spendable).toBe(0);
      expect(r.reviewNeeded).toBe(0);
      expect(computeCompDayExpiry(entries, "2026-12-18")).toEqual([{ earnedEntryId: "lapsed", expiredDays: 1 }]);
    });

    it("the same spend made BEFORE the first day expired consumed that earlier-expiring day (FIFO), whatever the leave start date", () => {
      const entries = [
        row("a", "earned", 1, "2026-11-01", { expiryDate: "2026-12-17" }),
        row("b", "earned", 1, "2026-11-02", { expiryDate: "2027-03-01" }),
        row("spend", "redeemed", -1, "2026-12-10", { txnDate: "2027-01-20" }),
      ];
      expect(replayCompDayLedger(entries, "2026-12-18").spendable).toBe(1);
      expect(computeCompDayExpiry(entries, "2026-12-18")).toEqual([]);
    });

    it("a cancellation returns to the credit the spend consumed and keeps ITS expiry; the cancelled amount never lands on an unrelated credit", () => {
      const entries = [
        row("a", "earned", 1, "2026-11-01", { expiryDate: "2026-12-17" }),
        row("b", "earned", 1, "2026-11-02", { expiryDate: "2027-03-01" }),
        row("spend", "redeemed", -1, "2026-12-10"),
        row("back", "reversal", 1, "2026-12-18", { reversalOfId: "spend" }),
      ];
      const r = replayCompDayLedger(entries, "2026-12-18");
      expect(r.spendable).toBe(1);
      expect(r.lapsedUnswept).toBe(1);
      expect(computeCompDayExpiry(entries, "2026-12-18")).toEqual([{ earnedEntryId: "a", expiredDays: 1 }]);
    });

    it("an undated opening is never expired and is spent last", () => {
      const entries = [row("open", "earned", 25, "2026-01-05"), row("c", "earned", 1, "2026-11-01", { expiryDate: "2026-12-30" }), row("s", "redeemed", -1, "2026-12-01")];
      expect(replayCompDayLedger(entries, "2027-06-01")).toMatchObject({ spendable: 25, lapsedUnswept: 0 });
    });

    it("an expiry row posted for a credit zeroes it; a later cancellation restores a lapsed day that needs a second expiry posting", () => {
      const entries = [
        row("c", "earned", 2, "2026-11-01", { expiryDate: "2026-12-17" }),
        row("s", "redeemed", -1, "2026-12-10"),
        row("x", "expired", -1, "2026-12-18", { referenceId: "c" }),
        row("back", "reversal", 1, "2026-12-19", { reversalOfId: "s" }),
      ];
      expect(replayCompDayLedger(entries, "2026-12-19")).toMatchObject({ spendable: 0, lapsedUnswept: 1 });
      expect(computeCompDayExpiry([...entries, row("x2", "expired", -1, "2026-12-19", { referenceId: "c" })], "2026-12-20")).toEqual([]);
    });

    it("the returned amount never exceeds what the spend consumed (a half-day spend cannot be reversed for a full day)", () => {
      const entries = [row("c", "earned", 1, "2026-11-01", { expiryDate: "2027-03-01" }), row("s", "redeemed", -0.5, "2026-12-01"), row("back", "reversal", 1, "2026-12-02", { reversalOfId: "s" })];
      const r = replayCompDayLedger(entries, "2026-12-03");
      expect(r.spendable).toBe(1);
      expect(r.reviewNeeded).toBe(1);
    });

    it("ambiguous history is flagged, never invented: overspend, a reversal with no original, an unlinked expiry", () => {
      const over = replayCompDayLedger([row("c", "earned", 1, "2026-11-01"), row("s", "redeemed", -2, "2026-12-01")], "2026-12-02");
      expect(over.spendable).toBe(0);
      expect(over.reviewNeeded).toBe(1);
      const orphan = replayCompDayLedger([row("c", "earned", 1, "2026-11-01"), row("v", "reversal", 1, "2026-12-01")], "2026-12-02");
      expect(orphan.spendable).toBe(1);
      expect(orphan.reviewNeeded).toBe(1);
      const unlinked = replayCompDayLedger([row("c", "earned", 1, "2026-11-01", { expiryDate: "2026-11-30" }), row("x", "expired", -1, "2026-12-01")], "2026-12-02");
      expect(unlinked).toMatchObject({ spendable: 0, lapsedUnswept: 0, reviewNeeded: 0 });
    });

    it("a spend and a credit posted at the same instant: the credit is available to it (credits order first)", () => {
      const entries = [row("s", "redeemed", -1, "2026-12-01"), row("c", "earned", 1, "2026-12-01")];
      expect(replayCompDayLedger(entries, "2026-12-02").spendable).toBe(0);
    });

    it("replaying is deterministic: input order does not matter", () => {
      const entries = [row("a", "earned", 1, "2026-11-01", { expiryDate: "2026-12-17" }), row("b", "earned", 1, "2026-11-02", { expiryDate: "2027-03-01" }), row("s", "redeemed", -1, "2026-12-18")];
      expect(replayCompDayLedger(entries.slice().reverse(), "2026-12-18")).toEqual(replayCompDayLedger(entries, "2026-12-18"));
    });
  });
});
