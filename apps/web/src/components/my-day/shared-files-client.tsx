"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { getCloudFileAddress, listProjectFolderFiles, openWorkspaceFolder, recordProjectFile, type ProjectFolderFile } from "@/lib/actions/fileWorkspace";
import { openSiteFile } from "@/lib/actions/projectFileGovernance";

/** Opens one file in Microsoft: the address is issued now, after the database confirms the person may open it, and is never shown or kept. */
export function OpenSharedFile({ kind, projectId, fileId, label }: { kind: "project" | "site"; projectId: string; fileId: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`Open ${label}`} onClick={async () => {
        setBusy(true); setError(null);
        const r = kind === "site" ? await openSiteFile(fileId) : await getCloudFileAddress(projectId, fileId);
        setBusy(false);
        if (!r.ok) return setError(r.message);
        window.open(r.address, "_blank", "noopener,noreferrer");
      }}>{busy ? "Opening…" : "Open"}</Button>
      {error ? <span role="alert" className="text-os-ui text-destructive">{error}</span> : null}
    </span>
  );
}

/** Adds a file that was saved in the project's working folder. Saving and editing happen in Microsoft; this only puts the saved file on the project's list. */
export function AddFromFolder({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<ProjectFolderFile[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async <T,>(f: () => Promise<T>) => { setBusy(true); setError(null); try { return await f(); } finally { setBusy(false); } };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={async () => {
          const r = await run(() => openWorkspaceFolder("project", projectId));
          if (!r.ok || !r.webUrl) return setError(r.message || "The folder could not be opened.");
          window.open(r.webUrl, "_blank", "noopener,noreferrer");
        }}>Open working folder</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={async () => {
          const r = await run(() => listProjectFolderFiles(projectId));
          if (!r.ok) { setFiles(null); return setError(r.message); }
          setNote(r.message || (r.incomplete ? "Only the first part of the folder is shown." : null)); setFiles(r.files ?? []);
        }}>Add a saved file</Button>
      </div>
      {files === null ? null : files.filter((f) => !f.recorded).length === 0 ? <p role="status" className="text-sm text-muted-foreground">Every saved file in the folder is already on the list.</p> : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {files.filter((f) => !f.recorded).map((f) => (
            <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0 break-words">{f.name}</span>
              <Button type="button" size="sm" disabled={busy} aria-label={`Add ${f.name} to the project files`} onClick={async () => {
                const r = await run(() => recordProjectFile({ projectId, itemId: f.id, versionId: f.versionId }));
                if (!r.ok) return setError(r.message);
                setFiles(null); router.refresh();
              }}>Add</Button>
            </li>
          ))}
        </ul>
      )}
      {note ? <p role="status" className="text-os-ui text-muted-foreground">{note}</p> : null}
      {error ? <p role="alert" className="text-os-ui text-destructive">{error}</p> : null}
    </div>
  );
}
