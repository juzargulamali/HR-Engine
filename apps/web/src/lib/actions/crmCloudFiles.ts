"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db, adminClient as admin, scopeOf, runtimeFor } from "@/lib/m365/context";
import { crmCloudGate } from "@/lib/m365/crm-gate";
import { isUnderRoot, verifyWorkspaceRoot } from "@/lib/m365/service";
import { CloudError, TEMP_ADDRESS_NOTICE, type CloudItem } from "@/lib/m365/types";
import { CHANGED_MESSAGE, openLatestSavedContent, openRecordedRevision } from "@/lib/m365/boundOpen";
import { enquiryFilePolicy, type PolicyReader } from "@/lib/m365/workingPolicy";
import { beginTransfer, closeTransfer, trackTransfer, transferKey } from "@/lib/m365/fm1/transfers";
import { ATTEMPT_UNPROVEN_MESSAGE, checkUploadAttempt, issueUploadAttempt, type AttemptBinding } from "@/lib/m365/uploadAttempt";
import { UNCONFIRMED_MESSAGE, verifyUploadedItem } from "@/lib/m365/uploadVerify";
import { suggestAlternativeName, validateMicrosoftFileName } from "@/lib/m365/fileTypes";
import { openClearedCloudInput } from "@/lib/m365/crm-cloud-open";
import { openWorkspaceFolder } from "./fileWorkspace";
import { plainMessage } from "@/lib/messages/plain";

// Sales (enquiry) Microsoft-managed files. SharePoint holds the bytes; the OS holds the record (crm_files kind 'cloud'), the checklist link, the clearance and the audit.
// RULES: no file content ever passes through these actions (the browser sends bytes straight to Microsoft); nothing is copied into Supabase Storage; a temporary address is returned once
// and never stored or logged; commercial originals (purchase order, proposal, authorising e-mail, quotation, priced files) are NEVER Microsoft-managed and are refused here (the database
// refuses them too); when Microsoft or the company's cloud switch is off there is NO silent fallback: the action says so and the existing Supabase path is the only other way.
const uuid = z.string().uuid();
const PURPOSES = ["brief", "other"] as const;
const COMMERCIAL = new Set(["purchase_order", "proposal", "authorised_email", "quotation", "pricing"]);
/** Neutral on purpose: this server message cannot know the person's controls or whether a row holds the file. The note beside the file (working-file-status.ts) names the next step that person can take. */
const CHANGED_AFTER_RECORDED = "This file was changed in Microsoft after it was recorded, so only the recorded version can be opened. Nothing was opened. Use Check now to update the note beside the file, which says what can be done.";
const COMMERCIAL_REFUSED = "Purchase orders, proposals, quotations, pricing and authorising e-mails stay in the normal Sales store, never in Microsoft. Add this file the normal way.";
type Result<T = object> = ({ ok: true; message: string } & T) | { ok: false; message: string; off?: boolean; code?: string };
const kindOf = (e: unknown) => (e instanceof CloudError ? e.kind : "unavailable");
const clean = (m: string) => m.replace(/^.*?:\s*/, "");
const page = (id: string) => revalidatePath(`/sales/opportunities/${id}`);

export type EnquiryCloudMode = { mode: "off"; reason: string } | { mode: "failed"; message: string } | { mode: "reference"; canAdd: boolean };

/** Which Add file path the screen offers. 'off' (environment, pilot or company cloud switch off) = the existing Supabase path, unchanged. 'reference' = Microsoft: no bytes copied. A failed read is 'failed', never 'off'. No cloud contact. */
export async function getEnquiryCloudMode(opportunityId: string): Promise<EnquiryCloudMode> {
  if (!uuid.safeParse(opportunityId).success) return { mode: "failed", message: "Missing enquiry." };
  try {
    const client = await db();
    const scope = await scopeOf(client, "enquiry", opportunityId);
    if (!scope) return { mode: "failed", message: "The enquiry could not be loaded." };
    const rt = await runtimeFor(client, scope);
    if ("off" in rt) return { mode: "off", reason: rt.reason };
    if (!(await rt.deps.store.isEnabled())) return { mode: "off", reason: "The Microsoft file integration is not switched on for you on this enquiry." };
    const on = await client.rpc("file_cloud_enabled", { p_kind: "enquiry", p_scope: opportunityId });
    if (on.error) return { mode: "failed", message: "Microsoft file management could not be checked. Try again." };
    if (on.data !== true) return { mode: "off", reason: "Microsoft file management is not switched on for this company yet." };
    const authority = (await rt.deps.store.authority?.("enquiry", opportunityId, null)) ?? null;
    if (!authority) return { mode: "failed", message: "You do not have access to this working folder." };
    return { mode: "reference", canAdd: authority === "provision" };
  } catch (e) { return { mode: "failed", message: e instanceof Error && /could not be (checked|loaded)|different Microsoft/.test(e.message) ? plainMessage(e.message) : "Microsoft availability could not be checked. Nothing was changed. Try again." }; }
}

