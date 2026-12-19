import { describe, expect, it } from "vitest";
import { computeCompDayExpiry, explainCompDayExpiry, replayCompDayLedger, type CompDayLedgerEntryLike } from "../src/compDayExpiry";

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

  describe("a reduced credit whose redemption is later cancelled settles once (closeout item 1)", () => {
    const row = (id: string, entryType: CompDayLedgerEntryLike["entryType"], days: number, createdAt: string, extra: Partial<CompDayLedgerEntryLike> = {}): CompDayLedgerEntryLike => ({
      id, entryType, days, txnDate: createdAt.slice(0, 10), expiryDate: null, createdAt: `${createdAt}T08:00:00Z`, eventDate: createdAt.slice(0, 10), ...extra,
    });
    // 25 undated, E (1 day, expires 2026-12-17) spent by R on 14 Dec for a leave on 28 Dec, HR reduces on 15 Dec, the leave is cancelled on 16 Dec (or kept).
    const base = (): CompDayLedgerEntryLike[] => [
      row("open", "earned", 25, "2026-01-01"),
      row("E", "earned", 1, "2026-06-20", { expiryDate: "2026-12-17" }),
      row("R", "redeemed", -1, "2026-12-14", { txnDate: "2026-12-28" }),
    ];
    const reduceZero = (): CompDayLedgerEntryLike[] => [row("revE", "reversal", -1, "2026-12-15", { reversalOfId: "E" })];
    const reduceHalf = (): CompDayLedgerEntryLike[] => [row("revE", "reversal", -1, "2026-12-15", { reversalOfId: "E" }), row("E2", "earned", 0.5, "2026-12-15", { expiryDate: "2026-12-17", txnDate: "2026-06-20" })];
    const cancel = (on = "2026-12-16"): CompDayLedgerEntryLike[] => [row("cancelR", "reversal", 1, on, { reversalOfId: "R", txnDate: on })];

    it("control (no reduction): the cancelled day lapses once, 25 remain", () => {
      const e = [...base(), ...cancel()];
      expect(replayCompDayLedger(e, "2026-12-16")).toMatchObject({ spendable: 26, lapsedUnswept: 0 });
      expect(computeCompDayExpiry(e, "2026-12-18")).toEqual([{ earnedEntryId: "E", expiredDays: 1 }]);
      expect(replayCompDayLedger(e, "2026-12-18")).toMatchObject({ spendable: 25, reviewNeeded: 0 });
    });

    it("reduced to zero then cancelled: nothing is expired, 25 remain, nothing to review", () => {
      const e = [...base(), ...reduceZero(), ...cancel()];
      expect(replayCompDayLedger(e, "2026-12-16")).toMatchObject({ spendable: 25, lapsedUnswept: 0, reviewNeeded: 0 });
      expect(computeCompDayExpiry(e, "2026-12-18")).toEqual([]);
      expect(replayCompDayLedger(e, "2026-12-18")).toMatchObject({ spendable: 25, lapsedUnswept: 0, reviewNeeded: 0 });
    });

    it("reduced to half then cancelled: 25.5 before expiry, only the half day expires (original expiry), 25 remain", () => {
      const e = [...base(), ...reduceHalf(), ...cancel()];
      expect(replayCompDayLedger(e, "2026-12-16")).toMatchObject({ spendable: 25.5, reviewNeeded: 0 });
      expect(computeCompDayExpiry(e, "2026-12-18")).toEqual([{ earnedEntryId: "E2", expiredDays: 0.5 }]);
      const after = [...e, row("x", "expired", -0.5, "2026-12-18", { referenceId: "E2" })];
      expect(replayCompDayLedger(after, "2026-12-18")).toMatchObject({ spendable: 25, lapsedUnswept: 0 });
      expect(computeCompDayExpiry(after, "2026-12-19")).toEqual([]); // retry adds nothing
    });

    it("cancelled after expiry and after an intervening sweep: still settled once", () => {
      const half = [...base(), ...reduceHalf(), row("sw", "expired", -0.5, "2026-12-17", { referenceId: "E2" }), ...cancel("2026-12-19")];
      expect(computeCompDayExpiry(half, "2026-12-20")).toEqual([]);
      expect(replayCompDayLedger(half, "2026-12-20")).toMatchObject({ spendable: 25, reviewNeeded: 0 });
      const zero = [...base(), ...reduceZero(), ...cancel("2026-12-19")];
      expect(computeCompDayExpiry(zero, "2026-12-20")).toEqual([]);
      expect(replayCompDayLedger(zero, "2026-12-20")).toMatchObject({ spendable: 25 });
    });

    it("the leave kept ACTIVE: the outstanding debt stays (24 / 24.5), the voided credit is never expired, review is raised", () => {
      expect(replayCompDayLedger([...base(), ...reduceZero()], "2026-12-16")).toMatchObject({ spendable: 24, reviewNeeded: 1 });
      expect(computeCompDayExpiry([...base(), ...reduceZero()], "2026-12-18")).toEqual([]);
      const half = [...base(), ...reduceHalf()];
      expect(replayCompDayLedger(half, "2026-12-16").spendable).toBe(24.5);
      expect(computeCompDayExpiry(half, "2026-12-18")).toEqual([{ earnedEntryId: "E2", expiredDays: 0.5 }]);
      expect(replayCompDayLedger([...half, row("x", "expired", -0.5, "2026-12-18", { referenceId: "E2" })], "2026-12-18").spendable).toBe(24);
    });

    it("a later credit that absorbed part of the debt is refunded by the cancellation, keeping its own expiry (never E's)", () => {
      const absorbed = [
        ...base(),
        row("revE", "reversal", -1, "2026-12-15", { reversalOfId: "E" }),
        { ...row("L", "earned", 1, "2026-12-15", { expiryDate: "2027-06-01" }), createdAt: "2026-12-15T12:00:00Z" },
      ];
      expect(replayCompDayLedger(absorbed, "2026-12-18").spendable).toBe(25); // L (posted after the reversal) absorbed the debt: 25 + 0
      const cancelled = [...absorbed, ...cancel("2026-12-16")].map((x) => (x.id === "cancelR" ? { ...x, createdAt: "2026-12-16T08:00:00Z" } : x));
      const rep = replayCompDayLedger(cancelled, "2026-12-18");
      expect(rep.spendable).toBe(26);
      expect(rep.lots.find((l) => l.id === "E")?.remaining).toBe(0);
      expect(rep.lots.find((l) => l.id === "L")).toMatchObject({ remaining: 1, expiryDate: "2027-06-01" });
      expect(computeCompDayExpiry(cancelled, "2026-12-18")).toEqual([]);
    });

    it("provenance unknown (a spend placed on an already-lapsed credit): that credit is suspect and is not expired speculatively; other credits are processed normally", () => {
      const e = [
        row("a", "earned", 1, "2026-10-01", { expiryDate: "2026-12-01" }),
        row("s", "redeemed", -1, "2026-12-10"), // nothing was spendable on 10 Dec: placed on the lapsed credit, flagged
        row("d", "earned", 2, "2026-10-04", { expiryDate: "2026-12-07" }),
      ];
      const rep = replayCompDayLedger(e, "2026-12-18");
      expect(rep.reviewNeeded).toBe(1);
      expect(rep.lots.find((l) => l.id === "a")).toMatchObject({ remaining: 0, suspect: true });
      expect(computeCompDayExpiry(e, "2026-12-18")).toEqual([{ earnedEntryId: "d", expiredDays: 2 }]);
      const lapsedOnly = [row("a", "earned", 1, "2026-10-01", { expiryDate: "2026-12-01" }), row("s", "redeemed", -1, "2026-12-10"), row("a2", "earned", 1, "2026-10-02", { expiryDate: "2026-12-02" })];
      expect(computeCompDayExpiry(lapsedOnly, "2026-12-18")).toEqual([{ earnedEntryId: "a2", expiredDays: 1 }]);
    });
  });
  describe("debt chain settlement and same-instant re-issue (row 76)", () => {
    const row = (id: string, entryType: CompDayLedgerEntryLike["entryType"], days: number, createdAt: string, extra: Partial<CompDayLedgerEntryLike> = {}): CompDayLedgerEntryLike => ({
      id, entryType, days, txnDate: createdAt.slice(0, 10), expiryDate: null, createdAt: `${createdAt}T08:00:00Z`, eventDate: createdAt.slice(0, 10), ...extra,
    });
    // 25 undated; A (1 day, expires 17 Dec) earned 20 Jun; R spends A on 14 Dec; HR reduces A to zero on 15 Dec; B (1 day, expires 14 Jun 2027) earned 16 Dec (covers A's debt).
    const head = (): CompDayLedgerEntryLike[] => [
      row("open", "earned", 25, "2026-01-01"),
      row("A", "earned", 1, "2026-06-20", { expiryDate: "2026-12-17", referenceId: "reqA" }),
      row("R", "redeemed", -1, "2026-12-14", { txnDate: "2026-12-28" }),
      row("revA", "reversal", -1, "2026-12-15", { reversalOfId: "A", referenceId: "reqA" }),
      row("B", "earned", 1, "2026-12-16", { expiryDate: "2027-06-14", referenceId: "reqB" }),
    ];
    const revB = (on: string) => row("revB", "reversal", -1, on, { reversalOfId: "B", referenceId: "reqB" });
    const cancelR = (on: string) => row("cancelR", "reversal", 1, on, { reversalOfId: "R", txnDate: on });

    it("B reversed first, then R cancelled: 25 spendable, nothing expires (was 24 and a debit of 1 against the voided B)", () => {
      const e = [...head(), revB("2026-12-17"), cancelR("2026-12-18")];
      const rep = replayCompDayLedger(e, "2027-06-14");
      expect(rep).toMatchObject({ spendable: 25, lapsedUnswept: 0, reviewNeeded: 0 });
      expect(rep.lots.find((l) => l.id === "B")).toMatchObject({ remaining: 0, suspect: false });
      expect(computeCompDayExpiry(e, "2027-06-14")).toEqual([]);
    });
    it("R cancelled first, then B reversed: the same 25 / 0 (order independent)", () => {
      const e = [...head(), cancelR("2026-12-17"), revB("2026-12-18")];
      expect(replayCompDayLedger(e, "2027-06-14")).toMatchObject({ spendable: 25, lapsedUnswept: 0, reviewNeeded: 0 });
      expect(computeCompDayExpiry(e, "2027-06-14")).toEqual([]);
    });
    it("control: B is not reversed, so it is genuinely refundable: it gets the day back with ITS original expiry and expires once", () => {
      const e = [...head(), cancelR("2026-12-18")];
      expect(replayCompDayLedger(e, "2026-12-20").spendable).toBe(26);
      expect(computeCompDayExpiry(e, "2027-06-14")).toEqual([{ earnedEntryId: "B", expiredDays: 1 }]);
    });
    it("an unrelated credit is left alone", () => {
      const e = [...head(), row("C", "earned", 1, "2026-12-05", { expiryDate: "2027-09-01", referenceId: "reqC" }), revB("2026-12-17"), cancelR("2026-12-18")];
      expect(replayCompDayLedger(e, "2027-06-14").spendable).toBe(26);
      expect(computeCompDayExpiry(e, "2027-06-14")).toEqual([]);
      expect(computeCompDayExpiry(e, "2027-09-01")).toEqual([{ earnedEntryId: "C", expiredDays: 1 }]);
    });
    it("three levels deep (A, then B, then C each voided): the cancellation settles every level", () => {
      const e = [
        ...head(),
        revB("2026-12-17"),
        row("C", "earned", 1, "2026-12-18", { expiryDate: "2027-07-01", referenceId: "reqC" }),
        row("revC", "reversal", -1, "2026-12-19", { reversalOfId: "C", referenceId: "reqC" }),
        cancelR("2026-12-20"),
      ];
      expect(replayCompDayLedger(e, "2027-07-02")).toMatchObject({ spendable: 25, lapsedUnswept: 0 });
      expect(computeCompDayExpiry(e, "2027-07-02")).toEqual([]);
    });
    it("a stray positive reversal can never revive a fully reversed award", () => {
      const e = [row("open", "earned", 25, "2026-01-01"), row("B", "earned", 1, "2026-06-01", { expiryDate: "2026-12-01" }), row("revB", "reversal", -1, "2026-06-02", { reversalOfId: "B" }), row("stray", "reversal", 1, "2026-06-03", { reversalOfId: "B" })];
      expect(computeCompDayExpiry(e, "2026-12-02")).toEqual([]);
      expect(replayCompDayLedger(e, "2026-12-02")).toMatchObject({ spendable: 25, reviewNeeded: 1 });
    });

    // The reduction's reversal and re-issue are posted in ONE transaction: identical created_at. Linkage (same reference, reversal of an earned row) orders the re-issue after it.
    const half = (reissueAt: string): CompDayLedgerEntryLike[] => [
      row("open", "earned", 25, "2026-01-01"),
      row("A", "earned", 1, "2026-06-20", { expiryDate: "2026-12-17", referenceId: "reqA" }),
      row("R", "redeemed", -1, "2026-12-14", { txnDate: "2026-12-28" }),
      row("revA", "reversal", -1, "2026-12-15", { reversalOfId: "A", referenceId: "reqA" }),
      { ...row("A2", "earned", 0.5, "2026-12-15", { expiryDate: "2026-12-17", referenceId: "reqA", txnDate: "2026-06-20" }), createdAt: reissueAt },
    ];
    for (const [label, at] of [["identical instant", "2026-12-15T08:00:00Z"], ["1 ms later", "2026-12-15T08:00:00.001Z"]] as const) {
      it(`active leave, reduced to half (${label}): 24.5 and no expiry; opening 0 gives 0 and no expiry`, () => {
        const e = half(at);
        expect(replayCompDayLedger(e, "2026-12-18")).toMatchObject({ spendable: 24.5, lapsedUnswept: 0 });
        expect(computeCompDayExpiry(e, "2026-12-18")).toEqual([]);
        const noOpen = e.filter((x) => x.id !== "open");
        expect(replayCompDayLedger(noOpen, "2026-12-18")).toMatchObject({ spendable: 0, lapsedUnswept: 0 });
        expect(computeCompDayExpiry(noOpen, "2026-12-18")).toEqual([]);
      });
      it(`cancelling R afterwards (${label}): the unused half expires exactly once`, () => {
        const e = [...half(at), cancelR("2026-12-16")];
        expect(computeCompDayExpiry(e, "2026-12-18")).toEqual([{ earnedEntryId: "A2", expiredDays: 0.5 }]);
        const swept = [...e, row("x", "expired", -0.5, "2026-12-18", { referenceId: "A2" })];
        expect(computeCompDayExpiry(swept, "2026-12-19")).toEqual([]);
        expect(replayCompDayLedger(swept, "2026-12-19").spendable).toBe(25);
      });
    }
  });
});

