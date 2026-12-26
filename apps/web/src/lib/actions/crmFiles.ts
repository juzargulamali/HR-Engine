"use server";

import { legacyWriteRefusal, readStorageMode } from "@/lib/m365/storage-mode";
import { crmMsFinalise, crmMsPrepare, storedEnd, storedLookup, storedOpen } from "@/lib/m365/commercial-private";
import { z } from "zod";
import { fileExtension, inspectCrmFileBytes, sanitizeCrmFileName, validateCrmFileMeta, CRM_MAX_FILE_BYTES } from "@enginious-hr/domain";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import type { ActionState } from "./companies";
import { friendlyCrmError } from "@/lib/crm/errors";
import { CRM_CLOUD_PURPOSES, ENQUIRY_CLOUD_MESSAGE, ROUTE_UNKNOWN_MESSAGE, cloudUploadRoute } from "@/lib/m365/uploadRoute";

const QUARANTINE = "crm-quarantine";
const BUCKET = "crm-files";
const purposeSchema = z.enum(["proposal", "purchase_order", "authorised_email", "brief", "other"]).default("other");

/**
 * PRIVATE UPLOAD, in two server steps around a direct browser upload.
 *
 * Why not post the file to a server action: Vercel serverless functions accept at most 4.5 MB of request body, so files
 * of the supported size (up to 20 MB) cannot pass through the app. Instead:
 *   1. prepareCrmUpload  — checks access and the declared name/type/size (same rules as the database), records an
 *      "upload intent", and returns a one-time signed URL for the PRIVATE quarantine bucket.
 *   2. the browser sends the bytes straight to that URL (not through Vercel). Nobody can read quarantine.
 *   3. finalizeCrmUpload — the server reads the object back, checks its REAL size and leading bytes (executables and
 *      macro-enabled Office files are refused), and only a file that passes is moved into the real private bucket and
 *      registered, using the intent's own stored values. A file that fails is deleted and never becomes available.
 * The table CHECKs and both buckets repeat the type and size rules a further time.
 */
export type PrepareUploadResult =
  | { error: string }
  | { error: null; intentId: string; path: string; token: string }
  /** Microsoft-only mode: the browser sends the file straight to this Microsoft upload session (null = already there). `intentId` is the one-time submission id the finalise step needs. */
  | { error: null; provider: "microsoft"; intentId: string; session: { address: string; expiresAt?: string | null } | null };
/** What the browser hands back at the finalise step in Microsoft-only mode (the server re-checks every one of these against the real file). */
export type MicrosoftFinalise = { opportunityId: string; name: string; size: number; type: string; purpose: string; label?: string };
const COMMERCIAL_PURPOSES = ["proposal", "purchase_order", "authorised_email"];
const MS_WORKING_FOLDER_MESSAGE = "This kind of file is kept in the enquiry's Microsoft folder, and this enquiry has no folder set up yet. Ask an administrator to set it up. Nothing was uploaded.";

export async function getEnquiryUploadRoute(opportunityId: string): Promise<{ route: "cloud" | "legacy" | "unknown" }> {
  if (!z.string().uuid().safeParse(opportunityId).success) return { route: "unknown" };
  return { route: await cloudUploadRoute((await createClient()) as never, "enquiry", opportunityId) };
}

