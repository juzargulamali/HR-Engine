-- EMERGENCY REVERSAL of 20270125000200_payroll_run_status_integrity (Session C1, finding S-02).
-- Afterwards the database behaves as it did before: a signed-in Finance person's direct write can again move an approved, sent or rejected payroll run
-- back to draft or submitted. No row is changed.
-- ORDER MATTERS: the corrected web build submits a payroll run through submit_payroll_run(), which this file removes. DEPLOY THE PREVIOUS WEB BUILD
-- FIRST; with the corrected build still live, "Submit for approval" on payroll would fail (the draft stays a draft, nothing is lost).
-- GUARDED: it runs only after the acknowledgement below, so it cannot be run by accident. Default recovery is to re-apply the migration.
-- One transaction, safe twice. Independent of the 20270125000100 rollback (c1appr_90_rollback.sql).
begin;
do $$
begin
  if coalesce(current_setting('c1pay.confirm_rollback', true), '') <> 'yes' then
    raise exception 'Refused. This removes the protection that stops a payroll run being moved back after approval, and the submit function the corrected web build needs. Deploy the previous build first, then run:  set c1pay.confirm_rollback = ''yes'';  and run this file again in the same session.';
  end if;
end $$;
drop trigger if exists payroll_runs_status_transition_guard on public.payroll_export_runs;
drop trigger if exists approvals_payroll_run_guard on public.approvals;
drop function if exists public.payroll_run_status_transition_guard();
drop function if exists public.approval_payroll_run_guard();
drop function if exists public.submit_payroll_run(uuid);
drop function if exists public.payroll_run_has_approval_step(uuid, boolean);
drop function if exists public.payroll_run_has_approval_step(uuid);
commit;
