import type { DpSection } from "../model";
import { cellKey, isClearable, resolveCell, sameValue, SHEET_FIELD_LABELS, type SheetContext, type SheetRow } from "./sheet-model";
import type { SheetField, SheetResult, SheetValue } from "./sheet-types";

/**
 * The Sheet's STAGED edits: what the person has typed and not yet saved, with one status per cell, an undo and a redo of staged edits, and the answer of each save applied
 * back cell by cell. A pure reducer (no React, no network). Nothing here is ever dropped because a save failed: an edit leaves the state only when it is saved, discarded, or
 * resolved ("Use theirs"). Blank input means "leave as it is" and removes the staged edit; emptying a cell takes an explicit Clear (`clear: true`).
 */
export type CellStatus = "staged" | "saving" | "saved" | "failed" | "conflict" | "protected";
export const STATUS_LABELS: Record<CellStatus, string> = { staged: "Not saved yet", saving: "Saving", saved: "Saved", failed: "Not saved", conflict: "Changed by someone else", protected: "Protected" };

export interface CellEdit {
  key: string; rowId: string; field: SheetField; target: "item" | "line" | "new"; targetId: string;
  /** The version of the row when this was staged (kept until a conflict is resolved, so a stale edit can never overwrite silently). */
  version: number;
  raw: string; value: SheetValue; clear: boolean;
  /** false = the typed text was refused (see `message`); it is kept for correction and never sent. */
  valid: boolean;
  baseValue: SheetValue; baseDisplay: string;
  status: CellStatus; message: string | null;
  theirs: { value: SheetValue; label: string } | null; theirsVersion: number | null; savedVersion: number | null;
}
export interface NewRowInfo { clientKey: string; itemId: string; section: DpSection; order: number; savedLineId: string | null }
interface Snap { edits: Record<string, CellEdit>; newRows: Record<string, NewRowInfo> }
/** A row that WAS saved but needs a fix (its language was not set). It outlives the refresh that removes the new row, until the person dismisses it. */
export interface SheetNotice { lineId: string; message: string }
export interface SheetState extends Snap { undo: Snap[]; redo: Snap[]; seq: number; notices: SheetNotice[] }
export const initialSheetState: SheetState = { edits: {}, newRows: {}, undo: [], redo: [], seq: 0, notices: [] };
const HISTORY = 100;

/** One cell to stage. The caller (the grid, a paste, a fill, the phone editor) builds it from a row, so the base value and version are the ones the person saw. */
export interface StageCell { key: string; rowId: string; field: SheetField; target: CellEdit["target"]; targetId: string; version: number; baseValue: SheetValue; baseDisplay: string; raw: string; clear?: boolean }
export function stageCell(r: SheetRow, field: SheetField, raw: string, clear = false): StageCell {
  const item = field === "zone" || field === "title";
  return {
    key: cellKey(r, field), rowId: r.rowId, field, target: item ? "item" : r.lineId ? "line" : "new", targetId: item ? r.itemId : r.lineId ?? r.clientKey ?? "",
    version: item ? r.itemVersion : r.lineVersion, baseValue: r.values[field] ?? null, baseDisplay: r.display[field] ?? "", raw, clear,
  };
}

export type SheetAction =
  | { type: "stage"; cells: StageCell[]; ctx: SheetContext; rows?: { clientKey: string; itemId: string; section: DpSection }[] }
  | { type: "add-row"; clientKey: string; itemId: string; section: DpSection }
  | { type: "discard"; keys: string[] } | { type: "discard-all" }
  | { type: "undo" } | { type: "redo" }
  | { type: "saving"; keys: string[] }
  | { type: "results"; results: SheetResult[]; failure?: string }
  | { type: "dismiss-notice"; lineId: string }
  | { type: "problem"; clientKey: string; message: string }
  | { type: "resolve"; key: string; choice: "mine" | "theirs" }
  | { type: "rebase"; rows: readonly SheetRow[] };

const snap = (s: SheetState): Snap => ({ edits: s.edits, newRows: s.newRows });
const push = (s: SheetState, next: Snap): SheetState => ({ ...s, ...next, undo: [...s.undo, snap(s)].slice(-HISTORY), redo: [] });

const keyOf = (c: Pick<StageCell, "target" | "targetId" | "field">) => `${c.target === "item" ? "i" : c.target === "line" ? "l" : "n"}:${c.targetId}|${c.field}`;

