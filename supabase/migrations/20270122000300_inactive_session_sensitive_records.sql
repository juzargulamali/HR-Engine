-- Round 2 follow-up: deactivated accounts with a SURVIVING session still read and write sensitive HR / access tables.
-- Same convention as 20270120000100 / 20270122000100: public.pay_session_active() (true only for a signed-in ACTIVE profile; FALSE for anon, so anon keeps seeing 0 rows,
-- never "permission denied") and a row guard that refuses a signed-in INACTIVE session. A session with NO JWT (daily jobs, migrations, seeds, SQL editor, service role) is never constrained.
-- NO has_role, role rule, approval routing, pending-decision, formula or active-staff change. Existing policies are NOT rewritten.
-- DEPENDS ON 20270120000100 (pay_session_active). ATOMIC (one transaction) and IDEMPOTENT. ROLLBACK: supabase/manual-sql/r2inact_90_rollback.sql
begin;

do $$
begin
  if to_regprocedure('public.pay_session_active()') is null then
    raise exception 'Install 20270120000100_compensation_active_session.sql first: it creates pay_session_active(). Nothing was changed.';
  end if;
end $$;

-- NOTE: hr_queue_acknowledgements gets NO read policy here: the installed Phase 2 owner verifier (people_hr_phase2_20_verify_readonly.sql, row 6) requires that table to have exactly one policy.
--       Its existing read policy already requires the reader to read the SOURCE record (contract, document, identity document...), which IS guarded here, so a deactivated session
--       no longer reads acknowledgement rows either (indirectly); it can no longer WRITE them (section 2).
-- 1. READS: ONE restrictive SELECT policy per table (AND-ed with the existing permissive ones). Covers direct reads, the leave_balances view (security_invoker, over leave_ledger)
--    and the row visibility needed by UPDATE/DELETE. SECURITY DEFINER functions are covered by section 2 for writes (reads through them are listed in the report).
do $$
declare t text;
begin
  foreach t in array array['employees','employment_contracts','employee_documents','identity_documents','leave_requests','leave_ledger','comp_day_ledger',
                           'employee_loans','employee_insurance_policies','reimbursement_claims','reimbursement_claim_lines'] loop
    execute format('drop policy if exists inactive_session_read on public.%I', t);
    execute format('create policy inactive_session_read on public.%I as restrictive for select using (public.pay_session_active())', t);
  end loop;
end $$;

-- user_roles: a session always keeps reading ITS OWN grants (the app and has_role-style checks detect status/roles from them); only the wider read (System Administrator reads all) needs an active account.
drop policy if exists inactive_session_read on public.user_roles;
create policy inactive_session_read on public.user_roles as restrictive for select
  using (user_id = auth.uid() or public.pay_session_active());

-- 2. WRITES (including SECURITY DEFINER functions, which bypass policies but still see the caller's auth.uid()).
create or replace function public.inactive_session_row_guard()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null and not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot change this record.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public.inactive_session_row_guard() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['user_roles','companies','hr_queue_acknowledgements','employees','employment_contracts','employee_documents','identity_documents',
                           'leave_requests','leave_ledger','comp_day_ledger','employee_loans','employee_insurance_policies'] loop
    execute format('drop trigger if exists inactive_session_guard on public.%I', t);
    execute format('create trigger inactive_session_guard before insert or update or delete on public.%I for each row execute function public.inactive_session_row_guard()', t);
  end loop;
end $$;

-- 3. Account STATUS changes only (set_account_status is SECURITY DEFINER; a deactivated System Administrator could otherwise reactivate or deactivate OTHER accounts).
--    Own-profile edits that do not touch status (and the invited -> active first sign-in) are not affected: an invited account is is_active=true.
drop trigger if exists inactive_session_guard on public.profiles;
create trigger inactive_session_guard before update on public.profiles
  for each row when (old.account_status is distinct from new.account_status or old.is_active is distinct from new.is_active)
  execute function public.inactive_session_row_guard();

-- 4. Asset company boundary (reproduced gap, ACTIVE users): asset_assignments_write (20270122000100) tests only the EMPLOYEE's company, so HR of company A could assign an asset of
--    company B to an employee of A (the A employee then reads B's asset row through assets_select). A row guard: the asset and the employee must belong to the same company.
--    Signed-in sessions only (no-JWT jobs and seeds unconstrained). Existing rows are not touched; only a new/changed asset_id or employee_id is checked.
create or replace function public.asset_assignment_same_company_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null and (select a.company_id from public.assets a where a.id = new.asset_id) is distinct from (select e.company_id from public.employees e where e.id = new.employee_id) then
    raise exception 'This asset belongs to a different company from this employee.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.asset_assignment_same_company_guard() from public, anon, authenticated;
drop trigger if exists asset_assignment_same_company on public.asset_assignments;
create trigger asset_assignment_same_company before insert or update of asset_id, employee_id on public.asset_assignments
  for each row execute function public.asset_assignment_same_company_guard();

commit;
