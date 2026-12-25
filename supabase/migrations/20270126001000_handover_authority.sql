-- Batch 2, row 98. Sales-to-Projects handover: positive authority at every step, and Sales-founder cover before PM acceptance.
--
-- 1. proj_lock_handover (NEW-V1): the old test `not (A or B or C or h.pm_user_id = auth.uid())` evaluates to NULL, not true, when the PM is
--    absent and the caller holds nothing, so the guard never fired and an unrelated signed-in person reached the action's own check
--    (and the row lock was taken before anyone was authorised). Now: authorise first (null-safe), then lock.
-- 2. Cover (SALES-05 / PROJ-10, owner-approved 25 December 2026): an active Sales founder authorised for the enquiry's company
--    (crm_is_founder) may read the handover, submit or resubmit an eligible saved brief and withdraw it with a reason before acceptance,
--    without a Projects grant. The cover ENDS at PM acceptance (read and actions, judged again on the locked row). No assignment, acceptance, clarification, project access or file privilege comes with it. The preparer is
--    never rewritten; the audit trail records the acting person (proj_audit_trigger uses auth.uid()).
-- 3. The assigned PM keeps seeing a brief that was withdrawn after assignment (it appears in the Handovers history they already use).
-- Additive and idempotent: create or replace of existing functions (ACLs unchanged) and one policy replaced in place.

create or replace function proj_handover_actor_ok(h proj_handovers)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce(
    coalesce(proj_is_founder(h.company_id), false)
    or coalesce(proj_has_capability(h.company_id, 'assign_pm'), false)
    or (coalesce(h.prepared_by = auth.uid(), false) or coalesce(h.sales_owner_id = auth.uid(), false)) and coalesce(crm_has_access(h.company_id), false)
    or (h.status is distinct from 'accepted' and coalesce(crm_is_founder(h.company_id), false))      -- Sales-founder cover: before acceptance only
    or coalesce(h.pm_user_id = auth.uid(), false), false);
$$;
revoke all on function proj_handover_actor_ok(proj_handovers) from public, anon, authenticated;   -- internal: only the definer functions below call it

create or replace function proj_lock_handover(p_handover_id uuid)
returns proj_handovers
language plpgsql security definer
set search_path = public
as $$
declare h proj_handovers;
begin
  perform proj_require_user();
  -- Authority is judged on the row as it stands, before the lock and again after it: the Sales-founder cover ends at PM acceptance, and a
  -- caller waiting on the lock must not act on a record that was accepted while they waited.
  select * into h from proj_handovers where id = p_handover_id;
  if not found or not proj_handover_actor_ok(h) then
    raise exception 'Handover not found' using errcode = 'P0002';
  end if;
  select * into h from proj_handovers where id = p_handover_id for update;
  if not found or not proj_handover_actor_ok(h) then
    raise exception 'Handover not found' using errcode = 'P0002';
  end if;
  return h;
end;
$$;

