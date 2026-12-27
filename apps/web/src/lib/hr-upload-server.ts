import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { inspectUploadBytes, MAX_UPLOAD_BYTES, UPLOAD_NOT_ARRIVED, validateUploadMeta, type DeclaredFile, type PrepareUploadResult, type UploadBucket } from "./upload-rules";
import { companyOfPath, msLookup, msPrepare, msReadBack, msRecorded, msRemove, storageMode, type FinalEvidence, type HrBucket } from "./m365/hr-private";
export type { FinalEvidence } from "./m365/hr-private";
import { MODE_UNKNOWN_MESSAGE } from "./m365/storage-mode";

/**
 * The storage steps every People & HR upload shares (employee documents, identity scans, insurance documents, receipts). They are called ONLY after the calling
 * action has authorised the person for the employee (or claim) from the database and has built the key itself from the employee record and a one-time submission id:
 * nothing here accepts a path or company from a browser.
 *
 * TWO MODES, chosen by the database switch (row 102), never by a failed read:
 *  - legacy (the default; every existing installation): the original private-bucket steps below, unchanged.
 *  - Microsoft-only: NO Supabase Storage call is made. The same three steps run against the HR library in Microsoft (m365/hr-private.ts): a direct-upload session, then a read-back
 *    of the exact revision (real size, leading bytes, SHA-256) before a verified file reference is recorded. If the mode cannot be read the step refuses; it never falls back.
 *
 *  - signHrUpload: hands out a one-time upload address for that exact key. If the file is already there (a retry after a lost answer) it says so instead, so the browser skips the upload.
 *  - readBackHrUpload: after the browser has sent the file, reads it back and checks its REAL size and leading bytes against what was declared.
 *  - discardHrUpload: legacy: deletes a file that failed. Microsoft-only: nothing is deleted from here; an unreferenced item is found by the orphan report.
 *  - removeHrFile: the delete of a record's file (legacy object, or the Microsoft reference, whichever the record has).
 */
export async function signHrUpload(bucket: UploadBucket, path: string, declared?: DeclaredFile): Promise<PrepareUploadResult> {
  const mode = await storageMode();
  if (mode === "unreadable") return { error: MODE_UNKNOWN_MESSAGE };
  if (mode === "microsoft_only") return declared ? msPrepare(bucket, path, declared) : { error: "The upload could not be started. Try again." };
  const storage = createAdminClient().storage.from(bucket);
  try {
    const there = await storage.exists(path);
    if (there.data === true) return { error: null, bucket, path, token: null };
    const { data, error } = await storage.createSignedUploadUrl(path);
    if (error || !data) return { error: "The upload could not be started. Try again." };
    return { error: null, bucket, path, token: data.token };
  } catch {
    return { error: "The upload could not be started. Try again." };
  }
}

export async function discardHrUpload(bucket: UploadBucket, path: string): Promise<void> {
  if ((await storageMode()) !== "legacy") return;          // Microsoft-only or unreadable: no Supabase write, ever
  await createAdminClient().storage.from(bucket).remove([path]);
}

/** The evidence the final form carries about itself (the prepared selection's id and the SHA-256 of the file it chose), read from the posted fields. */
export const evidenceOf = (get: (name: string) => unknown): FinalEvidence => ({ attemptId: String(get("attemptId") ?? "") || undefined, sha256: String(get("fileSha256") ?? "").toLowerCase() || undefined });

/**
 * A saved row counts as the successful result of a repeated submission ONLY when the file it records is the file THIS form chose: in Microsoft-only mode the current reference's SHA-256 and size must be the
 * ones the form carries. A matching path alone never makes a repeat (another selection under the same submission, a removed or replaced reference, a different file saved by a colleague). Legacy mode keeps the
 * earlier behaviour; a mode or reference that cannot be read is never a repeat (the full check runs again and refuses).
 */
export async function repeatIsThisFile(bucket: HrBucket, path: string, declared: { size: number }, evidence: FinalEvidence): Promise<boolean> {
  const mode = await storageMode();
  if (mode === "legacy") return true;
  if (mode !== "microsoft_only") return false;
  const rec = await msRecorded(bucket, path);
  return typeof rec === "object" && !!evidence.sha256 && rec.sha256 === evidence.sha256 && rec.size === declared.size;
}

