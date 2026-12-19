/**
 * Recovery Leave (comp-day) credit replay: ONE shared rule for what is spendable, what has lapsed and what the expiry sweep posts. The SQL twin is
 * comp_day_replay() (supabase/migrations/20270123000400_recovery_spendable_agreement.sql, replaced by 20270123000700_recovery_reduction_cancellation_settlement.sql, then by 20270123000800_recovery_debt_chain_settlement.sql); packages/rls-tests/test/recovery_spendable_agreement.rls.test.ts runs
 * the same fixtures through both and requires identical answers.
 *
 * The rule (deterministic, append-only history is never rewritten):
 *  - Credits ("lots") are the earned rows (an expiry_date, or none for an undated opening) and any positive manual adjustment (never expires).
 *  - Events replay in the order they were POSTED: created_at, then credits before spends on a tie, then txn_date, then id.
 *  - A spend (redeemed row, or a negative adjustment) is decided on its own posting date in the employee's country time zone (eventDate), NOT on the leave
 *    start date stored as txn_date. It consumes FIFO from the credits that already existed and were still unexpired on that date: earliest expiry first, then
 *    earliest txn_date, then id. A credit with expiry_date <= the decision date is expired (same boundary as the sweep).
 *  - A positive reversal that points (reversal_of_id) at a spend returns the days to the credit(s) that spend consumed, in the order it consumed them, never more
 *    than the spend consumed. The restored days keep that credit's ORIGINAL expiry: if it has passed they are lapsed at once (spendable 0) and the sweep posts them.
 *  - A swept 'expired' row that references a credit reduces that credit; a negative reversal that points at a credit (a voided credit) reduces that credit.
 *    If the voided credit's days were already SPENT, the shortfall is a DEBT tied to that credit (not a debt on the pool): the credit stays voided. A later positive
 *    reversal of that spend (the redemption was cancelled) first PAYS that debt (and refunds any later credit that absorbed part of it); only what is left over, if any,
 *    returns to the credit with its original expiry. So a cancelled, reduced redemption is settled exactly once: a voided award is never revived and never expired again.
 *  - Row 76 (debt chain): returned days are settled through the whole chain. They pay the debt tied to the credit the cancelled spend consumed, then each credit that absorbed part of it; an
 *    absorbing credit that HR has itself reversed settles ITS OWN debt first (never revived, never expired), and only a true surplus returns to a credit with its original expiry. A credit
 *    reversed in full that still holds days is held for review. The reduction's voiding reversal and its re-issued remainder share one created_at: by linkage (same reference, a reversal of an
 *    earned row) the re-issue is ordered after the reversal, so the result never depends on same-instant row order.
 *  - Spendable(asOf) = remaining days of credits with no expiry or expiry_date > asOf. Lapsed-unswept(asOf) = remaining days of credits with expiry_date <= asOf;
 *    the sweep posts exactly that, per credit.
 *  - A credit that holds ambiguously placed days (an overspend, or days absorbed by an untraceable debt) is SUSPECT: the sweep posts nothing for it (no speculative write),
 *    the rest of the history is processed normally. Suspect credits are excluded from lapsedUnswept.
 *  - History that cannot be attributed exactly (a spend that exceeded what was spendable when it was decided, a reversal with no determinable original, an
 *    unlinked expiry row) is NEVER guessed: it is allocated conservatively (earliest credits first, never creating days) and counted in reviewNeeded.
 */
export interface CompDayLedgerEntryLike {
  id: string;
  entryType: "earned" | "redeemed" | "expired" | "adjustment" | "reversal";
  days: number; // signed: earned positive, redeemed/expired negative
  txnDate: string;
  expiryDate: string | null;
  /** Posting instant (created_at). Optional only for old callers: without it rows order by txnDate. */
  createdAt?: string | null;
  /** Local calendar date of the posting in the employee's country time zone (the decision/consumption date). Default: txnDate. */
  eventDate?: string | null;
  /** For 'expired' rows: the earned row the sweep expired (comp_day_ledger.reference_id). */
  referenceId?: string | null;
  /** The row this one reverses (comp_day_ledger.reversal_of_id). */
  reversalOfId?: string | null;
}