create or replace function proj_withdraw_handover(p_handover_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare h proj_handovers;
begin
  h := proj_lock_handover(p_handover_id);
  if not (
    ((h.prepared_by = auth.uid() or h.sales_owner_id = auth.uid()) and crm_has_access(h.company_id))
    or proj_is_founder(h.company_id)
    or (h.status is distinct from 'accepted' and crm_is_founder(h.company_id))
  ) then
    raise exception 'Only Sales or a founder can withdraw a handover' using errcode = '42501';
  end if;
  if h.status = 'withdrawn' then return; end if;
  if h.status = 'accepted' then
    raise exception 'An accepted handover cannot be withdrawn' using errcode = '23514';
  end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Give a reason for withdrawing' using errcode = '22023'; end if;
  update proj_handovers set status = 'withdrawn', notes = btrim(concat_ws(E'\n', notes, 'Withdrawn: ' || btrim(p_reason))), version = version + 1 where id = h.id;
end;
$$;

drop policy if exists proj_handovers_select on proj_handovers;
create policy proj_handovers_select on proj_handovers for select
  using (
    proj_is_founder(company_id)
    or proj_has_capability(company_id, 'assign_pm')
    or ((prepared_by = auth.uid() or sales_owner_id = auth.uid()) and crm_has_access(company_id))
    or (status <> 'accepted' and crm_is_founder(company_id))     -- Sales-founder cover ends when the PM accepts
    or (pm_user_id = auth.uid() and status in ('pm_assigned', 'clarification_requested', 'accepted', 'withdrawn'))
    or (project_id is not null and proj_can_view_details(project_id))
  );

-- =====================================================================================================================================
-- 4. Founder protection (Round 2; owner decision, 26 December 2026)
--    The two permanent global posts, CEO and CTO, are bound to two verified accounts. No signed-in person and no service key can grant,
--    widen, replace, change, revoke, deactivate, unlink or delete either one. Only the database owner (owner SQL, with no signed-in
--    identity) can, through the documented recovery in the owner pack. No name, e-mail or id is written here: the binding is read from the
--    database when this file is installed and the install STOPS if it is missing, doubled or ambiguous.
--    Scoped country CEO/CTO appointments (one company per row, never "all companies") may be made and ended by either verified founder,
--    and by no one else (a System Administrator who is not a founder has no authority over any country CEO or CTO post). A scoped title never answers a global check (has_role).
--    Two identical grants made at the same moment leave one active grant. Historical duplicates are left exactly as they are.
-- =====================================================================================================================================
create table if not exists public.executive_founder_bindings (
  role      app_role primary key check (role in ('ceo', 'cto')),
  user_id   uuid not null unique references auth.users(id),
  bound_at  timestamptz not null default now(),
  bound_by  text not null default current_user
);
alter table public.executive_founder_bindings enable row level security;
revoke all on public.executive_founder_bindings from public, anon, authenticated, service_role;

do $founder$
declare r app_role; n int; v_uid uuid; v_any boolean;
begin
  select exists (select 1 from public.user_roles where revoked_at is null) into v_any;
  if not v_any then return; end if;                    -- an empty database (a fresh install) has nobody to bind; the owner pack's preflight is the gate for a real one
  foreach r in array array['ceo', 'cto']::app_role[] loop
    if exists (select 1 from public.executive_founder_bindings where role = r) then continue; end if;
    select count(*), min(user_id::text)::uuid into n, v_uid from public.user_roles
     where role = r and revoked_at is null and company_id is null and country_code is null;
    if n <> 1 then
      raise exception 'Founder binding stopped: expected exactly one active global % holder, found %. Resolve this with the owner before installing (see the owner pack, preflight).', r, n using errcode = '23514';
    end if;
    insert into public.executive_founder_bindings (role, user_id) values (r, v_uid);
  end loop;
end
$founder$;

create or replace function public._founder_binding_role(p_user uuid) returns app_role
language sql stable security definer set search_path = public as $$
  select role from public.executive_founder_bindings where user_id = p_user;
$$;

create or replace function public._founder_role_is_bound(p_role app_role) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.executive_founder_bindings where role = p_role);
$$;

-- A signed-in person or a service key is "guarded"; owner SQL (no signed-in identity, a database owner role) is not.
create or replace function public._founder_guarded_caller() returns boolean
language sql stable set search_path = public as $$
  select auth.uid() is not null or current_user in ('authenticated', 'anon', 'service_role');
$$;

create or replace function public.is_protected_founder(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.executive_founder_bindings where user_id = p_user);
$$;

-- The caller is a verified global founder: bound, still holding the unscoped grant of the bound role, and an active account.
create or replace function public.is_global_founder() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.executive_founder_bindings b
      join public.user_roles r on r.user_id = b.user_id and r.role = b.role and r.revoked_at is null and r.company_id is null and r.country_code is null
      join public.profiles p on p.id = b.user_id and p.account_status = 'active'
     where b.user_id = auth.uid());
$$;

