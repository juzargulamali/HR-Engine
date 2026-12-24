import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { calendarStatusText, type CalendarYearStatus } from "@/lib/leave/calendarStatus";
import { ConfirmCalendarButton } from "./confirm-calendar-button";

/**
 * HR Batch 1 round 2 (Q10, LEAVE-16): for each country and year, whether HR has confirmed the calendar. `status` null = the read failed: said so, never shown as
 * confirmed and never as nothing to do. Staff see the same lines without the button and are told who can confirm.
 */
export function CalendarStatusCard({ status, countryName, fromYear }: { status: CalendarYearStatus[] | null; countryName: (code: string) => string; fromYear: number }) {
  const rows = (status ?? []).filter((s) => s.year >= fromYear);
  return (
    <Card data-testid="calendar-status">
      <CardHeader>
        <CardTitle>Calendar confirmed for leave</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          A year with some holidays entered is not treated as a complete calendar. Leave that is counted around public holidays (Recovery Leave everywhere; Annual Leave where
          working days are counted or holidays extend the leave) can be requested for a year only after an HR Admin who manages public holidays has confirmed that year&apos;s
          calendar. Adding or removing a holiday afterwards means confirming again.
        </p>
        {status === null ? (
          <p className="text-sm text-destructive" data-testid="calendar-status-failed">Could not load which calendars are confirmed. This does not mean they are confirmed. Reload the page to try again.</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No holidays are entered for this year or later, so there is nothing to confirm yet.</p>
        ) : (
          <ul className="space-y-2">
            {rows.map((s) => {
              const line = calendarStatusText(s);
              return (
                <li key={`${s.countryCode}-${s.year}`} className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-2 text-sm" data-testid={`calendar-status-${s.countryCode}-${s.year}`}>
                  <p className="min-w-0 flex-1">
                    <span className="font-medium">{countryName(s.countryCode)} {s.year}:</span>{" "}
                    <span className={line.tone === "warning" ? "text-warning" : undefined}>{line.text}</span>
                    {s.state !== "confirmed" && !s.mayConfirm ? <span className="text-muted-foreground"> An HR Admin who manages public holidays for this country can confirm it.</span> : null}
                  </p>
                  {s.state !== "confirmed" && s.mayConfirm && s.holidayCount > 0 ? (
                    <ConfirmCalendarButton countryCode={s.countryCode} countryName={countryName(s.countryCode)} year={s.year} holidayCount={s.holidayCount} again={s.state === "changed"} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