export async function prepareCrmUpload(input: { opportunityId: string; name: string; size: number; type: string; purpose?: string; label?: string }): Promise<PrepareUploadResult> {
  const opportunityId = z.string().uuid().safeParse(input.opportunityId);
  if (!opportunityId.success) return { error: "Missing opportunity." };
  const purpose = purposeSchema.safeParse(input.purpose || undefined);
  if (!purpose.success) return { error: "Choose what the file is." };
  const metaError = validateCrmFileMeta({ name: input.name, size: input.size, type: input.type });
  if (metaError) return { error: metaError };

  const supabase = await createClient();
  // Routing guard, BEFORE any storage upload authority exists: a record that is Microsoft-managed takes eligible files only through the Microsoft upload, so a stale form or an old client cannot write
  // a Supabase object for it. Commercial purposes never take this check (they are never Microsoft-managed). An unreadable answer is a retry message, never a silent Supabase write.
  if (CRM_CLOUD_PURPOSES.includes(purpose.data)) {
    const route = await cloudUploadRoute(supabase as never, "enquiry", opportunityId.data);
    if (route === "cloud") return { error: ENQUIRY_CLOUD_MESSAGE };
    if (route === "unknown") return { error: ROUTE_UNKNOWN_MESSAGE };
  }
  // Microsoft-only mode (row 102): commercial originals go to the restricted commercial library through the shared private-record service; working files have no old-store path to take. The
  // old private path writes to Supabase Storage, so it refuses BEFORE an intent or an upload address exists. An unreadable mode refuses too: never a silent Supabase write.
  const mode = await readStorageMode(createAdminClient() as never);
  if (mode === "microsoft_only") {
    if (!COMMERCIAL_PURPOSES.includes(purpose.data)) return { error: MS_WORKING_FOLDER_MESSAGE };
    return crmMsPrepare({ opportunityId: opportunityId.data, purpose: purpose.data, declared: { name: input.name, size: input.size, type: input.type } });
  }
  const refused = await legacyWriteRefusal(createAdminClient() as never);
  if (refused) return { error: refused };
  const { data, error } = await supabase.rpc("crm_create_upload_intent", {
    p_opportunity_id: opportunityId.data, p_original_name: input.name, p_mime_type: input.type, p_size_bytes: input.size,
    p_safe_name: sanitizeCrmFileName(input.name), p_purpose: purpose.data, p_label: input.label?.trim() || null,
  });
  const intent = data?.[0];
  if (error || !intent) return { error: friendlyCrmError(error?.message ?? "The upload could not be started.") };

  const { data: signed, error: signError } = await createAdminClient().storage.from(QUARANTINE).createSignedUploadUrl(intent.quarantine_path);
  if (signError || !signed) {
    // Nothing was uploaded; mark the intent rejected so it does not count against the person's open uploads.
    await createAdminClient().rpc("crm_mark_upload_intent", { p_intent_id: intent.intent_id, p_status: "rejected", p_reason: "could not sign upload url" });
    return { error: "The upload could not be started. Try again." };
  }
  return { error: null, intentId: intent.intent_id, path: intent.quarantine_path, token: signed.token };
}

async function rejectUpload(intentId: string, quarantinePath: string, reason: string): Promise<ActionState> {
  const admin = createAdminClient();
  await admin.storage.from(QUARANTINE).remove([quarantinePath]);
  await admin.rpc("crm_mark_upload_intent", { p_intent_id: intentId, p_status: "rejected", p_reason: reason });
  return { error: reason };
}

export async function finalizeCrmUpload(intentId: string, microsoft?: MicrosoftFinalise): Promise<ActionState & { fileId?: string }> {
  if (!z.string().uuid().safeParse(intentId).success) return { error: "Missing upload." };
  if (microsoft && (await readStorageMode(createAdminClient() as never)) === "microsoft_only") {
    const m = z.object({ opportunityId: z.string().uuid(), name: z.string().min(1).max(200), size: z.number().int().positive(), type: z.string().min(1).max(120), purpose: purposeSchema, label: z.string().max(200).optional() }).safeParse(microsoft);
    if (!m.success) return { error: "The file details were not complete. Start the upload again." };
    const done = await crmMsFinalise(intentId, { opportunityId: m.data.opportunityId, purpose: m.data.purpose, label: m.data.label, declared: { name: m.data.name, size: m.data.size, type: m.data.type } });
    if (done.error !== null) return { error: done.error };
    revalidatePath(`/sales/opportunities/${m.data.opportunityId}`); revalidatePath("/sales", "layout");
    return { error: null, ...(done.fileId ? { fileId: done.fileId } : {}) };
  }
  const refusedNow = await legacyWriteRefusal(createAdminClient() as never);        // finalisation re-checks: an intent started before the switch cannot finish into Supabase Storage
  if (refusedNow) return { error: refusedNow };
  const supabase = await createClient();
  const { data: rows } = await supabase.rpc("crm_get_upload_intent", { p_intent_id: intentId });
  const intent = rows?.[0];
  if (!intent) return { error: "Upload not found." };
  if (intent.status !== "pending") return { error: intent.status === "registered" ? "This file was already added." : "This upload can no longer be used. Start again." };
  if (new Date(intent.expires_at).getTime() < Date.now()) return { error: "This upload expired. Start again." };

  const admin = createAdminClient();
  const { data: blob, error: downloadError } = await admin.storage.from(QUARANTINE).download(intent.quarantine_path);
  if (downloadError || !blob) return { error: "The file did not arrive. Try uploading it again." };

  // Check what actually arrived, not what the browser said.
  if (blob.size !== intent.size_bytes) return rejectUpload(intent.id, intent.quarantine_path, "The file was not the size it was declared to be.");
  if (blob.size > CRM_MAX_FILE_BYTES) return rejectUpload(intent.id, intent.quarantine_path, "That file is too large. The limit is 20 MB.");
  const metaError = validateCrmFileMeta({ name: intent.original_name, size: blob.size, type: intent.mime_type });
  if (metaError) return rejectUpload(intent.id, intent.quarantine_path, metaError);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const contentError = inspectCrmFileBytes(bytes, fileExtension(intent.original_name));
  if (contentError) return rejectUpload(intent.id, intent.quarantine_path, contentError);

  // Passed: move into the real private bucket, THEN mark validated (registration needs both), then remove quarantine.
  const { error: putError } = await admin.storage.from(BUCKET).upload(intent.final_path, bytes, { contentType: intent.mime_type, upsert: false });
  if (putError) return rejectUpload(intent.id, intent.quarantine_path, "The file could not be stored. Try again.");
  const { error: markError } = await admin.rpc("crm_mark_upload_intent", { p_intent_id: intent.id, p_status: "validated" });
  if (markError) {
    await admin.storage.from(BUCKET).remove([intent.final_path]);
    await admin.storage.from(QUARANTINE).remove([intent.quarantine_path]);
    return { error: "The upload expired. Start again." };
  }
  await admin.storage.from(QUARANTINE).remove([intent.quarantine_path]);

  const { data: registeredId, error } = await supabase.rpc("crm_register_uploaded_file", { p_intent_id: intent.id });
  if (error) {
    await admin.storage.from(BUCKET).remove([intent.final_path]); // validated but could not be registered: leave nothing behind
    return { error: friendlyCrmError(error.message) };
  }
  revalidatePath(`/sales/opportunities/${intent.opportunity_id}`);
  revalidatePath("/sales", "layout");
  return { error: null, ...(typeof registeredId === "string" ? { fileId: registeredId } : {}) };
}

