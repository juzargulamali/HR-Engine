import { canEditSection, lineProgress, SUPPLY_ROUTE_LABELS, type DeliveryPlan, type DpItem, type DpLine, type DpSection } from "../model";
import { hardwareState, lineAttention, routeOf, type Tone } from "../insights";
import { LANGUAGE_LABELS, inputIsOpen, lineLanguage, type OsExtras } from "../os";
import { ENTRY_FIELD_LABELS, matchEntryName, validateEntryCell, type CellResult, type EntryField, type Named } from "../entry-rules";
import type { TrackerFilter } from "../tracker";
import { SHEET_ITEM_FIELDS, type SheetField, type SheetValue } from "./sheet-types";

/**
 * The Sheet's rows, columns and cell rules. Pure: no database, no React, no clock (the caller passes today). A Sheet row IS a requirement of the Tracker (same line id, same
 * version); the activation's zone and name are the activation's own fields shown on each of its rows. Which cells may be edited is decided here for DRAWING only; the server
 * action and the database decide again on every save.
 */
export type SheetTab = "hardware" | "content" | "apps" | "engineering" | "site" | "earlier";
export const SHEET_TABS: readonly SheetTab[] = ["hardware", "content", "apps", "engineering", "site", "earlier"];
export const SHEET_TAB_LABELS: Record<SheetTab, string> = { hardware: "Hardware", content: "Content", apps: "Apps", engineering: "Engineering & integration", site: "Site work", earlier: "Earlier plan" };
export const tabOf = (s: DpSection): SheetTab => (s === "programming" || s === "installation" || s === "testing" ? "earlier" : s);
/** The section a new row in this tab belongs to (the earlier plan takes no new rows). */
export const sectionOfTab = (t: SheetTab): DpSection | null => (t === "earlier" ? null : t);
export const isLegacySection = (s: DpSection): boolean => tabOf(s) === "earlier";

export interface SheetContext { people: readonly Named[]; stock: readonly Named[] }

export type ColumnId = SheetField | "key" | "section" | "progress" | "next";
export interface SheetColumn { id: ColumnId; label: string; field: SheetField | null; kind: "text" | "number" | "date" | "choice" | "name" | "readonly"; width: string; clearable: boolean }
const LABEL: Record<SheetField, string> = { ...ENTRY_FIELD_LABELS, stock: "Stock item", title: "Activation", description: "Requirement", needed_by: "Due", start: "Start", supply: "Supply", qty: "Qty" };
export const SHEET_FIELD_LABELS: Record<SheetField, string> = LABEL;
const col = (field: SheetField, kind: SheetColumn["kind"], width: string, clearable: boolean): SheetColumn => ({ id: field, label: LABEL[field], field, kind, width, clearable });
const ro = (id: ColumnId, label: string, width: string): SheetColumn => ({ id, label, field: null, kind: "readonly", width, clearable: false });
const COLS: Record<SheetField, SheetColumn> = {
  zone: col("zone", "text", "9rem", false), title: col("title", "text", "12rem", false), description: col("description", "text", "16rem", false), qty: col("qty", "number", "5rem", true),
  supply: col("supply", "choice", "8rem", false), stock: col("stock", "name", "11rem", true), assignee: col("assignee", "name", "10rem", true), start: col("start", "date", "7.5rem", true),
  needed_by: col("needed_by", "date", "7.5rem", true), notes: col("notes", "text", "12rem", true), language: col("language", "choice", "7rem", true),
};
const KEY = ro("key", "Key", "4.5rem"), PROGRESS = ro("progress", "Progress", "11rem"), NEXT = ro("next", "Next step", "14rem");
/** The columns of a tab. Hardware carries the supply-specific ones (supply route and stock item for From stock); Content carries the language. Progress and next step are always read-only. */
export function columnsFor(tab: SheetTab): SheetColumn[] {
  const c = COLS;
  switch (tab) {
    case "hardware": return [KEY, c.zone, c.title, c.description, c.qty, c.supply, c.stock, c.needed_by, c.notes, PROGRESS, NEXT];
    case "content": return [KEY, c.zone, c.title, c.description, c.language, c.assignee, c.start, c.needed_by, c.notes, PROGRESS, NEXT];
    case "earlier": return [KEY, c.zone, c.title, ro("section", "Section", "9rem"), c.description, c.assignee, c.start, c.needed_by, c.notes, PROGRESS];
    default: return [KEY, c.zone, c.title, c.description, c.assignee, c.start, c.needed_by, c.notes, PROGRESS, NEXT];
  }
}
export const EDITABLE_COLUMNS = (tab: SheetTab): SheetColumn[] => columnsFor(tab).filter((x) => x.field !== null);

