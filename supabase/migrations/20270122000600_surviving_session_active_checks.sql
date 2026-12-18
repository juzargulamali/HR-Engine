-- Targeted follow-up: three surviving-session gaps. Additive/idempotent, ONE transaction.
-- Each function/policy below is the LATEST installed definition copied verbatim from its migration with ONE added condition (marked ADDED/CHANGED):
--   onboarding_access_snapshot  <- 20270118000300 ; account_holdings <- 20261216000300 ; hr_queue_ack_select <- 20270116000100 ;
--   ai_draft_hr_in_scope, ai_drafts_guard_update <- 20270122000200.
-- Active-caller test = public.pay_session_active() (false for anon and for no-JWT; no-JWT/trusted jobs never call these paths: policies/functions already require auth.uid()).
-- Active administrators keep inspecting a DEACTIVATED TARGET (the check is on the CALLER only). Company / country restrictions are untouched.
-- DEPENDS ON 20270120000100 (pay_session_active), 20270122000200 and 20270122000300 (inactive_session_row_guard).
begin;
do $$ begin
  if to_regprocedure('public.pay_session_active()') is null or to_regprocedure('public.ai_draft_hr_in_scope(text,uuid,jsonb)') is null or to_regprocedure('public.inactive_session_row_guard()') is null then
    raise exception 'Install 20270120000100, 20270122000200 and 20270122000300 first. Nothing was changed.';
  end if;
end $$;

-- A. onboarding_access_snapshot / account_holdings (SECURITY DEFINER reads): refuse a deactivated signed-in caller.
create or replace function onboarding_access_snapshot(p_employee_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  e record;
  v_sys boolean := has_role('sys_admin');
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '28000'; end if;
  if not public.pay_session_active() then raise exception 'This account is not active, so it cannot see onboarding details.' using errcode = '42501'; end if;   -- ADDED (the only change)
  select id, company_id, user_id into e from employees where id = p_employee_id and deleted_at is null;
  if not found then return null; end if;
  if not (has_role('hr_admin', e.company_id) or v_sys) then
    raise exception 'You cannot see onboarding for this employee.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'employeeId', e.id,
    'companyId', e.company_id,
    'account', (select jsonb_build_object('status', p.account_status::text, 'active', p.is_active, 'email', p.email) from profiles p where p.id = e.user_id),
    'roles', coalesce((
      select jsonb_agg(jsonb_build_object('role', r.role::text, 'companyId', r.company_id) order by r.role::text, r.company_id nulls first)
      from user_roles r
      where r.user_id = e.user_id and r.revoked_at is null
        and (v_sys or r.company_id is null or has_role('hr_admin', r.company_id))), '[]'::jsonb),
    'modules', coalesce((
      select jsonb_agg(jsonb_build_object('module', g.module, 'companyId', g.company_id, 'capabilities', to_jsonb(g.capabilities)) order by g.module, g.company_id)
      from (
        select 'sales' as module, company_id, capabilities from crm_company_grants where user_id = e.user_id and revoked_at is null
        union all select 'projects', company_id, capabilities from proj_company_grants where user_id = e.user_id and revoked_at is null
        union all select 'inventory', company_id, capabilities from inv_company_grants where user_id = e.user_id and revoked_at is null
        union all select 'budget', company_id, capabilities from pbx_company_grants where user_id = e.user_id and revoked_at is null
      ) g
      where v_sys or has_role('hr_admin', g.company_id)), '[]'::jsonb)
  );
end;
$$;
revoke all on function onboarding_access_snapshot(uuid) from public, anon;
grant execute on function onboarding_access_snapshot(uuid) to authenticated;

