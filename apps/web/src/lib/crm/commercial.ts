import type { SupabaseClient } from "@supabase/supabase-js";
import type { CrmOpportunityRow } from "@/types/crm";

/**
 * Commercial privacy (migration 20270124000200). The six commercial columns of an enquiry are NOT readable from the table by any signed-in role: they come only from
 * the view `crm_opportunity_commercial`, which returns a row only for the current owner and the two designated authorities. Everything else about the enquiry stays
 * readable. A column added to `crm_opportunities` later must be added here AND have crm_apply_commercial_column_privileges() re-run, or reads fail loudly (safe default).
 */
export const OPPORTUNITY_READABLE_COLUMNS =
  "id, company_id, reference, title, brief, agency_org_id, client_org_id, source, owner_id, created_by, stage, stage_changed_at, stage_before_hold, stage_before_close, waiting_on, first_response_at, currency, event_start, event_end, install_start, location, technologies, scope, exclusions, risks, hold_reason, hold_review_date, lost_reason, closed_at, closed_by, availability_state, availability_by, availability_at, availability_notes, availability_requested_by, availability_requested_at, availability_covers, version, created_at, updated_at, event_edition_id, ops_flagged_at, ops_flagged_by, ops_decision_date, ops_dates_tentative, ops_dismantle_date, ops_teams, ops_to_confirm, ops_note";

export const COMMERCIAL_COLUMNS = ["value", "budget_note", "payment_terms", "evidence_type", "evidence_reference", "evidence_date"] as const;
export type CommercialFields = Pick<CrmOpportunityRow, (typeof COMMERCIAL_COLUMNS)[number]>;

const CHUNK = 150;

/** An enquiry row as read WITHOUT its commercial columns. */
export type OpportunityPublicRow = Omit<CrmOpportunityRow, (typeof COMMERCIAL_COLUMNS)[number] | "commercial_visible">;

/**
 * Adds the commercial fields the person may see. `commercial_visible` is true only when the database returned them; otherwise the fields are null and the screen must say
 * "Restricted", never "Value not set". Throws when the read fails: a failed read must not look like "restricted" or "empty".
 */
export async function withCommercial(supabase: SupabaseClient, rows: OpportunityPublicRow[]): Promise<CrmOpportunityRow[]> {
  const found = new Map<string, CommercialFields>();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const ids = rows.slice(i, i + CHUNK).map((r) => r.id);
    const res = await supabase.from("crm_opportunity_commercial").select(`id, ${COMMERCIAL_COLUMNS.join(", ")}`).in("id", ids);
    if (res.error) throw new Error(`commercial fields could not be read: ${res.error.message}`);
    for (const r of (res.data ?? []) as unknown as (CommercialFields & { id: string })[]) found.set(r.id, r);
  }
  return rows.map((r) => {
    const c = found.get(r.id);
    return { ...r, value: c?.value ?? null, budget_note: c?.budget_note ?? null, payment_terms: c?.payment_terms ?? null, evidence_type: c?.evidence_type ?? null,
             evidence_reference: c?.evidence_reference ?? null, evidence_date: c?.evidence_date ?? null, commercial_visible: !!c } as CrmOpportunityRow;
  });
}
