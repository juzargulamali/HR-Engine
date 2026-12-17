import { DP_CURRENT_SECTIONS, DP_SECTION_LABELS, canEditSection, type DeliveryPlan, type DpItem, type DpSection } from "../model";
import { ENTRY_LIMITS, matchEntryName, parsePaste, validateEntryCell, type EntryField, type Named } from "../entry-rules";

/**
 * The pure planner of "Paste from a spreadsheet" in Quick add. A pasted block is read with `parsePaste`, its columns are named by the header row (when there is one) or by
 * the order the person chose, and every cell is checked with `validateEntryCell`: the SAME rules the Sheet uses, so a value refused there is refused here in the same words.
 * Each row then lands in exactly one place: a true addition, a match (the plan already has that requirement under the "same name in the same section" rule), a duplicate
 * (the same requirement again in the paste), an invalid row (a cell cannot be used) or a protected row (a section this person cannot edit, or a requirement already released).
 * Nothing here writes anything; the server runs this again on the fresh plan before it writes, and sends only the additions. No database, no React.
 */
export type PasteColumn = "description" | "qty" | "section" | "supply" | "notes" | "language" | "assignee" | "start" | "needed_by";
export const PASTE_COLUMNS: readonly PasteColumn[] = ["description", "qty", "section", "supply", "notes", "language", "assignee", "start", "needed_by"];
export const PASTE_COLUMN_LABELS: Record<PasteColumn, string> = {
  description: "Requirement", qty: "Quantity", section: "Section", supply: "Supply", notes: "Notes", language: "Language", assignee: "Assigned to", start: "Start", needed_by: "Needed by",
};
const ENTRY_FIELD: Record<Exclude<PasteColumn, "assignee">, EntryField> = { description: "description", qty: "qty", section: "section", supply: "supply", notes: "notes", language: "language", start: "start", needed_by: "needed_by" };
/** Headings people write above a copied column (compared in lower case, spaces collapsed). */
const HEADER_WORDS = new Map<string, PasteColumn>([
  ["requirement", "description"], ["requirements", "description"], ["description", "description"], ["name", "description"], ["item", "description"], ["line", "description"],
  ["quantity", "qty"], ["qty", "qty"], ["section", "section"], ["supply", "supply"], ["supply route", "supply"], ["notes", "notes"], ["note", "notes"], ["language", "language"],
  ["assigned to", "assignee"], ["assignee", "assignee"], ["owner", "assignee"], ["start", "start"], ["start date", "start"],
  ["needed by", "needed_by"], ["due", "needed_by"], ["due date", "needed_by"],
]);
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const low = (s: string) => norm(s);

export const PASTE_ADD_LIMIT = 50;

export interface PasteInput {
  text: string;
  /** The column of each position, used when there is no header row. "ignore" skips a column. */
  order: readonly (PasteColumn | "ignore")[];
  /** true = the first row is a header; false = it is data; null = decide from what the row says. */
  firstRowIsHeader: boolean | null;
  defaultSection: DpSection;
  item: Pick<DpItem, "lines"> | null;
  plan: Pick<DeliveryPlan, "can_manage" | "my_sections">;
  people: readonly Named[];
}
export type PasteStatus = "add" | "match" | "duplicate" | "invalid" | "protected";
export interface PasteIssue { column: PasteColumn | "row"; message: string }
export interface PastePayloadRow { description: string; qty?: number; assignee_id?: string; start_date?: string; needed_by?: string; notes?: string; supply_route?: string }
export interface PasteRow {
  /** The row number in the pasted block as the person sees it (the header counts). */
  row: number; label: string; status: PasteStatus; section: DpSection | null; issues: PasteIssue[];
  /** What the row will become (only an addition is ever sent). */
  payload: PastePayloadRow | null; language: "en" | "ar" | null;
  /** The existing requirement a match or protected row found. */
  matchKey: string | null;
  /** A row that stops the whole batch (an invalid cell, or a section this person cannot edit). A duplicate, a match and a released match are only skipped. */
  blocking: boolean;
}
export interface PastePlan {
  headerRow: boolean; columns: PasteColumn[]; rows: PasteRow[]; truncated: boolean;
  counts: { additions: number; matches: number; duplicates: number; invalid: number; protected: number };
  /** Rows that stop the batch, plus anything wrong with the paste as a whole (`problems`). Confirm is refused while this is above zero. */
  blocking: number; problems: string[];
  /** The additions only, grouped by section in paste order, as `proj_dp_add_lines` takes them. */
  groups: { section: DpSection; rows: PastePayloadRow[]; languages: ("en" | "ar" | null)[] }[];
}

