import { sumMoney } from "@/lib/expenses/money";

export type Cost = { claim_id: string; claimant: string; purpose: string | null; date: string; currency: string; amount: number; counted: number; state: "pending" | "cleared" | "in_final_expenses"; budget: string };

/** One line per cost and currency: its parts on this project are added together, and `counted` (the same on every part) is kept once. */
export function costLines(parts: Cost[]): Cost[] {
  const by = new Map<string, Cost>();
  for (const r of parts) {
    const key = `${r.claim_id}|${r.currency}`;
    const seen = by.get(key);
    by.set(key, seen ? { ...seen, amount: sumMoney(r.currency, [seen.amount, r.amount]) } : { ...r, amount: Number(r.amount), counted: Number(r.counted ?? 0) });
  }
  return [...by.values()];
}

/** Totals by state and currency; currencies are never added together. */
export function costTotals(lines: Cost[]): { state: Cost["state"]; currency: string; value: number }[] {
  const by = new Map<string, { state: Cost["state"]; currency: string; value: number }>();
  const add = (state: Cost["state"], currency: string, value: number) => {
    if (value <= 0) return;
    const key = `${state}|${currency}`;
    by.set(key, { state, currency, value: sumMoney(currency, [by.get(key)?.value ?? 0, value]) });
  };
  for (const r of lines) {
    const counted = Math.min(r.counted, r.amount);
    add("in_final_expenses", r.currency, counted);
    add(r.state, r.currency, sumMoney(r.currency, [r.amount, -counted]));
  }
  return [...by.values()];
}
