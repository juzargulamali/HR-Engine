// D1: the three-company by three-group setup, checked READ-ONLY before the one global storage switch is ever turned on. For every company and every access group (People & HR, private commercial, shared)
// it asks the database for the owner-approved destination and says, per cell, whether it is ready. The switch is one switch for everything, so ONE missing, retired, wrong-tenant, shared or unreadable cell
// makes the answer "not ready" for all of it: nothing is guessed, defaulted or borrowed from another company. It changes nothing and contacts no Microsoft service.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccessGroup } from "./private-store";
import { readStorageMode, type StorageMode } from "./storage-mode";

export const GROUPS: readonly AccessGroup[] = ["hr", "commercial", "shared"];
export const EXPECTED_COMPANIES = 3;
export type CellState = "ready" | "missing" | "wrong_tenant" | "shared_destination" | "unreadable";
export type Cell = { companyId: string; group: AccessGroup; state: CellState; effective: "not_checked" | "verified" | "failed" };
/** `configuredReady`: every one of the nine cells is mapped to its own approved destination. `effective`: the optional live probe showed the app can actually reach each of them. The switch needs BOTH. */
export type Matrix = { cells: Cell[]; mode: StorageMode; configuredReady: boolean; effective: "not_checked" | "verified" | "failed"; readyToSwitch: boolean; blockers: string[] };
type Row = { tenant_ref?: string; site_ref?: string; drive_ref?: string; root_item_id?: string };
export type Company = { id: string; name: string };
/** Optional read-only probe of ONE configured destination (for example: can the app read the library root). It must not write. Anything but `true` (including a throw) is a failure. */
export type Probe = (c: { companyId: string; group: AccessGroup }) => Promise<boolean>;

/** The companies the switch covers are NOT taken from the caller: they are the active, not-deleted companies in the database, and there must be exactly three. `supplied` (what the owner believes) is only compared with that list. */
async function authoritativeCompanies(admin: Pick<SupabaseClient, "from">): Promise<{ list: Company[]; problem: string | null }> {
  try {
    const r = await admin.from("companies").select("id, legal_name").eq("is_active", true).is("deleted_at", null).order("legal_name");
    if (r.error) return { list: [], problem: "The list of companies could not be read" };
    const rows = (r.data ?? []) as { id: string; legal_name: string | null }[];
    const ids = new Set(rows.map((x) => x.id));
    if (ids.size !== rows.length) return { list: [], problem: "A company appears twice in the list of companies" };
    if (rows.length !== EXPECTED_COMPANIES) return { list: rows.map((x) => ({ id: x.id, name: x.legal_name ?? "A company" })), problem: `Exactly ${EXPECTED_COMPANIES} active companies are expected, found ${rows.length}` };
    return { list: rows.map((x) => ({ id: x.id, name: x.legal_name ?? "A company" })), problem: null };
  } catch { return { list: [], problem: "The list of companies could not be read" }; }
}

export async function setupMatrix(admin: Pick<SupabaseClient, "rpc" | "from">, app: { tenantId: string }, supplied?: Company[], probe?: Probe): Promise<Matrix> {
  const auth = await authoritativeCompanies(admin);
  const companies = auth.list; const blockers: string[] = [];
  const label = (g: AccessGroup) => (g === "hr" ? "People & HR" : g === "commercial" ? "private commercial" : "shared");
  if (auth.problem) blockers.push(auth.problem);
  if (supplied) {
    const given = supplied.map((c) => c.id);
    if (new Set(given).size !== given.length) blockers.push("A company was listed twice");
    const have = new Set(companies.map((c) => c.id));
    for (const c of companies) if (!given.includes(c.id)) blockers.push(`${c.name} was left out of the list`);
    for (const id of new Set(given)) if (!have.has(id)) blockers.push("A listed company is not an active company (it may be retired or unknown)");
  }
  const cells: Cell[] = []; const seen = new Map<string, string>();
  for (const c of companies) for (const g of GROUPS) {
    let state: CellState;
    try {
      const r = await admin.rpc("file_private_library_get", { p_company: c.id, p_group: g });
      if (r.error) state = "unreadable";
      else {
        const row = ((r.data ?? []) as Row[])[0];
        if (!row || !row.tenant_ref || !row.site_ref || !row.drive_ref || !row.root_item_id) state = "missing";      // never set, omitted, or retired: a retired destination is not returned
        else if (row.tenant_ref !== app.tenantId) state = "wrong_tenant";
        else {
          const where = `${row.drive_ref}|${row.root_item_id}`; const other = seen.get(where);
          if (other && other !== `${c.id}|${g}`) state = "shared_destination";     // two cells may never write into the same folder: the groups are separate, and so are the companies
          else { seen.set(where, `${c.id}|${g}`); state = "ready"; }
        }
      }
    } catch { state = "unreadable"; }
    let effective: Cell["effective"] = "not_checked";
    if (probe && state === "ready") { try { effective = (await probe({ companyId: c.id, group: g })) === true ? "verified" : "failed"; } catch { effective = "failed"; } }
    cells.push({ companyId: c.id, group: g, state, effective });
  }
  const mode = await readStorageMode(admin);
  const name = new Map(companies.map((c) => [c.id, c.name]));
  const WORDS: Record<Exclude<CellState, "ready">, string> = { missing: "has no approved destination (never set, left out or retired)", wrong_tenant: "is approved for a different Microsoft tenant", shared_destination: "uses the same folder as another company or group", unreadable: "could not be read" };
  for (const x of cells) if (x.state !== "ready") blockers.push(`${name.get(x.companyId) ?? "A company"}: ${label(x.group)} ${WORDS[x.state as Exclude<CellState, "ready">]}`);
  if (mode === "unreadable") blockers.push("The storage setting could not be read");
  if (companies.length === 0) blockers.push("No companies were found");
  const configuredReady = blockers.length === 0 && cells.length === EXPECTED_COMPANIES * GROUPS.length && cells.every((x) => x.state === "ready");
  const effective: Matrix["effective"] = !configuredReady || !probe ? "not_checked" : cells.every((x) => x.effective === "verified") ? "verified" : "failed";
  if (configuredReady && !probe) blockers.push("Access to each destination has not been checked yet (the mapping alone is not enough)");
  if (configuredReady && probe) for (const x of cells) if (x.effective !== "verified") blockers.push(`${name.get(x.companyId) ?? "A company"}: ${label(x.group)} could not be opened by the app`);
  return { cells, mode, configuredReady, effective, readyToSwitch: configuredReady && effective === "verified" && blockers.length === 0, blockers };
}
