import { parsePaste } from "../entry-rules";
import type { DpSection } from "../model";
import { cellKey, isEditable, newRow, type SheetColumn, type SheetItem, type SheetRow } from "./sheet-model";
import { stageCell, type SheetState, type StageCell } from "./sheet-state";
import { SHEET_MAX_EDITS, type SheetAdd, type SheetEdit, type SheetField, type SheetUpdate } from "./sheet-types";

/**
 * Multi-cell operations on the Sheet, as pure functions that turn a gesture (paste, fill down) into staged cells. They only STAGE: validation is the reducer's (the one shared
 * entry rules), and nothing is saved until the person saves. A cell that is not editable is skipped and counted, never written.
 */
/** The text a cell currently shows: what is staged, or what is saved. */
export function cellText(r: SheetRow, f: SheetField, s: SheetState): string {
  const e = s.edits[cellKey(r, f)];
  return e ? (e.clear ? "" : e.raw) : r.display[f] ?? "";
}

export interface FillPlan { cells: StageCell[]; skipped: number }
/** Copy the value of the cell at `from` into the cells below it down to `to` (inclusive), in one column. The source is the staged text when there is one. */
export function planFill(rows: readonly SheetRow[], s: SheetState, field: SheetField, from: number, to: number): FillPlan {
  const src = rows[from];
  if (!src || to <= from) return { cells: [], skipped: 0 };
  const e = s.edits[cellKey(src, field)];
  const text = cellText(src, field, s), clear = !!e?.clear || (!e && text === "");
  const cells: StageCell[] = []; let skipped = 0;
  for (let i = from + 1; i <= Math.min(to, rows.length - 1); i++) {
    const r = rows[i]!;
    if (!isEditable(r, field)) { skipped += 1; continue; }
    if (clear && text === "") { cells.push(stageCell(r, field, "", true)); continue; }
    cells.push(stageCell(r, field, text));
  }
  return { cells, skipped };
}

export interface PastePlan { cells: StageCell[]; newRows: { clientKey: string; itemId: string; section: DpSection }[]; skipped: number; truncated: boolean; rowsRead: number }
/**
 * A block pasted from a spreadsheet at `anchor` (row index, column index among `columns`). Existing rows take the cells in place; rows past the last visible row become NEW rows
 * of the activation and section of the last row (or of `fallback` when the tab is empty). Read-only cells are skipped. The same parser as Excel import reads the text.
 */
export function planPaste(rows: readonly SheetRow[], columns: readonly SheetColumn[], anchor: { row: number; col: number }, text: string, o: { itemOf: (id: string) => SheetItem | undefined; fallback?: { item: SheetItem; section: DpSection } | null; newKey: () => string }): PastePlan {
  const parsed = parsePaste(text);
  const cols = columns;
  const out: PastePlan = { cells: [], newRows: [], skipped: 0, truncated: parsed.truncated, rowsRead: parsed.rows.length };
  const last = rows[rows.length - 1];
  const lastItem = last ? o.itemOf(last.itemId) : undefined;
  const base = last && lastItem ? { item: lastItem, section: last.section } : o.fallback ?? null;
  parsed.rows.forEach((cells, i) => {
    let row: SheetRow | undefined = rows[anchor.row + i];
    if (!row) {
      if (!base || !base.item.canAdd[tabFor(base.section)]) { out.skipped += cells.length; return; }
      const key = o.newKey();
      out.newRows.push({ clientKey: key, itemId: base.item.id, section: base.section });
      row = newRow(base.item, base.section, key);
    }
    cells.forEach((raw, j) => {
      const c = cols[anchor.col + j];
      if (!c || c.field === null || !isEditable(row!, c.field)) { out.skipped += 1; return; }
      out.cells.push(stageCell(row!, c.field, raw));
    });
  });
  return out;
}
const tabFor = (s: DpSection) => (s === "programming" || s === "installation" || s === "testing" ? "earlier" : s);

/** What to send for the staged edits: updates for cells, adds for new rows, in at most 200 edits; a new row that cannot be sent is named so it can be flagged. */
export interface SaveBatch { edits: SheetEdit[]; keys: string[]; incomplete: { clientKey: string; message: string }[]; more: boolean }
export function buildBatch(s: SheetState): SaveBatch {
  const edits: SheetEdit[] = [], keys: string[] = [], incomplete: SaveBatch["incomplete"] = [];
  const sendable = (e: { status: string; valid: boolean }) => e.valid && (e.status === "staged" || e.status === "failed");
  let more = false;
  const room = () => edits.length < SHEET_MAX_EDITS;
  for (const e of Object.values(s.edits)) {
    if (e.target === "new" || !sendable(e)) continue;
    if (!room()) { more = true; continue; }
    const u: SheetUpdate = { id: e.key, kind: "update", target: e.target, targetId: e.targetId, field: e.field, value: e.clear ? null : e.value, expectedVersion: e.version, ...(e.field === "language" ? { expectedValue: e.baseValue } : {}) };
    edits.push(u); keys.push(e.key);
  }
  for (const nr of Object.values(s.newRows).sort((a, b) => a.order - b.order)) {
    const cells = Object.values(s.edits).filter((e) => e.target === "new" && e.targetId === nr.clientKey);
    if (cells.length === 0 || cells.every((c) => c.status === "saved" || c.status === "saving")) continue;
    if (cells.some((c) => !c.valid)) { continue; }          // its own cell messages say what to correct
    if (cells.some((c) => c.status === "protected" || c.status === "conflict")) continue;
    const description = cells.find((c) => c.field === "description");
    if (!description) { incomplete.push({ clientKey: nr.clientKey, message: "Name the requirement before saving this new row" }); continue; }
    if (!room()) { more = true; continue; }
    const fields: SheetAdd["fields"] = {};
    for (const c of cells) fields[c.field] = c.value;
    edits.push({ kind: "add", itemId: nr.itemId, section: nr.section, fields, clientKey: nr.clientKey });
    for (const c of cells) keys.push(c.key);
  }
  return { edits, keys, incomplete, more };
}
