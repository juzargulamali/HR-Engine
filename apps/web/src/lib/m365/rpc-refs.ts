import type { SupabaseClient } from "@supabase/supabase-js";
import { RefConflict, type RefRow, type RefStore } from "./private-store";

// The reference store over the service-role functions of row 102. Kept apart from private-runtime.ts (which is server-only) so the owner-operated migration tool can use the SAME code.
export function createRpcRefStore(admin: SupabaseClient): RefStore {
  return {
    async register(a) {
      const r = await admin.rpc("file_private_ref_register", { p_actor: a.actor, p_company: a.company, p_family: a.family, p_record: a.record, p_slot: a.slot, p_purpose: a.purpose, p_tenant: a.lib.tenantRef, p_site: a.lib.siteRef, p_drive: a.lib.driveId, p_root: a.lib.rootItemId, p_item: a.itemId, p_version: a.versionId, p_size: a.size, p_sha256: a.sha256, p_mime: a.mime, p_opaque: a.opaque, p_submission: a.submission, p_legacy_source: a.legacySource ?? null, p_replace: a.replace, p_destination: a.destination ?? null });
      if (r.error?.code === "23505") throw new RefConflict(r.error.message);
      if (r.error || typeof r.data !== "string") throw new Error("reference not recorded");
      return r.data;
    },
    async current(family, record, slot) {
      const r = await admin.rpc("file_private_ref_current", { p_family: family, p_record: record, p_slot: slot });
      if (r.error) throw new Error("reference unreadable");
      const rows = (r.data ?? []) as RefRow[];
      return rows[0] ?? null;
    },
    async bySource(legacyKey) {
      const r = await admin.rpc("file_private_ref_by_source", { p_source: legacyKey });
      if (r.error) throw new Error("reference unreadable");
      return (((r.data ?? []) as RefRow[])[0]) ?? null;
    },
    async remove(actor, refId) { const r = await admin.rpc("file_private_ref_remove", { p_actor: actor, p_ref: refId }); if (r.error) throw new Error("reference not removed"); return r.data === true; },
  };
}
