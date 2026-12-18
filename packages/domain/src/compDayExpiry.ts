/**
 * Pure simulation of the comp-day expiry sweep (docs/05-automation-rules.md
 * §5.1) — given an employee's full comp_day_ledger history, works out which
 * "earned" amounts have not yet been consumed by the time they expire.
 *
 * FIFO order is by expiry_date first (soonest-expiring earned entries are
 * consumed first), then by when they were earned. Redemptions/negative
 * adjustments are treated as one pool of consumption applied against that
 * FIFO order — the ledger doesn't track which specific earned entry a
 * redemption came from (docs/02-database-schema.md §2.5 explains why: a
 * running SUM is all balance math needs, and FIFO only matters for expiry,
 * which is exactly this function).
 */
export interface CompDayLedgerEntryLike {
  id: string;
  entryType: "earned" | "redeemed" | "expired" | "adjustment" | "reversal";
  days: number; // signed: earned positive, redeemed/expired negative
  txnDate: string;
  expiryDate: string | null;
}

export interface CompDayExpiryPosting {
  earnedEntryId: string;
  expiredDays: number;
}

export function computeCompDayExpiry(entries: readonly CompDayLedgerEntryLike[], asOf: string): CompDayExpiryPosting[] {
  const earnedEntries = entries
    .filter((e) => e.entryType === "earned")
    .slice()
    .sort((a, b) => {
      const expiryA = a.expiryDate ?? "9999-12-31";
      const expiryB = b.expiryDate ?? "9999-12-31";
      if (expiryA !== expiryB) return expiryA < expiryB ? -1 : 1;
      return a.txnDate < b.txnDate ? -1 : a.txnDate > b.txnDate ? 1 : 0;
    });

  // Consumption = every negative non-earned row (redeemed, expired, negative
  // adjustment), NET of positive 'reversal' rows: a reversal returns days a
  // redemption consumed (cancel before start), so it must give those days
  // back to the pool. The restored day then sits on the same earned entry
  // the redemption drew from and keeps that entry's ORIGINAL expiry (it is
  // swept when that expiry passes; it never becomes a non-expiring day).
  // Positive 'adjustment' rows are not netted (they are not a restoration).
  const consumed = entries.filter((e) => e.entryType !== "earned").reduce((sum, e) => sum + Math.max(0, -e.days), 0);
  const restored = entries.filter((e) => e.entryType === "reversal").reduce((sum, e) => sum + Math.max(0, e.days), 0);
  let consumptionPool = Math.max(0, consumed - restored);

  const postings: CompDayExpiryPosting[] = [];

  for (const entry of earnedEntries) {
    let remaining = entry.days;
    if (consumptionPool > 0) {
      const consumed = Math.min(consumptionPool, remaining);
      remaining -= consumed;
      consumptionPool -= consumed;
    }
    if (remaining > 0 && entry.expiryDate !== null && entry.expiryDate <= asOf) {
      postings.push({ earnedEntryId: entry.id, expiredDays: remaining });
    }
  }

  return postings;
}
