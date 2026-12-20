-- EMERGENCY REVERSAL of 20270125000100_request_cancellation_integrity (Session C1, findings F-01 and F-02).
-- Afterwards the database behaves as it did before the migration: a cancelled expense claim or timesheet keeps its pending approval step and can be approved again,
-- and an empty claim can be submitted. No row is changed. GUARDED: it refuses while the NEW web build is the one deployed, because that build calls the four functions
-- removed here (submit / cancel would fail for everyone). Roll the web build back to the previous one FIRST, then set the acknowledgement below and run this.
-- Default recovery is to re-apply the migration (it is repeatable). One transaction, safe twice.
begin;
do $$
begin
  if coalesce(current_setting('c1appr.confirm_old_build_deployed', true), '') <> 'yes' then
    raise exception 'Refused. This removes functions the corrected web build needs. Deploy the previous build first, then run:  set c1appr.confirm_old_build_deployed = ''yes'';  and run this file again in the same session.';
  end if;
end $$;
drop trigger if exists approvals_source_guard on public.approvals;
drop trigger if exists reimbursement_claims_status_guard on public.reimbursement_claims;
drop trigger if exists timesheets_status_guard on public.timesheets;
drop trigger if exists reimbursement_claim_lines_claim_lock on public.reimbursement_claim_lines;
drop function if exists public.my_stale_approval_ids();
drop function if exists public.submit_reimbursement_claim(uuid);
drop function if exists public.cancel_reimbursement_claim(uuid);
drop function if exists public.submit_timesheet(uuid);
drop function if exists public.cancel_timesheet(uuid);
drop function if exists public.approval_source_guard();
drop function if exists public.request_status_guard();
drop function if exists public.claim_line_claim_lock();
commit;
