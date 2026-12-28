"use client";

import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MICROSOFT_FILE_TYPE_GROUPS, suggestAlternativeName, validateMicrosoftFileName } from "@/lib/m365/fileTypes";
import { UploadError, uploadFileToSession } from "@/lib/m365/upload-client";

/**
 * Upload to a Microsoft-managed folder. The browser sends the bytes straight to Microsoft in slices; the server is asked only for a short-lived upload address (start) and, afterwards, to find
 * and record the finished file (register: the completion receipt id is a hint the server proves; without a receipt nothing is recorded and the person chooses explicitly). No file content passes through a server action, nothing is stored in Supabase, and the address is never shown, stored or logged.
 * The caller supplies start/register for its own record (a task or an enquiry); this component only drives the steps and says what happened in plain words.
 */
export type UploadStartResult = { ok: true; address: string; expiresAt: string | null; /** The server-issued attempt (signed; scoped to you, the folder, the name and size). Sent back to register: without a valid one nothing is recorded automatically. */ attempt?: string | null } | { ok: false; message: string; suggestedName?: string };
/** A file now in the folder that could be the one that was being uploaded. It is only ever recorded when the person chooses it. */
export type UploadCandidate = { id: string; name: string; sizeBytes: number; versionId: string | null };
export type UploadRegisterResult =
  | { ok: true; /** The recorded item, for a caller that links it further (a checklist row). */ item?: { id: string; versionId: string } }
  /** `unconfirmed`: there was no completion receipt, so nothing was recorded. `candidates` are the files now in the folder, for an explicit choice. */
  | { ok: false; message: string; /** The server's refusal code (for example "retry", "not_found", "changed", "stale"). A definitive revision mismatch (`changed`, `stale`) is never retried as the same claim. */ code?: string; unconfirmed?: { candidates: UploadCandidate[] } };
export type UploadReceipt = { itemId?: string; etag?: string | null; ctag?: string | null; attempt?: string | null };
export type DirectUploadAdapter = {
  start: (name: string, size: number) => Promise<UploadStartResult>;
  /** `receipt` is Microsoft's completion receipt (item id and the content tags of the revision that finished) plus the server-issued attempt. The server proves the item itself; without a complete receipt and a valid attempt it records NOTHING and answers with candidates. */
  register: (name: string, size: number, receipt: UploadReceipt) => Promise<UploadRegisterResult>;
  /** Explicitly record a file the person picked from the candidates (a fresh server check by id). */
  select?: (candidate: UploadCandidate, name: string, size: number, attempt?: string | null) => Promise<UploadRegisterResult>;
  /** The browser gave up (cancelled, expired or refused): lets the server close the upload it registered at start, so it no longer holds a move or a completion. Best effort. */
  abandon?: (name: string, size: number, attempt: string | null) => Promise<void>;
};

type Status = "uploading" | "recording" | "done" | "failed" | "clash" | "unconfirmed" | "unrecorded" | "cancelled";
type Entry = { key: number; file: File; name: string; status: Status; sent: number; message: string; suggested?: string; candidates?: UploadCandidate[]; checked?: boolean; /** The file was recorded by an explicit choice from the folder (the record may be one another person already made); the screen then never says "Uploaded." */ chosen?: boolean; receipt?: UploadReceipt; attempt?: string | null; /** The server answered that the finished revision is not the one that was uploaded: the same claim is never retried; the person looks at the folder instead. */ definitive?: boolean };
/** Refusals that are final for THAT claim (the file in the folder is not the revision that finished). Everything else (a read that failed, a not-yet-visible file) is temporary and may be asked again. */
const DEFINITIVE_CODES = new Set(["changed", "stale"]);

