"use client";

import { useState, useTransition } from "react";
import { countDrafts, isSaving, readDraft, setSaving, useDraftStore, writeDraft } from "@/lib/forms/memory-drafts";
import { bulkRecordAttendance } from "@/lib/actions/attendance";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";

interface Row {
  employeeId: string;
  name: string;
  status: string;
  workMode: string | null;
  hoursWorked: string | null;
  /** True while this employee is still clocked in (self-clock, hours not
   * final yet) for this day — see sync_attendance_presence_for_day() in
   * schema.sql. Shown instead of a blank Hours cell; HR can still type a
   * value here to override it. */
  isClockedIn: boolean;
  /** Set when self-clock activity exists for this day but a manual/import/
   * biometric entry already recorded something else — self-clock never
   * overwrote it, this just surfaces that for HR to review and reconcile
   * (saving this row, as normal, clears it). */
  presenceConflict: string | null;
  /** An entry someone typed or imported is already stored: changing it needs a reason, and the old values are kept. */
  existingEntry?: boolean;
}

type Entry = { status: string; workMode: string; hoursWorked: string };
/** One person's unsaved row: what was typed, what was stored when typing began, and the reason typed while this row was on screen. */
type RowDraft = Entry & { base: Entry; reason: string };

const stored = (r: Row): Entry => ({ status: r.status, workMode: r.workMode ?? "", hoursWorked: r.hoursWorked ?? "" });
const hours = (v: string | number | null) => (v === null || v === "" ? null : Number(v));
const same = (a: Entry, b: Entry) => a.status === b.status && a.workMode === b.workMode && hours(a.hoursWorked) === hours(b.hoursWorked);
/** A first entry that records an absence, leave or part of a day needs its reason: it is either held for the employee's review or, where the records show nothing is lost, kept with a private notice. */
const firstNeedsReason = (r: Row, e: Entry) => !r.existingEntry && ["absent", "partial_day", "leave"].includes(e.status);

