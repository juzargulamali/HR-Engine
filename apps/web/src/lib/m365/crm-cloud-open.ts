import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient } from "./context";
import { getRuntime } from "./runtime";
import { openRecordedRevision } from "./boundOpen";
import { isUnderRoot, verifyWorkspaceRoot } from "./service";

// App-mediated open of ONE cleared Microsoft input of a Sales to Projects handover. The database has ALREADY decided (proj_handover_input_access: viewer role, not withdrawn, exact item +
// revision still cleared, Microsoft on for the company, caller a listed person); this adds the live check that the item in Microsoft is still that exact revision and still inside the
// Sales working area, then asks Microsoft for a short-lived address for THAT revision only. The address is returned once to the caller: never stored, never logged, never put in an error.
export type ClearedCloudAccess = { name: string | null; drive_ref: string; item_id: string; revision: string };
export const CHANGED_AFTER_CLEARANCE = "This file was changed in Microsoft after Sales cleared it, so it cannot be opened. Ask Sales to clear the current version.";

export async function openClearedCloudInput(client: SupabaseClient, inputId: string, a: ClearedCloudAccess & { tenant_ref?: string | null; site_ref?: string | null }): Promise<{ url: string | null; error: string | null }> {
  const adm = adminClient();
  if (!adm) return { url: null, error: "The trusted server connection is not configured." };
  const retry = { url: null, error: "The file could not be opened. Nothing was changed. Try again." };
  // The project-side reader cannot read the enquiry row itself: everything below is looked up with the trusted connection, only AFTER the database has authorised this exact input. All of it is DATABASE reads:
  // nothing reaches Microsoft until the record, its workspace and the approved configuration agree.
  const link = await adm.from("crm_handover_inputs").select("opportunity_id, company_id, file_id").eq("id", inputId).maybeSingle();
  const row = link.data as { opportunity_id: string; company_id: string; file_id: string } | null;
  if (link.error || !row) return retry;
  const fileRow = await adm.from("crm_files").select("cloud_workspace_id").eq("id", row.file_id).maybeSingle();
  const wsId = (fileRow.data as { cloud_workspace_id: string | null } | null)?.cloud_workspace_id;
  if (fileRow.error || !wsId) return retry;
  const wsRow = await adm.from("file_workspaces").select("id, root_item_id, drive_ref, tenant_ref, site_ref, path_key, scope_kind, scope_id").eq("id", wsId).maybeSingle();
  const w = wsRow.data as { id: string; root_item_id: string; drive_ref: string; tenant_ref: string; site_ref: string; path_key: string; scope_kind: string; scope_id: string } | null;
  if (wsRow.error || !w) return retry;
  // the ORIGINAL RECORD BINDING: the file belongs to the workspace of THIS enquiry, and the access answer names that workspace's library, site and tenant
  if (w.scope_kind !== "enquiry" || w.scope_id !== row.opportunity_id || a.drive_ref !== w.drive_ref || (a.tenant_ref != null && a.tenant_ref !== w.tenant_ref) || (a.site_ref != null && a.site_ref !== w.site_ref)) return { url: null, error: "This file is not recorded against the enquiry it was cleared from, so it was not opened." };
  const { data: au } = await client.auth.getUser();
  const rt = await getRuntime({ db: client, admin: adm, companyId: row.company_id, scope: { kind: "enquiry", id: row.opportunity_id }, actorId: au.user?.id ?? "" });
  if ("off" in rt) return { url: null, error: rt.reason };
  if (a.drive_ref !== rt.deps.driveId) return { url: null, error: "This file is not in the configured Microsoft library, so it was not opened." };
  if (rt.refs) {
    if (w.tenant_ref !== rt.refs.tenant || w.site_ref !== rt.refs.site) return { url: null, error: "This file is in a different Microsoft site than the configured one, so it was not opened." };
    const ok = await client.rpc("file_integration_config_ok", { p_kind: "enquiry", p_scope: row.opportunity_id, p_tenant: rt.refs.tenant, p_site: rt.refs.site, p_drive: rt.refs.drive, p_working_root: rt.refs.workingRoot, p_protected_root: rt.refs.protectedRoot });
    if (ok.error) return { url: null, error: "The Microsoft configuration could not be checked just now. Nothing was opened. Try again." };
    if (ok.data !== true) return { url: null, error: "The configured Microsoft site, library or folders are not the ones the owner approved, so the file was not opened. Ask the owner." };
  }
  const ws = { id: w.id, driveRef: w.drive_ref, rootItemId: w.root_item_id, pathKey: w.path_key };
  const o2 = await openRecordedRevision(rt.deps.port, rt.deps.driveId, { itemId: a.item_id, revision: a.revision }, async (it) => {
    const moved = await verifyWorkspaceRoot(rt.deps, ws); if (moved) return moved;             // the enquiry's folder is still inside Working, where it was prepared
    return (await isUnderRoot(rt.deps, it, ws.rootItemId)) ? null : "This file is no longer in the enquiry's Sales working folder, so it cannot be opened.";   // and the file is still in THIS enquiry's folder
  });
  if (!o2.ok) return { url: null, error: o2.state === "changed" ? CHANGED_AFTER_CLEARANCE : o2.message };
  return { url: o2.address, error: null };
}