const GROUP_WORDS: Record<keyof typeof MICROSOFT_FILE_TYPE_GROUPS, string> = {
  video: "video", audio: "audio", images: "images", adobeDesign: "Adobe and design files", animationShow: "animation and show files", unityUnreal: "Unity and Unreal", threeD: "3D", cad: "CAD", documents: "documents", archives: "archives",
};
export const SUPPORTED_TYPES_HINT = `Supported: ${(Object.keys(MICROSOFT_FILE_TYPE_GROUPS) as (keyof typeof MICROSOFT_FILE_TYPE_GROUPS)[]).map((g) => GROUP_WORDS[g]).join(", ")}. Programs and macro-enabled files are not accepted.`;
export const LARGE_MOBILE_HINT = "On a phone, for a very large file, use the OneDrive app to save it into this folder, then choose the file here.";

const mb = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1048576))} MB`);

export const SINGLE_FILE_MESSAGE = "This row holds one file. Choose or drop a single file; nothing was uploaded.";
export const SINGLE_BUSY_MESSAGE = "Wait for the current file to finish (or cancel it) before adding another; this row holds one file. Nothing new was uploaded.";

export function MicrosoftUpload({ adapter, onRecorded, onRefresh, disabled, compact, single, onBusyChange, successResetKey, onStart }: { adapter: DirectUploadAdapter; onRecorded: (name: string, item?: { id: string; versionId: string }) => void; /** After an unconfirmed upload the person checks the folder; this reloads the list. */ onRefresh?: () => void; disabled?: boolean; compact?: boolean; /** One file only (a checklist row): several files are refused BEFORE any network call, and a second file is refused while one is in progress. Batch upload elsewhere is unchanged. */ single?: boolean; /** Tells the caller whether a file is in flight or waiting for the person's choice, so the surrounding picker is not closed or swapped under it. */ onBusyChange?: (busy: boolean) => void; /** When given (for example the chosen purpose), finished "Uploaded." lines are cleared when it changes and when another file is started, so an old success never reads as the new file's. */ successResetKey?: string; /** A new file was accepted and is about to start. */ onStart?: () => void }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const aborts = useRef(new Map<number, AbortController>());
  const next = useRef(1);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const inFlight = entries.some((e) => e.status === "uploading" || e.status === "recording" || e.status === "unconfirmed" || e.status === "unrecorded");
  useEffect(() => { onBusyChange?.(inFlight); }, [inFlight, onBusyChange]);
  // A changed reset key clears finished successes during this render (not in an effect), so the old line never shows against the new choice.
  const [shownFor, setShownFor] = useState(successResetKey);
  if (shownFor !== successResetKey) { setShownFor(successResetKey); setEntries((l) => l.filter((e) => e.status !== "done")); }
  const patch = (key: number, p: Partial<Entry>) => setEntries((l) => l.map((e) => (e.key === key ? { ...e, ...p } : e)));

  // One file at a time, in the order chosen (bounded memory, one connection).
  const run = async (key: number, file: File, name: string) => {
    patch(key, { name, status: "uploading", sent: 0, message: "", chosen: false, suggested: undefined, receipt: undefined, definitive: false, candidates: undefined, checked: false });
    const bad = validateMicrosoftFileName(name);
    if (!bad.ok) { patch(key, { status: "failed", message: bad.error }); return; }
    if (file.size === 0) { patch(key, { status: "failed", message: "This file is empty, so it cannot be uploaded." }); return; }
    let s: UploadStartResult;
    try { s = await adapter.start(name, file.size); } catch { patch(key, { status: "failed", message: "The upload could not be started. Nothing was uploaded. Try again." }); return; }
    if (!s.ok) { patch(key, s.suggestedName ? { status: "clash", message: s.message, suggested: s.suggestedName } : { status: "failed", message: s.message }); return; }
    const ac = new AbortController(); aborts.current.set(key, ac);
    const attempt = s.attempt ?? null; patch(key, { attempt });
    // Register against the completion receipt. A refusal keeps the receipt so "Check again" re-asks the server WITHOUT sending a byte again.
    const recordReceipt = async (receipt: UploadReceipt) => {
      patch(key, { status: "recording", message: "", receipt });
      let r: UploadRegisterResult;
      try { r = await adapter.register(name, file.size, receipt); } catch { r = { ok: false, message: "The file could not be recorded just now. It is in the Microsoft folder; nothing was sent again." }; }
      if (r.ok) { patch(key, { status: "done", sent: file.size }); onRecorded(name, r.item); return; }
      afterRefusal(key, r, receipt, attempt);
    };
    // No receipt (lost reply, interruption): look at the folder, record NOTHING, never send again. The person chooses from what is there.
    const lookAfterLoss = async (why: string) => {
      patch(key, { status: "recording", message: "" });
      let r: UploadRegisterResult;
      try { r = await adapter.register(name, file.size, attempt ? { attempt } : {}); } catch { r = { ok: false, message: "" }; }
      if (!r.ok && r.unconfirmed) { patch(key, { status: "unconfirmed", message: r.message || why, candidates: r.unconfirmed.candidates, checked: true, receipt: undefined }); return; }
      patch(key, { status: "unconfirmed", message: why, candidates: [], checked: false });
    };
    try {
      const item = await uploadFileToSession(file, { address: s.address, expiresAt: s.expiresAt }, { signal: ac.signal, onProgress: (sent) => patch(key, { sent }) });
      await recordReceipt({ itemId: item.id, etag: item.etag ?? null, ctag: item.ctag ?? null, attempt });
    } catch (e) {
      const kind = e instanceof UploadError ? e.kind : "network";
      if (kind === "cancelled" || kind === "refused" || kind === "expired" || kind === "name_conflict") void Promise.resolve(adapter.abandon?.(name, file.size, attempt)).catch(() => undefined);
      if (kind === "cancelled") patch(key, { status: "cancelled", message: "Upload cancelled. Nothing was added." });
      else if (kind === "name_conflict" && e instanceof UploadError && !e.confirmed) patch(key, { status: "failed", message: e.message });          // a conflict Microsoft did not call a duplicate name: neutral words, no rename offer
      else if (kind === "name_conflict") patch(key, { status: "clash", message: "A file with this name is already in the folder. Nothing was replaced.", suggested: suggestAlternativeName(name, []) });
      else if (kind === "refused" || kind === "expired") patch(key, { status: "failed", message: e instanceof UploadError ? e.message : "The upload did not complete." });
      else await lookAfterLoss("We could not confirm that this file arrived, so nothing was recorded and nothing was sent again. Check the files below.");
    } finally { aborts.current.delete(key); }
  };
  // A refusal of a registration, by kind. `unconfirmed` (the server could not prove the file automatically: missing or unproven signed attempt, missing completion tag, lost reply) shows the files that might be this one
  // for an explicit choice; the receipt is dropped so Check again LISTS the folder and never retries the same unprovable claim. A definitive revision mismatch is the same (look at the folder, do not re-ask). Only a
  // temporary failure keeps the receipt, so Check again may ask the same claim again.
  const afterRefusal = (key: number, r: Extract<UploadRegisterResult, { ok: false }>, receipt: UploadReceipt | undefined, attempt: string | null | undefined) => {
    if (r.unconfirmed) { patch(key, { status: "unconfirmed", message: r.message, candidates: r.unconfirmed.candidates, checked: true, receipt: undefined, attempt, definitive: false }); return; }
    // The folder could not be read completely: say so, keep what was shown, never claim the file is absent; Check again lists the folder (it does not re-ask the claim).
    if (r.code === "incomplete") { patch(key, { status: "unconfirmed", message: r.message, checked: false, receipt: undefined, attempt, definitive: false }); return; }
    if (r.code && DEFINITIVE_CODES.has(r.code)) { patch(key, { status: "unrecorded", message: r.message, receipt: undefined, attempt, definitive: true }); return; }
    patch(key, { status: "unrecorded", message: r.message, receipt, attempt, definitive: false });
  };
  // "Check again" after an unconfirmed outcome or an unrecorded receipt: a fresh server check, never a new upload. With a receipt that is only temporarily unconfirmed, the same claim is asked again; otherwise the folder is listed.
  const recheck = async (e: Entry) => {
    if (e.receipt && !e.definitive) { patch(e.key, { status: "recording", message: "" }); let r: UploadRegisterResult; try { r = await adapter.register(e.name, e.file.size, e.receipt); } catch { r = { ok: false, message: "The file could not be recorded just now." }; }
      if (r.ok) { patch(e.key, { status: "done", sent: e.file.size }); onRecorded(e.name, r.item); } else afterRefusal(e.key, r, e.receipt, e.attempt); return; }
    patch(e.key, { status: "recording", message: "" });
    let r: UploadRegisterResult; try { r = await adapter.register(e.name, e.file.size, e.attempt ? { attempt: e.attempt } : {}); } catch { r = { ok: false, message: "The folder could not be checked just now. Nothing was recorded." }; }
    if (!r.ok && r.unconfirmed) patch(e.key, { status: "unconfirmed", message: r.message, candidates: r.unconfirmed.candidates, checked: true, definitive: false });
    else patch(e.key, { status: "unconfirmed", message: r.ok ? "" : r.message, candidates: e.candidates ?? [], checked: false, definitive: false });
  };
  const choose = async (e: Entry, c: UploadCandidate) => {
    if (!adapter.select) return;
    patch(e.key, { status: "recording", message: "" });
    let r: UploadRegisterResult; try { r = await adapter.select(c, e.name, e.file.size, e.attempt); } catch { r = { ok: false, message: "The file could not be recorded just now. Nothing was recorded." }; }
    if (r.ok) { patch(e.key, { status: "done", sent: e.file.size, chosen: true }); onRecorded(c.name, r.item); } else patch(e.key, { status: "unconfirmed", message: r.message, candidates: e.candidates, checked: true });
  };
  const enqueue = (key: number, file: File, name: string) => { chain.current = chain.current.then(() => run(key, file, name)); };
  const add = (files: FileList | File[] | null) => {
    const list = Array.from(files ?? []); if (list.length === 0) return;
    if (single) {
      if (list.length > 1) { setNotice(SINGLE_FILE_MESSAGE); return; }                           // before any network call: no session, no link, nothing uploaded
      if (entries.some((e) => e.status === "uploading" || e.status === "recording")) { setNotice(SINGLE_BUSY_MESSAGE); return; }
    }
    setNotice(null);
    const rows = list.map((file): Entry => ({ key: next.current++, file, name: file.name, status: "uploading", sent: 0, message: "Waiting…" }));
    setEntries((l) => [...(successResetKey === undefined ? l : l.filter((e) => e.status !== "done")), ...rows]);
    onStart?.();
    for (const r of rows) enqueue(r.key, r.file, r.name);
  };
  return (
    <div className="space-y-2" data-testid="microsoft-upload">
      <div
        className={`rounded-md border border-dashed p-3 text-sm ${over ? "border-primary bg-muted/50" : ""}`} data-testid="upload-dropzone"
        onDragOver={(e) => { if (disabled) return; e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled) add(e.dataTransfer?.files ?? null); }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={disabled} onClick={() => input.current?.click()}>Upload file</Button>
          <span className="text-xs text-muted-foreground">{single ? "Choose one file, or drop it here." : compact ? "Choose files" : "Choose files, or drop them here."}</span>
          <input ref={input} type="file" multiple={!single} className="sr-only" tabIndex={-1} aria-label={single ? "Choose a file to upload" : "Choose files to upload"} data-testid="upload-input" disabled={disabled} onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
        </div>
        <p className="mt-1 text-xs text-muted-foreground" data-testid="upload-types-hint">{SUPPORTED_TYPES_HINT}</p>
        <p className="text-xs text-muted-foreground" data-testid="upload-mobile-hint">{LARGE_MOBILE_HINT}</p>
      </div>
      {notice ? <Alert role="alert" data-testid="upload-single-notice">{notice}</Alert> : null}
      {entries.length ? (
        <ul className="space-y-1" aria-label="Uploads">
          {entries.map((e) => (
            <li key={e.key} className="rounded-md border p-2 text-xs" data-testid={`upload-${e.name}`}>
              <p className="flex flex-wrap items-center justify-between gap-2"><span className="min-w-0 max-w-full break-words font-medium [overflow-wrap:anywhere]" data-testid="upload-name">{e.name} <span className="font-normal text-muted-foreground">{mb(e.file.size)}</span></span>
                {e.status === "uploading" && e.message !== "Waiting…" ? <Button type="button" size="sm" variant="ghost" onClick={() => aborts.current.get(e.key)?.abort()}>Cancel</Button> : null}
              </p>
              {e.status === "uploading" ? <p role="status">{e.message === "Waiting…" ? "Waiting…" : <progress className="w-full" value={e.sent} max={e.file.size} aria-label={`Uploading ${e.name}`} />}</p> : null}
              {e.status === "recording" ? <p role="status">Checking…</p> : null}
              {e.status === "done" ? <p role="status" data-testid="upload-done">{e.chosen ? "This file is recorded in the list." : "Uploaded."}</p> : null}
              {e.status === "cancelled" ? <p role="status">{e.message}</p> : null}
              {e.status === "failed" ? <Alert variant="destructive" role="alert">{e.message} <Button type="button" size="sm" variant="outline" className="ml-2" onClick={() => enqueueRetry(e)}>Try again</Button></Alert> : null}
              {e.status === "clash" ? <Alert role="alert" data-testid="upload-clash">{e.message} <Button type="button" size="sm" variant="outline" className="ml-2" onClick={() => { const n = e.suggested!; patch(e.key, { name: n, status: "uploading", message: "Waiting…" }); enqueue(e.key, e.file, n); }}>Upload as {e.suggested}</Button></Alert> : null}
              {e.status === "unrecorded" ? <Alert variant="destructive" role="alert" data-testid="upload-unrecorded">{e.message} <Button type="button" size="sm" variant="outline" className="ml-2" onClick={() => recheck(e)}>{e.definitive ? "See the files in the folder" : "Check again"}</Button></Alert> : null}
              {e.status === "unconfirmed" ? (
                <Alert role="alert" data-testid="upload-unconfirmed">
                  <p>{e.message}</p>
                  {e.checked && e.candidates?.length === 0 ? <p className="mt-1" data-testid="upload-nothing-arrived">No file with this name is in the folder, so it probably did not arrive. You can upload it again.</p> : null}
                  {e.candidates?.length ? (
                    <ul className="mt-1 space-y-1" aria-label="Files that might be this one" data-testid="upload-candidates">
                      {e.candidates.map((c) => <li key={c.id} className="flex flex-wrap items-center gap-2">
                        <span>{c.name} <span className="text-muted-foreground">{mb(c.sizeBytes)}</span></span>
                        {adapter.select && c.versionId ? <Button type="button" size="sm" variant="outline" onClick={() => choose(e, c)}>This is my file</Button> : <span className="text-muted-foreground">{c.versionId ? "(open the Microsoft folder to check it; nothing was recorded)" : "(not ready to choose yet; check again shortly)"}</span>}
                      </li>)}
                    </ul>
                  ) : null}
                  <span className="mt-1 flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => recheck(e)}>Check again</Button>
                    {onRefresh ? <Button type="button" size="sm" variant="outline" onClick={onRefresh}>Refresh the list</Button> : null}
                    {e.checked && e.candidates?.length === 0 ? <Button type="button" size="sm" variant="outline" onClick={() => enqueueRetry(e)}>Upload again</Button> : null}
                  </span>
                </Alert>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
  function enqueueRetry(e: Entry) { patch(e.key, { status: "uploading", message: "Waiting…" }); enqueue(e.key, e.file, e.name); }
}
