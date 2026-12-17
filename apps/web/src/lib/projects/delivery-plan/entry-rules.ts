import { DP_SECTIONS, DP_SECTION_LABELS, DP_SECTION_SHEET_NAMES, SUPPLY_ROUTES, SUPPLY_ROUTE_LABELS, type DpSection, type SupplyRoute } from "./model";

/**
 * The ONE set of cell rules for fast entry: the Sheet view, a tabular paste and the Excel import all validate a requirement's cells here, so a value that is refused in one is
 * refused in the others with the same words. Pure: no database, no React. The database repeats every limit (proj_dp_save_line, proj_dp_add_lines); this layer only says so early.
 * A blank cell means "leave as it is" (`{ ok: true, value: undefined }`); nothing here ever clears a value. Clearing is a separate, explicit action.
 */
export const ENTRY_LIMITS = { zone: 120, title: 200, description: 300, notes: 2000, qtyMax: 1_000_000, pasteRows: 200, pasteCols: 16 } as const;

export type EntryField = "zone" | "title" | "section" | "description" | "qty" | "supply" | "assignee" | "start" | "needed_by" | "notes" | "language";
export const ENTRY_FIELD_LABELS: Record<EntryField, string> = {
  zone: "Zone", title: "Activation", section: "Section", description: "Requirement", qty: "Quantity", supply: "Supply", assignee: "Assigned to", start: "Start", needed_by: "Needed by", notes: "Notes", language: "Language",
};
export type CellResult<T = string | number | null | undefined> = { ok: true; value: T } | { ok: false; message: string };
export interface Named { id: string; name: string }

const words = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const bad = (message: string): CellResult<never> => ({ ok: false, message });

/** ISO (2027-06-01) or day first (1/6/2027, 01-06-2027), the way the team writes it. A real calendar date only. */
export function parseEntryDate(raw: string): CellResult<string | undefined> {
  const s = raw.trim();
  if (s === "") return { ok: true, value: undefined };
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s), dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (iso) { y = +iso[1]!; m = +iso[2]!; d = +iso[3]!; } else if (dmy) { d = +dmy[1]!; m = +dmy[2]!; y = +dmy[3]!; } else return bad(`"${s.slice(0, 30)}" is not a date. Use 2027-06-01 or 1/6/2027`);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return bad(`"${s.slice(0, 30)}" is not a real date`);
  if (y < 2000 || y > 2100) return bad("Check the year of that date");
  return { ok: true, value: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
}

export function parseEntryQty(raw: string): CellResult<number | undefined> {
  const s = raw.trim().replace(/,/g, "");
  if (s === "") return { ok: true, value: undefined };
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return bad(`"${raw.trim().slice(0, 20)}" is not a quantity`);
  const n = Number(s);
  if (n <= 0) return bad("The quantity must be more than zero");
  if (n > ENTRY_LIMITS.qtyMax) return bad("That quantity is too large");
  return { ok: true, value: n };
}

const SECTION_WORDS = new Map<string, DpSection>(DP_SECTIONS.flatMap((s) => [[s, s], [words(DP_SECTION_SHEET_NAMES[s]), s], [words(DP_SECTION_LABELS[s]), s]] as [string, DpSection][]).concat([["engineering & integration", "engineering"], ["site", "site"], ["fabrication", "hardware"]]));
export function parseEntrySection(raw: string): CellResult<DpSection | undefined> {
  const s = words(raw);
  if (s === "") return { ok: true, value: undefined };
  const v = SECTION_WORDS.get(s);
  return v ? { ok: true, value: v } : bad(`"${raw.trim().slice(0, 30)}" is not a section. Use Hardware, Content, Apps, Engineering or Site work`);
}

