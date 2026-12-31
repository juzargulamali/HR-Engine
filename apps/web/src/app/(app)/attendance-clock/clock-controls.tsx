"use client";

import { useState, useTransition } from "react";
import { clockIn, clockOut, switchWorkSegment } from "@/lib/actions/attendanceClocking";
import { captureLocation, type LocationCapture } from "@/lib/geolocation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";
import { getWriteState, lostSave, useLostSave, useWritesHeld, type LostSave } from "@/lib/pwa/write-tracker";

type WorkMode = "office" | "wfh" | "site_work" | "client_meeting" | "business_travel";

const WORK_MODE_OPTIONS: { value: WorkMode; label: string }[] = [
  { value: "office", label: "Office" },
  { value: "wfh", label: "Work from home" },
  { value: "site_work", label: "Site work / Installation" },
  { value: "client_meeting", label: "Client meeting" },
  { value: "business_travel", label: "Business travel" },
];

/** The open work segment as the page read it. */
export type OpenSegment = { id: string; workMode: string; projectName: string | null; leadId: string | null };
/** What a switch asked for, and the entry that was open when it was sent. */
type AskedSwitch = { sessionId: string | null; fromId: string | null; workMode: string; projectName: string | null; leadId: string | null };

/**
 * After a lost answer, what the re-read page shows. Only the shift the switch was sent from can answer for it: once that shift has ended, or cannot be named,
 * nothing on screen says what happened to the switch, even a new shift holding exactly what was asked. Within that shift, a switch always opens a new entry, so the same entry means it did not happen; a different entry counts only when it is
 * exactly what was asked (mode, project and lead). Anything else is not a confirmation: the mode alone says nothing when it was to stay the same.
 */
function switchOutcome(asked: AskedSwitch, sessionId: string | null, now: OpenSegment | null): "changed" | "unchanged" | "ended" | "unsure" {
  if (!asked.sessionId) return "unsure";
  if (sessionId !== asked.sessionId) return "ended";
  if (!now || !asked.fromId) return "unsure";
  if (now.id === asked.fromId) return "unchanged";
  return now.workMode === asked.workMode && now.projectName === asked.projectName && now.leadId === asked.leadId ? "changed" : "unsure";
}

function locationNote(loc: LocationCapture | undefined): string | null {
  if (!loc || loc.permissionStatus === "granted") return null;
  return "Your location wasn’t captured, so HR will review it.";
}

/** "9:05 am" in the employee's own country time zone. */
function clockTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(iso)).replace(/\s?([AP])M$/, (_, half: string) => ` ${half.toLowerCase()}m`);
}

/** One confirmation: what happened, when if the record could be read, and the location note only when it applies. */
function confirmed(what: string, at: string | undefined, timeZone: string, note: string | null): string {
  const said = at ? `${what} at ${clockTime(at, timeZone)}.` : `${what}.`;
  return note ? `${said} ${note}` : said;
}

/**
 * Employee self-service clock controls — Clock In / Clock Out only (never
 * Start Break / End Break) and a "Switch work mode" action that closes the
 * current segment and opens a new one WITHOUT ending the session. Fresh
 * geolocation is requested ONLY when the relevant segment (the one being
 * closed, opened, or clocked out) is Site work / Installation — never
 * otherwise, and never blocking on denial (see captureLocation()'s own doc
 * comment).
 */