export interface CompDayExpiryPosting {
  earnedEntryId: string;
  expiredDays: number;
}

export interface CompDayLot {
  id: string;
  size: number;
  remaining: number;
  expiryDate: string | null;
  /** Holds days whose placement could not be determined exactly: reported for HR review, never expired speculatively. */
  suspect: boolean;
}

export interface CompDayReplay {
  spendable: number;
  lapsedUnswept: number;
  /** Count of ledger rows whose allocation could not be determined exactly (surfaced for HR review, never guessed). */
  reviewNeeded: number;
  lots: CompDayLot[];
}

const NO_EXPIRY = "9999-12-31";
const cents = (n: number) => Math.round(n * 100);
const days = (c: number) => c / 100;

interface Lot {
  id: string;
  size: number;
  rem: number;
  expiry: string | null;
  txn: string;
  suspect: boolean;
  /** Cents of this credit that HR has reversed (voided) through linked negative reversals. A fully reversed award can never hold days that expire. */
  reversed: number;
}

/** An unpaid shortfall: `lot` is the voided credit whose spent days were reversed (null = untraceable). `paidBy` records later credits that absorbed part of it. */
interface Debt {
  lot: Lot | null;
  open: number;
  paidBy: { lot: Lot; amount: number }[];
}

function isLotRow(e: CompDayLedgerEntryLike): boolean {
  return e.entryType === "earned" || (e.entryType === "adjustment" && e.days > 0);
}

function postedAt(e: CompDayLedgerEntryLike): number {
  return Date.parse(e.createdAt ?? `${e.txnDate}T00:00:00Z`);
}

