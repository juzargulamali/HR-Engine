"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CRM_ALLOWED_FILE_SUMMARY } from "@enginious-hr/domain";
import { assignOutputReviewer, decideTaskOutput, linkFeedbackToOutput, rerouteOutputReview, saveTaskOutput, submitTaskOutput } from "@/lib/actions/projectsPhase2";
import { getProjectFileUrl, getProjectUploadRoute } from "@/lib/actions/projectsFiles";
import { ActionForm, Field } from "@/components/sales/action-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { usePrivateUpload } from "@/components/projects/delivery/media/use-private-upload";
import { FormDialog, type Done } from "@/components/projects/delivery/delivery-forms";

/** Expected output of a task: what it must produce, how many, and whether it is required before the task can go to review or be completed. Project Manager or the team head. */
export function ExpectedOutputDialog({ projectId, taskId, taskVersion, current }: { projectId: string; taskId: string; taskVersion: number; current: { label: string; qty: number | null; required: boolean } | null }) {
  return (
    <FormDialog label={current ? "Edit expected output" : "Set expected output"} title="Expected output" testId="output-expected-open"
      help="What this task must produce, for example one moodboard, three videos, an app build or an installation checklist.">
      {(done) => (
        <ActionForm action={saveTaskOutput} submitLabel="Save" onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="taskId" value={taskId} /><input type="hidden" name="expectedVersion" value={taskVersion} />
          <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_7rem]">
            <Field label="What it is" htmlFor="eo-label" help="Leave empty to remove the expected output (not possible once a version was submitted)."><Input id="eo-label" name="label" maxLength={200} defaultValue={current?.label ?? ""} placeholder="Storyboard" /></Field>
            <Field label="How many" htmlFor="eo-qty"><Input id="eo-qty" name="qty" type="number" min={1} max={999} step={1} defaultValue={current?.qty ?? ""} placeholder="1" /></Field>
          </div>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="required" defaultChecked={current?.required ?? false} className="mt-0.5 h-4 w-4" /> <span><span className="font-medium">Required.</span> The server refuses to send the task for review, or to complete it, without this output.</span></label>
        </ActionForm>
      )}
    </FormDialog>
  );
}

type Choice = { id: string; name: string; kind: "file" | "link" };
type Phase = "idle" | "saving";

/**
 * Submit a version: upload a file, choose a project file, or add an https link. Everything you typed stays if the save is refused. One attempt has one key, so pressing Submit twice or
 * retrying after a dropped connection makes one version. A link is flagged as a document that can change; a snapshot file (or a version-specific link) lets the team retrieve the exact material.
 */
export function SubmitVersionDialog({ projectId, taskId, label, expected, nextNo, files }: { projectId: string; taskId: string; label: string; expected: number; nextNo: number; files: Choice[] | null }) {
  return (
    <FormDialog label={nextNo === 1 ? "Submit output" : `Submit version ${nextNo}`} variant="default" title={`Submit version ${nextNo}: ${label}`} testId="output-submit-open"
      help="Attach the material for review. A new version never changes an earlier one: each version keeps its own time, submitter and review.">
      {(done) => <SubmitForm projectId={projectId} taskId={taskId} expected={expected} nextNo={nextNo} files={files} done={done} />}
    </FormDialog>
  );
}

