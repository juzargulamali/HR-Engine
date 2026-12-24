import type { RlsTestDatabase } from "./harness";

// HR Batch 1 round 2 (20270126000600, block C2): a country's public holiday calendar counts for a leave day count only once HR has confirmed
// it for the year. Suites that are not about that rule insert FICTIONAL holidays and then call this, which stands in for the HR Admin: it
// writes, as the database owner, the confirmation hr_confirm_leave_calendar would write for the calendar exactly as it stands now. The rule
// itself is tested with real people and the real function in hr_leave_advance_recheck.rls.test.ts. Does nothing on a schema from before
// the rule (suites that build an earlier database), and nothing for a year with no holiday (that year stays unconfirmed, as in life).

/** A fictional confirmer: never a person of any suite. */
export const FIXTURE_CALENDAR_CONFIRMER = "00000000-0000-0000-0000-0000000000fd";

export async function confirmFixtureCalendar(db: RlsTestDatabase, countryCode: string, year: number): Promise<void> {
  if (!/^[A-Z]{2}$/.test(countryCode) || !Number.isInteger(year)) throw new Error("confirmFixtureCalendar: country code and year");
  await db.seed(`
    do $$
    begin
      if to_regclass('public.leave_calendar_confirmations') is null then return; end if;
      update public.leave_calendar_confirmations set status = 'superseded', superseded_at = now()
        where country_code = '${countryCode}' and calendar_year = ${year} and status = 'current';
      insert into public.leave_calendar_confirmations (country_code, calendar_year, holiday_count, calendar_fingerprint, working_weekdays, week_start_day, note, confirmed_by)
        select c.code, ${year}, n.n, public.leave_calendar_fingerprint(c.code, ${year}), c.working_weekdays, c.week_start_day, 'Fixture: fictional calendar confirmed for a test', '${FIXTURE_CALENDAR_CONFIRMER}'
        from public.countries c
        cross join lateral (select count(*)::int as n from public.public_holidays h where h.country_code = c.code and extract(year from h.holiday_date)::int = ${year}) n
        where c.code = '${countryCode}' and n.n > 0;
    end $$;`);
}
