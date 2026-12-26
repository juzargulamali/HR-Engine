import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudFilePort } from "./types";
import { MSG, type AccessGroup, type PrivateLibrary } from "./private-store";

type LibraryRow = { tenant_ref?: string; site_ref?: string; drive_ref?: string; root_item_id?: string };
type RpcClient = Pick<SupabaseClient, "rpc">;
/** The approved library of one company and group, or null (missing, retired, malformed) / throws (unreadable). */
async function approvedLibrary(admin: RpcClient, companyId: string, group: AccessGroup): Promise<LibraryRow | null> {
  const r = await admin.rpc("file_private_library_get", { p_company: companyId, p_group: group });
  if (r.error) throw new Error("library unreadable");
  const row = ((r.data ?? []) as LibraryRow[])[0];
  return row && row.tenant_ref && row.site_ref && row.drive_ref && row.root_item_id ? row : null;
}
/**
 * THE ONE SOURCE OF TRUTH for "where may this company's files of this kind go": the owner-approved row, checked against the registered tenant, before any port exists. The app runtime and the
 * owner-operated migration both call this; only the way a port is made differs (Microsoft, the local simulation, or the migration's simulated drives).
 */
export async function resolveApprovedLibrary(admin: RpcClient, app: { tenantId: string }, group: AccessGroup, companyId: string, portFor: (lib: PrivateLibrary) => { port: CloudFilePort; rootItemId?: string }):
  Promise<{ ok: true; lib: PrivateLibrary; port: CloudFilePort } | { ok: false; message: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(companyId)) return { ok: false, message: MSG.notReady(group) };
  let row: LibraryRow | null;
  try { row = await approvedLibrary(admin, companyId, group); } catch { return { ok: false, message: MSG.unavailable }; }
  // missing, retired or approved for another tenant than the registered app: refused BEFORE any Microsoft call, and never replaced by another company's library
  if (!row || row.tenant_ref !== app.tenantId) return { ok: false, message: MSG.notReady(group) };
  const lib: PrivateLibrary = { group, tenantRef: row.tenant_ref!, siteRef: row.site_ref!, driveId: row.drive_ref!, rootItemId: row.root_item_id! };
  let made: { port: CloudFilePort; rootItemId?: string };
  try { made = portFor(lib); } catch { return { ok: false, message: MSG.notReady(group) }; }          // no port for the approved drive: refused, nothing contacted
  return { ok: true, lib: made.rootItemId ? { ...lib, rootItemId: made.rootItemId } : lib, port: made.port };
}