function SubmitForm({ projectId, taskId, expected, nextNo, files, done }: { projectId: string; taskId: string; expected: number; nextNo: number; files: Choice[] | null; done: (s: Done) => void }) {
  const router = useRouter();
  // One key per OPEN dialog (one attempt): pressing Submit twice, or retrying after a dropped connection, makes one version.
  const [attemptKey] = useState(() => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `k-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`));
  const [mode, setMode] = useState<"upload" | "existing" | "link">("upload");
  const [phase, setPhase] = useState<Phase>("idle");
  const uploader = usePrivateUpload(projectId);
  // Where an uploaded file goes is the database's answer. A Microsoft-managed project takes its files through the Microsoft upload on this page (and the server refuses the private upload for it, so a stale form cannot write one);
  // an unreadable answer offers no upload at all. Until the answer arrives the existing field is shown (the server guard applies either way).
  const [route, setRoute] = useState<"cloud" | "legacy" | "unknown" | null>(null);
  useEffect(() => { let live = true; getProjectUploadRoute(projectId).then((r) => { if (live) setRoute(r.route); }).catch(() => { if (live) setRoute("unknown"); }); return () => { live = false; }; }, [projectId]);
  const noPrivateUpload = route === "cloud" || route === "unknown";
  const [chosen, setChosen] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vals, setVals] = useState({ fileId: "", snapshotFileId: "", url: "", linkLabel: "", itemCount: String(expected), note: "", mutable: true });
  const set = (p: Partial<typeof vals>) => setVals((v) => ({ ...v, ...p }));

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (phase !== "idle") return;
    setError(null);
    const fd = new FormData();
    fd.set("projectId", projectId); fd.set("taskId", taskId); fd.set("clientKey", attemptKey); fd.set("itemCount", vals.itemCount); fd.set("note", vals.note); fd.set("expectedCurrent", String(nextNo - 1));
    if (vals.snapshotFileId) fd.set("snapshotFileId", vals.snapshotFileId);
    try {
      if (mode === "upload") {
        if (noPrivateUpload) return setError(route === "cloud" ? "This project's files are kept in Microsoft. Upload the file in the task's Microsoft folder on this page." : "Where this file is kept could not be checked. Nothing was uploaded. Reload and try again.");
        const file = chosen;
        if (!(file instanceof File) || file.size === 0) return setError("Choose a file to upload.");
        const up = await uploader.upload(file, { label: vals.linkLabel, purpose: "document", restricted: false });
        if (up.error !== null) return setError(up.error);
        fd.set("fileId", up.fileId);
      } else if (mode === "existing") {
        if (!vals.fileId) return setError("Choose one of the project's files.");
        fd.set("fileId", vals.fileId);
      } else {
        if (!vals.url.trim()) return setError("Enter the link, starting with https://");
        fd.set("url", vals.url.trim()); fd.set("linkLabel", vals.linkLabel); fd.set("mutableLink", vals.mutable ? "on" : "off");
      }
      setPhase("saving");
      const r = await submitTaskOutput({ error: null }, fd);
      if (r.error) return setError(r.error);
      router.refresh();
      done({ error: null, notice: r.notice ?? "Submitted." });
    } catch {
      setError("Something went wrong. Nothing was lost: try again.");
    } finally {
      setPhase("idle");
    }
  }
  const busy = phase !== "idle" || uploader.busy;
  const tabs: { key: typeof mode; label: string }[] = [{ key: "upload", label: "Upload a file" }, { key: "existing", label: "Choose a project file" }, { key: "link", label: "Add a link" }];
  return (
    <form onSubmit={onSubmit} className="space-y-4" data-testid="output-submit-form">
      <div role="tablist" aria-label="How to attach it" className="flex flex-wrap gap-1 rounded-lg border border-border p-1">
        {tabs.map((t) => <button key={t.key} type="button" role="tab" aria-selected={mode === t.key} onClick={() => { setMode(t.key); setChosen(null); }} className={`min-h-9 rounded-md px-3 text-sm font-medium ${mode === t.key ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:text-foreground"}`}>{t.label}</button>)}
      </div>
      {mode === "upload" && route === "cloud" ? (
        <Alert role="status" data-testid="output-upload-cloud">This project&apos;s files are kept in Microsoft, not uploaded here. Upload the file under <a href="#task-working-files" className="font-medium underline underline-offset-2">Your files for this task</a> on this page (it goes straight to the project&apos;s Microsoft folder), then use Submit for approval there. To use a file already in the project, choose the next tab.</Alert>
      ) : mode === "upload" && route === "unknown" ? (
        <Alert variant="warning" role="alert" data-testid="output-upload-unknown">Where files for this project are kept could not be checked, so no upload is offered. Reload to try again. Nothing was changed.</Alert>
      ) : mode === "upload" ? <Field label="File" htmlFor="ov-file" hint={`${CRM_ALLOWED_FILE_SUMMARY}.`} help="It is stored privately and checked before it can be opened."><Input id="ov-file" name="file" type="file" disabled={busy} onChange={(e) => setChosen(e.target.files?.[0] ?? null)} /></Field> : null}
      {mode === "existing" ? (
        files === null ? <Alert variant="warning" role="status">The project&apos;s files could not be loaded just now. Upload a file or add a link instead.</Alert>
          : files.length === 0 ? <p className="text-sm text-muted-foreground">There are no project files you can use yet. Upload one or add a link.</p>
          : <Field label="Project file or link" htmlFor="ov-existing" help="Only files you may open are listed. Choosing one never gives anyone else access to it."><Select id="ov-existing" value={vals.fileId} onChange={(e) => set({ fileId: e.target.value })}><option value="">Choose…</option>{files.map((f) => <option key={f.id} value={f.id}>{f.kind === "link" ? "Link: " : ""}{f.name}</option>)}</Select></Field>
      ) : null}
      {mode === "link" ? (
        <div className="space-y-3">
          <Field label="Link (https://)" htmlFor="ov-url"><Input id="ov-url" value={vals.url} onChange={(e) => set({ url: e.target.value })} inputMode="url" placeholder="https://" maxLength={1000} /></Field>
          <Field label="Name for the link (optional)" htmlFor="ov-linklabel"><Input id="ov-linklabel" value={vals.linkLabel} onChange={(e) => set({ linkLabel: e.target.value })} maxLength={200} /></Field>
          <div className="flex items-start gap-1.5 text-sm"><label className="flex items-start gap-2"><input type="checkbox" checked={vals.mutable} onChange={(e) => set({ mutable: e.target.checked })} className="mt-0.5 h-4 w-4" /><span>This link points to a document that can change after it is approved.</span></label><InfoHint label="links that can change">A shared deck or a design file can change after approval. Untick this only for a version-specific link; otherwise add a snapshot file below so the team can retrieve exactly what was approved.</InfoHint></div>
        </div>
      ) : null}
      {mode === "link" || (mode === "existing" && files?.find((f) => f.id === vals.fileId)?.kind === "link") ? (
        <Field label="Snapshot of the exact material (optional)" htmlFor="ov-snap" help="A stored file of what the link showed when submitted, so the team can retrieve exactly what was approved.">
          <Select id="ov-snap" value={vals.snapshotFileId} onChange={(e) => set({ snapshotFileId: e.target.value })}><option value="">No snapshot</option>{(files ?? []).filter((f) => f.kind === "file").map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select>
        </Field>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
        <Field label={expected > 1 ? `How many (${expected} expected)` : "How many"} htmlFor="ov-count"><Input id="ov-count" type="number" min={1} max={999} step={1} value={vals.itemCount} onChange={(e) => set({ itemCount: e.target.value })} /></Field>
        <Field label="Note for the reviewer (optional)" htmlFor="ov-note"><Textarea id="ov-note" rows={2} maxLength={1000} value={vals.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </div>
      {error ? <Alert variant="destructive" role="alert" data-testid="output-submit-error">{error}</Alert> : null}
      <div className="flex flex-wrap items-center gap-2"><Button type="submit" disabled={busy || (mode === "upload" && noPrivateUpload)} data-testid="output-submit-go">{uploader.busy ? { idle: "", checking: "Checking…", uploading: "Uploading…", verifying: "Verifying…" }[uploader.phase] : phase === "saving" ? "Saving…" : `Submit version ${nextNo}`}</Button></div>
    </form>
  );
}

/** Review ONE version (the one on this screen). If a newer version exists the database refuses and says which one to review. */
export function DecideDialog({ projectId, versionId, versionNo, label, fileName }: { projectId: string; versionId: string; versionNo: number; label: string; fileName?: string | null }) {
  const [decision, setDecision] = useState<"approved" | "changes_requested">("approved");
  return (
    <FormDialog label="Review" variant="default" title={`Review version ${versionNo}: ${label}`} testId="output-review-open"
      description={fileName ? `Your decision applies to version ${versionNo} only: the submitted file ${fileName}. It does not approve any other file, such as a finished video.` : `Your decision applies to version ${versionNo} only.`}
      help="If a newer version is submitted while you review, you will be told and nothing is approved by mistake.">
      {(done) => (
        <ActionForm action={decideTaskOutput} submitLabel={decision === "approved" ? "Approve this version" : "Request changes"} variant={decision === "approved" ? "default" : "outline"} onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="versionId" value={versionId} />
          <Field label="Decision" htmlFor="od-decision"><Select id="od-decision" name="decision" value={decision} onChange={(e) => setDecision(e.target.value as "approved" | "changes_requested")}><option value="approved">Approve version {versionNo}</option><option value="changes_requested">Request changes</option></Select></Field>
          <Field label={decision === "changes_requested" ? "What needs changing (required)" : "Note (optional)"} htmlFor="od-note"><Textarea id="od-note" name="note" rows={3} maxLength={2000} required={decision === "changes_requested"} /></Field>
        </ActionForm>
      )}
    </FormDialog>
  );
}

/** Open or download a file (a short-lived link issued only to someone the file's own row security lets see it), or follow a link. */
export function OpenOutputButton({ fileId, kind, url, label = "Open" }: { fileId: string; kind: "file" | "link"; url?: string | null; label?: string }) {
  const [error, setError] = useState<string | null>(null);
  if (kind === "link" && url) return <a href={url} target="_blank" rel="noopener noreferrer" className="text-os-ui font-medium text-accent underline-offset-4 hover:underline">{label} link</a>;
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" className="text-os-ui font-medium text-accent underline-offset-4 hover:underline" onClick={async () => { setError(null); const r = await getProjectFileUrl(fileId); if (r.url) window.open(r.url, "_blank", "noopener"); else setError(r.error ?? "The file could not be opened."); }}>{kind === "file" ? "Download" : label}</button>
      {error ? <span role="alert" className="text-os-ui text-destructive">{error}</span> : null}
    </span>
  );
}

/** Link recorded client feedback to the version (and activation) it is about. Display and history only: scope, date and booking changes still use their own approval paths. */
export function LinkFeedbackDialog({ projectId, versionId, feedback, activations }: { projectId: string; versionId: string; feedback: { id: string; name: string }[]; activations: { id: string; name: string }[] }) {
  if (feedback.length === 0) return null;
  return (
    <FormDialog label="Link client feedback" variant="ghost" title="Link client feedback to this version" description="It changes no scope, date or booking." help="Shows the feedback beside this version and in its history. Scope, date and booking changes still go through Feedback & changes.">
      {(done) => (
        <ActionForm action={linkFeedbackToOutput} submitLabel="Link" onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="versionId" value={versionId} />
          <Field label="Feedback" htmlFor="lf-fb"><Select id="lf-fb" name="feedbackId" required><option value="">Choose…</option>{feedback.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
          {activations.length > 0 ? <Field label="Activation (optional)" htmlFor="lf-act"><Select id="lf-act" name="activationId" defaultValue=""><option value="">None</option>{activations.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field> : null}
        </ActionForm>
      )}
    </FormDialog>
  );
}

/** A Project Manager version that is still waiting on the team route (submitted before the Operations rule): send it to Operations without uploading it again. */
export function RerouteDialog({ projectId, versionId, versionNo, restricted }: { projectId: string; versionId: string; versionNo: number; restricted: boolean }) {
  return (
    <FormDialog label="Send to Operations review" title={`Send version ${versionNo} to Operations`} testId="output-reroute"
      description="An Operations Manager reviews it, not the team. Nothing is uploaded again."
      help="This version was submitted by the Project Manager. Earlier decisions on this task stay as they are.">
      {(done) => (
        <ActionForm action={rerouteOutputReview} submitLabel="Send to Operations" onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="versionId" value={versionId} />
          {restricted ? <p className="text-os-ui text-[hsl(var(--os-amber))]" data-testid="output-reroute-restricted">⚠ The file is restricted and Operations cannot open restricted files. Make it unrestricted in Files &amp; client plan first, then send it.</p> : null}
        </ActionForm>
      )}
    </FormDialog>
  );
}

/** Assign (or release) the Operations reviewer of a version waiting for review. The Project Manager or an Operations Manager; only people who may review it are offered. */
export function AssignReviewerDialog({ projectId, versionId, versionNo, current, eligible }: { projectId: string; versionId: string; versionNo: number; current: string; eligible: { id: string; name: string }[] }) {
  return (
    <FormDialog label={current ? "Reassign reviewer" : "Assign reviewer"} title={`Operations reviewer for version ${versionNo}`} testId="output-assign-reviewer"
      description="Only an Operations Manager of this company can review it, never the person who submitted it or the person the task is assigned to."
      help="Leaving it unassigned keeps it in the Operations queue for any eligible Operations Manager.">
      {(done) => (
        <ActionForm action={assignOutputReviewer} submitLabel="Save" onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="versionId" value={versionId} />
          <Field label="Reviewer" htmlFor="ar-reviewer">
            <Select id="ar-reviewer" name="reviewerId" defaultValue={current}>
              <option value="">Anyone eligible (keep in the Operations queue)</option>
              {eligible.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </Select>
          </Field>
          {eligible.length === 0 ? <p className="text-os-ui text-[hsl(var(--os-amber))]">⚠ Nobody is eligible yet. Someone with access to People &amp; Access can give the Operations role to another person.</p> : null}
        </ActionForm>
      )}
    </FormDialog>
  );
}
