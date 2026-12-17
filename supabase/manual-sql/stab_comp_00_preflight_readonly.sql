-- READ-ONLY preflight for 20270119000260 -> 20270120000100 (compensation_active_session). Changes nothing. Run before the migration.
-- Expect: row 1 'OK' (profiles columns present), row 2 = 3 policies on compensation_details, row 3 = number of pay rows (information).
select 1 as row_no, 'profiles table has is_active and account_status (the helper reads them)' as check_name,
       case when (select count(*) from information_schema.columns where table_schema='public' and table_name='profiles' and column_name in ('is_active','account_status'))=2 then 'OK' else 'MISSING: stop and ask' end as result
union all select 2, 'policies on compensation_details (expect 3: select, insert, update)', count(*)::text from pg_policies where schemaname='public' and tablename='compensation_details'
union all select 3, 'pay rows (information)', count(*)::text from public.compensation_details
union all select 4, 'already installed? (guard trigger present)', case when exists (select 1 from pg_trigger where tgname='compensation_details_active_session' and not tgisinternal) then 'yes (re-apply is safe)' else 'not yet' end
order by 1;
