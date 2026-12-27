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
    // The place is proved AGAIN after the address was issued, on the item the service answered with: a containing folder moved to another branch while the address was being made leaves the item's own
    // parent id unchanged, so only the whole chain can show it. The address is thrown away then.
    let still: string | null;
    try { still = await locate(b.item); } catch (e) { return failed(e, "location_check_failed"); }
    if (still) return { ok: false, state: "refused", message: still };
    return { ok: true, address: b.address, expiresAt: b.expiresAt, item: b.item };
  } catch (e) {
    return failed(e);
  }
}

// ------------------------------------------------------------------------------------------------------------------------------------------------------------------
// WORKING FILES (owner decision, 26 December): an ordinary collaborative Working reference opens the LATEST SAVED content of the SAME authorised Microsoft item. This is a separate helper on purpose:
// the strict recorded-revision open above stays the only route for formal uses and is not relaxed. The caller decides which helper applies on the SERVER (workingPolicy.ts); nothing here is chosen by
// the browser. Same identity (item id, drive), same place (`locate`: company, record, approved folder ancestry), no name matching, no relinking, nothing written. The address is bound to the verified
// current metadata: it is only returned when the answer to the address request is the same item, in the same place, at the same revision the first look found. A change while the address was being issued
// is retried once from the start, then refused.
// ------------------------------------------------------------------------------------------------------------------------------------------------------------------
export type LatestOpen =
  | { ok: true; address: string; expiresAt: string | null; item: CloudItem; /** The saved content is newer than the revision recorded when the reference was made (informational: nothing is updated). */ newerThanRecorded: boolean }
  | { ok: false; state: "missing" | "denied" | "refused" | "retry"; message: string };

export const WORKING_MISSING = "This file is missing in Microsoft: it was moved out of the folder or deleted there. Nothing was opened. Files are matched by identity, never by name, so a copy with the same name is not used.";
export const WORKING_DENIED = "Microsoft refused access to this file, so it was not opened. Ask the owner of the folder for access.";
export const WORKING_BUSY = "The file kept changing while the address was being prepared, so it was not opened. Nothing was changed. Try again.";

function latestFailure(e: unknown, stage: "item_lookup_failed" | "location_check_failed" | undefined): LatestOpen {
  if (e instanceof CloudError && e.kind === "not_found") return { ok: false, state: "missing", message: WORKING_MISSING };
  if (e instanceof CloudError && e.kind === "forbidden") return { ok: false, state: "denied", message: WORKING_DENIED };
  const own = e instanceof CloudError && typeof e.detail === "string" && (OPEN_REASONS as readonly string[]).includes(e.detail) ? `, reason: ${e.detail}` : stage ? `, reason: ${stage}` : "";
  return { ok: false, state: "retry", message: `Microsoft could not be checked just now (${kindOf(e)}${own}). Nothing was opened. Status unchanged. Try again.` };
}

export async function openLatestSavedContent(port: CloudFilePort, driveId: string, rec: { itemId: string; revision?: string | null }, locate: (item: CloudItem) => Promise<string | null>): Promise<LatestOpen> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let first: CloudItem | null;
    try { first = await port.getItem(rec.itemId); } catch (e) { return latestFailure(e, "item_lookup_failed"); }
    if (!first) return { ok: false, state: "missing", message: WORKING_MISSING };
    if (first.id !== rec.itemId || first.isFolder || first.isShortcut || first.driveId !== driveId) return { ok: false, state: "refused", message: "This is not the same file in the configured Microsoft library any more, so it was not opened." };
    let where: string | null;
    try { where = await locate(first); } catch (e) { return latestFailure(e, "location_check_failed"); }
    if (where) return { ok: false, state: "refused", message: where };
    if (!first.versionId) return { ok: false, state: "retry", message: "Microsoft did not report the saved version, so the file was not opened. Status unchanged. Try again." };
    let b: Awaited<ReturnType<CloudFilePort["issueBoundAddress"]>>;
    try { b = await port.issueBoundAddress(first.id, first.versionId); } catch (e) { return latestFailure(e, undefined); }
    if (b.item.id !== first.id || b.item.driveId !== driveId || b.item.isFolder || b.item.isShortcut) return { ok: false, state: "refused", message: "This is not the same file in the configured Microsoft library any more, so it was not opened." };
    if (b.item.versionId !== first.versionId || b.item.parentId !== first.parentId) continue;                  // saved or moved while the address was being made: look again from the start
    let still: string | null;
    try { still = await locate(b.item); } catch (e) { return latestFailure(e, "location_check_failed"); }
    if (still) return { ok: false, state: "refused", message: still };
    return { ok: true, address: b.address, expiresAt: b.expiresAt, item: b.item, newerThanRecorded: rec.revision != null && rec.revision !== "" && first.versionId !== rec.revision };
  }
  return { ok: false, state: "retry", message: WORKING_BUSY };
}
