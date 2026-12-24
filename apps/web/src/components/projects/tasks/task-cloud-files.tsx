"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MicrosoftUpload, type DirectUploadAdapter, type UploadRegisterResult } from "@/components/files/microsoft-upload";
import {
  checkCloudSubmission, getCloudFileAddress, listTaskSubmissions, listTaskWorkingFiles, recordTaskFileSelection, registerTaskFileUpload, startTaskFileUpload, cancelTaskFileUpload, submitCloudExport,
  type SubmitView, type TaskSubmissionRow, type TaskWorkingFiles,
} from "@/lib/actions/fileWorkspace";

const size = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const STATUS_WORD: Record<string, string> = { awaiting: "Waiting for review", approved: "Approved", changes_requested: "Changes requested" };

/** Open an address the moment it is issued. The tab is opened inside the click (so it is not blocked) and pointed at the address afterwards; the address is never rendered or kept. */
export function openAddressNow(get: () => Promise<{ ok: true; address: string; notice?: string } | { ok: false; message: string }>, onError: (m: string) => void, onNotice?: (m: string) => void) {
  const w = typeof window === "undefined" ? null : window.open("", "_blank");
  get().then((r) => {
    if (r.ok) { if (r.notice) onNotice?.(r.notice); if (w) { w.opener = null; w.location.href = r.address; } else window.location.href = r.address; }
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
  const [rowNotice, setRowNotice] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const [busyRow, setBusyRow] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = useCallback(async () => {
    const [l, s] = await Promise.all([listTaskWorkingFiles(projectId, taskId, language), listTaskSubmissions(projectId, taskId)]);
    if (alive.current) { setList(l); setSubs(s); }
  }, [projectId, taskId, language]);
  useEffect(() => { load().catch(() => { if (alive.current) setList({ ok: false, message: "The files could not be loaded. Nothing was changed. Try again." }); }); }, [load]);

  // One action per row at a time; the buttons of OTHER rows and "Check again" of this row stay usable once it ends (never stuck on a shared flag).
  const act = async (rowId: string, fn: () => Promise<void>) => {
    if (busyRow === rowId) return;
    setBusyRow(rowId);
    try { await fn(); } catch { if (alive.current) setRowError((p) => ({ ...p, [rowId]: "That did not complete. Nothing was lost; try again." })); }
    finally { try { await load(); } catch { /* the list shows its own failure on the next refresh */ } if (alive.current) setBusyRow(null); }
  };
  const adapter: DirectUploadAdapter = {
    start: async (name, sizeBytes) => {
      const r = await startTaskFileUpload({ projectId, taskId, language, fileName: name, sizeBytes });
      return r.ok ? { ok: true, address: r.address, expiresAt: r.expiresAt, attempt: r.attempt } : { ok: false, message: r.message, suggestedName: r.suggestedName };
    },
    // The completion receipt (item id and content tags) and the server-issued attempt go to the server, which proves the item itself. Without a receipt the server records nothing and returns candidates.
    register: async (name, sizeBytes, rc) => {
      const r = await registerTaskFileUpload({ projectId, taskId, language, fileName: name, sizeBytes, itemId: rc.itemId, etag: rc.etag, ctag: rc.ctag, attempt: rc.attempt ?? undefined });
      if (r.ok) return { ok: true, item: { id: r.item.id, versionId: r.item.versionId } };
      return r.state === "unconfirmed" ? { ok: false, message: r.message, code: r.code, unconfirmed: { candidates: r.candidates } } : { ok: false, message: r.message, code: r.code };
    },
    abandon: async (name, sizeBytes, attempt) => { await cancelTaskFileUpload({ projectId, taskId, language, fileName: name, sizeBytes, attempt: attempt ?? undefined }); },
    select: async (c, _name, _size, attempt): Promise<UploadRegisterResult> => {
      const r = await recordTaskFileSelection({ projectId, taskId, language, itemId: c.id, versionId: c.versionId!, ...(attempt ? { attempt } : {}) });
      return r.ok ? { ok: true, item: { id: r.item.id, versionId: r.item.versionId } } : { ok: false, message: r.message, code: r.code };
    },
  };
  // Everything shown about a submission comes from the server's list (durable across renders and reloads); the last answer only adds its message.
  const submissionOf = (outputVersionId: string | undefined) => (outputVersionId ? subs?.versions?.find((v) => v.outputVersionId === outputVersionId) ?? null : null);
  const submit = (itemId: string, versionId: string) => act(itemId, async () => {
    const r = await submitCloudExport({ projectId, taskId, language, itemId, versionId, expectedCurrent: list?.latestUnknown ? undefined : list?.latestVersionNo ?? null });
    setResult((p) => ({ ...p, [itemId]: r }));
  });
  const check = (itemId: string, versionId: string, outputVersionId: string) => act(itemId, async () => {
    const r = await checkCloudSubmission({ projectId, taskId, language, itemId, versionId, outputVersionId });
    setResult((p) => ({ ...p, [itemId]: r }));
  });
  const openFile = (key: string, fileId: string) => { setRowError((p) => ({ ...p, [key]: "" })); setRowNotice((p) => ({ ...p, [key]: "" })); openAddressNow(async () => { const r = await getCloudFileAddress(projectId, fileId); return r.ok ? r : { ok: false, message: r.message }; }, (m) => setRowError((p) => ({ ...p, [key]: m })), (n) => setRowNotice((p) => ({ ...p, [key]: n }))); };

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
          {list.latestUnknown ? <Alert role="status" data-testid="latest-unknown">{list.message}</Alert> : null}
          {list.files?.length === 0 ? <p className="text-xs text-muted-foreground">Nothing in this folder yet.</p> : (
            <ul className="divide-y rounded-md border">
              {list.files?.map((f) => {
                const r = result[f.id];
                const outputVersionId = f.submitted?.outputVersionId ?? r?.cloud?.outputVersionId;
                const sub = submissionOf(f.submitted?.outputVersionId);
                const copy = sub?.copy ?? null;
                const rowBusy = busyRow === f.id;
                const unknown = !!f.submitted && !sub;                                                    // submitted, but its copy state could not be read: never "Submitted", never "Copying"
                const cs = copy?.state ?? null;
                const finished = !!sub && (cs === "done" || cs === "completed");
                const running = !!sub && cs === "started";
                const overdue = running && (copy?.secondsLeft ?? 0) <= 0;                                  // the 10-minute grace is over: say so, offer Submit again, keep Check again
                const broken = !!sub && !running && !finished && cs !== null && cs !== "none";             // changed / ambiguous / superseded / abandoned
                const again = copy?.canSubmitAgain === true || r?.cloud?.canSubmitAgain === true;
                const canCheck = !!f.submitted && !!f.versionId && !!outputVersionId && !finished;
                const revisedBlocked = !!list.latestUnknown;
                return (
                  <li key={f.id} className="space-y-1 p-2" data-testid={`working-file-${f.name}`}>
                    <p className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{f.name} <span className="text-xs font-normal text-muted-foreground">{size(f.sizeBytes)}</span></span>
                      <span className="flex flex-wrap items-center gap-2">
                        {f.fileId ? <Button type="button" size="sm" variant="ghost" onClick={() => openFile(f.id, f.fileId!)}>Open</Button> : null}
                        {running && !overdue ? <span role="status" className="text-xs" data-testid="copying-state">Copying…</span> : null}
                        {overdue ? <span role="status" className="text-xs" data-testid="copying-slow">Taking longer than expected</span> : null}
                        {canCheck ? <Button type="button" size="sm" variant="outline" disabled={rowBusy} onClick={() => check(f.id, f.versionId!, outputVersionId!)}>{rowBusy ? "Checking…" : "Check again"}</Button> : null}
                        {canSubmit && f.versionId && !finished && (!f.submitted || overdue || broken || again) && !revisedBlocked ? <Button type="button" size="sm" disabled={rowBusy} onClick={() => submit(f.id, f.versionId!)}>{f.submitted ? "Submit again" : "Submit for approval"}</Button> : null}
                      </span>
                    </p>
                    {finished ? <p className="text-xs text-muted-foreground" data-testid="submitted-state">Submitted as version {f.submitted!.versionNo}: {STATUS_WORD[f.submitted!.status] ?? f.submitted!.status}</p> : null}
                    {running && !overdue ? <p className="text-xs text-muted-foreground" data-testid="submitted-copying">Version {f.submitted!.versionNo} was recorded, but the copy is not finished, so it cannot be approved yet. Press Check again in a minute.</p> : null}
                    {overdue ? <p className="text-xs text-muted-foreground" data-testid="copy-overdue">The copy has not appeared after 10 minutes. Press Check again once more; if it still has not finished, press Submit again to start a new copy. Nothing was deleted.</p> : null}
                    {broken ? <p className="text-xs text-muted-foreground" data-testid="copy-broken">{cs === "changed" ? "The working file changed after it was submitted, so this submission cannot be approved. Submit the file again as a new version." : "The copy did not finish. Nothing recorded for it is used. Press Check again, or Submit again to start a new copy."}</p> : null}
                    {unknown ? <p className="text-xs text-muted-foreground" data-testid="submission-unknown">Whether the submission of this file finished could not be loaded. Press Check again or Refresh. Nothing is shown as submitted until it is known.</p> : null}
                    {!f.submitted && f.earlierSubmissions > 0 ? <p className="text-xs text-muted-foreground" data-testid="revised-hint">An earlier version of this file was submitted. Submitting this one sends it as a revised version.</p> : null}
                    {rowError[f.id] ? <Alert variant="destructive" role="alert">{rowError[f.id]}</Alert> : null}
                    {rowNotice[f.id] ? <p className="text-xs text-muted-foreground" role="status" data-testid="address-notice">{rowNotice[f.id]}</p> : null}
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
                {subs.versions.map((v) => <li key={v.outputVersionId}>Version {v.versionNo}{v.fileName ? `: ${v.fileName}` : ""} · {STATUS_WORD[v.status] ?? v.status}{v.copy?.state === "started" ? ((v.copy.secondsLeft ?? 0) > 0 ? " · Copying…" : " · Taking longer than expected") : ""}</li>)}
              </ol>
            </details>
          ) : null}
        </div>
      )}
    </div>
  );
}