create or replace function account_holdings(p_user_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_employee uuid;
begin
  if auth.uid() is null or not has_role('sys_admin') then
    raise exception 'Only a System Administrator can see what an account still holds' using errcode = '42501';
  end if;
  if not public.pay_session_active() then raise exception 'This account is not active, so it cannot see what an account still holds.' using errcode = '42501'; end if;   -- ADDED (the only change)
  select id into v_employee from employees where user_id = p_user_id and deleted_at is null limit 1;
  return jsonb_build_object(
    'blockers', to_jsonb(account_deactivation_blockers(p_user_id)),
    -- approvals assigned to this person that nobody has decided yet: they stay with the person until HR changes who decides
    'pending_approvals', coalesce((
      select jsonb_agg(jsonb_build_object('entity_type', t.entity_type, 'count', t.n) order by t.entity_type)
        from (select a.entity_type::text as entity_type, count(*)::int as n from approvals a
               where a.approver_id = p_user_id and a.decision = 'pending' group by a.entity_type) t), '[]'::jsonb),
    -- live projects (not completed or archived): reference codes only
    'projects_managed', coalesce((
      select jsonb_agg(jsonb_build_object('reference', p.reference, 'role', 'pm') order by p.reference)
        from proj_projects p where p.pm_user_id = p_user_id and p.status not in ('completed', 'archived')), '[]'::jsonb),
    'projects_acting', coalesce((
      select jsonb_agg(jsonb_build_object('reference', p.reference, 'role', 'acting_pm') order by p.reference)
        from proj_project_members m join proj_projects p on p.id = m.project_id
       where m.user_id = p_user_id and m.role = 'acting_pm' and m.removed_at is null and p.status not in ('completed', 'archived')), '[]'::jsonb),
    'teams_headed', coalesce((
      select jsonb_agg(jsonb_build_object('project', p.reference, 'team', t.name) order by p.reference, t.name)
        from proj_teams t join proj_projects p on p.id = t.project_id
       where t.head_user_id = p_user_id and t.removed_at is null and p.status not in ('completed', 'archived')), '[]'::jsonb),
    -- HR roles and module access: which, for which company, never the detail of what the person did with them
    'roles', coalesce((
      select jsonb_agg(jsonb_build_object('role', ur.role::text, 'company', co.legal_name) order by ur.role::text, co.legal_name nulls first)
        from user_roles ur left join companies co on co.id = ur.company_id where ur.user_id = p_user_id and ur.revoked_at is null), '[]'::jsonb),
    'module_access', coalesce((
      select jsonb_agg(jsonb_build_object('module', m.module, 'company', m.company) order by m.module, m.company)
        from (
          select 'Sales' as module, co.legal_name as company from crm_company_grants g join companies co on co.id = g.company_id where g.user_id = p_user_id and g.revoked_at is null
          union all select 'Projects', co.legal_name from proj_company_grants g join companies co on co.id = g.company_id where g.user_id = p_user_id and g.revoked_at is null
          union all select 'Inventory', co.legal_name from inv_company_grants g join companies co on co.id = g.company_id where g.user_id = p_user_id and g.revoked_at is null
          union all select 'Project budgets', co.legal_name from pbx_company_grants g join companies co on co.id = g.company_id where g.user_id = p_user_id and g.revoked_at is null
        ) m), '[]'::jsonb),
    'equipment_held', case when v_employee is null then 0
      else (select count(*)::int from inv_units u where u.employee_id = v_employee and u.custody_kind = 'employee' and u.lifecycle <> 'retired') end
  );
end;
$$;
revoke all on function account_holdings(uuid) from public, anon;
grant execute on function account_holdings(uuid) to authenticated;

-- A2. direct reads of employee_onboarding_plans (invite email, planned roles and module grants): one restrictive SELECT policy (writes by a deactivated session are already refused: the plan insert/update checks read employees, which 20270122000300 closes, and UPDATE needs the select policy).
drop policy if exists inactive_session_read on public.employee_onboarding_plans;
create policy inactive_session_read on public.employee_onboarding_plans as restrictive for select using (public.pay_session_active());

-- B. Phase 2 queue: the SINGLE read policy (same name; the owner verifier requires exactly one) gains the active-caller condition. Covers attendance_records / recovery_windows sources, which have no active-session guard of their own.
drop policy if exists hr_queue_ack_select on hr_queue_acknowledgements;
create policy hr_queue_ack_select on hr_queue_acknowledgements for select
  using (
    public.pay_session_active()   -- ADDED (the only change): a deactivated session reads no acknowledgement of any kind
    and (has_role('hr_admin', company_id) or has_role('ceo', company_id) or has_role('cto', company_id))
    and case kind
      when 'contract_end' then exists (select 1 from employment_contracts c where c.id = source_id)
      when 'probation' then exists (select 1 from employment_contracts c where c.id = source_id)
      when 'employee_document' then exists (select 1 from employee_documents d where d.id = source_id)
      when 'identity_document' then exists (select 1 from identity_documents d where d.id = source_id)
      when 'attendance' then exists (select 1 from attendance_records a where a.id = source_id) or exists (select 1 from recovery_windows w where w.id = source_id)
      else false
    end
  );

-- C. HR Suggestions: the active check is ordered BEFORE the System Administrator exemption (helper and update guard). Everything else verbatim.
create or replace function public.ai_draft_hr_in_scope(p_entity_type text, p_entity_id uuid, p_payload jsonb)
returns boolean
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_linked boolean;
  v_ref text;
  v_emp uuid;
  v_company uuid;
  v_country text;
begin
  if auth.uid() is null then return false; end if;
  if has_role_any_scope('sys_admin') and public.pay_session_active() then return true; end if;   -- CHANGED: only an ACTIVE System Administrator keeps the exemption; a deactivated one falls through to the checks below
  v_linked := p_entity_type = 'leave_ledger'
    or (jsonb_typeof(p_payload) = 'object' and p_payload ? 'employee_id')
    or (p_entity_type in ('employee', 'employees') and p_entity_id is not null);
  if not v_linked then return has_role_any_scope('hr_admin'); end if;         -- non-employee workflows: unchanged
  if not public.pay_session_active() then return false; end if;               -- deactivated HR sees/decides no employee-linked draft
  if exists (select 1 from public.user_roles where user_id = auth.uid() and role = 'hr_admin' and revoked_at is null and company_id is null and country_code is null) then
    return true;                                                              -- global HR keeps its reach
  end if;
  if p_entity_type in ('employee', 'employees') and p_entity_id is not null then
    v_emp := p_entity_id;
  elsif jsonb_typeof(p_payload) = 'object' and jsonb_typeof(p_payload -> 'employee_id') = 'string' then
    v_ref := p_payload ->> 'employee_id';
    if v_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then v_emp := v_ref::uuid; end if;
  end if;
  if v_emp is null then return false; end if;
  select e.company_id, e.country_code into v_company, v_country from public.employees e where e.id = v_emp;
  if not found then return false; end if;
  return has_role('hr_admin', v_company, v_country);
end;
$$;
revoke all on function public.ai_draft_hr_in_scope(text, uuid, jsonb) from public, anon;
grant execute on function public.ai_draft_hr_in_scope(text, uuid, jsonb) to authenticated;

create or replace function public.ai_drafts_guard_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then return new; end if;                              -- trusted no-JWT jobs / service role: unchanged
  if has_role_any_scope('sys_admin') and public.pay_session_active() then return new; end if;   -- CHANGED: only an ACTIVE System Administrator is exempt
  if new.entity_type is distinct from old.entity_type or new.entity_id is distinct from old.entity_id or new.proposed_action is distinct from old.proposed_action
     or new.proposed_payload is distinct from old.proposed_payload or new.rationale is distinct from old.rationale
     or new.created_by_agent is distinct from old.created_by_agent or new.created_at is distinct from old.created_at then
    raise exception 'The content of an AI suggestion cannot be changed.' using errcode = '42501';
  end if;
  if new.status = old.status then
    -- the only same-status write: stamp reference_id once on an authorized draft (authorizeAiDraft, after the ledger entry posted)
    if not (old.status = 'authorized' and old.reference_id is null and new.reference_id is not null
            and new.authorized_by is not distinct from old.authorized_by and new.authorized_at is not distinct from old.authorized_at) then
      raise exception 'Only a pending suggestion can be decided.' using errcode = '55000';
    end if;
  elsif old.status = 'draft' and new.status = 'authorized' then
    if new.authorized_by is distinct from auth.uid() or new.authorized_at is null or new.reference_id is not null then
      raise exception 'Only a pending suggestion can be decided.' using errcode = '55000';
    end if;
  elsif old.status = 'draft' and new.status = 'rejected' then
    if new.authorized_by is distinct from old.authorized_by or new.authorized_at is distinct from old.authorized_at or new.reference_id is distinct from old.reference_id then
      raise exception 'Only a pending suggestion can be decided.' using errcode = '55000';
    end if;
  elsif old.status = 'authorized' and new.status = 'draft' and old.reference_id is null then
    if new.authorized_by is not null or new.authorized_at is not null or new.reference_id is not null then
      raise exception 'Only a pending suggestion can be decided.' using errcode = '55000';
    end if;                                                                   -- the claim undo in authorizeAiDraft
  else
    raise exception 'Only a pending suggestion can be decided.' using errcode = '55000';
  end if;
  return new;
end;
$$;

commit;
