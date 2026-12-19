"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cents, days, parseFigure, reversedDatesProblem } from "@/lib/hr/leaveBalances";

export interface BreakdownDraft { days: string; earned: string; expiry: string; note: string }
export const emptyRow = (): BreakdownDraft => ({ days: "", earned: "", expiry: "", note: "" });

/** Drafts to the action's rows. Rows with a bad amount keep days 0 so the server-side check names them. */
export function draftsToRows(rows: readonly BreakdownDraft[]) {
  return rows.map((r) => ({ days: typeof parseFigure(r.days) === "number" ? (parseFigure(r.days) as number) : 0, earned_date: r.earned || null, expiry_date: r.expiry || null, note: r.note.trim() || null }));
}

/**
 * Rows of "days + the date they were earned, or the documented expiry date" that must add up to the amount being classified. Stacked on a phone (one labelled field
 * per line, 44px touch targets). The remaining-to-allocate line is a live region so the figure is announced as rows change.
 */
export function BreakdownEditor({ idPrefix, rows, onChange, target, disabled }: { idPrefix: string; rows: BreakdownDraft[]; onChange: (rows: BreakdownDraft[]) => void; target: number; disabled?: boolean }) {
  const allocated = rows.reduce((s, r) => s + cents(typeof parseFigure(r.days) === "number" ? (parseFigure(r.days) as number) : 0), 0) / 100;
  const left = Math.round((target - allocated) * 100) / 100;
  const set = (i: number, patch: Partial<BreakdownDraft>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-3" data-testid={`${idPrefix}-breakdown`}>
      {rows.map((r, i) => (
        <fieldset key={i} className="space-y-2 rounded-md border border-border p-3" disabled={disabled}>
          <legend className="px-1 text-sm font-medium">Row {i + 1}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-days-${i}`}>Days</Label>
              <Input id={`${idPrefix}-days-${i}`} className="h-11" type="number" inputMode="decimal" min={0} step={0.5} value={r.days} onChange={(e) => set(i, { days: e.target.value })} data-testid={`${idPrefix}-days-${i}`} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-earned-${i}`}>Date earned</Label>
              <Input id={`${idPrefix}-earned-${i}`} className="h-11" type="date" value={r.earned} onChange={(e) => set(i, { earned: e.target.value })} data-testid={`${idPrefix}-earned-${i}`} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-expiry-${i}`}>Or documented expiry date</Label>
              <Input id={`${idPrefix}-expiry-${i}`} className="h-11" type="date" value={r.expiry} onChange={(e) => set(i, { expiry: e.target.value })} data-testid={`${idPrefix}-expiry-${i}`} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-note-${i}`}>Note (optional)</Label>
              <Input id={`${idPrefix}-note-${i}`} className="h-11" maxLength={200} value={r.note} onChange={(e) => set(i, { note: e.target.value })} />
            </div>
          </div>
          {reversedDatesProblem({ earned_date: r.earned, expiry_date: r.expiry }, i + 1) ? <p className="text-sm text-destructive" role="alert" data-testid={`${idPrefix}-row-problem-${i}`}>{reversedDatesProblem({ earned_date: r.earned, expiry_date: r.expiry }, i + 1)}</p> : null}
          {rows.length > 1 ? (
            <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove row {i + 1}</Button>
          ) : null}
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={disabled} onClick={() => onChange([...rows, emptyRow()])}>Add a row</Button>
        <p className="text-sm" role="status" aria-live="polite" data-testid={`${idPrefix}-allocated`}>
          {days(allocated)} of {days(target)} classified{left === 0 ? ": matches." : left > 0 ? `, ${days(left)} still to allocate.` : `, ${days(-left)} too many.`}
        </p>
      </div>
    </div>
  );
}