async function folderFiles(rt: { deps: { port: { listChildren: (id: string, c: string | null) => Promise<{ items: CloudItem[]; nextCursor: string | null }> }; driveId: string } }, rootId: string, depth2: boolean) {
  const found: CloudItem[] = []; const queue = [{ id: rootId, depth: 0 }]; let pages = 0; let incomplete = false;
  while (queue.length && !incomplete) {
    const { id, depth } = queue.shift()!; let cursor: string | null = null;
    do {
      if (pages++ >= 10) { incomplete = true; break; }
      const pg = await rt.deps.port.listChildren(id, cursor);
      for (const it of pg.items) { if (it.isShortcut || it.driveId !== rt.deps.driveId) continue; if (it.isFolder) { if (depth2 && depth < 2) queue.push({ id: it.id, depth: depth + 1 }); else if (depth2) incomplete = true; } else found.push(it); }
      cursor = pg.nextCursor;
    } while (cursor);
  }
  return { found, incomplete };
}

/** What an upload attempt is scoped to for an enquiry file: the person, the enquiry, the library, the exact folder, the name (and the size, bound at register: start does not know it, so size is part of the token only through `sizeBytes`). */
const enquiryAttempt = (actorId: string, driveId: string, opportunityId: string, folderId: string, name: string, sizeBytes: number | null): AttemptBinding => ({ actorId, recordKey: `enquiry:${opportunityId}`, driveId, folderId, name, sizeBytes: sizeBytes ?? 0 });

/** QA3: what an explicit choice from the folder may carry about the upload it finishes: the name, size and SIGNED attempt of the upload the person started. Nothing here is trusted until the signature, the item and the time agree. */
const SELECTED_UPLOAD = z.object({ name: z.string().min(1).max(400), sizeBytes: z.number().int().min(1), attempt: z.string().min(1).max(200) });
type SelectedUpload = z.infer<typeof SELECTED_UPLOAD>;
/**
 * QA3: an upload whose completion reply was lost ends with the person choosing the file from the folder. That choice closes the started transfer ONLY when it is safely attributable: the signed attempt proves this
 * person, this enquiry, this folder, this name and size; the chosen item has exactly that name and size; and it was created no earlier than the attempt started (a minute of clock allowance). Anything less leaves
 * the transfer open (it keeps counting until finished, cancelled or its own session expiry passes): never a guess. Best effort.
 */
async function closeSelectedTransfer(client: Awaited<ReturnType<typeof db>>, g: { rt: { deps: { driveId: string } }; ws: { id: string; rootItemId: string } }, opportunityId: string, me: string, item: CloudItem, up: SelectedUpload | undefined): Promise<void> {
  if (!up) return;
  const att = checkUploadAttempt(up.attempt, enquiryAttempt(me, g.rt.deps.driveId, opportunityId, g.ws.rootItemId, up.name, up.sizeBytes));
  if (!att.ok || item.name !== up.name || item.size !== up.sizeBytes) return;
  const created = item.createdAt ? Date.parse(item.createdAt) : NaN;
  if (!Number.isFinite(created) || created < att.startedAtMs - 60_000) return;
  await closeTransfer(client, { scopeKind: "enquiry", scopeId: opportunityId, workspaceId: g.ws.id }, "sales_file", transferKey(me, `enquiry:${opportunityId}`, up.name, up.sizeBytes, att.startedAtMs), "finish");
}

