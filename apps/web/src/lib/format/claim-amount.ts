/** A claim's stored amount (a decimal string) shown with thousands separators and two decimals; text that is not a number is shown unchanged. */
export function claimAmount(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(value);
}
