"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db, adminClient as admin, scopeOf, runtimeFor } from "@/lib/m365/context";
import { crmCloudGate } from "@/lib/m365/crm-gate";
import { isUnderRoot } from "@/lib/m365/service";
import { CloudError, type CloudItem } from "@/lib/m365/types";
import { suggestAlternativeName, validateMicrosoftFileName } from "@/lib/m365/fileTypes";
import { openClearedCloudInput } from "@/lib/m365/crm-cloud-open";
import { openWorkspaceFolder } from "./fileWorkspace";

// Sales (enquiry) Microsoft-managed files. SharePoint holds the bytes; the OS holds the record (crm_files kind 'cloud'), the checklist link, the clearance and the audit.
// RULES: no file content ever passes through these actions (the browser sends bytes straight to Microsoft); nothing is copied into Supabase Storage; a temporary address is returned once
// and never stored or logged; commercial originals (purchase order, proposal, authorising e-mail, quotation, priced files) are NEVER Microsoft-managed and are refused here (the database
// refuses them too); when Microsoft or the company's cloud switch is off there is NO silent fallback: the action says so and the existing Supabase path is the only other way.
const uuid = z.string().uuid();
const PURPOSES = ["brief", "other"] as const;
const COMMERCIAL = new Set(["purchase_order", "proposal", "authorised_email", "quotation", "pricing"]);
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
  } catch (e) { return { mode: "failed", message: e instanceof Error && /could not be (checked|loaded)|different Microsoft/.test(e.message) ? e.message : "Microsoft availability could not be checked. Nothing was changed. Try again." }; }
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

/** Start a DIRECT upload to the enquiry's Microsoft folder. Returns a temporary upload address for the BROWSER (shown once; never stored or logged). No bytes are accepted here. */
export async function startEnquiryUpload(input: { opportunityId: string; name: string; purpose: "brief" | "other" }): Promise<Result<{ session: { address: string; expiresAt: string | null }; name: string }>> {
  const p = z.object({ opportunityId: uuid, name: z.string().min(1).max(400), purpose: z.string() }).safeParse(input);
  if (!p.success) return { ok: false, message: "Choose the file to upload." };
  if (COMMERCIAL.has(p.data.purpose)) return { ok: false, message: COMMERCIAL_REFUSED, code: "commercial" };
  if (!(PURPOSES as readonly string[]).includes(p.data.purpose)) return { ok: false, message: "Choose whether this is a client brief or another technical file." };
  const v = validateMicrosoftFileName(p.data.name);
  if (!v.ok) return { ok: false, message: v.error, code: "name" };
  const g = await crmCloudGate(await db(), p.data.opportunityId, "provision");
  if ("stop" in g) return g.stop;
  try {
    const existing = (await folderFiles(g.rt, g.ws.rootItemId, false)).found.map((i) => i.name);
    if (existing.some((n) => n.toLowerCase() === p.data.name.toLowerCase())) return { ok: false, message: `A file called ${p.data.name} is already in this folder. Nothing was overwritten.`, code: "name_conflict", suggestedName: suggestAlternativeName(p.data.name, existing) } as Result<never>;
    const s = await g.rt.deps.port.createUploadSession(g.ws.rootItemId, p.data.name);
    return { ok: true, message: "", session: { address: s.address, expiresAt: s.expiresAt }, name: p.data.name };
  } catch (e) { return e instanceof CloudError && e.kind === "conflict" ? { ok: false, message: `A file called ${p.data.name} is already in this folder. Nothing was overwritten.`, code: "name_conflict" } : { ok: false, message: `The upload could not be started (${kindOf(e)}). Nothing was changed. Try again.` }; }
}

