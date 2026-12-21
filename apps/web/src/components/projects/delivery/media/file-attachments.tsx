"use client";

import Link from "next/link";
import { useEffect, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Paperclip } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { linkPlanFile, unlinkPlanFile } from "@/lib/actions/projectsMedia";
import { getProjectUploadRoute } from "@/lib/actions/projectsFiles";
import { taskHref } from "@/lib/projects/delivery-plan/inputs";
import { FILE_ROLE_LABELS, type FileRole, type OsFileLink } from "@/lib/projects/delivery-plan/os";
import { checkUpload, MEDIA_ACCEPT, MEDIA_ALLOWED_SUMMARY, offeredRoles, sizeText, typeText } from "@/lib/projects/media";
import { FilePreviewDialog, type PreviewTarget } from "./file-preview-dialog";
import { usePrivateUpload } from "./use-private-upload";

type UploadRoute = "cloud" | "legacy" | "unknown";
// One answer per project per page, shared by every row (no query per row). A failed read is not cached.
const routeCache = new Map<string, Promise<UploadRoute>>();
function projectRoute(projectId: string): Promise<UploadRoute> {
  let p = routeCache.get(projectId);
  if (!p) {
    p = getProjectUploadRoute(projectId).then((r) => r.route).catch(() => "unknown" as const);
    routeCache.set(projectId, p);
    void p.then((r) => { if (r === "unknown" && routeCache.get(projectId) === p) routeCache.delete(projectId); });
  }
  return p;
}
export function resetUploadRouteCache() { routeCache.clear(); }

export interface FileAttachmentsProps {
  /** The task behind this row, when there is one: a Microsoft-managed project is uploaded to from that task's page (Your files for this task). */
  taskId?: string | null;
  projectId: string;
  targetType: "item" | "line" | "input";
  targetId: string;
  /** From OsExtras via filesOf(): only files this reader may open are in it. */
  links: OsFileLink[];
  /** Which roles this row offers. */
  roles: FileRole[];
  /** May this person attach and remove files here (the database decides again). */
  canEdit: boolean;
  /** A completed or archived project: look and open only. */
  readOnly: boolean;
  /** The project's choosable files; null = the list could not load. */
  files: { id: string; name: string; kind: "file" | "link" }[] | null;
}

/**
 * The files of one activation, requirement or input: attached files (open one to preview it, nothing is fetched before that), "Choose an existing file" and "Upload here".
 * One stored file may be attached in many places; removing one attachment never deletes the file. Only ids are kept: no URL is stored or shown until a click mints one.
 */
