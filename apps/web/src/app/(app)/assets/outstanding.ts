/** Pure helpers for the Assets screen: who holds what, who has left, and what has to come back. No reads here. */

export type OpenAssignment = { asset_id: string; employee_id: string; issued_date: string | null };
export type HolderRow = {
  id: string;
  first_name: string;
  last_name: string;
  employment_status: string | null;
  termination_date: string | null;
  deleted_at: string | null;
};
export type HolderState = "active" | "leaving" | "left" | "unknown";

/**
 * "left": removed, terminated/resigned status, or a termination date that has passed. "leaving": a termination date still ahead (the items
 * must come back before it). "unknown": the employee row could not be read (never shown as active).
 */
export function holderState(e: HolderRow | undefined, today: string): HolderState {
  if (!e) return "unknown";
  if (e.deleted_at) return "left";
  if (e.employment_status && !["active", "on_leave"].includes(e.employment_status)) return "left";
  if (e.termination_date) return e.termination_date <= today ? "left" : "leaving";
  return "active";
}

export type OutstandingGroup = {
  employeeId: string;
  name: string;
  state: HolderState;
  terminationDate: string | null;
  items: { assetId: string; tag: string; category: string; issuedDate: string | null }[];
};

/** Open assignments grouped by holder; people who have left (or are about to) first, then by name. Items without a readable asset keep a blank tag. */
export function groupOutstandingAssets(
  open: readonly OpenAssignment[],
  holders: ReadonlyMap<string, HolderRow>,
  assets: ReadonlyMap<string, { asset_tag: string; category: string }>,
  today: string,
): OutstandingGroup[] {
  const by = new Map<string, OutstandingGroup>();
  for (const a of open) {
    const e = holders.get(a.employee_id);
    const g = by.get(a.employee_id) ?? {
      employeeId: a.employee_id,
      name: e ? `${e.first_name} ${e.last_name}` : "Unnamed employee",
      state: holderState(e, today),
      terminationDate: e?.termination_date ?? null,
      items: [],
    };
    const asset = assets.get(a.asset_id);
    g.items.push({ assetId: a.asset_id, tag: asset?.asset_tag ?? "", category: asset?.category ?? "", issuedDate: a.issued_date });
    by.set(a.employee_id, g);
  }
  const rank = (s: HolderState) => (s === "left" ? 0 : s === "leaving" ? 1 : s === "unknown" ? 2 : 3);
  return [...by.values()].sort((x, y) => rank(x.state) - rank(y.state) || x.name.localeCompare(y.name, undefined, { sensitivity: "base" }));
}
