"use client";

import { useRef, useState, useTransition } from "react";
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
/** One person's unsaved row: what was typed, what was stored when typing began, and the reason typed for this person. */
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
  // A reason belongs to one person's entry. It is never read from, or copied to, another row on its own: filtering, row order, editing another
  // row and identical wording share nothing. The only sharing is the button below, which names the entries it fills.
  const reasonOf = (r: Row) => draftOf(r)?.reason ?? "";
  const reasonOk = (r: Row) => { const n = reasonOf(r).trim().length; return n >= 3 && n <= 500; };
  const blank = needingReason.filter((r) => !reasonOf(r).trim());
  const sharedKey = `attendance-shared|${userId}|${companyId}|${workDate}`;
  const shared = readDraft<string>(sharedKey) ?? "";
  const reasonInputs = useRef(new Map<string, HTMLInputElement>());
  const [asked, setAsked] = useState<string | null>(null);
  const reasonLabel = (r: Row) => (r.existingEntry ? `Reason for changing the existing entry of ${r.name}` : `Reason for the entry of ${r.name}`);
  const shown = new Set(rows.map((r) => r.employeeId));
  const hidden = countDrafts(`${scope}|`, (k) => !shown.has(k.slice(scope.length + 1)));

  function updateRow(r: Row, patch: Partial<Entry>) {
    const prev = draftOf(r);
    const next: RowDraft = { ...(prev ?? { ...stored(r), base: stored(r), reason: "" }), ...patch };
    // A row put back as it was stored is no longer a draft (a clock conflict stays one: saving it clears the conflict).
    writeDraft(key(r.employeeId), same(next, stored(r)) && !r.presenceConflict ? undefined : next);
  }

  function writeReason(r: Row, text: string) {
    writeDraft(key(r.employeeId), { ...draftOf(r)!, reason: text });
  }

  /** Fills only the entries on screen that have no reason yet, once. A reason already typed is never replaced and a later entry gets nothing. */
  function applyShared() {
    if (shared.trim().length < 3) return;
    for (const r of blank) writeReason(r, shared);
    writeDraft(sharedKey, undefined);
  }

  function handleSave() {
    if (toSend.length === 0) {
      setResult({ error: "Nothing to save — no rows were changed.", creditedCount: 0 });
      return;
    }
    const unready = needingReason.filter((r) => !reasonOk(r));
    if (unready.length > 0) {
      const first = rows.find((r) => unready.includes(r))!;
      const what = first.existingEntry ? `changing the existing entry of ${first.name}` : `recording an absence, leave or part of a day for ${first.name}`;
      const more = unready.length > 1 ? ` ${unready.length - 1} more ${unready.length === 2 ? "entry needs" : "entries need"} a reason too.` : "";
      setAsked(first.employeeId);
      setResult({ error: `Give the reason for ${what}, 3 to 500 characters. Nothing was saved.${more}`, creditedCount: 0 });
      reasonInputs.current.get(first.employeeId)?.focus();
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
          reason: needingReason.includes(r) ? reasonOf(r).trim() : undefined,
        },
      };
    });
    setResult(null);
    setAsked(null);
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
        if (!outcome.error) {
          for (const s of sent) if (readDraft(s.key) === s.draft) writeDraft(s.key, undefined);
          writeDraft(sharedKey, undefined);
        }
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
        <div className="max-w-md space-y-3" data-testid="register-reason">
          {rows.filter((r) => needingReason.includes(r)).map((r) => {
            const id = `register-reason-${r.employeeId}`;
            const wrong = asked === r.employeeId && !reasonOk(r);
            return (
              <div key={r.employeeId} className="space-y-1.5">
                <Label htmlFor={id}>{reasonLabel(r)}</Label>
                <Input
                  id={id}
                  ref={(el) => { if (el) reasonInputs.current.set(r.employeeId, el); else reasonInputs.current.delete(r.employeeId); }}
                  value={reasonOf(r)}
                  onChange={(e) => writeReason(r, e.target.value)}
                  maxLength={500}
                  required
                  aria-invalid={wrong || undefined}
                  aria-describedby={wrong ? `${id}-need` : undefined}
                />
                {wrong ? <p id={`${id}-need`} className="text-sm text-destructive">Give {r.name}&apos;s reason, at least 3 characters.</p> : null}
              </div>
            );
          })}
          {blank.length > 1 ? (
            <div className="space-y-1.5 rounded-md border border-border p-3" data-testid="register-shared-reason">
              <Label htmlFor="register-shared">One reason for several entries (optional)</Label>
              <Input id="register-shared" value={shared} onChange={(e) => writeDraft(sharedKey, e.target.value || undefined)} maxLength={500} aria-describedby="register-shared-scope" />
              <p id="register-shared-scope" className="text-sm text-muted-foreground">Fills only the entries with no reason yet: {blank.map((r) => r.name).join(", ")}.</p>
              <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={applyShared} disabled={shared.trim().length < 3}>Use for these {blank.length} entries</Button>
            </div>
          ) : null}
          <p className="text-sm text-muted-foreground">Kept with the old and new values, your name and the time. Each employee can read the reason on their own entry.</p>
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
