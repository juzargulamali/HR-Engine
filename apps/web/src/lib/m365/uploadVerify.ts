import { sameContent } from "./contentRule";
import { CloudError, type CloudFilePort, type CloudItem } from "./types";

// Registering a finished direct upload (Round 2, QA section 2). The browser's completion receipt names an item id; that id is only a HINT. The server re-reads the item by that id and proves, on its
// own, that it is the file this upload was meant to produce: same library, directly in the intended folder, a real file, the expected name and size, a reported revision, and created no earlier than
// the upload began. A name (or a name and size) found in a folder is NEVER enough: another person's file can carry both. Without the receipt there is no registration at all: the answer is
// "unconfirmed" and the candidates are offered for an explicit choice. NOT a server action file.
export type UploadExpectation = { driveId: string; folderId: string; name: string; sizeBytes: number; itemId: string; /** When the upload started (ISO, from the server-issued attempt); the file must not be older. Absent = not checked. */ startedAt?: string | null;
  /** The content tags from the completion receipt (the revision that FINISHED). Required: a fresh read must be the same content revision (contentRule.sameContent), so an edit after completion is never recorded as the upload. */ receipt: { etag?: string | null; ctag?: string | null } };
export type UploadVerdict =
  | { ok: true; item: CloudItem }
  | { ok: false; code: "not_found" | "size_differs" | "refused" | "retry" | "stale" | "unproven" | "changed"; message: string };
const SKEW_MS = 2 * 60 * 1000;
export const UNCONFIRMED_MESSAGE = "The upload could not be confirmed, so nothing was recorded and nothing was sent again. Check the folder: if your file is there, choose it explicitly; otherwise upload it again.";

export async function verifyUploadedItem(port: CloudFilePort, e: UploadExpectation): Promise<UploadVerdict> {
  let it: CloudItem | null;
  try { it = await port.getItem(e.itemId); } catch (x) { return { ok: false, code: "retry", message: `The file could not be checked (${x instanceof CloudError ? x.kind : "unavailable"}). Nothing was recorded. Try again.` }; }
  if (!it) return { ok: false, code: "not_found", message: "The file is not in the folder (yet). Nothing was recorded. If the upload was interrupted, check the folder before uploading again." };
  if (it.id !== e.itemId || it.isFolder || it.isShortcut || it.driveId !== e.driveId || it.parentId !== e.folderId) return { ok: false, code: "refused", message: "That item is not a file directly in the intended folder, so it was not recorded." };
  if (it.name !== e.name) return { ok: false, code: "refused", message: "That file does not have the name that was uploaded, so it was not recorded." };
  if (it.size !== e.sizeBytes) return { ok: false, code: "size_differs", message: "The file in the folder is not the size that was uploaded. It was not recorded; if the upload just finished, check again in a moment." };
  // Missing proof: no content tag in the receipt means nothing ties this read to the revision that finished. Never auto-recorded; the person selects explicitly.
  if (!e.receipt?.ctag) return { ok: false, code: "unproven", message: "Microsoft did not report which revision finished uploading, so the file was not recorded automatically. If it is the file you uploaded, choose it explicitly." };
  if (!it.versionId || !it.etag) return { ok: false, code: "retry", message: "Microsoft has not reported the file's revision yet. Wait a moment and check again." };
  if (e.startedAt) {
    const start = Date.parse(e.startedAt); const made = it.createdAt ? Date.parse(it.createdAt) : NaN;
    if (!Number.isNaN(start)) {
      if (Number.isNaN(made)) return { ok: false, code: "retry", message: "Microsoft did not report when the file was created, so it cannot be tied to this upload. Nothing was recorded." };
      if (made < start - SKEW_MS) return { ok: false, code: "stale", message: "That file was created before this upload began, so it is not the file you just uploaded. If you want it anyway, choose it explicitly." };
    }
  }
  // The receipt carries no revision id of its own, so the same placeholder revision is used on both sides: the rule then turns on the content tag, the entity tag and the size alone (a same-size edit moves the cTag).
  const finished = { revision: "receipt", etag: e.receipt.etag ?? null, ctag: e.receipt.ctag, size: e.sizeBytes };
  if (!sameContent({ revision: "receipt", etag: it.etag, ctag: it.contentTag, size: it.size }, finished)) return { ok: false, code: "changed", message: "The file in the folder was changed after your upload finished, so it is not the revision you uploaded. Nothing was recorded. If you want the current version, choose it explicitly." };
  return { ok: true, item: it };
}
