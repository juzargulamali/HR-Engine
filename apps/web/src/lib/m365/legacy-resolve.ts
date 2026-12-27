import type { Family, PrivateDeps, RefRow } from "./private-store";

// WHICH MICROSOFT FILE BELONGS TO A STORED KEY (Round 2). A row in the OS keeps the key it always had (`file_path`, `storage_path`). Two things can lead to its reference:
//   1. a file made in Microsoft-only mode: the one-time submission id inside the key is the record id of the reference (the caller lists the candidates);
//   2. a file the MIGRATION moved: the reference carries `legacy_source = 'bucket/path'` (the durable source-to-record mapping), whatever the old path looks like (a letter stored as
//      `<timestamp>-template.pdf` has no id in it at all).
// A key with NO reference is an older original that has not been moved. It may be read from the old store ONLY while the owner still allows legacy reads; once he has switched them off (fully migrated), a missing
// reference, a changed file or an outage is a refusal, never a read of the old copy. An unreadable answer is never "none". NOT a server action file.
export type Candidate = { family: Family; record: string; slot?: string };
export type Resolved =
  | { kind: "ms"; family: Family; recordId: string; slot: string; ref: RefRow }
  | { kind: "none" }          // an older original, and old-store reads are permitted
  | { kind: "blocked" }       // no reference, and old-store reads are switched off (fully migrated): refuse
  | { kind: "unreadable" };   // a lookup or the mode could not be read: refuse

export async function resolveStored(deps: PrivateDeps, bucket: string, path: string, candidates: Candidate[]): Promise<Resolved> {
  try {
    for (const c of candidates) {
      const ref = await deps.refs.current(c.family, c.record, c.slot ?? "file");
      if (ref) return { kind: "ms", family: c.family, recordId: c.record, slot: c.slot ?? "file", ref };
    }
    const bySource = deps.refs.bySource ? await deps.refs.bySource(`${bucket}/${path}`) : null;
    if (bySource) return { kind: "ms", family: bySource.family, recordId: bySource.record_id, slot: bySource.slot, ref: bySource };
  } catch { return { kind: "unreadable" }; }
  return legacyReadVerdict(deps);
}

/** May an original with no reference be read from the old store right now? */
export async function legacyReadVerdict(deps: PrivateDeps): Promise<{ kind: "none" } | { kind: "blocked" } | { kind: "unreadable" }> {
  let mode: Awaited<ReturnType<PrivateDeps["mode"]>>;
  try { mode = await deps.mode(); } catch { return { kind: "unreadable" }; }
  if (mode === "unreadable") return { kind: "unreadable" };
  if (mode === "legacy") return { kind: "none" };                       // Microsoft-only mode is off: nothing changes for existing installations
  if (!deps.legacyReads) return { kind: "none" };
  try { const v = await deps.legacyReads(); return v === "allowed" ? { kind: "none" } : v === "blocked" ? { kind: "blocked" } : { kind: "unreadable" }; } catch { return { kind: "unreadable" }; }
}

/** The business destination a migrated file of this old key belongs to, in the same form the app writes for new files (HR: company/employee/type folder; Sales: opportunity; Projects: project). */
export function legacyDestination(bucket: string, path: string): string | null {
  const seg = path.split("/");
  if (bucket === "crm-files") return seg[1] ? `opportunity:${seg[1]}` : null;
  if (bucket === "proj-files") return seg[1] ? `project:${seg[1]}` : null;
  if (["employee-documents", "identity-documents", "insurance-documents", "receipts", "letters"].includes(bucket)) return seg.length > 1 ? seg.slice(0, -1).join("/") : null;
  if (bucket === "company-logos") return seg[0] ? `company:${seg[0]}` : null;
  if (bucket === "quotation-assets") return `quotation-asset:${path}`;          // a pinned picture belongs to the issued quotation that pinned it; its old path is the binding
  return null;
}