/** Start a DIRECT upload to the enquiry's Microsoft folder. Returns a temporary upload address for the BROWSER (shown once; never stored or logged). No bytes are accepted here. */
export async function startEnquiryUpload(input: { opportunityId: string; name: string; /** Bound into the attempt: register must be for the same size. */ sizeBytes: number; purpose: "brief" | "other" }): Promise<Result<{ session: { address: string; expiresAt: string | null }; name: string; startedAt: string; /** Server-issued attempt (signed; scoped to you, this enquiry folder, this name). Pass it to registerEnquiryUpload. null = automatic confirmation unavailable. */ attempt: string | null }>> {
  const p = z.object({ opportunityId: uuid, name: z.string().min(1).max(400), sizeBytes: z.number().int().min(1), purpose: z.string() }).safeParse(input);
  if (!p.success) return { ok: false, message: "Choose the file to upload." };
  if (COMMERCIAL.has(p.data.purpose)) return { ok: false, message: COMMERCIAL_REFUSED, code: "commercial" };
  if (!(PURPOSES as readonly string[]).includes(p.data.purpose)) return { ok: false, message: "Choose whether this is a client brief or another technical file." };
  const v = validateMicrosoftFileName(p.data.name);
  if (!v.ok) return { ok: false, message: v.error, code: "name" };
  const startClient = await db();
  const g = await crmCloudGate(startClient, p.data.opportunityId, "provision");
  if ("stop" in g) return g.stop;
  try {
    const existing = (await folderFiles(g.rt, g.ws.rootItemId, false)).found.map((i) => i.name);
    if (existing.some((n) => n.toLowerCase() === p.data.name.toLowerCase())) return { ok: false, message: `A file called ${p.data.name} is already in this folder. Nothing was overwritten.`, code: "name_conflict", suggestedName: suggestAlternativeName(p.data.name, existing) } as Result<never>;
    const { data: who } = await startClient.auth.getUser(); const now = Date.now();
    // FM1: the transfer is recorded BEFORE the signed upload address exists (open work from the first moment, from any window; refused while the job folder is being moved)
    const scopeRef = { scopeKind: "enquiry" as const, scopeId: p.data.opportunityId, workspaceId: g.ws.id };
    const tkey = transferKey(who.user?.id ?? "", `enquiry:${p.data.opportunityId}`, p.data.name, p.data.sizeBytes, now);
    const tr = await beginTransfer(startClient, scopeRef, "sales_file", tkey, null);
    if (!tr.ok) return { ok: false, message: tr.message };
    let s: Awaited<ReturnType<typeof g.rt.deps.port.createUploadSession>>;
    try { s = await g.rt.deps.port.createUploadSession(g.ws.rootItemId, p.data.name); } catch (e) { await closeTransfer(startClient, scopeRef, "sales_file", tkey, "cancel", "start_failed"); throw e; }
    await trackTransfer(startClient, tr.ticket, s.expiresAt);                              // QA3: the session exists now: its own expiry (or "none given", which stays unresolved) replaces the reservation
    const attempt = issueUploadAttempt(enquiryAttempt(who.user?.id ?? "", g.rt.deps.driveId, p.data.opportunityId, g.ws.rootItemId, p.data.name, p.data.sizeBytes), now);
    return { ok: true, message: "", session: { address: s.address, expiresAt: s.expiresAt }, name: p.data.name, startedAt: new Date(now).toISOString(), attempt };
  } catch (e) { return e instanceof CloudError && e.kind === "conflict" && e.detail === "name_exists" ? { ok: false, message: `A file called ${p.data.name} is already in this folder. Nothing was overwritten.`, code: "name_conflict" } : { ok: false, message: `The upload could not be started (${kindOf(e)}). Nothing was changed. Try again.` }; }
}

/**
 * After the browser finished. `itemId` is the id from Microsoft's COMPLETION RECEIPT and is only a hint: the server proves the item itself (verifyUploadedItem: library, directly in the enquiry's working folder,
 * exact name and size, a reported revision, created no earlier than `startedAt`) and refuses an item somebody else already recorded. WITHOUT a receipt (an interrupted or lost final reply) nothing is recorded and
 * nothing is sent again: code "unconfirmed" with `candidates` (same-name files now in the folder) for an EXPLICIT choice through selectEnquiryMicrosoftFile. The client never makes a name alone enough.
 */
