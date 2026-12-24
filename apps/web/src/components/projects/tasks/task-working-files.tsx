"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CloudLanguageFiles } from "./task-cloud-files";
import { getTaskFileContext, getWorkspaceView, openTaskFolder, openWorkspace, submitCloudExport, type SubmitView, type TaskFileContext, type TaskFolderView, type WorkspaceView } from "@/lib/actions/fileWorkspace";

const size = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const LANG_NAME = { en: "English", ar: "Arabic" } as const;
const IN_LANG = { en: "English", ar: "Arabic", both: "English and Arabic" } as const;

/**
 * My Work / task page: what this task needs, where to work, and ONE button to send the chosen file for review. Work happens in Microsoft or the synced Windows folder; saving there
 * never submits anything. Absent when the integration is off, and absent for a task with no file output (hardware-only work has no creative controls).
 */
export function TaskWorkingFiles({ projectId, taskId, canSubmit }: { projectId: string; taskId: string; canSubmit: boolean }) {
  const [view, setView] = useState<WorkspaceView | null>(null);
  const [ctx, setCtx] = useState<TaskFileContext | null>(null);
  const [folders, setFolders] = useState<Partial<Record<"en" | "ar", TaskFolderView>>>({});
  const [loadedAt, setLoadedAt] = useState<Partial<Record<"en" | "ar", string>>>({});
  const [result, setResult] = useState<Record<string, SubmitView>>({});
  const [pending, start] = useTransition();
  const [prep, setPrep] = useState<string | null>(null);
  // After the person opened the folder and comes back to this tab, refresh THAT task and language ONCE (no polling). "Refresh list" stays as the manual fallback.
  const returning = useRef<Set<"en" | "ar">>(new Set());
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "hidden") return; const ls = [...returning.current]; returning.current.clear();
      for (const l of ls) start(async () => {
        const f = await openTaskFolder(projectId, taskId, l);
        setFolders((p) => ({ ...p, [l]: f }));
        if (f.ok) setLoadedAt((p) => ({ ...p, [l]: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }));
      });
    };
    window.addEventListener("focus", back); document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [projectId, taskId, start]);
  useEffect(() => {
    let live = true;
    Promise.all([getWorkspaceView("project", projectId), getTaskFileContext(projectId, taskId)])
      .then(([v, c]) => { if (live) { setView(v); setCtx(c); } })
      .catch(() => { if (live) { setView({ mode: "failed", message: "The working folder could not be loaded. Nothing was changed." }); setCtx(null); } });
    return () => { live = false; };
  }, [projectId, taskId]);
  if (!view || view.mode === "off") return null;
  if (view.mode === "failed") return <Alert variant="destructive" role="alert">{view.message}</Alert>;
  if (!ctx) return null;
  if (!ctx.ok) return <Alert variant="destructive" role="alert">{ctx.message ?? "The task's files could not be loaded."}</Alert>;
  if (!ctx.hasOutput) return null;                                                          // no expected output: nothing to submit, no folder to offer
  const load = (l: "en" | "ar", opener?: Window | null) => start(async () => {
    const f = await openTaskFolder(projectId, taskId, l);
    setFolders((p) => ({ ...p, [l]: f }));
    if (f.ok) setLoadedAt((p) => ({ ...p, [l]: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }));
    if (opener) { if (f.ok && f.webUrl) { opener.opener = null; opener.location.href = f.webUrl; } else opener.close(); }   // the person lands IN the folder under their own Microsoft sign-in; no token, no download address
  });
  // ONE click opens the real folder: the tab is opened in the click itself (so it is not blocked), then pointed at the folder once the server has confirmed the person may use it.
  const openFolder = (l: "en" | "ar") => { returning.current.add(l); load(l, typeof window === "undefined" ? null : window.open("", "_blank")); };
  const submit = (l: "en" | "ar", itemId: string, versionId: string) => start(async () => {
    const r = await submitCloudExport({ projectId, taskId, language: l, itemId, versionId });
    setResult((p) => ({ ...p, [`${l}:${itemId}`]: r }));
    await load(l);
  });
  const single = ctx.languages.length === 1;
  return (
    <section id="task-working-files" aria-label="Working files" className="space-y-3 rounded-md border p-3 text-sm" data-testid="task-working-files">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">Your files for this task{view.mode === "none" || view.mode === "ready" ? <span className="ml-2 text-xs font-normal text-muted-foreground">({view.label})</span> : null}{(view.mode === "none" || view.mode === "ready") && view.test ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900" data-testid="test-adapter-badge">Test adapter, not Microsoft</span> : null}</p>
        <span className="text-xs text-muted-foreground" data-testid="task-needs">Needed: {ctx.outputLabel}{single ? <> · <span data-testid="task-language">{LANG_NAME[ctx.languages[0]!]} only</span></> : null}</span>
      </div>
      {ctx.inputs.length ? (
        <p className="text-xs text-muted-foreground" data-testid="task-inputs">From Sales: {ctx.inputs.map((i) => `${i.label} (${IN_LANG[i.language]})`).join(", ")}</p>
      ) : null}
      {view.mode === "none" ? (
        <Alert role="status" data-testid="no-workspace">
          {view.canOpen ? "The project's working folder could not be prepared when the project was accepted. Prepare it once; it then appears here for everyone on the project." : "The project's working folder is not ready yet. The Project Manager has been asked to prepare it; it appears here as soon as it is."}
          {view.canOpen ? <Button type="button" size="sm" className="ml-2" disabled={pending} onClick={() => start(async () => { const r = await openWorkspace("project", projectId); setPrep(r.message); if (r.ok) setView(await getWorkspaceView("project", projectId)); })} data-testid="prepare-folder">Prepare working folder</Button> : null}
          {prep ? <span className="ml-2" role="status">{prep}</span> : null}
        </Alert>
      ) : null}
      {view.mode === "ready" && ctx.cloud === "unreadable" ? <Alert variant="destructive" role="alert" data-testid="cloud-unreadable">Microsoft file management could not be checked. Nothing was changed. Reload to try again.</Alert> : null}
      {view.mode === "ready" && ctx.cloud === "on" ? ctx.languages.map((l) => <CloudLanguageFiles key={l} projectId={projectId} taskId={taskId} language={l} canSubmit={canSubmit} heading={single ? undefined : LANG_NAME[l]} />) : null}
      {view.mode === "ready" && ctx.cloud !== "on" && ctx.cloud !== "unreadable" ? ctx.languages.map((l) => {
        const f = folders[l];
        return (
          <div key={l} className="space-y-2" data-testid={`lang-${l}`}>
            <div className="flex flex-wrap items-center gap-2">
              {single ? null : <span className="font-medium">{LANG_NAME[l]}</span>}
              <Button type="button" size="sm" variant={f?.ok ? "outline" : "default"} disabled={pending} onClick={() => (f?.ok ? load(l) : openFolder(l))} data-testid={`open-folder-${l}`}>{f?.ok ? "Refresh list" : single ? "Open working folder" : `Open ${LANG_NAME[l]} folder`}</Button>
              {f?.ok && f.webUrl ? <a href={f.webUrl} target="_blank" rel="noopener noreferrer" className="text-sm font-medium underline underline-offset-2" data-testid={`folder-link-${l}`}>Open in Microsoft</a> : null}
              {f?.ok && loadedAt[l] ? <span className="text-xs text-muted-foreground" data-testid={`last-checked-${l}`}>Last checked {loadedAt[l]}</span> : null}
            </div>
            {!f ? null : !f.ok ? <Alert variant="destructive" role="alert">{f.message}</Alert> : (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground" data-testid="task-folder-path">Folder: <span className="font-mono">{f.path}</span>. {view.mode === "ready" && view.canSubmit ? "Save your work there. Saving never submits; choose the file below when it is ready." : canSubmit ? <em className="not-italic" data-testid="submit-unavailable">Keep drafts in Microsoft. Upload the final file under Expected output for review.</em> : "Keep drafts in Microsoft."}</p>
                {f.incomplete ? <Alert role="status" data-testid="folder-incomplete">This folder is large, so only the first files are listed. Open it in Microsoft to see the rest.</Alert> : null}
                {f.items?.length === 0 ? <p className="text-xs text-muted-foreground">Nothing in this folder yet.</p> : (
                  <ul className="divide-y rounded-md border">
                    {f.items?.map((i) => {
                      const r = result[`${l}:${i.id}`];
                      return (
                        <li key={i.id} className="space-y-1 p-2" data-testid={`working-file-${i.name}`}>
                          <p className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{i.name} <span className="text-xs font-normal text-muted-foreground">{size(i.sizeBytes)}</span></span>
                            {canSubmit && view.canSubmit ? <Button type="button" size="sm" disabled={pending || i.tooLarge || !i.versionId} onClick={() => submit(l, i.id, i.versionId!)}>Submit for review</Button> : null}</p>
                          {i.tooLarge ? <p className="text-xs text-muted-foreground">This file is larger than the {Math.round((f.maxBytes ?? 0) / 1048576)} MB the pilot verifies. It stays in Microsoft and cannot be submitted here yet.</p> : null}
                          {r ? <Alert variant={r.state === "verified" ? "default" : "destructive"} role="status" data-testid="submit-result">{r.message}</Alert> : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        );
      }) : null}
    </section>
  );
}
