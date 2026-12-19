"use client";

import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { removeFileRequest, saveFileRequest } from "@/lib/actions/fileRequests";
import type { FileRequest, FileRequestState } from "@/lib/crm/file-requests-data";

const STATE_LABEL: Record<FileRequestState, string> = { awaiting_client: "Waiting for the client", received: "Received", needs_revision: "Needs a revision", not_needed: "Not needed" };
const KINDS: [string, string][] = [["client_brief", "Client brief"], ["purchase_order", "Purchase order"], ["technical_drawing", "Technical drawing"], ["site_photos", "Site photos"], ["other", "Other"]];
const NEXT: Record<FileRequestState, string> = { awaiting_client: "Chase the client", received: "Nothing to do", needs_revision: "Ask the client for a revised copy", not_needed: "Nothing to do" };

export function FileChecklistList({ opportunityId, requests, canEdit, files, people, personName, currentUserId }: {
  opportunityId: string; requests: FileRequest[]; canEdit: boolean; files: { id: string; name: string }[]; people: { id: string; name: string }[]; personName: Record<string, string>; currentUserId: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState(""); const [kind, setKind] = useState("client_brief");
  const [pending, start] = useTransition();
  const save = (r: { label: string; kind: string; state: FileRequestState; nextAction?: string; fileId?: string | null; ownerId?: string | null }) => start(async () => { setError(null); const res = await saveFileRequest({ opportunityId, ...r }); if (res.error) setError(res.error); });
  return (
    <div className="space-y-3" data-testid="file-checklist">
      {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}
      {requests.length === 0 ? <p className="text-sm text-muted-foreground">No documents are being collected yet.{canEdit ? " Add the ones you need from the client." : " The enquiry owner can add them."}</p> : (
        <ul className="divide-y rounded-md border">
          {requests.map((r) => (
            <li key={r.id} className="space-y-1.5 p-3 text-sm" data-testid={`request-${r.kind}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">{r.label} <Badge variant={r.state === "received" ? "secondary" : r.state === "needs_revision" ? "destructive" : "outline"}>{STATE_LABEL[r.state]}</Badge></p>
                <p className="text-xs text-muted-foreground">Owner: {r.ownerId ? (r.ownerId === currentUserId ? "You" : personName[r.ownerId] ?? "Former colleague") : "Nobody"}</p>
              </div>
              <p className="text-xs text-muted-foreground">Next: {r.nextAction ?? NEXT[r.state]}{r.fileId ? ` · file: ${files.find((f) => f.id === r.fileId)?.name ?? "removed from the enquiry"}` : ""}</p>
              {canEdit ? (
                <div className="flex flex-wrap items-center gap-2">
                  {r.state !== "received" ? (
                    <select aria-label={`File received for ${r.label}`} className="h-8 rounded-md border bg-background px-2 text-xs" defaultValue="" disabled={pending || files.length === 0}
                      onChange={(e) => { if (e.target.value) save({ label: r.label, kind: r.kind, state: "received", fileId: e.target.value, ownerId: r.ownerId }); }}>
                      <option value="">{files.length === 0 ? "Upload the file below first" : "Mark received: choose the uploaded file"}</option>
                      {files.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                  ) : null}
                  {r.state !== "needs_revision" ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => save({ label: r.label, kind: r.kind, state: "needs_revision", ownerId: r.ownerId, nextAction: "Ask the client for a revised copy" })}>Needs revision</Button> : null}
                  {r.state !== "awaiting_client" ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => save({ label: r.label, kind: r.kind, state: "awaiting_client", ownerId: r.ownerId })}>Waiting for client</Button> : null}
                  {r.state !== "not_needed" ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => save({ label: r.label, kind: r.kind, state: "not_needed", ownerId: r.ownerId })}>Not needed</Button> : null}
                  <select aria-label={`Who chases ${r.label}`} className="h-8 rounded-md border bg-background px-2 text-xs" value={r.ownerId ?? ""} disabled={pending}
                    onChange={(e) => save({ label: r.label, kind: r.kind, state: r.state, fileId: r.fileId, nextAction: r.nextAction ?? undefined, ownerId: e.target.value || null })}>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => start(async () => { setError(null); const res = await removeFileRequest(opportunityId, r.id); if (res.error) setError(res.error); })}>Remove</Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (!label.trim()) { setError("Name the document."); return; } save({ label, kind, state: "awaiting_client" }); setLabel(""); }}>
          <label className="text-xs">Document<input aria-label="Document name" className="mt-1 block h-8 w-56 rounded-md border bg-background px-2 text-sm" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="e.g. Final drawing (Arabic)" /></label>
          <label className="text-xs">Type<select aria-label="Document type" className="mt-1 block h-8 rounded-md border bg-background px-2 text-sm" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
          <Button type="submit" size="sm" disabled={pending}>Add to the list</Button>
        </form>
      ) : <p className="text-xs text-muted-foreground">Only the enquiry owner or a founder can change this list. Everyone in Sales can read it.</p>}
    </div>
  );
}