export async function removeCrmFile(fileId: string): Promise<ActionState> {
  if (!z.string().uuid().safeParse(fileId).success) return { error: "Missing file." };
  const supabase = await createClient();
  const { data: file } = await supabase.from("crm_files").select("opportunity_id").eq("id", fileId).maybeSingle();
  const { data: path, error } = await supabase.rpc("crm_remove_file", { p_file_id: fileId });
  if (error) return { error: friendlyCrmError(error.message) };
  if (path) {
    // The record is gone (the database decided). A Microsoft reference then stops being current; an old object is removed only while the mode is legacy, and is otherwise left in place.
    const inMs = await storedLookup("crm-files", path);
    if (inMs !== "none" && inMs !== "unreadable") { if (!(await storedEnd(inMs, path))) return { error: "The file was removed from the enquiry, but its stored copy could not be closed out just now. Tell an administrator so it is tidied up." }; }
    else if (inMs === "none" && !(await legacyWriteRefusal(createAdminClient() as never))) await createAdminClient().storage.from(BUCKET).remove([path]);
  }
  if (file) revalidatePath(`/sales/opportunities/${file.opportunity_id}`);
  revalidatePath("/sales", "layout");
  return { error: null };
}

/** A short-lived link to a private file, issued only to someone RLS lets see the file's row. */
export async function getCrmFileUrl(fileId: string): Promise<{ url: string | null; error: string | null }> {
  if (!z.string().uuid().safeParse(fileId).success) return { url: null, error: "Missing file." };
  const supabase = await createClient();
  const { data: file } = await supabase.from("crm_files").select("storage_path, original_name, deleted_at").eq("id", fileId).maybeSingle();
  if (!file || file.deleted_at || !file.storage_path) return { url: null, error: "File not found." };
  // A Microsoft copy first (the row was read as this person: row security decided), bound to the exact recorded revision. An unreadable answer refuses; only a file with NO reference is read from the old store.
  const inMs = await storedLookup("crm-files", file.storage_path);
  if (inMs === "unreadable") return { url: null, error: "The file could not be opened just now. Try again." };
  if (inMs !== "none") return storedOpen(inMs, file.storage_path);
  const { data, error } = await createAdminClient().storage.from(BUCKET).createSignedUrl(file.storage_path, 60, { download: file.original_name ?? true });
  if (error || !data) return { url: null, error: "The file could not be opened." };
  return { url: data.signedUrl, error: null };
}