export function planPaste(input: PasteInput): PastePlan {
  const { rows: grid, truncated } = parsePaste(input.text);
  const problems: string[] = [];
  let columns: (PasteColumn | null)[] = input.order.map((c) => (c === "ignore" ? null : c));
  let headerRow = false;
  let start = 0;
  const first = grid[0];
  if (first && input.firstRowIsHeader !== false) {
    const guessed = first.map((c) => HEADER_WORDS.get(norm(c)) ?? null);
    const filled = first.filter((c) => c.trim() !== "").length;
    const hits = guessed.filter(Boolean).length;
    const looksLikeHeader = hits >= Math.ceil(filled / 2) && guessed.includes("description");
    if (looksLikeHeader || input.firstRowIsHeader === true) {
      headerRow = true; start = 1;
      columns = guessed;
      if (!guessed.includes("description")) problems.push("The first row is marked as a header, but none of its headings is Requirement, Description or Name. Untick it to use the column order you chose.");
      first.forEach((c, i) => { if (c.trim() && !guessed[i]) problems.push(`The heading "${c.trim().slice(0, 30)}" (column ${i + 1}) is not one this paste knows, so that column is ignored.`); });
    }
  }
  if (!headerRow && !columns.includes("description")) problems.push("Choose which column holds the requirement.");
  if (grid.length === 0 || grid.length === start) problems.push("There is nothing to add: paste one requirement per row.");
  if (truncated) problems.push(`Only the first ${ENTRY_LIMITS.pasteRows} rows and ${ENTRY_LIMITS.pasteCols} columns of a paste are read. Paste a smaller block.`);
  const dupColumns = columns.filter((c, i): c is PasteColumn => !!c && columns.indexOf(c) !== i);
  if (dupColumns.length > 0) problems.push(`${PASTE_COLUMN_LABELS[dupColumns[0]!]} is chosen for two columns. Each column can be used once.`);

  const existing = new Map<string, { key: string; released: boolean }>();
  for (const l of input.item?.lines ?? []) existing.set(`${l.section}\u0001${low(l.description)}`, { key: l.key, released: !!l.released_at });
  const seen = new Map<string, number>();
  const out: PasteRow[] = [];

  for (let r = start; r < grid.length; r++) {
    const cells = grid[r]!;
    if (cells.every((c) => c.trim() === "")) continue;
    const rowNo = r + 1;
    const issues: PasteIssue[] = [];
    const get = (col: PasteColumn) => { const i = columns.indexOf(col); return i >= 0 ? cells[i] ?? "" : ""; };
    const value = (col: Exclude<PasteColumn, "assignee">) => {
      const res = validateEntryCell(ENTRY_FIELD[col], get(col));
      if (!res.ok) { issues.push({ column: col, message: res.message }); return undefined; }
      return res.value;
    };
    const description = value("description") as string | undefined;
    if (!description && !issues.some((i) => i.column === "description")) issues.push({ column: "description", message: "Name the requirement" });
    const qty = value("qty") as number | undefined;
    const sectionCell = value("section") as DpSection | undefined;
    const supply = value("supply") as string | undefined;
    const notes = value("notes") as string | undefined;
    const language = (value("language") as "en" | "ar" | undefined) ?? null;
    const start_date = value("start") as string | undefined;
    const needed_by = value("needed_by") as string | undefined;
    let assignee_id: string | undefined;
    const who = get("assignee");
    if (who.trim()) {
      const m = matchEntryName(who, input.people, "person");
      if (!m.ok) issues.push({ column: "assignee", message: m.message }); else assignee_id = m.value;
    }
    if (start_date && needed_by && needed_by < start_date) issues.push({ column: "needed_by", message: "The due date cannot be before the start date" });
    const section = sectionCell ?? input.defaultSection;
    if (!(DP_CURRENT_SECTIONS as readonly string[]).includes(section)) issues.push({ column: "section", message: `${DP_SECTION_LABELS[section]} is an earlier section: add to Hardware, Content, Apps, Engineering or Site work` });
    else if (supply && section !== "hardware") issues.push({ column: "supply", message: "Only a Hardware line has a supply route" });

    const label = description ?? (cells.find((c) => c.trim()) ?? "").trim().slice(0, 80);
    const base = { row: rowNo, label, section, language, matchKey: null as string | null };
    if (issues.length > 0) { out.push({ ...base, status: "invalid", issues, payload: null, blocking: true }); continue; }
    if (!canEditSection(input.plan, section)) {
      out.push({ ...base, status: "protected", issues: [{ column: "section", message: `You cannot add to ${DP_SECTION_LABELS[section]}: it belongs to the Project Manager or the person it was delegated to` }], payload: null, blocking: true });
      continue;
    }
    const key = `${section}\u0001${low(description!)}`;
    const earlier = seen.get(key);
    if (earlier) { out.push({ ...base, status: "duplicate", issues: [{ column: "description", message: `The same requirement as row ${earlier}. It is added once` }], payload: null, blocking: false }); continue; }
    seen.set(key, rowNo);
    const hit = existing.get(key);
    if (hit?.released) { out.push({ ...base, matchKey: hit.key, status: "protected", issues: [{ column: "description", message: `${hit.key} is already released. It is not changed from here` }], payload: null, blocking: false }); continue; }
    if (hit) { out.push({ ...base, matchKey: hit.key, status: "match", issues: [{ column: "description", message: `Already in the plan as ${hit.key}. It is left as it is` }], payload: null, blocking: false }); continue; }
    const payload: PastePayloadRow = { description: description!, ...(qty !== undefined ? { qty } : {}), ...(assignee_id ? { assignee_id } : {}), ...(start_date ? { start_date } : {}), ...(needed_by ? { needed_by } : {}), ...(notes ? { notes } : {}), ...(supply ? { supply_route: supply } : {}) };
    out.push({ ...base, status: "add", issues: [], payload, blocking: false });
  }

  const count = (s: PasteStatus) => out.filter((x) => x.status === s).length;
  const counts = { additions: count("add"), matches: count("match"), duplicates: count("duplicate"), invalid: count("invalid"), protected: count("protected") };
  if (counts.additions > PASTE_ADD_LIMIT) problems.push(`A paste adds at most ${PASTE_ADD_LIMIT} new requirements at a time (this one has ${counts.additions}). Split it and paste the rest afterwards.`);
  const groups: PastePlan["groups"] = [];
  for (const row of out) {
    if (row.status !== "add" || !row.payload || !row.section) continue;
    let g = groups.find((x) => x.section === row.section);
    if (!g) { g = { section: row.section, rows: [], languages: [] }; groups.push(g); }
    g.rows.push(row.payload); g.languages.push(row.language);
  }
  return { headerRow, columns: columns.filter((c): c is PasteColumn => !!c), rows: out, truncated, counts, blocking: out.filter((x) => x.blocking).length + problems.length, problems, groups };
}