export async function registerEnquiryUpload(input: { opportunityId: string; name: string; /** Required together with itemId. */ sizeBytes?: number; purpose: "brief" | "other"; label?: string; itemId?: string; etag?: string | null; ctag?: string | null; attempt?: string }): Promise<Result<{ fileId: string; itemId: string; versionId: string; name: string; sizeBytes: number }> | { ok: false; message: string; code: "unconfirmed"; candidates: { id: string; name: string; sizeBytes: number; versionId: string | null }[] }> {
  const p = z.object({ opportunityId: uuid, name: z.string().min(1).max(400), sizeBytes: z.number().int().min(1).optional(), purpose: z.string(), label: z.string().max(200).optional(), itemId: z.string().min(1).max(200).optional(), etag: z.string().max(300).nullish(), ctag: z.string().max(300).nullish(), attempt: z.string().max(200).optional() }).safeParse(input);
  if (!p.success) return { ok: false, message: "Missing file." };
  if (COMMERCIAL.has(p.data.purpose)) return { ok: false, message: COMMERCIAL_REFUSED, code: "commercial" };
  if (!(PURPOSES as readonly string[]).includes(p.data.purpose)) return { ok: false, message: "Choose whether this is a client brief or another technical file." };
  if (!validateMicrosoftFileName(p.data.name).ok) return { ok: false, message: "That file name or type is not allowed. Ask the owner to add this type if it is needed.", code: "name" };
  if (p.data.itemId && !p.data.sizeBytes) return { ok: false, message: "The size of the uploaded file is needed to confirm it. Nothing was recorded.", code: "refused" };
  const client = await db();
  const g = await crmCloudGate(client, p.data.opportunityId, "provision");
  if ("stop" in g) return g.stop;
  const adm = admin(); if (!adm) return { ok: false, message: "The trusted server connection is not configured." };
  let item: CloudItem;
  try {
    const { data: who } = await client.auth.getUser();
    // The attempt proves WHO started this upload, for which enquiry folder, name and size. Without a valid one nothing is recorded automatically: explicit selection (selectEnquiryMicrosoftFile) only.
    const att = p.data.itemId ? checkUploadAttempt(p.data.attempt, enquiryAttempt(who.user?.id ?? "", g.rt.deps.driveId, p.data.opportunityId, g.ws.rootItemId, p.data.name, p.data.sizeBytes!)) : null;
    if (!p.data.itemId || !att?.ok) {
      const { found, incomplete } = await folderFiles(g.rt, g.ws.rootItemId, false);
      if (incomplete) return { ok: false, code: "incomplete", message: "The folder could not be read completely. Nothing was recorded. Try again." };
      return { ok: false, code: "unconfirmed", message: p.data.itemId ? ATTEMPT_UNPROVEN_MESSAGE : UNCONFIRMED_MESSAGE, candidates: found.filter((i) => i.name === p.data.name).map((i) => ({ id: i.id, name: i.name, sizeBytes: i.size, versionId: i.versionId })) };
    }
    const v = await verifyUploadedItem(g.rt.deps.port, { driveId: g.rt.deps.driveId, folderId: g.ws.rootItemId, name: p.data.name, sizeBytes: p.data.sizeBytes!, itemId: p.data.itemId, startedAt: new Date(att.startedAtMs).toISOString(), receipt: { etag: p.data.etag, ctag: p.data.ctag } });
    if (!v.ok && v.code === "unproven") { const { found, incomplete } = await folderFiles(g.rt, g.ws.rootItemId, false); if (incomplete) return { ok: false, code: "incomplete", message: "The folder could not be read completely. Nothing was recorded. Try again." }; return { ok: false, code: "unconfirmed", message: v.message, candidates: found.filter((i) => i.name === p.data.name).map((i) => ({ id: i.id, name: i.name, sizeBytes: i.size, versionId: i.versionId })) }; }
    if (!v.ok) return { ok: false, message: v.message, code: v.code };
    item = v.item;
  } catch (e) { return { ok: false, message: `The folder could not be read (${kindOf(e)}). Nothing was recorded. Try again.` }; }
  const { data: au } = await client.auth.getUser(); const me = au.user?.id ?? "";
  const other = await client.from("crm_files").select("id, uploaded_by").eq("cloud_item_id", item.id).eq("cloud_workspace_id", g.ws.id).is("deleted_at", null);
  if (other.error) return { ok: false, message: "Whether this file was already recorded could not be checked. Nothing was recorded. Try again." };
  if (((other.data ?? []) as { uploaded_by: string | null }[]).some((x) => x.uploaded_by && x.uploaded_by !== me)) return { ok: false, message: "This file was already recorded by someone else, so it was not recorded for you.", code: "recorded_by_other" };
  const rec = await adm.rpc("crm_cloud_file_record", { p_actor: me || null, p_workspace: g.ws.id, p_item: item.id, p_revision: item.versionId, p_etag: item.etag, p_name: item.name, p_size: item.size, p_mime: null, p_purpose: p.data.purpose, p_origin: "uploaded", p_label: p.data.label ?? null });
  if (rec.error || !rec.data) return { ok: false, message: clean(plainMessage(rec.error?.message, "The file could not be recorded.")) };
  try { await g.rt.deps.store.recordItem(g.ws.id, { driveItemId: item.id, name: item.name, etag: item.etag!, versionId: item.versionId!, size: item.size, purpose: "enquiry_file", taskId: null, language: null, state: "matched" }); } catch { /* an observation only: Check now records it again */ }
  if (p.data.itemId && p.data.attempt) { const m = /^(\d{10,16})\./.exec(p.data.attempt); if (m) await closeTransfer(client, { scopeKind: "enquiry", scopeId: p.data.opportunityId, workspaceId: g.ws.id }, "sales_file", transferKey(me, `enquiry:${p.data.opportunityId}`, p.data.name, p.data.sizeBytes!, Number(m[1])), "finish"); }
  page(p.data.opportunityId);
  return { ok: true, message: `${item.name} is saved in the Microsoft folder.`, fileId: String(rec.data), itemId: item.id, versionId: item.versionId!, name: item.name, sizeBytes: item.size };
}

