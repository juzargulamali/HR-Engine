import { Cake } from "lucide-react";
import type { BirthdayNotice } from "@/lib/birthdays/today";

/**
 * Compact "Birthdays today" notice on My Day. Display names only (and a region label for executives); no date of birth, year, age, contact or profile link.
 * Hidden when there is nobody; the viewer's own birthday is the personal greeting above, never repeated here.
 */
export function BirthdaysToday({ notices, failed = false }: { notices: readonly BirthdayNotice[]; failed?: boolean }) {
  if (failed) {
    return (
      <section aria-label="Birthdays today" data-testid="birthdays-today-failed" role="status" className="rounded-md border border-border bg-secondary/50 px-4 py-2 text-sm text-muted-foreground">
        Could not load birthdays today.
      </section>
    );
  }
  if (notices.length === 0) return null;
  return (
    <section aria-label="Birthdays today" data-testid="birthdays-today" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-secondary/50 px-4 py-2 text-sm">
      <span className="inline-flex items-center gap-1.5 font-medium"><Cake className="h-4 w-4" aria-hidden /> Birthdays today</span>
      <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0">
        {notices.map((n, i) => (
          <li key={`${i}-${n.name}`}>{n.name}{n.regionLabel ? <span className="text-muted-foreground"> ({n.regionLabel})</span> : null}</li>
        ))}
      </ul>
    </section>
  );
}
