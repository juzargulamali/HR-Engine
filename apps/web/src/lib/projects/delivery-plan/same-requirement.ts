// "Same requirement" (Round 2, PROJ-01 / PROJ-05): which request lines could a hardware plan line be the same requirement as?
// Pure and deterministic so it can be tested without a database. The database (proj_dp_declare_same) re-checks every rule when the person confirms.

export interface PlanLineRef { id: string; inv_item_id: string | null; request_line_id: string | null; section: string; qty: number | null; removed_at: string | null; version?: number }
export interface RequestLineRow { id: string; item_id: string; qty: number; status: string; request_code: string | null; request_status: string; source: string | null; request_id?: string | null; note?: string | null; sort_order?: number | null; created_at?: string | null }
/** What the person is looking at when they confirm. The database compares every part again under its locks and changes nothing if any of it has moved. */
export interface SameReviewed { planVersion: number | null; planQty: number | null; link: string | null; requestQty: number; ownQty: number | null }
export interface SameCandidate { requestLineId: string; label: string; qty: number; requestStatus: string; booked: boolean; fromHandover: boolean; reviewed: SameReviewed }

/** A plan line is offered a choice only when a different open request line of the same stock item exists that no other plan line owns. Independent requirements stay separate by default. */
export function sameCandidates(plan: PlanLineRef[], requestLines: RequestLineRow[]): Record<string, SameCandidate[]> {
  const owned = new Set(plan.filter((p) => !p.removed_at && p.request_line_id).map((p) => p.request_line_id as string));
  const byId = new Map(requestLines.map((r) => [r.id, r]));
  // Position of a line inside its own request (by its order, then when it was added): two otherwise identical lines of one request stay distinguishable.
  const position = new Map<string, number>();
  const groups = new Map<string, RequestLineRow[]>();
  for (const r of requestLines) groups.set(r.request_id ?? r.request_code ?? "-", [...(groups.get(r.request_id ?? r.request_code ?? "-") ?? []), r]);
  for (const g of groups.values()) [...g].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""))).forEach((r, i) => position.set(r.id, i + 1));
  const out: Record<string, SameCandidate[]> = {};
  for (const l of plan) {
    if (l.removed_at || l.section !== "hardware" || !l.inv_item_id) continue;
    const found = requestLines
      .filter((r) => r.item_id === l.inv_item_id && r.status === "open" && r.request_status !== "cancelled" && r.id !== l.request_line_id && !owned.has(r.id))
      .map((r) => ({
        requestLineId: r.id,
        label: [
          `${r.source === "sales_handover" ? "From the Sales handover" : "Equipment request"}${r.request_code ? `, ${r.request_code}` : ""}`,
          position.get(r.id) ? `line ${position.get(r.id)}` : "",
          r.note?.trim() ? `"${r.note.trim().slice(0, 40)}"` : "",
          r.created_at ? `added ${new Date(r.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : "",
        ].filter(Boolean).join(", "),
        qty: Number(r.qty),
        requestStatus: r.request_status,
        booked: r.request_status !== "draft",
        fromHandover: r.source === "sales_handover",
        reviewed: { planVersion: l.version ?? null, planQty: l.qty, link: l.request_line_id, requestQty: Number(r.qty), ownQty: l.request_line_id ? (byId.has(l.request_line_id) ? Number(byId.get(l.request_line_id)!.qty) : null) : null },
      }));
    if (found.length > 0) out[l.id] = found;
  }
  return out;
}

/** What confirming would do, in plain words, for the confirmation step. */
export function sameEffect(line: { qty: number | null; hasOwnRequestLine: boolean }, c: SameCandidate): { resultQty: number; text: string; blocked: string | null } {
  const resultQty = line.qty ?? c.qty;
  const differs = line.qty !== null && line.qty !== c.qty;
  const blocked = c.booked && differs ? `The warehouse already has that request at ${c.qty}. Change the quantity on the Equipment tab, or make the plan match, then try again.` : null;
  const parts = [
    `They become one requirement of ${resultQty}.`,
    differs ? `The request line changes from ${c.qty} to ${resultQty}.` : "No quantity changes.",
    line.hasOwnRequestLine ? "The plan line's own request line is cancelled and kept in the history; nothing is deleted." : "",
  ].filter(Boolean);
  return { resultQty, text: parts.join(" "), blocked };
}
