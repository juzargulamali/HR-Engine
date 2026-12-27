import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CRM_MAX_FILE_BYTES, sanitizeCrmFileName } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import { CRM_RULES, IMAGE_RULES } from "./private-families";
import { privateDeps } from "./private-runtime";
import { destAny, destExact, destPinned, destWithRestriction, finaliseUpload, openPrivate, prepareUpload, putGenerated, readPrivateBytes, removePrivate, type DestinationRule, type Family, type FamilyAuthority, type PrivateDeps } from "./private-store";
import { resolveStored, type Resolved } from "./legacy-resolve";
import { forgetAttempt, recallAttempt, rememberAttempt } from "./attempt-cookie";
import { MODE_UNKNOWN_MESSAGE } from "./storage-mode";

// The Sales and Projects half of Microsoft-only mode (private commercial originals, restricted project files and evidence, company logos, pinned quotation pictures). NOT a server action file.
// crm_files / proj_files keep their rows: storage_path is still `<company>/<record>/<submission uuid>-<safe name>` (a logical key, never a location or an address). The submission uuid is the
// record id of a confirmed file reference (row 102); the database function that records the file checks that reference exists, is this person's, and matches the declared size and type.
// Working files (brief, other, project document) are NOT here: they stay in the existing enquiry and project folders.
export type PrivateBucket = "crm-files" | "proj-files" | "company-logos" | "quotation-assets";
const FAMILIES: Record<"crm-files" | "proj-files", Family[]> = { "crm-files": ["commercial_original", "crm_working_file"], "proj-files": ["proj_private_media", "proj_working_file"] };
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const submissionOf = (path: string | null | undefined): string | null => (path ? new RegExp(`(?:^|/)(${UUID})-[^/]*$`, "i").exec(path)?.[1]?.toLowerCase() ?? null : null);
const companyOf = (path: string): string => path.split("/")[0] ?? "";
/** The record id of a pinned picture's reference: md5 of its logical path, as a uuid (the same rule the database check uses). */
export const pinRecordId = (path: string): string => { const h = createHash("md5").update(path).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
const PIN_RULES = { ...IMAGE_RULES, maxBytes: 6 * 1024 * 1024 };
const FETCH_FAILED = "The file could not be opened just now. Try again.";

async function actor(): Promise<string | null> { try { const c = await createClient(); const { data } = await c.auth.getUser(); return data.user?.id ?? null; } catch { return null; } }
const allow = (companyId: string) => async (): Promise<FamilyAuthority> => ({ allow: true, companyId });
/** The database's own start-of-upload rules for the record, as the signed-in person (it returns the record's company). */
function rpcAuthority(fn: string, args: Record<string, unknown>): () => Promise<FamilyAuthority> {
  return async () => {
    const c = (await createClient()) as unknown as SupabaseClient;
    const r = await c.rpc(fn, args);
    if (!r.error && typeof r.data === "string") return { allow: true, companyId: r.data };
    const code = (r.error as { code?: string } | null)?.code;
    return { allow: false, reason: code === "P0002" ? "not_found" : code === "42501" || code === "22023" || code === "23514" ? "denied" : "unreadable" };
  };
}

export type MsPrepared = { error: string } | { error: null; provider: "microsoft"; intentId: string; session: { address: string; expiresAt?: string | null } | null };
export type MsFinalised = { error: string } | { error: null; fileId: string | null };
export type Declared = { name: string; size: number; type: string; sha256?: string };

// ------------------------------------------------------------------ Sales commercial originals
export async function crmMsPrepare(a: { opportunityId: string; purpose: string; declared: Declared }): Promise<MsPrepared> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return { error: MODE_UNKNOWN_MESSAGE };
  const sub = randomUUID();
  const r = await prepareUpload(deps, { family: "commercial_original", actorId: who, authority: rpcAuthority("crm_ms_upload_check", { p_opportunity: a.opportunityId, p_purpose: a.purpose }), scopeKey: sub, purpose: a.purpose, destination: `opportunity:${a.opportunityId}`, declared: a.declared, rules: CRM_RULES });
  if (!r.ok) return { error: r.message };
  await rememberAttempt(`commercial_original:${sub}`, r.attempt);
  return { error: null, provider: "microsoft", intentId: sub, session: r.session };
}
export async function crmMsFinalise(submission: string, a: { opportunityId: string; purpose: string; label?: string; declared: Declared }): Promise<MsFinalised> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return { error: MODE_UNKNOWN_MESSAGE };
  const key = `commercial_original:${submission}`;
  const f = await finaliseUpload(deps, { family: "commercial_original", actorId: who, authority: rpcAuthority("crm_ms_upload_check", { p_opportunity: a.opportunityId, p_purpose: a.purpose }), scopeKey: submission, recordId: submission, purpose: a.purpose, destination: `opportunity:${a.opportunityId}`, declared: a.declared, rules: CRM_RULES, attempt: (await recallAttempt(key)).token });
  if (!f.ok) return { error: f.message };
  const c = (await createClient()) as unknown as SupabaseClient;
  const r = await c.rpc("crm_register_microsoft_file", { p_submission: submission, p_opportunity: a.opportunityId, p_original_name: a.declared.name, p_mime: a.declared.type, p_size: a.declared.size, p_safe_name: sanitizeCrmFileName(a.declared.name), p_purpose: a.purpose, p_label: a.label ?? null });
  if (r.error) return { error: "The file arrived but could not be added to the enquiry. Try again." };
  await forgetAttempt(key);
  return { error: null, fileId: (r.data as string | null) ?? null };
}