export function FileAttachments({ taskId, projectId, targetType, targetId, links, roles, canEdit, readOnly, files }: FileAttachmentsProps) {
  const uid = useId();
  const router = useRouter();
  const offered = offeredRoles(roles);
  const editable = canEdit && !readOnly;
  const [mode, setMode] = useState<"none" | "existing" | "upload">("none");
  const [role, setRole] = useState<FileRole>(offered[0]!);
  const [fileId, setFileId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [msg, setMsg] = useState<{ kind: "error" | "ok"; text: string } | null>(null);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  // An uploaded file whose attaching was refused or failed: kept so the retry only links it (one stored object, one link) and never uploads again.
  const [uploaded, setUploaded] = useState<{ id: string; name: string } | null>(null);
  const [pending, start] = useTransition();
  const up = usePrivateUpload(projectId);
  const busy = pending || up.busy;
  // Known before anyone presses anything: a Microsoft-managed project takes new files through the task's Microsoft folder, not here.
  const [route, setRoute] = useState<UploadRoute | null>(null);
  useEffect(() => { let live = true; projectRoute(projectId).then((r) => { if (live) setRoute(r); }); return () => { live = false; }; }, [projectId]);
  const noPrivateUpload = route === "cloud" || route === "unknown";
  const nameOf = (id: string) => files?.find((f) => f.id === id)?.name ?? "File";

  async function link(id: string) {
    const fd = new FormData();
    fd.set("projectId", projectId); fd.set("targetType", targetType); fd.set("targetId", targetId); fd.set("fileId", id); fd.set("role", role);
    const r = await linkPlanFile({ error: null }, fd);
    if (r.error) { setMsg({ kind: "error", text: r.error }); return false; }
    setMsg({ kind: "ok", text: (r as { notice?: string }).notice ?? "File attached." });
    router.refresh();
    return true;
  }
  const attachExisting = () => start(async () => {
    setMsg(null);
    if (!fileId) return setMsg({ kind: "error", text: "Choose a file." });
    if (await link(fileId)) { setFileId(""); setMode("none"); }
  });
  const uploadHere = () => start(async () => {
    setMsg(null);
    if (uploaded) {
      if (await link(uploaded.id)) { setUploaded(null); setFile(null); setMode("none"); }
      else setMsg({ kind: "error", text: `${uploaded.name} is saved in the project's files but is still not attached here. Press Attach again; it will not upload a second copy.` });
      return;
    }
    const problem = checkUpload(file);
    if (problem) return setMsg({ kind: "error", text: problem });
    const r = await up.upload(file, { label: file?.name });
    if (r.error !== null) return setMsg({ kind: "error", text: r.error });
    // The file now exists in the project. If attaching it is refused, remember it so the retry only links it.
    if (await link(r.fileId)) { setFile(null); setMode("none"); }
    else { setUploaded({ id: r.fileId, name: file?.name ?? "The file" }); setMsg({ kind: "error", text: `${file?.name ?? "The file"} was uploaded and is in the project's files, but it could not be attached here. Press Attach to try again; it will not upload a second copy.` }); }
  });
  const remove = (l: OsFileLink) => start(async () => {
    setMsg(null);
    const r = await unlinkPlanFile(l.id);
    if (r.error) return setMsg({ kind: "error", text: r.error });
    setMsg({ kind: "ok", text: `${l.label} removed from here. The file is still in the project.` });
    router.refresh();
  });

  return (
    <section aria-label="Files" className="space-y-2" data-testid={`file-attachments-${targetId}`}>
      {links.length === 0 ? <p className="text-os-ui text-muted-foreground">No files attached here.</p> : (
        <ul className="space-y-1.5">
          {links.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2.5 py-1.5">
              <Paperclip aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 basis-40">
                <span className="block break-words text-sm font-medium">{l.label}</span>
                <span className="block text-os-ui text-muted-foreground">{[FILE_ROLE_LABELS[l.role], typeText(l.mime_type, l.kind), sizeText(l.size_bytes)].filter(Boolean).join(" · ")}</span>
              </span>
              <Button type="button" size="sm" variant="outline" className="min-h-11" aria-label={`Preview ${l.label}`} onClick={() => setPreview({ fileId: l.file_id, label: l.label, mime: l.mime_type, kind: l.kind, size: l.size_bytes })}>Preview</Button>
              {editable ? <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={busy} aria-label={`Remove ${l.label} from here`} onClick={() => remove(l)}>Remove</Button> : null}
            </li>
          ))}
        </ul>
      )}

      {editable ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" className="min-h-11" aria-pressed={mode === "existing"} disabled={busy} onClick={() => { setMode(mode === "existing" ? "none" : "existing"); setMsg(null); }}>Choose an existing file</Button>
            {!noPrivateUpload ? (
              <Button type="button" size="sm" variant="outline" className="min-h-11" aria-pressed={mode === "upload"} disabled={busy} onClick={() => { setMode(mode === "upload" ? "none" : "upload"); setMsg(null); }}>Upload here</Button>
            ) : null}
          </div>
          {route === "cloud" ? (
            <Alert role="status" data-testid="attach-cloud-route">This project&apos;s files are kept in Microsoft, so a new file is not uploaded here.{" "}
              {taskId ? <>Upload it in <Link href={`${taskHref(projectId, taskId)}#task-working-files`} className="font-medium underline underline-offset-2">Your files for this task</Link> (it goes straight to the project&apos;s Microsoft folder), then attach it here with Choose an existing file.</>
                : <>There is no task behind this row to upload from. Upload it in a task&apos;s Microsoft folder (Your files for this task), then attach it here with Choose an existing file.</>}</Alert>
          ) : route === "unknown" ? <Alert variant="warning" role="status" data-testid="attach-route-unknown">Where files for this project are kept could not be checked, so no upload is offered here. Reload to try again. You can still choose an existing file.</Alert> : null}
          {mode !== "none" ? (
            <div className="space-y-2 rounded-md border border-border p-2.5">
              {offered.length > 1 ? (
                <div><label htmlFor={`${uid}-role`} className="text-os-ui font-medium">What is it</label>
                  <Select id={`${uid}-role`} value={role} onChange={(e) => setRole(e.target.value as FileRole)} disabled={busy}>{offered.map((r) => <option key={r} value={r}>{FILE_ROLE_LABELS[r]}</option>)}</Select></div>
              ) : null}
              {mode === "existing" ? (
                files === null ? <Alert variant="warning" role="status">The project&apos;s files could not be loaded just now. Upload a file instead, or reload the page.</Alert>
                  : files.length === 0 ? <p className="text-sm text-muted-foreground">There are no project files you can use yet. Upload one here.</p>
                  : <div><label htmlFor={`${uid}-file`} className="text-os-ui font-medium">Project file or link</label>
                      <Select id={`${uid}-file`} value={fileId} onChange={(e) => setFileId(e.target.value)} disabled={busy}><option value="">Choose…</option>{files.map((f) => <option key={f.id} value={f.id}>{f.kind === "link" ? "Link: " : ""}{f.name}</option>)}</Select>
                      {fileId ? <p className="mt-1 text-os-ui text-muted-foreground">Attaches {nameOf(fileId)} here. Choosing it gives nobody else access to it.</p> : null}</div>
              ) : (
                <div><label htmlFor={`${uid}-up`} className="text-os-ui font-medium">File</label>
                  <Input id={`${uid}-up`} type="file" accept={MEDIA_ACCEPT} disabled={busy} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setUploaded(null); setMsg(null); }} aria-describedby={`${uid}-uph`} />
                  <p id={`${uid}-uph`} className="mt-1 text-os-ui text-muted-foreground">{MEDIA_ALLOWED_SUMMARY}. Stored privately and checked before it can be opened. It is also added to the project&apos;s files.</p></div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {mode === "existing" ? (files && files.length > 0 ? <Button type="button" size="sm" className="min-h-11" disabled={busy || !fileId} onClick={attachExisting}>{pending ? "Attaching…" : "Attach"}</Button> : null)
                  : <Button type="button" size="sm" className="min-h-11" disabled={busy || (!file && !uploaded)} onClick={uploadHere}>{busy ? "Working…" : uploaded ? "Attach" : "Upload and attach"}</Button>}
                {up.busy ? <span role="status" className="text-os-ui text-muted-foreground">{up.phaseText}</span> : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : readOnly ? <p className="text-os-ui text-muted-foreground">This project is read-only, so files cannot be changed.</p> : null}

      <div aria-live="polite" role="status">
        {msg ? <Alert variant={msg.kind === "error" ? "destructive" : "default"} role={msg.kind === "error" ? "alert" : undefined}>{msg.text}</Alert> : null}
      </div>
      <FilePreviewDialog projectId={projectId} target={preview} onClose={() => setPreview(null)} />
    </section>
  );
}
