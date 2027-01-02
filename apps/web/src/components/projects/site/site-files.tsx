"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { getSiteFileChoices, selectSiteFiles, type SiteFileChoice } from "@/lib/actions/projectFileGovernance";

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

/**
 * "Files for site-only crew": the Project Manager picks which ordinary working files a site-only technician can open for THIS assignment (up to 20, view only). Access ends with the assignment
 * (or sooner); withdrawing is always possible, even on a completed project; choosing more is not. Shown only when the crew has site-only people.
 */
export function SiteFilesPanel({ projectId, activityId, people, finished }: { projectId: string; activityId: string; people: { userId: string; name: string }[]; finished: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<SiteFileChoice[] | null>(null);
  const [ticked, setTicked] = useState<Record<string, Set<string>>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async (keepMessage = false) => {
    setBusy(true); setError(null); if (!keepMessage) setMsg(null);
    const r = await getSiteFileChoices(projectId, activityId, people.map((p) => p.userId));
    setBusy(false);
    if (r.error !== null) return setError(r.error);
    setChoices(r.people); setTicked(Object.fromEntries(r.people.map((c) => [c.crewId, new Set(c.files.filter((f) => f.selected).map((f) => f.id))])));
  };
  const nameOf = (id: string) => people.find((p) => p.userId === id)?.name ?? "Site-only person";
  return (
    <div className="w-full">
      <Button type="button" size="sm" variant="outline" aria-expanded={open} onClick={async () => { const next = !open; setOpen(next); if (next && choices === null) await load(); }}>Files for site-only crew</Button>
      {!open ? null : (
        <div className="mt-2 space-y-3 rounded-md border border-border p-3" data-testid={`site-files-${activityId}`}>
          <p className="text-os-ui text-muted-foreground">Pick the working files each person can open for this assignment. They can only view them, and access ends when the assignment ends.{finished ? " This project is finished: you can take files away but not add more." : ""}</p>
          {error ? <p role="alert" className="text-os-ui text-destructive">{error} <button type="button" className="underline" onClick={() => void load()}>Try again</button></p> : null}
          {choices === null ? (busy ? <p role="status" className="text-sm">Loading…</p> : null) : choices.length === 0 ? <p role="status" className="text-sm text-muted-foreground">These people are not on this assignment any more.</p> : choices.map((c) => (
            <fieldset key={c.crewId} className="space-y-1">
              <legend className="text-sm font-medium">{nameOf(c.userId)}</legend>
              {c.files.length === 0 ? <p className="text-sm text-muted-foreground">The project has no ordinary working files yet.</p> : (
                <ul className="space-y-1">
                  {c.files.map((f) => (
                    <li key={f.id}>
                      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={ticked[c.crewId]?.has(f.id) ?? false} disabled={busy || (finished && !f.selected)}
                        onChange={(e) => setTicked((t) => { const n = new Set(t[c.crewId]); if (e.target.checked) n.add(f.id); else n.delete(f.id); return { ...t, [c.crewId]: n }; })} />
                        <span className="min-w-0 break-words">{f.name}{f.expiresAt ? <span className="ml-2 text-os-ui text-muted-foreground">until {when(f.expiresAt)}</span> : null}</span></label>
                    </li>
                  ))}
                </ul>
              )}
              <Button type="button" size="sm" disabled={busy} aria-label={`Save files for ${nameOf(c.userId)}`} onClick={async () => {
                setBusy(true); setError(null); setMsg(null);
                // the files this screen showed as chosen when it was loaded: the database refuses to bring back one that was withdrawn since
                const r = await selectSiteFiles(projectId, c.crewId, [...(ticked[c.crewId] ?? [])], undefined, c.files.filter((f) => f.selected).map((f) => f.id));
                setBusy(false);
                if (r.error !== null) return setError(r.error);
                setMsg(`Saved for ${nameOf(c.userId)}.`); await load(true); router.refresh();
              }}>Save</Button>
            </fieldset>
          ))}
          {msg ? <p role="status" className="text-os-ui text-muted-foreground">{msg}</p> : null}
        </div>
      )}
    </div>
  );
}
