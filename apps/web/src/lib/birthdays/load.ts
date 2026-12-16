import type { SupabaseClient } from "@supabase/supabase-js";
import type { RoleGrant } from "@enginious-hr/domain";
import { logServerError } from "@/lib/log";
import { isExecutiveViewer, presentBirthdays, type BirthdayRow, type BirthdayToday } from "./today";

/**
 * One call to the database operation `birthdays_today()`: no argument, so the viewer, grants, membership and clock are all derived there. The page receives display names and
 * country labels only (no identifier, date, year, age or contact). A failed read returns { failed: true } and the page says "Could not load birthdays today" and omits the personal birthday greeting;
 * the rest of My Day is unaffected. The result is per request (no shared cache): it depends on who is asking.
 */
export async function loadBirthdayNotices(
  supabase: SupabaseClient,
  viewer: { grants: readonly RoleGrant[] },
): Promise<BirthdayToday & { failed: boolean }> {
  try {
    const { data, error } = await supabase.rpc("birthdays_today");
    if (error) throw error;
    return { ...presentBirthdays((data ?? []) as BirthdayRow[], isExecutiveViewer(viewer.grants)), failed: false };
  } catch (error) {
    logServerError({ route: "/", operation: "birthdays today" }, error);
    return { self: null, notices: [], failed: true };
  }
}
