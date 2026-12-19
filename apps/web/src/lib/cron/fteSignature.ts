import { createHash } from "node:crypto";

/**
 * FTE signature (QA PR #131, D3): the TypeScript twin of the SQL function `lbc_fte_signature(employee)`:
 *   md5(coalesce(string_agg(start_date::text || ':' || to_char(fte_fraction, 'FM0.0000'), '|' order by start_date, id), ''))
 * over the employee's `employment_contracts`. The posting function recomputes it under the employee's lock and refuses the row as STALE when it differs, so a post can never
 * use FTE evidence that changed after the plan was read. An employee with no contract rows hashes the empty string. `start_date` is the ISO `YYYY-MM-DD` text PostgREST returns
 * for a date column; `fte_fraction` is numeric(4,3), so four decimals are exact. Order: start_date, then id (uuid order equals lowercase-hex text order, which is what the
 * comparison below uses for ties).
 */
export interface FteSignatureRow {
  id: string;
  start_date: string;
  fte_fraction: number | string;
}

export function fteSignature(rows: readonly FteSignatureRow[]): string {
  const ordered = [...rows].sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : a.id.toLowerCase() < b.id.toLowerCase() ? -1 : a.id.toLowerCase() > b.id.toLowerCase() ? 1 : 0));
  const text = ordered.map((r) => `${r.start_date}:${Number(r.fte_fraction).toFixed(4)}`).join("|");
  return createHash("md5").update(text).digest("hex");
}
