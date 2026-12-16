-- EMERGENCY REVERSAL of Stage B2 (20270119000250). WRITES (one trigger and two functions; no row is touched).
-- IT RESTORES DIRECT DATE-OF-BIRTH EDITS: afterwards an employee can again change their own date of birth through the data API (the pre-decision behaviour), and an older build's form can again clear
-- a stored date. Use only if B2 itself misbehaves, with the owner's decision. Default recovery: re-apply 20270119000250 (idempotent). The web action needs employee_set_date_of_birth(): roll the web build
-- back first, or an HR birth-date edit shows an error until B2 is re-applied.
begin;
drop trigger if exists employees_dob_hr_only_guard on public.employees;
drop function if exists public.employees_dob_hr_only_guard();
drop function if exists public.employee_set_date_of_birth(uuid, date, date);
commit;
