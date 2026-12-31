import { LoadError } from "@/components/workspace/states";
import { CalendarClock, MapPin } from "lucide-react";
import { resolveCountryTimeZone, formatBusinessTime, getBusinessDateString } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadLeadCandidates } from "@/lib/attendance/lead-candidates";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { ClockControls } from "./clock-controls";
import { ResolveProjectLeadForm } from "./resolve-project-lead-form";
import { ReportGapForm } from "./report-gap-form";
import { parsePersonalCorrections } from "@/lib/hr/personal-corrections";
import { MyPersonalCorrections, PersonalCorrectionRequestForm } from "../employees/[id]/personal-correction-request";

export const metadata = { title: "Attendance clock" };

const WORK_MODE_LABELS: Record<string, string> = {
  office: "Office",
  wfh: "Work from home",
  site_work: "Site work / Installation",
  client_meeting: "Client meeting",
  business_travel: "Business travel",
};

function formatDuration(startIso: string, endIso: string | null): string {
  const start = new Date(startIso).getTime();
  const end = endIso ? new Date(endIso).getTime() : Date.now();
  const totalMinutes = Math.max(0, Math.round((end - start) / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}

// Stored timestamps are UTC; every display here renders in the employee's
// OWN country timezone (via resolveCountryTimeZone(employee.country_code)),
// never the viewer's browser/OS timezone — toLocaleString() would otherwise
// silently use the latter, which is wrong for a traveling employee or an HR
// Admin viewing someone else's session in a different country.
function formatDateTimeInZone(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short", hour12: true }).format(new Date(iso));
}

/**
 * The employee's own attendance clock — Clock In / Clock Out only (never
 * Start Break / End Break, see attendance_sessions' own doc comment in
 * schema.sql), work mode selection, and mid-shift work-mode switching
 * without ending the session. Every timestamp shown here is server-derived
 * from clock_in_at/segment_start/segment_end — the employee never asserts
 * one directly.
 */
export default async function AttendanceClockPage() {
  const session = await getCurrentSession();
  if (!session) return null; // guarded by the layout above

  // A failed role / employee read is not "no employee record": say it could not load.
  if (session.loadFailed) return <LoadError what="your account" />;

  if (!session.employeeId) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">My Attendance Clock</h1>
        </div>
        <EmptyState
          title="No employee record is linked to your account."
          description="Attendance clocking is only available to accounts linked to an employee profile. Contact HR Admin if you believe this is a mistake."
        />
      </div>
    );
  }

  const supabase = await createClient();
  const employeeId = session.employeeId;

  const { data: employee } = await supabase.from("employees").select("company_id, country_code").eq("id", employeeId).maybeSingle();
  const timeZone = resolveCountryTimeZone(employee?.country_code);

  const [{ data: openSession, error: openSessionError }, { leads: colleagues, failed: leadsFailed }, { data: recentSessions, error: recentError }, { data: awaitingLeadRequests, error: awaitingError }] = await Promise.all([
    supabase
      .from("attendance_sessions")
      .select("id, clock_in_at, status")
      .eq("employee_id", employeeId)
      .eq("status", "open")
      .maybeSingle(),
    // The people to choose as project lead come from a narrow database function (id and display name of the active people of the person's own company):
    // an ordinary employee cannot read other employee rows, so reading `employees` here gave a picker holding only themself.
    loadLeadCandidates(supabase),
    supabase
      .from("attendance_sessions")
      .select("id, clock_in_at, clock_out_at, status, hr_closed_reason")
      .eq("employee_id", employeeId)
      .order("clock_in_at", { ascending: false })
      .limit(10),
    supabase
      .from("recovery_credit_requests")
      .select("id, work_date, event_type, proposed_days")
      .eq("employee_id", employeeId)
      .eq("awaiting_project_lead", true),
  ]);

  // The open session's current segment (work mode) is part of the clock state: read before anything is drawn.
  let openSegment: {
    id: string;
    work_mode: string;
    project_name: string | null;
    project_lead_employee_id: string | null;
    segment_start: string;
  } | null = null;
  let openSegmentError = false;
  if (openSession) {
    const { data, error } = await supabase
      .from("attendance_segments")
      .select("id, work_mode, project_name, project_lead_employee_id, segment_start")
      .eq("session_id", openSession.id)
      .is("segment_end", null)
      .maybeSingle();
    openSegment = data ?? null;
    openSegmentError = !!error;
  }

  // A failed read is not "not clocked in": no Clock in button is offered on an unknown state (the database also blocks a second open session).
  // An open session with no current segment is the same unknown state (it would read "Not clocked in" above Clock Out): nothing is offered on it.
  const noCurrentSegment = !!openSession && !openSegment && !openSegmentError;
  if (openSessionError || openSegmentError || noCurrentSegment) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">My Attendance Clock</h1>
        </div>
        <LoadError what="your clock status" retryHref="/attendance-clock" note={noCurrentSegment ? "You have an open session, but its current work mode could not be read. You are not shown as clocked out. Try again; if it stays like this, ask HR to check today's session." : "Reload before clocking in; this is a problem loading the information, not a status of Not started."} />
      </div>
    );
  }

  // HR Batch 1 round 2 (owner answer Q19): the person's own requests to correct their attendance. They propose; their manager decides; an HR Admin makes the
  // correction. Read through the same function the Approvals page uses. Not installed in this environment: the card stays away. A failed read says so.
  const correctionsRes = await supabase.rpc("list_personal_corrections");
  const correctionsMissing = !!correctionsRes.error && (correctionsRes.error.code === "42883" || correctionsRes.error.code === "PGRST202");
  const correctionsAll = correctionsRes.error ? null : parsePersonalCorrections(correctionsRes.data);
  const attendanceCorrections = correctionsAll?.filter((c) => c.my_part === "requester" && c.category === "attendance") ?? null;

  const sessionIds = (recentSessions ?? []).map((s) => s.id);
  const { data: recentSegments, error: recentSegmentsError } =
    sessionIds.length > 0
      ? await supabase
          .from("attendance_segments")
          .select("id, session_id, work_mode, project_name, segment_start, segment_end")
          .in("session_id", sessionIds)
          .order("segment_start", { ascending: true })
      : { data: [] as { id: string; session_id: string; work_mode: string; project_name: string | null; segment_start: string; segment_end: string | null }[], error: null };
  const segmentsBySession = new Map<string, typeof recentSegments>();
  for (const seg of recentSegments ?? []) {
    const list = segmentsBySession.get(seg.session_id) ?? [];
    list.push(seg);
    segmentsBySession.set(seg.session_id, list);
  }

  const employeeName = (id: string | null) => {
    if (!id) return "—";
    const e = colleagues.find((c) => c.id === id);
    return e ? e.name : "—";
  };

  // Database update 114. An older database says nothing; a failed read says it could not load.
  const gapProjects = await supabase.rpc("hr_attendance_gap_projects");
  const gapFormAvailable = !(gapProjects.error && (gapProjects.error.code === "PGRST202" || gapProjects.error.code === "42883"));

  // An open shift that began on an earlier day, in the employee's own country: a fact to show, not a judgement (night work may cross midnight).
  const today = getBusinessDateString(timeZone);
  const openSince = openSession ? getBusinessDateString(timeZone, new Date(openSession.clock_in_at)) : today;
  const dayBefore = new Date(new Date(`${today}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">My Attendance Clock</h1>
        <p className="text-muted-foreground">Clock in and out, and switch work mode mid-shift — no start/end break actions.</p>
      </div>

      {gapFormAvailable ? <ReportGapForm projects={gapProjects.error ? null : (gapProjects.data ?? [])} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>
            {openSession ? (
              <span className="flex items-center gap-2">
                <Badge variant="success">Clocked in</Badge>
                since {formatBusinessTime(timeZone, new Date(openSession.clock_in_at))} (
                {formatDuration(openSession.clock_in_at, null)})
              </span>
            ) : (
              <span className="flex items-center gap-2">
                <Badge variant="secondary">Not clocked in</Badge>
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {openSince < today ? (
            <Alert variant="warning" className="mb-4" data-testid="shift-from-earlier-day">
              Your shift from {openSince === dayBefore ? "yesterday" : "an earlier day"} is still open. Clock out when you finish, or ask for a correction below if the hours are wrong.
            </Alert>
          ) : null}
          {openSegment ? (
            <p className="mb-4 text-sm text-muted-foreground">
              Current: {WORK_MODE_LABELS[openSegment.work_mode] ?? openSegment.work_mode}
              {openSegment.project_name ? ` — ${openSegment.project_name}` : ""}
              {openSegment.project_lead_employee_id ? ` (lead: ${employeeName(openSegment.project_lead_employee_id)})` : ""}
              {" — "}
              {formatDuration(openSegment.segment_start, null)} on this segment
            </p>
          ) : null}
          {leadsFailed ? (
            <div className="mb-4">
              <LoadError what="the list of project leads" retryHref="/attendance-clock" note="Office and work-from-home clock-ins still work; Site work needs a project lead, so reload before choosing it." />
            </div>
          ) : null}
          <ClockControls
            isClockedIn={!!openSession}
            currentWorkMode={openSegment?.work_mode ?? null}
            since={openSession?.clock_in_at ?? null}
            sessionId={openSession?.id ?? null}
            segment={openSegment ? { id: openSegment.id, workMode: openSegment.work_mode, projectName: openSegment.project_name, leadId: openSegment.project_lead_employee_id } : null}
            colleagues={colleagues}
            timeZone={timeZone}
          />
        </CardContent>
      </Card>

      {awaitingError ? (
        <LoadError what="recovery credit waiting for a project lead" retryHref="/attendance-clock" note="This is a problem loading the information, not a sign that nothing is waiting. Clocking in and out still works." />
      ) : null}
      {(awaitingLeadRequests ?? []).length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Recovery credit awaiting a project lead</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <Alert>
              This work qualified for Recovery Leave, but no project lead was recorded for it. Select one to route it for approval — it is
              never discarded while you do this.
            </Alert>
            {(awaitingLeadRequests ?? []).map((r) => (
              <ResolveProjectLeadForm
                key={r.id}
                requestId={r.id}
                workDate={r.work_date}
                proposedDays={Number(r.proposed_days)}
                colleagues={colleagues}
              />
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Recent sessions</CardTitle>
        </CardHeader>
        <CardContent>
          {recentError ? (
            <LoadError what="your recent sessions" retryHref="/attendance-clock" note="This is a problem loading the information, not an empty record. Your clock status above is correct." />
          ) : (recentSessions ?? []).length === 0 ? (
            <EmptyState dense icon={CalendarClock} title="No attendance sessions yet." description="Clock in above to start your first one." />
          ) : (
            <>
            {recentSegmentsError ? <div className="mb-3"><LoadError what="the work modes of these sessions" retryHref="/attendance-clock" note="The sessions and times below are correct; only the Segments column could not be read." /></div> : null}
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Clocked in</TableHead>
                  <TableHead>Clocked out</TableHead>
                  <TableHead>Segments</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(recentSessions ?? []).map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>{formatDateTimeInZone(s.clock_in_at, timeZone)}</TableCell>
                    <TableCell>{s.clock_out_at ? formatDateTimeInZone(s.clock_out_at, timeZone) : "—"}</TableCell>
                    <TableCell className="max-w-sm text-sm text-muted-foreground">
                      {(segmentsBySession.get(s.id) ?? [])
                        .map((seg) => {
                          const label = WORK_MODE_LABELS[seg.work_mode] ?? seg.work_mode;
                          return seg.project_name ? `${label} (${seg.project_name})` : label;
                        })
                        .join(" → ")}
                    </TableCell>
                    <TableCell>
                      {s.status === "open" ? (
                        <Badge variant="success">Open</Badge>
                      ) : s.hr_closed_reason ? (
                        <Badge variant="warning" title={s.hr_closed_reason}>
                          Closed by HR
                        </Badge>
                      ) : (
                        <Badge variant="secondary">Closed</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            </>
          )}
          <p className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground">
            <MapPin className="h-3.5 w-3.5" aria-hidden />
            Location is only ever captured at a Site work / Installation clock-in or clock-out — never continuously, and never for any other
            work mode.
          </p>
        </CardContent>
      </Card>
      {correctionsMissing ? null : (
        <Card id="attendance-correction" data-testid="attendance-correction-card">
          <CardHeader>
            <CardTitle>A clock time is wrong or missing?</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              You cannot change a recorded time yourself. Ask for a correction here and give the reason: your manager checks it, and an HR Admin then corrects the record. The original times are kept in the history.
            </p>
            <PersonalCorrectionRequestForm today={getBusinessDateString(timeZone)} only="attendance" />
            {attendanceCorrections === null
              ? <LoadError what="your correction requests" retryHref="/attendance-clock" note="This is a problem loading the information, not a sign that you have none." />
              : attendanceCorrections.length === 0 ? null : <MyPersonalCorrections requests={attendanceCorrections} />}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
