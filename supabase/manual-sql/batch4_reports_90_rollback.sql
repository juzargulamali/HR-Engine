-- RECOVERY for 20270126002300_hr_reports_and_payroll_statement_release.sql (row 111). CHANGES THE DATABASE. Only for backing the file out BEFORE anyone has used it.
-- Removes the reports and the statement release. It refuses, changing nothing, once it has been used; the way forward is then a new migration. Added columns and empty tables stay; no record is deleted.
-- Back out in the order 111, 110, 109, and remove the matching web build first.
begin;
do $$
begin
  if exists (select 1 from public.payroll_statement_releases) or exists (select 1 from public.report_download_log) then
    raise exception 'Row 111 cannot be backed out: something depends on it. Nothing was changed. Fix forward with a new migration.';
  end if;
end $$;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_rpt_levels', '_rpt_view_levels', '_rpt_export_levels', 'payroll_statement_release_is_final', '_rpt_statement_lines', '_rpt_may_release', 'payroll_statement_state', 'payroll_release_statements', 'rpt_log_download', '_rpt_columns', '_rpt_spans', '_rpt_period_of', '_rpt_leave_days', '_rpt_rows', 'rpt_report', 'rpt_options') loop
    execute format('drop function %s cascade', f.sig);
  end loop;
end $$;
commit;
