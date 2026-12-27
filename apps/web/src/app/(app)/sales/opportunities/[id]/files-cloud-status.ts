import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { loadFileRequests } from "@/lib/crm/file-requests-data";
import type { CloudState } from "@/lib/crm/working-file-status";
import type { OppView } from "./view";

// The recorded status of each Microsoft file beside it (what the last check saw), read from the DATABASE only: this page never calls Microsoft. A failed read is said, never shown as current or empty.
export type FilesCloudStatus = { states: Map<string, CloudState>; statesFailed: boolean; /** file id -> "received" when a Received row holds it (Add latest file exists there), "other" when a row that is not Received holds it */ linked: Map<string, "received" | "other">; linksFailed: boolean };
export const EMPTY_STATUS: FilesCloudStatus = { states: new Map(), statesFailed: false, linked: new Map(), linksFailed: false };

/** The database's recorded state of each Microsoft file of the enquiry (one rpc per request, shared by the checklist and the Files panel). A failed read is `failed`, never empty. Reads the database only. */
export const loadCloudStates = cache(async (opportunityId: string): Promise<{ rows: { file_id: string; state: string }[]; failed: boolean }> => {
  try {
    const db = (await createClient()) as unknown as { rpc: (f: string, a: object) => PromiseLike<{ data: unknown; error: unknown }> };
    const r = await db.rpc("crm_file_cloud_states", { p_opportunity: opportunityId });
    if (r.error || !Array.isArray(r.data)) return { rows: [], failed: true };
    return { rows: (r.data as { file_id: string; state: string }[]).filter((c) => c && typeof c.file_id === "string" && typeof c.state === "string"), failed: false };
  } catch { return { rows: [], failed: true }; }
});

export async function loadFilesCloudStatus(view: Pick<OppView, "detail" | "opp">): Promise<FilesCloudStatus> {
  if (!view.detail.files.some((f) => f.kind === "cloud")) return EMPTY_STATUS;
  const out: FilesCloudStatus = { states: new Map(), statesFailed: false, linked: new Map(), linksFailed: false };
  const st = await loadCloudStates(view.opp.id);
  if (st.failed) out.statesFailed = true;
  else out.states = new Map(st.rows.map((c) => [c.file_id, (["current", "changed", "missing"].includes(c.state) ? c.state : "unknown") as CloudState]));
  const reqs = await loadFileRequests(view.opp.id);
  if (reqs.kind === "ok") { for (const x of reqs.requests) if (x.fileId && out.linked.get(x.fileId) !== "received") out.linked.set(x.fileId, x.state === "received" ? "received" : "other"); } else out.linksFailed = true;
  return out;
}
