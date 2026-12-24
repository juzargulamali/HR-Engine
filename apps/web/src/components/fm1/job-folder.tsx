"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { openJobFolder, retryJobContainer, retryProjectFolder } from "@/lib/actions/fm1Container";
import { GUIDANCE, type JobFolderView } from "@/lib/m365/fm1/types";
import { guidanceText } from "./guidance";
import { Fm1MoveDialog } from "./move-dialog";
import { Fm1ReviewFolder, Fm1TransitionStatus } from "./transition-status";

type Container = Extract<JobFolderView, { mode: "container" }>;
const WHERE: Record<Container["location"], string> = { enquiries: "Enquiries", in_progress: "Projects in Progress", completed: "Completed Projects" };
const STATE: Record<Container["state"], string> = { pending: "Being prepared", ready: "Ready", moving: "Being moved", needs_review: "Needs a manager's review" };

/**
 * The one job folder of an enquiry or project. Everything shown comes from the server's view (no Microsoft call here). Renders nothing when the feature is off or the record has no job folder
 * (it behaves exactly as before); says it could not load when the read failed (never an empty box). Open folder is offered only when the server says the access boundary is confirmed;
 * otherwise the person is told to use the files listed in the app.
 */
export function Fm1JobFolder({ kind, scopeId, view }: { kind: "enquiry" | "project"; scopeId: string; view: JobFolderView }) {
  if (view.mode === "unprepared") return view.canPrepare ? <Prepare kind={kind} scopeId={scopeId} /> : <p className="rounded-md border p-3 text-xs text-muted-foreground" data-testid="fm1-unprepared">This record has no job folder yet. A person who can set up job folders prepares it.</p>;
  if (view.mode !== "container") return view.mode === "failed" ? <Failed message={view.message} /> : null;
  return <Loaded kind={kind} scopeId={scopeId} view={view} />;
}

/** A record that is listed for job folders but has none yet (listed later, or accepted later): the one reachable action. It makes ONE job folder with the Sales and Project folders inside; pressing it twice makes nothing new. */
function Prepare({ kind, scopeId }: { kind: "enquiry" | "project"; scopeId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const go = () => start(async () => { setMsg(null); const r = kind === "enquiry" ? await retryJobContainer(scopeId) : await retryProjectFolder(scopeId); setMsg({ ok: r.ok, text: guidanceText(r) }); router.refresh(); });
  return (
    <section id="fm1-job-folder" aria-label="Job folder" className="space-y-2 rounded-md border p-3 text-sm" data-testid="fm1-prepare">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">Job folder</p>
        <Button type="button" size="sm" disabled={pending} onClick={go} data-testid="fm1-prepare-btn">{pending ? "Preparing…" : "Prepare job folder"}</Button>
      </div>
      <p className="text-xs text-muted-foreground">This record has no job folder yet. Preparing it creates one folder for the whole job, with its own Sales and Project folders. Nothing is moved or shared.</p>
      {msg ? <Alert variant={msg.ok ? "default" : "destructive"} role={msg.ok ? "status" : "alert"} data-testid="fm1-msg">{msg.text}</Alert> : null}
    </section>
  );
}

function Failed({ message }: { message?: string }) {
  return <Alert variant="destructive" role="alert" data-testid="fm1-failed">The job folder could not load{message ? `: ${message}` : "."} Whether this record uses a job folder could not be confirmed, so nothing was created or changed. Refresh the page to try again.</Alert>;
}

function Loaded({ kind, scopeId, view }: { kind: "enquiry" | "project"; scopeId: string; view: Container }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [moving, setMoving] = useState(false);

  const goTo = () => {
    const tab = window.open("", "_blank"); if (tab) tab.opener = null;
    start(async () => { setMsg(null); const r = await openJobFolder(kind, scopeId); if (r.ok && r.webUrl && tab) tab.location.href = r.webUrl; else { tab?.close(); setMsg({ ok: false, text: guidanceText(r) }); } });
  };
  const retry = () => start(async () => { setMsg(null); const r = kind === "enquiry" ? await retryJobContainer(scopeId) : await retryProjectFolder(scopeId); setMsg({ ok: r.ok, text: guidanceText(r) }); router.refresh(); });
  const paused = view.state === "moving" || view.state === "needs_review";

  return (
    <section id="fm1-job-folder" aria-label="Job folder" className="space-y-2 rounded-md border p-3 text-sm" data-testid="fm1-job-folder">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">Job folder <span className="text-xs font-normal text-muted-foreground" data-testid="fm1-location">({WHERE[view.location]})</span></p>
        <div className="flex flex-wrap gap-2">
          {view.canPrepare ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={retry} data-testid="fm1-prepare-btn">Prepare job folder</Button> : null}
          {view.state === "ready" && view.canOpenDirect ? <Button type="button" size="sm" disabled={pending} onClick={goTo}>Open folder</Button> : null}
          {view.state === "pending" && view.retry?.due ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={retry}>Try again</Button> : null}
          {view.canPlan && view.destination && !paused ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => setMoving(true)}>{view.destination.label}</Button> : null}
        </div>
      </div>
      <p className="text-xs text-muted-foreground" data-testid="fm1-state">
        <span className="font-medium text-foreground">{STATE[view.state]}.</span>{" "}
        {view.state === "pending" ? (view.guidance ?? GUIDANCE.pending) : view.state === "ready" && view.path ? <>Folder: <span className="font-mono break-all" data-testid="fm1-path">{view.path}</span></> : null}
      </p>
      {view.state === "pending" && view.retry && !view.retry.due && view.retry.at ? <p className="text-xs text-muted-foreground" data-testid="fm1-retry-at">The next automatic try is after {new Date(view.retry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Your record is saved.</p> : null}
      {view.state !== "pending" && view.guidance ? <Alert variant="warning" role="status" data-testid="fm1-guidance">{view.guidance}</Alert> : null}
      {view.state === "ready" && !view.canOpenDirect ? <p className="text-xs text-muted-foreground" data-testid="fm1-no-direct">{view.directBlockedReason ?? GUIDANCE.boundary} Use the files listed in this record.</p> : null}
      {view.openTransition ? <Fm1TransitionStatus transition={view.openTransition} containerId={view.containerId} /> : null}
      {view.state === "needs_review" ? <Fm1ReviewFolder containerId={view.containerId} canConfirm={view.canConfirm} /> : null}
      {view.winConfirmed && view.location === "enquiries" && view.destination && view.canPlan && !paused ? (
        <div className="rounded-md bg-secondary/60 p-2 text-xs" data-testid="fm1-win">
          <p>This win is confirmed. Moving the job folder to Projects in Progress is a separate step that you start yourself: <strong>{view.destination.label}</strong>. Nothing moves unattended.</p>
          {view.risks.length ? <ul className="mt-1 list-disc pl-4" aria-label="Outstanding before the move">{view.risks.map((r) => <li key={r.code}>{r.text}</li>)}</ul> : null}
        </div>
      ) : null}
      {msg ? <Alert variant={msg.ok ? "default" : "destructive"} role={msg.ok ? "status" : "alert"} data-testid="fm1-msg">{msg.text}</Alert> : null}
      {moving && view.destination ? <Fm1MoveDialog open onClose={() => setMoving(false)} containerId={view.containerId} kind={view.destination.kind} destinationLabel={view.destination.label} /> : null}
    </section>
  );
}
