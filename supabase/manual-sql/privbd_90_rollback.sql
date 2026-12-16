-- WRITES (one table's SELECT privilege and the functions of migration 20270119000100; no row is touched). OWNER-RUN ROLLBACK of 20270119000100_employee_private_fields_and_birthdays.sql.
--
-- READ THIS FIRST: going back lets EVERY signed-in user whose row policy shows an employee row (HR Admin, System Administrator, Finance, CEO, CTO, the line manager and the employee) read the
-- personal e-mail, personal phone and date of birth with a direct data-API call again. It re-opens the exposure this change closed. It also removes the birthday notice operations: the web build that
-- calls them (employee profile, My Day) MUST be rolled back first or at the same time, otherwise the profile shows "Could not load" for the private fields and My Day omits the birthday notice.
-- It deletes no data. Safe to run twice. After it, privbd_05_preservation_check_readonly.sql must match your BEFORE snapshot, and privbd_20_verify_readonly.sql reports the protection as missing (that is how it tells you the old state is back).
--
-- RECOVERY (to protect again without losing anything): run migration 20270119000100 again; it is idempotent and re-applies the column privileges and the functions in one step.
-- ORDER: roll back the web build first; then run this file; to go forward again run the migration first, then deploy the web build.

begin;
grant select on table public.employees to anon, authenticated;
drop function if exists public.birthdays_upcoming();
drop function if exists public.birthdays_today();
drop function if exists public._birthdays_upcoming_for(uuid, timestamptz);
drop function if exists public._birthdays_today_for(uuid, timestamptz);
drop function if exists public._birthday_viewer_ok(uuid);
drop function if exists public._birthday_falls_on(date, date);
drop function if exists public.employee_private_fields(uuid);
commit;
