"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { addFileRequest, removeFileRequest, saveFileRequest, setFileRequestOwner } from "@/lib/actions/fileRequests";
import { attachCloudFile, listEnquiryCloudFiles, type CloudFileOption } from "@/lib/actions/fileWorkspace";
import { getEnquiryCloudMode, listEnquiryMicrosoftFiles, registerEnquiryUpload, selectEnquiryMicrosoftFile, startEnquiryUpload, cancelEnquiryUpload, type EnquiryCloudMode } from "@/lib/actions/crmCloudFiles";
import { MicrosoftUpload, type DirectUploadAdapter } from "@/components/files/microsoft-upload";
import { OpenMicrosoftFileButtons, OpenMicrosoftFolderButton } from "./microsoft-file-buttons";
import { OpenFileButton } from "./quick-actions";
import { isPickerBusy, markPickerBusy, releasePicker, requestPicker } from "./file-picker-slot";
import { CRM_FILE_ACCEPT, useCrmUpload } from "./use-crm-upload";
import type { FileRequest, FileRequestState } from "@/lib/crm/file-requests-data";
import type { FileHistoryEntry } from "@/lib/crm/file-request-history";
import { formatDateTime } from "@/components/sales/format";
import { useInterruptedText, useWritesHeld } from "@/lib/pwa/write-tracker";

const STATE_LABEL: Record<FileRequestState, string> = { awaiting_client: "Missing", received: "Received", needs_revision: "Needs a revision", not_needed: "Not needed" };
const KINDS: [string, string][] = [["client_brief", "Client brief"], ["purchase_order", "Purchase order"], ["technical_drawing", "Technical drawing"], ["site_photos", "Site photos"], ["other", "Other"]];
const PICKER_BUSY = "A file is still being added. Wait for it to finish, then add another.";
const NEXT: Record<FileRequestState, string> = { awaiting_client: "Chase the client", received: "Nothing to do", needs_revision: "Ask the client for a revised copy", not_needed: "Nothing to do" };

