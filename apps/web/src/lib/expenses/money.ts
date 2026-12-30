// The same decimals the database uses (pbx_currency_decimals). Sums are made in the currency's smallest unit so 1.001 + 2.002 is 3.003, not 3.00.
const NONE = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);
export const currencyDecimals = (currency: string | null | undefined) => (NONE.has((currency ?? "").toUpperCase()) ? 0 : THREE.has((currency ?? "").toUpperCase()) ? 3 : 2);

export function sumMoney(currency: string, amounts: (number | string)[]): number {
  const unit = 10 ** currencyDecimals(currency);
  return amounts.reduce<number>((t, a) => t + Math.round(Number(a || 0) * unit), 0) / unit;
}
export const formatAmount = (currency: string | null | undefined, amount: number | string) =>
  Number(amount).toLocaleString("en-GB", { minimumFractionDigits: currencyDecimals(currency), maximumFractionDigits: currencyDecimals(currency) });

/** One total per currency, never added across them. */
export function totalsByCurrency(rows: { currency: string; amount: number | string }[]): string {
  const by = new Map<string, (number | string)[]>();
  for (const r of rows) if (Number(r.amount) > 0) by.set(r.currency, [...(by.get(r.currency) ?? []), r.amount]);
  return [...by].map(([c, v]) => `${c} ${formatAmount(c, sumMoney(c, v))}`).join(" · ") || "nothing";
}