revoke all on function public._founder_binding_role(uuid), public._founder_role_is_bound(app_role), public._founder_guarded_caller(), public.is_protected_founder(uuid), public.is_global_founder() from public, anon;
grant execute on function public._founder_binding_role(uuid), public._founder_role_is_bound(app_role), public._founder_guarded_caller(), public.is_protected_founder(uuid), public.is_global_founder() to authenticated, service_role;

create or replace function public.user_roles_founder_guard() returns trigger
language plpgsql set search_path = public as $$
declare v_msg text := 'The CEO and CTO posts are fixed. They cannot be granted, changed, replaced or removed here. If the owner must change one, the owner follows the recovery procedure.';
begin
  if not public._founder_guarded_caller() then return coalesce(new, old); end if;
  if tg_op in ('UPDATE', 'DELETE') then
    if old.role in ('ceo', 'cto') and old.company_id is null and old.country_code is null and public._founder_binding_role(old.user_id) = old.role then
      raise exception '%', v_msg using errcode = '42501';
    end if;
    if tg_op = 'DELETE' then
      if old.role in ('ceo', 'cto') and (old.company_id is not null or old.country_code is not null) then
        raise exception 'A country CEO or CTO appointment is ended, never deleted, so its history stays.' using errcode = '42501';
      end if;
      return old;
    end if;
  end if;
  if new.role in ('ceo', 'cto') and new.company_id is null and new.country_code is null and new.revoked_at is null and public._founder_role_is_bound(new.role) then
    raise exception '%', v_msg using errcode = '42501';
  end if;
  -- Country / company executive posts (a CEO or CTO with any scope): ONLY a verified global founder (the bound CEO or CTO, active) may appoint,
  -- change the scope of, end or remove one. A System Administrator, HR Admin or service key has no authority over them (owner decision, 26 December 2026).
  if tg_op = 'INSERT' and new.role in ('ceo', 'cto') and (new.company_id is not null or new.country_code is not null) and not public.is_global_founder() then
    raise exception 'Only the CEO or CTO can appoint a country CEO or CTO.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and old.role in ('ceo', 'cto') and (old.company_id is not null or old.country_code is not null) then
    if not public.is_global_founder()
       or new.user_id is distinct from old.user_id or new.role is distinct from old.role or new.company_id is distinct from old.company_id
       or new.country_code is distinct from old.country_code or new.granted_by is distinct from old.granted_by
       or not (old.revoked_at is null and new.revoked_at is not null) then
      raise exception 'Only the CEO or CTO can change or end a country CEO or CTO appointment, one company at a time.' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'INSERT' and new.revoked_at is null then
    perform pg_advisory_xact_lock(hashtext('user_roles:grant:' || new.user_id::text || ':' || new.role::text || ':' || coalesce(new.company_id::text, '-') || ':' || coalesce(new.country_code, '-')));
    if exists (select 1 from public.user_roles x where x.user_id = new.user_id and x.role = new.role and x.revoked_at is null
                  and x.company_id is not distinct from new.company_id and x.country_code is not distinct from new.country_code) then
      raise exception 'This person already has that role for that scope. Nothing was added.' using errcode = '23505';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.user_roles_founder_guard() from public, anon, authenticated;
drop trigger if exists user_roles_founder_guard on public.user_roles;
create trigger user_roles_founder_guard before insert or update or delete on public.user_roles
  for each row execute function public.user_roles_founder_guard();

create or replace function public.profiles_founder_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if public._founder_guarded_caller() and public.is_protected_founder(old.id)
     and (new.account_status is distinct from old.account_status and new.account_status <> 'active' or new.is_active is distinct from old.is_active and new.is_active is not true) then
    raise exception 'The CEO and CTO accounts cannot be deactivated here. If the owner must act, the owner follows the recovery procedure.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.profiles_founder_guard() from public, anon, authenticated;
drop trigger if exists profiles_founder_guard on public.profiles;
create trigger profiles_founder_guard before update on public.profiles for each row execute function public.profiles_founder_guard();

