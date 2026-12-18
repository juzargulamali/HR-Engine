-- READ-ONLY preflight for 20270122000100_money_and_assets_active_session.sql. Changes nothing. Run before the migration.
-- Needs #124 row 56 (20270120000100_compensation_active_session) INSTALLED first: row 1 must say OK. Row 2 must be 0 (duplicate open asset assignments stop the migration).
select 1 as row_no, 'check' as kind, '#124 row 56 installed (pay_session_active() exists)' as check_name,
       case when to_regprocedure('public.pay_session_active()') is not null then 'OK' else 'MISSING: install 20270120000100 first, then stop and ask' end as result
union all select 2, 'check', 'assets with more than one OPEN assignment (must be 0; otherwise return the extra assignment first)',
       case when (select count(*) from (select 1 from public.asset_assignments where returned_date is null group by asset_id having count(*) > 1) d) = 0 then 'OK' else 'FAIL: '||(select count(*) from (select 1 from public.asset_assignments where returned_date is null group by asset_id having count(*) > 1) d) end
union all select 3, 'check', 'profiles table has is_active and account_status (the helper reads them)',
       case when (select count(*) from information_schema.columns where table_schema='public' and table_name='profiles' and column_name in ('is_active','account_status'))=2 then 'OK' else 'MISSING: stop and ask' end
union all select 4, 'information', 'policies on the four asset tables (expect 4: assets_select, assets_write, asset_assignments_select, asset_assignments_write)', count(*)::text from pg_policies where schemaname='public' and tablename in ('assets','asset_assignments')
union all select 5, 'information', 'payroll runs / payroll lines / claims / approvals / asset assignments (row counts)',
       (select count(*) from public.payroll_export_runs)||' / '||(select count(*) from public.payroll_export_lines)||' / '||(select count(*) from public.reimbursement_claims)||' / '||(select count(*) from public.approvals)||' / '||(select count(*) from public.asset_assignments)
union all select 6, 'information', 'already installed? (payroll guard trigger present)', case when exists (select 1 from pg_trigger where tgname='payroll_runs_active_session' and not tgisinternal) then 'yes (re-apply is safe)' else 'not yet' end
order by 1;