// ------------------------------------------------------------------ Projects restricted files and evidence
export async function projMsPrepare(a: { projectId: string; purpose: string; restricted: boolean; declared: Declared }): Promise<MsPrepared> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return { error: MODE_UNKNOWN_MESSAGE };
  const sub = randomUUID();
  const r = await prepareUpload(deps, { family: "proj_private_media", actorId: who, authority: rpcAuthority("proj_ms_upload_check", { p_project: a.projectId, p_purpose: a.purpose, p_restricted: a.restricted }), scopeKey: sub, purpose: a.purpose, destination: `project:${a.projectId}|restricted=${a.restricted ? 1 : 0}`, declared: a.declared, rules: CRM_RULES });
  if (!r.ok) return { error: r.message };
  await rememberAttempt(`proj_private_media:${sub}`, r.attempt);
  return { error: null, provider: "microsoft", intentId: sub, session: r.session };
}
export async function projMsFinalise(submission: string, a: { projectId: string; purpose: string; restricted: boolean; label?: string; declared: Declared }): Promise<MsFinalised> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return { error: MODE_UNKNOWN_MESSAGE };
  const key = `proj_private_media:${submission}`;
  const f = await finaliseUpload(deps, { family: "proj_private_media", actorId: who, authority: rpcAuthority("proj_ms_upload_check", { p_project: a.projectId, p_purpose: a.purpose, p_restricted: a.restricted }), scopeKey: submission, recordId: submission, purpose: a.purpose, destination: `project:${a.projectId}|restricted=${a.restricted ? 1 : 0}`, declared: a.declared, rules: CRM_RULES, attempt: (await recallAttempt(key)).token });
  if (!f.ok) return { error: f.message };
  const c = (await createClient()) as unknown as SupabaseClient;
  const r = await c.rpc("proj_register_microsoft_file", { p_submission: submission, p_project: a.projectId, p_original_name: a.declared.name, p_mime: a.declared.type, p_size: a.declared.size, p_safe_name: sanitizeCrmFileName(a.declared.name), p_purpose: a.purpose, p_label: a.label ?? null, p_restricted: a.restricted });
  if (r.error) return { error: "The file arrived but could not be added to the project. Try again." };
  await forgetAttempt(key);
  return { error: null, fileId: (r.data as string | null) ?? null };
}

// ------------------------------------------------------------------ reading what is recorded (the OS decided who may ask, from the row, just before)
/** Which reference (if any) belongs to this stored key: by the submission id in the key, a logo's or pin's own logical record, or the migration's durable source mapping (old paths). */
async function resolveKey(deps: PrivateDeps, bucket: PrivateBucket, path: string): Promise<Resolved> {
  if (bucket === "crm-files" || bucket === "proj-files") {
    const sub = submissionOf(path);
    return resolveStored(deps, bucket, path, sub ? FAMILIES[bucket].map((family) => ({ family, record: sub })) : []);
  }
  const k = assetKey(bucket, path);
  return resolveStored(deps, bucket, path, k ? [{ family: k.family, record: k.record }] : []);
}
/** The destination the RECORD's own stored key says a file belongs to (never read from the reference being checked): Sales originals to their enquiry, project files to their project (with or without the restriction flag),
 * a logo to its company, a pinned picture to the quotation that pinned it. null = the key carries none, so nothing opens. */