create or replace function public.employees_founder_guard() returns trigger
language plpgsql set search_path = public as $$
declare v_user uuid := old.user_id;
begin
  if v_user is null or not public._founder_guarded_caller() or not public.is_protected_founder(v_user) then return coalesce(new, old); end if;
  if tg_op = 'DELETE'
     or new.user_id is distinct from old.user_id
     or (new.deleted_at is not null and old.deleted_at is null)
     or (new.employment_status = 'terminated' and old.employment_status is distinct from 'terminated') then
    raise exception 'The CEO and CTO accounts keep their employee link and cannot be unlinked, removed or ended here. If the owner must act, the owner follows the recovery procedure.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.employees_founder_guard() from public, anon, authenticated;
drop trigger if exists employees_founder_guard on public.employees;
create trigger employees_founder_guard before update or delete on public.employees for each row execute function public.employees_founder_guard();

-- Account deletion, proof of what THIS attempt unlinked (FOUND-07, targeted QA). The application clears an employee's login link before it deletes the login. If that write
-- throws or its reply is lost, the application cannot tell from the employee row alone whether it or another administrator emptied the link, and putting the old login back
-- would undo the other administrator's decision. These functions do the unlink and record, in the SAME transaction, exactly the employee rows this call changed under a
-- token only this attempt knows; a restore touches only those rows, and only while their link is still empty. Server-only (service role); no signed-in person can call them.
create table if not exists public.account_unlink_ledger (
  token uuid not null,
  employee_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (token, employee_id)
);
alter table public.account_unlink_ledger enable row level security;
revoke all on table public.account_unlink_ledger from public, anon, authenticated;

create or replace function public.account_unlink_employees(p_user uuid, p_ids uuid[], p_token uuid)
returns uuid[] language plpgsql security definer set search_path = public as $$
begin
  if p_user is null or p_token is null then raise exception 'A person and an attempt token are required' using errcode = '22023'; end if;
  if public.is_protected_founder(p_user) then raise exception 'This is a fixed CEO or CTO account; its employee link cannot be changed here' using errcode = '42501'; end if;
  with u as (update public.employees set user_id = null where id = any (coalesce(p_ids, '{}'::uuid[])) and user_id = p_user returning id)
  insert into public.account_unlink_ledger (token, employee_id, user_id) select p_token, id, p_user from u;
  return coalesce((select array_agg(employee_id order by employee_id) from public.account_unlink_ledger where token = p_token), '{}'::uuid[]);
end $$;

create or replace function public.account_unlinked_by(p_token uuid)
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(employee_id order by employee_id), '{}'::uuid[]) from public.account_unlink_ledger where token = p_token;
$$;

create or replace function public.account_relink_employees(p_user uuid, p_token uuid)
returns uuid[] language plpgsql security definer set search_path = public as $$
declare v uuid[];
begin
  with r as (update public.employees e set user_id = p_user from public.account_unlink_ledger l
              where l.token = p_token and l.user_id = p_user and e.id = l.employee_id and e.user_id is null returning e.id)
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v from r;
  delete from public.account_unlink_ledger where token = p_token;
  return v;
end $$;

create or replace function public.account_unlink_forget(p_token uuid)
returns void language sql security definer set search_path = public as $$
  delete from public.account_unlink_ledger where token = p_token;
$$;
revoke all on function public.account_unlink_employees(uuid, uuid[], uuid), public.account_unlinked_by(uuid), public.account_relink_employees(uuid, uuid), public.account_unlink_forget(uuid) from public, anon, authenticated;
grant execute on function public.account_unlink_employees(uuid, uuid[], uuid), public.account_unlinked_by(uuid), public.account_relink_employees(uuid, uuid), public.account_unlink_forget(uuid) to service_role;

-- Deleting the login itself. Only the owner's recovery session (which sets app.founder_owner_recovery) may do it.
-- SECURITY DEFINER so that the role that performs the delete (the Auth service role on a hosted project) needs no grant on any founder table or
-- function: the guard reads the binding as its owner, and nothing broader is granted to anyone.
create or replace function public.auth_users_founder_delete_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_protected_founder(old.id) and coalesce(current_setting('app.founder_owner_recovery', true), '') <> 'on' then
    raise exception 'A CEO or CTO login cannot be deleted. If the owner must act, the owner follows the recovery procedure.' using errcode = '42501';
  end if;
  return old;
