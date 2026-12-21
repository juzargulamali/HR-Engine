import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient } from "./context";
import { getRuntime } from "./runtime";
import { CloudError, type CloudItem } from "./types";
import { isUnderRoot } from "./service";

// App-mediated open of ONE cleared Microsoft input of a Sales to Projects handover. The database has ALREADY decided (proj_handover_input_access: viewer role, not withdrawn, exact item +
// revision still cleared, Microsoft on for the company, caller a listed person); this adds the live check that the item in Microsoft is still that exact revision and still inside the
// Sales working area, then asks Microsoft for a short-lived address for THAT revision only. The address is returned once to the caller: never stored, never logged, never put in an error.
export type ClearedCloudAccess = { name: string | null; drive_ref: string; item_id: string; revision: string };
export const CHANGED_AFTER_CLEARANCE = "This file was changed in Microsoft after Sales cleared it, so it cannot be opened. Ask Sales to clear the current version.";

export async function openClearedCloudInput(client: SupabaseClient, inputId: string, a: ClearedCloudAccess): Promise<{ url: string | null; error: string | null }> {
  const adm = adminClient();
  if (!adm) return { url: null, error: "The trusted server connection is not configured." };
  // The project-side reader cannot read the enquiry row itself: it is looked up with the trusted connection, only AFTER the database has authorised this exact input.
  const link = await adm.from("crm_handover_inputs").select("opportunity_id, company_id").eq("id", inputId).maybeSingle();
  const row = link.data as { opportunity_id: string; company_id: string } | null;
  if (link.error || !row) return { url: null, error: "The file could not be opened. Nothing was changed. Try again." };
  const { data: au } = await client.auth.getUser();
  const rt = await getRuntime({ db: client, admin: adm, companyId: row.company_id, scope: { kind: "enquiry", id: row.opportunity_id }, actorId: au.user?.id ?? "" });
  if ("off" in rt) return { url: null, error: rt.reason };
  if (a.drive_ref !== rt.deps.driveId) return { url: null, error: "This file is not in the configured Microsoft library, so it was not opened." };
  try {
    const item: CloudItem | null = await rt.deps.port.getItem(a.item_id);
    if (!item || item.isFolder || item.isShortcut || item.driveId !== rt.deps.driveId || !(await isUnderRoot(rt.deps, item, rt.deps.rootFolderId))) return { url: null, error: "This file is no longer in the Sales working folder, so it cannot be opened." };
    if (!item.versionId || item.versionId !== a.revision) return { url: null, error: CHANGED_AFTER_CLEARANCE };
    const d = await rt.deps.port.downloadAddress(item.id, a.revision);
    return { url: d.address, error: null };
  } catch (e) { return { url: null, error: `The file could not be opened (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was changed. Try again.` }; }
}