export function BulkAttendanceForm({ userId, companyId, workDate, rows, isRecoveryDay }: { userId: string; companyId: string; workDate: string; rows: Row[]; isRecoveryDay: boolean }) {
  // Only rows the admin actually touched have a draft, and Save All only sends those, never every row in the register. Without this, opening a
  // day and clicking Save without changing anything wrote a 'not_recorded' attendance_records row for every single employee, even ones nobody
  // looked at, contradicting the "not recorded" default's own meaning (no row at all).
  // Drafts live outside this component, one per user, company, date and employee, so a Show or name filter drawing the register again loses nothing.
  useDraftStore();
  const scope = `attendance|${userId}|${companyId}|${workDate}`;
  const key = (employeeId: string) => `${scope}|${employeeId}`;
  const draftOf = (r: Row) => readDraft<RowDraft>(key(r.employeeId));
  const entryOf = (r: Row): Entry => draftOf(r) ?? stored(r);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ error: string | null; creditedCount: number; heldCount?: number } | null>(null);
  const busy = pending || isSaving(scope);

  // A row is sent only when it differs from what is stored (or HR touched one with a clock conflict, which saving clears). Rows the filter hides are never sent.
  const differs = (r: Row) => !same(entryOf(r), stored(r));
  const toSend = rows.filter((r) => !!draftOf(r) && (differs(r) || !!r.presenceConflict));
  const corrections = toSend.filter((r) => r.existingEntry && differs(r));
  const firstNeedingReason = toSend.filter((r) => !r.existingEntry && firstNeedsReason(r, entryOf(r)));
  const needingReason = [...corrections, ...firstNeedingReason];
  // One box for the rows on screen. It shows a reason only when they agree, and only reasons typed for rows on screen, never one typed for a hidden person.
  const typed = [...new Set(needingReason.map((r) => draftOf(r)!.reason).filter(Boolean))];
  const reason = typed.length === 1 ? typed[0]! : "";
  const reasonFor = (r: Row) => draftOf(r)!.reason || reason;
  const shown = new Set(rows.map((r) => r.employeeId));
  const hidden = countDrafts(`${scope}|`, (k) => !shown.has(k.slice(scope.length + 1)));

  function updateRow(r: Row, patch: Partial<Entry>) {
    const prev = draftOf(r);
    const next: RowDraft = { ...(prev ?? { ...stored(r), base: stored(r), reason: "" }), ...patch };
    // The reason on screen covers a row only at the moment that row comes to need one, while the person can see it said for it.
    const needs = (e: Entry) => (r.existingEntry && !same(e, stored(r))) || (!r.existingEntry && firstNeedsReason(r, e));
    if (!next.reason && needs(next)) next.reason = reason;
    // A row put back as it was stored is no longer a draft (a clock conflict stays one: saving it clears the conflict).
    writeDraft(key(r.employeeId), same(next, stored(r)) && !r.presenceConflict ? undefined : next);
  }

  function writeReason(text: string) {
    for (const r of needingReason) writeDraft(key(r.employeeId), { ...draftOf(r)!, reason: text });
  }

  function handleSave() {
    if (toSend.length === 0) {
      setResult({ error: "Nothing to save — no rows were changed.", creditedCount: 0 });
      return;
    }
    if (needingReason.some((r) => reasonFor(r).trim().length < 3)) {
      setResult({ error: corrections.length > 0 ? "Give the reason for changing an existing entry. Nothing was saved." : "Give the reason for recording an absence, leave or part of a day. Nothing was saved.", creditedCount: 0 });
      return;
    }

    const sent = toSend.map((r) => {
      const edit = entryOf(r);
      return {
        key: key(r.employeeId),
        draft: draftOf(r),
        row: {
          employeeId: r.employeeId,
          status: edit.status,
          workMode: edit.workMode === "" ? undefined : edit.workMode,
          hoursWorked: edit.hoursWorked === "" ? undefined : Number(edit.hoursWorked),
          reason: needingReason.includes(r) ? reasonFor(r).trim() : undefined,
        },
      };
    });
    setResult(null);
    setSaving(scope, true);
    startTransition(async () => {
      // isRecoveryDay is only ever used here to explain the badge in the
      // table below — record_attendance_and_recovery() re-derives whether
      // today is actually a recovery day (and whether a status of
      // 'present' on it actually earns anything, per policy) itself; this
      // form never asserts either one.
      try {
        const outcome = await bulkRecordAttendance({ workDate, rows: sent.map((s) => s.row) });
        setResult(outcome);
        // Only what was sent is cleared, and only if it was not typed over while the save was on its way. Hidden drafts stay.
        if (!outcome.error) for (const s of sent) if (readDraft(s.key) === s.draft) writeDraft(s.key, undefined);
      } finally {
        setSaving(scope, false);
      }
    });
  }

  return (
    <div className="space-y-4">
      <Table stack>
        <TableHeader>
          <TableRow>
            <TableHead>Employee</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Work mode</TableHead>
            <TableHead>Hours</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const edit = entryOf(r);
            const draft = draftOf(r);
            return (
              <TableRow key={r.employeeId}>
                <TableCell className="font-medium">
                  {r.name}
                  {r.presenceConflict ? (
                    <span
                      title={r.presenceConflict}
                      className="ml-1.5 inline-flex cursor-help items-center text-warning"
                      aria-label={`Presence conflict: ${r.presenceConflict}`}
                    >
                      ⚠
                    </span>
                  ) : null}
                  {draft && !same(draft.base, stored(r)) ? (
                    <p className="whitespace-normal text-sm text-warning" data-testid={`register-changed-${r.employeeId}`}>The saved entry changed since you typed this. Check it before saving.</p>
                  ) : null}
                </TableCell>
                <TableCell>
                  <Select
                    aria-label={`Status for ${r.name}`}
                    value={edit.status}
                    onChange={(e) => updateRow(r, { status: e.target.value })}
                    className="h-8 w-36 text-sm"
                  >
                    <option value="not_recorded">Not recorded</option>
                    <option value="present">Present</option>
                    <option value="absent">Absent</option>
                    <option value="leave">Leave</option>
                    <option value="partial_day">Partial day</option>
                  </Select>
                </TableCell>
                <TableCell>
                  <Select
                    aria-label={`Work mode for ${r.name}`}
                    value={edit.workMode}
                    onChange={(e) => updateRow(r, { workMode: e.target.value })}
                    className="h-8 w-36 text-sm"
                  >
                    <option value="">—</option>
                    <option value="office">Office</option>
                    <option value="client_site">Client site</option>
                    <option value="work_from_home">Work from home</option>
                    <option value="field_work">Field work</option>
                    <option value="business_travel">Business travel</option>
                  </Select>
                </TableCell>
                <TableCell>
                  {r.isClockedIn && edit.hoursWorked === "" ? (
                    <Badge variant="success" className="mb-1">
                      Clocked in{r.workMode ? ` — ${r.workMode}` : ""}
                    </Badge>
                  ) : null}
                  <Input
                    aria-label={`Hours for ${r.name}`}
                    type="number"
                    step="0.25"
                    min="0"
                    max="24"
                    value={edit.hoursWorked}
                    onChange={(e) => updateRow(r, { hoursWorked: e.target.value })}
                    className="h-8 w-20 text-sm"
                  />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      {isRecoveryDay ? (
        <p className="text-sm text-muted-foreground">
          Anyone marked Present today may earn a recovery day, per your country&apos;s policy — the exact credit (or
          whether one applies at all) is decided when you save, not shown here in advance.
        </p>
      ) : null}

      {needingReason.length > 0 ? (
        <div className="max-w-md space-y-1.5" data-testid="register-reason">
          <Label htmlFor="register-reason">
            {firstNeedingReason.length === 0
              ? `Reason for changing ${corrections.length === 1 ? `the existing entry of ${corrections[0]!.name}` : `${corrections.length} existing entries`}`
              : `Reason for ${needingReason.length === 1 ? `the entry of ${needingReason[0]!.name}` : `${needingReason.length} entries`}`}
          </Label>
          <Input id="register-reason" value={reason} onChange={(e) => writeReason(e.target.value)} maxLength={500} required />
          {typed.length > 1 ? <p className="text-sm text-muted-foreground">These entries have different reasons typed. Each keeps its own unless you type a new one here.</p> : null}
          <p className="text-sm text-muted-foreground">Kept with the old and new values, your name and the time. The employee can read it.</p>
        </div>
      ) : null}

      {result?.error ? <Alert variant="destructive">{result.error}</Alert> : null}
      {result && !result.error ? (
        <Alert variant="success">
          Saved.{result.heldCount ? ` ${result.heldCount} change(s) that could cost pay or days are not applied: sent for the employee's review.` : ""}{result.creditedCount > 0 ? ` ${result.creditedCount} recovery credit request(s) submitted for approval.` : ""}
        </Alert>
      ) : null}

      {hidden > 0 ? (
        <p role="status" className="text-sm text-muted-foreground" data-testid="register-hidden-drafts">
          {hidden === 1 ? "1 unsaved change is" : `${hidden} unsaved changes are`} hidden by the filter. {hidden === 1 ? "It is" : "They are"} kept here and not saved with these.
        </p>
      ) : null}

      <Button type="button" onClick={handleSave} disabled={busy}>
        {busy ? "Saving…" : "Save all"}
      </Button>
    </div>
  );
}
