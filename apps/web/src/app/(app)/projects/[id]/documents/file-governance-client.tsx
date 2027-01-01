"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { restoreProjectFile, setFileAssignee } from "@/lib/actions/projectFileGovernance";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";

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

/** Add or stop a colleague (any company) working on this project's files. Files only: it gives no access to the rest of the project. */
export function AssigneeControls({ projectId, people, assigned }: { projectId: string; people: { id: string; name: string }[]; assigned: { id: string; name: string; eligible: boolean }[] }) {
  const router = useRouter();
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (userId: string, active: boolean) => {
    setBusy(true); setError(null);
    const r = await setFileAssignee(projectId, userId, active);
    setBusy(false);
    if (r.error) return setError(r.error);
    setPick(""); router.refresh();
  };
  const free = people.filter((p) => !assigned.some((a) => a.id === p.id));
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
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm"><span>Add a colleague</span>
          <Select value={pick} onChange={(e) => setPick(e.target.value)} disabled={busy || free.length === 0}>
            <option value="">{free.length === 0 ? "No one to add" : "Choose a person"}</option>
            {free.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </label>
        <Button type="button" size="sm" disabled={busy || !pick} onClick={() => act(pick, true)}>{busy ? "Saving…" : "Add"}</Button>
      </div>
      {error ? <p role="alert" className="text-os-ui text-destructive">{error}</p> : null}
    </div>
  );
}
