-- EMERGENCY REVERSAL of 20270122000400_payroll_sent_requires_approved. A signed-in Finance user can again mark a payroll run sent before approval and overwrite
-- the sent date (the app action still refuses). Exact state afterwards = before the migration. No row is changed. Default recovery: re-apply the migration. One transaction, safe twice.
begin;
drop trigger if exists payroll_runs_sent_requires_approved on public.payroll_export_runs;
drop function if exists public.payroll_sent_requires_approved_guard();
commit;
