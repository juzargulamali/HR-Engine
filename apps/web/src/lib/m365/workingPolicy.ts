// Which open rule applies to a recorded Microsoft file is decided HERE, on the server, from what the database holds about how the file is used. Never from the browser.
// "latest": an ordinary collaborative Working reference (positively identified): the latest saved content of the same authorised item opens.
// "recorded": everything else keeps the exact recorded revision (formal submissions, Protected copies, accepted handover material, approved or signed records, issued quotations, pinned assets, checklist evidence,
// client briefs), and so does anything that could not be classified (a failed read, a missing server connection, an unknown purpose): an unknown classification NEVER gains latest-content access.
export type OpenPolicy = { use: "latest" | "recorded"; why: "ordinary" | "checklist" | "brief" | "formal" | "unknown" };
type Rows = { data: unknown[] | null; error: unknown };
export type PolicyReader = { from: (table: string) => { select: (cols: string) => { eq: (col: string, v: string) => PromiseLike<Rows> | { is: (c: string, v: null) => PromiseLike<Rows> }; in: (col: string, v: string[]) => PromiseLike<Rows> } } };
// The hosted API returns at most this many rows per request (supabase/config.toml max_rows). A result that reaches it may be cut short, so it is never treated as complete. Protected copies are read in chunks well below it.
export const POLICY_ROW_CAP = 1000, POLICY_CHUNK = 50;
const RECORDED = (why: OpenPolicy["why"]): OpenPolicy => ({ use: "recorded", why });

async function rows(q: PromiseLike<Rows> | unknown): Promise<unknown[] | null> { try { const r = await (q as PromiseLike<Rows>); return r.error || !Array.isArray(r.data) ? null : r.data; } catch { return null; } }

/** A Sales file. Ordinary = purpose "other" and not the evidence of any checklist row. A client brief and a checklist document are recorded documents: Add latest file (or the review step) is how they change. A file that is also in an
 *  accepted handover stays ordinary HERE: the handover keeps its own pinned revision and is retrieved through its own route, so an edit never reaches it. */
export async function enquiryFilePolicy(adm: PolicyReader | null, file: { id: string; purpose: string | null | undefined }): Promise<OpenPolicy> {
  try { return await enquiryPolicy(adm, file); } catch { return RECORDED("unknown"); }                    // anything that goes wrong classifying is "unknown", never an error and never latest
}
async function enquiryPolicy(adm: PolicyReader | null, file: { id: string; purpose: string | null | undefined }): Promise<OpenPolicy> {
  if (!adm) return RECORDED("unknown");
  if (file.purpose === "brief") return RECORDED("brief");
  if (file.purpose !== "other") return RECORDED("unknown");
  const linked = await rows(adm.from("crm_file_requests").select("id").eq("file_id", file.id));
  if (linked === null) return RECORDED("unknown");
  return linked.length ? RECORDED("checklist") : { use: "latest", why: "ordinary" };
}

/** A Projects file. Ordinary = not a snapshot, not completion evidence, not a Tracker attachment, a received client input, an input record or a plan picture, and every task submission that used it as its source has a
 *  formal snapshot of its own (so the submission is retrieved from that, never from the working source). */
export async function projectFilePolicy(adm: PolicyReader | null, fileId: string): Promise<OpenPolicy> {
  try { return await projectPolicy(adm, fileId); } catch { return RECORDED("unknown"); }
}
async function projectPolicy(adm: PolicyReader | null, fileId: string): Promise<OpenPolicy> {
  if (!adm) return RECORDED("unknown");
  const none = async (table: string, col: string, extra?: boolean) => { const r = await rows(extra ? (adm.from(table).select("id").eq(col, fileId) as unknown as { is: (c: string, v: null) => PromiseLike<Rows> }).is("reopened_at", null) : adm.from(table).select("id").eq(col, fileId)); return r === null ? null : r.length === 0; };
  const checks = await Promise.all([none("proj_completions", "file_id", true), none("proj_trk_file_links", "file_id"), none("proj_trk_inputs", "received_file_id"), none("proj_trk_input_events", "file_id"), none("proj_dp_items", "image_file_id"), none("proj_task_output_versions", "snapshot_file_id")]);
  if (checks.some((c) => c === null)) return RECORDED("unknown");
  if (checks.some((c) => c === false)) return RECORDED("formal");
  const used = await rows(adm.from("proj_task_output_versions").select("id, snapshot_file_id").eq("file_id", fileId));
  if (used === null) return RECORDED("unknown");
  // Each submission that used this file as its source must hold a formal snapshot of its own: a snapshot file, or exactly ONE VERIFIED Protected copy. Otherwise the recorded revision of this file IS the formal record.
  // The copies are read as a bounded set (one request per POLICY_CHUNK submissions, not one per submission). A missing, duplicated, unverified, withdrawn, changed or unreadable copy, or a result that may have been cut short, never makes the source eligible.
  if (used.length >= POLICY_ROW_CAP) return RECORDED("unknown");
  const pending = [...new Set((used as { id: string; snapshot_file_id: string | null }[]).filter((v) => !v.snapshot_file_id).map((v) => v.id))];
  for (let i = 0; i < pending.length; i += POLICY_CHUNK) {
    const chunk = pending.slice(i, i + POLICY_CHUNK);
    const c = await rows(adm.from("proj_output_protected_copies").select("version_id, state").in("version_id", chunk));
    if (c === null || c.length >= POLICY_ROW_CAP) return RECORDED("unknown");
    const byVersion = new Map<string, string[]>();
    for (const x of c as { version_id?: string; state?: string }[]) if (x && typeof x.version_id === "string") byVersion.set(x.version_id, [...(byVersion.get(x.version_id) ?? []), String(x.state)]);
    for (const id of chunk) { const st = byVersion.get(id); if (!st || st.length !== 1 || st[0] !== "verified") return RECORDED("formal"); }
  }
  return { use: "latest", why: "ordinary" };
}