/** One staged cell from its typed text, through the ONE shared entry rules. */
function makeEdit(c: StageCell, ctx: SheetContext): CellEdit | null {
  const base = { key: c.key || keyOf(c), rowId: c.rowId, field: c.field, target: c.target, targetId: c.targetId, version: c.version, baseValue: c.baseValue, baseDisplay: c.baseDisplay, status: "staged" as CellStatus, theirs: null, theirsVersion: null, savedVersion: null };
  if (c.clear) {
    if (!isClearable(c.field)) return { ...base, raw: "", value: null, clear: true, valid: false, status: "failed", message: `${SHEET_FIELD_LABELS[c.field]} cannot be emptied` };
    return sameValue(c.baseValue, null) ? null : { ...base, raw: "", value: null, clear: true, valid: true, message: null };
  }
  if (c.raw.trim() === "") return null;                                 // blank = leave as it is
  const r = resolveCell(c.field, c.raw, ctx);
  if (!r.ok) return { ...base, raw: c.raw, value: null, clear: false, valid: false, status: "failed", message: r.message };
  if (r.value === undefined) return null;
  if (c.target !== "new" && sameValue(r.value, c.baseValue)) return null;  // typed what is already there
  return { ...base, raw: c.raw, value: r.value, clear: false, valid: true, message: null };
}

const dropped = (edits: Record<string, CellEdit>, keys: string[]) => { const e = { ...edits }; for (const k of keys) delete e[k]; return e; };
const same = (a: CellEdit | undefined, b: CellEdit | null): boolean => (!a && !b) || (!!a && !!b && a.raw === b.raw && a.clear === b.clear && a.valid === b.valid && a.version === b.version);

export function sheetReducer(s: SheetState, a: SheetAction): SheetState {
  switch (a.type) {
    case "add-row": {
      if (s.newRows[a.clientKey]) return s;
      return push(s, { edits: s.edits, newRows: { ...s.newRows, [a.clientKey]: { clientKey: a.clientKey, itemId: a.itemId, section: a.section, order: s.seq, savedLineId: null } } });
    }
    case "stage": {
      const edits = { ...s.edits }, newRows = { ...s.newRows };
      let changed = false, seq = s.seq;
      for (const nr of a.rows ?? []) if (!newRows[nr.clientKey]) { newRows[nr.clientKey] = { ...nr, order: seq++, savedLineId: null }; changed = true; }
      for (const c of a.cells) {
        const prev = edits[c.key], next = makeEdit(c, a.ctx);
        if (prev?.status === "saving") continue;                        // a cell being saved is not touched until the answer comes back
        if (same(prev, next)) continue;
        if (next) edits[c.key] = next; else delete edits[c.key];
        changed = true;
      }
      return changed ? { ...push(s, { edits, newRows }), seq } : s;
    }
    case "dismiss-notice": return s.notices.some((n) => n.lineId === a.lineId) ? { ...s, notices: s.notices.filter((n) => n.lineId !== a.lineId) } : s;
    case "discard": {
      const keys = a.keys.filter((k) => s.edits[k] && s.edits[k]!.status !== "saving");
      return keys.length === 0 ? s : push(s, { edits: dropped(s.edits, keys), newRows: s.newRows });
    }
    case "discard-all": {
      const keep = Object.fromEntries(Object.entries(s.edits).filter(([, e]) => e.status === "saving"));
      const live = new Set(Object.values(keep).filter((e) => e.target === "new").map((e) => e.targetId));
      const rows = Object.fromEntries(Object.entries(s.newRows).filter(([k]) => live.has(k)));
      return Object.keys(s.edits).length === Object.keys(keep).length && Object.keys(s.newRows).length === 0 ? s : push(s, { edits: keep, newRows: rows });
    }
    case "undo": {
      const prev = s.undo[s.undo.length - 1];
      return prev ? { ...s, ...prev, undo: s.undo.slice(0, -1), redo: [...s.redo, snap(s)] } : s;
    }
    case "redo": {
      const next = s.redo[s.redo.length - 1];
      return next ? { ...s, ...next, redo: s.redo.slice(0, -1), undo: [...s.undo, snap(s)] } : s;
    }
    case "saving": {
      const edits = { ...s.edits };
      for (const k of a.keys) if (edits[k]) edits[k] = { ...edits[k]!, status: "saving", message: null };
      return { ...s, edits };
    }
    case "problem": {
      const edits = { ...s.edits };
      for (const [k, e] of Object.entries(edits)) if (e.target === "new" && e.targetId === a.clientKey && e.status !== "saving") edits[k] = { ...e, status: "failed", message: a.message };
      return { ...s, edits };
    }
    case "results": return applyResults(s, a.results, a.failure);
    case "resolve": {
      const e = s.edits[a.key];
      if (!e || e.status !== "conflict") return s;
      if (a.choice === "theirs") { const edits = dropped(s.edits, [a.key]); return push(s, { edits, newRows: s.newRows }); }
      const ver = e.theirsVersion ?? e.version;
      const mine: CellEdit = { ...e, version: ver, baseValue: e.theirs?.value ?? e.baseValue, baseDisplay: e.theirs?.label ?? e.baseDisplay, status: "staged", message: null, theirs: null, theirsVersion: null };
      return push(s, { edits: { ...s.edits, [a.key]: mine }, newRows: s.newRows });
    }
    case "rebase": return rebase(s, a.rows);
  }
}

