"use client";

import { useState, useTransition } from "react";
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

export function BulkAttendanceForm({ workDate, rows, isRecoveryDay }: { workDate: string; rows: Row[]; isRecoveryDay: boolean }) {
  const [edits, setEdits] = useState(
    () => new Map(rows.map((r) => [r.employeeId, { status: r.status, workMode: r.workMode ?? "", hoursWorked: r.hoursWorked ?? "" }])),
  );
  // Which employees the admin actually touched this session — Save All only
  // sends these, never every row in the register. Without this, opening a
  // day and clicking Save without changing anything wrote a 'not_recorded'
  // attendance_records row for every single employee, even ones nobody
  // looked at, contradicting the "not recorded" default's own meaning
  // (no row at all).
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ error: string | null; creditedCount: number; heldCount?: number } | null>(null);
  const [reason, setReason] = useState("");

  // A row is sent only when it differs from what is stored (or HR touched one with a clock conflict, which saving clears).
  const differs = (r: Row) => {
    const e = edits.get(r.employeeId)!;
    const hours = (v: string | number | null) => (v === null || v === "" ? null : Number(v));
    return e.status !== r.status || e.workMode !== (r.workMode ?? "") || hours(e.hoursWorked) !== hours(r.hoursWorked);
  };
  const toSend = rows.filter((r) => touched.has(r.employeeId) && (differs(r) || !!r.presenceConflict));
  const corrections = toSend.filter((r) => r.existingEntry && differs(r));
  // A first entry that records an absence, leave or part of a day also needs its reason: it is either held for the employee's review or, where the records show nothing is lost, kept with a private notice.
  const firstNeedingReason = toSend.filter((r) => !r.existingEntry && ["absent", "partial_day", "leave"].includes(edits.get(r.employeeId)!.status));
  const needingReason = [...corrections, ...firstNeedingReason];

  function updateRow(employeeId: string, patch: Partial<{ status: string; workMode: string; hoursWorked: string }>) {
    setEdits((prev) => {
      const next = new Map(prev);
      next.set(employeeId, { ...next.get(employeeId)!, ...patch });
      return next;
    });
    setTouched((prev) => new Set(prev).add(employeeId));
  }

  function handleSave() {
    if (toSend.length === 0) {
      setResult({ error: "Nothing to save — no rows were changed.", creditedCount: 0 });
      return;
    }
    if (needingReason.length > 0 && reason.trim().length < 3) {
      setResult({ error: corrections.length > 0 ? "Give the reason for changing an existing entry. Nothing was saved." : "Give the reason for recording an absence, leave or part of a day. Nothing was saved.", creditedCount: 0 });
      return;
    }

    startTransition(async () => {
      // isRecoveryDay is only ever used here to explain the badge in the
      // table below — record_attendance_and_recovery() re-derives whether
      // today is actually a recovery day (and whether a status of
      // 'present' on it actually earns anything, per policy) itself; this
      // form never asserts either one.
      const outcome = await bulkRecordAttendance({
        workDate,
        rows: toSend.map((r) => {
          const edit = edits.get(r.employeeId)!;
          return {
            employeeId: r.employeeId,
            status: edit.status,
            workMode: edit.workMode === "" ? undefined : edit.workMode,
            hoursWorked: edit.hoursWorked === "" ? undefined : Number(edit.hoursWorked),
            reason: needingReason.includes(r) ? reason.trim() : undefined,
          };
        }),
      });
      setResult(outcome);
      if (!outcome.error) {
        setTouched(new Set());
        setReason("");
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
            const edit = edits.get(r.employeeId)!;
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
                </TableCell>
                <TableCell>
                  <Select
                    aria-label={`Status for ${r.name}`}
                    value={edit.status}
                    onChange={(e) => updateRow(r.employeeId, { status: e.target.value })}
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
                    onChange={(e) => updateRow(r.employeeId, { workMode: e.target.value })}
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
                    onChange={(e) => updateRow(r.employeeId, { hoursWorked: e.target.value })}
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
          <Input id="register-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required />
          <p className="text-sm text-muted-foreground">Kept with the old and new values, your name and the time. The employee can read it.</p>
        </div>
      ) : null}

      {result?.error ? <Alert variant="destructive">{result.error}</Alert> : null}
      {result && !result.error ? (
        <Alert variant="success">
          Saved.{result.heldCount ? ` ${result.heldCount} change(s) that could cost pay or days are not applied: sent for the employee's review.` : ""}{result.creditedCount > 0 ? ` ${result.creditedCount} recovery credit request(s) submitted for approval.` : ""}
        </Alert>
      ) : null}

      <Button type="button" onClick={handleSave} disabled={pending}>
        {pending ? "Saving…" : "Save all"}
      </Button>
    </div>
  );
}
