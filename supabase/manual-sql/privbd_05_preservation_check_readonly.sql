-- READ-ONLY. Run BEFORE the migration and AGAIN after it (and after the rollback, if you ever run it). The two result tables must be identical: the migration changes privileges and adds functions, it never touches a row.
-- It prints COUNTS and a one-way fingerprint per column (md5 over the values in id order); it never prints a personal e-mail, phone number or date of birth.
select 'employees rows' as item, count(*)::text as value from public.employees
union all select 'rows with a personal e-mail', count(personal_email)::text from public.employees
union all select 'rows with a phone', count(phone)::text from public.employees
union all select 'rows with a date of birth', count(date_of_birth)::text from public.employees
union all select 'fingerprint personal_email', md5(coalesce(string_agg(coalesce(personal_email, '~'), '|' order by id), '')) from public.employees
union all select 'fingerprint phone', md5(coalesce(string_agg(coalesce(phone, '~'), '|' order by id), '')) from public.employees
union all select 'fingerprint date_of_birth', md5(coalesce(string_agg(coalesce(date_of_birth::text, '~'), '|' order by id), '')) from public.employees
union all select 'fingerprint all other employee columns', md5(coalesce(string_agg((to_jsonb(e) - 'personal_email' - 'phone' - 'date_of_birth')::text, '|' order by e.id), '')) from public.employees e
union all select 'audit_log rows', count(*)::text from public.audit_log
union all select 'user_roles rows (all, revoked included)', count(*)::text from public.user_roles
union all select 'profiles rows', count(*)::text from public.profiles
order by 1;