export function FileChecklistList({ opportunityId, requests, canEdit, files, filesFailed = false, people, personName, currentUserId, cloud = {}, cloudReady = false, cloudFailed = false, closed = false, history = [] }: {
  opportunityId: string; requests: FileRequest[]; canEdit: boolean; /** The enquiry is closed: nobody is pointed at updating it. */ closed?: boolean; files: { id: string; name: string; purpose?: string | null; cloud?: boolean; /** "file" is a private file (Open/Download goes through the signed link). */ kind?: string }[]; /** The enquiry's files could not be read: a row's file is then "could not be loaded", never "removed". */ filesFailed?: boolean; people: { id: string; name: string }[]; personName: Record<string, string>; currentUserId: string; cloud?: Record<string, string>; cloudReady?: boolean; /** The Microsoft state read failed: say so; never look empty or current. */ cloudFailed?: boolean; /** Which file was on each row, who changed it and when; null when it could not be loaded. */ history?: FileHistoryEntry[] | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState(""); const [kind, setKind] = useState("client_brief");
  const [pendingT, start] = useTransition();
  // A save whose reply was lost has an unknown result: the person stays here with what they typed, and nothing more is saved until the page has been re-read from the server.
  const held = useWritesHeld();
  const pending = pendingT || held;
  const [interrupted, setInterrupted] = useState<string | null>(null);
  const interruptedText = useInterruptedText(interrupted);
  const unconfirmed = interrupted ? interruptedText ?? `The result could not be confirmed, so ${interrupted} may or may not have been recorded. Reload the page and check the list before trying again.` : null;
  const attempt = async (what: string, run: () => Promise<void>, onThrow?: () => void) => {
    setError(null); setInterrupted(null);
    try { await run(); } catch { onThrow?.(); setInterrupted(what); }
  };
  // One picker on the page: the row's "Attach file" and the "Add file" entry share a slot (file-picker-slot.ts). A file in flight is never closed or swapped.
  const [openRow, setOpenRow] = useState<string | null>(null);
  const closeRow = () => { if (isPickerBusy("row")) return; releasePicker("row"); setOpenRow(null); };
  const toggleRow = (id: string) => {
    if (openRow === id) { closeRow(); return; }
    if (isPickerBusy("row")) { setError(PICKER_BUSY); return; }
    if (!requestPicker("row", () => setOpenRow(null))) { setError(PICKER_BUSY); return; }
    setError(null); setOpenRow(id);
  };
  const setRowBusy = useCallback((b: boolean) => markPickerBusy("row", b), []);
  useEffect(() => () => releasePicker("row"), []);
  // Every change names the row (its id) and the revision this screen is showing. If someone else changed or removed the row meanwhile, the database refuses, the message says so and the page shows the latest.
  const save = (r: FileRequest, state: FileRequestState, nextAction?: string) => start(() => attempt("your change", async () => { const res = await saveFileRequest({ opportunityId, requestId: r.id, expectedRevision: r.revision, state, nextAction }); if (res.error) setError(res.error); }));
  return (
    <div className="space-y-3" data-testid="file-checklist">
      {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}
      {unconfirmed ? <Alert variant="warning" role="alert" data-testid="checklist-unconfirmed">{unconfirmed}</Alert> : null}
      {filesFailed ? <Alert variant="warning" role="status" data-testid="files-read-failed">The enquiry&apos;s files could not be loaded, so attached files are not shown and no existing file can be chosen. Nothing was changed. Reload the page to try again.</Alert> : null}
      {history === null ? <Alert variant="warning" role="status" data-testid="file-history-failed">The history of attached files could not be loaded. Nothing was changed. Reload the page to try again.</Alert> : null}
      {requests.length === 0 ? <p className="text-sm text-muted-foreground">No documents are being collected yet.{canEdit ? " Add the ones you need from the client." : " The enquiry owner can add them."}</p> : (
        <ul className="grid grid-cols-1 divide-y rounded-md border">
          {requests.map((r) => (
            <li key={r.id} className="min-w-0 space-y-1.5 p-3 text-sm [overflow-wrap:anywhere]" data-testid={`request-${r.kind}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">{r.label} <Badge variant={r.state === "received" ? "secondary" : r.state === "needs_revision" ? "destructive" : "outline"}>{STATE_LABEL[r.state]}</Badge></p>
                <p className="text-xs text-muted-foreground">Owner: {r.ownerId ? (r.ownerId === currentUserId ? "You" : personName[r.ownerId] ?? "Former colleague") : "Nobody"}</p>
              </div>
              <p className="text-xs text-muted-foreground">Next: {r.nextAction ?? NEXT[r.state]}{r.fileId ? ` · file: ${files.find((f) => f.id === r.fileId)?.name ?? (filesFailed ? "could not be loaded" : "removed from the enquiry")}` : ""}</p>
              {r.fileId && files.find((f) => f.id === r.fileId)?.cloud ? <OpenMicrosoftFileButtons key={`${cloud[r.fileId] ?? "none"}:${cloudFailed}`} fileId={r.fileId} name={files.find((f) => f.id === r.fileId)!.name} /> : null}
              {r.fileId && files.find((f) => f.id === r.fileId)?.kind === "file" ? <OpenFileButton fileId={r.fileId} name={files.find((f) => f.id === r.fileId)!.name} /> : null}
              {r.fileId && cloud[r.fileId] === "changed" ? <p role="status" className="text-xs text-amber-700">{canEdit && r.state === "received" ? "Changed in Microsoft since it was attached. Add the latest file again to use it." : `Changed in Microsoft since it was attached. It opens only as recorded.${canEdit || closed ? "" : " Ask the enquiry owner or a founder to review the change."}`}</p> : null}
              {r.fileId && cloud[r.fileId] === "unknown" ? <p role="status" className="text-xs text-muted-foreground" data-testid="cloud-not-checked">This file has not been checked in Microsoft yet. Use Check now to see whether it changed.</p> : null}
              {r.fileId && cloudFailed && files.find((f) => f.id === r.fileId)?.cloud ? <p role="status" className="text-xs text-amber-700" data-testid="cloud-state-failed">The Microsoft status of this file could not be loaded. Nothing was changed. Reload the page to try again.</p> : null}
              {r.fileId && cloud[r.fileId] === "missing" ? <p role="status" className="text-xs text-destructive">Missing in Microsoft. The attached file was moved or deleted there.</p> : null}
              {canEdit ? (
                <div className="flex flex-wrap items-center gap-2">
                  {(r.state !== "received" && r.state !== "not_needed") || (r.state === "received" && r.fileId && (cloud[r.fileId] === "changed" || cloud[r.fileId] === "missing")) ? <Button type="button" size="sm" disabled={pending} aria-expanded={openRow === r.id} onClick={() => toggleRow(r.id)}>{openRow === r.id ? "Cancel" : r.state === "received" ? "Add latest file" : "Attach file"}</Button> : null}
                  {r.state !== "needs_revision" && r.state !== "not_needed" ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => save(r, "needs_revision", "Ask the client for a revised copy")}>Needs revision</Button> : null}
                  {r.state !== "not_needed" ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => save(r, "not_needed")}>Not needed</Button> : null}
                  {r.state === "not_needed" || r.state === "needs_revision" ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => save(r, "awaiting_client")}>Missing</Button> : null}
                  <select aria-label={`Who chases ${r.label}`} className="h-8 rounded-md border bg-background px-2 text-xs" value={r.ownerId ?? ""} disabled={pending}
                    onChange={(e) => { const ownerId = e.target.value || null; start(() => attempt("the change of who chases it", async () => { const res = await setFileRequestOwner({ opportunityId, requestId: r.id, ownerId }); if (res.error) setError(res.error); })); }}>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => start(() => attempt("the removal", async () => { const res = await removeFileRequest(opportunityId, r.id, r.revision); if (res.error) setError(res.error); }))}>Remove</Button>
                </div>
              ) : null}
              <RowHistory entries={history?.filter((h) => h.requestId === r.id) ?? []} label={r.label} who={(id) => (id === null ? "the system" : id === currentUserId ? "you" : personName[id] ?? "a former colleague")} />
              {canEdit && openRow === r.id ? <AddFileToRow opportunityId={opportunityId} request={r} files={files} cloudReady={cloudReady} onBusyChange={setRowBusy} onSaved={() => { markPickerBusy("row", false); releasePicker("row"); setOpenRow(null); }} onError={setError} /> : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (pending) return; if (!label.trim()) { setError("Name the document."); return; } const submitted = label; const keep = () => setLabel((cur) => cur || submitted); setLabel(""); start(() => attempt(`"${submitted.trim()}"`, async () => { const res = await addFileRequest({ opportunityId, label: submitted, kind }); if (res.error) { setError(res.error); keep(); } }, keep)); }}>
          <label className="text-xs">Document needed<input aria-label="Document name" className="mt-1 block h-8 w-56 rounded-md border bg-background px-2 text-sm" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="e.g. Final drawing (Arabic)" /></label>
          <label className="text-xs">Type<select aria-label="Document type" className="mt-1 block h-8 rounded-md border bg-background px-2 text-sm" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
          <Button type="submit" size="sm" disabled={pending}>Add to checklist</Button>
          <p className="w-full text-xs text-muted-foreground" data-testid="checklist-no-message">This only records what you need. It does not send the client a message.</p>
        </form>
      ) : <p className="text-xs text-muted-foreground">Only the enquiry owner or a founder can change this list. Everyone in Sales can read it.</p>}
    </div>
  );
}

/** The row's files over time, newest first. Only what was recorded: a row changed before the history existed shows nothing for that time. */
function RowHistory({ entries, label, who }: { entries: FileHistoryEntry[]; label: string; who: (id: string | null) => string }) {
  if (entries.length === 0) return null;
  return (
    <details className="text-xs" data-testid="file-history">
      <summary className="w-fit cursor-pointer select-none rounded py-1 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">File history ({entries.length})<span className="sr-only"> for {label}</span></summary>
      <ol className="mt-1 space-y-1 text-muted-foreground [overflow-wrap:anywhere]">
        {[...entries].reverse().map((h) => (
          <li key={h.id}>{h.action === "linked" ? `${h.fileName} linked` : h.action === "replaced" ? `${h.previousFileName} replaced by ${h.fileName}` : `${h.previousFileName} taken off this row`} by {who(h.actorId)} · {formatDateTime(h.at)}</li>
        ))}
      </ol>
    </details>
  );
}

// What the row already knows decides the type of the file: the client brief is a brief, the purchase order a purchase order, everything else "other". The person picks nothing twice.
const PURPOSE_FOR_KIND: Record<string, string> = { client_brief: "brief", purchase_order: "purchase_order" };

/** One place to attach the file: upload it, or choose one already on the enquiry. Either way the row becomes Received at once, with no second upload and no separate "mark received". */
function AddFileToRow({ opportunityId, request, files, cloudReady, onSaved, onError, onBusyChange }: { opportunityId: string; request: FileRequest; files: { id: string; name: string; purpose?: string | null; cloud?: boolean }[]; cloudReady: boolean; onSaved: () => void; onError: (m: string | null) => void; onBusyChange?: (busy: boolean) => void }) {
  const { busy, phaseText, upload } = useCrmUpload(opportunityId);
  const [pending, start] = useTransition();
  const [msBusy, setMsBusy] = useState(false);
  useEffect(() => { onBusyChange?.(busy || pending || msBusy); }, [busy, pending, msBusy, onBusyChange]);
  const [cloudList, setCloudList] = useState<CloudFileOption[] | null>(null);
  // A file added as the client brief is never offered as a purchase order (the database refuses it too).
  const offered = (request.kind === "purchase_order" ? files.filter((f) => f.purpose !== "brief") : files).filter((f) => !f.cloud);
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
  // Which path applies is the server's answer (the company's Microsoft switch). ON: files stay in Microsoft and are attached by reference (the old copy-into-Supabase attach is never used);
  // purchase orders and other commercial files stay on the normal upload. A failed check says so and offers nothing.
  const [mode, setMode] = useState<EnquiryCloudMode | null>(null);
  useEffect(() => { let live = true; getEnquiryCloudMode(opportunityId).then((m) => { if (live) setMode(m); }).catch(() => { if (live) setMode({ mode: "failed", message: "Microsoft file management could not be checked. Nothing was changed. Try again." }); }); return () => { live = false; }; }, [opportunityId]);
  if (mode === null) return <p className="rounded-md bg-muted/40 p-2 text-xs text-muted-foreground" role="status" data-testid="add-file-checking">Checking where files are kept…</p>;
  if (mode.mode === "failed") return <Alert variant="destructive" role="alert" data-testid="cloud-mode-failed">{mode.message}</Alert>;
  if (mode.mode === "reference" && request.kind !== "purchase_order") return <MicrosoftAddFile opportunityId={opportunityId} request={request} canAdd={mode.canAdd} onSaved={onSaved} onError={onError} onBusyChange={setMsBusy} />;
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-md bg-muted/40 p-2" data-testid="add-file-to-row">
      {mode.mode === "reference" ? <p className="w-full text-xs text-muted-foreground" data-testid="commercial-stays-here">Purchase orders and other commercial files are kept in the normal Sales store, not in Microsoft. Upload it here.</p> : null}
      <label className="min-w-0 max-w-full text-xs">Upload a file<input aria-label={`Upload file for ${request.label}`} type="file" accept={CRM_FILE_ACCEPT} disabled={busy || pending} onChange={onFile} className="mt-1 block w-full max-w-full text-xs" /></label>
      {offered.length > 0 ? (
        <label className="min-w-0 max-w-full text-xs">or use a file already on the enquiry
          <select aria-label={`File received for ${request.label}`} className="mt-1 block h-8 w-full max-w-full rounded-md border bg-background px-2 text-xs" defaultValue="" disabled={busy || pending} onChange={(e) => { if (e.target.value) attach(e.target.value); }}>
            <option value="">Choose a file</option>
            {offered.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
      ) : null}
      {cloudReady && mode.mode === "off" ? (cloudList === null
        ? <Button type="button" size="sm" variant="outline" disabled={busy || pending} onClick={loadCloud}>Choose a file saved in the Microsoft folder</Button>
        : cloudList.length === 0 ? <p className="text-xs text-muted-foreground">No attachable files in the Microsoft folder yet. Save the file there, then choose again.</p> : (
          <label className="min-w-0 max-w-full text-xs">Saved in the Microsoft folder
            <select aria-label={`Microsoft folder file for ${request.label}`} className="mt-1 block h-8 w-full max-w-full rounded-md border bg-background px-2 text-xs" defaultValue="" disabled={busy || pending} onChange={(e) => { if (e.target.value) attachCloud(e.target.value); }}>
              <option value="">Choose a file</option>
              {cloudList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>)) : null}
      {busy ? <span role="status" className="text-xs text-muted-foreground">{phaseText}</span> : null}
    </div>
  );
}

/** Microsoft path for a checklist row: upload straight to Microsoft, or choose a file already in the enquiry's Microsoft folder. The row is linked by reference; no file is copied anywhere. */
function MicrosoftAddFile({ opportunityId, request, canAdd, onSaved, onError, onBusyChange }: { opportunityId: string; request: FileRequest; canAdd: boolean; onSaved: () => void; onError: (m: string | null) => void; onBusyChange?: (busy: boolean) => void }) {
  const purpose = request.kind === "client_brief" ? "brief" : "other";
  const replacing = request.state === "received" && !!request.fileId;     // only the deliberate "Add latest file" on a received row replaces; the server refuses an occupied row otherwise
  const [pending, start] = useTransition();
  const [folder, setFolder] = useState<{ id: string; name: string; versionId: string }[] | null>(null);
  // The checklist row is linked (and shown Received) ONLY after the server confirmed the recording: either against the completion receipt, or by the person's explicit choice of a candidate.
  const adapter: DirectUploadAdapter = {
    start: async (name, sizeBytes) => { const r = await startEnquiryUpload({ opportunityId, name, sizeBytes, purpose }); return r.ok ? { ok: true, address: r.session.address, expiresAt: r.session.expiresAt, attempt: r.attempt } : { ok: false, message: r.message, suggestedName: "suggestedName" in r ? (r as { suggestedName?: string }).suggestedName : undefined }; },
    abandon: async (name, sizeBytes, attempt) => { await cancelEnquiryUpload({ opportunityId, name, sizeBytes, attempt: attempt ?? undefined }); },
    register: async (name, sizeBytes, rc) => {
      const r = await registerEnquiryUpload({ opportunityId, name, sizeBytes, purpose, label: request.label, itemId: rc.itemId, etag: rc.etag, ctag: rc.ctag, attempt: rc.attempt ?? undefined });
      if (r.ok) return { ok: true, item: { id: r.itemId, versionId: r.versionId } };
      return "candidates" in r ? { ok: false, message: r.message, code: r.code, unconfirmed: { candidates: r.candidates } } : { ok: false, message: r.message, code: r.code };
    },
    select: async (c, name, size, attempt) => {
      const r = await selectEnquiryMicrosoftFile({ opportunityId, requestId: request.id, expectedRevision: request.revision, replace: replacing, itemId: c.id, versionId: c.versionId!, ...(attempt ? { upload: { name, sizeBytes: size, attempt } } : {}) });
      if (!r.ok) return { ok: false, message: r.message, code: r.code };
      onSaved();
      return { ok: true };
    },
  };
  const select = (itemId: string, versionId: string) => start(async () => { onError(null); const r = await selectEnquiryMicrosoftFile({ opportunityId, requestId: request.id, expectedRevision: request.revision, replace: replacing, itemId, versionId }); if (!r.ok) onError(r.message); else onSaved(); });
  const loadFolder = () => start(async () => { onError(null); const r = await listEnquiryMicrosoftFiles(opportunityId); if (!r.ok) onError(r.message); else { setFolder(r.available); if (r.incomplete) onError("Only part of the folder was read. If your file is missing, open the folder to check it."); } });
  if (!canAdd) return <p className="rounded-md bg-muted/40 p-2 text-xs text-muted-foreground" data-testid="cannot-add">Only the enquiry owner or a founder can add files here.</p>;
  return (
    <div className="space-y-2 rounded-md bg-muted/40 p-2" data-testid="add-file-microsoft">
      <MicrosoftUpload single adapter={adapter} disabled={pending} onBusyChange={onBusyChange} onRecorded={(_name, item) => { if (item) select(item.id, item.versionId); }} />
      <div className="flex flex-wrap items-end gap-2">
        {folder === null ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={loadFolder}>Choose a file from the Microsoft folder</Button>
          : folder.length === 0 ? <p className="text-xs text-muted-foreground">No files in the Microsoft folder yet. Upload one, or save it there, then choose again.</p> : (
            <label className="min-w-0 max-w-full text-xs">In the Microsoft folder
              <select aria-label={`Microsoft folder file for ${request.label}`} className="mt-1 block h-8 w-full max-w-full rounded-md border bg-background px-2 text-xs" defaultValue="" disabled={pending} onChange={(e) => { const c = folder.find((x) => x.id === e.target.value); if (c) select(c.id, c.versionId); }}>
                <option value="">Choose a file</option>
                {folder.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>)}
        <OpenMicrosoftFolderButton opportunityId={opportunityId} onError={onError} />
      </div>
    </div>
  );
}
