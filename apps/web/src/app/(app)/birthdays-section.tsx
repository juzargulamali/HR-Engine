import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { logServerError } from "@/lib/log";

function dayLabel(days: number): string {
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

/**
 * HR Admin/CEO/CTO-only dashboard box (gated by the caller via canViewHrAlerts, same as the Alerts tile): people whose birthday falls in the next 1 to 3 days, from the database
 * operation `birthdays_upcoming()`. The database decides who may be listed (HR Admin, CEO or CTO of the employee's company, the same rule the card always had: a country-scoped
 * executive gets nothing extra) and keeps the date of birth: the page receives a name, a country and "days until". Today's birthdays are NOT here (the "Birthdays today" notice and
 * the personal greeting carry them), so nobody is announced twice. Celebrants who are deleted, terminated, past their termination date or without a birth date are never returned.
 * Renders nothing at all when there's nothing upcoming, and says "Could not load" on a failed read (the rest of My Day is unaffected).
 */
export async function BirthdaysSection() {
  const supabase = await createClient();
  let upcoming: { employee_id: string; display_name: string; country_code: string; days_until: number }[] = [];
  try {
    const { data, error } = await supabase.rpc("birthdays_upcoming");
    if (error) throw error;
    upcoming = (data ?? []) as typeof upcoming;
  } catch (error) {
    logServerError({ route: "/", operation: "list upcoming birthdays" }, error);
    return (
      <Card data-testid="birthdays-upcoming-failed">
        <CardHeader>
          <CardTitle>Upcoming birthdays</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground" role="status">Could not load upcoming birthdays.</CardContent>
      </Card>
    );
  }
  if (upcoming.length === 0) return null;

  return (
    <Card data-testid="birthdays-upcoming">
      <CardHeader>
        <CardTitle>Upcoming birthdays</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {upcoming.map((e) => (
          <div key={`${e.employee_id}-${e.days_until}`} className="flex items-center justify-between gap-2 text-sm">
            <Link href={`/employees/${e.employee_id}`} className="hover:underline">
              {e.display_name}
            </Link>
            <Badge variant="secondary">{dayLabel(e.days_until)}</Badge>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
