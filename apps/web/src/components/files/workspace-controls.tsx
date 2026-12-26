"use client";

import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { checkWorkspaceNow, openWorkspace, openWorkspaceFolder, type CheckView, type WorkspaceView } from "@/lib/actions/fileWorkspace";

/** The cloud working folder of an enquiry or a project. When the integration is off the whole control is absent (nothing to press, nothing to explain to a salesperson). */
export function WorkspaceControls({ kind, scopeId, view }: { kind: "enquiry" | "project"; scopeId: string; view: WorkspaceView }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [check, setCheck] = useState<CheckView | null>(null);
  const [mode, setMode] = useState(view.mode);
  const [path, setPath] = useState(view.mode === "ready" ? view.path : "");
  const [pending, start] = useTransition();
  const lastIso = check?.ok ? check.observedAt : view.mode === "ready" ? view.lastChecked : null;
  const checkedAt = lastIso ? new Date(lastIso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : null;
  if (view.mode === "off") return null;
  if (view.mode === "failed") return <Alert variant="destructive" role="alert">{view.message}</Alert>;
  const open = () => start(async () => { setMsg(null); const r = await openWorkspace(kind, scopeId); setMsg({ ok: r.ok, text: r.message }); if (r.ok) { setMode("ready"); setPath(r.path ?? ""); } });
  // One click on a ready folder: the tab is opened inside the click (so a phone or a pop-up blocker allows it), then sent to the folder's ordinary web address, which Microsoft opens under the
  // person's OWN sign-in. No sharing link is made and no token is in the address.
  const goTo = () => { const tab = window.open("", "_blank"); if (tab) tab.opener = null; start(async () => { setMsg(null); const r = await openWorkspaceFolder(kind, scopeId); if (r.ok && r.webUrl && tab) tab.location.href = r.webUrl; else { tab?.close(); setMsg({ ok: false, text: r.message || "The folder could not be opened. Try again." }); } }); };
  const run = () => start(async () => { setMsg(null); const r = await checkWorkspaceNow(kind, scopeId); setCheck(r); if (!r.ok) setMsg({ ok: false, text: r.message }); });
  return (
    <section aria-label="Working folder" className="space-y-2 rounded-md border p-3 text-sm" data-testid="workspace-controls">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">Working folder <span className="text-xs font-normal text-muted-foreground">({view.label})</span>{view.test ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900" data-testid="test-adapter-badge">Test adapter, not Microsoft</span> : null}</p>
        <div className="flex gap-2">
          {mode === "ready" ? <>{view.canOpen ? <Button type="button" size="sm" disabled={pending} onClick={goTo}>Open working folder</Button> : null}<Button type="button" size="sm" variant="outline" disabled={pending} onClick={run}>Check now</Button></> : view.canOpen ? <Button type="button" size="sm" disabled={pending} onClick={open}>Open working folder</Button> : null}
        </div>
      </div>
      {mode === "ready" ? <p className="text-xs text-muted-foreground" data-testid="workspace-path">Folder: <span className="font-mono">{path}</span>. Check now is optional: it refreshes what the cloud shows.{checkedAt ? <> Last checked <span data-testid="last-checked">{checkedAt}</span>.</> : null}</p> : <p className="text-xs text-muted-foreground">{view.canOpen ? "No working folder yet. Opening it creates one folder for this record, once." : "The working folder has not been prepared yet. The person who manages this prepares it."}</p>}
      {msg ? <Alert variant={msg.ok ? "default" : "destructive"} role={msg.ok ? "status" : "alert"}>{msg.text}</Alert> : null}
      {check?.ok ? (
        <div className="space-y-1 text-xs" data-testid="workspace-check" role="status">
          <p>The cloud showed this at {new Date(check.observedAt ?? "").toLocaleTimeString()}. Files not yet synced from a computer are not included.</p>
          <p>Found {check.matched?.length ?? 0}{check.unmatched?.length ? `, ${check.unmatched.length} not matched to anything (${check.unmatched.join(", ")})` : ""}{check.missing?.length ? `, ${check.missing.length} no longer there (${check.missing.join(", ")})` : ""}{check.incomplete ? ". The folder is large, so only part was read." : "."}</p>
          {check.attention?.length ? (
            <div data-testid="check-attention" className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-900">
              <p className="font-medium">{check.attention.length === 1 ? "1 file needs attention" : `${check.attention.length} files need attention`}</p>
              <ul className="list-disc pl-4">{check.attention.map((a, i) => <li key={i} className="break-words [overflow-wrap:anywhere]"><span className="font-medium">{a.name}</span>: {a.what}.</li>)}</ul>
            </div>
          ) : null}
          {check.attentionFailed ? <p data-testid="check-attention-failed" className="text-muted-foreground">Which files changed could not be loaded, so their last known status is kept. Nothing is shown as current.</p> : null}
        </div>
      ) : null}
    </section>
  );
}
