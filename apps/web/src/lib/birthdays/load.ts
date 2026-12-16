import type { SupabaseClient } from "@supabase/supabase-js";
import type { RoleGrant } from "@enginious-hr/domain";
import { logServerError } from "@/lib/log";
import { selectBirthdayNotices, type BirthdayCandidate, type BirthdayNotice } from "./today";

/**
 * Reads the signed-in viewer's own employee row (their verified company and country) and the employee rows THEIR OWN access can already read, in one query, then keeps only today's
 * notices for their audience (see today.ts). Date of birth stays on the server: only {name, region label} leaves this function. It uses the viewer's own database session, so it
 * cannot widen anything: where the employees policy does not let a viewer read a colleague's row, that colleague is not offered.
 *
 * OPEN DELIVERY GAP (see docs/enginious-os/modules/birthdays-today.md): an ordinary employee can read only their own row and their reports', and a regional CEO/CTO only their company, so the
 * "everyone in my company and country" and "all regions" audiences cannot be fully served until the separate database function proposed there exists. Nothing here reads more than the viewer's policy allows.
 * A failed read returns { failed: true } and the page omits the notice; the rest of My Day is unaffected.
 */
export async function loadBirthdayNotices(
  supabase: SupabaseClient,
  viewer: { employeeId: string | null; grants: readonly RoleGrant[] },
  now: Date,
): Promise<{ notices: BirthdayNotice[]; failed: boolean }> {
  try {
    let companyId: string | null = null;
    let countryCode: string | null = null;
    if (viewer.employeeId) {
      const { data: me, error } = await supabase.from("employees").select("company_id, country_code").eq("id", viewer.employeeId).is("deleted_at", null).maybeSingle();
      if (error) throw error;
      companyId = me?.company_id ?? null;
      countryCode = me?.country_code ?? null;
    }
    const { data, error } = await supabase
      .from("employees")
      .select("id, first_name, last_name, date_of_birth, company_id, country_code, employment_status, deleted_at, termination_date")
      .is("deleted_at", null)
      .neq("employment_status", "terminated")
      .not("date_of_birth", "is", null);
    if (error) throw error;
    return { notices: selectBirthdayNotices({ employeeId: viewer.employeeId, companyId, countryCode, grants: viewer.grants }, (data ?? []) as BirthdayCandidate[], now), failed: false };
  } catch (error) {
    logServerError({ route: "/", operation: "birthdays today" }, error);
    return { notices: [], failed: true };
  }
}
