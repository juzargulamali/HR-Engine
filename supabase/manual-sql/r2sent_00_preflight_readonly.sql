-- READ-ONLY preflight for 20270122000400_payroll_sent_requires_approved. Changes nothing. 'information' rows are counts only.
-- Row 2 lists runs ALREADY marked sent while not approved (the migration does not change them; it only blocks new signed-in changes).
select 1 as row_no, 'check' as kind, 'payroll_export_runs has status and sent_at' as check_name, case when (select count(*) from information_schema.columns where table_schema='public' and table_name='payroll_export_runs' and column_name in ('status','sent_at'))=2 then 'OK' else 'MISSING: stop and ask' end as result
union all select 2, 'information', 'runs already marked sent although not approved (existing data, not changed)', (select count(*) from public.payroll_export_runs where sent_at is not null and status <> 'approved')::text
union all select 3, 'information', 'payroll runs (count)', (select count(*) from public.payroll_export_runs)::text
union all select 4, 'information', 'already installed? (trigger present)', case when exists (select 1 from pg_trigger where tgname='payroll_runs_sent_requires_approved' and not tgisinternal) then 'yes (re-apply is safe)' else 'not yet' end
order by 1;