/** The browser gave up (cancelled, expired, refused): close the started transfer so it no longer holds completion or a move. Best effort; an abandoned one also expires on its own. */
export async function cancelEnquiryUpload(input: { opportunityId: string; name: string; sizeBytes: number; attempt?: string }): Promise<{ ok: boolean }> {
  const p = z.object({ opportunityId: uuid, name: z.string().min(1).max(400), sizeBytes: z.number().int().min(1), attempt: z.string().max(200).optional() }).safeParse(input);
  const m = p.success ? /^(\d{10,16})\./.exec(p.data.attempt ?? "") : null;
  if (!p.success || !m) return { ok: false };
  const client = await db();
  const g = await crmCloudGate(client, p.data.opportunityId, "provision");
  if ("stop" in g) return { ok: false };
  const { data: who } = await client.auth.getUser();
  await closeTransfer(client, { scopeKind: "enquiry", scopeId: p.data.opportunityId, workspaceId: g.ws.id }, "sales_file", transferKey(who.user?.id ?? "", `enquiry:${p.data.opportunityId}`, p.data.name, p.data.sizeBytes, Number(m[1])), "cancel", "abandoned");
  return { ok: true };
}

export type EnquiryMicrosoftFiles = {
  registered: { fileId: string; name: string; sizeBytes: number | null; purpose: string; label: string | null }[];
  available: { id: string; name: string; sizeBytes: number; versionId: string }[];
};

/** READ ONLY, on demand: what is recorded for the enquiry (Microsoft files) and what is in its Microsoft folder now and can be selected. Nothing is created or changed. */
export async function listEnquiryMicrosoftFiles(opportunityId: string): Promise<Result<EnquiryMicrosoftFiles & { incomplete: boolean }>> {
  if (!uuid.safeParse(opportunityId).success) return { ok: false, message: "Missing enquiry." };
  const client = await db();
  const g = await crmCloudGate(client, opportunityId, "read");
  if ("stop" in g) return g.stop;
  try {
    const { found, incomplete } = await folderFiles(g.rt, g.ws.rootItemId, true);
    const rows = await client.from("crm_files").select("id, original_name, size_bytes, purpose, label").eq("opportunity_id", opportunityId).eq("kind", "cloud").is("deleted_at", null);
    if (rows.error) return { ok: false, message: "The recorded files could not be loaded. Nothing was changed. Try again." };
    const registered = ((rows.data ?? []) as { id: string; original_name: string; size_bytes: number | null; purpose: string; label: string | null }[]).map((r) => ({ fileId: r.id, name: r.original_name, sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes), purpose: r.purpose, label: r.label }));
    const available = found.filter((i) => i.versionId && validateMicrosoftFileName(i.name).ok).slice(0, 100).map((i) => ({ id: i.id, name: i.name, sizeBytes: i.size, versionId: i.versionId! }));
    return { ok: true, message: "", registered, available, incomplete };
  } catch (e) { return { ok: false, message: `The folder could not be read (${kindOf(e)}). Nothing was changed. Try again.` }; }
}

/**
 * EXPLICIT selection of a file that is already in the enquiry's Microsoft folder, for the Add a file form (no checklist row needed; used after an "unconfirmed" upload: missing or unproven signed attempt, missing completion
 * tag, lost reply). It does what selecting for a checklist row does for the record and nothing more: a fresh read by id proves it is a plain supported file in this enquiry's folder at the revision the person saw; the exact
 * revision is recorded BY REFERENCE with origin "selected" (never "uploaded": the person chose it, the server did not prove they uploaded it). No checklist row is touched (no automatic Received), nothing is uploaded again, and
 * the record is idempotent per workspace, item and revision (crm_cloud_file_record returns the existing record, including its original purpose, origin and person, so a second selection or a stale screen cannot replace or
 * duplicate anyone's work). Only brief or other are allowed (commercial purposes are never Microsoft); a file already recorded under another purpose is NOT re-typed.
 */