const SUPPLY_WORDS = new Map<string, SupplyRoute>(SUPPLY_ROUTES.flatMap((r) => [[r, r], [words(SUPPLY_ROUTE_LABELS[r]), r]] as [string, SupplyRoute][]).concat([["stock", "inventory"], ["purchase", "buy"], ["rental", "rent"], ["client", "client"], ["client supplied", "client"]]));
export function parseEntrySupply(raw: string): CellResult<SupplyRoute | undefined> {
  const s = words(raw);
  if (s === "") return { ok: true, value: undefined };
  const v = SUPPLY_WORDS.get(s);
  return v ? { ok: true, value: v } : bad(`"${raw.trim().slice(0, 30)}" is not a supply route. Use From stock, Buy, Rent or Client supplied`);
}

export function parseEntryLanguage(raw: string): CellResult<"en" | "ar" | undefined> {
  const s = words(raw);
  if (s === "") return { ok: true, value: undefined };
  if (["en", "english", "eng"].includes(s)) return { ok: true, value: "en" };
  if (["ar", "arabic", "عربي", "العربية"].includes(s)) return { ok: true, value: "ar" };
  return bad(`"${raw.trim().slice(0, 20)}" is not a language. Use English or Arabic`);
}

/** A person or stock item typed by name: exactly one match is a match; none or several is a refusal that names the reason (never a guess). */
export function matchEntryName(raw: string, candidates: readonly Named[], what: string): CellResult<string | undefined> {
  const s = words(raw);
  if (s === "") return { ok: true, value: undefined };
  const exact = candidates.filter((c) => words(c.name) === s);
  if (exact.length === 1) return { ok: true, value: exact[0]!.id };
  if (exact.length > 1) return bad(`More than one ${what} is called "${raw.trim().slice(0, 40)}". Pick one from the list`);
  const partial = candidates.filter((c) => words(c.name).includes(s));
  if (partial.length === 1 && s.length >= 3) return { ok: true, value: partial[0]!.id };
  return bad(partial.length > 1 ? `"${raw.trim().slice(0, 40)}" fits more than one ${what}. Type the full name` : `No ${what} called "${raw.trim().slice(0, 40)}"`);
}

const text = (max: number, label: string) => (raw: string): CellResult<string | undefined> => {
  const s = raw.replace(/\r\n?/g, "\n").trim();
  return s === "" ? { ok: true, value: undefined } : s.length > max ? bad(`${label} is too long (${max} characters at most)`) : { ok: true, value: s };
};
const TEXT_RULES = { zone: text(ENTRY_LIMITS.zone, "The zone"), title: text(ENTRY_LIMITS.title, "The activation name"), description: text(ENTRY_LIMITS.description, "The requirement"), notes: text(ENTRY_LIMITS.notes, "The note") } as const;

export interface EntryContext { people: readonly Named[]; stock?: readonly Named[] | null }
/** One cell of one field. `assignee` resolves to a user id; everything else to the value the save takes. */
export function validateEntryCell(field: EntryField, raw: string, ctx: EntryContext = { people: [] }): CellResult {
  switch (field) {
    case "zone": case "title": case "description": case "notes": return TEXT_RULES[field](raw);
    case "qty": return parseEntryQty(raw);
    case "start": case "needed_by": return parseEntryDate(raw);
    case "section": return parseEntrySection(raw);
    case "supply": return parseEntrySupply(raw);
    case "language": return parseEntryLanguage(raw);
    case "assignee": return matchEntryName(raw, ctx.people, "person");
  }
}

/** The text of a pasted block (from a spreadsheet: tabs between cells, newlines between rows, double quotes around a cell with a tab or newline in it) as rows of cells. Bounded. */
export function parsePaste(input: string): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  const s = input.replace(/\r\n?/g, "\n");
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"' && cell === "") q = true;
    else if (c === "\t") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  while (rows.length > 0 && rows[rows.length - 1]!.every((x) => x.trim() === "")) rows.pop();
  const truncated = rows.length > ENTRY_LIMITS.pasteRows || rows.some((r) => r.length > ENTRY_LIMITS.pasteCols);
  return { rows: rows.slice(0, ENTRY_LIMITS.pasteRows).map((r) => r.slice(0, ENTRY_LIMITS.pasteCols)), truncated };
}
