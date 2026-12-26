import type { SupabaseClient } from "@supabase/supabase-js";
import { legacyWriteRefusal } from "./storage-mode";

// Not a server-action file: the sweep takes the trusted client and is never callable from a browser.
/**
 * Remove uploaded bytes that nothing refers to, and only those. Each path comes from crm_file_orphan_objects (written by the claim takeover or release that abandoned it); crm_file_orphan_check
 * is the ownership answer (no file row, live or removed, and no open upload intent); an unknown, registered or uncertain path is never touched. A failed check or removal leaves the record
 * pending for the next attempt (recoverable); the first removal is confirmed and then looked at once more after ten minutes for a late upload by the superseded attempt.
 */
export async function sweepOrphanObjects(adm: SupabaseClient, actor: string | null, opportunityId: string): Promise<number> {
  let removed = 0;
  try {
    if (await legacyWriteRefusal(adm)) return 0;   // Microsoft-only mode (row 102): no Supabase Storage delete; the records stay pending
    const pend = await adm.rpc("crm_file_orphan_pending", { p_actor: actor, p_opportunity: opportunityId });
    if (pend.error) return 0;
    for (const o of (pend.data ?? []) as { storage_path: string }[]) {
      const ok = await adm.rpc("crm_file_orphan_check", { p_actor: actor, p_opportunity: opportunityId, p_path: o.storage_path });
      if (ok.error || ok.data !== true) continue;
      const rm = await adm.storage.from("crm-files").remove([o.storage_path]);
      if (rm.error) continue;
      const done = await adm.rpc("crm_file_orphan_removed", { p_actor: actor, p_opportunity: opportunityId, p_path: o.storage_path });
      if (!done.error) removed++;
    }
  } catch { /* nothing was confirmed: the records stay pending */ }
  return removed;
}