export interface SheetItem { id: string; key: string; title: string; zone: string; version: number; released: boolean; canEdit: boolean; canAdd: Partial<Record<SheetTab, boolean>> }
export interface SheetRow {
  /** The line id, or `new:<clientKey>` for a row staged but not yet saved. */
  rowId: string; lineId: string | null; clientKey: string | null;
  itemId: string; itemKey: string; itemTitle: string; zone: string; itemVersion: number; itemReleased: boolean; itemEditable: boolean;
  lineKey: string; section: DpSection; tab: SheetTab; lineVersion: number; released: boolean; legacy: boolean; lineEditable: boolean;
  /** Plain display text per column id. */
  display: Record<string, string>;
  /** The typed value per field, as saved (ids for a person and a stock item). */
  values: Partial<Record<SheetField, SheetValue>>;
  progress: { text: string; tone: Tone }; next: { text: string; tone: Tone; rank: number };
  mine: boolean; attention: boolean; searchText: string;
  /** Row-level facts for the Hardware, Arabic and Client inputs filters (the same facts the Tracker counts per activation). */
  isHardware: boolean; isArabic: boolean; waitsForInput: boolean;
}
export interface SheetModel { rows: SheetRow[]; items: SheetItem[] }

const fmtQty = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(Math.round(n * 1000) / 1000));
const stripName = (text: string, l: DpLine) => { const n = `${l.key} ${l.description}`; return text.startsWith(n) ? text.slice(n.length).replace(/^[:,\s]+/, "").replace(/^./, (c) => c.toUpperCase()) || text : text; };
const TONE_OF_RANK = (rank: number): Tone => (rank <= 1 ? "red" : rank <= 4 ? "amber" : "blue");

function lineRow(plan: DeliveryPlan, extras: OsExtras, item: DpItem, l: DpLine, today: string, userId: string | undefined, readOnly: boolean): SheetRow {
  const tab = tabOf(l.section), legacy = tab === "earlier", released = !!l.released_at;
  const lang = lineLanguage(l, extras);
  const route = routeOf(l);
  const prog = lineProgress(l);
  const att = lineAttention(item, l, today).sort((a, b) => a.rank - b.rank);
  const hs = l.section === "hardware" ? hardwareState(l) : null;
  const first = att[0];
  const next = first ? { text: stripName(first.text, l), tone: TONE_OF_RANK(first.rank), rank: first.rank } : hs ? { text: hs.text, tone: hs.tone, rank: hs.needsAction ? 5 : 99 } : { text: prog.text, tone: prog.tone, rank: 99 };
  const values: SheetRow["values"] = {
    zone: item.zone, title: item.title, description: l.description, qty: l.qty, supply: route, stock: l.inv_item_id, assignee: l.assignee_id, start: l.start_date ?? null,
    needed_by: l.needed_by, notes: l.notes, language: lang,
  };
  const display: Record<string, string> = {
    key: l.key, zone: item.zone, title: item.title, section: SECTION_NAME[l.section], description: l.description, qty: fmtQty(l.qty), supply: route ? SUPPLY_ROUTE_LABELS[route] : "",
    stock: l.inv_item_name ?? (l.inv_item_id ? "Stock item chosen" : ""), assignee: l.assignee_name ?? "", start: l.start_date ?? "", needed_by: l.needed_by ?? "", notes: l.notes ?? "",
    language: lang ? LANGUAGE_LABELS[lang] : "", progress: prog.text, next: next.text,
  };
  const canManage = plan.can_manage && !readOnly;
  return {
    rowId: l.id, lineId: l.id, clientKey: null, itemId: item.id, itemKey: item.key, itemTitle: item.title, zone: item.zone, itemVersion: item.version, itemReleased: !!item.released_at,
    itemEditable: canManage && !item.released_at, lineKey: l.key, section: l.section, tab, lineVersion: l.version, released, legacy,
    lineEditable: !readOnly && !released && !legacy && canEditSection(plan, l.section), display, values, progress: { text: prog.text, tone: prog.tone }, next,
    mine: l.assignee_id === userId || (!l.assignee_id && item.owner_id === userId), attention: att.length > 0,
    isHardware: l.section === "hardware", isArabic: lang === "ar", waitsForInput: extras.inputs.some((i) => inputIsOpen(i) && (i.line_id === l.id || (!i.line_id && i.item_id === item.id))),
    searchText: [item.key, item.title, item.zone, l.key, l.description, l.assignee_name, l.notes, l.inv_item_name].filter(Boolean).join(" ").toLowerCase(),
  };
}
const SECTION_NAME: Record<DpSection, string> = { hardware: "Hardware", content: "Content", apps: "Apps", engineering: "Engineering", site: "Site work", programming: "Programming (earlier plan)", installation: "Installation (earlier plan)", testing: "Testing (earlier plan)" };

