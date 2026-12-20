"use client";

import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { addFileRequest, removeFileRequest, saveFileRequest, setFileRequestOwner } from "@/lib/actions/fileRequests";
import { attachCloudFile, listEnquiryCloudFiles, type CloudFileOption } from "@/lib/actions/fileWorkspace";
import { CRM_FILE_ACCEPT, useCrmUpload } from "./use-crm-upload";
import type { FileRequest, FileRequestState } from "@/lib/crm/file-requests-data";

const STATE_LABEL: Record<FileRequestState, string> = { awaiting_client: "Missing", received: "Received", needs_revision: "Needs a revision", not_needed: "Not needed" };
const KINDS: [string, string][] = [["client_brief", "Client brief"], ["purchase_order", "Purchase order"], ["technical_drawing", "Technical drawing"], ["site_photos", "Site photos"], ["other", "Other"]];
const NEXT: Record<FileRequestState, string> = { awaiting_client: "Chase the client", received: "Nothing to do", needs_revision: "Ask the client for a revised copy", not_needed: "Nothing to do" };

export function FileChecklistList({ opportunityId, requests, canEdit, files, people, personName, currentUserId, cloud = {}, cloudReady = false }: {
  opportunityId: string; requests: FileRequest[]; canEdit: boolean; files: { id: string; name: string; purpose?: string | null }[]; people: { id: string; name: string }[]; personName: Record<string, string>; currentUserId: string; cloud?: Record<string, string>; cloudReady?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState(""); const [kind, setKind] = useState("client_brief");
  const [pending, start] = useTransition(); const [openRow, setOpenRow] = useState<string | null>(null);
  // Every change names the row (its id) and the revision this screen is showing. If someone else changed or removed the row meanwhile, the database refuses, the message says so and the page shows the latest.
  const save = (r: FileRequest, state: FileRequestState, nextAction?: string) => start(async () => { setError(null); const res = await saveFileRequest({ opportunityId, requestId: r.id, expectedRevision: r.revision, state, nextAction }); if (res.error) setError(res.error); });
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
              {r.fileId && cloud[r.fileId] === "changed" ? <p role="status" className="text-xs text-amber-700">Changed in Microsoft since it was attached. Add the latest file again to use it.</p> : null}
              {r.fileId && cloud[r.fileId] === "missing" ? <p role="status" className="text-xs text-destructive">Missing in Microsoft. The attached file was moved or deleted there.</p> : null}
              {canEdit ? (
                <div className="flex flex-wrap items-center gap-2">
                  {(r.state !== "received" && r.state !== "not_needed") || (r.state === "received" && r.fileId && (cloud[r.fileId] === "changed" || cloud[r.fileId] === "missing")) ? <Button type="button" size="sm" disabled={pending} onClick={() => setOpenRow(openRow === r.id ? null : r.id)}>{r.state === "received" ? "Add latest file" : "Add file"}</Button> : null}
                  {r.state !== "needs_revision" && r.state !== "not_needed" ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => save(r, "needs_revision", "Ask the client for a revised copy")}>Needs revision</Button> : null}
                  {r.state !== "not_needed" ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => save(r, "not_needed")}>Not needed</Button> : null}
                  {r.state === "not_needed" || r.state === "needs_revision" ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => save(r, "awaiting_client")}>Missing</Button> : null}
                  <select aria-label={`Who chases ${r.label}`} className="h-8 rounded-md border bg-background px-2 text-xs" value={r.ownerId ?? ""} disabled={pending}
                    onChange={(e) => start(async () => { setError(null); const res = await setFileRequestOwner({ opportunityId, requestId: r.id, ownerId: e.target.value || null }); if (res.error) setError(res.error); })}>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => start(async () => { setError(null); const res = await removeFileRequest(opportunityId, r.id, r.revision); if (res.error) setError(res.error); })}>Remove</Button>
                </div>
              ) : null}
              {canEdit && openRow === r.id ? <AddFileToRow opportunityId={opportunityId} request={r} files={files} cloudReady={cloudReady} onSaved={() => setOpenRow(null)} onError={setError} /> : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (!label.trim()) { setError("Name the document."); return; } const submitted = label; setLabel(""); start(async () => { setError(null); const res = await addFileRequest({ opportunityId, label: submitted, kind }); if (res.error) { setError(res.error); setLabel((cur) => cur || submitted); } }); }}>
          <label className="text-xs">Document<input aria-label="Document name" className="mt-1 block h-8 w-56 rounded-md border bg-background px-2 text-sm" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="e.g. Final drawing (Arabic)" /></label>
          <label className="text-xs">Type<select aria-label="Document type" className="mt-1 block h-8 rounded-md border bg-background px-2 text-sm" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
          <Button type="submit" size="sm" disabled={pending}>Add to the list</Button>
        </form>
      ) : <p className="text-xs text-muted-foreground">Only the enquiry owner or a founder can change this list. Everyone in Sales can read it.</p>}
    </div>
  );
}

