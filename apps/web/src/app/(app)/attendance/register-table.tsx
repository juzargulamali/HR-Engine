"use client";

import { Fragment, useState } from "react";
import { formatHoursMinutes, reviewFlagLabel, workModeLabel, CLASSIFICATION_LABELS, RECOVERY_SUMMARY_LABELS } from "@/lib/recovery/labels";
import { attendanceDayLabel, DAY_LABEL_TONE } from "@/lib/hr/attendance-status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { ClockStatus } from "@/components/attendance/clock-status";
import { AddMissingAttendanceForm, CorrectSessionForm } from "./edit-panels";
import { ResolveOpenSessionForm } from "./resolve-open-session";
import { REVIEWED_LABELS, REVIEW_STATUS_UNKNOWN_TEXT } from "@/lib/attendance/leave-review-status";
import { LeaveDayReviewPanel } from "./leave-day-review-panel";
import { leaveOverlapReason, openSessionCue } from "@/lib/attendance/open-session";
import type { Colleague, RegisterDetail, RegisterRowView } from "./register-types";


function fmtTime(iso: string | null, timeZone: string): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}
function fmtDateTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function recoveryVariant(summary: string): "success" | "warning" | "secondary" | "outline" {
  if (summary === "approved") return "success";
  if (summary === "needs_review") return "warning";
  if (summary === "none") return "outline";
  return "secondary";
}

