import "server-only";
import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

// The document checklist of one enquiry (migration 20270124000600). A failed read is "failed", never an empty checklist.
export type FileRequestState = "awaiting_client" | "received" | "needs_revision" | "not_needed";
export interface FileRequest { id: string; label: string; kind: string; state: FileRequestState; ownerId: string | null; nextAction: string | null; fileId: string | null; fileGone: boolean; updatedAt: string; /** The version of what the row says; the database refuses a change or removal made from an older one. */ revision: number }
export type FileRequestsResult = { kind: "ok"; requests: FileRequest[] } | { kind: "failed" };

// One read per request: the checklist and the Files-and-links status of the SAME page both ask for it (React's per-request cache; an explicit client is never cached).
const loadOnce = cache((opportunityId: string) => loadFileRequestsUncached(opportunityId));
export async function loadFileRequests(opportunityId: string, client?: SupabaseClient): Promise<FileRequestsResult> { return client ? loadFileRequestsUncached(opportunityId, client) : loadOnce(opportunityId); }
async function loadFileRequestsUncached(opportunityId: string, client?: SupabaseClient): Promise<FileRequestsResult> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const { data, error } = await db.from("crm_file_requests").select("id, label, kind, state, owner_id, next_action, file_id, updated_at, revision").eq("opportunity_id", opportunityId).order("label");
    if (error) { console.error("[crm] file requests read failed", error.message); return { kind: "failed" }; }
    // A received item whose file was deleted or detached stops showing as received: the screen says the file is gone, and the row is Missing again.
    const ids = [...new Set((data ?? []).filter((r: Record<string, any>) => r.file_id).map((r: Record<string, any>) => r.file_id as string))];
    let live = new Set<string>();
    if (ids.length) {
      const f = await db.from("crm_files").select("id").in("id", ids).is("deleted_at", null);
      if (f.error) { console.error("[crm] file requests file check failed", f.error.message); return { kind: "failed" }; }
      live = new Set((f.data ?? []).map((x: { id: string }) => x.id));
    }
    return { kind: "ok", requests: (data ?? []).map((r: Record<string, any>) => {
      const gone = r.state === "received" && (!r.file_id || !live.has(r.file_id));
      return { id: r.id, label: r.label, kind: r.kind, state: (gone ? "awaiting_client" : r.state) as FileRequestState, ownerId: r.owner_id, nextAction: gone ? "The file was removed. Add it again." : r.next_action, fileId: gone ? null : r.file_id, fileGone: gone, updatedAt: r.updated_at, revision: Number(r.revision) };
    }) };
  } catch (e) { console.error("[crm] file requests read threw", e); return { kind: "failed" }; }
}