// What the row already knows decides the type of the file: the client brief is a brief, the purchase order a purchase order, everything else "other". The person picks nothing twice.
const PURPOSE_FOR_KIND: Record<string, string> = { client_brief: "brief", purchase_order: "purchase_order" };

/** One place to attach the file: upload it, or choose one already on the enquiry. Either way the row becomes Received at once, with no second upload and no separate "mark received". */
function AddFileToRow({ opportunityId, request, files, cloudReady, onSaved, onError }: { opportunityId: string; request: FileRequest; files: { id: string; name: string; purpose?: string | null }[]; cloudReady: boolean; onSaved: () => void; onError: (m: string | null) => void }) {
  const { busy, phaseText, upload } = useCrmUpload(opportunityId);
  const [pending, start] = useTransition();
  const [cloudList, setCloudList] = useState<CloudFileOption[] | null>(null);
  // A file added as the client brief is never offered as a purchase order (the database refuses it too).
  const offered = request.kind === "purchase_order" ? files.filter((f) => f.purpose !== "brief") : files;
  const loadCloud = () => start(async () => { onError(null); const r = await listEnquiryCloudFiles(opportunityId); if (!r.ok) onError(r.message); else { setCloudList(r.items ?? []); if (r.incomplete) onError("Only part of the folder was read. If your file is missing, move it nearer the top of the folder."); } });
  const attachCloud = (id: string) => { const it = cloudList?.find((c) => c.id === id); if (!it) return; start(async () => { onError(null); const r = await attachCloudFile({ opportunityId, requestId: request.id, expectedRevision: request.revision, itemId: it.id, versionId: it.versionId }); if (!r.ok) onError(r.message); else onSaved(); }); };
  const attach = (fileId: string) => start(async () => { onError(null); const res = await saveFileRequest({ opportunityId, requestId: request.id, expectedRevision: request.revision, state: "received", fileId }); if (res.error) onError(res.error); else onSaved(); });
  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null; if (!file) return;
    onError(null);
    const r = await upload(file, PURPOSE_FOR_KIND[request.kind] ?? "other", request.label);
    if (r.error !== null) { onError(r.error); return; }
    if (!r.fileId) { onError("The file was added to the enquiry, but it could not be linked to this row. Choose it from the list."); return; }
    attach(r.fileId);
  }
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-md bg-muted/40 p-2" data-testid="add-file-to-row">
      <label className="text-xs">Upload a file<input aria-label={`Upload file for ${request.label}`} type="file" accept={CRM_FILE_ACCEPT} disabled={busy || pending} onChange={onFile} className="mt-1 block text-xs" /></label>
      {offered.length > 0 ? (
        <label className="text-xs">or use a file already on the enquiry
          <select aria-label={`File received for ${request.label}`} className="mt-1 block h-8 rounded-md border bg-background px-2 text-xs" defaultValue="" disabled={busy || pending} onChange={(e) => { if (e.target.value) attach(e.target.value); }}>
            <option value="">Choose a file</option>
            {offered.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
      ) : null}
      {cloudReady ? (cloudList === null
        ? <Button type="button" size="sm" variant="outline" disabled={busy || pending} onClick={loadCloud}>Choose a file saved in the Microsoft folder</Button>
        : cloudList.length === 0 ? <p className="text-xs text-muted-foreground">No attachable files in the Microsoft folder yet. Save the file there, then choose again.</p> : (
          <label className="text-xs">Saved in the Microsoft folder
            <select aria-label={`Microsoft folder file for ${request.label}`} className="mt-1 block h-8 rounded-md border bg-background px-2 text-xs" defaultValue="" disabled={busy || pending} onChange={(e) => { if (e.target.value) attachCloud(e.target.value); }}>
              <option value="">Choose a file</option>
              {cloudList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>)) : null}
      {busy ? <span role="status" className="text-xs text-muted-foreground">{phaseText}</span> : null}
    </div>
  );
}