end;
$$;
revoke all on function public.auth_users_founder_delete_guard() from public, anon, authenticated;
do $g$ begin
  drop trigger if exists auth_users_founder_delete_guard on auth.users;
  create trigger auth_users_founder_delete_guard before delete on auth.users for each row execute function public.auth_users_founder_delete_guard();
exception when insufficient_privilege then
  raise warning 'Founder login-delete guard NOT installed (insufficient privilege on auth.users). The verify file will report it; install it as the database owner.';
end $g$;

-- Appointments of a scoped country CEO or CTO by a verified global founder: one company per row, never "all companies", no other role, no country-only row.
-- A System Administrator keeps every ordinary role grant, but no longer any CEO or CTO appointment of any scope (the trigger above is the backstop).
drop policy if exists user_roles_insert_sysadmin on public.user_roles;
create policy user_roles_insert_sysadmin on public.user_roles for insert
  with check (has_role('sys_admin') and role not in ('ceo', 'cto'));
drop policy if exists user_roles_insert_founder_scoped_exec on public.user_roles;
create policy user_roles_insert_founder_scoped_exec on public.user_roles for insert
  with check (role in ('ceo', 'cto') and company_id is not null and country_code is null and revoked_at is null
              and (granted_by is null or granted_by = auth.uid())
              and public.is_global_founder());
drop policy if exists user_roles_select_founder_exec on public.user_roles;
create policy user_roles_select_founder_exec on public.user_roles for select
  using (role in ('ceo', 'cto') and public.is_global_founder());

-- Revocation: an unscoped System Administrator as before for every ORDINARY role (not self, not the last administrator); a verified global founder, and only a
-- verified global founder, for a scoped CEO or CTO appointment. A System Administrator who is not a founder has no authority over any country C-level post.
-- A repeat of a revocation already done is refused as before and changes nothing (one effective revocation). A protected global row is refused by the guard trigger.
create or replace function public.revoke_role_grant(p_role_grant_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_user_id uuid; v_role app_role; v_company uuid; v_country text; v_revoked timestamptz; v_active_sysadmins bigint; v_exec boolean;
begin
  if auth.uid() is null then raise exception 'Only a System Administrator may revoke a role grant'; end if;
  if not (has_role('sys_admin') or public.is_global_founder()) then raise exception 'Only a System Administrator may revoke a role grant'; end if;
  perform pg_advisory_xact_lock(hashtext('user_roles:revoke_role_grant'));
  select user_id, role, company_id, country_code, revoked_at into v_user_id, v_role, v_company, v_country, v_revoked from user_roles where id = p_role_grant_id;
  if v_user_id is null then raise exception 'This role grant no longer exists'; end if;
  v_exec := v_role in ('ceo', 'cto') and (v_company is not null or v_country is not null);
  if v_exec then
    if not public.is_global_founder() then raise exception 'Only the CEO or CTO can end a country CEO or CTO appointment'; end if;
  elsif not has_role('sys_admin') then
    raise exception 'Only a System Administrator may revoke a role grant';
  end if;
  if v_revoked is not null then raise exception 'This role grant no longer exists'; end if;   -- a second, later or simultaneous revocation changes nothing
  if v_role = 'sys_admin' then
    select count(*) into v_active_sysadmins from user_roles where role = 'sys_admin' and revoked_at is null;
    if v_active_sysadmins <= 1 then
      raise exception 'Can''t revoke the last System Administrator — the system would have nobody left to manage users or roles';
    end if;
  end if;
  if v_user_id = auth.uid() then
    raise exception 'You can''t revoke your own role — ask another System Administrator to do it';
  end if;
  update user_roles set revoked_at = now() where id = p_role_grant_id and revoked_at is null;
end;
$$;
revoke all on function public.revoke_role_grant(uuid) from public, anon;
grant execute on function public.revoke_role_grant(uuid) to authenticated;
