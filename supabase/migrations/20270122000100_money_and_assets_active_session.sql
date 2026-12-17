-- Stability fix 4: money and assets. A DEACTIVATED account with an EXISTING session could still read and change payroll runs and their salary lines, decide any pending
-- approval assigned to it (claims, leave, payroll runs, letters, timesheets), create/submit reimbursement claims, and read/change the employee asset register.
-- Same convention as 20270120000100 (compensation_active_session): the helper public.pay_session_active() (true only for a signed-in ACTIVE profile; false for anon,
-- so anon keeps reading 0 rows, not "permission denied") and a row guard that refuses a signed-in INACTIVE session. A session with NO JWT (the daily jobs, migrations,
-- seeds, the SQL editor) is never constrained.
-- DEPENDS ON: 20270120000100 (#124, row 56) being installed first (it creates pay_session_active()); this file refuses to run otherwise.
--
-- WHAT THIS CHANGES (no has_role, role grant, country scope, approval routing, amount or formula change):
--   1. payroll_export_runs and payroll_export_lines: one RESTRICTIVE policy each ("and pay_session_active()", every command). Restrictive policies are ANDed with the
--      existing permissive ones, so none of the existing payroll policies is rewritten. Plus a row trigger (insert/update/delete) refusing an inactive signed-in session,
--      because decide_leave_approval is SECURITY DEFINER and bypasses row policies (generate_payroll_export_lines runs as the caller).
--   2. reimbursement_claims and reimbursement_claim_lines: a row trigger (insert/update/delete) refusing an inactive signed-in session (create, add a line, submit,
--      cancel, delete a draft). Policies are unchanged.
--   3. approvals: a row trigger on update that refuses the moment a PENDING approval is DECIDED by an inactive signed-in session (all approval kinds, including the two
--      payroll steps). decide_leave_approval() itself is NOT changed; routing and system updates are not touched. Created ONCE here.
--   4. assets, asset_assignments: assets_select, assets_write, asset_assignments_select, asset_assignments_write (20260928000000, verbatim) each get
--      "pay_session_active() and (...)" (both USING and WITH CHECK where they had one).
--   5. A unique index on asset_assignments(asset_id) where returned_date is null (one OPEN assignment per asset). If duplicate open assignments exist the migration
--      STOPS with a message naming how many assets are affected; nothing is changed. Fix the data (return one of the assignments) and re-run.
-- NOT CHANGED: active HR/Finance/employee/manager behaviour; company checks; the wider table list and ai_drafts (owner decision).
-- ATOMIC: one transaction. IDEMPOTENT: drop-and-create / if not exists. ROLLBACK: supabase/manual-sql/r2ses_90_rollback.sql
begin;

do $$
begin
  if to_regprocedure('public.pay_session_active()') is null then
    raise exception 'Install 20270120000100_compensation_active_session.sql (row 56) first: it creates pay_session_active(). Nothing was changed.';
  end if;
  if exists (select 1 from public.asset_assignments where returned_date is null group by asset_id having count(*) > 1) then
    raise exception 'Cannot add the one-open-assignment rule: % asset(s) have more than one open assignment (returned_date is empty). Return the extra assignment(s) and run this file again. Nothing was changed.',
      (select count(*) from (select 1 from public.asset_assignments where returned_date is null group by asset_id having count(*) > 1) d);
  end if;
end $$;

-- 1. Payroll runs and salary lines.
drop policy if exists payroll_runs_active_session on public.payroll_export_runs;
create policy payroll_runs_active_session on public.payroll_export_runs as restrictive for all
  using (public.pay_session_active()) with check (public.pay_session_active());
drop policy if exists payroll_lines_active_session on public.payroll_export_lines;
create policy payroll_lines_active_session on public.payroll_export_lines as restrictive for all
  using (public.pay_session_active()) with check (public.pay_session_active());

create or replace function public.payroll_active_session_guard()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null and not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot change payroll runs.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public.payroll_active_session_guard() from public, anon, authenticated;
drop trigger if exists payroll_runs_active_session on public.payroll_export_runs;
create trigger payroll_runs_active_session before insert or update or delete on public.payroll_export_runs
  for each row execute function public.payroll_active_session_guard();
drop trigger if exists payroll_lines_active_session on public.payroll_export_lines;
create trigger payroll_lines_active_session before insert or update or delete on public.payroll_export_lines
  for each row execute function public.payroll_active_session_guard();

-- 2. Reimbursement claims and claim lines.
create or replace function public.finance_active_session_guard()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null and not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot change reimbursement claims.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public.finance_active_session_guard() from public, anon, authenticated;
drop trigger if exists reimbursement_claims_active_session on public.reimbursement_claims;
create trigger reimbursement_claims_active_session before insert or update or delete on public.reimbursement_claims
  for each row execute function public.finance_active_session_guard();
drop trigger if exists reimbursement_claim_lines_active_session on public.reimbursement_claim_lines;
create trigger reimbursement_claim_lines_active_session before insert or update or delete on public.reimbursement_claim_lines
  for each row execute function public.finance_active_session_guard();

-- 3. Approvals: only the moment a pending approval is DECIDED by an inactive session is refused.
create or replace function public.approval_decision_active_session_guard()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if old.decision = 'pending' and new.decision is distinct from old.decision and auth.uid() is not null and not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot decide approvals.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.approval_decision_active_session_guard() from public, anon, authenticated;
drop trigger if exists approvals_decision_active_session on public.approvals;
create trigger approvals_decision_active_session before update on public.approvals
  for each row execute function public.approval_decision_active_session_guard();

-- 4. Asset register policies (20260928000000 verbatim, wrapped).
drop policy if exists assets_select on public.assets;
create policy assets_select on public.assets for select
  using (
    public.pay_session_active()
    and (
      deleted_at is null
      and (
        has_role('hr_admin', company_id)
        or has_role('finance', company_id)
        or exists (
          select 1 from asset_assignments aa
          where aa.asset_id = assets.id
            and (aa.employee_id = current_employee_id() or is_manager_of(aa.employee_id))
        )
      )
    )
  );

drop policy if exists assets_write on public.assets;
create policy assets_write on public.assets for all
  using (public.pay_session_active() and has_role('hr_admin', company_id))
  with check (public.pay_session_active() and has_role('hr_admin', company_id));

drop policy if exists asset_assignments_select on public.asset_assignments;
create policy asset_assignments_select on public.asset_assignments for select
  using (
    public.pay_session_active()
    and (
      employee_id = current_employee_id()
      or is_manager_of(employee_id)
      or has_role('hr_admin', (select company_id from employees where id = employee_id))
      or has_role('finance', (select company_id from employees where id = employee_id))
    )
  );

drop policy if exists asset_assignments_write on public.asset_assignments;
create policy asset_assignments_write on public.asset_assignments for all
  using (public.pay_session_active() and has_role('hr_admin', (select company_id from employees where id = employee_id)))
  with check (public.pay_session_active() and has_role('hr_admin', (select company_id from employees where id = employee_id)));

-- 5. One open assignment per asset.
create unique index if not exists asset_assignments_one_open on public.asset_assignments (asset_id) where returned_date is null;

commit;
