-- Round 2: HR Suggestions (ai_drafts): employee-linked drafts are visible/decidable only by HR whose CURRENT grant covers the employee.
-- Verified facts (current main): ai_drafts has no company column; policies ai_drafts_select / ai_drafts_update (20260929000000:795-802) use has_role_any_scope('hr_admin'|'sys_admin'),
-- so ANY active-or-inactive HR Admin of ANY company reads, rejects and claims (authorizes) every company's drafts. There is no DELETE policy (delete already denied).
-- The only employee link is proposed_payload->>'employee_id' (written by api/ai/detect-balance-discrepancies/route.ts, read by lib/actions/aiDrafts.ts authorizeAiDraft). The decision
-- path is: claim (UPDATE status) -> postLeaveLedgerAdjustment (leave_ledger_insert_hr, company check, ignores country and account status) -> UPDATE reference_id.
-- Existing policies, has_role and has_role_any_scope are NOT changed. Restrictive policies are added (they AND with the existing ones).
-- Rules: sys_admin unchanged. A draft is "employee-linked" when entity_type is leave_ledger, or the payload object has an employee_id key, or entity_type is employee(s) with entity_id.
--   Non-employee drafts: unchanged (any HR Admin grant, as today, status ignored as today). Employee-linked drafts: caller's account must be active AND
--   either a GLOBAL hr_admin grant (company_id and country_code both null) OR has_role('hr_admin', employee.company_id, employee.country_code).
--   Missing / malformed / non-string / unresolvable employee id on an employee-linked draft: not visible and not decidable by anyone except global HR and sys_admin; never raises, so lists keep working.
-- Also: BEFORE UPDATE guard (authenticated sessions only; no-JWT service jobs skip it): content columns immutable; only draft -> authorized (authorized_by = caller),
--   draft -> rejected, authorized -> draft (claim undo, only while reference_id is null), and a one-time reference_id stamp on an authorized draft. Any other update (incl. re-rejecting) raises 55000.
-- DEPENDS ON 20270120000100 (pay_session_active). ATOMIC, IDEMPOTENT. ROLLBACK: supabase/manual-sql/r2hr_90_rollback.sql
begin;

do $$ begin
  if to_regprocedure('public.pay_session_active()') is null then
    raise exception 'Install 20270120000100_compensation_active_session.sql first: it creates pay_session_active(). Nothing was changed.';
  end if;
end $$;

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
  if has_role_any_scope('sys_admin') then return true; end if;               -- unchanged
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

drop policy if exists ai_drafts_hr_scope_select on public.ai_drafts;
create policy ai_drafts_hr_scope_select on public.ai_drafts as restrictive for select to authenticated
  using (public.ai_draft_hr_in_scope(entity_type, entity_id, proposed_payload));
drop policy if exists ai_drafts_hr_scope_update on public.ai_drafts;
create policy ai_drafts_hr_scope_update on public.ai_drafts as restrictive for update to authenticated
  using (public.ai_draft_hr_in_scope(entity_type, entity_id, proposed_payload))
  with check (public.ai_draft_hr_in_scope(entity_type, entity_id, proposed_payload));

create or replace function public.ai_drafts_guard_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then return new; end if;                              -- trusted no-JWT jobs / service role: unchanged
  if has_role_any_scope('sys_admin') then return new; end if;                 -- System Administrator privileges unchanged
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
drop trigger if exists ai_drafts_guard_update on public.ai_drafts;
create trigger ai_drafts_guard_update before update on public.ai_drafts for each row execute function public.ai_drafts_guard_update();

commit;
