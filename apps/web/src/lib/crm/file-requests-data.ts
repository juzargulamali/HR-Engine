import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

// The document checklist of one enquiry (migration 20270124000600). A failed read is "failed", never an empty checklist.
export type FileRequestState = "awaiting_client" | "received" | "needs_revision" | "not_needed";
export interface FileRequest { id: string; label: string; kind: string; state: FileRequestState; ownerId: string | null; nextAction: string | null; fileId: string | null; updatedAt: string }
export type FileRequestsResult = { kind: "ok"; requests: FileRequest[] } | { kind: "failed" };

export async function loadFileRequests(opportunityId: string, client?: SupabaseClient): Promise<FileRequestsResult> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const { data, error } = await db.from("crm_file_requests").select("id, label, kind, state, owner_id, next_action, file_id, updated_at").eq("opportunity_id", opportunityId).order("label");
    if (error) { console.error("[crm] file requests read failed", error.message); return { kind: "failed" }; }
    return { kind: "ok", requests: (data ?? []).map((r: Record<string, any>) => ({ id: r.id, label: r.label, kind: r.kind, state: r.state, ownerId: r.owner_id, nextAction: r.next_action, fileId: r.file_id, updatedAt: r.updated_at })) }; // eslint-disable-line @typescript-eslint/no-explicit-any
  } catch (e) { console.error("[crm] file requests read threw", e); return { kind: "failed" }; }
}
