-- READ-ONLY. Run in the SQL Editor of "Enginious HR Engine_V2" BEFORE Stage A (20270119000100_employee_private_fields_and_birthdays.sql) and again BEFORE Stage C (20270119000300_employee_private_columns_restrict.sql), the gated one (owner-run; Claude never runs SQL against the hosted database).
-- It changes nothing. It returns ONE table (check | item | result | detail): where the three private employee columns stand today and what the migration will find.
--   expected BEFORE the migration: "table-wide SELECT held by signed-in users" = YES (this is the exposure), the new functions are MISSING.
--   expected AFTER it: run privbd_20_verify_readonly.sql instead.
--   BEFORE STAGE C the last-but-one row must say "none": a column added to employees since the reviewed list would start private (unreadable) and Stage C would not grant it; review it, do not grant blindly.
select 1 as grp, 'employees SELECT held table-wide by signed-in users' as chk, 'employees' as item,
       case when has_table_privilege('authenticated', 'public.employees', 'select') then 'YES (exposure present)' else 'no' end as result, '' as detail
union all
select 2, 'column readable by signed-in users', c.column_name,
       case when has_column_privilege('authenticated', 'public.employees', c.column_name, 'select') then 'READABLE' else 'not readable' end, ''
from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'employees' and c.column_name in ('personal_email', 'phone', 'date_of_birth')
union all
select 3, 'migration objects', f.name, case when exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = f.name) then 'present' else 'MISSING' end, ''
from (values ('employee_private_fields'), ('birthdays_today'), ('birthdays_upcoming'), ('_birthdays_today_for'), ('_birthdays_upcoming_for'), ('_birthday_falls_on'), ('_birthday_viewer_ok'), ('country_timezone')) as f(name)
union all
select 4, 'employees columns NOT in the Stage C reviewed list (other than the three)', 'unlisted columns',
       coalesce(nullif(string_agg(column_name, ', '), ''), 'none'), 'must be none before Stage C'
from information_schema.columns where table_schema = 'public' and table_name = 'employees'
  and column_name not in ('personal_email', 'phone', 'date_of_birth', 'employment_start_date' /* row 109: restricted on purpose */, 'id', 'user_id', 'employee_number', 'company_id', 'country_code', 'department_id', 'manager_id', 'first_name', 'last_name', 'nationality', 'gender', 'hire_date',
      'termination_date', 'employment_status', 'employment_type', 'job_title', 'cost_center', 'work_location', 'created_at', 'created_by', 'updated_at', 'updated_by', 'deleted_at', 'deleted_by', 'recognised_prior_service_years', 'is_first_ever_employment')
union all
select 5, 'rows', 'employees', (select count(*) from public.employees)::text, 'live and deleted'
order by 1, 2, 3;
