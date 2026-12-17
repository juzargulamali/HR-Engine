import type { DpSection } from "../model";

/**
 * The shapes the Sheet view and its server action share (pure types and constants: no database, no React). The Sheet is a view of the Tracker's own records: a cell edit is
 * addressed by the SAME stable id and version the Tracker uses (a line, or an activation), never by a row number, so there is no second table or second system to drift.
 */
export type SheetField = "zone" | "title" | "description" | "qty" | "supply" | "stock" | "assignee" | "start" | "needed_by" | "notes" | "language";
export type SheetValue = string | number | null;
/** Fields that belong to the activation (only the Project Manager changes them, and only while it is not released). Every other field belongs to a requirement (a line). */
export const SHEET_ITEM_FIELDS: readonly SheetField[] = ["zone", "title"];
export const SHEET_LINE_FIELDS: readonly SheetField[] = ["description", "qty", "supply", "stock", "assignee", "start", "needed_by", "notes", "language"];
export const SHEET_FIELDS: readonly SheetField[] = [...SHEET_ITEM_FIELDS, ...SHEET_LINE_FIELDS];
export const SHEET_MAX_EDITS = 200;

export interface SheetUpdate {
  /** The client's own id for this edit; the result carries it back. */
  id: string; kind: "update"; target: "item" | "line"; targetId: string; field: SheetField;
  /** The resolved value (an id for a person or stock item, an ISO date, a number, a code for supply and language). `null` is an explicit Clear. */
  value: SheetValue;
  /** The version of the row the person was looking at. The server refuses with `conflict` if the row has moved on. */
  expectedVersion: number;
  /** Language edits only: the language the cell showed when it was staged (null = not tagged). The database refuses the change if it has moved on. */
  expectedValue?: SheetValue;
}
export interface SheetAdd {
  kind: "add"; itemId: string; section: DpSection; fields: Partial<Record<SheetField, SheetValue>>;
  /** Makes the add idempotent across retries (together with the database rule that the same name in the same section is the same line). Also the id of the result. */
  clientKey: string;
}
export type SheetEdit = SheetUpdate | SheetAdd;
export const editId = (e: SheetEdit): string => (e.kind === "add" ? e.clientKey : e.id);

export type SheetResult =
  | { id: string; status: "saved"; version?: number; lineId?: string; existing?: boolean; note?: string }
  /** The row WAS saved (lineId) but its language was not: never a plain success. */
  | { id: string; status: "partial"; lineId: string; message: string }
  | { id: string; status: "conflict"; message: string; current: { value: SheetValue; label: string }; currentVersion: number }
  | { id: string; status: "protected" | "invalid" | "denied" | "error"; message: string };
export type SheetResultStatus = SheetResult["status"];
export interface SheetOutcome { error: string | null; results: SheetResult[] }