export function ClockControls({
  isClockedIn,
  currentWorkMode,
  colleagues,
  timeZone = "Asia/Dubai",
  since = null,
  segment = null,
  sessionId = null,
}: {
  isClockedIn: boolean;
  currentWorkMode: string | null;
  colleagues: { id: string; name: string }[];
  timeZone?: string;
  /** When the open shift began, as the page read it. */
  since?: string | null;
  segment?: OpenSegment | null;
  /** The open shift itself, as the page read it. */
  sessionId?: string | null;
}) {
  const [pending, startTransition] = useTransition();
  // While a save of unknown outcome has not been compared with the server (see ConnectionStatus), the buttons stay off so nothing is sent twice.
  const held = useWritesHeld();
  const off = pending || held;
  const [error, setError] = useState<string | null>(null);
  // A lost answer: what was attempted. Once the page has been re-read, what it shows says whether that happened.
  const [lost, setLost] = useState<(LostSave & { action: "in" | "out" | "switch"; asked?: AskedSwitch }) | null>(null);
  const status = useLostSave(lost);
  const [notice, setNotice] = useState<{ text: string; warn: boolean } | null>(null);
  const [switching, setSwitching] = useState(false);

  const [workMode, setWorkMode] = useState<WorkMode>("office");
  const [projectName, setProjectName] = useState("");
  const [projectLeadEmployeeId, setProjectLeadEmployeeId] = useState("");

  const requiresProject = workMode === "site_work";

  function lostStatus(): { text: string; tone: "default" | "success" | "warning" | "destructive" } | null {
    if (!lost || !status) return null;
    const asked = lost.action === "in" ? "you clocked in" : lost.action === "out" ? "you clocked out" : "your work mode changed";
    if (status.phase === "checking") return { text: `We’re checking whether ${asked}. Please wait.`, tone: "default" };
    if (status.phase === "checked") {
      if (lost.action === "in") return isClockedIn ? { text: since ? `You’re clocked in, since ${clockTime(since, timeZone)}.` : "You’re clocked in.", tone: "success" } : { text: "You’re not clocked in. Press Clock In to try again.", tone: "warning" };
      if (lost.action === "out") return isClockedIn ? { text: "You’re still clocked in. Press Clock Out to try again.", tone: "warning" } : { text: "You’re clocked out.", tone: "success" };
      const outcome = switchOutcome(lost.asked!, sessionId, segment);
      if (outcome === "changed") return { text: "Your work mode changed.", tone: "success" };
      if (outcome === "unchanged") return { text: "Your work mode hasn’t changed. Press Switch work mode to try again.", tone: "warning" };
      if (outcome === "ended") return { text: "We couldn’t confirm that change: the shift you were switching has ended. Check your current shift.", tone: "warning" };
      return { text: "We couldn’t confirm the change. Check the current work shown above before you switch again.", tone: "warning" };
    }
    return status.text ? { text: status.text, tone: "destructive" } : null;
  }
  const recovery = lostStatus();
  // A switch the re-read page confirms is finished: close its form, so it is not pressed a second time.
  const [closed, setClosed] = useState<object | null>(null);
  if (lost?.action === "switch" && status?.phase === "checked" && switchOutcome(lost.asked!, sessionId, segment) === "changed" && closed !== lost) {
    setClosed(lost);
    resetForm();
  }

  function resetForm() {
    setWorkMode("office");
    setProjectName("");
    setProjectLeadEmployeeId("");
    setSwitching(false);
  }

  function handleClockIn() {
    if (requiresProject && (!projectName.trim() || !projectLeadEmployeeId)) {
      setError("Add the project name and project lead for site work.");
      return;
    }
    setError(null);
    setLost(null);
    setNotice(null);
    const before = getWriteState().holdId;
    startTransition(async () => {
      try {
        const location = workMode === "site_work" ? await captureLocation() : undefined;
        const result = await clockIn({
          workMode,
          projectName: projectName.trim() || undefined,
          projectLeadEmployeeId: projectLeadEmployeeId || undefined,
          location,
        });
        setError(result.error);
        if (!result.error) {
          resetForm();
          const note = locationNote(location);
          setNotice({ text: confirmed("You clocked in", result.at, timeZone, note), warn: !!note });
        }
      } catch {
        // The connection failed during the request: the outcome is not known, so say that and never claim success or offer a blind retry.
        setLost({ ...lostSave("your clock-in", before), action: "in" });
      }
    });
  }

  function handleSwitch() {
    if (requiresProject && (!projectName.trim() || !projectLeadEmployeeId)) {
      setError("Add the project name and project lead for site work.");
      return;
    }
    setError(null);
    setLost(null);
    setNotice(null);
    const before = getWriteState().holdId;
    const asked: AskedSwitch = { sessionId, fromId: segment?.id ?? null, workMode, projectName: projectName.trim() || null, leadId: projectLeadEmployeeId || null };
    startTransition(async () => {
      try {
        const closingLocation = currentWorkMode === "site_work" ? await captureLocation() : undefined;
        const openingLocation = workMode === "site_work" ? await captureLocation() : undefined;
        const result = await switchWorkSegment({
          workMode,
          projectName: projectName.trim() || undefined,
          projectLeadEmployeeId: projectLeadEmployeeId || undefined,
          closingLocation,
          openingLocation,
        });
        setError(result.error);
        if (!result.error) {
          resetForm();
          const note = locationNote(closingLocation) || locationNote(openingLocation);
          setNotice({ text: confirmed("Work mode changed", undefined, timeZone, note), warn: !!note });
        }
      } catch {
        // The connection failed during the request: the outcome is not known, so say that and never claim success or offer a blind retry.
        setLost({ ...lostSave("your work mode change", before), action: "switch", asked });
      }
    });
  }

  function handleClockOut() {
    setError(null);
    setLost(null);
    setNotice(null);
    const before = getWriteState().holdId;
    startTransition(async () => {
      try {
        const location = currentWorkMode === "site_work" ? await captureLocation() : undefined;
        const result = await clockOut({ location });
        setError(result.error);
        if (!result.error) {
          const note = locationNote(location);
          setNotice({ text: confirmed("You clocked out", result.at, timeZone, note), warn: !!note });
        }
      } catch {
        // The connection failed during the request: the outcome is not known, so say that and never claim success or offer a blind retry.
        setLost({ ...lostSave("your clock-out", before), action: "out" });
      }
    });
  }

  const workModeFields = (
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="space-y-1.5">
        <Label htmlFor="workMode">Work mode</Label>
        <Select id="workMode" value={workMode} onChange={(e) => setWorkMode(e.target.value as WorkMode)}>
          {WORK_MODE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="projectName">Project {requiresProject ? "(required)" : "(optional)"}</Label>
        <Input id="projectName" value={projectName} onChange={(e) => setProjectName(e.target.value)} placeholder="Project or installation name" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="projectLead">Project lead {requiresProject ? "(required)" : "(optional)"}</Label>
        <Select id="projectLead" value={projectLeadEmployeeId} onChange={(e) => setProjectLeadEmployeeId(e.target.value)}>
          <option value="">None</option>
          {colleagues.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );

  return (
    <div id="switch" className="space-y-4">
      {!isClockedIn ? (
        <div className="space-y-4">
          {workModeFields}
          <Button disabled={off} onClick={handleClockIn}>
            {pending ? "Clocking in…" : "Clock In"}
          </Button>
        </div>
      ) : switching ? (
        <div className="space-y-4 border-t border-border pt-4">
          {workModeFields}
          <div className="flex gap-2">
            <Button disabled={off} onClick={handleSwitch}>
              {pending ? "Switching…" : "Switch work mode"}
            </Button>
            <Button variant="outline" disabled={off} onClick={() => setSwitching(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={off} onClick={() => setSwitching(true)}>
            Switch work mode
          </Button>
          <Button variant="destructive" disabled={off} onClick={handleClockOut}>
            {pending ? "Clocking out…" : "Clock Out"}
          </Button>
        </div>
      )}
      {notice ? <Alert variant={notice.warn ? "warning" : "success"} role="status">{notice.text}</Alert> : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {recovery ? <Alert variant={recovery.tone} role="status" data-testid="clock-recovery">{recovery.text}</Alert> : null}
    </div>
  );
}
