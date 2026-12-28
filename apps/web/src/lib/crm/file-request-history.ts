import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";

// Which file was on a checklist row, who linked, replaced or took it off and when (migration 20270126001900). Recorded from that migration on: nothing earlier is known.
// The same people who read the checklist read it (row security). A failed read is "failed", never an empty history.
export interface FileHistoryEntry { id: number; requestId: string; action: "linked" | "replaced" | "unlinked"; fileName: string | null; previousFileName: string | null; actorId: string | null; at: string }
export type FileHistoryResult = { kind: "ok"; entries: FileHistoryEntry[] } | { kind: "failed" };

export async function loadFileHistory(opportunityId: string, client?: SupabaseClient): Promise<FileHistoryResult> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const { data, error } = await db.from("crm_file_request_history").select("id, request_id, action, file_id, previous_file_id, actor_id, occurred_at").eq("opportunity_id", opportunityId).order("id");
    if (error) { console.error("[crm] file history read failed", error.message); return { kind: "failed" }; }
    const rows = (data ?? []) as Record<string, any>[];
    const ids = [...new Set(rows.flatMap((r) => [r.file_id, r.previous_file_id]).filter(Boolean) as string[])];
    const names = new Map<string, string>();
    if (ids.length) {
      // Deleted files are included: the history is about what was there. The files' own read rules still apply. The uploaded file's own name comes first: the label repeats the row's name.
      const f = await db.from("crm_files").select("id, label, original_name").in("id", ids);
      if (f.error) { console.error("[crm] file history names read failed", f.error.message); return { kind: "failed" }; }
      for (const x of (f.data ?? []) as { id: string; label: string | null; original_name: string | null }[]) names.set(x.id, x.original_name ?? x.label ?? "File");
    }
    const nameOf = (fileId: string | null) => (fileId ? names.get(fileId) ?? "a file you cannot see" : null);
    return { kind: "ok", entries: rows.map((r) => ({ id: Number(r.id), requestId: r.request_id, action: r.action, fileName: nameOf(r.file_id), previousFileName: nameOf(r.previous_file_id), actorId: r.actor_id, at: r.occurred_at })) };
  } catch (e) { console.error("[crm] file history read threw", e); return { kind: "failed" }; }
}