/** Every requirement of the plan as a Sheet row, in plan order, plus every activation (an activation with no requirement in a tab still offers an Add row there). */
export function buildSheet(plan: DeliveryPlan, extras: OsExtras, o: { readOnly: boolean; today: string; userId?: string }): SheetModel {
  const rows: SheetRow[] = [];
  const items: SheetItem[] = plan.items.map((it) => {
    for (const l of it.lines) rows.push(lineRow(plan, extras, it, l, o.today, o.userId, o.readOnly));
    const canAdd: SheetItem["canAdd"] = {};
    for (const t of SHEET_TABS) { const s = sectionOfTab(t); canAdd[t] = !o.readOnly && s !== null && canEditSection(plan, s); }
    return { id: it.id, key: it.key, title: it.title, zone: it.zone, version: it.version, released: !!it.released_at, canEdit: plan.can_manage && !o.readOnly && !it.released_at, canAdd };
  });
  return { rows, items };
}

export const rowMatches = (r: SheetRow, filter: TrackerFilter, query: string): boolean => {
  if (filter === "mine" && !r.mine) return false;
  if (filter === "attention" && !r.attention) return false;
  if (filter === "hardware" && !r.isHardware) return false;
  if (filter === "arabic" && !r.isArabic) return false;
  if (filter === "inputs" && !r.waitsForInput) return false;
  const q = query.trim().toLowerCase();
  return q === "" || r.searchText.includes(q);
};

/** A new, unsaved row. It belongs to an existing activation and a current section; its item-level cells are the activation's own and are not editable here. */
export function newRow(item: SheetItem, section: DpSection, clientKey: string): SheetRow {
  const display: Record<string, string> = { key: "New", zone: item.zone, title: item.title, section: SECTION_NAME[section], progress: "Not saved yet", next: "Draft: save to add it" };
  return {
    rowId: `new:${clientKey}`, lineId: null, clientKey, itemId: item.id, itemKey: item.key, itemTitle: item.title, zone: item.zone, itemVersion: item.version, itemReleased: item.released, itemEditable: false,
    lineKey: "New", section, tab: tabOf(section), lineVersion: 0, released: false, legacy: false, lineEditable: !!item.canAdd[tabOf(section)], display, values: {},
    progress: { text: "Not saved yet", tone: "quiet" }, next: { text: "Draft: save to add it", tone: "quiet", rank: 99 }, mine: false, attention: false, isHardware: section === "hardware", isArabic: false, waitsForInput: false, searchText: "",
  };
}

export type CellRef = { rowId: string; field: SheetField };
export const isItemField = (f: SheetField): boolean => SHEET_ITEM_FIELDS.includes(f);
/** The identity of a cell for staging: an activation field is ONE cell however many rows show it. */
export const cellKey = (r: Pick<SheetRow, "itemId" | "lineId" | "clientKey">, f: SheetField): string => (isItemField(f) ? `i:${r.itemId}|${f}` : r.lineId ? `l:${r.lineId}|${f}` : `n:${r.clientKey}|${f}`);

