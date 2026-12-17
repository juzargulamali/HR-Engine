"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OsBadge } from "@/components/os/pills";
import { cn } from "@/lib/utils";
import { LANGUAGE_LABELS, LANGUAGES } from "@/lib/projects/delivery-plan/os";
import { SUPPLY_ROUTE_LABELS, SUPPLY_ROUTES } from "@/lib/projects/delivery-plan/model";
import { byNextBlocker, cellKey, flatRows, isClearable, lockReason, SHEET_TAB_LABELS, type SheetColumn, type SheetContext, type SheetGroup, type SheetItem, type SheetRow, type SheetTab, columnsFor } from "@/lib/projects/delivery-plan/sheet/sheet-model";
import { stageCell, STATUS_LABELS, type SheetAction, type SheetState } from "@/lib/projects/delivery-plan/sheet/sheet-state";
import type { SheetField } from "@/lib/projects/delivery-plan/sheet/sheet-types";

export interface MobileProps { tab: SheetTab; groups: SheetGroup[]; state: SheetState; ctx: SheetContext; dispatch: (a: SheetAction) => void; announce: (m: string) => void; onAddRow: (item: SheetItem) => void }

/**
 * The Sheet on a phone: no wide grid. A short list of requirements, the one that needs something first at the top (a blocker, a missing owner, an overdue date, hardware still to
 * source), then the rest in plan order. Tap a row to edit its cells one by one in a plain form; the edits go into the SAME staged list as the grid, saved with the same Save.
 */
