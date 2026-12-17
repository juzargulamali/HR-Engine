"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OsBadge } from "@/components/os/pills";
import { cn } from "@/lib/utils";
import { LANGUAGE_LABELS, LANGUAGES } from "@/lib/projects/delivery-plan/os";
import { SUPPLY_ROUTE_LABELS, SUPPLY_ROUTES } from "@/lib/projects/delivery-plan/model";
import {
  cellKey, columnsFor, flatRows, isClearable, isEditable, lockReason, SHEET_TAB_LABELS, sectionOfTab,
  type SheetColumn, type SheetContext, type SheetGroup, type SheetItem, type SheetRow, type SheetTab,
} from "@/lib/projects/delivery-plan/sheet/sheet-model";
import { planFill, planPaste } from "@/lib/projects/delivery-plan/sheet/sheet-ops";
import { stageCell, STATUS_LABELS, type CellEdit, type SheetAction, type SheetState } from "@/lib/projects/delivery-plan/sheet/sheet-state";
import type { SheetField } from "@/lib/projects/delivery-plan/sheet/sheet-types";

export interface GridProps {
  tab: SheetTab; groups: SheetGroup[]; state: SheetState; ctx: SheetContext; dispatch: (a: SheetAction) => void; announce: (m: string) => void;
  onSave: () => void; onAddRow: (item: SheetItem) => void; newKey: () => string; items: readonly SheetItem[];
}
type Pos = { r: number; c: number };

const STATUS_CLASS: Record<string, string> = {
  staged: "bg-[hsl(var(--os-info)/0.12)] shadow-[inset_3px_0_0_hsl(var(--os-info))]",
  saving: "bg-[hsl(var(--os-info)/0.08)] opacity-80",
  saved: "bg-[hsl(var(--os-green)/0.12)] shadow-[inset_3px_0_0_hsl(var(--os-green))]",
  failed: "bg-[hsl(var(--os-red)/0.12)] shadow-[inset_3px_0_0_hsl(var(--os-red))]",
  conflict: "bg-[hsl(var(--os-amber)/0.16)] shadow-[inset_3px_0_0_hsl(var(--os-amber))]",
  protected: "bg-[hsl(var(--os-amber)/0.10)] shadow-[inset_3px_0_0_hsl(var(--os-amber))]",
};

/** The text of a cell: what is staged (a Clear shows as such), or what is saved. */
export function shownText(r: SheetRow, col: SheetColumn, e: CellEdit | undefined): string {
  if (e) return e.clear ? "" : e.raw;
  return r.display[col.id] ?? "";
}

/**
 * The Sheet's grid (from 768px wide). One tab (one section) at a time, with that section's columns. Keyboard: arrows move, Tab and Shift+Tab move across (and leave the grid at its
 * ends), Enter or F2 or just typing edits, Enter commits and moves down, Escape cancels, Delete clears (an explicit gesture, staged and undoable), Ctrl+D or the fill handle fills
 * down, Ctrl+Z / Ctrl+Y undo and redo staged edits, Ctrl+S saves, paste takes a block from a spreadsheet. Nothing is saved by moving or editing: only by Save.
 */