export function destinationRuleFor(bucket: PrivateBucket, path: string): DestinationRule | null {
  const seg = path.split("/");
  if (bucket === "crm-files") return seg[1] ? destExact(`opportunity:${seg[1]}`) : null;
  if (bucket === "proj-files") return seg[1] ? destAny(destExact(`project:${seg[1]}`), destWithRestriction(`project:${seg[1]}`)) : null;
  if (bucket === "company-logos") return seg[0] ? destExact(`company:${seg[0]}`) : null;
  if (bucket === "quotation-assets") return destPinned(path);
  return null;
}
/** The Microsoft copy of a stored key, if any. "none" = an older original that has not been moved and may still be read from the old store; "unreadable" is never "none" (it also stands for "no reference once old-store reads are switched off"). */
export async function storedLookup(bucket: "crm-files" | "proj-files", path: string): Promise<"none" | "unreadable" | Family> {
  const deps = privateDeps(); if (!deps) return "unreadable";
  const r = await resolveKey(deps, bucket, path);
  return r.kind === "ms" ? r.family : r.kind === "none" ? "none" : "unreadable";
}
const bucketOfFamily = (family: Family): "crm-files" | "proj-files" => (family === "proj_private_media" || family === "proj_working_file" ? "proj-files" : "crm-files");
/** A short-lived address for the EXACT recorded revision (see openPrivate), after the caller authorised this person for the row. */
export async function storedOpen(family: Family, path: string, download = true): Promise<{ url: string; error: null } | { url: null; error: string }> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return { url: null, error: FETCH_FAILED };
  const f = await resolveKey(deps, bucketOfFamily(family), path);
  if (f.kind !== "ms" || f.family !== family) return { url: null, error: FETCH_FAILED };
  const r = await openPrivate(deps, { family, actorId: who, authority: allow(companyOf(path)), recordId: f.recordId, slot: f.slot, download, destination: destinationRuleFor(bucketOfFamily(family), path) ?? (() => false) });
  return r.ok ? { url: r.address, error: null } : { url: null, error: r.message };
}
/** Ends the reference of a file whose RECORD has just been removed by the database. true only when it is really no longer current. */
export async function storedEnd(family: Family, path: string): Promise<boolean> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return false;
  const f = await resolveKey(deps, bucketOfFamily(family), path);
  if (f.kind !== "ms" || f.family !== family) return false;
  return (await removePrivate(deps, { family, actorId: who, authority: allow(companyOf(path)), recordId: f.recordId, slot: f.slot })).ok;
}

/** The logical key of a logo or pinned picture's reference. */
function assetKey(bucket: "company-logos" | "quotation-assets", path: string): { family: Family; record: string } | null {
  if (bucket === "company-logos") { const m = new RegExp(`^${UUID}/(${UUID})-logo\\.`, "i").exec(path); return m ? { family: "company_logo", record: m[1]!.toLowerCase() } : null; }
  return { family: "quotation_asset", record: pinRecordId(path) };
}
/**
 * The bytes of a stored picture or file for the server's own use (quotation export, pinning). A recorded Microsoft file is read at its exact revision and SHA-256 (any drift = null). A file with NO
 * reference is an older original: it is read from the old bucket by `legacy` ONLY while old-store reads are permitted. An unreadable or blocked answer is null: never "read the other copy".
 */
export async function readStoredBytes(bucket: PrivateBucket, path: string, legacy: () => Promise<Uint8Array | null>): Promise<Uint8Array | null> {
  const deps = privateDeps(); if (!deps) return null;
  const f = await resolveKey(deps, bucket, path);
  if (f.kind === "none") return legacy();
  if (f.kind !== "ms") return null;
  const r = await readPrivateBytes(deps, { family: f.family, recordId: f.recordId, slot: f.slot, companyId: f.ref.company_id, maxBytes: CRM_MAX_FILE_BYTES, destination: destinationRuleFor(bucket, path) ?? (() => false) });
  return r.ok ? r.bytes : null;
}
/** An address for a picture (editor thumbnails). none = an older picture (the caller may use the old store); failed = cannot be opened (the thumbnail is optional) and never a reason to read the old store. */
export async function storedPictureAddress(bucket: PrivateBucket, path: string): Promise<{ state: "none" | "ok" | "failed"; url?: string }> {
  const deps = privateDeps(); const who = await actor(); if (!deps || !who) return { state: "failed" };
  const f = await resolveKey(deps, bucket, path);
  if (f.kind === "none") return { state: "none" };
  if (f.kind !== "ms") return { state: "failed" };
  const r = await openPrivate(deps, { family: f.family, actorId: who, authority: allow(f.ref.company_id), recordId: f.recordId, slot: f.slot, download: false, destination: destinationRuleFor(bucket, path) ?? (() => false) });
  return r.ok ? { state: "ok", url: r.address } : { state: "failed" };
}

