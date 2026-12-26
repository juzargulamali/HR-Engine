import { sha256Hex } from "./hash";
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { HR_RULES, PDF_GENERATED_RULES } from "./private-families";
import { privateDeps } from "./private-runtime";
import { destExact, finaliseUpload, openPrivate, prepareUpload, putGenerated, removePrivate, type Family, type FamilyAuthority } from "./private-store";
import { resolveStored } from "./legacy-resolve";
import { forgetAttempt, recallAttempt, rememberAttempt } from "./attempt-cookie";
import { MODE_UNKNOWN_MESSAGE, type StorageMode } from "./storage-mode";
import type { DeclaredFile, PrepareUploadResult, UploadBucket } from "@/lib/upload-rules";

// The People & HR half of Microsoft-only mode. The five HR stores (four buckets and the letters bucket) keep their ROWS exactly as they are: file_path still holds the
// `<company>/<employee>/<type>/<submission>-<name>` KEY the existing actions build (never a location, never an address). What changes is where the bytes live: in Microsoft-only mode the
// one-time submission id inside that key is the record id of a verified file reference (row 102), and every read looks for that reference FIRST. NOT a server action file.
export type HrBucket = UploadBucket | "letters";
export const HR_FAMILY: Record<HrBucket, Family> = { "employee-documents": "hr_employee_document", "identity-documents": "hr_identity_document", "insurance-documents": "hr_insurance_document", receipts: "hr_receipt", letters: "hr_letter" };
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** The one-time submission (or letter) id inside a stored key, or null for a key that does not carry one (an older file). */
export const submissionOfPath = (path: string | null | undefined): string | null => (path ? new RegExp(`(?:^|/)(${UUID})-[^/]*$`, "i").exec(path)?.[1]?.toLowerCase() ?? null : null);
export const companyOfPath = (path: string): string => path.split("/")[0] ?? "";
/** The real business destination of an HR file: the stored key without its one-time file name (company / employee / document type), so an attempt cannot be finished for another employee or type. */
export const destinationOfPath = (path: string): string => path.split("/").slice(0, -1).join("/");

async function actor(): Promise<string | null> { try { const c = await createClient(); const { data } = await c.auth.getUser(); return data.user?.id ?? null; } catch { return null; } }
/** The signed-in person must have an ACTIVE session (the same helper the storage policies use). The role and ownership decision was made by the calling action, from the record, just before. */
export function activeAuthority(companyId: string): () => Promise<FamilyAuthority> {
  return async () => {
    const c = (await createClient()) as unknown as SupabaseClient;
    const r = await c.rpc("pay_session_active");
    if (r.error) return { allow: false, reason: "unreadable" };
    if (r.data !== true) return { allow: false, reason: "inactive" };
    return { allow: true, companyId };
  };
}

export async function storageMode(): Promise<StorageMode> { const d = privateDeps(); return d ? d.mode() : "unreadable"; }

/** One remembered attempt per exact destination: the same submission id used for another employee or document never shares (or overwrites) this attempt. */
const attemptSlot = (bucket: HrBucket, path: string, sub: string) => `${HR_FAMILY[bucket]}:${sub}:${sha256Hex(new TextEncoder().encode(path)).slice(0, 16)}`;

/**
 * The public name of one prepared SELECTION: derived on the server from the signed-in person, the exact destination and the SHA-256 the browser declared. The final form carries it back so the server finds THIS selection's
 * own proof (never "the latest one"); the signed token itself never leaves the server and the cookie jar. The same person choosing the same file again gets the same name (no pile of proofs); another file, destination or person gets another.
 */
export const attemptIdOf = (actorId: string, slot: string, sha256: string): string => sha256Hex(new TextEncoder().encode(`${actorId}\u0000${slot}\u0000${sha256}`)).slice(0, 32);
const ATTEMPT_ID = /^[0-9a-f]{32}$/;
/** What the FINAL form says about itself: the id of the selection it was prepared with and the SHA-256 of the file it chose. Both are checked on the server against the proof it holds. */
export type FinalEvidence = { attemptId?: string; sha256?: string };

export async function msPrepare(bucket: HrBucket, path: string, declared: DeclaredFile): Promise<PrepareUploadResult> {
  const deps = privateDeps(); const sub = submissionOfPath(path); const who = await actor();
  if (!deps || !sub || !who) return { error: MODE_UNKNOWN_MESSAGE };
  const r = await prepareUpload(deps, { family: HR_FAMILY[bucket], actorId: who, authority: activeAuthority(companyOfPath(path)), scopeKey: sub, purpose: bucket, destination: destinationOfPath(path), declared, rules: HR_RULES, requireContent: true });
  // a waiting file that is not the one chosen (or a record that already holds another file) cannot be reused under this submission: the form starts a NEW submission and the person presses Save again
  if (!r.ok) return r.code === "uncertain" || r.code === "conflict" ? { error: r.message, startAgain: true } : { error: r.message };
  if (!r.attempt || !declared.sha256) return { error: MODE_UNKNOWN_MESSAGE };
  const attemptId = attemptIdOf(who, attemptSlot(bucket, path, sub), declared.sha256);
  await rememberAttempt(`${attemptSlot(bucket, path, sub)}:${attemptId}`, r.attempt, declared.sha256);   // one proof PER selection: a second selection under the same submission never replaces this one
  return { error: null, provider: "microsoft", session: r.session, attemptId };
}