export async function selectEnquiryFileReference(input: { opportunityId: string; itemId: string; versionId: string; purpose: "brief" | "other"; label?: string; upload?: SelectedUpload }): Promise<Result<{ fileId: string; itemId: string; versionId: string; name: string; sizeBytes: number; /** The origin the record carries: "selected" for a new record made here; "uploaded" when this exact revision was already recorded by its upload (that record is kept as it was). */ origin: "uploaded" | "selected" }>> {
  const p = z.object({ opportunityId: uuid, itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200), purpose: z.string(), label: z.string().max(200).optional(), upload: SELECTED_UPLOAD.optional() }).safeParse(input);
  if (!p.success) return { ok: false, message: "Choose the file to select." };
  if (COMMERCIAL.has(p.data.purpose)) return { ok: false, message: COMMERCIAL_REFUSED, code: "commercial" };
  if (!(PURPOSES as readonly string[]).includes(p.data.purpose)) return { ok: false, message: "Choose whether this is a client brief or another technical file." };
  const client = await db();
  const g = await crmCloudGate(client, p.data.opportunityId, "provision");
  if ("stop" in g) return g.stop;
  const adm = admin(); if (!adm) return { ok: false, message: "The trusted server connection is not configured." };
  let item: CloudItem | null;
  try {
    item = await g.rt.deps.port.getItem(p.data.itemId);
    if (!item || item.isFolder || item.isShortcut || item.driveId !== g.ws.driveRef || !(await isUnderRoot(g.rt.deps, item, g.ws.rootItemId))) return { ok: false, message: "That file is not in this enquiry's folder any more. Check the folder again and choose it again.", code: "not_in_folder" };
  } catch (e) { return { ok: false, message: `The file could not be checked (${kindOf(e)}). Nothing was recorded. Try again.`, code: "retry" }; }
  if (!item.versionId || !item.etag) return { ok: false, message: "Microsoft has not reported the file's revision yet. Wait a moment and check again.", code: "retry" };
  if (item.versionId !== p.data.versionId) return { ok: false, message: "This file changed since the list was shown. Check the folder again and choose the current version.", code: "changed" };
  if (!validateMicrosoftFileName(item.name).ok) return { ok: false, message: "That kind of file cannot be attached here. Ask the owner to add this type if it is needed.", code: "name" };
  if (item.size < 1) return { ok: false, message: "This file is empty, so it was not recorded.", code: "refused" };
  const { data: au } = await client.auth.getUser();
  const rec = await adm.rpc("crm_cloud_file_record", { p_actor: au.user?.id ?? null, p_workspace: g.ws.id, p_item: item.id, p_revision: p.data.versionId, p_etag: item.etag, p_name: item.name, p_size: item.size, p_mime: null, p_purpose: p.data.purpose, p_origin: "selected", p_label: p.data.label?.trim() || null });
  if (rec.error || !rec.data) return { ok: false, message: clean(plainMessage(rec.error?.message, "The file could not be recorded.")) };
  const pr = await client.from("crm_files").select("purpose, cloud_origin").eq("id", String(rec.data)).maybeSingle();
  if (pr.error || !pr.data) return { ok: false, message: "The file's type could not be checked. Nothing more was done. Try again." };
  const got = pr.data as { purpose: string; cloud_origin?: string | null };
  if (got.purpose !== p.data.purpose) return { ok: false, code: "purpose_mismatch", message: `${item.name} is already recorded on this enquiry as ${got.purpose === "brief" ? "a client brief" : "another technical file"}, so it was not recorded again as ${p.data.purpose === "brief" ? "a client brief" : "another technical file"}. Its type was not changed.` };
  try { await g.rt.deps.store.recordItem(g.ws.id, { driveItemId: item.id, name: item.name, etag: item.etag, versionId: item.versionId, size: item.size, purpose: "enquiry_file", taskId: null, language: null, state: "matched" }); } catch { /* an observation only: Check now records it again */ }
  await closeSelectedTransfer(client, g, p.data.opportunityId, au.user?.id ?? "", item, p.data.upload);
  page(p.data.opportunityId);
  return { ok: true, message: `${item.name} is saved in the Microsoft folder.`, fileId: String(rec.data), itemId: item.id, versionId: item.versionId, name: item.name, sizeBytes: item.size, origin: got.cloud_origin === "uploaded" ? "uploaded" : "selected" };
}

const STALE_REMOVED = "This document was removed from the list by someone else. The latest list is shown.";
const STALE_CHANGED = "This document was changed by someone else. The latest version is shown; check it and try again.";

