import { CloudError, OPEN_REASONS, type CloudFilePort, type CloudItem } from "./types";

// Open EXACTLY the recorded revision (Round 2, QA section 3). The address is only ever issued together with the metadata it belongs to (CloudFilePort.issueBoundAddress: one service
// answer), and that metadata must still be the recorded revision, in the same place the first look found it. Anything else is refused and the address is thrown away: it is never returned,
// stored or logged. Bytes are never proxied. NOT a server action file.
export type RecordedRevision = { itemId: string; revision: string; etag?: string | null; ctag?: string | null; size?: number | null };
export type BoundOpen =
  | { ok: true; address: string; expiresAt: string | null; item: CloudItem }
  | { ok: false; state: "changed" | "retry" | "refused"; message: string };

export const CHANGED_MESSAGE = "This file is no longer exactly the version that was recorded, so it was not opened. Nothing was changed.";
const kindOf = (e: unknown) => (e instanceof CloudError ? e.kind : "unavailable");

/** The one place a failure becomes a user message: a changed or vanished item is "changed"; everything else is recoverable, with ONLY an allowlisted reason (the adapter's own code, else the stage that failed). */
function failed(e: unknown, stage?: "item_lookup_failed" | "location_check_failed"): BoundOpen {
  if (e instanceof CloudError && (e.kind === "conflict" || e.kind === "not_found")) return { ok: false, state: "changed", message: CHANGED_MESSAGE };
  const own = e instanceof CloudError && typeof e.detail === "string" && (OPEN_REASONS as readonly string[]).includes(e.detail) ? `, reason: ${e.detail}` : stage ? `, reason: ${stage}` : "";
  return { ok: false, state: "retry", message: `Microsoft could not issue an address just now (${kindOf(e)}${own}). Nothing was opened. Try again.` };
}

/**
 * Does the item still have the recorded CONTENT identity? Revision (the content tag based id), cTag and size must match. The eTag alone is NOT compared here: a rename or a property edit changes the
 * eTag and leaves the bytes alone, and refusing on it would force a refusal that no fresh selection could ever clear. (The decision that needs the eTag, the approval, makes its own comparison.)
 * Returns a reason, or null when it matches.
 */
export function revisionDrift(item: CloudItem | null, rec: RecordedRevision): string | null {
  if (!item || item.id !== rec.itemId || item.isFolder || item.isShortcut) return "gone";
  if (!item.versionId || item.versionId !== rec.revision) return "revision";
  if (rec.ctag != null && rec.ctag !== "" && item.contentTag !== rec.ctag) return "ctag";
  if (rec.size != null && item.size !== Number(rec.size)) return "size";
  return null;
}

/**
 * 1. read the item and let the caller prove WHERE it is (`locate`: drive, ancestry, original record binding; a string is a refusal reason);
 * 2. ask for the address with the metadata (one answer) and compare that metadata to the recorded revision and to the place the first look found it;
 * 3. only then return the address. A failure at any step issues nothing.
 */
export async function openRecordedRevision(port: CloudFilePort, driveId: string, rec: RecordedRevision, locate: (item: CloudItem) => Promise<string | null>): Promise<BoundOpen> {
  try {
    let first: CloudItem | null;
    try { first = await port.getItem(rec.itemId); } catch (e) { return failed(e, "item_lookup_failed"); }
    if (!first || first.id !== rec.itemId || first.isFolder || first.isShortcut || first.driveId !== driveId) return { ok: false, state: "refused", message: "The file is not in the configured Microsoft library any more, so it was not opened." };
    let where: string | null;
    try { where = await locate(first); } catch (e) { return failed(e, "location_check_failed"); }
    if (where) return { ok: false, state: "refused", message: where };
    if (revisionDrift(first, rec)) return { ok: false, state: "changed", message: CHANGED_MESSAGE };
    const b = await port.issueBoundAddress(first.id, rec.revision);
    if (revisionDrift(b.item, rec) || b.item.driveId !== driveId || b.item.parentId !== first.parentId) return { ok: false, state: "changed", message: CHANGED_MESSAGE };
    return { ok: true, address: b.address, expiresAt: b.expiresAt, item: b.item };
  } catch (e) {
    return failed(e);
  }
}