/** Why a cell cannot be edited here (null = it can). Words for the tooltip and the screen reader; the server repeats every one of these rules. */
export function lockReason(r: SheetRow, f: SheetField): string | null {
  if (isItemField(f)) {
    if (r.clientKey) return "Part of the activation. Change it on its own row";
    if (r.itemEditable) return null;
    return r.itemReleased ? "The activation is released. Change it in the Tracker" : "Only the Project Manager changes the activation";
  }
  if (r.legacy) return "Earlier plan: read only";
  if (r.released) return "Released. Change it in the Tracker, where a change is sent as a proposal";
  if (!r.lineEditable) return "This section is not yours to change";
  if ((f === "supply" || f === "stock") && r.section !== "hardware") return "Only Hardware has this";
  if (f === "language" && r.section !== "content") return "Language applies to Content";
  return null;
}
export const isEditable = (r: SheetRow, f: SheetField): boolean => lockReason(r, f) === null;

/** One cell's text, as typed, into the value the save takes. Blank = leave as it is (`undefined`); an unknown or unclear name is refused with the reason, never guessed. */
export function resolveCell(field: SheetField, raw: string, ctx: SheetContext): CellResult<SheetValue | undefined> {
  if (field === "stock") return matchEntryName(raw, ctx.stock, "stock item");
  return validateEntryCell(field as EntryField, raw, { people: ctx.people });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NULLABLE: ReadonlySet<SheetField> = new Set(["zone", "qty", "stock", "assignee", "start", "needed_by", "notes", "language"]);
export const isClearable = (f: SheetField): boolean => NULLABLE.has(f);
/** The SERVER's version of the same rules: the value is already resolved (an id, a code, an ISO date, a number), and is checked again with the one shared entry rules. */
export function checkValue(field: SheetField, value: SheetValue): CellResult<SheetValue> {
  const bad = (message: string): CellResult<SheetValue> => ({ ok: false, message });
  if (value === null) return NULLABLE.has(field) ? { ok: true, value: null } : bad(`${LABEL[field]} cannot be emptied`);
  if (field === "assignee" || field === "stock") return typeof value === "string" && UUID.test(value) ? { ok: true, value } : bad(`Choose the ${field === "stock" ? "stock item" : "person"} from the list`);
  if (field === "qty" ? typeof value !== "number" : typeof value !== "string") return bad(`${LABEL[field]} is not in the right form`);
  const r = validateEntryCell(field as EntryField, String(value), { people: [] });
  if (!r.ok) return r;
  if (r.value === undefined) return bad(`A blank ${LABEL[field].toLowerCase()} leaves the cell as it is. Use Clear to empty it`);
  return { ok: true, value: r.value };
}

const norm = (v: SheetValue | undefined): string => (v === null || v === undefined ? "" : typeof v === "number" ? String(v) : v.trim());
export const sameValue = (a: SheetValue | undefined, b: SheetValue | undefined): boolean => norm(a) === norm(b);

/** What to draw for a cell the caller has no staged edit for. */
export const baseDisplay = (r: SheetRow, f: SheetField): string => r.display[f] ?? "";

/** The rows to draw for one tab: the tab's rows that match, plus the unsaved new rows that belong in it, each right after the last row of its activation. */
export interface SheetGroup { item: SheetItem; rows: SheetRow[] }
export function groupsFor(model: SheetModel, tab: SheetTab, o: { filter: TrackerFilter; query: string; fresh?: readonly SheetRow[] }): SheetGroup[] {
  const filtering = o.filter !== "all" || o.query.trim() !== "";
  const out: SheetGroup[] = [];
  for (const item of model.items) {
    const rows = model.rows.filter((r) => r.itemId === item.id && r.tab === tab && rowMatches(r, o.filter, o.query));
    const fresh = (o.fresh ?? []).filter((r) => r.itemId === item.id && r.tab === tab);
    if (rows.length + fresh.length === 0 && (filtering || !item.canAdd[tab])) continue;
    out.push({ item, rows: [...rows, ...fresh] });
  }
  return out;
}
export const flatRows = (groups: readonly SheetGroup[]): SheetRow[] => groups.flatMap((g) => g.rows);

/** A row of the phone list: the row that needs something first. Rows with nothing to chase keep plan order. */
export const byNextBlocker = (rows: readonly SheetRow[]): SheetRow[] => rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.next.rank - b.r.next.rank || a.i - b.i).map((x) => x.r);