/** After the browser finished (or reports an unconfirmed final slice): re-read the folder, find EXACTLY that name, and record that revision. The client never names an item id. */
export async function registerEnquiryUpload(input: { opportunityId: string; name: string; purpose: "brief" | "other"; label?: string }): Promise<Result<{ fileId: string; itemId: string; versionId: string; name: string; sizeBytes: number }>> {
  const p = z.object({ opportunityId: uuid, name: z.string().min(1).max(400), purpose: z.string(), label: z.string().max(200).optional() }).safeParse(input);
  if (!p.success) return { ok: false, message: "Missing file." };
  if (COMMERCIAL.has(p.data.purpose)) return { ok: false, message: COMMERCIAL_REFUSED, code: "commercial" };
  if (!(PURPOSES as readonly string[]).includes(p.data.purpose)) return { ok: false, message: "Choose whether this is a client brief or another technical file." };
  if (!validateMicrosoftFileName(p.data.name).ok) return { ok: false, message: "That file name or type is not allowed. Ask the owner to add this type if it is needed.", code: "name" };
  const client = await db();
  const g = await crmCloudGate(client, p.data.opportunityId, "provision");
  if ("stop" in g) return g.stop;
  const adm = admin(); if (!adm) return { ok: false, message: "The trusted server connection is not configured." };
  let item: CloudItem;
  try {
    const hits = (await folderFiles(g.rt, g.ws.rootItemId, false)).found.filter((i) => i.name === p.data.name);
    if (hits.length === 0) return { ok: false, message: "The file is not in the folder yet. If the upload was interrupted, check the folder before trying again.", code: "not_found" };
    if (hits.length > 1) return { ok: false, message: "More than one file has that name, so it was not recorded. Ask the owner to check the folder.", code: "ambiguous" };
    item = hits[0]!;
  } catch (e) { return { ok: false, message: `The folder could not be read (${kindOf(e)}). Nothing was recorded. Try again.` }; }
  if (!item.versionId || !item.etag) return { ok: false, message: "The file's version could not be confirmed, so it was not recorded. Try again." };
  const { data: au } = await client.auth.getUser();
  const rec = await adm.rpc("crm_cloud_file_record", { p_actor: au.user?.id ?? null, p_workspace: g.ws.id, p_item: item.id, p_revision: item.versionId, p_etag: item.etag, p_name: item.name, p_size: item.size, p_mime: null, p_purpose: p.data.purpose, p_origin: "uploaded", p_label: p.data.label ?? null });
  if (rec.error || !rec.data) return { ok: false, message: clean(rec.error?.message ?? "The file could not be recorded.") };
  try { await g.rt.deps.store.recordItem(g.ws.id, { driveItemId: item.id, name: item.name, etag: item.etag, versionId: item.versionId, size: item.size, purpose: "enquiry_file", taskId: null, language: null, state: "matched" }); } catch { /* an observation only: Check now records it again */ }
  page(p.data.opportunityId);
  return { ok: true, message: `${item.name} is saved in the Microsoft folder.`, fileId: String(rec.data), itemId: item.id, versionId: item.versionId, name: item.name, sizeBytes: item.size };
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

const STALE_REMOVED = "This document was removed from the list by someone else. The latest list is shown.";
const STALE_CHANGED = "This document was changed by someone else. The latest version is shown; check it and try again.";

/** Attach an EXISTING Microsoft file to a checklist row BY REFERENCE: the exact item and revision are recorded (crm_cloud_file_record) and the row becomes Received (crm_file_request_save). No byte is read and nothing is stored in Supabase Storage. */
export async function selectEnquiryMicrosoftFile(input: { opportunityId: string; requestId: string; expectedRevision: number; itemId: string; versionId: string }): Promise<Result<{ fileId: string }>> {
  const p = z.object({ opportunityId: uuid, requestId: uuid, expectedRevision: z.number().int().min(1), itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200) }).safeParse(input);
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
  if (rec.error || !rec.data) return { ok: false, message: clean(rec.error?.message ?? "The file could not be attached.") };
  const saved = await client.rpc("crm_file_request_save", { p_request_id: req.id, p_expected_revision: p.data.expectedRevision, p_state: "received", p_next_action: null, p_file_id: String(rec.data) });
  page(p.data.opportunityId);
  if (saved.error) return { ok: false, message: saved.error.message.replace(/^\d{5}:\s*/, "") };
  return { ok: true, message: `${item.name} is attached.`, fileId: String(rec.data) };
}

/** Open or download a recorded Microsoft file: eligibility is decided by crm_cloud_file_open (company, listed person, can read the enquiry); the item must still be exactly the recorded revision. Returns a short-lived address ONCE. */
export async function openEnquiryMicrosoftFile(fileId: string): Promise<Result<{ address: string; expiresAt: string | null; name: string }>> {
  if (!uuid.safeParse(fileId).success) return { ok: false, message: "Missing file." };
  const client = await db();
  const o = await client.rpc("crm_cloud_file_open", { p_file: fileId });
  if (o.error || !o.data) return { ok: false, message: o.error ? clean(o.error.message) : "The file could not be opened." };
  const f = o.data as { opportunity_id: string; name: string; drive_ref: string; item_id: string; revision: string };
  const g = await crmCloudGate(client, f.opportunity_id, "read");
  if ("stop" in g) return g.stop;
  if (f.drive_ref !== g.rt.deps.driveId) return { ok: false, message: "This file is not in the configured Microsoft library, so it was not opened." };
  try {
    const item = await g.rt.deps.port.getItem(f.item_id);
    if (!item || item.isFolder || item.isShortcut || item.driveId !== g.rt.deps.driveId || !(await isUnderRoot(g.rt.deps, item, g.ws.rootItemId))) return { ok: false, message: "This file is no longer in the enquiry's folder, so it cannot be opened." };
    if (item.versionId !== f.revision) return { ok: false, message: "This file was changed in Microsoft after it was recorded. Select the current version on the checklist first." };
    const d = await g.rt.deps.port.downloadAddress(item.id, f.revision);
    return { ok: true, message: "", address: d.address, expiresAt: d.expiresAt, name: f.name };
  } catch (e) { return { ok: false, message: `The file could not be opened (${kindOf(e)}). Nothing was changed. Try again.` }; }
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
  if (error || !data) return { url: null, error: clean(error?.message ?? "The file could not be opened.") };
  const a = data as { kind?: string; name: string | null; drive_ref: string; item_id: string; revision: string };
  if (a.kind !== "cloud") return { url: null, error: "This file is not a Microsoft file." };
  return openClearedCloudInput(client, inputId, a);
}
