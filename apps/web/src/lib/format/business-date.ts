import { getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import { dateText } from "@/lib/projects/format";
import type { createClient } from "@/lib/supabase/server";

/** The day a stored moment fell on in `timeZone`, written as the app writes dates. The zone is applied BEFORE the date is taken. Date-only values go straight to dateText. */
export function momentDateText(moment: string | null | undefined, timeZone: string): string {
  if (!moment) return "—";
  const at = new Date(moment);
  return Number.isNaN(at.getTime()) ? "—" : dateText(getBusinessDateString(timeZone, at));
}

/** The signed-in person's business time zone: their employee record's country, else the app's default zone. */
export async function viewerTimeZone(supabase: Awaited<ReturnType<typeof createClient>>, employeeId: string | null): Promise<string> {
  if (!employeeId) return resolveCountryTimeZone(undefined);
  const { data } = await supabase.from("employees").select("country_code").eq("id", employeeId).maybeSingle();
  return resolveCountryTimeZone(data?.country_code);
}