export async function readBackHrUpload(bucket: UploadBucket, path: string, declared: DeclaredFile, evidence: FinalEvidence = {}): Promise<{ error: string; startAgain?: true } | { error: null }> {
  const mode = await storageMode();
  if (mode === "unreadable") return { error: MODE_UNKNOWN_MESSAGE };
  if (mode === "microsoft_only") return msReadBack(bucket, path, declared, evidence);
  const { data: blob, error } = await createAdminClient().storage.from(bucket).download(path);
  if (error || !blob) return { error: UPLOAD_NOT_ARRIVED };
  const fail = async (message: string) => { await discardHrUpload(bucket, path); return { error: message }; };
  if (blob.size !== declared.size) return fail("The file was not the size it was declared to be. Choose it again.");
  if (blob.size > MAX_UPLOAD_BYTES) return fail("That file is too large. The limit is 10 MB.");
  const metaError = validateUploadMeta({ name: declared.name, size: blob.size, type: declared.type });
  if (metaError) return fail(metaError);
  const contentError = inspectUploadBytes(new Uint8Array(await blob.arrayBuffer()), declared.type);
  if (contentError) return fail(contentError);
  return { error: null };
}

/**
 * Delete the file of one record. A record whose file is a Microsoft reference stops pointing at it (the bytes stay in Microsoft under its own retention). Otherwise it is an old Supabase
 * object: removed only while the mode is legacy (the Storage client is only built then: `legacyBucket` is a function so a Microsoft-only request never touches it). In Microsoft-only mode an old object is left in place (a Storage write is refused) and reported as left, never silently dropped.
 */
export const DELETE_NOT_DONE = "This could not be deleted. It may no longer exist, or you may not be allowed to delete it. Nothing was changed.";
export const DELETE_LOOKUP_FAILED = "The file could not be checked just now, so nothing was deleted. Try again.";
export const DELETE_CLOSEOUT_FAILED = "The record was deleted, but its stored file could not be closed out just now. It is no longer reachable from the OS; tell an administrator so it is tidied up.";
export type RowDelete = () => Promise<{ error: string | null; deleted: boolean }>;
/**
 * Delete a record that owns a stored file, in an order that can never lose a file whose record survives.
 *  - A Microsoft reference exists: the ROW goes first, and the reference is ended ONLY if that delete really removed a row (a person who may read the row but not delete it
 *    changes nothing). If ending the reference then fails, the answer says so (the file is unreachable and listed for tidying); it is never silently left.
 *  - No Microsoft reference: the old order is unchanged (the old object, only while the mode is legacy, then the row).
 *  - The lookup could not be read: nothing is deleted.
 */
export async function deleteRecordWithFile(bucket: HrBucket, path: string | null | undefined, legacyBucket: () => { remove: (paths: string[]) => Promise<unknown> }, deleteRow: RowDelete): Promise<{ error: string | null }> {
  if (!path) { const r = await deleteRow(); return { error: r.error }; }
  const found = await msLookup(bucket, path);
  if (found === "unreadable") return { error: DELETE_LOOKUP_FAILED };
  if (found === "none") {
    if ((await storageMode()) === "legacy") await legacyBucket().remove([path]);          // unchanged: Microsoft-only never writes to Supabase Storage
    const r = await deleteRow();
    return { error: r.error };
  }
  const r = await deleteRow();
  if (r.error) return { error: r.error };
  if (!r.deleted) return { error: DELETE_NOT_DONE };
  return { error: (await msRemove(bucket, path, companyOfPath(path))) ? null : DELETE_CLOSEOUT_FAILED };
}

/**
 * Removes the file of a record that was NEVER recorded (cleanup after a failed save) or whose record is already gone: a Microsoft reference stops being current, an old private object is
 * removed only while the mode is legacy. For a record that still exists use deleteRecordWithFile (the row goes first).
 */
export async function removeHrFile(bucket: HrBucket, path: string, legacyBucket: () => { remove: (paths: string[]) => Promise<unknown> }): Promise<"removed" | "left_in_place"> {
  const found = await msLookup(bucket, path);
  if (found === "unreadable") return "left_in_place";
  if (found !== "none") return (await msRemove(bucket, path, companyOfPath(path))) ? "removed" : "left_in_place";
  if ((await storageMode()) !== "legacy") return "left_in_place";
  await legacyBucket().remove([path]);
  return "removed";
}

/**
 * The row of a saved file gets an id DERIVED from its table, owner and stored key. The table's primary key is then the atomic uniqueness rule: two simultaneous saves of one submission cannot both insert, whoever
 * is quicker, and the loser finds the winner's row. (No schema change: the key already exists.) Same input, same id; any other key, owner or table gives another id.
 */
export function rowIdFor(table: string, ownerId: string, storedKey: string): string {
  const h = createHash("sha256").update(`${table}\u0000${ownerId}\u0000${storedKey}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${"89ab"[parseInt(h[16]!, 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
