"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MicrosoftUpload, type DirectUploadAdapter } from "@/components/files/microsoft-upload";
import {
  checkCloudSubmission, getCloudFileAddress, listTaskSubmissions, listTaskWorkingFiles, registerTaskFileUpload, startTaskFileUpload, submitCloudExport,
  type SubmitView, type TaskSubmissionRow, type TaskWorkingFiles,
} from "@/lib/actions/fileWorkspace";

const size = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const STATUS_WORD: Record<string, string> = { awaiting: "Waiting for review", approved: "Approved", changes_requested: "Changes requested" };

/** Open an address the moment it is issued. The tab is opened inside the click (so it is not blocked) and pointed at the address afterwards; the address is never rendered or kept. */
export function openAddressNow(get: () => Promise<{ ok: true; address: string } | { ok: false; message: string }>, onError: (m: string) => void) {
  const w = typeof window === "undefined" ? null : window.open("", "_blank");
  get().then((r) => {
    if (r.ok) { if (w) { w.opener = null; w.location.href = r.address; } else window.location.href = r.address; }
    else { w?.close(); onError(r.message); }
  }).catch(() => { w?.close(); onError("The file could not be opened just now. Try again."); });
}

/**
 * One language folder of a task whose company has Microsoft file management ON: upload straight to Microsoft, see the files, open one, submit one for approval (the server copies it inside Microsoft),
 * "Copying…" with "Check again", and the earlier submissions. Nothing is stored by Enginious OS except the record; no address is shown.
 */
