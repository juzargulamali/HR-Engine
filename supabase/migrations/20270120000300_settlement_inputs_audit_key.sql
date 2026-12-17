-- Stability fix 3 of 3: saving the statutory leave-encashment daily rate (Saudi Arabia, Poland terminations) failed for HR and Finance with
-- 'record "new" has no field "id"'. termination_settlement_inputs (20261101000000) is keyed by employee_id and has no id column, but write_audit_log()
-- read new.id for every table, so the audit trigger aborted the upsert. The save was refused, so no pay was wrong and nothing was lost; the settlement was blocked.
-- ONLY CHANGE to write_audit_log() (20261108000000 definition, verbatim otherwise: actor, roles, company resolution, redaction, before/after, origin):
-- the record id for termination_settlement_inputs is its employee_id. Audit stays on; no surrogate key; no other table is affected.
-- SECOND CHANGE (authorisation; it was in the original scope): the two policies on termination_settlement_inputs (select, and the FOR ALL write policy with its using
-- and with check) additionally require an ACTIVE account, using the existing Stage B helper session_account_active(). Without this, restoring the audit key would let a
-- DEACTIVATED HR Admin or Finance session with an open session save, change or delete a statutory rate. Company and role scope are unchanged. The policies are created
-- TO authenticated (they were to public) because the helper is not executable by anon: anon still has no applicable policy, so it reads 0 rows and its writes are
-- refused by row level security exactly as before. This migration needs Stage B (installed); it does not depend on the pay migration.
-- ATOMIC (one transaction), IDEMPOTENT (create or replace). ROLLBACK: supabase/manual-sql/stab_settleaudit_90_rollback.sql (restores the failing definition; not advised).
begin;

create or replace function write_audit_log()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_role app_role;
  v_actor_roles app_role[];
  v_row jsonb := to_jsonb(coalesce(new, old));
  v_employee_id uuid;
  v_company_id uuid;
  v_before jsonb;
  v_after jsonb;
  v_sensitive_keys constant text[] := array['bank_iban', 'bank_swift', 'bank_name', 'document_number', 'policy_number'];
  v_key text;
  v_record_id uuid;
begin
  -- A multi-role user (e.g. a Line Manager also granted Finance) must never
  -- be recorded as if they only held one role — every currently-held,
  -- unrevoked role is captured. actor_role is kept alongside for backward
  -- compatibility with anything still reading the single-value column;
  -- it's always the same "most recently granted" choice it always was.
  select array_agg(role order by granted_at desc) into v_actor_roles
  from user_roles where user_id = auth.uid() and revoked_at is null;
  v_actor_role := v_actor_roles[1];

  if v_row ? 'company_id' then
    v_company_id := (v_row ->> 'company_id')::uuid;
  elsif TG_TABLE_NAME = 'companies' then
    v_company_id := (v_row ->> 'id')::uuid;
  elsif v_row ? 'employee_id' then
    select company_id into v_company_id from employees where id = (v_row ->> 'employee_id')::uuid;
  elsif TG_TABLE_NAME = 'employees' then
    v_company_id := (v_row ->> 'company_id')::uuid;
  elsif TG_TABLE_NAME = 'approvals' then
    v_employee_id := case v_row ->> 'entity_type'
      when 'leave_request' then (select employee_id from leave_requests where id = (v_row ->> 'entity_id')::uuid)
      when 'reimbursement_claim' then (select employee_id from reimbursement_claims where id = (v_row ->> 'entity_id')::uuid)
      when 'timesheet' then (select employee_id from timesheets where id = (v_row ->> 'entity_id')::uuid)
      when 'generated_letter' then (select employee_id from generated_letters where id = (v_row ->> 'entity_id')::uuid)
      else null
    end;
    if v_employee_id is not null then
      select company_id into v_company_id from employees where id = v_employee_id;
    elsif v_row ->> 'entity_type' = 'payroll_export_run' then
      select company_id into v_company_id from payroll_export_runs where id = (v_row ->> 'entity_id')::uuid;
    end if;
  end if;

  v_before := case when TG_OP in ('UPDATE', 'DELETE') then to_jsonb(old) else null end;
  v_after := case when TG_OP in ('UPDATE', 'INSERT') then to_jsonb(new) else null end;
  foreach v_key in array v_sensitive_keys loop
    if v_before ? v_key then v_before := jsonb_set(v_before, array[v_key], '"[redacted]"'::jsonb); end if;
    if v_after ? v_key then v_after := jsonb_set(v_after, array[v_key], '"[redacted]"'::jsonb); end if;
  end loop;

  -- The record id is the row's own key. Every audited table has an id column except termination_settlement_inputs, whose key is employee_id; that
  -- one table is named on purpose (no blanket fallback). For every other table this is exactly the previous coalesce(new.id, old.id).
  if TG_TABLE_NAME = 'termination_settlement_inputs' then
    v_record_id := (v_row ->> 'employee_id')::uuid;
  else
    v_record_id := coalesce(new.id, old.id);
  end if;

  insert into audit_log(table_name, record_id, action, actor_id, actor_role, actor_roles, company_id, before_data, after_data, origin)
  values (
    TG_TABLE_NAME,
    v_record_id,
    lower(TG_OP),
    auth.uid(),
    v_actor_role,
    v_actor_roles,
    v_company_id,
    v_before,
    v_after,
    -- Where the change really came from. Background work and the SQL editor
    -- have no signed-in user (actor_id stays null) and are never attributed to
    -- an HR person.
    coalesce(nullif(current_setting('app.audit_origin', true), ''), case when auth.uid() is null then 'system' else 'user' end)
  );
  return coalesce(new, old);
end;
$$;

drop policy if exists termination_settlement_inputs_select on public.termination_settlement_inputs;
create policy termination_settlement_inputs_select on public.termination_settlement_inputs for select to authenticated
  using (
    public.session_account_active()
    and (
      has_role('hr_admin', (select company_id from employees where id = employee_id))
      or has_role('finance', (select company_id from employees where id = employee_id))
    )
  );

drop policy if exists termination_settlement_inputs_write on public.termination_settlement_inputs;
create policy termination_settlement_inputs_write on public.termination_settlement_inputs for all to authenticated
  using (
    public.session_account_active()
    and (
      has_role('hr_admin', (select company_id from employees where id = employee_id))
      or has_role('finance', (select company_id from employees where id = employee_id))
    )
  )
  with check (
    public.session_account_active()
    and (
      has_role('hr_admin', (select company_id from employees where id = employee_id))
      or has_role('finance', (select company_id from employees where id = employee_id))
    )
  );

commit;
