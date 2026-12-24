// CSV cells for files people open in a spreadsheet.
//
// A spreadsheet treats a cell that starts with = + - @ (or a tab / carriage return) as a formula. A name, a job title or a reason typed
// by a person can start that way, so every TEXT cell that does is prefixed with an apostrophe, which the spreadsheet shows as plain text.
// Figures the system itself produced go through csvNumber, which accepts only a real finite number (so a negative deduction stays a number).

const FORMULA_START = /^[=+\-@\t\r]/;

/** One text cell: formula characters neutralised, then quoted when it holds a comma, a quote or a line break. */
export function csvText(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One numeric cell: a finite number with a fixed number of decimals, or empty. Anything else is refused as empty, never passed through. */
export function csvNumber(value: unknown, decimals = 2): string {
  if (value === null || value === undefined || value === "") return "";
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n.toFixed(decimals) : "";
}

/** Rows of already-prepared cells, joined with CRLF as spreadsheets expect. */
export function csvDocument(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.join(",")).join("\r\n") + "\r\n";
}