const STALE_FILE = "A different file was already saved for this entry, so this one was not saved.";
const STALE_FORM = "This form is out of date, so this file wasn't saved.";
export async function msReadBack(bucket: HrBucket, path: string, declared: DeclaredFile, evidence: FinalEvidence = {}): Promise<{ error: string; startAgain?: true } | { error: null }> {
  const deps = privateDeps(); const sub = submissionOfPath(path); const who = await actor();
  if (!deps || !sub || !who) return { error: MODE_UNKNOWN_MESSAGE };
  // the final form must name ITS OWN prepared selection and the file it chose; a page prepared before this contract, or one whose evidence is missing or malformed, proves nothing
  if (!evidence.attemptId || !ATTEMPT_ID.test(evidence.attemptId) || !evidence.sha256 || !/^[0-9a-f]{64}$/.test(evidence.sha256)) return { error: STALE_FORM, startAgain: true };
  const family = HR_FAMILY[bucket]; const key = `${attemptSlot(bucket, path, sub)}:${evidence.attemptId}`; const recalled = await recallAttempt(key);
  if (!recalled.token || attemptIdOf(who, attemptSlot(bucket, path, sub), evidence.sha256) !== evidence.attemptId || recalled.sha !== evidence.sha256) return { error: STALE_FORM, startAgain: true };
  // a record that already holds ANOTHER file under this submission cannot take this selection: the person starts a new upload (the other form's file is never touched)
  try { const cur = await deps.refs.current(family, sub, "file"); if (cur && cur.sha256 !== evidence.sha256) return { error: STALE_FILE, startAgain: true }; } catch { return { error: MODE_UNKNOWN_MESSAGE }; }
  const r = await finaliseUpload(deps, { family, actorId: who, authority: activeAuthority(companyOfPath(path)), scopeKey: sub, recordId: sub, purpose: bucket, destination: destinationOfPath(path), declared: { ...declared, sha256: evidence.sha256 }, rules: HR_RULES, requireContent: true, attempt: recalled.token, contentHint: evidence.sha256 });
  if (!r.ok) return r.code === "uncertain" || r.code === "conflict" ? { error: r.message, startAgain: true } : { error: r.message };
  await forgetAttempt(key);
  return { error: null };
}

/** What the CURRENT reference of this stored key records: its bytes' SHA-256 and size. "none" = no reference; "unreadable" = it could not be read (never treated as a repeat). */
export async function msRecorded(bucket: HrBucket, path: string): Promise<"none" | "unreadable" | { sha256: string; size: number }> {
  const deps = privateDeps(); const sub = submissionOfPath(path); if (!deps || !sub) return "unreadable";
  try { const c = await deps.refs.current(HR_FAMILY[bucket], sub, "file"); return c ? { sha256: c.sha256, size: Number(c.size_bytes) } : "none"; } catch { return "unreadable"; }
}

const candidatesOf = (bucket: HrBucket, path: string) => { const sub = submissionOfPath(path); return sub ? [{ family: HR_FAMILY[bucket], record: sub }] : []; };
/** The stored key's file in Microsoft, if there is one: by the submission id inside the key (a file made in Microsoft-only mode) or by the migration's durable source mapping (any old path, e.g. a letter
 * stored as `<timestamp>-template.pdf`). "unreadable" is its own answer: never "no file" and never a reason to read Supabase instead; so is "blocked" (no reference once old-store reads are switched off). */
export async function msLookup(bucket: HrBucket, path: string): Promise<"none" | "unreadable" | { family: Family; recordId: string; slot: string }> {
  const deps = privateDeps(); if (!deps) return "unreadable";
  const r = await resolveStored(deps, bucket, path, candidatesOf(bucket, path));
  return r.kind === "ms" ? { family: r.family, recordId: r.recordId, slot: r.slot } : r.kind === "none" ? "none" : "unreadable";
}

export async function msOpen(bucket: HrBucket, path: string, companyId: string, download = true): Promise<{ url: string; error: null } | { url: null; error: string }> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return { url: null, error: "The file could not be opened just now. Try again." };
  const f = await resolveStored(deps, bucket, path, candidatesOf(bucket, path));
  if (f.kind !== "ms") return { url: null, error: "The file could not be opened just now. Try again." };
  const r = await openPrivate(deps, { family: f.family, actorId: who, authority: activeAuthority(companyId), recordId: f.recordId, slot: f.slot, download, destination: destExact(destinationOfPath(path)) });
  return r.ok ? { url: r.address, error: null } : { url: null, error: r.message };
}

/** Ends the reference of a record's file. true only when the reference is really no longer current; false = it could not be ended (the caller says so, never silently). */
export async function msRemove(bucket: HrBucket, path: string, companyId: string): Promise<boolean> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return false;
  const f = await resolveStored(deps, bucket, path, candidatesOf(bucket, path));
  if (f.kind !== "ms") return false;
  const r = await removePrivate(deps, { family: f.family, actorId: who, authority: activeAuthority(companyId), recordId: f.recordId, slot: f.slot });
  return r.ok;
}

/** A letter the SERVER rendered: written to the HR library by the server (the PDF never reaches a browser first), after the same decision and read-back as any other HR file. */
export async function msPutLetter(companyId: string, employeeId: string, letterId: string, bytes: Uint8Array): Promise<{ error: string | null }> {
  const deps = privateDeps(); const who = await actor();
  if (!deps || !who) return { error: MODE_UNKNOWN_MESSAGE };
  const r = await putGenerated(deps, { family: "hr_letter", actorId: who, authority: activeAuthority(companyId), scopeKey: letterId, recordId: letterId, purpose: "letter", destination: `${companyId}/${employeeId}/letters`, bytes, mime: "application/pdf", rules: PDF_GENERATED_RULES });
  return r.ok ? { error: null } : { error: r.message };
}
