"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { findFileColleagues, restoreProjectFile, setFileAssignee, type Colleague } from "@/lib/actions/projectFileGovernance";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

/** One removed file with its Restore button. The message after a refusal is the plain cause, shown beside the button. */
export function RestoreFileButton({ projectId, fileId, label }: { projectId: string; fileId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`Restore ${label}`} onClick={async () => {
        setBusy(true); setMsg(null);
        const r = await restoreProjectFile(projectId, fileId);
        setBusy(false);
        if (r.error !== null) return setMsg({ ok: false, text: r.error });
        setMsg({ ok: true, text: r.message }); router.refresh();
      }}>{busy ? "Restoring…" : "Restore"}</Button>
      {msg ? <span role={msg.ok ? "status" : "alert"} className={msg.ok ? "text-os-ui text-muted-foreground" : "text-os-ui text-destructive"}>{msg.text}</span> : null}
    </span>
  );
}

/** Add or stop a colleague (any company) working on this project's files. Files only: it gives no access to the rest of the project. The colleague is found by name; the list shows a name and a company. */
export function AssigneeControls({ projectId, assigned, canAdd = true }: { projectId: string; assigned: { id: string; name: string; eligible: boolean }[]; canAdd?: boolean }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Colleague[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (userId: string, active: boolean) => {
    setBusy(true); setError(null);
    const r = await setFileAssignee(projectId, userId, active);
    setBusy(false);
    if (r.error !== null) return setError(r.error);
    setFound(null); setQuery(""); router.refresh();
  };
  const search = async () => {
    setBusy(true); setError(null);
    const r = await findFileColleagues(projectId, query);
    setBusy(false);
    if (r.error !== null) { setFound(null); return setError(r.error); }
    setFound(r.people);
  };
  return (
    <div className="space-y-3">
      {assigned.length === 0 ? <p className="text-sm text-muted-foreground">No one outside the project team is working on these files.</p> : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {assigned.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0 break-words">{a.name}{a.eligible ? null : <span className="ml-2 text-os-ui text-[hsl(var(--os-amber))]">Not active, cannot open files</span>}</span>
              <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Stop ${a.name} working on files`} onClick={() => act(a.id, false)}>Stop</Button>
            </li>
          ))}
        </ul>
      )}
      {canAdd ? null : <p role="status" className="text-sm text-muted-foreground">This project is finished. No one can be added, but anyone listed can still be stopped.</p>}
      {canAdd ? <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <label className="grid gap-1 text-sm"><span>Add a colleague</span>
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Type at least two letters of a name" maxLength={60} disabled={busy} />
        </label>
        <Button type="submit" size="sm" variant="outline" disabled={busy || query.trim().length < 2}>{busy ? "Searching…" : "Find"}</Button>
      </form> : null}
      {found === null ? null : found.length === 0 ? <p role="status" className="text-sm text-muted-foreground">No active colleague matches that name.</p> : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {found.map((p) => (
            <li key={p.userId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0 break-words">{p.name}{p.company ? <span className="ml-2 text-os-ui text-muted-foreground">{p.company}</span> : null}</span>
              <Button type="button" size="sm" disabled={busy} aria-label={`Add ${p.name} to the files`} onClick={() => act(p.userId, true)}>Add</Button>
            </li>
          ))}
        </ul>
      )}
      {error ? <p role="alert" className="text-os-ui text-destructive">{error}</p> : null}
    </div>
  );
}
