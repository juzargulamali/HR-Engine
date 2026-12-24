"use client";

import { useState, useTransition } from "react";
import { confirmHolidayCalendar } from "@/lib/actions/policies";
import { Button } from "@/components/ui/button";

/** HR confirms that one country's public holiday calendar for one year is complete as it is listed. Says what the confirmation means before it is saved. */
export function ConfirmCalendarButton({ countryCode, countryName, year, holidayCount, again }: { countryCode: string; countryName: string; year: number; holidayCount: number; again: boolean }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        data-testid={`confirm-calendar-${countryCode}-${year}`}
        onClick={() => {
          const question = `Confirm the ${year} public holiday calendar for ${countryName}? You are confirming that the ${holidayCount} holiday${holidayCount === 1 ? "" : "s"} listed for ${year}, and the country's working week, are complete and correct. Leave requests for ${year} are counted from them. If a holiday is added or removed later, the calendar must be confirmed again.`;
          if (!window.confirm(question)) return;
          startTransition(async () => {
            const result = await confirmHolidayCalendar(countryCode, year);
            setError(result.error);
          });
        }}
      >
        {pending ? "Confirming…" : again ? `Confirm ${year} again` : `Confirm ${year} calendar`}
      </Button>
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}
