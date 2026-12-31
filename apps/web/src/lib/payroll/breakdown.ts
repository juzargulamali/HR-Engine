import { monetaryLines } from "@/app/(app)/payroll/[id]/hold-totals";

type Line = { amount: string | number; currency: string; component_code: string; pay_category?: string | null; source_reference_type?: string | null };
type Total = { currency: string; total: number };

export type CurrencyBreakdown = { currency: string; parts: { label: string; total: number }[] };

const cents = (n: number) => Math.round(n * 100);

/**
 * What each currency's net is made of, by the kind of line. Returned only when, for every currency, the lines add up to the run's own recorded total to the cent
 * (payroll_run_state); otherwise null, and only the recorded totals are shown. Currencies are never added together.
 */
export function reconciledBreakdown(lines: readonly Line[], totals: readonly Total[], labelFor: (l: Line) => string): CurrencyBreakdown[] | null {
  const sums = new Map<string, Map<string, number>>();
  for (const l of monetaryLines(lines)) {
    const by = sums.get(l.currency) ?? new Map<string, number>();
    const label = labelFor(l);
    by.set(label, (by.get(label) ?? 0) + cents(Number(l.amount)));
    sums.set(l.currency, by);
  }
  if (sums.size !== totals.length) return null;
  const out: CurrencyBreakdown[] = [];
  for (const t of totals) {
    const by = sums.get(t.currency);
    if (!by || [...by.values()].reduce((a, b) => a + b, 0) !== cents(t.total)) return null;
    out.push({ currency: t.currency, parts: [...by].map(([label, c]) => ({ label, total: c / 100 })) });
  }
  return out;
}

export const figure = (n: number) => n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
