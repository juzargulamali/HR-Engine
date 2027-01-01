// D1: the three-company by three-group setup, checked READ-ONLY before the one global storage switch is ever turned on. For every company and every access group (People & HR, private commercial, shared)
// it asks the database for the owner-approved destination and says, per cell, whether it is ready. The switch is one switch for everything, so ONE missing, retired, wrong-tenant, shared or unreadable cell
// makes the answer "not ready" for all of it: nothing is guessed, defaulted or borrowed from another company. It changes nothing and contacts no Microsoft service.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccessGroup } from "./private-store";
import { readStorageMode, type StorageMode } from "./storage-mode";

export const GROUPS: readonly AccessGroup[] = ["hr", "commercial", "shared"];
export type CellState = "ready" | "missing" | "wrong_tenant" | "shared_destination" | "unreadable";
export type Cell = { companyId: string; group: AccessGroup; state: CellState };
export type Matrix = { cells: Cell[]; mode: StorageMode; readyToSwitch: boolean; blockers: string[] };
type Row = { tenant_ref?: string; site_ref?: string; drive_ref?: string; root_item_id?: string };

/** `companies` are the companies the owner says the switch covers (the three). The answer names the blockers in plain words; it never contains a site, library or item identifier. */
export async function setupMatrix(admin: Pick<SupabaseClient, "rpc">, app: { tenantId: string }, companies: { id: string; name: string }[]): Promise<Matrix> {
  const cells: Cell[] = []; const seen = new Map<string, string>();
  for (const c of companies) for (const g of GROUPS) {
    let state: CellState;
    try {
      const r = await admin.rpc("file_private_library_get", { p_company: c.id, p_group: g });
      if (r.error) state = "unreadable";
      else {
        const row = ((r.data ?? []) as Row[])[0];
        if (!row || !row.tenant_ref || !row.site_ref || !row.drive_ref || !row.root_item_id) state = "missing";
        else if (row.tenant_ref !== app.tenantId) state = "wrong_tenant";
        else {
          const where = `${row.drive_ref}|${row.root_item_id}`; const other = seen.get(where);
          if (other && other !== `${c.id}|${g}`) state = "shared_destination";     // two cells may never write into the same folder: the groups are separate, and so are the companies
          else { seen.set(where, `${c.id}|${g}`); state = "ready"; }
        }
      }
    } catch { state = "unreadable"; }
    cells.push({ companyId: c.id, group: g, state });
  }
  const mode = await readStorageMode(admin);
  const name = new Map(companies.map((c) => [c.id, c.name]));
  const label = (g: AccessGroup) => (g === "hr" ? "People & HR" : g === "commercial" ? "private commercial" : "shared");
  const WORDS: Record<Exclude<CellState, "ready">, string> = { missing: "has no approved destination", wrong_tenant: "is approved for a different Microsoft tenant", shared_destination: "uses the same folder as another company or group", unreadable: "could not be read" };
  const blockers = cells.filter((x) => x.state !== "ready").map((x) => `${name.get(x.companyId) ?? "A company"}: ${label(x.group)} ${WORDS[x.state as Exclude<CellState, "ready">]}`);
  if (mode === "unreadable") blockers.push("The storage setting could not be read");
  if (companies.length === 0) blockers.push("No companies were given");
  return { cells, mode, readyToSwitch: blockers.length === 0, blockers };
}
