-- EMERGENCY REVERSAL of 20270122000500_payroll_encashment_hold. A payroll run with an automatic leave-encashment line (days stored as an amount) can again be submitted, approved and marked sent by a signed-in user (the web action hold is separate). No row is changed. Recovery: re-apply the migration. One transaction, safe twice.
begin;
drop trigger if exists payroll_lines_encashment_marker on public.payroll_export_lines;
drop trigger if exists approvals_payroll_encashment_hold on public.approvals;
drop trigger if exists payroll_runs_encashment_hold on public.payroll_export_runs;
drop function if exists public.payroll_encashment_marker_immutable();
drop function if exists public.payroll_encashment_hold_approval_guard();
drop function if exists public.payroll_encashment_hold_run_guard();
drop function if exists public.payroll_run_has_auto_encashment(uuid);
commit;