describe("explainCompDayExpiry (read-only preview of the sweep)", () => {
  const credit = (id: string, d: number, expiry: string | null): CompDayLedgerEntryLike => ({ id, entryType: "earned", days: d, txnDate: "2026-01-01", expiryDate: expiry, createdAt: "2026-01-01T00:00:00Z" });
  it("posts exactly what computeCompDayExpiry posts, with expiry date, credit size and the partial flag", () => {
    const entries: CompDayLedgerEntryLike[] = [
      credit("e1", 5, "2026-03-01"),
      { id: "r1", entryType: "redeemed", days: -2, txnDate: "2026-02-01", expiryDate: null, createdAt: "2026-02-01T00:00:00Z" },
    ];
    const x = explainCompDayExpiry(entries, "2026-04-01");
    expect(x.postings.map((p) => ({ earnedEntryId: p.earnedEntryId, expiredDays: p.expiredDays }))).toEqual(computeCompDayExpiry(entries, "2026-04-01"));
    expect(x.postings[0]).toMatchObject({ expiredDays: 3, creditSize: 5, partial: true, expiryDate: "2026-03-01" });
  });
  it("undated credits (an undated opening, an unclassified credit) never expire and are reported as undated days", () => {
    const entries: CompDayLedgerEntryLike[] = [credit("open", 25, null), { id: "adj", entryType: "adjustment", days: 4, txnDate: "2026-01-02", expiryDate: null, createdAt: "2026-01-02T00:00:00Z" }, credit("dated", 1, "2026-02-01")];
    const x = explainCompDayExpiry(entries, "2030-01-01");
    expect(x.postings.map((p) => p.earnedEntryId)).toEqual(["dated"]);
    expect(x.undatedDays).toBe(29);
  });
  it("a lapsed credit that is not yet expired today stays out; a suspect (ambiguous) lapsed credit is listed as held, never swept", () => {
    const entries: CompDayLedgerEntryLike[] = [credit("e1", 2, "2026-03-01"), { id: "over", entryType: "redeemed", days: -5, txnDate: "2026-02-01", expiryDate: null, createdAt: "2026-02-01T00:00:00Z" }];
    expect(explainCompDayExpiry(entries, "2026-02-15").postings).toEqual([]);
    const later = explainCompDayExpiry(entries, "2026-04-01");
    expect(later.postings).toEqual([]);
    expect(later.reviewNeeded).toBeGreaterThan(0);
  });
});