export function SheetGrid({ tab, groups, state, ctx, dispatch, announce, onSave, onAddRow, newKey, items }: GridProps) {
  const cols = useMemo(() => columnsFor(tab), [tab]);
  const flat = useMemo(() => flatRows(groups), [groups]);
  const uid = useId();
  const [active, setActive] = useState<Pos>({ r: 0, c: cols.findIndex((c) => c.field !== null) });
  const [anchor, setAnchor] = useState<Pos | null>(null);
  const [editing, setEditing] = useState<{ pos: Pos; draft: string } | null>(null);
  const [drag, setDrag] = useState<{ c: number; from: number; to: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const maxR = flat.length - 1, maxC = cols.length - 1;
  const clamp = useCallback((p: Pos): Pos => ({ r: Math.max(0, Math.min(maxR, p.r)), c: Math.max(0, Math.min(maxC, p.c)) }), [maxR, maxC]);
  const pos = clamp(active);

  const rowIndex = useMemo(() => new Map(flat.map((r, i) => [r.rowId, i])), [flat]);
  const rangeOf = (p: Pos) => (anchor ? { r1: Math.min(anchor.r, p.r), r2: Math.max(anchor.r, p.r), c1: Math.min(anchor.c, p.c), c2: Math.max(anchor.c, p.c) } : { r1: p.r, r2: p.r, c1: p.c, c2: p.c });
  const range = rangeOf(pos);

  useEffect(() => {
    if (!refocus.current || editing) return;
    refocus.current = false;
    root.current?.querySelector<HTMLElement>(`[data-cell="${pos.r}-${pos.c}"]`)?.focus();
  });

  const move = (to: Pos, extend = false) => { const p = clamp(to); refocus.current = true; setAnchor(extend ? (anchor ?? pos) : null); setActive(p); };
  const stage = (r: SheetRow, f: SheetField, raw: string, clear = false) => dispatch({ type: "stage", cells: [stageCell(r, f, raw, clear)], ctx });

  const commit = (p: Pos, draft: string, then?: Pos) => {
    const r = flat[p.r], c = cols[p.c];
    setEditing(null);
    if (r && c?.field) stage(r, c.field, draft);
    if (then) move(then); else refocus.current = true;
  };
  const begin = (p: Pos, draft?: string) => {
    const r = flat[p.r], c = cols[p.c];
    if (!r || !c?.field) return;
    const why = lockReason(r, c.field);
    if (why) { announce(`${c.label} is read only: ${why}`); return; }
    const e = state.edits[cellKey(r, c.field)];
    if (e?.status === "saving") return;
    setEditing({ pos: p, draft: draft ?? shownText(r, c, e) });
  };
  const clearRange = (range: ReturnType<typeof rangeOf>) => {
    const cells = [];
    for (let i = range.r1; i <= range.r2; i++) for (let j = range.c1; j <= range.c2; j++) {
      const r = flat[i], c = cols[j];
      if (r && c?.field && isEditable(r, c.field) && isClearable(c.field)) cells.push(stageCell(r, c.field, "", true));
    }
    if (cells.length === 0) { announce("Nothing here can be cleared"); return; }
    dispatch({ type: "stage", cells, ctx });
    announce(`Cleared ${cells.length} cell${cells.length === 1 ? "" : "s"}, not saved yet`);
  };
  const fillRange = (c1: number, c2: number, r1: number, r2: number) => {
    let n = 0, skipped = 0;
    const cells = [];
    for (let j = c1; j <= c2; j++) {
      const f = cols[j]?.field; if (!f) continue;
      const p = r1 === r2 ? planFill(flat, state, f, r1 - 1, r1) : planFill(flat, state, f, r1, r2);
      cells.push(...p.cells); skipped += p.skipped; n += p.cells.length;
    }
    if (cells.length === 0) { announce(skipped > 0 ? "Those cells are read only" : "Nothing to fill"); return; }
    dispatch({ type: "stage", cells, ctx });
    announce(`Filled ${n} cell${n === 1 ? "" : "s"}, not saved yet${skipped ? `; ${skipped} read only skipped` : ""}`);
  };

  /** The cell an event came from (focus is the truth), else the active one. */
  const posOf = (t: EventTarget): Pos => {
    const m = /^(\d+)-(\d+)$/.exec((t as HTMLElement).closest?.("[data-cell]")?.getAttribute("data-cell") ?? "");
    return m ? clamp({ r: Number(m[1]), c: Number(m[2]) }) : pos;
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const at = posOf(e.target);
    if (editing || (e.target as HTMLElement).closest("button")) return;   // the editor handles its own keys; a button keeps its own
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (mod && k.toLowerCase() === "z") { e.preventDefault(); dispatch({ type: e.shiftKey ? "redo" : "undo" }); return; }
    if (mod && k.toLowerCase() === "y") { e.preventDefault(); dispatch({ type: "redo" }); return; }
    if (mod && k.toLowerCase() === "s") { e.preventDefault(); onSave(); return; }
    if (mod && k.toLowerCase() === "d") { e.preventDefault(); { const g = rangeOf(at); fillRange(g.c1, g.c2, g.r1, g.r2); }; return; }
    if (mod || e.altKey) return;
    switch (k) {
      case "ArrowDown": e.preventDefault(); move({ r: at.r + 1, c: at.c }, e.shiftKey); return;
      case "ArrowUp": e.preventDefault(); move({ r: at.r - 1, c: at.c }, e.shiftKey); return;
      case "ArrowRight": e.preventDefault(); move({ r: at.r, c: at.c + 1 }, e.shiftKey); return;
      case "ArrowLeft": e.preventDefault(); move({ r: at.r, c: at.c - 1 }, e.shiftKey); return;
      case "Home": e.preventDefault(); move({ r: at.r, c: 0 }); return;
      case "End": e.preventDefault(); move({ r: at.r, c: maxC }); return;
      case "Tab": {
        const next = e.shiftKey ? (at.c > 0 ? { r: at.r, c: at.c - 1 } : at.r > 0 ? { r: at.r - 1, c: maxC } : null) : (at.c < maxC ? { r: at.r, c: at.c + 1 } : at.r < maxR ? { r: at.r + 1, c: 0 } : null);
        if (next) { e.preventDefault(); move(next); }
        return;
      }
      case "Enter": case "F2": e.preventDefault(); begin(at); return;
      case "Escape": if (anchor) { e.preventDefault(); setAnchor(null); } return;
      case "Delete": case "Backspace": e.preventDefault(); clearRange(rangeOf(at)); return;
    }
    if (k.length === 1) { e.preventDefault(); begin(at, k); }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (editing) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    const here = posOf(e.target);
    const first = groups.find((g) => g.item.canAdd[tab]);
    const section = sectionOfTab(tab);
    const plan = planPaste(flat, cols, { row: here.r, col: here.c }, text, { itemOf: (id) => items.find((i) => i.id === id), fallback: first && section ? { item: first.item, section } : null, newKey });
    if (plan.cells.length === 0 && plan.newRows.length === 0) { announce("Nothing was pasted: those cells are read only"); return; }
    dispatch({ type: "stage", cells: plan.cells, ctx, rows: plan.newRows });
    announce(`Pasted ${plan.cells.length} cell${plan.cells.length === 1 ? "" : "s"}${plan.newRows.length ? `, ${plan.newRows.length} new row${plan.newRows.length === 1 ? "" : "s"}` : ""}, not saved yet${plan.skipped ? `; ${plan.skipped} skipped` : ""}${plan.truncated ? "; only the first 200 rows and 16 columns were read" : ""}. Check anything marked not saved, then save`);
  };

  // Fill handle: drag from the active cell down the same column.
  useEffect(() => {
    if (!drag) return;
    const up = () => { const d = drag; setDrag(null); if (d.to > d.from) { fillRange(d.c, d.c, d.from, d.to); setAnchor({ r: d.from, c: d.c }); setActive({ r: d.to, c: d.c }); } };
    window.addEventListener("mouseup", up, { once: true });
    return () => window.removeEventListener("mouseup", up);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag]);

  if (flat.length === 0 && groups.length === 0) {
    return <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground" data-testid="sheet-empty">Nothing in {SHEET_TAB_LABELS[tab]} matches.</p>;
  }
  const starts = groups.map((_, gi) => groups.slice(0, gi).reduce((n, x) => n + x.rows.length, 0));
  const names = (f: SheetField) => (f === "assignee" ? ctx.people : ctx.stock);
  return (
    <div ref={root} className="overflow-x-auto rounded-lg border border-border" onKeyDown={onKeyDown} onPaste={onPaste} data-testid="sheet-grid">
      <table role="grid" aria-label={`Sheet: ${SHEET_TAB_LABELS[tab]}`} aria-rowcount={flat.length + 1} aria-colcount={cols.length} className="w-full border-collapse text-os-ui">
        <thead>
          <tr>
            {cols.map((c, j) => (
              <th key={c.id} scope="col" aria-colindex={j + 1} className="sticky top-0 border-b border-border bg-muted/60 px-2 py-1.5 text-left text-xs font-medium text-muted-foreground" style={{ minWidth: c.width }}>
                {c.label}{c.field === null ? <span className="sr-only"> (read only)</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((g, gi) => (
            <GroupRows key={g.item.id} g={g} cols={cols} tab={tab} onAddRow={onAddRow}>
              {g.rows.map((r, ri) => {
                const i = starts[gi]! + ri;
                return (
                  <tr key={r.rowId} aria-rowindex={i + 2} data-testid={`sheet-row-${r.rowId}`} data-released={r.released ? "true" : undefined} className="border-b border-border/60 last:border-b-0">
                    {cols.map((c, j) => {
                      const f = c.field;
                      const e = f ? state.edits[cellKey(r, f)] : undefined;
                      const why = f ? lockReason(r, f) : "read only";
                      const on = pos.r === i && pos.c === j;
                      const inRange = i >= range.r1 && i <= range.r2 && j >= range.c1 && j <= range.c2 && (anchor !== null || on);
                      const text = shownText(r, c, e);
                      const isEditing = editing?.pos.r === i && editing.pos.c === j && f;
                      return (
                        <td key={c.id} role="gridcell" aria-colindex={j + 1} data-cell={`${i}-${j}`} data-field={c.id} data-status={e?.status} tabIndex={on ? 0 : -1}
                          aria-selected={inRange} aria-readonly={why ? true : undefined}
                          aria-label={`${c.label}, ${r.lineKey}: ${text || "empty"}${e ? `. ${STATUS_LABELS[e.status]}${e.message ? `: ${e.message}` : ""}` : ""}${why && f ? `. ${why}` : ""}`}
                          title={e?.message ?? (why && f ? why : undefined)}
                          onMouseDown={(ev) => { if (ev.button === 0 && !isEditing) { setAnchor(ev.shiftKey ? (anchor ?? pos) : null); setActive({ r: i, c: j }); refocus.current = true; } }}
                          onMouseEnter={() => { if (drag && drag.c === j) setDrag({ ...drag, to: Math.max(drag.from, i) }); }}
                          onDoubleClick={() => begin({ r: i, c: j })}
                          className={cn("relative h-10 align-top px-2 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", e ? STATUS_CLASS[e.status] : "", why && !e ? "text-muted-foreground" : "", inRange && "bg-accent/10", drag && drag.c === j && i > drag.from && i <= drag.to && "bg-accent/20", c.id === "key" && "font-mono text-xs")}>
                          {isEditing ? (
                            <CellEditor field={f!} draft={editing!.draft} setDraft={(d) => setEditing({ pos: editing!.pos, draft: d })} listId={`${uid}-${f}`}
                              onCommit={(d, dir) => commit({ r: i, c: j }, d, dir === "down" ? { r: i + 1, c: j } : dir === "right" ? { r: i, c: j + 1 } : dir === "left" ? { r: i, c: j - 1 } : undefined)}
                              onCancel={() => { setEditing(null); refocus.current = true; setActive({ r: i, c: j }); }} label={`${c.label} of ${r.lineKey}`} />
                          ) : c.id === "progress" || c.id === "next" ? (
                            <OsBadge tone={(c.id === "progress" ? r.progress.tone : r.next.tone)} className="whitespace-normal! text-left">{text}</OsBadge>
                          ) : (
                            <span dir="auto" className={cn("block min-w-0 break-words", e?.clear && "italic text-muted-foreground")}>{e?.clear ? "Cleared" : text}</span>
                          )}
                          {e && e.status !== "staged" ? <span className="mt-0.5 block text-[10px] leading-tight text-muted-foreground" data-testid={`cell-status-${i}-${j}`}>{STATUS_LABELS[e.status]}</span> : null}
                          {on && !isEditing && f && why === null && !e?.message ? (
                            <span role="presentation" data-testid="sheet-fill-handle" title="Drag down to fill" onMouseDown={(ev) => { ev.preventDefault(); ev.stopPropagation(); setDrag({ c: j, from: i, to: i }); }}
                              className="absolute -bottom-1 -right-1 z-10 size-2.5 cursor-crosshair rounded-sm border border-background bg-[hsl(var(--os-info))]" />
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </GroupRows>
          ))}
        </tbody>
      </table>
      {cols.some((c) => c.id === "supply") ? <datalist id={`${uid}-supply`}>{SUPPLY_ROUTES.map((x) => <option key={x} value={SUPPLY_ROUTE_LABELS[x]} />)}</datalist> : null}
      <datalist id={`${uid}-assignee`}>{names("assignee").map((n) => <option key={n.id} value={n.name} />)}</datalist>
      <datalist id={`${uid}-stock`}>{names("stock").map((n) => <option key={n.id} value={n.name} />)}</datalist>
    </div>
  );
}

function GroupRows({ g, cols, tab, onAddRow, children }: { g: SheetGroup; cols: SheetColumn[]; tab: SheetTab; onAddRow: (item: SheetItem) => void; children: React.ReactNode }) {
  return (
    <>
      <tr data-testid={`sheet-group-${g.item.key}`} className="bg-muted/30">
        <th scope="rowgroup" colSpan={cols.length} className="px-2 py-1.5 text-left text-xs font-medium">
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            <span dir="auto" className="text-foreground">{g.item.key} · {g.item.title}</span>
            {g.item.zone ? <span dir="auto" className="text-muted-foreground">{g.item.zone}</span> : null}
            {g.item.canAdd[tab] ? (
              <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2" onClick={() => onAddRow(g.item)} aria-label={`Add a row to ${g.item.title}`} data-testid={`sheet-add-${g.item.key}`}>
                <Plus className="size-3.5" aria-hidden /> Add row
              </Button>
            ) : null}
          </span>
        </th>
      </tr>
      {children}
    </>
  );
}

function CellEditor({ field, draft, setDraft, onCommit, onCancel, listId, label }: { field: SheetField; draft: string; setDraft: (d: string) => void; onCommit: (d: string, dir?: "down" | "right" | "left") => void; onCancel: () => void; listId: string; label: string }) {
  const ref = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const done = useRef(false);
  useEffect(() => { ref.current?.focus(); if (ref.current && "select" in ref.current && field !== "supply" && field !== "language") ref.current.setSelectionRange?.(draft.length, draft.length); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const finish = (d: string, dir?: "down" | "right" | "left") => { if (done.current) return; done.current = true; onCommit(d, dir); };
  const keys = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); finish(draft, "down"); }
    else if (e.key === "Tab") { e.preventDefault(); finish(draft, e.shiftKey ? "left" : "right"); }
    else if (e.key === "Escape") { e.preventDefault(); done.current = true; onCancel(); }
  };
  if (field === "supply" || field === "language") {
    const opts = field === "supply" ? SUPPLY_ROUTES.map((x) => SUPPLY_ROUTE_LABELS[x]) : LANGUAGES.map((x) => LANGUAGE_LABELS[x]);
    return (
      <select ref={ref} aria-label={label} value={draft} onChange={(e) => { setDraft(e.target.value); finish(e.target.value); }} onKeyDown={keys} onBlur={() => finish(draft)} className="h-8 w-full rounded border border-input bg-background px-1 text-os-ui">
        <option value="">Leave as it is</option>
        {opts.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  const list = field === "assignee" || field === "stock" ? listId : undefined;
  return <input ref={ref} dir="auto" aria-label={label} value={draft} list={list} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} onBlur={() => finish(draft)} className="h-8 w-full rounded border border-input bg-background px-1.5 text-os-ui" autoComplete="off" />;
}
