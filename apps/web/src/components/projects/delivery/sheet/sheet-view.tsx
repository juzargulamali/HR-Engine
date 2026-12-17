"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { Redo2, Undo2 } from "lucide-react";
import { applySheetEdits } from "@/lib/actions/projectsSheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { DeliveryPlan } from "@/lib/projects/delivery-plan/model";
import type { OsExtras } from "@/lib/projects/delivery-plan/os";
import { TRACKER_FILTERS, TRACKER_FILTER_LABELS, type TrackerFilter } from "@/lib/projects/delivery-plan/tracker";
import { buildSheet, groupsFor, rowMatches, newRow, SHEET_TABS, SHEET_TAB_LABELS, type SheetContext, type SheetItem, type SheetRow, type SheetTab } from "@/lib/projects/delivery-plan/sheet/sheet-model";
import { buildBatch } from "@/lib/projects/delivery-plan/sheet/sheet-ops";
import { hasUnsaved, initialSheetState, sheetReducer, statusCounts, statusSentence } from "@/lib/projects/delivery-plan/sheet/sheet-state";
import { SHEET_MAX_EDITS, type SheetEdit, type SheetResult } from "@/lib/projects/delivery-plan/sheet/sheet-types";
import type { Option } from "@/components/projects/delivery/delivery-forms";
import { SheetGrid } from "./sheet-grid";
import { SheetMobile } from "./sheet-mobile";
import { SheetConflicts, SheetNotices, SheetProblems } from "./sheet-conflict";

/** The grid is for 768px and wider; below that (a phone, a small tablet) the Sheet is the compact next-blocker list. */
const WIDE = "(min-width: 768px)";
function useWide(): boolean {
  return useSyncExternalStore(
    (notify) => { if (typeof window.matchMedia !== "function") return () => {}; const m = window.matchMedia(WIDE); m.addEventListener("change", notify); return () => m.removeEventListener("change", notify); },
    () => (typeof window.matchMedia === "function" ? window.matchMedia(WIDE).matches : false),
    () => false,
  );
}

export interface SheetViewProps {
  projectId: string; plan: DeliveryPlan; extras: OsExtras; userId: string; readOnly: boolean; members: Option[]; stock: Option[]; today: string; filter: TrackerFilter; query: string;
  nameOfUser?: (id: string) => string; onSwitchView?: () => void;
}

