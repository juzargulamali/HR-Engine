"use client";

import { Button } from "@/components/ui/button";
import { SHEET_FIELD_LABELS, type SheetRow } from "@/lib/projects/delivery-plan/sheet/sheet-model";
import { STATUS_LABELS, type CellEdit, type SheetAction, type SheetState } from "@/lib/projects/delivery-plan/sheet/sheet-state";

const labelOf = (e: CellEdit, rows: ReadonlyMap<string, SheetRow>) => {
  const r = rows.get(e.rowId);
  return r ? `${r.lineKey === "New" ? "New row" : r.lineKey} ${r.display.description ?? ""}`.trim() : "A row";
};
const mineText = (e: CellEdit) => (e.clear ? "(empty)" : e.raw);

/**
 * When the server says a row changed since the person opened it, BOTH values are shown and nothing is overwritten until they choose: Keep mine stages the edit again against
 * the row's current version (it still needs Save), Use theirs drops the edit.
 */
export function SheetConflicts({ state, rows, dispatch }: { state: SheetState; rows: readonly SheetRow[]; dispatch: (a: SheetAction) => void }) {
  const list = Object.values(state.edits).filter((e) => e.status === "conflict");
  if (list.length === 0) return null;
  const byId = new Map(rows.map((r) => [r.rowId, r]));
  return (
    <section aria-labelledby="sheet-conflicts-h" className="rounded-lg border border-[hsl(var(--os-amber))] bg-[hsl(var(--os-amber)/0.10)] p-3" data-testid="sheet-conflicts">
      <h3 id="sheet-conflicts-h" className="text-sm font-medium">Someone else changed {list.length === 1 ? "this" : "these"} while you were editing</h3>
      <p className="mt-0.5 text-os-ui text-muted-foreground">Nothing was overwritten. For each one, keep your value or take theirs.</p>
      <ul className="mt-2 space-y-2">
        {list.map((e) => (
          <li key={e.key} className="rounded-md border border-border bg-background p-2" data-testid={`conflict-${e.key}`}>
            <p dir="auto" className="text-os-ui font-medium">{labelOf(e, byId)} · {SHEET_FIELD_LABELS[e.field]}</p>
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-os-ui">
              <dt className="text-muted-foreground">Theirs</dt><dd dir="auto" data-testid="conflict-theirs">{e.theirs?.label || "(empty)"}</dd>
              <dt className="text-muted-foreground">Yours</dt><dd dir="auto" data-testid="conflict-mine">{mineText(e)}</dd>
            </dl>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={() => dispatch({ type: "resolve", key: e.key, choice: "mine" })} aria-label={`Keep mine for ${SHEET_FIELD_LABELS[e.field]} of ${labelOf(e, byId)}`}>Keep mine</Button>
              <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={() => dispatch({ type: "resolve", key: e.key, choice: "theirs" })} aria-label={`Use theirs for ${SHEET_FIELD_LABELS[e.field]} of ${labelOf(e, byId)}`}>Use theirs</Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Every cell that did not save, with the reason in words and a way to drop it. The text stays in the cell until the person discards it. */
export function SheetProblems({ state, rows, dispatch }: { state: SheetState; rows: readonly SheetRow[]; dispatch: (a: SheetAction) => void }) {
  const list = Object.values(state.edits).filter((e) => e.status === "failed" || e.status === "protected");
  if (list.length === 0) return null;
  const byId = new Map(rows.map((r) => [r.rowId, r]));
  return (
    <section aria-labelledby="sheet-problems-h" className="rounded-lg border border-[hsl(var(--os-red))] bg-[hsl(var(--os-red)/0.08)] p-3" data-testid="sheet-problems">
      <h3 id="sheet-problems-h" className="text-sm font-medium">{list.length} {list.length === 1 ? "change was" : "changes were"} not saved</h3>
      <p className="mt-0.5 text-os-ui text-muted-foreground">Your text is kept. Correct it and save again, or discard it.</p>
      <ul className="mt-2 space-y-1.5">
        {list.map((e) => (
          <li key={e.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-os-ui" data-testid={`problem-${e.key}`}>
            <span dir="auto" className="min-w-0 flex-1"><span className="font-medium">{labelOf(e, byId)} · {SHEET_FIELD_LABELS[e.field]}</span> ({STATUS_LABELS[e.status]}): {e.message ?? "not saved"}</span>
            <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-8" onClick={() => dispatch({ type: "discard", keys: [e.key] })} aria-label={`Discard ${SHEET_FIELD_LABELS[e.field]} of ${labelOf(e, byId)}`}>Discard</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Rows that were saved but need a fix (their language was not set). They stay until dismissed, after the plan refreshes and the typed row is gone, and say to correct the existing row, not add it again. */
export function SheetNotices({ state, dispatch }: { state: SheetState; dispatch: (a: SheetAction) => void }) {
  if (state.notices.length === 0) return null;
  return (
    <section role="alert" aria-labelledby="sheet-notices-h" className="rounded-lg border border-[hsl(var(--os-amber,var(--os-red)))] bg-[hsl(var(--os-red)/0.08)] p-3" data-testid="sheet-notices">
      <h3 id="sheet-notices-h" className="text-sm font-medium">{state.notices.length} {state.notices.length === 1 ? "row was" : "rows were"} saved but still {state.notices.length === 1 ? "needs" : "need"} a fix</h3>
      <ul className="mt-2 space-y-1.5">
        {state.notices.map((n) => (
          <li key={n.lineId} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-os-ui" data-testid={`notice-${n.lineId}`}>
            <span dir="auto" className="min-w-0 flex-1">{n.message}</span>
            <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-8" onClick={() => dispatch({ type: "dismiss-notice", lineId: n.lineId })} data-testid={`notice-dismiss-${n.lineId}`}>Dismiss</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