export function SheetMobile({ tab, groups, state, ctx, dispatch, announce, onAddRow }: MobileProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = byNextBlocker(flatRows(groups));
  const addable = groups.filter((g) => g.item.canAdd[tab]);
  const [addTo, setAddTo] = useState<string>("");
  return (
    <div className="space-y-3" data-testid="sheet-mobile">
      {addable.length > 0 ? (
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <label htmlFor="sheet-add-item" className="mb-1 block text-os-ui font-medium text-muted-foreground">Add a requirement to</label>
            <select id="sheet-add-item" value={addTo || addable[0]!.item.id} onChange={(e) => setAddTo(e.target.value)} className="h-11 w-full rounded-md border border-input bg-background px-2 text-base">
              {addable.map((g) => <option key={g.item.id} value={g.item.id}>{g.item.title}</option>)}
            </select>
          </div>
          <Button type="button" variant="outline" className="min-h-11 gap-1" onClick={() => { const g = addable.find((x) => x.item.id === (addTo || addable[0]!.item.id)); if (g) onAddRow(g.item); }} data-testid="sheet-mobile-add">
            <Plus className="size-4" aria-hidden /> Add
          </Button>
        </div>
      ) : null}
      {rows.length === 0 ? <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground" data-testid="sheet-empty">Nothing in {SHEET_TAB_LABELS[tab]} matches.</p> : null}
      <ol className="space-y-2" aria-label={`${SHEET_TAB_LABELS[tab]}: next blocker first`}>
        {rows.map((r) => {
          const open = openId === r.rowId;
          const edited = Object.values(state.edits).filter((e) => e.rowId === r.rowId).length;
          return (
            <li key={r.rowId} className="rounded-lg border border-border bg-card" data-testid={`sheet-card-${r.rowId}`}>
              <button type="button" className="flex min-h-11 w-full flex-col items-start gap-1 px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-expanded={open}
                onClick={() => setOpenId(open ? null : r.rowId)} aria-label={`${open ? "Close" : "Edit"} ${r.lineKey} ${r.display.description || "new row"}`}>
                <span className="flex w-full items-start justify-between gap-2">
                  <span dir="auto" className="min-w-0 break-words text-sm font-medium">{r.display.description || "New requirement"}</span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">{r.lineKey}</span>
                </span>
                <span dir="auto" className="text-os-ui text-muted-foreground">{r.itemTitle}{r.zone ? ` · ${r.zone}` : ""}</span>
                <OsBadge tone={r.next.tone} className="whitespace-normal! text-left">{r.next.text}</OsBadge>
                {r.released ? <span className="text-os-ui text-muted-foreground">Released: change it in the Tracker</span> : null}
                {edited > 0 ? <span className="text-os-ui text-[hsl(var(--os-info))]" data-testid={`sheet-card-edits-${r.rowId}`}>{edited} change{edited === 1 ? "" : "s"} not saved yet</span> : null}
              </button>
              {open ? <RowEditor row={r} tab={tab} state={state} ctx={ctx} dispatch={dispatch} announce={announce} onClose={() => setOpenId(null)} /> : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function RowEditor({ row, tab, state, ctx, dispatch, announce, onClose }: { row: SheetRow; tab: SheetTab; state: SheetState; ctx: SheetContext; dispatch: (a: SheetAction) => void; announce: (m: string) => void; onClose: () => void }) {
  const cols = columnsFor(tab).filter((c): c is SheetColumn & { field: SheetField } => c.field !== null && c.id !== "zone" && c.id !== "title");
  const textOf = (c: SheetColumn & { field: SheetField }) => { const e = state.edits[cellKey(row, c.field)]; return e ? (e.clear ? "" : e.raw) : row.display[c.field] ?? ""; };
  const [drafts, setDrafts] = useState<Partial<Record<SheetField, string>>>({});
  const value = (c: SheetColumn & { field: SheetField }) => drafts[c.field] ?? textOf(c);
  const done = () => {
    const cells = cols.filter((c) => drafts[c.field] !== undefined && !lockReason(row, c.field)).map((c) => stageCell(row, c.field, drafts[c.field]!));
    if (cells.length > 0) { dispatch({ type: "stage", cells, ctx }); announce(`${cells.length} change${cells.length === 1 ? "" : "s"} staged, not saved yet`); }
    onClose();
  };
  const clear = (c: SheetColumn & { field: SheetField }) => { dispatch({ type: "stage", cells: [stageCell(row, c.field, "", true)], ctx }); setDrafts((d) => { const n = { ...d }; delete n[c.field]; return n; }); announce(`${c.label} cleared, not saved yet`); };
  return (
    <div className="space-y-3 border-t border-border px-3 py-3" data-testid={`sheet-editor-${row.rowId}`}>
      {cols.map((c) => {
        const why = lockReason(row, c.field);
        const e = state.edits[cellKey(row, c.field)];
        const id = `m-${row.rowId}-${c.field}`;
        return (
          <div key={c.id}>
            <label htmlFor={id} className="mb-1 block text-os-ui font-medium text-muted-foreground">{c.label}</label>
            {c.field === "supply" || c.field === "language" ? (
              <select id={id} disabled={!!why} value={value(c)} onChange={(ev) => setDrafts((d) => ({ ...d, [c.field]: ev.target.value }))} className="h-11 w-full rounded-md border border-input bg-background px-2 text-base disabled:opacity-60">
                <option value="">Leave as it is</option>
                {(c.field === "supply" ? SUPPLY_ROUTES.map((x) => SUPPLY_ROUTE_LABELS[x]) : LANGUAGES.map((x) => LANGUAGE_LABELS[x])).map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            ) : (
              <input id={id} dir="auto" disabled={!!why} value={value(c)} list={c.field === "assignee" ? `${id}-l` : c.field === "stock" ? `${id}-l` : undefined} onChange={(ev) => setDrafts((d) => ({ ...d, [c.field]: ev.target.value }))}
                inputMode={c.kind === "number" ? "decimal" : undefined} autoComplete="off" className={cn("h-11 w-full rounded-md border border-input bg-background px-2.5 text-base disabled:opacity-60")} />
            )}
            {c.field === "assignee" || c.field === "stock" ? <datalist id={`${id}-l`}>{(c.field === "assignee" ? ctx.people : ctx.stock).map((n) => <option key={n.id} value={n.name} />)}</datalist> : null}
            {why ? <p className="mt-1 text-os-ui text-muted-foreground">{why}</p> : null}
            {e ? <p className="mt-1 text-os-ui" role={e.status === "failed" ? "alert" : undefined}>{STATUS_LABELS[e.status]}{e.message ? `: ${e.message}` : ""}</p> : null}
            {!why && isClearable(c.field) ? <button type="button" onClick={() => clear(c)} className="mt-1 min-h-11 text-os-ui text-muted-foreground underline underline-offset-2" aria-label={`Clear ${c.label}`}>Clear</button> : null}
          </div>
        );
      })}
      <div className="flex gap-2">
        <Button type="button" className="min-h-11 flex-1" onClick={done}>Done</Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}
