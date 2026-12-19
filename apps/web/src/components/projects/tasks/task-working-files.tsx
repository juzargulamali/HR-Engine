"use client";

import { useEffect, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WorkspaceControls } from "@/components/files/workspace-controls";
import { getWorkspaceView, openTaskFolder, submitCloudExport, type SubmitView, type TaskFolderView, type WorkspaceView } from "@/lib/actions/fileWorkspace";

const size = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * My Work / task page: where this task's working files live in the cloud, per language, and a SEPARATE "Submit for review" for one chosen version. Editing the working file in
 * Word, Explorer or the browser never submits anything. Absent entirely while the integration is off.
 */
export function TaskWorkingFiles({ projectId, taskId, canSubmit }: { projectId: string; taskId: string; canSubmit: boolean }) {
  const [view, setView] = useState<WorkspaceView | null>(null);
  const [lang, setLang] = useState<"en" | "ar">("en");
  const [folder, setFolder] = useState<TaskFolderView | null>(null);
  const [result, setResult] = useState<Record<string, SubmitView>>({});
  const [pending, start] = useTransition();
  useEffect(() => { let live = true; getWorkspaceView("project", projectId).then((v) => { if (live) setView(v); }).catch(() => { if (live) setView({ mode: "failed", message: "The working folder could not be loaded. Nothing was changed." }); }); return () => { live = false; }; }, [projectId]);
  if (!view || view.mode === "off") return null;
  if (view.mode === "failed") return <Alert variant="destructive" role="alert">{view.message}</Alert>;
  const load = (l: "en" | "ar") => start(async () => { setLang(l); setFolder(await openTaskFolder(projectId, taskId, l)); });
  const submit = (itemId: string, versionId: string) => start(async () => {
    const r = await submitCloudExport({ projectId, taskId, itemId, versionId, clientKey: `cloud-${taskId}-${itemId}-${versionId}`.slice(0, 80) });
    setResult((p) => ({ ...p, [itemId]: r })); setFolder(await openTaskFolder(projectId, taskId, lang));
  });
  return (
    <section aria-label="Working files" className="space-y-2 rounded-md border p-3 text-sm" data-testid="task-working-files">
      <p className="font-medium">Working files <span className="text-xs font-normal text-muted-foreground">({view.label})</span>{view.test ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900" data-testid="test-adapter-badge">Test adapter, not Microsoft</span> : null}</p>
      <div className="flex gap-2" role="group" aria-label="Language">
        {(["en", "ar"] as const).map((l) => <Button key={l} type="button" size="sm" variant={folder && lang === l ? "default" : "outline"} disabled={pending} onClick={() => load(l)}>{l === "en" ? "English folder" : "Arabic folder"}</Button>)}
      </div>
      {!folder ? <p className="text-xs text-muted-foreground">Open the English or the Arabic folder. Each language has its own folder and its own submission.</p> : !folder.ok ? <Alert variant="destructive" role="alert">{folder.message}</Alert> : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground" data-testid="task-folder-path">Folder: <span className="font-mono">{folder.path}</span>. Save your file there; submitting for review is a separate step below.</p>
          {folder.incomplete ? <Alert role="status" data-testid="folder-incomplete">This folder is large, so only the first files are listed. Move older files out of it, or open it in Microsoft to see the rest.</Alert> : null}
          {folder.items?.length === 0 ? <p className="text-xs text-muted-foreground">Nothing in this folder yet.</p> : (
            <ul className="divide-y rounded-md border">
              {folder.items?.map((i) => (
                <li key={i.id} className="space-y-1 p-2" data-testid={`working-file-${i.name}`}>
                  <p className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{i.name} <span className="text-xs font-normal text-muted-foreground">{size(i.sizeBytes)} · version {i.versionId ?? "unknown"}</span></span>
                    {canSubmit ? <Button type="button" size="sm" disabled={pending || i.tooLarge || !i.versionId} onClick={() => submit(i.id, i.versionId!)}>Submit for review</Button> : null}</p>
                  {i.tooLarge ? <p className="text-xs text-muted-foreground">This file is larger than the {Math.round((folder.maxBytes ?? 0) / 1048576)} MB the pilot verifies. It stays in Microsoft and cannot be submitted here yet.</p> : null}
                  {result[i.id] ? <Alert variant={result[i.id]!.state === "verified" ? "default" : "destructive"} role="status" data-testid="submit-result">{result[i.id]!.message}</Alert> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <WorkspaceControls kind="project" scopeId={projectId} view={view} />
    </section>
  );
}
