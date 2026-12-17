// Payroll totals are kept per currency: amounts in different currencies are never added together (no exchange rates exist in the system).
type Amounted = { amount: string | number; currency: string };

/** Per-currency sums in first-seen order. */
export function totalsByCurrency(lines: readonly Amounted[]): { currency: string; total: number }[] {
  const sums = new Map<string, number>();
  for (const l of lines) sums.set(l.currency, (sums.get(l.currency) ?? 0) + Number(l.amount));
  return [...sums].map(([currency, total]) => ({ currency, total }));
}

const join = (parts: { currency: string; total: number }[]) => parts.map((p) => `${p.currency} ${p.total.toFixed(2)}`).join(" + ");

/** "AED 4000.00" for one currency (as before); "AED 4000.00 + USD 250.00" when an employee has several. */
export function formatSubtotal(lines: readonly Amounted[]): string {
  return join(totalsByCurrency(lines));
}

/** Header and grand total: a bare number for a single-currency run (as before, the currency is shown on each line); labelled amounts when currencies are mixed. */
export function formatGrandTotal(lines: readonly Amounted[]): string {
  const parts = totalsByCurrency(lines);
  if (parts.length === 0) return (0).toFixed(2);
  if (parts.length === 1) return parts[0]!.total.toFixed(2);
  return join(parts);
}
