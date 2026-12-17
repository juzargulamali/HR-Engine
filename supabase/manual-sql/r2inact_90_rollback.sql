-- EMERGENCY REVERSAL of 20270122000300_inactive_session_sensitive_records. Re-opens reads and writes of employees, contracts, documents, identity documents, leave,
-- loans, insurance, claims, role grants, companies, HR queue acknowledgements and account-status changes to DEACTIVATED sessions with a surviving token, and removes the
-- asset same-company guard. Exact state afterwards = before the migration. No row is changed. Default recovery is to re-apply the migration.
-- Run BEFORE stab_comp_90_rollback.sql if both are wanted (that file drops pay_session_active(), which these policies use; Postgres refuses the drop while they exist).
-- Never run hosted by Claude. One transaction, safe to run twice.
begin;
do $$
declare t text;
begin
  foreach t in array array['employees','employment_contracts','employee_documents','identity_documents','leave_requests','leave_ledger','comp_day_ledger',
                           'hr_queue_acknowledgements','employee_loans','employee_insurance_policies','reimbursement_claims','reimbursement_claim_lines','user_roles'] loop
    execute format('drop policy if exists inactive_session_read on public.%I', t);
  end loop;
  foreach t in array array['user_roles','companies','hr_queue_acknowledgements','employees','employment_contracts','employee_documents','identity_documents',
                           'leave_requests','leave_ledger','comp_day_ledger','employee_loans','employee_insurance_policies','profiles'] loop
    execute format('drop trigger if exists inactive_session_guard on public.%I', t);
  end loop;
end $$;
drop function if exists public.inactive_session_row_guard();
drop trigger if exists asset_assignment_same_company on public.asset_assignments;
drop function if exists public.asset_assignment_same_company_guard();
commit;