// ------------------------------------------------------------------ files the SERVER already validated
/** A company logo (the System Administrator check was made by the action). Returns the record uuid that goes into the logical path. */
export async function msPutLogo(companyId: string, record: string, bytes: Uint8Array, mime: string): Promise<{ error: string | null }> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return { error: MODE_UNKNOWN_MESSAGE };
  const r = await putGenerated(deps, { family: "company_logo", actorId: who, authority: allow(companyId), scopeKey: record, recordId: record, purpose: "logo", destination: `company:${companyId}`, bytes, mime, rules: IMAGE_RULES });
  return r.ok ? { error: null } : { error: r.message };
}
/** One pinned quotation picture, content-addressed by its path (same bytes, same path, same reference: a repeat is a success). */
export async function msPutPin(a: { opportunityId: string; path: string; bytes: Uint8Array; mime: string }): Promise<boolean> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return false;
  const scopeKey = a.path.replace("/", "-").replace(/\.[a-z]+$/, "");
  const r = await putGenerated(deps, { family: "quotation_asset", actorId: who, authority: rpcAuthority("crm_ms_upload_check", { p_opportunity: a.opportunityId, p_purpose: "proposal" }), scopeKey, recordId: pinRecordId(a.path), purpose: "pin", destination: `opportunity:${a.opportunityId}|${a.path}`, bytes: a.bytes, mime: a.mime, rules: PIN_RULES });
  return r.ok;
}

// ------------------------------------------------------------------ server-side copy into the private store (attach a Microsoft file as a commercial original)
/** A stable uuid from a claim key: the same claim always gives the same submission id, so a retry after a lost reply finds the same reference instead of making a second file. */
export const submissionFromClaim = (key: string): string => { const h = createHash("sha256").update(`copy:${key}`).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const PARTIAL = "The file was copied to Microsoft but could not be recorded just now. Nothing is duplicated: try again and it is recorded.";
/**
 * Copies bytes the SERVER already read at an exact source revision into the private store, then records ONE row. The destination is chosen by the database's own rules for the record (same permission
 * re-check as an upload); the bytes are verified at the destination (size, content, revision, hash). A reference already made for this claim is reused (lost-reply retry); a recorded row is returned as is.
 * Never touches Supabase Storage; any failure is a plain sentence and leaves no half-recorded file.
 */
export async function msCopyIn(a: { kind: "crm"; scopeId: string; purpose: string; label?: string; name: string; mime: string; bytes: Uint8Array; submission: string }): Promise<{ error: string } | { error: null; fileId: string | null }> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return { error: MODE_UNKNOWN_MESSAGE };
  const family: Family = "commercial_original";
  const authority = rpcAuthority("crm_ms_upload_check", { p_opportunity: a.scopeId, p_purpose: a.purpose });
  let existing = false;
  try { existing = Boolean(await deps.refs.current(family, a.submission, "file")); } catch { return { error: FETCH_FAILED }; }
  if (!existing) {
    const put = await putGenerated(deps, { family, actorId: who, authority, scopeKey: a.submission, recordId: a.submission, purpose: a.purpose, destination: `opportunity:${a.scopeId}`, bytes: a.bytes, mime: a.mime, rules: CRM_RULES, declaredName: a.name });
    if (!put.ok) return { error: put.message };
  } else {
    // a retry: the permission is checked again NOW, and the reference must be the one made for exactly these bytes (size and hash)
    const d = await authority(); if (!d.allow) return { error: "You do not have access to add this file." };
    const ref = await deps.refs.current(family, a.submission, "file");
    if (!ref || ref.size_bytes !== a.bytes.length || ref.sha256 !== createHash("sha256").update(a.bytes).digest("hex")) return { error: "The earlier copy is not the same file as this one, so nothing was recorded." };
  }
  const c = (await createClient()) as unknown as SupabaseClient;
  const args = { p_submission: a.submission, p_original_name: a.name, p_mime: a.mime, p_size: a.bytes.length, p_safe_name: sanitizeCrmFileName(a.name), p_purpose: a.purpose, p_label: a.label ?? null };
  const r = await c.rpc("crm_register_microsoft_file", { ...args, p_opportunity: a.scopeId });
  if (r.error) return { error: (r.error as { code?: string }).code === "42501" ? "You do not have access to add this file." : PARTIAL };
  return { error: null, fileId: (r.data as string | null) ?? null };
}
