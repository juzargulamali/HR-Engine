-- WRITES (drops functions only; no table privilege, no policy, no row is touched). OWNER-RUN ROLLBACK OF STAGE A (20270119000100) ONLY. It is SAFE: it re-opens nothing.
--
-- REFUSES TO RUN while Stage C (20270119000300) is installed: without the checked reader nothing could read the three fields at all, and the web build that calls it would show "Could not load".
-- If Stage C is installed and you must go back, read privbd_91_emergency_reopen_stage_c.sql first (it RE-OPENS the exposure and is a labelled emergency, not a recovery).
-- Order: roll the web build back first; then run this file. To go forward again run migration 20270119000100 (idempotent), then deploy the web build.
begin;
do $$
begin
  if not has_column_privilege('authenticated', 'public.employees', 'date_of_birth', 'select') then
    raise exception 'Stage C is installed. Do not drop the checked reader. Read privbd_91_emergency_reopen_stage_c.sql.';
  end if;
end $$;
drop function if exists public.birthdays_upcoming();
drop function if exists public.birthdays_today();
drop function if exists public._birthdays_upcoming_for(uuid, timestamptz);
drop function if exists public._birthdays_today_for(uuid, timestamptz);
drop function if exists public._birthday_viewer_ok(uuid);
drop function if exists public._birthday_falls_on(date, date);
drop function if exists public.employee_private_fields(uuid);
commit;