export function CloudLanguageFiles({ projectId, taskId, language, canSubmit, heading }: { projectId: string; taskId: string; language: "en" | "ar"; canSubmit: boolean; heading?: string }) {
  const [list, setList] = useState<TaskWorkingFiles | null>(null);
  const [subs, setSubs] = useState<{ ok: boolean; message: string; versions?: TaskSubmissionRow[] } | null>(null);
  const [result, setResult] = useState<Record<string, SubmitView>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = useCallback(async () => {
    const [l, s] = await Promise.all([listTaskWorkingFiles(projectId, taskId, language), listTaskSubmissions(projectId, taskId)]);
    if (alive.current) { setList(l); setSubs(s); }
  }, [projectId, taskId, language]);
  useEffect(() => { load().catch(() => { if (alive.current) setList({ ok: false, message: "The files could not be loaded. Nothing was changed. Try again." }); }); }, [load]);

  const adapter: DirectUploadAdapter = {
    start: async (name, sizeBytes) => {
      const r = await startTaskFileUpload({ projectId, taskId, language, fileName: name, sizeBytes });
      return r.ok ? { ok: true, address: r.address, expiresAt: r.expiresAt } : { ok: false, message: r.message, suggestedName: r.suggestedName };
    },
    register: async (name, sizeBytes) => {
      const r = await registerTaskFileUpload({ projectId, taskId, language, fileName: name, sizeBytes });
      return r.ok ? { ok: true } : { ok: false, message: r.message, notFound: r.state === "not_found" };
    },
  };
  const copyOf = (outputVersionId: string | undefined) => subs?.versions?.find((v) => v.outputVersionId === outputVersionId)?.copy ?? null;
  const submit = (itemId: string, versionId: string) => start(async () => {
    const r = await submitCloudExport({ projectId, taskId, language, itemId, versionId, expectedCurrent: list?.latestVersionNo ?? null });
    setResult((p) => ({ ...p, [itemId]: r })); await load();
  });
  const check = (itemId: string, versionId: string, outputVersionId: string) => start(async () => {
    const r = await checkCloudSubmission({ projectId, taskId, language, itemId, versionId, outputVersionId });
    setResult((p) => ({ ...p, [itemId]: r })); await load();
  });
  const openFile = (key: string, fileId: string) => { setRowError((p) => ({ ...p, [key]: "" })); openAddressNow(async () => { const r = await getCloudFileAddress(projectId, fileId); return r.ok ? r : { ok: false, message: r.message }; }, (m) => setRowError((p) => ({ ...p, [key]: m }))); };

  return (
    <div className="space-y-2" data-testid={`cloud-files-${language}`}>
      {heading ? <p className="font-medium">{heading}</p> : null}
      <MicrosoftUpload adapter={adapter} onRecorded={() => { void load(); }} onRefresh={() => { void load(); }} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => start(async () => { await load(); })} data-testid={`refresh-${language}`}>Refresh</Button>
        {list?.ok && list.webUrl ? <a href={list.webUrl} target="_blank" rel="noopener noreferrer" className="text-sm font-medium underline underline-offset-2" data-testid={`folder-link-${language}`}>Open folder</a> : null}
      </div>
      {!list ? <p className="text-xs text-muted-foreground" role="status">Loading the files…</p> : !list.ok ? <Alert variant="destructive" role="alert">{list.message}</Alert> : (
        <div className="space-y-2">
          {list.path ? <p className="text-xs text-muted-foreground" data-testid="task-folder-path">Folder: <span className="font-mono">{list.path}</span></p> : null}
          {list.incomplete ? <Alert role="status" data-testid="folder-incomplete">This folder is large, so only the first files are listed. Open the folder to see the rest.</Alert> : null}
          {list.flagsUnavailable ? <Alert role="status" data-testid="flags-unavailable">{list.message}</Alert> : null}
          {list.files?.length === 0 ? <p className="text-xs text-muted-foreground">Nothing in this folder yet.</p> : (
            <ul className="divide-y rounded-md border">
              {list.files?.map((f) => {
                const r = result[f.id];
                const copy = copyOf(r?.cloud?.outputVersionId ?? f.submitted?.outputVersionId);
                const outputVersionId = r?.cloud?.outputVersionId ?? f.submitted?.outputVersionId;
                const again = r?.cloud?.canSubmitAgain === true || copy?.canSubmitAgain === true;
                const copying = !again && (r?.cloud ? r.cloud.state === "copying" : copy?.state === "started");
                const done = !!f.submitted && !copying && !again;
                return (
                  <li key={f.id} className="space-y-1 p-2" data-testid={`working-file-${f.name}`}>
                    <p className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{f.name} <span className="text-xs font-normal text-muted-foreground">{size(f.sizeBytes)}</span></span>
                      <span className="flex flex-wrap items-center gap-2">
                        {f.fileId ? <Button type="button" size="sm" variant="ghost" onClick={() => openFile(f.id, f.fileId!)}>Open</Button> : null}
                        {copying && outputVersionId && f.versionId ? <><span role="status" className="text-xs">Copying…</span><Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => check(f.id, f.versionId!, outputVersionId)}>Check again</Button></> : null}
                        {canSubmit && !copying && !done && f.versionId ? <Button type="button" size="sm" disabled={pending} onClick={() => submit(f.id, f.versionId!)}>{again ? "Submit again" : "Submit for approval"}</Button> : null}
                      </span>
                    </p>
                    {done ? <p className="text-xs text-muted-foreground" data-testid="submitted-state">Submitted as version {f.submitted!.versionNo}: {STATUS_WORD[f.submitted!.status] ?? f.submitted!.status}</p> : null}
                    {!f.submitted && f.earlierSubmissions > 0 ? <p className="text-xs text-muted-foreground" data-testid="revised-hint">An earlier version of this file was submitted. Submitting this one sends it as a revised version.</p> : null}
                    {rowError[f.id] ? <Alert variant="destructive" role="alert">{rowError[f.id]}</Alert> : null}
                    {r ? <Alert variant={r.state === "verified" || r.state === "pending" ? "default" : "destructive"} role="status" data-testid="submit-result">{r.message}</Alert> : null}
                  </li>
                );
              })}
            </ul>
          )}
          {subs && !subs.ok ? <Alert variant="destructive" role="alert">{subs.message}</Alert> : null}
          {subs?.versions?.length ? (
            <details className="rounded-md border px-3 py-2" data-testid="earlier-submissions">
              <summary className="cursor-pointer text-xs font-medium">Earlier submissions ({subs.versions.length})</summary>
              <ol className="mt-1 space-y-1 text-xs">
                {subs.versions.map((v) => <li key={v.outputVersionId}>Version {v.versionNo}{v.fileName ? `: ${v.fileName}` : ""} · {STATUS_WORD[v.status] ?? v.status}{v.copy?.state === "started" ? " · Copying…" : ""}</li>)}
              </ol>
            </details>
          ) : null}
        </div>
      )}
    </div>
  );
}