export function replayCompDayLedger(entries: readonly CompDayLedgerEntryLike[], asOf: string): CompDayReplay {
  // A reduction posts its voiding reversal and the re-issued remainder in ONE transaction (identical created_at). The re-issue is the replacement of the reversed award, so at the same
  // instant it must come AFTER the reversal that voids its predecessor: found by linkage (same reference_id as a negative reversal of an earned row), never by random id order.
  const voidedAt = new Map<string, Set<string>>();
  for (const e of entries) {
    if (e.entryType === "reversal" && e.days < 0 && e.reversalOfId && e.referenceId) {
      const k = `${e.referenceId}|${postedAt(e)}`;
      (voidedAt.get(k) ?? voidedAt.set(k, new Set()).get(k)!).add(e.reversalOfId);
    }
  }
  const isReissue = (e: CompDayLedgerEntryLike) => {
    if (e.entryType !== "earned" || !e.referenceId) return false;
    const ids = voidedAt.get(`${e.referenceId}|${postedAt(e)}`);
    return !!ids && [...ids].some((x) => x !== e.id);
  };
  const rank = (e: CompDayLedgerEntryLike) => (isReissue(e) ? 2 : isLotRow(e) ? 0 : 1);
  const ordered = entries
    .filter((e) => e.entryType === "earned" || e.days !== 0)
    .slice()
    .sort((a, b) => {
      const ta = postedAt(a);
      const tb = postedAt(b);
      if (ta !== tb) return ta - tb;
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (a.txnDate !== b.txnDate) return a.txnDate < b.txnDate ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  const lots: Lot[] = [];
  const lotById = new Map<string, Lot>();
  const alloc = new Map<string, { lot: Lot; left: number }[]>(); // per spend: what it consumed and has not yet had returned
  const debts: Debt[] = [];
  const openDebt = () => debts.reduce((a, d) => a + d.open, 0);
  let review = 0;

  const lotOrder = (a: Lot, b: Lot) => {
    const ea = a.expiry ?? NO_EXPIRY;
    const eb = b.expiry ?? NO_EXPIRY;
    if (ea !== eb) return ea < eb ? -1 : 1;
    if (a.txn !== b.txn) return a.txn < b.txn ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
  const take = (need: number, eligible: (l: Lot) => boolean, into: { lot: Lot; left: number }[]) => {
    for (const lot of lots.slice().sort(lotOrder)) {
      if (need <= 0) break;
      if (lot.rem <= 0 || !eligible(lot)) continue;
      const t = Math.min(need, lot.rem);
      lot.rem -= t;
      need -= t;
      into.push({ lot, left: t });
    }
    return need;
  };

  // Days returned for `lot0` (a cancelled spend). They first PAY the debt tied to that credit (it was voided after the spend); what remains of that debt's payers is refunded to each
  // payer, and a payer that was itself voided settles ITS OWN debt first, and so on down the chain. Only a true surplus returns to a credit, with its original expiry.
  const refund = (lot0: Lot, amount: number) => {
    const queue: { lot: Lot; t: number }[] = [{ lot: lot0, t: amount }];
    while (queue.length > 0) {
      const q = queue.shift()!;
      let t = q.t;
      for (const d of debts) {
        if (t <= 0) break;
        if (d.lot !== q.lot) continue;
        const own = Math.min(t, d.open);
        d.open -= own;
        t -= own;
        for (const pb of d.paidBy) {
          if (t <= 0) break;
          const back = Math.min(t, pb.amount);
          if (back <= 0) continue;
          pb.amount -= back;
          t -= back;
          queue.push({ lot: pb.lot, t: back });
        }
      }
      q.lot.rem += t;
    }
  };

  for (const e of ordered) {
    const c = cents(e.days);
    const eventDate = e.eventDate ?? e.txnDate;
    if (isLotRow(e)) {
      const lot: Lot = { id: e.id, size: c, rem: c, expiry: e.entryType === "earned" ? e.expiryDate : null, txn: e.txnDate, suspect: false, reversed: 0 };
      for (const d of debts) {
        if (lot.rem <= 0) break;
        if (d.open <= 0) continue;
        const t = Math.min(d.open, lot.rem);
        lot.rem -= t;
        d.open -= t;
        d.paidBy.push({ lot, amount: t });
        if (d.lot === null) {
          lot.suspect = true; // absorbed an untraceable debt: not expired speculatively
          review += 1;
        }
      }
      lots.push(lot);
      lotById.set(lot.id, lot);
      continue;
    }
    if (e.entryType === "earned") continue;
    if (e.entryType === "reversal" && c > 0) {
      const original = e.reversalOfId ? alloc.get(e.reversalOfId) : undefined;
      if (!original) {
        review += 1; // no determinable original spend: never invent a credit
        continue;
      }
      let give = c;
      for (const a of original) {
        if (give <= 0) break;
        const t = Math.min(give, a.left);
        a.left -= t;
        give -= t;
        refund(a.lot, t);
      }
      if (give > 0) review += 1;
      continue;
    }
    if (c >= 0) {
      review += 1; // a positive row of a kind that has no replay meaning (e.g. positive 'expired'): ignored, never guessed
      continue;
    }
    const out = -c;
    if (e.entryType === "expired" || e.entryType === "reversal") {
      const target = (e.entryType === "expired" ? e.referenceId : e.reversalOfId) ?? null;
      const lot = target ? lotById.get(target) : undefined;
      if (lot) {
        const t = Math.min(out, lot.rem);
        lot.rem -= t;
        if (e.entryType === "reversal") lot.reversed += out;
        if (t < out) {
          debts.push({ lot, open: out - t, paidBy: [] }); // the credit's days were already spent: a debt tied to this voided credit (counted for review only while unsettled)
        }
        continue;
      }
    }
    // A spend (redeemed / negative adjustment) or an unlinked expiry/reversal outflow.
    const mine: { lot: Lot; left: number }[] = [];
    let need = out;
    if (e.entryType === "expired") {
      need = take(need, (l) => l.expiry !== null && l.expiry <= eventDate, mine); // an unlinked sweep row consumes lapsed credits first
    } else {
      need = take(need, (l) => l.expiry === null || l.expiry > eventDate, mine);
    }
    if (need > 0) {
      review += 1; // exceeded what was spendable on its decision date: place it on the earliest remaining credits, flagged
      const flagged: { lot: Lot; left: number }[] = [];
      need = take(need, () => true, flagged);
      for (const f of flagged) f.lot.suspect = true;
      mine.push(...flagged);
    }
    if (need > 0) debts.push({ lot: null, open: need, paidBy: [] });
    alloc.set(e.id, mine);
  }

  for (const d of debts) if (d.lot !== null && (d.open > 0 || d.paidBy.some((x) => x.amount > 0))) review += 1;
  // Belt and braces: an award HR has reversed in full can never hold days that expire. Should any remain, the credit is held for review, never swept.
  for (const l of lots) {
    if (l.reversed >= l.size && l.size > 0 && l.rem > 0) {
      l.suspect = true;
      review += 1;
    }
  }
  const out: CompDayLot[] = lots.slice().sort(lotOrder).map((l) => ({ id: l.id, size: days(l.size), remaining: days(l.rem), expiryDate: l.expiry, suspect: l.suspect }));
  let spendable = 0;
  let lapsed = 0;
  for (const l of lots) {
    if (l.expiry !== null && l.expiry <= asOf) {
      if (!l.suspect) lapsed += l.rem;
    } else spendable += l.rem;
  }
  return { spendable: days(Math.max(0, spendable - openDebt())), lapsedUnswept: days(lapsed), reviewNeeded: review, lots: out };
}

/** What the expiry sweep must post today: every credit whose original expiry has passed and that still holds days (including days restored by a cancellation). */
export function computeCompDayExpiry(entries: readonly CompDayLedgerEntryLike[], asOf: string): CompDayExpiryPosting[] {
  return replayCompDayLedger(entries, asOf)
    .lots.filter((l) => l.expiryDate !== null && l.expiryDate <= asOf && l.remaining > 0 && !l.suspect)
    .map((l) => ({ earnedEntryId: l.id, expiredDays: l.remaining }));
}

export interface CompDayExpiryPlanItem extends CompDayExpiryPosting {
  expiryDate: string;
  /** Original size of the credit (before any spend, reduction or earlier expiry). */
  creditSize: number;
  /** True when only part of the credit lapses (the rest was already spent, reduced or swept). */
  partial: boolean;
}

export interface CompDayExpiryExplanation {
  /** Exactly what computeCompDayExpiry posts, with the context a read-only preview shows. */
  postings: CompDayExpiryPlanItem[];
  /** Credits that are past their expiry but hold ambiguously placed days: NOT swept, reported for HR review. */
  heldCredits: { id: string; remaining: number; expiryDate: string }[];
  /** Days in credits with no expiry date (an undated opening, an unclassified credit): these never expire here. */
  undatedDays: number;
  reviewNeeded: number;
}

/** The expiry sweep's postings plus what it deliberately does NOT touch, for the read-only preview. The postings are the same rows computeCompDayExpiry returns. */
export function explainCompDayExpiry(entries: readonly CompDayLedgerEntryLike[], asOf: string): CompDayExpiryExplanation {
  const replay = replayCompDayLedger(entries, asOf);
  const lapsed = replay.lots.filter((l) => l.expiryDate !== null && l.expiryDate <= asOf && l.remaining > 0);
  return {
    postings: lapsed.filter((l) => !l.suspect).map((l) => ({ earnedEntryId: l.id, expiredDays: l.remaining, expiryDate: l.expiryDate!, creditSize: l.size, partial: l.remaining < l.size })),
    heldCredits: lapsed.filter((l) => l.suspect).map((l) => ({ id: l.id, remaining: l.remaining, expiryDate: l.expiryDate! })),
    undatedDays: days(replay.lots.reduce((a, l) => (l.expiryDate === null ? a + cents(l.remaining) : a), 0)),
    reviewNeeded: replay.reviewNeeded,
  };
}