/** Apply a save's answers. `failure` (the whole call could not be made) fails every cell still marked saving, keeping its text so the person can try again. */
function applyResults(s: SheetState, results: SheetResult[], failure?: string): SheetState {
  const edits = { ...s.edits }, newRows = { ...s.newRows }; const notices = [...s.notices];
  const byId = new Map(results.map((r) => [r.id, r]));
  for (const [k, e] of Object.entries(edits)) {
    if (e.status !== "saving") continue;
    const r = byId.get(e.target === "new" ? e.targetId : k);
    if (!r) { edits[k] = { ...e, status: "failed", message: failure ?? "The save did not answer for this cell. Your text is kept: try again" }; continue; }
    switch (r.status) {
      case "saved":
        edits[k] = { ...e, status: "saved", message: r.note ?? null, savedVersion: r.version ?? null };
        if (e.target === "new" && newRows[e.targetId] && r.lineId) newRows[e.targetId] = { ...newRows[e.targetId]!, savedLineId: r.lineId };
        break;
      case "partial":
        edits[k] = { ...e, status: "saved", message: null, savedVersion: null };
        if (e.target === "new" && newRows[e.targetId]) newRows[e.targetId] = { ...newRows[e.targetId]!, savedLineId: r.lineId };
        if (!notices.some((n) => n.lineId === r.lineId)) notices.push({ lineId: r.lineId, message: r.message });
        break;
      case "conflict": edits[k] = { ...e, status: "conflict", message: r.message, theirs: r.current, theirsVersion: r.currentVersion }; break;
      case "protected": edits[k] = { ...e, status: "protected", message: r.message }; break;
      default: edits[k] = { ...e, status: "failed", message: r.message };
    }
  }
  // The history before a save is not offered after it: undo covers staged edits only, and a saved edit cannot be un-saved by it.
  return { ...s, edits, newRows, notices, undo: [], redo: [] };
}

/** Bring the staged edits in line with a newer plan. A row that moved on without changing the cell is safe to rebase; one that changed the cell is a conflict, shown, never overwritten. */
export function rebase(s: SheetState, rows: readonly SheetRow[]): SheetState {
  const byLine = new Map(rows.filter((r) => r.lineId).map((r) => [r.lineId!, r]));
  const byItem = new Map<string, SheetRow>(); for (const r of rows) if (!byItem.has(r.itemId)) byItem.set(r.itemId, r);
  const edits = { ...s.edits }, newRows = { ...s.newRows };
  let changed = false;
  for (const [k, e] of Object.entries(edits)) {
    if (e.status === "saving" || e.target === "new") continue;
    const row = e.target === "line" ? byLine.get(e.targetId) : byItem.get(e.targetId);
    if (!row) { if (e.status !== "saved") { edits[k] = { ...e, status: "failed", valid: false, message: "This row is no longer in the plan" }; changed = true; } else { delete edits[k]; changed = true; } continue; }
    const ver = e.target === "item" ? row.itemVersion : row.lineVersion;
    if (e.status === "saved") { if (ver >= (e.savedVersion ?? Infinity) || sameValue(row.values[e.field], e.value)) { delete edits[k]; changed = true; } continue; }
    if (ver <= e.version) continue;
    const cur = row.values[e.field] ?? null;
    if (sameValue(cur, e.baseValue)) { edits[k] = { ...e, version: ver }; changed = true; }
    else if (sameValue(cur, e.value)) { delete edits[k]; changed = true; }
    else if (e.status !== "conflict" || e.theirsVersion !== ver) { edits[k] = { ...e, status: "conflict", message: "Someone else changed this", theirs: { value: cur, label: row.display[e.field] ?? "" }, theirsVersion: ver }; changed = true; }
  }
  const lineIds = new Set(rows.map((r) => r.lineId));
  for (const [k, nr] of Object.entries(newRows)) {
    if (nr.savedLineId && lineIds.has(nr.savedLineId)) {
      delete newRows[k]; changed = true;
      for (const [ek, e] of Object.entries(edits)) if (e.target === "new" && e.targetId === k) delete edits[ek];
    }
  }
  return changed ? { ...s, edits, newRows } : s;
}

export interface StatusCounts { staged: number; saving: number; saved: number; failed: number; conflict: number; protected: number; total: number; notices: number }
export function statusCounts(s: SheetState): StatusCounts {
  const c: StatusCounts = { staged: 0, saving: 0, saved: 0, failed: 0, conflict: 0, protected: 0, total: 0, notices: s.notices.length };
  for (const e of Object.values(s.edits)) { c[e.status] += 1; c.total += 1; }
  return c;
}
/** The one sentence for the live region. */
export function statusSentence(c: StatusCounts): string {
  if (c.total === 0 && c.notices === 0) return "No changes waiting";
  const bits: [number, string][] = [[c.saving, "saving"], [c.staged, "waiting to be saved"], [c.failed, "not saved"], [c.conflict, "changed by someone else"], [c.protected, "protected"], [c.saved, "saved"], [c.notices, "saved but need a fix (see below)"]];
  return bits.filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`).join(", ");
}
export const hasUnsaved = (c: StatusCounts): boolean => c.staged + c.failed + c.conflict + c.protected + c.saving > 0;