let counter = 0;
const newKey = () => `n${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * The Sheet: an alternative VIEW of the Tracker's own records (same line and activation ids, same versions, same save functions). It stages edits, shows a status for each cell,
 * and saves only when asked. Release, approval, removal, dispatch and publishing are never sheet edits: released rows are read only here and the Tracker keeps those controls.
 */
export function SheetView({ projectId, plan, extras, userId, readOnly, members, stock, today, filter, query, nameOfUser, onSwitchView }: SheetViewProps) {
  void nameOfUser;
  const model = useMemo(() => buildSheet(plan, extras, { readOnly, today, userId }), [plan, extras, readOnly, today, userId]);
  const ctx = useMemo<SheetContext>(() => ({ people: members, stock }), [members, stock]);
  const [state, dispatch] = useReducer(sheetReducer, initialSheetState);
  const [tab, setTab] = useState<SheetTab>(() => SHEET_TABS.find((t) => model.rows.some((r) => r.tab === t)) ?? "hardware");
  const [live, setLive] = useState("");
  const [pending, startSave] = useTransition();
  const wide = useWide();
  const busy = useRef(false);

  useEffect(() => { dispatch({ type: "rebase", rows: model.rows }); }, [model.rows]);

  const fresh = useMemo<SheetRow[]>(() => {
    const items = new Map(model.items.map((i) => [i.id, i]));
    return Object.values(state.newRows).sort((a, b) => a.order - b.order).flatMap((n) => { const it = items.get(n.itemId); return it ? [newRow(it, n.section, n.clientKey)] : []; });
  }, [model.items, state.newRows]);
  const [flt, setFlt] = useState<TrackerFilter>(filter);
  const groups = useMemo(() => groupsFor(model, tab, { filter: flt, query, fresh }), [model, tab, flt, query, fresh]);
  const allRows = useMemo(() => [...model.rows, ...fresh], [model.rows, fresh]);
  const counts = statusCounts(state);
  const sentence = statusSentence(counts);
  const sendable = counts.staged + counts.failed > 0;

  useEffect(() => {
    if (!hasUnsaved(counts)) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    // A client-side link (to Inputs, another view or page) does not fire beforeunload and would drop the staged edits: ask first, and stay if the person says so.
    const leave = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin || (to.pathname === window.location.pathname && to.search === window.location.search)) return;
      if (!window.confirm("You have Sheet edits that are not saved. If you leave now they are lost. Leave anyway?")) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", leave, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", leave, true); };
  }, [counts.staged, counts.failed, counts.conflict, counts.protected, counts.saving]); // eslint-disable-line react-hooks/exhaustive-deps

  const addRow = useCallback((item: SheetItem) => {
    const section = tab === "earlier" ? null : tab;
    if (!section) return;
    const clientKey = newKey();
    dispatch({ type: "add-row", clientKey, itemId: item.id, section });
    setLive(`A new row was added to ${item.title}. Type its requirement, then save`);
  }, [tab]);

  const save = useCallback(() => {
    if (busy.current) return;
    const batch = buildBatch(state);
    for (const p of batch.incomplete) dispatch({ type: "problem", clientKey: p.clientKey, message: p.message });
    if (batch.edits.length === 0) { setLive(batch.incomplete.length > 0 ? "Name each new row before saving" : "Nothing to save"); return; }
    busy.current = true;
    dispatch({ type: "saving", keys: batch.keys });
    setLive(`Saving ${batch.edits.length} change${batch.edits.length === 1 ? "" : "s"}`);
    startSave(async () => {
      const results: SheetResult[] = [];
      let failure: string | undefined;
      try {
        for (let at = 0; at < batch.edits.length; at += SHEET_MAX_EDITS) {
          const slice: SheetEdit[] = batch.edits.slice(at, at + SHEET_MAX_EDITS);
          const r = await applySheetEdits({ projectId, edits: slice });
          if (r.error) { failure = r.error; break; }
          results.push(...r.results);
        }
      } catch {
        failure = "The save could not be reached. Your changes are kept: check your connection and save again";
      }
      dispatch({ type: "results", results, failure });
      busy.current = false;
      const saved = results.filter((r) => r.status === "saved").length, bad = results.length - saved;   // a row saved without its language is "needs attention", never a plain success
      setLive(failure ? failure : bad === 0 ? `Saved ${saved} change${saved === 1 ? "" : "s"}` : `${saved} saved, ${bad} need attention`);
    });
  }, [state, projectId]);

  const tabCount = (t: SheetTab) => model.rows.filter((r) => r.tab === t).length;
  const editableSomething = !readOnly && (plan.can_manage || plan.my_sections.length > 0);
  const view = wide ? (
    <SheetGrid tab={tab} groups={groups} state={state} ctx={ctx} dispatch={dispatch} announce={setLive} onSave={save} onAddRow={addRow} newKey={newKey} items={model.items} />
  ) : (
    <SheetMobile tab={tab} groups={groups} state={state} ctx={ctx} dispatch={dispatch} announce={setLive} onAddRow={addRow} />
  );

  return (
    <div className="space-y-3" data-testid="sheet-view">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Sheet sections" className="flex flex-wrap gap-1">
          {SHEET_TABS.filter((t) => t !== "earlier" || tabCount(t) > 0).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} data-testid={`sheet-tab-${t}`}
              className={cn("min-h-11 rounded-md px-2.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9", tab === t ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground")}>
              {SHEET_TAB_LABELS[t]} <span className="tabular-nums text-os-ui font-normal">{tabCount(t)}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 sm:ml-auto">
          <Button type="button" variant="ghost" size="sm" className="min-h-11 gap-1 md:min-h-8" disabled={state.undo.length === 0} onClick={() => dispatch({ type: "undo" })} aria-label="Undo the last staged change" data-testid="sheet-undo"><Undo2 className="size-4" aria-hidden /> Undo</Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11 gap-1 md:min-h-8" disabled={state.redo.length === 0} onClick={() => dispatch({ type: "redo" })} aria-label="Redo" data-testid="sheet-redo"><Redo2 className="size-4" aria-hidden /> Redo</Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11 md:min-h-8" disabled={counts.total === 0 || counts.saving > 0} onClick={() => dispatch({ type: "discard-all" })} data-testid="sheet-discard">Discard all</Button>
          <Button type="button" size="sm" className="min-h-11 md:min-h-8" disabled={!sendable || pending} onClick={save} data-testid="sheet-save">{pending ? "Saving…" : `Save${counts.staged + counts.failed > 0 ? ` (${counts.staged + counts.failed})` : ""}`}</Button>
        </div>
      </div>
      <div role="group" aria-label="Show" className="flex flex-wrap gap-1" data-testid="sheet-filters">
        {TRACKER_FILTERS.map((f) => (
          <button key={f} type="button" aria-pressed={flt === f} onClick={() => setFlt(f)} data-testid={`sheet-filter-${f}`}
            className={cn("min-h-11 rounded-md px-2.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9", flt === f ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {TRACKER_FILTER_LABELS[f]} <span className="tabular-nums text-os-ui font-normal">{model.rows.filter((r) => rowMatches(r, f, query)).length}</span>
          </button>
        ))}
      </div>
      <p className="text-os-ui text-muted-foreground" data-testid="sheet-status">
        {editableSomething ? sentence : "You can look at the Sheet but not change it."}
        {" "}Release, removal and sending to the warehouse are not done here{onSwitchView ? <>: <button type="button" onClick={onSwitchView} className="underline underline-offset-2 hover:text-foreground">use the Tracker</button></> : ""}.
      </p>
      <div className="sr-only" role="status" aria-live="polite" data-testid="sheet-live">{live}</div>
      <SheetConflicts state={state} rows={allRows} dispatch={dispatch} />
      <SheetProblems state={state} rows={allRows} dispatch={dispatch} />
      <SheetNotices state={state} dispatch={dispatch} />
      {tab === "earlier" ? <p className="text-os-ui text-muted-foreground">Earlier plan: these requirements were made before the current sections and are read only here.</p> : null}
      {view}
    </div>
  );
}