export function RegisterTable({
  rows,
  details,
  colleagues,
  workDate,
  canEdit,
  isRestDay = false,
  focusEmployeeId = null,
  nowIso,
  resolveSessionId = null,
  resolveGone = false,
}: {
  rows: RegisterRowView[];
  details: Record<string, RegisterDetail>;
  colleagues: Colleague[];
  workDate: string;
  canEdit: boolean;
  /** The date is a weekly rest day or public holiday for this company's country: a day with nothing recorded then says "Rest day", not "No record". */
  isRestDay?: boolean;
  /** The employee a link (the HR queue, the profile) asked for: their row is open and marked when the page loads. */
  focusEmployeeId?: string | null;
  /** The server's "now" for this render: the Resolve cue's age is computed from it and the session's clock-in only. */
  nowIso: string;
  /** A link from the missed-clock alert named this session: Resolve opens on it (and only on it) when the page loads. */
  resolveSessionId?: string | null;
  /** A link named a session that is no longer open (closed, or replaced by a newer one): a notice, never a different session. */
  resolveGone?: boolean;
}) {
  const initialResolve = resolveSessionId ? rows.find((r) => r.openSession?.id === resolveSessionId) : undefined;
  // Only a page that LOADED with a stale link says so: after HR's own save the session is of course no longer open, and that must not read as a problem.
  const [goneAtLoad] = useState(resolveGone);
  const [open, setOpen] = useState<string | null>(focusEmployeeId ?? initialResolve?.employeeId ?? null);
  const [editing, setEditing] = useState<string | null>(null);
  // The session being resolved is held here (id and clock-in as they were when Resolve was opened), so the panel survives the register refreshing after the save.
  // It is shown ABOVE the table, not inside a row: after the save the person may leave a filtered view (for example Needs review) on the refresh, and the panel with Done and
  // the later-date shortcuts must stay until HR presses Done.
  type Resolving = { employeeId: string; name: string; timeZone: string; session: { id: string; clockIn: string } };
  const [resolving, setResolving] = useState<Resolving | null>(
    initialResolve?.openSession ? { employeeId: initialResolve.employeeId, name: initialResolve.name, timeZone: initialResolve.timeZone, session: initialResolve.openSession } : null,
  );

  // The leave day under review (request and local date), held here and shown above the table like the Resolve panel, so the register's date, filters and scroll stay.
  const [reviewing, setReviewing] = useState<{ requestId: string; localDate: string } | null>(null);

  const cue = (r: RegisterRowView) => openSessionCue(r.openSession?.clockIn ?? r.openSince, nowIso, r.timeZone);
  const dayLabel = (r: RegisterRowView) => attendanceDayLabel({ status: r.attendanceStatus, onLeave: r.onLeave, hasClockEvidence: r.sessionCount > 0, isRestDay });

  return (
    <>
    {resolving ? (
      <div className="mb-4">
        <ResolveOpenSessionForm
          key={resolving.session.id}
          employeeId={resolving.employeeId}
          employeeName={resolving.name}
          session={resolving.session}
          timeZone={resolving.timeZone}
          colleagues={colleagues}
          onDone={() => setResolving(null)}
        />
      </div>
    ) : goneAtLoad ? (
      <Alert data-testid="resolve-session-gone" className="mb-4">That session is no longer open: it was already closed or replaced, so nothing is shown to resolve. A newer session is never resolved in its place.</Alert>
    ) : null}
    {reviewing ? (
      <div className="mb-4">
        <LeaveDayReviewPanel key={`${reviewing.requestId}:${reviewing.localDate}`} requestId={reviewing.requestId} localDate={reviewing.localDate} onDone={() => setReviewing(null)} />
      </div>
    ) : null}
    <Table stack>
      <TableHeader>
        <TableRow>
          <TableHead>Employee</TableHead>
          <TableHead>Clock status</TableHead>
          <TableHead>Attendance for {workDate}</TableHead>
          <TableHead>Work mode</TableHead>
          <TableHead>First clock-in</TableHead>
          <TableHead>Last clock-out</TableHead>
          <TableHead>Recorded hours</TableHead>
          <TableHead>Recovery / review</TableHead>
          <TableHead>{canEdit ? "Edit" : ""}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => {
          const detail = details[r.employeeId];
          const expanded = open === r.employeeId;
          const hasEvidence = r.sessionCount > 0 || (detail?.windows.length ?? 0) > 0;
          return (
            <Fragment key={r.employeeId}>
              <TableRow data-employee-id={r.employeeId} id={`row-${r.employeeId}`} className={r.employeeId === focusEmployeeId ? "bg-primary/5 ring-1 ring-primary/40" : undefined} aria-current={r.employeeId === focusEmployeeId ? "true" : undefined}>
                <TableCell className="font-medium">
                  <button
                    type="button"
                    className="break-words text-left hover:underline disabled:no-underline in-[.os-signature]:pointer-coarse:min-h-[40px]"
                    aria-expanded={expanded}
                    aria-controls={`detail-${r.employeeId}`}
                    onClick={() => setOpen(expanded ? null : r.employeeId)}
                  >
                    <span aria-hidden>{expanded ? "▾ " : "▸ "}</span>
                    {r.name}
                  </button>
                </TableCell>
                <TableCell>
                  <ClockStatus status={r.clockStatus} />
                  {r.clockStatus === "clocked_in" && r.openSince ? (
                    cue(r) ? (
                      <div className="mt-1 flex flex-col items-start gap-1" data-testid="open-cue">
                        <div className="text-sm text-warning">{cue(r)!.since} · {cue(r)!.open}</div>
                        {canEdit && r.openSession ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="resolve-button"
                            onClick={() => {
                              setOpen(r.employeeId);
                              setResolving({ employeeId: r.employeeId, name: r.name, timeZone: r.timeZone, session: r.openSession! });
                            }}
                          >
                            Resolve
                          </Button>
                        ) : null}
                      </div>
                    ) : (
                      <div className="text-sm text-muted-foreground">since {fmtTime(r.openSince, r.timeZone)}</div>
                    )
                  ) : null}
                </TableCell>
                <TableCell>
                  <div className="flex min-w-0 flex-col items-start gap-1 max-md:items-end">
                    <Badge variant={DAY_LABEL_TONE[dayLabel(r)]} data-testid="day-label">{dayLabel(r)}</Badge>
                    {r.attendanceSource && r.attendanceSource !== "self_clock" ? (
                      <div className="text-sm text-muted-foreground">
                        Manual entry{r.manualHours != null ? ` · ${r.manualHours} h` : ""}
                      </div>
                    ) : null}
                    {r.presenceConflict ? (
                      <div className="text-sm text-warning" title={r.presenceConflict}>
                        Manual and clock records differ, review
                      </div>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell>{r.workModes.length > 0 ? r.workModes.map(workModeLabel).join(", ") : "—"}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">{fmtTime(r.firstClockIn, r.timeZone)}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">{r.clockStatus === "clocked_in" ? "—" : fmtTime(r.lastClockOut, r.timeZone)}</TableCell>
                <TableCell className="tabular-nums">
                  {r.sessionCount === 0 ? (
                    "—"
                  ) : (
                    <>
                      {formatHoursMinutes(r.recordedSeconds)}
                      {r.isProvisional ? <div className="text-sm text-muted-foreground">so far — still clocked in</div> : null}
                    </>
                  )}
                  {r.hrRecorded ? <div className="text-sm text-muted-foreground">Recorded by HR</div> : null}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap items-center gap-1">
                    {r.recoverySummary !== "none" ? (
                      <Badge variant={recoveryVariant(r.recoverySummary)}>{RECOVERY_SUMMARY_LABELS[r.recoverySummary]}</Badge>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                    {r.openAlertCount > 0 ? <Badge variant="warning">HR alert</Badge> : null}
                  </div>
                  {r.leaveOverlap && r.leaveReview?.kind === "decided" ? (
                    <div className="mt-1 text-sm text-muted-foreground" data-testid="leave-reviewed">
                      {REVIEWED_LABELS[r.leaveReview.decision]}. {leaveOverlapReason(r.leaveOverlap)}
                    </div>
                  ) : r.leaveOverlap ? (
                    <div className="mt-1 text-sm text-warning" data-testid="leave-overlap-cue">
                      {leaveOverlapReason(r.leaveOverlap)} HR to review; nothing was changed.
                      {r.leaveReview?.kind === "unknown" ? <span className="ml-1" data-testid="leave-review-unknown">{REVIEW_STATUS_UNKNOWN_TEXT}</span> : null}
                      {canEdit && r.leaveOverlap.requestId && r.leaveOverlap.localDate ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="ml-2 pointer-coarse:min-h-11"
                          data-testid="leave-review-open"
                          onClick={() => setReviewing({ requestId: r.leaveOverlap!.requestId!, localDate: r.leaveOverlap!.localDate! })}
                        >
                          Review
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  {r.reviewFlags.length > 0 ? <div className="mt-1 text-sm text-muted-foreground">{r.reviewFlags.map(reviewFlagLabel).join(" · ")}</div> : null}
                </TableCell>
                <TableCell>
                  {canEdit ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setOpen(r.employeeId);
                        setEditing(editing === r.employeeId ? null : r.employeeId);
                      }}
                    >
                      Edit
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
              {expanded ? (
                <TableRow id={`detail-${r.employeeId}`}>
                  <TableCell colSpan={9} className="bg-secondary/30">
                    <div className="space-y-4 py-2">
                      {!hasEvidence ? <p className="text-sm text-muted-foreground">No clock sessions recorded for this date.</p> : null}

                      {(detail?.sessions ?? []).map((s) => (
                        <div key={s.id} className="space-y-2 rounded-md border border-border bg-background p-3 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">
                              {fmtDateTime(s.clockIn, r.timeZone)} → {s.clockOut ? fmtDateTime(s.clockOut, r.timeZone) : "still clocked in"}
                            </span>
                            {s.recordedByHr ? <Badge variant="secondary">Recorded by HR</Badge> : null}
                            {s.hrClosedReason ? <Badge variant="warning">Clock-out closed by HR</Badge> : null}
                            {s.recoveryModel === "legacy" ? <Badge variant="outline">Previous calculation</Badge> : null}
                          </div>
                          {s.recordedByHrReason ? <p className="text-sm text-muted-foreground">HR note: {s.recordedByHrReason}</p> : null}
                          {s.hrClosedReason ? <p className="text-sm text-muted-foreground">Closing reason: {s.hrClosedReason}</p> : null}
                          <ul className="space-y-1 text-sm">
                            {s.segments.map((seg) => (
                              <li key={seg.id}>
                                {fmtTime(seg.start, r.timeZone)}–{seg.end ? fmtTime(seg.end, r.timeZone) : "now"} · {workModeLabel(seg.mode)}
                                {seg.projectName ? ` · ${seg.projectName}` : ""}
                                {seg.leadName ? ` · lead ${seg.leadName}` : ""}
                                {seg.location ? ` · location: ${seg.location}` : ""}
                              </li>
                            ))}
                          </ul>
                          {s.corrections.map((c) => (
                            <p key={c.id} className="rounded bg-secondary/50 p-2 text-sm">
                              {c.kind === "add_missing" ? "Added by HR" : "Corrected by HR"} ({c.actorName}, {fmtDateTime(c.createdAt, r.timeZone)}):{" "}
                              {c.originalIn ? `${fmtDateTime(c.originalIn, r.timeZone)}–${c.originalOut ? fmtDateTime(c.originalOut, r.timeZone) : "open"} → ` : ""}
                              {fmtDateTime(c.correctedIn, r.timeZone)}–{fmtDateTime(c.correctedOut, r.timeZone)}. Reason: {c.reason}
                            </p>
                          ))}
                          {canEdit && editing === r.employeeId && s.recoveryModel === "windowed" && s.status === "closed" ? (
                            <CorrectSessionForm session={s} timeZone={r.timeZone} />
                          ) : null}
                          {canEdit && editing === r.employeeId && s.status === "open" ? <CorrectSessionForm session={s} timeZone={r.timeZone} /> : null}
                          {canEdit && editing === r.employeeId && s.recoveryModel === "legacy" && s.status === "closed" ? (
                            <p className="text-sm text-muted-foreground">
                              This session was recorded under the previous Recovery Leave calculation and keeps it, so its times are not edited here.
                            </p>
                          ) : null}
                        </div>
                      ))}

                      {(detail?.windows ?? []).length > 0 ? (
                        <div className="space-y-1 text-sm">
                          <p className="font-medium">Recovery windows starting on this date</p>
                          {(detail?.windows ?? []).map((w) => (
                            <p key={w.id} className="text-sm">
                              {fmtDateTime(w.start, r.timeZone)} → {fmtDateTime(w.end, r.timeZone)} · {CLASSIFICATION_LABELS[w.classification as keyof typeof CLASSIFICATION_LABELS] ?? w.classification} ·{" "}
                              {formatHoursMinutes(w.recordedSeconds)} recorded ·{" "}
                              {w.status === "open" ? "window still open (provisional)" : `${w.entitlementDays} day${w.entitlementDays === 1 ? "" : "s"}`}
                              {w.requestStatus ? ` · request ${w.requestStatus.replace(/_/g, " ")}` : ""}
                              {w.hrVerificationRequired && !w.hrVerifiedAt ? " · awaiting HR verification" : ""}
                            </p>
                          ))}
                        </div>
                      ) : null}

                      {canEdit && editing === r.employeeId ? (
                        <AddMissingAttendanceForm employeeId={r.employeeId} timeZone={r.timeZone} defaultDate={workDate} colleagues={colleagues} />
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ) : null}
            </Fragment>
          );
        })}
        {rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={9} className="text-center text-muted-foreground">
              No employees match these filters.
            </TableCell>
          </TableRow>
        ) : null}
      </TableBody>
    </Table>
    </>
  );
}