/** Attach an EXISTING Microsoft file to a checklist row BY REFERENCE: the exact item and revision are recorded (crm_cloud_file_record) and the row becomes Received (crm_file_request_save). No byte is read and nothing is stored in Supabase Storage. */
export async function selectEnquiryMicrosoftFile(input: { opportunityId: string; requestId: string; expectedRevision: number; itemId: string; versionId: string; /** The upload this choice finishes (name, size, signed attempt of the "unconfirmed" upload). */ upload?: SelectedUpload; /** Deliberate replacement of the file a RECEIVED row already holds (only the "Add latest file" action sets it). Without it an occupied row refuses. */ replace?: boolean }): Promise<Result<{ fileId: string }>> {
  const p = z.object({ opportunityId: uuid, requestId: uuid, expectedRevision: z.number().int().min(1), itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200), replace: z.boolean().optional(), upload: SELECTED_UPLOAD.optional() }).safeParse(input);
  if (!p.success) return { ok: false, message: "Choose the file to attach." };
  const client = await db();
  const g = await crmCloudGate(client, p.data.opportunityId, "provision");
  if ("stop" in g) return g.stop;
  const adm = admin(); if (!adm) return { ok: false, message: "The trusted server connection is not configured." };
  const r = await client.from("crm_file_requests").select("id, opportunity_id, label, kind, state, file_id, revision").eq("id", p.data.requestId).maybeSingle();
  if (r.error) return { ok: false, message: "The document list could not be loaded. Nothing was changed. Try again." };
  const req = r.data as { id: string; opportunity_id: string; label: string; kind: string; state: string; file_id: string | null; revision: number | string } | null;
  if (!req || req.opportunity_id !== p.data.opportunityId) { page(p.data.opportunityId); return { ok: false, message: STALE_REMOVED }; }
  if (req.kind === "purchase_order" || COMMERCIAL.has(req.kind)) return { ok: false, message: COMMERCIAL_REFUSED, code: "commercial" };
  if (Number(req.revision) !== p.data.expectedRevision) { page(p.data.opportunityId); return { ok: false, message: STALE_CHANGED }; }
  // One file per row. The database does NOT enforce a single slot by itself (crm_file_request_save overwrites file_id when the revision matches), so this is enforced here: an occupied row refuses unless the person
  // deliberately replaces a RECEIVED row's file. The save below is a compare-and-swap on the row's revision under a row lock, so of two simultaneous saves exactly one wins and the other is told the row changed.
  if (req.file_id && !(p.data.replace && req.state === "received")) return { ok: false, message: "This row already holds a file. Use Add latest file to replace it, or mark the row Missing first; one row holds one file.", code: "slot_full" };
  let item: CloudItem | null;
  try {
    item = await g.rt.deps.port.getItem(p.data.itemId);
    if (!item || item.isFolder || item.isShortcut || item.driveId !== g.ws.driveRef || !(await isUnderRoot(g.rt.deps, item, g.ws.rootItemId))) return { ok: false, message: "That file is not in this enquiry's folder any more. Refresh the list and choose it again." };
  } catch (e) { return { ok: false, message: `The file could not be checked (${kindOf(e)}). Nothing was changed. Try again.` }; }
  if (item.versionId !== p.data.versionId || !item.etag) return { ok: false, message: "This file changed. Select the latest version." };
  if (!validateMicrosoftFileName(item.name).ok) return { ok: false, message: "That kind of file cannot be attached here. Ask the owner to add this type if it is needed." };
  const { data: au } = await client.auth.getUser();
  const purpose = req.kind === "client_brief" ? "brief" : "other";
  const rec = await adm.rpc("crm_cloud_file_record", { p_actor: au.user?.id ?? null, p_workspace: g.ws.id, p_item: item.id, p_revision: p.data.versionId, p_etag: item.etag, p_name: item.name, p_size: item.size, p_mime: null, p_purpose: purpose, p_origin: "selected", p_label: req.label });
  if (rec.error || !rec.data) return { ok: false, message: clean(plainMessage(rec.error?.message, "The file could not be attached.")) };
  // A file already recorded on this enquiry keeps the purpose it was recorded with (the record is idempotent per item and revision; nothing here changes it). A client-brief row must hold a brief: a file recorded as
  // "other" is not eligible for the handover to the project, so it is NOT shown as Received and its purpose is NOT silently promoted.
  if (purpose === "brief") {
    const pr = await client.from("crm_files").select("purpose").eq("id", String(rec.data)).maybeSingle();
    if (pr.error || !pr.data) return { ok: false, message: "The file's type could not be checked. Nothing was attached. Try again." };
    if ((pr.data as { purpose: string }).purpose !== "brief") return { ok: false, code: "purpose_mismatch", message: `${item.name} is already recorded on this enquiry as another technical file, not a client brief, so it cannot be the client brief (only a recorded client brief can be handed to the project). Nothing was changed and its type was not changed. Attach it to a Technical drawing, Site photos or Other row, or upload a copy under a new name as the client brief.` };
  }
  const saved = await client.rpc("crm_file_request_save", { p_request_id: req.id, p_expected_revision: p.data.expectedRevision, p_state: "received", p_next_action: null, p_file_id: String(rec.data) });
  page(p.data.opportunityId);
  // The file was recorded BEFORE the row save. If the save loses (another person changed the row first), the recorded file is kept (never deleted): it stays in the enquiry's file list, just not linked to this row.
  if (saved.error) return { ok: false, code: "row_changed", message: `${plainMessage(saved.error.message.replace(/^\d{5}:\s*/, ""), "The row could not be linked.")} ${item.name} was recorded in this enquiry's file list and was not deleted, but it is not linked to this row.` };
  await closeSelectedTransfer(client, g, p.data.opportunityId, au.user?.id ?? "", item, p.data.upload);
  return { ok: true, message: `${item.name} is attached.`, fileId: String(rec.data) };
}

