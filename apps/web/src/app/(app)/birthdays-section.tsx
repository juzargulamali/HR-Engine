import Link from "next/link";
import { daysUntilNextBirthday, getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { logServerError } from "@/lib/log";

const WINDOW_DAYS = 3;

function dayLabel(days: number): string {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

/**
 * HR Admin/CEO/CTO-only dashboard box (gated by the caller via
 * canViewHrAlerts, same as the Alerts tile) — every employee with a
 * date_of_birth on file whose next birthday falls within the next
 * WINDOW_DAYS days, across every company that role covers (no explicit
 * company filter, same "RLS alone decides" convention as alerts/page.tsx).
 * Renders nothing at all when there's nothing upcoming, rather than an
 * empty-state card — unlike the dedicated Alerts page (which people
 * deliberately visit to check status), this sits on the home dashboard
 * every day, so it should stay out of the way on the common case.
 * Today's entries already shown by the "Birthdays today" notice (or by the viewer's own greeting) are left out here (`excludeTodayIds`), so nobody is announced twice;
 * the advance view (tomorrow and the days after) is unchanged.
 */
export async function BirthdaysSection({ excludeTodayIds = [] }: { excludeTodayIds?: readonly string[] } = {}) {
  const supabase = await createClient();
  const now = new Date();

  let employees: { id: string; first_name: string; last_name: string; date_of_birth: string | null; country_code: string }[] = [];
  try {
    const { data, error } = await supabase
      .from("employees")
      .select("id, first_name, last_name, date_of_birth, country_code")
      .is("deleted_at", null)
      .not("date_of_birth", "is", null);
    if (error) throw error;
    employees = data ?? [];
  } catch (error) {
    // Best-effort widget — a failure here should never take down the rest
    // of the dashboard around it, and there's nothing actionable to show
    // the viewer for "couldn't check birthdays," so this just quietly
    // omits itself rather than rendering an error card.
    logServerError({ route: "/", operation: "list upcoming birthdays" }, error);
    return null;
  }

  // Each employee's OWN business-local date — not one shared "today" across
  // every company/country this cross-company widget spans, which would
  // wrongly show "Today"/"Tomorrow" a day off for whichever countries
  // happen to be on the other side of a midnight boundary from the rest.
  const upcoming = employees
    .map((e) => ({ ...e, daysUntil: daysUntilNextBirthday(e.date_of_birth!, getBusinessDateString(resolveCountryTimeZone(e.country_code), now)) }))
    .filter((e) => e.daysUntil <= WINDOW_DAYS)
    .filter((e) => !(e.daysUntil === 0 && excludeTodayIds.includes(e.id)))
    .sort((a, b) => a.daysUntil - b.daysUntil);

  if (upcoming.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Upcoming birthdays</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {upcoming.map((e) => (
          <div key={e.id} className="flex items-center justify-between gap-2 text-sm">
            <Link href={`/employees/${e.id}`} className="hover:underline">
              {e.first_name} {e.last_name}
            </Link>
            <Badge variant={e.daysUntil === 0 ? "brand" : "secondary"}>{dayLabel(e.daysUntil)}</Badge>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