/**
 * Open or download a recorded Microsoft file. Eligibility is decided by crm_cloud_file_open (company, listed person, can read the enquiry). WHICH version opens is decided here on the server (workingPolicy.ts), never by the browser:
 * an ordinary standalone working file opens the LATEST saved content of the same authorised item; a client brief or a checklist document keeps the exact recorded revision (a change there goes through Add latest file).
 * Returns a short-lived address ONCE; nothing is stored or relinked.
 */
export async function openEnquiryMicrosoftFile(fileId: string): Promise<Result<{ address: string; expiresAt: string | null; name: string; notice: string; version?: "latest" | "recorded"; newerThanRecorded?: boolean }>> {
  if (!uuid.safeParse(fileId).success) return { ok: false, message: "Missing file." };
  const client = await db();
  const o = await client.rpc("crm_cloud_file_open", { p_file: fileId });
  if (o.error || !o.data) return { ok: false, message: o.error ? plainMessage(clean(o.error.message), "The file could not be opened.") : "The file could not be opened." };
  const f = o.data as { opportunity_id: string; name: string; drive_ref: string; item_id: string; revision: string; purpose?: string };
  const g = await crmCloudGate(client, f.opportunity_id, "read");
  if ("stop" in g) return g.stop;
  if (f.drive_ref !== g.rt.deps.driveId) return { ok: false, message: "This file is not in the configured Microsoft library, so it was not opened." };
  // The whole canonical workspace is proved at the point of use, before AND after the address is issued (the open helpers call this twice), exactly as Projects and the handover route do: a folder moved or renamed
  // with the file still inside it keeps the same parent id, so only the recorded ancestry shows it. A refusal or an unreadable answer returns no address.
  const inFolder = async (it: CloudItem) => {
    const moved = await verifyWorkspaceRoot(g.rt.deps, g.ws); if (moved) return moved;
    return (await isUnderRoot(g.rt.deps, it, g.ws.rootItemId)) ? null : "This file is no longer in the enquiry's folder, so it cannot be opened.";
  };
  const policy = await enquiryFilePolicy(admin() as unknown as PolicyReader | null, { id: fileId, purpose: f.purpose });
  if (policy.use === "latest") {
    const l = await openLatestSavedContent(g.rt.deps.port, g.rt.deps.driveId, { itemId: f.item_id, revision: f.revision }, inFolder);
    if (!l.ok) return { ok: false, message: l.message };
    return { ok: true, message: "", address: l.address, expiresAt: l.expiresAt, name: l.item.name || f.name, notice: l.newerThanRecorded ? `${TEMP_ADDRESS_NOTICE} This is the latest saved version of the file in Microsoft.` : TEMP_ADDRESS_NOTICE, version: "latest", newerThanRecorded: l.newerThanRecorded };
  }
  const o2 = await openRecordedRevision(g.rt.deps.port, g.rt.deps.driveId, { itemId: f.item_id, revision: f.revision }, inFolder);
  if (!o2.ok) return { ok: false, message: o2.state === "changed" ? (policy.why === "unknown" ? `${CHANGED_MESSAGE} How this file is used could not be confirmed, so only the recorded version can be opened. Try again, or ask the enquiry owner or a founder.` : CHANGED_AFTER_RECORDED) : o2.message };
  return { ok: true, message: "", address: o2.address, expiresAt: o2.expiresAt, name: f.name, notice: TEMP_ADDRESS_NOTICE, version: "recorded" };
}

/** The enquiry's real Microsoft folder, for the person to open under their OWN Microsoft sign-in (read-only lookup on click). */
export async function openEnquiryMicrosoftFolder(opportunityId: string): Promise<{ ok: boolean; message: string; webUrl?: string | null }> {
  return openWorkspaceFolder("enquiry", opportunityId);
}

/** The project side or Sales opens ONE cleared handover input that is a Microsoft file. Normally reached through getHandoverInputUrl (handoverInputs.ts); exported for the UI to call directly. */
export async function openHandoverMicrosoftInput(inputId: string, asProject = false): Promise<{ url: string | null; error: string | null }> {
  if (!uuid.safeParse(inputId).success) return { url: null, error: "Missing file." };
  const client = await db();
  const { data, error } = await client.rpc("proj_handover_input_access", { p_input_id: inputId, p_as_project: asProject });
  if (error || !data) return { url: null, error: clean(plainMessage(error?.message, "The file could not be opened.")) };
  const a = data as { kind?: string; name: string | null; drive_ref: string; item_id: string; revision: string };
  if (a.kind !== "cloud") return { url: null, error: "This file is not a Microsoft file." };
  return openClearedCloudInput(client, inputId, a);
}
