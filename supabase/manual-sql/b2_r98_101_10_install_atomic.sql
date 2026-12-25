-- OWNER-RUN. CHANGES THE DATABASE. GENERATED FILE: do not edit; regenerate with  node scripts/build-b2-install-atomic.mjs  (the check  node scripts/build-b2-install-atomic.mjs --check  needs no database).
-- Installs Batch 2 rows 98 to 101 in ONE TRANSACTION: if the preflight guard, any statement, or the final verification fails, NOTHING is installed (the error aborts before COMMIT).
--   embedded unchanged: supabase/migrations/20270126001000_handover_authority.sql  (23653 bytes, sha256 00da486abfc5e475ce43a935058438e50c79baa36353526145d8bb33041c26b1)
--   embedded unchanged: supabase/migrations/20270126001100_commercial_decision_guard.sql  (15521 bytes, sha256 ccc867df169d5b52c51964061a574ce5985bae895809772e002ec1da30a8aeec)
--   embedded unchanged: supabase/migrations/20270126001200_equipment_single_demand.sql  (56314 bytes, sha256 5a4927a02b06494b05045b2bb0450d323e0f7c6a87b8a981745a76f14cd01ac4)
--   embedded unchanged: supabase/migrations/20270126001300_warehouse_scope_and_transfer_receipt.sql  (24481 bytes, sha256 4e6d7e2ccb442b9cbef1d4ed03d105d63ece82e3f916138bf19842d20259f1a9)
-- GUARD: the preflight's 'check' rows (b2_r98_101_00_preflight_readonly.sql, embedded verbatim) must all say OK: rows 93 to 97 and R0A installed, Sales/Projects/Inventory present, exactly one active global CEO and one
--   active global CTO (or an empty database). A STOP raises and changes nothing. Read the preflight's 'review' rows yourself first: this file does not.
-- FINAL CHECK: the verification file (b2_r98_101_20_verify_readonly.sql, embedded verbatim): every row must say PASS (row 107 may say WARN when the installing role cannot add the guard on auth.users).
-- A repeat is safe (every statement is create or replace / if not exists / guarded). NOT a recovery: use b2_r98_101_90_forward_recovery.sql for that. No migration-history row is written, nothing is switched on.
-- HOW: paste the whole file into the SQL editor and run it ONCE. The last statement runs only AFTER the commit succeeded. An error at any point means nothing was installed.
begin;

do $guard$
declare bad text; n int;
begin
  select count(*), string_agg('row ' || row_no || ': ' || result, E'\n' order by row_no) into n, bad from (
-- Batch 2, rows 98 to 101 (handover authority, commercial decision guard, equipment single demand, warehouse scope and transfer receipt): READ-ONLY preflight. Changes nothing.
-- Run it before migrations 20270126001000, 20270126001100, 20270126001200 and 20270126001300, in that order. 'check' rows must say OK; a row that says STOP means apply nothing.
-- 'review' rows are not stop conditions: they say what the new rules will meet in the data. Nothing here is changed, merged or removed by the migrations: no backfill, no mass merge.
select 1 as row_no, 'check' as kind, 'the baseline is installed: rows 93 to 97 (policy closeout) and R0A (approval decision identity)' as check_name,
       case when to_regprocedure('public.payroll_release_exception_request(uuid, text)') is not null and to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null
            then 'OK' else 'STOP: install rows 93 to 97 and R0A first (docs/launch-refinement-install-order.md)' end as result
union all select 2, 'check', 'the tables and functions rows 98 to 101 replace exist (Sales, Projects and Inventory are installed)',
       case when to_regclass('public.proj_handovers') is not null and to_regclass('public.crm_approvals') is not null and to_regclass('public.inv_requests') is not null
                 and to_regclass('public.inv_request_lines') is not null and to_regclass('public.inv_reservations') is not null and to_regclass('public.inv_transfers') is not null
                 and to_regprocedure('public.proj_lock_handover(uuid)') is not null and to_regprocedure('public.crm_decide_approval(uuid, text, text)') is not null
                 and to_regprocedure('public.proj_dp_release(uuid, uuid[])') is not null and to_regprocedure('public.inv_transfer_receive(uuid, uuid, text, jsonb, text)') is not null
            then 'OK' else 'STOP: an earlier Sales, Projects or Inventory migration is missing' end
union all select 3, 'information', 'rows 98 to 101 already installed (a repeat is safe: every statement is create or replace or if not exists)',
       (to_regprocedure('public.proj_dp_declare_same(uuid, uuid, jsonb)') is not null)::text
union all select 4, 'review', 'handovers waiting on a person (submitted or with a PM): from now on the Sales founder of the company can also read, resubmit and withdraw them',
       (select count(*)::text from proj_handovers where status in ('submitted', 'pm_assigned', 'clarification_requested'))
union all select 5, 'review', 'commercial approvals still pending (a second, different decision on the same one is refused from now on)',
       (select count(*)::text from crm_approvals where state = 'pending')
union all select 6, 'review', 'Tracker hardware lines already released that share an item with an imported Sales request line on the same project (possible doubled demand; the migration does NOT merge or remove anything: the owner or PM uses "Declare same" where it really is one requirement)',
       (select count(*)::text from proj_dp_lines l join proj_dp_items i on i.id = l.item_id
         where l.section = 'hardware' and l.inv_item_id is not null and l.removed_at is null and i.source_key like 'tech:%'
           and exists (select 1 from inv_requests q join inv_request_lines rl on rl.request_id = q.id
               where q.project_id = l.project_id and q.source = 'sales_handover' and rl.item_id = l.inv_item_id and rl.status <> 'cancelled'))
union all select 7, 'review', 'project equipment requests in progress whose every line is cancelled (shown as in progress; they settle the next time a line or a return changes)',
       (select count(*)::text from inv_requests q where q.kind = 'project' and q.status = 'in_progress'
          and not exists (select 1 from inv_request_lines l where l.request_id = q.id and l.status <> 'cancelled'))
union all select 8, 'review', 'warehouse transfers on the way now (receiving needs an explicit list or "everything" from now on; the web build sends it)',
       (select count(*)::text from inv_transfers where status = 'in_transit')
union all select 9, 'review', 'project units recorded as missing (finding one now closes its project reservation once)',
       (select count(*)::text from inv_units where lifecycle = 'missing' and custody_kind = 'project')
union all select 10, 'check', 'founder binding: exactly one ACTIVE GLOBAL CEO (no company, no country) with an active account (an empty database with no role grants is fine: there is nobody to bind)',
       case when not exists (select 1 from user_roles where revoked_at is null) then 'OK (nothing to bind)'
            when (select count(*) from user_roles r join profiles p on p.id = r.user_id and p.account_status = 'active' where r.role = 'ceo' and r.revoked_at is null and r.company_id is null and r.country_code is null) = 1
             and (select count(*) from user_roles where role = 'ceo' and revoked_at is null and company_id is null and country_code is null) = 1 then 'OK'
            else 'STOP: found ' || (select count(*) from user_roles where role = 'ceo' and revoked_at is null and company_id is null and country_code is null)::text
                 || ' active global CEO grant(s) (or the holder is not active). Resolve with the owner before installing: the install refuses to bind a missing, doubled or ambiguous post' end
union all select 11, 'check', 'founder binding: exactly one ACTIVE GLOBAL CTO (no company, no country) with an active account',
       case when not exists (select 1 from user_roles where revoked_at is null) then 'OK (nothing to bind)'
            when (select count(*) from user_roles r join profiles p on p.id = r.user_id and p.account_status = 'active' where r.role = 'cto' and r.revoked_at is null and r.company_id is null and r.country_code is null) = 1
             and (select count(*) from user_roles where role = 'cto' and revoked_at is null and company_id is null and country_code is null) = 1 then 'OK'
            else 'STOP: found ' || (select count(*) from user_roles where role = 'cto' and revoked_at is null and company_id is null and country_code is null)::text
                 || ' active global CTO grant(s) (or the holder is not active). Resolve with the owner before installing' end
union all select 12, 'check', 'founder binding: the same account does not hold both posts and neither holder is a duplicate of the other (ambiguous)',
       case when exists (select 1 from user_roles a join user_roles b on b.user_id = a.user_id and b.role = 'cto' and b.revoked_at is null and b.company_id is null and b.country_code is null
                          where a.role = 'ceo' and a.revoked_at is null and a.company_id is null and a.country_code is null)
            then 'STOP: one account holds both global posts' else 'OK' end
union all select 13, 'review', 'THE ACCOUNT THE INSTALL WILL BIND AS GLOBAL CEO (the owner confirms this is the intended person; nothing is hard-coded)',
       coalesce((select string_agg(u.email, ', ') from user_roles r join auth.users u on u.id = r.user_id where r.role = 'ceo' and r.revoked_at is null and r.company_id is null and r.country_code is null), 'none')
union all select 14, 'review', 'THE ACCOUNT THE INSTALL WILL BIND AS GLOBAL CTO (the owner confirms this is the intended person)',
       coalesce((select string_agg(u.email, ', ') from user_roles r join auth.users u on u.id = r.user_id where r.role = 'cto' and r.revoked_at is null and r.company_id is null and r.country_code is null), 'none')
union all select 15, 'review', 'historical duplicate ACTIVE grants (same person, role, company and country): left exactly as they are; from now on a new identical grant is refused and two at the same moment leave one',
       (select count(*)::text from (select 1 from user_roles where revoked_at is null group by user_id, role, company_id, country_code having count(*) > 1) d)
union all select 16, 'review', 'scoped country CEO or CTO appointments that exist now (kept; a country title never confers a global right)',
       (select count(*)::text from user_roles where role in ('ceo', 'cto') and revoked_at is null and company_id is not null)
union all select 17, 'information', 'the installing role may add the account-deletion guard on auth.users (if false the install keeps going with a warning and the profile, employee and role guards still apply; the owner then adds that guard with the owner recovery file)',
       has_table_privilege(current_user, 'auth.users', 'trigger')::text
order by 1
  ) q where kind = 'check' and result not like 'OK%';
  if n > 0 then raise exception 'STOP (nothing was changed): % preflight check(s) are not OK:%', n, E'\n' || bad; end if;
end
$guard$;

-- ===== BEGIN MIGRATION 20270126001000_handover_authority.sql (23653 bytes, sha256 00da486abfc5e475ce43a935058438e50c79baa36353526145d8bb33041c26b1) =====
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
-- ===== END MIGRATION 20270126001000_handover_authority.sql =====

-- ===== BEGIN MIGRATION 20270126001100_commercial_decision_guard.sql (15521 bytes, sha256 ccc867df169d5b52c51964061a574ce5985bae895809772e002ec1da30a8aeec) =====
-- Batch 2, row 99. Commercial approvals: exactly one recorded outcome when two reviewers decide the same pending request (SALES-01 / SALES-07 / SALES-13).
--
-- Before: crm_decide_approval read the request without a lock, checked "pending", then updated with no state guard. Two valid founders deciding
-- opposite ways at once both passed the check; both calls succeeded and the later write replaced the earlier decision (actor, reason and
-- timeline event disagreeing). The estimate path (crm_quote_decide_approval) calls the same function but validated the reviewed version before
-- any lock.
-- Now: the request row is locked once the caller is known to be a founder of the company; the first decision wins; a repeat of the SAME decision by
-- the SAME person (a lost response, a double click) is a quiet no-op; anyone else is told what is already recorded, by whom and when, and nothing
-- is overwritten or logged a second time. Nothing about who may decide, the per-company policy, the version binding or the issued document changes.
-- A request blocked by another request names it (reference, revision, who asked) and carries its id in the error hint so the page can link it only
-- when the reader may open it.
-- Additive: create or replace of existing functions (ACLs unchanged).

-- A person's display name for a message (internal helper, not callable by app roles).
create or replace function crm_person_name(p_user_id uuid)
returns text
language sql stable security definer
set search_path = public
as $$
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) from profiles p where p.id = p_user_id;
$$;
revoke all on function crm_person_name(uuid) from public, anon, authenticated;

create or replace function crm_decide_approval(p_approval_id uuid, p_state text, p_instruction text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare a crm_approvals; v_policy text; v_instruction text := nullif(btrim(p_instruction), '');
begin
  perform crm_require_user();
  select * into a from crm_approvals where id = p_approval_id;
  if not found or not crm_has_access(a.company_id) then
    raise exception 'Approval request not found' using errcode = 'P0002';
  end if;
  if not crm_is_founder(a.company_id) then
    raise exception 'Only a founder can decide a commercial approval' using errcode = '42501';
  end if;
  select approval_policy into v_policy from crm_company_settings where company_id = a.company_id;
  if coalesce(v_policy, 'not_configured') <> 'required' then
    raise exception 'Commercial approval rules are not configured for this company. Nothing can be approved yet.'
      using errcode = '23514';
  end if;
  if p_state not in ('approved', 'changes_requested') then
    raise exception 'Decision must be approved or changes_requested' using errcode = '22023';
  end if;
  -- Serialise with any competing decision, then judge the state that is actually recorded.
  select * into a from crm_approvals where id = p_approval_id for update;
  if a.state <> 'pending' then
    if a.decided_by = auth.uid() and a.state = p_state and coalesce(a.instruction, '') = coalesce(v_instruction, '') then
      return;                                                                    -- the same decision repeated: already recorded, nothing more to do
    end if;
    raise exception 'This request has already been decided: % by % on %. Nothing was changed.',
      case a.state when 'approved' then 'approved' else 'sent back for changes' end,
      coalesce(crm_person_name(a.decided_by), 'another founder'),
      to_char(a.decided_at at time zone 'Asia/Dubai', 'DD Mon YYYY HH24:MI')
      using errcode = '23514';
  end if;
  if p_state = 'changes_requested' and v_instruction is null then
    raise exception 'Say what needs to change' using errcode = '22023';
  end if;
  update crm_approvals set state = p_state, decided_by = auth.uid(), decided_at = now(), instruction = v_instruction
   where id = a.id and state = 'pending';
  perform crm_log_event(a.opportunity_id, a.company_id, 'approval', 'pending', p_state, v_instruction);
end;
$$;

create or replace function crm_quote_decide_approval(p_approval uuid, p_state text, p_instruction text, p_seen_hash text) returns void
language plpgsql security definer
set search_path = public
as $$
declare a crm_approvals; v_hash text;
begin
  perform crm_require_user();
  select * into a from crm_approvals where id = p_approval;
  if not found or not crm_has_access(a.company_id) then raise exception 'Approval request not found' using errcode = 'P0002'; end if;
  if a.quote_content_hash is null or a.proposal_id is null then raise exception 'This approval is not tied to a quotation version' using errcode = '23514'; end if;
  if crm_is_founder(a.company_id) then
    select * into a from crm_approvals where id = p_approval for update;       -- the version is judged against the request as it is now, not as it was when this call began
  end if;
  if p_state = 'approved' and a.state = 'pending' then
    v_hash := crm_quote_content_hash(a.proposal_id);
    if p_seen_hash is distinct from v_hash or a.quote_content_hash is distinct from v_hash then
      raise exception 'This quotation changed after you opened it. Review the latest version; a fresh approval request is needed' using errcode = '23514';
    end if;
  end if;
  perform set_config('enginious.quote_decide', '1', true);
  perform crm_decide_approval(p_approval, p_state, p_instruction);
  perform set_config('enginious.quote_decide', '', true);
end;
$$;

create or replace function crm_request_approval(p_opportunity_id uuid, p_proposal_id uuid default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare v crm_opportunities; v_policy text; v_id uuid; b record;
begin
  v := crm_lock_opportunity(p_opportunity_id);
  perform crm_require_owner_or_founder(v);
  select approval_policy into v_policy from crm_company_settings where company_id = v.company_id;
  if coalesce(v_policy, 'not_configured') = 'not_configured' then
    raise exception 'Commercial approval rules are not configured for this company. Nothing can be approved yet.'
      using errcode = '23514';
  elsif v_policy = 'not_required' then
    raise exception 'The founders decided commercial approval is not required for this company' using errcode = '23514';
  end if;
  select ap.id, ap.proposal_id, ap.requested_by, ap.requested_at, q.reference, q.revision into b
    from crm_approvals ap left join crm_quotations q on q.proposal_id = ap.proposal_id
   where ap.opportunity_id = v.id and ap.state = 'pending' order by ap.requested_at limit 1;
  if found then
    raise exception 'An approval request is already waiting for a decision%',
      case when b.reference is not null then format(': %s revision %s, asked for by %s on %s', b.reference, b.revision,
             coalesce(crm_person_name(b.requested_by), 'a colleague'), to_char(b.requested_at at time zone 'Asia/Dubai', 'DD Mon YYYY'))
           else format(', asked for by %s on %s', coalesce(crm_person_name(b.requested_by), 'a colleague'),
             to_char(b.requested_at at time zone 'Asia/Dubai', 'DD Mon YYYY')) end
      using errcode = '23514', hint = 'blocking_approval=' || b.id || ';proposal=' || coalesce(b.proposal_id::text, '');
  end if;
  if p_proposal_id is not null and not exists (select 1 from crm_proposals where id = p_proposal_id and opportunity_id = v.id) then
    raise exception 'That proposal does not belong to this opportunity' using errcode = '22023';
  end if;
  insert into crm_approvals (opportunity_id, company_id, proposal_id, requested_by)
  values (v.id, v.company_id, p_proposal_id, auth.uid()) returning id into v_id;
  perform crm_log_event(v.id, v.company_id, 'approval', null, 'requested');
  return v_id;
end;
$$;

-- =====================================================================================================================================
-- SALES-08 (owner decision, closeout): balance the final instalment of a new all-percentage schedule. Only the issuing function changes; its access is unchanged
-- (create or replace keeps it). Previously issued estimates are frozen snapshots and are not recomputed.
-- =====================================================================================================================================
create or replace function public.crm_quote_build_content(p_proposal uuid, p_issue_date date, p_assets jsonb default null)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  q crm_quotations; co companies; org crm_organisations; opp crm_opportunities; s record; l record;
  v_minor integer; v_si integer := 0; v_li integer; v_pin jsonb; v_logo jsonb; v_lines jsonb; v_sections jsonb := '[]'::jsonb;
  v_net numeric; v_vat numeric; v_rate numeric; v_kind text; v_label text;
  s_net numeric; s_vat numeric; t_net numeric := 0; t_vat numeric := 0; v_img jsonb; f crm_files; v_ms jsonb; m jsonb; v_amount numeric; v_n int; v_np int; v_sum numeric; v_bal boolean; v_cum numeric := 0; v_i int := 0; v_mask text;
begin
  select * into q from crm_quotations where proposal_id = p_proposal;
  select * into co from companies where id = q.company_id;
  select * into org from crm_organisations where id = q.bill_to_org_id;
  select * into opp from crm_opportunities where id = q.opportunity_id;
  v_minor := crm_quote_minor_units(q.currency);
  for s in select * from crm_quotation_sections where proposal_id = p_proposal order by position, id loop
    v_lines := '[]'::jsonb; s_net := 0; s_vat := 0; v_si := v_si + 1; v_li := 0;
    for l in select * from crm_quotation_lines where section_id = s.id order by position, id loop
      v_li := v_li + 1;
      v_kind := coalesce(l.vat_kind, q.vat_kind); v_label := coalesce(l.vat_label, q.vat_label);
      v_rate := case when v_kind = 'rate' then coalesce(l.vat_rate, q.vat_rate) else null end;
      v_net := round(l.quantity * l.unit_price, v_minor);
      v_vat := round(v_net * coalesce(v_rate, 0) / 100, v_minor);
      s_net := s_net + v_net; s_vat := s_vat + v_vat;
      v_img := null;
      if l.image_file_id is not null then
        select * into f from crm_files where id = l.image_file_id;
        if p_assets is not null then
          v_pin := p_assets->'lines'->(l.id::text);
          v_img := jsonb_build_object('file_id', f.id, 'bucket', 'quotation-assets', 'storage_path', v_pin->>'path', 'sha256', v_pin->>'sha256',
                                      'mime_type', v_pin->>'mime_type', 'original_name', f.original_name, 'size_bytes', f.size_bytes);
        else
          v_img := jsonb_build_object('file_id', f.id, 'bucket', 'crm-files', 'storage_path', f.storage_path, 'sha256', null,
                                      'mime_type', f.mime_type, 'original_name', f.original_name, 'size_bytes', f.size_bytes);
        end if;
      end if;
      v_lines := v_lines || jsonb_build_object(
        'number', v_si || '.' || v_li, 'description', l.description, 'image', v_img, 'unit', l.unit,
        'quantity', trim_scale(l.quantity)::text, 'unit_price', trim_scale(l.unit_price)::text,
        'vat', jsonb_build_object('kind', v_kind, 'label', v_label, 'rate', case when v_rate is null then null else trim_scale(v_rate)::text end),
        'amount_net', to_char(v_net, 'FM999999999999990.00'), 'vat_amount', to_char(v_vat, 'FM999999999999990.00'),
        'amount_gross', to_char(v_net + v_vat, 'FM999999999999990.00'));
    end loop;
    t_net := t_net + s_net; t_vat := t_vat + s_vat;
    v_sections := v_sections || jsonb_build_object('number', v_si::text, 'title', s.title, 'lines', v_lines,
      'subtotal_net', to_char(s_net, 'FM999999999999990.00'), 'subtotal_vat', to_char(s_vat, 'FM999999999999990.00'),
      'subtotal_gross', to_char(s_net + s_vat, 'FM999999999999990.00'));
  end loop;
  if p_assets is not null then
    v_logo := p_assets->'logo';
    if v_logo is not null and jsonb_typeof(v_logo) = 'object' and co.logo_path is not null then
      v_logo := jsonb_build_object('bucket', 'quotation-assets', 'storage_path', v_logo->>'path', 'sha256', v_logo->>'sha256', 'mime_type', v_logo->>'mime_type');
    else v_logo := null; end if;
  elsif co.logo_path is not null then
    v_logo := jsonb_build_object('bucket', 'company-logos', 'storage_path', co.logo_path, 'sha256', null, 'mime_type', null);
  end if;
  v_ms := '[]'::jsonb;
  -- SALES-08 (owner decision, closeout): a NEW schedule made only of percentages that total exactly 100 gives every instalment but the last its percentage of the total including VAT,
  -- rounded half up in the currency's minor units, and gives the LAST instalment the remainder, so the instalments always add up to the total. An earlier instalment is capped at what is
  -- still unpaid, so no instalment is ever negative. Fixed amounts, mixed schedules and schedules that do not total 100 are left exactly as before; an estimate already issued keeps
  -- the amounts frozen in its snapshot (this runs only when an estimate is issued). The amount text carries the currency's own minor units (0, 2 or 3 digits).
  v_mask := 'FM999999999999990' || case when v_minor > 0 then '.' || repeat('0', v_minor) else '' end;
  select count(*), count(*) filter (where x->>'kind' = 'percent'), coalesce(sum((x->>'value')::numeric) filter (where x->>'kind' = 'percent'), 0)
    into v_n, v_np, v_sum from jsonb_array_elements(q.milestones) x;
  v_bal := v_n > 0 and v_np = v_n and v_sum = 100;
  for m in select * from jsonb_array_elements(q.milestones) loop
    v_i := v_i + 1;
    if m->>'kind' = 'percent' then
      v_amount := round((t_net + t_vat) * (m->>'value')::numeric / 100, v_minor);
      if v_bal then
        v_amount := greatest(case when v_i = v_n then (t_net + t_vat) - v_cum else least(v_amount, (t_net + t_vat) - v_cum) end, 0);
        v_cum := v_cum + v_amount;
      end if;
    else
      v_amount := (m->>'value')::numeric;
    end if;
    v_ms := v_ms || jsonb_build_object('label', m->>'label', 'kind', m->>'kind', 'value', m->>'value', 'due', m->>'due', 'amount', to_char(v_amount, v_mask));
  end loop;
  return jsonb_build_object(
    'schema_version', 1,
    'reference', q.reference, 'revision', q.revision, 'issue_date', p_issue_date, 'validity_date', q.validity_date,
    'enquiry', jsonb_build_object('reference', opp.reference, 'title', opp.title),
    'issuer', jsonb_build_object('company_id', co.id, 'legal_name', co.legal_name, 'trn', co.trn, 'address', co.address, 'phone', co.phone,
                                 'email', co.email, 'website', co.website, 'logo', v_logo, 'country_code', co.country_code),
    'bill_to', jsonb_build_object('organisation_id', org.id, 'name', org.name, 'address', org.place, 'country_code', org.country_code,
                                  'vat_trn', org.vat_trn, 'trade_licence_no', org.trade_licence_no),
    'currency', q.currency, 'minor_units', v_minor,
    'vat', jsonb_build_object('kind', q.vat_kind, 'label', q.vat_label, 'rate', case when q.vat_kind = 'rate' then trim_scale(q.vat_rate)::text end),
    'sections', v_sections,
    'totals', jsonb_build_object('net', to_char(t_net, 'FM999999999999990.00'), 'vat', to_char(t_vat, 'FM999999999999990.00'),
                                 'gross', to_char(t_net + t_vat, 'FM999999999999990.00')),
    'milestones', v_ms,
    'exclusions', q.exclusions,
    'terms', jsonb_build_object('label', q.terms_label, 'clauses', q.terms));
end;
$$;
-- ===== END MIGRATION 20270126001100_commercial_decision_guard.sql =====

-- ===== BEGIN MIGRATION 20270126001200_equipment_single_demand.sql (56314 bytes, sha256 5a4927a02b06494b05045b2bb0450d323e0f7c6a87b8a981745a76f14cd01ac4) =====
-- Batch 2, row 100. One equipment requirement stays one (PROJ-01 / PROJ-05 / INVOPS-02/03 groundwork).
--
-- 1. proj_dp_release: a plan hardware line that came from an accepted-handover technology (plan row source_key 'tech:<name>') and names the same stock item as an
--    imported request line of that technology is LINKED to that line instead of adding a second one (six stay six; a quantity revised in the plan follows to the
--    request line while it is still a draft). Anything not provable that way stays a separate requirement, so a second independent six gives twelve.
--    A retired stock item now names the exact plan line and releases nothing.
-- 2. inv_import_handover_internal: a late import (Inventory switched on after the Tracker was released) skips the imported lines the plan already released.
-- 3. proj_dp_declare_same: the explicit, single-line way for the Project Manager to say "this plan line and that request line are the same requirement" when the
--    relationship cannot be inferred. Nothing is merged or removed unless the Project Manager asks, and never once the warehouse has the request.
-- Additive: create or replace of existing functions (ACLs unchanged) plus one new function.

create or replace function proj_dp_release(p_project_id uuid, p_item_ids uuid[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v proj_projects; it proj_dp_items; ln proj_dp_lines;
  v_tasks integer := 0; v_equipment integer := 0; v_already integer := 0; v_external integer := 0; v_deps integer := 0; v_skipped jsonb := '[]'::jsonb;
  v_task uuid; v_request uuid; v_req_line uuid; v_assignee uuid; v_due date; v_title text; v_route text; v_want uuid[]; v_have uuid[];
  v_shared uuid; v_shared_qty numeric; v_linked integer := 0; v_iname text; v_istatus text; v_cands integer; v_siblings integer; v_ambiguous jsonb := '[]'::jsonb;
begin
  v := proj_lock_project(p_project_id);
  perform proj_require_open_project(v);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager, a temporary project leader or a founder can release the plan' using errcode = '42501'; end if;

  for it in select * from proj_dp_items i where i.project_id = v.id and i.removed_at is null and (p_item_ids is null or i.id = any (p_item_ids)) order by i.sort_order, i.item_key loop
    for ln in select * from proj_dp_lines l where l.item_id = it.id and l.removed_at is null order by l.sort_order, l.line_key for update loop
      if ln.released_at is not null then v_already := v_already + 1; continue; end if;
      v_due := coalesce(ln.needed_by, it.needed_by);
      if ln.section = 'hardware' then
        v_route := coalesce(ln.supply_route, 'inventory');
        if v_route <> 'inventory' then
          -- Bought, rented or supplied by the client: followed in the plan, never a Warehouse request.
          v_external := v_external + 1; continue;
        end if;
        if ln.inv_item_id is null then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'Choose the stock item for this hardware line first'); continue;
        end if;
        if to_regclass('public.inv_requests') is null then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'Inventory is not installed here'); continue;
        end if;
        -- The same requirement may already be requested from the accepted handover. That is provable only through the plan row that was brought in FROM that technology
        -- (source_key 'tech:<name>'), the same stock item, and an imported request line of that technology that no plan line owns yet. A matching item, label, quantity or date
        -- alone never proves it: such a line stays a separate requirement (see proj_dp_declare_same for the explicit choice).
        v_shared := null;
        if it.source_key like 'tech:%' then
          -- ONE-TO-ONE only: exactly one imported request line of that technology and stock item that no plan line owns, AND exactly one plan line of that technology and
          -- stock item (released or not: a sibling already released as its own requirement still makes the pair ambiguous). Two of either is ambiguous: nothing is linked, nothing is discarded, the plan line is released as its own requirement (the safe default)
          -- and it is reported so the Project Manager can say "Same requirement" for the pair that really is one.
          execute $q$select count(*) from inv_request_lines l join inv_requests q on q.id = l.request_id
                      where q.project_id = $1 and q.source = 'sales_handover' and q.status <> 'cancelled' and l.status = 'open' and l.item_id = $2
                        and l.technology_snapshot is not null and lower(btrim(l.technology_snapshot->>'name')) = $3
                        and not exists (select 1 from proj_dp_lines x where x.request_line_id = l.id)$q$ into v_cands using v.id, ln.inv_item_id, substr(it.source_key, 6);
          select count(*) into v_siblings from proj_dp_lines x join proj_dp_items xi on xi.id = x.item_id
           where x.project_id = v.id and x.removed_at is null and x.section = 'hardware' and coalesce(x.supply_route, 'inventory') = 'inventory'
             and x.inv_item_id = ln.inv_item_id and xi.removed_at is null and xi.source_key = it.source_key;
          if v_cands = 1 and v_siblings = 1 then
            execute $q$select l.id, l.qty from inv_request_lines l join inv_requests q on q.id = l.request_id
                        where q.project_id = $1 and q.source = 'sales_handover' and q.status <> 'cancelled' and l.status = 'open' and l.item_id = $2
                          and l.technology_snapshot is not null and lower(btrim(l.technology_snapshot->>'name')) = $3
                          and not exists (select 1 from proj_dp_lines x where x.request_line_id = l.id)
                        order by l.sort_order, l.id limit 1 for update of l$q$
              into v_shared, v_shared_qty using v.id, ln.inv_item_id, substr(it.source_key, 6);
          elsif v_cands >= 1 then
            v_ambiguous := v_ambiguous || jsonb_build_object('line', ln.line_key, 'line_id', ln.id, 'reason', 'More than one line could be the same requirement, so nothing was linked. Both are kept. If two of them are one requirement, choose Same requirement on the plan line.');
          end if;
        end if;
        if v_shared is not null then
          if ln.qty is not null and ln.qty <> v_shared_qty then
            if proj_dp_line_booked(v_shared) then
              v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', format('This is already requested from the accepted handover, and the warehouse has it at %s. Change the quantity on the Equipment tab, or make the plan match', v_shared_qty::text));
              continue;
            end if;
            execute 'select inv_update_request_line($1, $2)' using v_shared, ln.qty;
          end if;
          update proj_dp_lines set request_line_id = v_shared, released_at = now(), updated_at = now() where id = ln.id;
          v_linked := v_linked + 1;
          continue;
        end if;
        execute 'select name, status from inv_items where id = $1' into v_iname, v_istatus using ln.inv_item_id;
        if v_istatus = 'retired' then
          -- Nothing is released (this whole call is one transaction); the saved plan is untouched.
          raise exception 'Line % (%): the stock item "%" is retired, so nothing was released. Choose another stock item for that line, then release again.', ln.line_key, left(ln.description, 60), v_iname
            using errcode = '23514', detail = ln.line_key;
        end if;
        if v_request is null then
          execute 'select id from inv_requests where project_id = $1 and status = ''draft'' order by (source = ''sales_handover'') desc, created_at desc limit 1' into v_request using v.id;
          if v_request is null then
            execute 'select inv_create_request(''project'', $1, null, $2)' into v_request using v.id, 'Delivery plan';
          end if;
        end if;
        execute 'select inv_add_request_line($1, $2, $3, $4)' into v_req_line using v_request, ln.inv_item_id, coalesce(ln.qty, 1), left(it.item_key || ' ' || it.title || ': ' || ln.description, 500);
        update proj_dp_lines set request_line_id = v_req_line, released_at = now(), updated_at = now() where id = ln.id;
        v_equipment := v_equipment + 1;
      else
        v_assignee := coalesce(ln.assignee_id, it.owner_id);
        if v_assignee is null then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'Name who does this line, or give the deliverable an accountable owner'); continue;
        end if;
        if not proj_dp_active_member(v.id, v_assignee) then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'The person named is no longer on the project'); continue;
        end if;
        if ln.start_date is not null and v_due is not null and v_due < ln.start_date then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'The due date is before the start date'); continue;
        end if;
        if ln.milestone_id is not null and not exists (select 1 from proj_milestones m where m.id = ln.milestone_id and m.project_id = v.id and m.status <> 'cancelled') then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'The milestone chosen is no longer in use'); continue;
        end if;
        v_title := left(it.title || ': ' || ln.description, 200);
        v_task := proj_create_task(v.id, jsonb_build_object(
          'title', v_title, 'assignee_id', v_assignee, 'due_date', v_due, 'start_date', ln.start_date, 'milestone_id', ln.milestone_id,
          'description', left(concat_ws(E'\n', 'Project Plan ' || it.item_key || ' / ' || ln.line_key || ' (' || proj_dp_section_label(ln.section) || ')',
                                         nullif('Zone: ' || it.zone, 'Zone: '), nullif('Specifications: ' || coalesce(it.specs, ''), 'Specifications: '), ln.notes), 4000)));
        update proj_dp_lines set task_id = v_task, released_at = now(), updated_at = now() where id = ln.id;
        v_tasks := v_tasks + 1;
      end if;
    end loop;
    if it.released_at is null and exists (select 1 from proj_dp_lines l where l.item_id = it.id and l.released_at is not null) then
      update proj_dp_items set released_at = now(), released_by = auth.uid(), updated_at = now() where id = it.id;
    end if;
  end loop;

  -- Dependencies between lines become task dependencies as soon as BOTH tasks exist. This looks at EVERY released line of the project, not only the activations selected for this
  -- release: a prerequisite released after its dependent task (in another activation) is connected by the release that created its task. Dependencies added directly to a task are kept.
  for ln in select l.* from proj_dp_lines l where l.project_id = v.id and l.removed_at is null and l.task_id is not null and cardinality(l.depends_on) > 0
                order by l.sort_order, l.line_key loop
    select coalesce(array_agg(x.task_id), '{}'::uuid[]) into v_want from proj_dp_lines x where x.id = any (ln.depends_on) and x.removed_at is null and x.task_id is not null;
    if cardinality(v_want) = 0 then continue; end if;
    v_have := coalesce((select array_agg(d.depends_on_task_id) from proj_task_dependencies d where d.task_id = ln.task_id), '{}'::uuid[]);
    if v_want <@ v_have then continue; end if;
    begin
      perform proj_set_task_dependencies(ln.task_id, v_want || v_have);
      v_deps := v_deps + 1;
    exception when others then
      v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'Dependency not applied: ' || sqlerrm);
    end;
  end loop;

  if v_tasks + v_equipment + v_linked + v_deps > 0 then perform proj_dp_touch(v.id); end if;
  return jsonb_build_object('tasks', v_tasks, 'equipment', v_equipment, 'linked', v_linked, 'already', v_already, 'external', v_external, 'dependencies', v_deps, 'skipped', v_skipped, 'ambiguous', v_ambiguous, 'request_id', v_request);
end;
$$;

create or replace function inv_import_handover_internal(p_project_id uuid, p_actor uuid)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  pr proj_projects;
  h proj_handovers;
  v_existing uuid;
  v_req inv_requests;
  v_enabled boolean;
  v_plan jsonb := '{}'::jsonb;
  w record;
  e jsonb;
  v_tid uuid;
  v_qty numeric;
  v_unmatched text[] := '{}';
  v_matched integer := 0;
  v_note text;
  v_detail text;
  v_lines jsonb;
  v_merged integer := 0;
  v_lid uuid;
  v_item uuid;
  v_ambig integer := 0;
begin
  select * into pr from proj_projects where id = p_project_id;
  if not found then raise exception 'Project not found' using errcode = 'P0002'; end if;
  perform 1 from proj_projects where id = p_project_id for update;                 -- the same project lock the Tracker release takes: import and release never interleave
  if pr.kind <> 'client' or pr.crm_opportunity_id is null then
    raise exception 'Only a project that came from a Sales handover has a handover to import' using errcode = '23514';
  end if;
  select id into v_existing from inv_requests where project_id = pr.id and source = 'sales_handover' and source_ref = pr.crm_opportunity_id;
  if found then return v_existing; end if;
  select * into h from proj_handovers where id = pr.handover_id;
  if not found then
    insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
    values (pr.company_id, pr.id, pr.crm_opportunity_id, 'nothing_to_import', 'The project has no handover record');
    return null;
  end if;
  select is_enabled into v_enabled from inv_company_settings where company_id = pr.company_id;
  if v_enabled is not true then
    insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
    values (pr.company_id, pr.id, pr.crm_opportunity_id, 'nothing_to_import', 'Inventory is not set up or is switched off for this company. The project manager can import the equipment later');
    return null;
  end if;
  if jsonb_array_length(h.technologies) = 0 then
    insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
    values (pr.company_id, pr.id, pr.crm_opportunity_id, 'nothing_to_import', 'The handover lists no technologies');
    return null;
  end if;

  if h.install_start is not null then v_plan := v_plan || jsonb_build_object('install_start', h.install_start::text); end if;
  if h.event_start is not null then v_plan := v_plan || jsonb_build_object('show_start', h.event_start::text); end if;
  if h.event_end is not null then v_plan := v_plan || jsonb_build_object('show_end', (h.event_end + 1)::text); end if;
  select * into w from inv_plan_window(v_plan, h.site_timezone);
  insert into inv_requests (company_id, code, kind, project_id, requested_by, status, title, timezone, plan, needed_from, needed_until,
                            expected_return_at, source, source_ref)
  values (pr.company_id, inv_next_code(pr.company_id, 'request'), 'project', pr.id, coalesce(p_actor, auth.uid(), pr.pm_user_id), 'draft',
          'Equipment from the Sales handover', h.site_timezone, w.o_plan, w.o_from, w.o_until, w.o_return, 'sales_handover', pr.crm_opportunity_id)
  on conflict (project_id, source_ref) where source = 'sales_handover' do nothing
  returning * into v_req;
  if v_req.id is null then
    select id into v_existing from inv_requests where project_id = pr.id and source = 'sales_handover' and source_ref = pr.crm_opportunity_id;
    return v_existing;
  end if;

  for e in select * from jsonb_array_elements(h.technologies) loop
    v_qty := coalesce(nullif(e->>'qty', '')::numeric, 1);
    select t.id into v_tid from inv_technologies t
     where t.company_id = pr.company_id and t.status = 'complete' and lower(btrim(t.name)) = lower(btrim(e->>'name'))
       and exists (select 1 from inv_technology_components c where c.technology_id = t.id and not c.is_optional)
     limit 1;
    if v_tid is null then
      v_unmatched := v_unmatched || format('%s x%s', btrim(e->>'name'), v_qty::bigint);
    else
      v_lines := inv_expand_into_request(v_req, v_tid, v_qty, '{}'::jsonb);
      v_matched := v_matched + 1;
      -- Reverse order: the Tracker was released first (Inventory was switched on later). An imported line the plan already released for the same technology and item
      -- is the same requirement: it is not added a second time. Only lines created by THIS call are removed, and none has been reserved yet.
      for v_lid in select (x)::uuid from jsonb_array_elements_text(v_lines->'line_ids') x loop
        select l.item_id into v_item from inv_request_lines l where l.id = v_lid;
        -- One-to-one only: one imported line of that stock item in this technology, and exactly one released plan line of that technology and item. Anything else is kept
        -- (never discarded) and counted, so the Project Manager can use Same requirement for the pair that is really one.
        if (select count(*) from jsonb_array_elements_text(v_lines->'line_ids') y join inv_request_lines yl on yl.id = (y)::uuid where yl.item_id = v_item) = 1
           and (select count(distinct d.id) from proj_dp_lines d
                  join proj_dp_items i on i.id = d.item_id and i.project_id = pr.id and i.removed_at is null and i.source_key = 'tech:' || lower(btrim(e->>'name'))
                  join inv_request_lines dl on dl.id = d.request_line_id and dl.status = 'open'
                 where d.project_id = pr.id and d.removed_at is null and d.request_line_id is not null and d.inv_item_id = v_item and d.request_line_id <> v_lid) = 1 then
          delete from inv_request_lines where id = v_lid;
          v_merged := v_merged + 1;
        elsif exists (select 1 from proj_dp_lines d join proj_dp_items i on i.id = d.item_id and i.project_id = pr.id and i.removed_at is null and i.source_key = 'tech:' || lower(btrim(e->>'name'))
                       where d.project_id = pr.id and d.removed_at is null and d.request_line_id is not null and d.inv_item_id = v_item and d.request_line_id <> v_lid) then
          v_ambig := v_ambig + 1;
        end if;
      end loop;
    end if;
  end loop;

  v_note := 'Imported from the Sales handover (' || h.crm_reference || '). Dates are whole days taken from the handover: confirm the real dispatch and return times.';
  if cardinality(v_unmatched) > 0 then
    v_note := v_note || ' No complete technology template for: ' || array_to_string(v_unmatched, ', ') || '. Add those items by hand, or ask the warehouse to check them.';
  end if;
  update inv_requests set note = v_note where id = v_req.id;
  v_detail := format('%s technolog%s expanded into request %s', v_matched, case when v_matched = 1 then 'y' else 'ies' end, v_req.code);
  if v_merged > 0 then v_detail := v_detail || format('. %s line%s already released from the Tracker plan, so not added again', v_merged, case when v_merged = 1 then '' else 's' end); end if;
  if v_ambig > 0 then v_detail := v_detail || format('. %s line%s could match more than one Tracker line, so %s kept: use Same requirement on the plan line if they are one', v_ambig, case when v_ambig = 1 then '' else 's' end, case when v_ambig = 1 then 'it was' else 'they were' end); end if;
  if cardinality(v_unmatched) > 0 then v_detail := v_detail || '. Not matched (no complete template): ' || array_to_string(v_unmatched, ', '); end if;
  insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
  values (pr.company_id, pr.id, pr.crm_opportunity_id, 'imported', v_detail);
  return v_req.id;
end;
$$;

-- The refusals use SQLSTATE 55000, NOT 40001: PostgREST retries a 40001 transaction and a check that fails every time never answers (the app then shows a timeout instead of the reason).
-- p_expect is what the Project Manager REVIEWED when they confirmed: {"plan_version", "plan_qty", "link", "request_qty", "own_qty"}. Everything is compared again under the
-- locks; if the plan draft, the current link, the target or either quantity changed since, NOTHING changes and the person is told to refresh (a stale six must never
-- overwrite another editor's eight, nor cancel a line the person did not see). An exact repeat of a link already made is harmless and is answered before the comparison.
create or replace function proj_dp_declare_same(p_line_id uuid, p_request_line_id uuid, p_expect jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  ln proj_dp_lines; v proj_projects; t record; v_own record; v_removed boolean := false; v_own_qty numeric; v_final numeric;
begin
  select * into ln from proj_dp_lines where id = p_line_id;
  if not found then raise exception 'Plan line not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(ln.project_id);
  perform proj_require_open_project(v);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager, a temporary project leader or a founder can say two equipment lines are the same requirement' using errcode = '42501'; end if;
  select * into ln from proj_dp_lines where id = p_line_id for update;
  if ln.removed_at is not null or ln.section <> 'hardware' or ln.inv_item_id is null then
    raise exception 'Only a hardware plan line with a stock item chosen can be matched to a request line' using errcode = '23514';
  end if;
  if ln.request_line_id is not distinct from p_request_line_id then return jsonb_build_object('linked', true, 'changed', false, 'qty', (select qty from inv_request_lines where id = p_request_line_id)); end if;
  if p_expect is null or jsonb_typeof(p_expect) <> 'object' then
    raise exception 'Review the two lines again before confirming: nothing was changed' using errcode = '55000';
  end if;
  -- Lock order matches the ordinary Equipment edit and the warehouse submission (the REQUEST first, then its lines): both requests (the target's and the one holding this plan line's own
  -- request line), in id order so two confirmations never wait on each other, then the target line, then the OLD linked line, before any quantity is compared or anything is cancelled.
  -- Without these a quantity saved, or a submission made, between the review and this commit could be read as the old value and the newer line cancelled anyway.
  perform 1 from inv_requests q where q.id in (select request_id from inv_request_lines where id in (p_request_line_id, ln.request_line_id)) order by q.id for update;
  execute 'select l.id, l.item_id, l.qty, l.status as lstatus, r.project_id, r.status as rstatus from inv_request_lines l join inv_requests r on r.id = l.request_id where l.id = $1 for update of l' into t using p_request_line_id;
  if t.id is null or t.project_id is distinct from v.id then raise exception 'That request line is not on this project' using errcode = '22023'; end if;
  if ln.request_line_id is not null then execute 'select qty from inv_request_lines where id = $1 for update' into v_own_qty using ln.request_line_id; end if;
  if (p_expect->>'plan_version')::int is distinct from ln.version
     or nullif(p_expect->>'plan_qty', '')::numeric is distinct from ln.qty
     or nullif(p_expect->>'link', '')::uuid is distinct from ln.request_line_id
     or nullif(p_expect->>'request_qty', '')::numeric is distinct from t.qty
     or nullif(p_expect->>'own_qty', '')::numeric is distinct from v_own_qty then
    raise exception 'The plan or the request changed after you opened this. Nothing was changed: refresh the page and review the two lines again' using errcode = '55000';
  end if;
  if t.item_id <> ln.inv_item_id then raise exception 'The two lines are for different stock items, so they cannot be the same requirement' using errcode = '22023'; end if;
  if t.lstatus <> 'open' then raise exception 'That request line is %, so it cannot stand for this plan line', t.lstatus using errcode = '23514'; end if;
  if exists (select 1 from proj_dp_lines x where x.request_line_id = p_request_line_id and x.id <> ln.id) then
    raise exception 'That request line already belongs to another plan line' using errcode = '23514';
  end if;
  if ln.qty is not null and ln.qty <> t.qty then
    if proj_dp_line_booked(p_request_line_id) then raise exception 'That request is already with the warehouse at %. Change the quantity on the Equipment tab, or make the plan match', t.qty::text using errcode = '23514'; end if;
  end if;
  if ln.request_line_id is not null then
    -- The plan line already made its own request line: it is cancelled (kept as history), never deleted, and only while the warehouse has not taken the request.
    if proj_dp_line_booked(ln.request_line_id) then raise exception 'This plan line is already with the warehouse as its own request line, so it cannot be merged. Cancel the duplicate on the Equipment tab' using errcode = '23514'; end if;
    execute 'update inv_request_lines set status = ''cancelled'', version = version + 1 where id = $1' using ln.request_line_id;
    execute 'select inv_refresh_request_status(request_id) from inv_request_lines where id = $1' using ln.request_line_id;
    v_removed := true;
  end if;
  update proj_dp_lines set request_line_id = null where id = ln.id;
  if ln.qty is not null and ln.qty <> t.qty then execute 'select inv_update_request_line($1, $2)' using p_request_line_id, ln.qty; end if;
  update proj_dp_lines set request_line_id = p_request_line_id, released_at = coalesce(released_at, now()), version = version + 1, updated_at = now() where id = ln.id;
  perform proj_dp_touch(v.id);
  v_final := coalesce(ln.qty, t.qty);
  return jsonb_build_object('linked', true, 'changed', true, 'duplicate_cancelled', v_removed, 'qty', v_final);
end;
$$;
revoke all on function proj_dp_declare_same(uuid, uuid, jsonb) from public, anon;
grant execute on function proj_dp_declare_same(uuid, uuid, jsonb) to authenticated;

-- 4. inv_refresh_request_status (PROJ-04): a request whose lines were all cancelled no longer stays 'in progress' for ever, and 'closed' now also needs what cancelled lines
--    sent to be back. A line with equipment still out keeps the request open for the return; unsent demand that is still needed keeps it in progress.
create or replace function inv_refresh_request_status(p_request_id uuid)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  r inv_requests;
  v_lines integer; v_unfilled integer; v_done numeric; v_back numeric; v_new text; v_all_out numeric := 0; v_all_back numeric := 0;
begin
  select * into r from inv_requests where id = p_request_id for update;
  if r.id is null then return null; end if;
  if r.status not in ('submitted', 'in_progress', 'fulfilled') then return r.status; end if;
  select count(*) into v_lines from inv_request_lines where request_id = r.id and status <> 'cancelled';
  -- Everything ever sent on this request, cancelled lines included: a cancelled line can still have equipment out, and that must be returned before the request is finished.
  if r.kind = 'project' then
    select coalesce(sum(res.dispatched_qty), 0), coalesce(sum(res.returned_qty), 0) into v_all_out, v_all_back
      from inv_reservations res join inv_request_lines l on l.id = res.request_line_id
     where l.request_id = r.id and res.status in ('active', 'completed');
  end if;
  if v_lines = 0 then
    if r.kind <> 'project' then return r.status; end if;
    -- Every line was cancelled: the request settles instead of waiting forever. Nothing sent = cancelled; all sent equipment back = closed; otherwise it stays open for the return.
    v_new := case when v_all_out - v_all_back > 0 then 'in_progress' when v_all_out > 0 then 'closed' else 'cancelled' end;
    if v_new is distinct from r.status then
      update inv_requests set status = v_new, updated_at = now(),
             cancelled_at = case when v_new = 'cancelled' then now() else cancelled_at end,
             cancel_reason = case when v_new = 'cancelled' then coalesce(cancel_reason, 'Every line was cancelled') else cancel_reason end
       where id = r.id;
    end if;
    return v_new;
  end if;
  if r.kind = 'project' then
    select count(*) filter (where coalesce(x.disp, 0) < l.qty), coalesce(sum(x.disp), 0), coalesce(sum(x.ret), 0)
      into v_unfilled, v_done, v_back
      from inv_request_lines l
      left join lateral (select sum(res.dispatched_qty) disp, sum(res.returned_qty) ret from inv_reservations res
                          where res.request_line_id = l.id and res.status in ('active', 'completed')) x on true
     where l.request_id = r.id and l.status <> 'cancelled';
    v_new := case when v_done > 0 and v_unfilled = 0 and v_back = v_done and v_all_out = v_all_back then 'closed'
                  when v_unfilled = 0 then 'fulfilled'
                  when v_done > 0 or v_all_out > v_all_back then 'in_progress'
                  else r.status end;
  else
    select count(*) filter (where coalesce(x.issued, 0) < l.qty), coalesce(sum(x.issued), 0)
      into v_unfilled, v_done
      from inv_request_lines l
      left join lateral (select sum(ml.qty) issued from inv_movement_lines ml join inv_movements m on m.id = ml.movement_id
                          where m.request_id = r.id and m.kind = 'issue_employee' and ml.item_id = inv_effective_item(l)) x on true
     where l.request_id = r.id and l.status <> 'cancelled';
    v_new := case when v_unfilled = 0 then 'fulfilled' when v_done > 0 then 'in_progress' else r.status end;
  end if;
  if v_new is distinct from r.status then
    update inv_requests set status = v_new, updated_at = now() where id = r.id;
  end if;
  return v_new;
end;
$$;

-- 5. INVOPS-02/03: a unit that was out on a project and is marked missing, then FOUND in the warehouse, closes its reservation exactly once (before: custody said warehouse while the
--    reservation still said dispatched, so the project count stayed up and the unit could not be returned); a missing unit that is RETURNED becomes active again (before: it sat in the
--    warehouse still marked missing).
create or replace function inv_reservation_return(p_project_id uuid, p_item_id uuid, p_unit_id uuid, p_qty numeric)
returns numeric
language plpgsql
as $$
declare r record; v_left numeric := p_qty; v_take numeric;
begin
  for r in
    select res.* from inv_reservations res join inv_request_lines l on l.id = res.request_line_id join inv_requests q on q.id = l.request_id
     where q.project_id = p_project_id and res.item_id = p_item_id and res.status = 'active' and res.dispatched_qty > res.returned_qty
       and ((p_unit_id is not null and res.unit_id = p_unit_id) or (p_unit_id is null and res.unit_id is null))
     order by res.made_at, res.id for update of res
  loop
    exit when v_left <= 0;
    v_take := least(r.dispatched_qty - r.returned_qty, v_left);
    update inv_reservations set returned_qty = returned_qty + v_take,
           status = case when returned_qty + v_take = qty then 'completed' else status end
     where id = r.id;
    v_left := v_left - v_take;
  end loop;
  -- A unit recorded as missing that comes back through a return is no longer missing.
  if p_unit_id is not null and v_left < p_qty then
    update inv_units set lifecycle = 'active', version = version + 1 where id = p_unit_id and lifecycle = 'missing';
  end if;
  return p_qty - v_left;
end;
$$;
create or replace function inv_adjust_stock(p_company_id uuid, p_location_id uuid, p_key text, p_action text, p_lines jsonb, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  l inv_locations; h jsonb; v_mid uuid; e jsonb; u inv_units; i inv_items; t record; v_seen uuid[] := '{}'; v_reason text; v_kind text;
  v_qty numeric; v_cond text; v_bin uuid; v_dest uuid; v_net numeric; v_free numeric; v_out jsonb := '[]'::jsonb; v_rental uuid; v_res text; v_was text;
begin
  perform inv_ctx(p_company_id);
  l := inv_loc(p_company_id, p_location_id);
  perform inv_lines_array(p_lines);
  if p_action is null or p_action not in ('missing', 'found', 'retire') then raise exception 'The action is missing, found or retire' using errcode = '22023'; end if;
  v_reason := inv_nonblank(p_reason, 'Say why (a reason is needed for every adjustment)');
  v_kind := 'adjust_' || case p_action when 'retire' then 'retire' else p_action end;
  h := inv_begin_movement(p_company_id, v_kind, p_key, jsonb_build_object('location', p_location_id, 'action', p_action, 'lines', p_lines, 'reason', v_reason),
         jsonb_build_object('from_location_id', l.id, 'reason', v_reason, 'note', v_reason));
  if (h->>'replay')::boolean then return h->'result'; end if;
  v_mid := (h->>'movement_id')::uuid;
  perform inv_lock_lines(p_lines);
  for e in select x from jsonb_array_elements(p_lines) x loop
    v_bin := nullif(e->>'bin_id', '')::uuid;
    perform inv_check_bin(v_bin, l.id);
    if nullif(e->>'unit_id', '') is not null then
      u := inv_unit_lock((e->>'unit_id')::uuid);
      if u.id = any (v_seen) then raise exception '% is listed twice', u.code using errcode = '22023'; end if;
      v_seen := v_seen || u.id;
      if u.company_id <> p_company_id then raise exception '% belongs to another company', u.code using errcode = '23514'; end if;
      if u.lifecycle = 'draft' then raise exception '% has not been confirmed yet. Count it first', u.code using errcode = '23514'; end if;
      if u.custody_kind = 'kit' then raise exception '% is packed in a kit. Unpack it first', u.code using errcode = '23514'; end if;
      v_was := u.custody_kind;
      if p_action = 'missing' then
        if u.lifecycle <> 'active' then raise exception '% is already %', u.code, u.lifecycle using errcode = '23514'; end if;
        update inv_units set lifecycle = 'missing', version = version + 1 where id = u.id;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, v_was, 'adjustment', p_from_loc => case when v_was = 'warehouse' then u.location_id end,
                       p_from_bin => u.bin_id, p_from_emp => u.employee_id, p_from_proj => u.project_id, p_cond_from => u.condition, p_note => v_reason);
        if v_was = 'employee' then perform inv_mirror_legacy(u.id); end if;
      elsif p_action = 'found' then
        if u.lifecycle <> 'missing' then raise exception '% is not recorded as missing', u.code using errcode = '23514'; end if;
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), 'needs_inspection'));
        perform inv_unit_move(u.id, 'warehouse', l.id, v_bin, p_condition => v_cond);
        update inv_units set lifecycle = 'active' where id = u.id;
        -- A unit found back in the warehouse that was out on a project is back: close its reservation once (never twice), so custody, the reservation and the project's
        -- outstanding count agree, and the request can finish.
        if v_was = 'project' and u.project_id is not null then
          perform inv_reservation_return(u.project_id, u.item_id, u.id, 1);
          perform inv_refresh_project_requests(u.project_id);
        end if;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, 'adjustment', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_cond_from => u.condition, p_cond_to => v_cond, p_note => v_reason);
        if v_was = 'employee' then perform inv_mirror_legacy(u.id); end if;
        v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'condition', v_cond, 'available', v_cond in ('good', 'fair'));
        continue;
      else
        if u.lifecycle = 'retired' then raise exception '% is already retired', u.code using errcode = '23514'; end if;
        if u.lifecycle = 'active' and v_was not in ('warehouse', 'repair') then
          raise exception '% is % . Bring it back before retiring it', u.code, inv_custody_words(v_was) using errcode = '23514';
        end if;
        if exists (select 1 from inv_units k where k.in_kit_id = u.id) or exists (select 1 from inv_balances b where b.kit_unit_id = u.id and b.qty > 0) then
          raise exception '% still has items packed in it. Unpack the kit first', u.code using errcode = '23514';
        end if;
        v_res := inv_unit_reserved_by(u.id, now(), null);
        if v_res is not null then raise exception '% is reserved for %. Release that reservation first', u.code, v_res using errcode = '23514'; end if;
        update inv_units set lifecycle = 'retired', retired_at = now(), version = version + 1 where id = u.id;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, case when u.lifecycle = 'missing' then 'adjustment' else v_was end, 'adjustment',
                       p_from_loc => case when v_was = 'warehouse' then u.location_id end, p_from_bin => u.bin_id, p_cond_from => u.condition, p_note => v_reason);
      end if;
      v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'lifecycle', case p_action when 'missing' then 'missing' else 'retired' end);
    else
      i := inv_get_item(nullif(e->>'item_id', '')::uuid);
      if i.company_id <> p_company_id then raise exception '% belongs to another company', i.name using errcode = '23514'; end if;
      if i.tracking not in ('quantity', 'consumable') then raise exception '% is adjusted unit by unit', i.name using errcode = '23514'; end if;
      v_qty := inv_check_qty(i.id, (e->>'qty')::numeric);
      v_rental := nullif(e->>'rental_id', '')::uuid;
      if p_action = 'found' then
        select coalesce(sum(case m.kind when 'adjust_missing' then ln.qty when 'adjust_found' then -ln.qty else 0 end), 0) into v_net
          from inv_movement_lines ln join inv_movements m on m.id = ln.movement_id
         where ln.item_id = i.id and m.company_id = p_company_id and m.kind in ('adjust_missing', 'adjust_found');
        if v_qty > v_net then raise exception 'Only % of % has been recorded as missing, so no more than that can be found', trim_scale(v_net), i.name using errcode = '23514'; end if;
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), 'needs_inspection'), true);
        v_dest := inv_bal_ensure(i.company_id, i.id, 'warehouse', v_cond, l.id, v_bin);
        perform inv_bal_change(v_dest, v_qty);
        perform inv_ml(v_mid, p_company_id, i.id, null, v_qty, 'adjustment', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_to_bal => v_dest, p_cond_to => v_cond, p_note => v_reason);
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty, 'condition', v_cond, 'available', v_cond = 'good');
      else
        v_cond := nullif(e->>'condition', '');
        if v_cond is not null then perform inv_valid_condition(v_cond, true); end if;
        if p_action = 'retire' and coalesce(v_cond, 'good') = 'good' then
          v_free := inv_qty_free(i.id, l.id, now(), null, null, v_rental is not null);
          if v_qty > v_free and v_cond = 'good' then
            raise exception 'Only % of % is not promised to upcoming requests, so no more than that can be written off', trim_scale(v_free), i.name using errcode = '23514';
          end if;
        end if;
        for t in select * from inv_take_qty(i.id, v_qty, 'warehouse', l.id, v_bin, p_condition => v_cond, p_rental => v_rental,
                                             p_rentals => case when v_rental is null then 'owned' else 'only' end, p_where => 'on the shelf here') loop
          perform inv_bal_change(t.balance_id, -t.taken);
          perform inv_ml(v_mid, p_company_id, i.id, null, t.taken, 'warehouse', 'adjustment', p_from_loc => l.id, p_from_bin => t.bin_id, p_from_bal => t.balance_id,
                         p_cond_from => t.condition, p_note => v_reason);
        end loop;
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty);
      end if;
    end if;
  end loop;
  return inv_finish_movement(p_company_id, p_key, jsonb_build_object('action', p_action, 'lines', v_out));
end;
$$;

-- 6. PROJ-04 / INVOPS-03: completing or archiving a project closes the lines still waiting for equipment that was never sent (the unused reservation was already released), so Today
--    stops offering Prepare and Dispatch and the request settles; inv_reserve also refuses a finished project's lines (this protects requests that were already open before this release).
--    Equipment already sent is untouched and stays returnable.
create or replace function inv_reserve(
  p_line_id uuid,
  p_location_id uuid,
  p_unit_ids uuid[] default null,
  p_qty numeric default null,
  p_shortage_action text default null,
  p_rental_reference text default null
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r inv_requests;
  l inv_request_lines;
  loc inv_locations;
  v_item inv_items;
  v_item_id uuid;
  v_req uuid;
  v_unit inv_units;
  v_uid uuid;
  v_ids uuid[];
  v_reason text;
  v_rid uuid;
  v_taken numeric;
  v_remaining numeric;
  v_ask numeric;
  v_free numeric;
  v_now numeric := 0;
  v_short numeric;
  v_still numeric;
  v_made jsonb := '[]'::jsonb;
  v_action text;
  v_ref text;
  v_range tstzrange;
begin
  perform inv_require_user();
  select request_id into v_req from inv_request_lines where id = p_line_id;
  if not found then raise exception 'Request line not found' using errcode = 'P0002'; end if;
  r := inv_lock_request(v_req);
  select * into l from inv_request_lines where id = p_line_id for update;
  select * into loc from inv_locations where id = p_location_id and company_id = r.company_id;
  if not found then raise exception 'Location not found' using errcode = 'P0002'; end if;
  if not inv_can_operate(loc.id) then
    raise exception 'Only warehouse staff who work at this location (or a founder) can reserve from it' using errcode = '42501';
  end if;
  perform inv_require_enabled(r.company_id);
  if r.status not in ('submitted', 'in_progress') then
    raise exception 'Only a submitted request can be reserved. This one is %', r.status using errcode = '23514';
  end if;
  if l.status <> 'open' then raise exception 'This line is %, so nothing can be reserved for it', l.status using errcode = '23514'; end if;
  if r.kind = 'project' and exists (select 1 from proj_projects p where p.id = r.project_id and p.status in ('completed', 'archived')) then
    raise exception 'The project is finished, so nothing more can be reserved for it. Equipment already sent can still be returned' using errcode = '23514';
  end if;
  if r.needed_from is null or r.needed_until is null then
    raise exception 'The request has no planning window. Set its dates first: a reservation covers the whole window' using errcode = '23514';
  end if;
  if r.needed_until <= now() then raise exception 'The request window has already ended' using errcode = '23514'; end if;

  v_item_id := inv_effective_item(l);
  select * into v_item from inv_items where id = v_item_id;
  perform inv_lock_item(v_item_id);                       -- everything below sees and serialises on the stock of this item
  v_range := tstzrange(r.needed_from, r.needed_until);
  select coalesce(sum(qty), 0) into v_taken from inv_reservations where request_line_id = l.id and status in ('active', 'completed');
  v_remaining := l.qty - v_taken;
  if v_remaining <= 0 then raise exception 'This line is already fully reserved' using errcode = '23514'; end if;

  if v_item.tracking in ('individual', 'kit') then
    if p_unit_ids is not null and cardinality(p_unit_ids) > 0 then
      if p_qty is not null then raise exception 'Give either the units or a quantity, not both' using errcode = '22023'; end if;
      select array_agg(distinct u order by u) into v_ids from unnest(p_unit_ids) u;
      if cardinality(v_ids) > v_remaining then
        raise exception 'This line needs only % more', trim_scale(v_remaining) using errcode = '23514';
      end if;
      foreach v_uid in array v_ids loop
        select * into v_unit from inv_units where id = v_uid;
        if not found or v_unit.item_id <> v_item_id or v_unit.company_id <> r.company_id then
          raise exception 'That unit is not a %', v_item.name using errcode = '23514';
        end if;
        v_reason := inv_reserve_block_reason(v_uid, r.needed_from, r.needed_until, loc.id, null);
        if v_reason is not null then raise exception '%', v_reason using errcode = '23514'; end if;
        begin
          insert into inv_reservations (company_id, request_line_id, item_id, unit_id, location_id, qty, reserved_during, made_by)
          values (r.company_id, l.id, v_item_id, v_uid, loc.id, 1, v_range, auth.uid())
          returning id into v_rid;
        exception when exclusion_violation then
          raise exception '% was just reserved for the same dates by someone else', v_unit.code using errcode = '23514';
        end;
        v_made := v_made || jsonb_build_object('reservation_id', v_rid, 'unit_id', v_uid, 'unit_code', v_unit.code, 'qty', 1);
        v_now := v_now + 1;
      end loop;
      v_ask := v_now;
    else
      v_ask := inv_check_qty(v_item_id, coalesce(p_qty, v_remaining));
      if v_ask > v_remaining then raise exception 'This line needs only % more', trim_scale(v_remaining) using errcode = '23514'; end if;
      for v_unit in
        select u.* from inv_units u
         where u.item_id = v_item_id and u.company_id = r.company_id and u.ownership = 'owned'
           and inv_unit_free(u.id, r.needed_from, r.needed_until, loc.id, null)
         order by (u.custody_kind = 'warehouse') desc, u.code
         limit floor(v_ask)::bigint
      loop
        begin
          insert into inv_reservations (company_id, request_line_id, item_id, unit_id, location_id, qty, reserved_during, made_by)
          values (r.company_id, l.id, v_item_id, v_unit.id, loc.id, 1, v_range, auth.uid())
          returning id into v_rid;
        exception when exclusion_violation then
          continue;
        end;
        v_made := v_made || jsonb_build_object('reservation_id', v_rid, 'unit_id', v_unit.id, 'unit_code', v_unit.code, 'qty', 1);
        v_now := v_now + 1;
      end loop;
    end if;
  else
    if p_unit_ids is not null and cardinality(p_unit_ids) > 0 then
      raise exception '% is counted by quantity, so units cannot be chosen', v_item.name using errcode = '22023';
    end if;
    v_ask := inv_check_qty(v_item_id, coalesce(p_qty, v_remaining));
    if v_ask > v_remaining then raise exception 'This line needs only % more', trim_scale(v_remaining) using errcode = '23514'; end if;
    v_free := inv_qty_free(v_item_id, loc.id, r.needed_from, r.needed_until, null, false);
    v_now := trunc(least(v_ask, v_free), v_item.quantity_scale);
    if v_now > 0 then
      insert into inv_reservations (company_id, request_line_id, item_id, location_id, qty, reserved_during, made_by)
      values (r.company_id, l.id, v_item_id, loc.id, v_now, v_range, auth.uid())
      returning id into v_rid;
      v_made := v_made || jsonb_build_object('reservation_id', v_rid, 'qty', v_now);
    end if;
  end if;

  v_short := v_ask - v_now;
  v_still := v_remaining - v_now;
  v_action := l.shortage_action;
  v_ref := l.rental_reference;
  if v_still > 0 and p_shortage_action is not null then
    if p_shortage_action not in ('none', 'need_to_buy', 'need_to_rent') then
      raise exception 'The shortage action must be none, need_to_buy or need_to_rent' using errcode = '22023';
    end if;
    if nullif(btrim(p_rental_reference), '') is not null and p_shortage_action <> 'need_to_rent' then
      raise exception 'A rental reference only belongs to a need to rent' using errcode = '22023';
    end if;
    v_action := p_shortage_action;
    v_ref := case when p_shortage_action = 'need_to_rent' then nullif(btrim(p_rental_reference), '') end;
    update inv_request_lines set shortage_action = v_action, rental_reference = v_ref, version = version + 1 where id = l.id;
  end if;
  if v_now > 0 and r.status = 'submitted' then
    update inv_requests set status = 'in_progress', version = version + 1 where id = r.id;
  end if;
  return jsonb_build_object(
    'line_id', l.id, 'request_id', r.id, 'item_id', v_item_id, 'item_name', v_item.name, 'location_id', loc.id,
    'window', jsonb_build_object('from', r.needed_from, 'until', r.needed_until),
    'line_qty', l.qty, 'requested', v_ask, 'reserved_now', v_now, 'shortage', v_short,
    'reserved_total', v_taken + v_now, 'still_needed', v_still,
    'reservations', v_made,
    'need', case when v_still > 0 and v_action <> 'none'
                 then jsonb_build_object('action', v_action, 'qty', v_still, 'rental_reference', v_ref) end);
end;
$$;
create or replace function inv_proj_after_status()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  q record;
  l record;
  v_reason text := 'Project ' || new.status;
begin
  begin
    for q in select id, status from inv_requests where project_id = new.id and status in ('draft', 'submitted', 'in_progress') order by created_at, id loop
      if q.status in ('draft', 'submitted') then
        perform inv_cancel_request_internal(q.id, v_reason);
      else
        for l in select id from inv_request_lines where request_id = q.id and status = 'open' loop
          perform inv_release_unused(l.id, v_reason);
        end loop;
        -- A line still waiting for equipment that was never sent is not needed any more: it is closed, so it no longer shows Prepare or Dispatch and cannot be reserved again.
        -- A line with equipment out stays as it is, and what was sent remains returnable. The request then settles from what really happened.
        update inv_request_lines ln set status = 'cancelled', version = version + 1
         where ln.request_id = q.id and ln.status = 'open'
           and coalesce((select sum(res.dispatched_qty) from inv_reservations res where res.request_line_id = ln.id and res.status in ('active', 'completed')), 0) < ln.qty;
        perform inv_refresh_request_status(q.id);
      end if;
    end loop;
  exception when others then
    begin
      insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
      values (new.company_id, new.id, new.crm_opportunity_id, 'failed', left('Releasing equipment at project ' || new.status || ' failed: ' || sqlerrm, 500));
    exception when others then
      null;
    end;
  end;
  return null;
end;
$$;

-- 7. PROJ-08 (equipment writes): a double click or a retry after a lost response must not create a second request or a second line (doubled demand). A form makes ONE key when it opens
--    (the same convention as Inventory movements); the *_once functions return the first result for the same key and never create a second row, even when two calls arrive at once.
--    The existing inv_create_request / inv_add_request_line are unchanged (other SQL calls them by position).
alter table inv_requests add column if not exists client_key text check (client_key is null or length(client_key) between 8 and 120);
alter table inv_requests add column if not exists client_fingerprint text;
alter table inv_request_lines add column if not exists client_fingerprint text;
alter table inv_request_lines add column if not exists client_actor uuid;     -- who made the line with that key: another editor's retry must never be told it is theirs
alter table inv_request_lines add column if not exists client_key text check (client_key is null or length(client_key) between 8 and 120);
create unique index if not exists uq_inv_requests_client_key on inv_requests(requested_by, client_key) where client_key is not null;
create unique index if not exists uq_inv_request_lines_client_key on inv_request_lines(request_id, client_key) where client_key is not null;

create or replace function inv_create_request_once(
  p_client_key text, p_kind text, p_project_id uuid default null, p_employee_id uuid default null, p_title text default null, p_plan jsonb default null,
  p_timezone text default null, p_destination text default null, p_pickup_location_id uuid default null, p_note text default null
) returns uuid
language plpgsql security definer
set search_path = public
as $$
declare v_id uuid; v_fp text; v_old text;
begin
  perform inv_require_user();
  if p_client_key is null or length(p_client_key) not between 8 and 120 then raise exception 'A request key is needed so a retry cannot create a second request' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inv_req_once:' || auth.uid()::text || ':' || p_client_key, 0));
  -- What was asked for, as one fingerprint: an identical retry gets the first result once; the same key with a different request is refused, never reported as saved against the old one.
  v_fp := md5(concat_ws('|', p_kind, coalesce(p_project_id::text, ''), coalesce(p_employee_id::text, ''), coalesce(p_title, ''), coalesce(p_plan::text, ''), coalesce(p_timezone, ''), coalesce(p_destination, ''), coalesce(p_pickup_location_id::text, ''), coalesce(p_note, '')));
  select id, client_fingerprint into v_id, v_old from inv_requests where requested_by = auth.uid() and client_key = p_client_key;
  if found then
    if v_old is not null and v_old is distinct from v_fp then
      raise exception 'This is a different request from the one saved with this key, so nothing was changed. Start a new request.' using errcode = '23505';
    end if;
    if not inv_can_see_request(v_id) then raise exception 'You can no longer see this request, so nothing was returned.' using errcode = '42501'; end if;   -- current access, re-checked
    return v_id;
  end if;
  v_id := inv_create_request(p_kind, p_project_id, p_employee_id, p_title, p_plan, p_timezone, p_destination, p_pickup_location_id, p_note);
  update inv_requests set client_key = p_client_key, client_fingerprint = v_fp where id = v_id;
  return v_id;
end;
$$;

create or replace function inv_add_request_line_once(p_client_key text, p_request_id uuid, p_item_id uuid, p_qty numeric, p_note text default null, p_expected_version integer default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare v_id uuid; v_fp text; v_old text; v_actor uuid;
begin
  perform inv_require_user();
  if p_client_key is null or length(p_client_key) not between 8 and 120 then raise exception 'A line key is needed so a retry cannot add the line twice' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inv_line_once:' || p_request_id::text || ':' || p_client_key, 0));
  v_fp := md5(concat_ws('|', p_item_id::text, p_qty::text, coalesce(p_note, '')));
  select l.id, l.client_fingerprint, l.client_actor into v_id, v_old, v_actor from inv_request_lines l where l.request_id = p_request_id and l.client_key = p_client_key;
  if found then
    -- Same key: only people who may edit that request are told so (the same check the add makes), and only when the retry asks for the same line.
    perform inv_require_edit(inv_lock_request(p_request_id));
    if v_actor is distinct from auth.uid() then
      raise exception 'Another person already saved a line with this key, so nothing was added by you. Refresh the request and add your line again if it is still needed.' using errcode = '23505';
    end if;
    if v_old is not null and v_old is distinct from v_fp then
      raise exception 'This is a different item or quantity from the line saved with this key, so nothing was changed. Add it as a new line.' using errcode = '23505';
    end if;
    return v_id;
  end if;
  v_id := inv_add_request_line(p_request_id, p_item_id, p_qty, p_note, p_expected_version);
  update inv_request_lines set client_key = p_client_key, client_fingerprint = v_fp, client_actor = auth.uid() where id = v_id;
  return v_id;
end;
$$;
revoke all on function inv_create_request_once(text, text, uuid, uuid, text, jsonb, text, text, uuid, text) from public, anon;
revoke all on function inv_add_request_line_once(text, uuid, uuid, numeric, text, integer) from public, anon;
grant execute on function inv_create_request_once(text, text, uuid, uuid, text, jsonb, text, text, uuid, text) to authenticated;
grant execute on function inv_add_request_line_once(text, uuid, uuid, numeric, text, integer) to authenticated;
-- ===== END MIGRATION 20270126001200_equipment_single_demand.sql =====

-- ===== BEGIN MIGRATION 20270126001300_warehouse_scope_and_transfer_receipt.sql (24481 bytes, sha256 4e6d7e2ccb442b9cbef1d4ed03d105d63ece82e3f916138bf19842d20259f1a9) =====
-- Batch 2, row 101 (additive; replaces functions only, no table or data change).
--   INVOPS-01: a warehouse operator can no longer mark a unit missing or retire it by naming their own warehouse when the unit belongs to another one.
--   INVOPS-04 / NEW-V4: inv_transfer_receive no longer treats a missing, null or empty line list as "receive everything". Everything is asked for explicitly with {"all": true};
--     a partial arrival lists what arrived, and the rest stays in transit on the same transfer until it is received (once).
-- Rollback / forward recovery: re-apply the previous definitions from 20261201000300_inv_stock_functions.sql and 20270126001200_equipment_single_demand.sql; nothing is stored differently.

create or replace function inv_adjust_stock(p_company_id uuid, p_location_id uuid, p_key text, p_action text, p_lines jsonb, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  l inv_locations; h jsonb; v_mid uuid; e jsonb; u inv_units; i inv_items; t record; v_seen uuid[] := '{}'; v_reason text; v_kind text;
  v_qty numeric; v_cond text; v_bin uuid; v_dest uuid; v_net numeric; v_free numeric; v_out jsonb := '[]'::jsonb; v_rental uuid; v_res text; v_was text;
begin
  perform inv_ctx(p_company_id);
  l := inv_loc(p_company_id, p_location_id);
  perform inv_lines_array(p_lines);
  if p_action is null or p_action not in ('missing', 'found', 'retire') then raise exception 'The action is missing, found or retire' using errcode = '22023'; end if;
  v_reason := inv_nonblank(p_reason, 'Say why (a reason is needed for every adjustment)');
  v_kind := 'adjust_' || case p_action when 'retire' then 'retire' else p_action end;
  h := inv_begin_movement(p_company_id, v_kind, p_key, jsonb_build_object('location', p_location_id, 'action', p_action, 'lines', p_lines, 'reason', v_reason),
         jsonb_build_object('from_location_id', l.id, 'reason', v_reason, 'note', v_reason));
  if (h->>'replay')::boolean then return h->'result'; end if;
  v_mid := (h->>'movement_id')::uuid;
  perform inv_lock_lines(p_lines);
  for e in select x from jsonb_array_elements(p_lines) x loop
    v_bin := nullif(e->>'bin_id', '')::uuid;
    perform inv_check_bin(v_bin, l.id);
    if nullif(e->>'unit_id', '') is not null then
      u := inv_unit_lock((e->>'unit_id')::uuid);
      if u.id = any (v_seen) then raise exception '% is listed twice', u.code using errcode = '22023'; end if;
      v_seen := v_seen || u.id;
      if u.company_id <> p_company_id then raise exception '% belongs to another company', u.code using errcode = '23514'; end if;
      -- Scope (INVOPS-01): marking a unit missing or retiring it is done by the warehouse it belongs to. Naming your own warehouse is no way to act on another one's unit.
      if p_action in ('missing', 'retire') and u.location_id is null and not inv_is_founder(p_company_id) then
        raise exception '% has no warehouse recorded, so only a founder can mark it missing or retire it', u.code using errcode = '42501';
      end if;
      if p_action in ('missing', 'retire') and u.location_id is not null and u.location_id <> l.id then
        raise exception '% belongs to another warehouse (%). Only staff at that warehouse, or a founder choosing it, can mark it missing or retire it', u.code,
          coalesce((select x.name from inv_locations x where x.id = u.location_id), 'another location') using errcode = '42501';
      end if;
      if u.lifecycle = 'draft' then raise exception '% has not been confirmed yet. Count it first', u.code using errcode = '23514'; end if;
      if u.custody_kind = 'kit' then raise exception '% is packed in a kit. Unpack it first', u.code using errcode = '23514'; end if;
      v_was := u.custody_kind;
      if p_action = 'missing' then
        if u.lifecycle <> 'active' then raise exception '% is already %', u.code, u.lifecycle using errcode = '23514'; end if;
        update inv_units set lifecycle = 'missing', version = version + 1 where id = u.id;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, v_was, 'adjustment', p_from_loc => case when v_was = 'warehouse' then u.location_id end,
                       p_from_bin => u.bin_id, p_from_emp => u.employee_id, p_from_proj => u.project_id, p_cond_from => u.condition, p_note => v_reason);
        if v_was = 'employee' then perform inv_mirror_legacy(u.id); end if;
      elsif p_action = 'found' then
        if u.lifecycle <> 'missing' then raise exception '% is not recorded as missing', u.code using errcode = '23514'; end if;
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), 'needs_inspection'));
        perform inv_unit_move(u.id, 'warehouse', l.id, v_bin, p_condition => v_cond);
        update inv_units set lifecycle = 'active' where id = u.id;
        -- Found at a warehouse other than the one the unit belonged to (its location while it was out or missing): counted once where it is, and the home it had is kept
        -- until a deliberate transfer, exactly as for a project return received elsewhere. The warehouse the person acts for was already checked by inv_loc above.
        if u.location_id is not null and u.location_id <> l.id then
          update inv_units set home_location_id = coalesce(home_location_id, u.location_id) where id = u.id;
        end if;
        -- A unit found back in the warehouse that was out on a project is back: close its reservation once (never twice), so custody, the reservation and the project's
        -- outstanding count agree, and the request can finish.
        if v_was = 'project' and u.project_id is not null then
          perform inv_reservation_return(u.project_id, u.item_id, u.id, 1);
          perform inv_refresh_project_requests(u.project_id);
        end if;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, 'adjustment', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_cond_from => u.condition, p_cond_to => v_cond, p_note => v_reason);
        if v_was = 'employee' then perform inv_mirror_legacy(u.id); end if;
        v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'condition', v_cond, 'available', v_cond in ('good', 'fair'));
        continue;
      else
        if u.lifecycle = 'retired' then raise exception '% is already retired', u.code using errcode = '23514'; end if;
        if u.lifecycle = 'active' and v_was not in ('warehouse', 'repair') then
          raise exception '% is % . Bring it back before retiring it', u.code, inv_custody_words(v_was) using errcode = '23514';
        end if;
        if exists (select 1 from inv_units k where k.in_kit_id = u.id) or exists (select 1 from inv_balances b where b.kit_unit_id = u.id and b.qty > 0) then
          raise exception '% still has items packed in it. Unpack the kit first', u.code using errcode = '23514';
        end if;
        v_res := inv_unit_reserved_by(u.id, now(), null);
        if v_res is not null then raise exception '% is reserved for %. Release that reservation first', u.code, v_res using errcode = '23514'; end if;
        update inv_units set lifecycle = 'retired', retired_at = now(), version = version + 1 where id = u.id;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, case when u.lifecycle = 'missing' then 'adjustment' else v_was end, 'adjustment',
                       p_from_loc => case when v_was = 'warehouse' then u.location_id end, p_from_bin => u.bin_id, p_cond_from => u.condition, p_note => v_reason);
      end if;
      v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'lifecycle', case p_action when 'missing' then 'missing' else 'retired' end);
    else
      i := inv_get_item(nullif(e->>'item_id', '')::uuid);
      if i.company_id <> p_company_id then raise exception '% belongs to another company', i.name using errcode = '23514'; end if;
      if i.tracking not in ('quantity', 'consumable') then raise exception '% is adjusted unit by unit', i.name using errcode = '23514'; end if;
      v_qty := inv_check_qty(i.id, (e->>'qty')::numeric);
      v_rental := nullif(e->>'rental_id', '')::uuid;
      if p_action = 'found' then
        select coalesce(sum(case m.kind when 'adjust_missing' then ln.qty when 'adjust_found' then -ln.qty else 0 end), 0) into v_net
          from inv_movement_lines ln join inv_movements m on m.id = ln.movement_id
         where ln.item_id = i.id and m.company_id = p_company_id and m.kind in ('adjust_missing', 'adjust_found');
        if v_qty > v_net then raise exception 'Only % of % has been recorded as missing, so no more than that can be found', trim_scale(v_net), i.name using errcode = '23514'; end if;
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), 'needs_inspection'), true);
        v_dest := inv_bal_ensure(i.company_id, i.id, 'warehouse', v_cond, l.id, v_bin);
        perform inv_bal_change(v_dest, v_qty);
        perform inv_ml(v_mid, p_company_id, i.id, null, v_qty, 'adjustment', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_to_bal => v_dest, p_cond_to => v_cond, p_note => v_reason);
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty, 'condition', v_cond, 'available', v_cond = 'good');
      else
        v_cond := nullif(e->>'condition', '');
        if v_cond is not null then perform inv_valid_condition(v_cond, true); end if;
        if p_action = 'retire' and coalesce(v_cond, 'good') = 'good' then
          v_free := inv_qty_free(i.id, l.id, now(), null, null, v_rental is not null);
          if v_qty > v_free and v_cond = 'good' then
            raise exception 'Only % of % is not promised to upcoming requests, so no more than that can be written off', trim_scale(v_free), i.name using errcode = '23514';
          end if;
        end if;
        for t in select * from inv_take_qty(i.id, v_qty, 'warehouse', l.id, v_bin, p_condition => v_cond, p_rental => v_rental,
                                             p_rentals => case when v_rental is null then 'owned' else 'only' end, p_where => 'on the shelf here') loop
          perform inv_bal_change(t.balance_id, -t.taken);
          perform inv_ml(v_mid, p_company_id, i.id, null, t.taken, 'warehouse', 'adjustment', p_from_loc => l.id, p_from_bin => t.bin_id, p_from_bal => t.balance_id,
                         p_cond_from => t.condition, p_note => v_reason);
        end loop;
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty);
      end if;
    end if;
  end loop;
  return inv_finish_movement(p_company_id, p_key, jsonb_build_object('action', p_action, 'lines', v_out));
end;
$$;

create or replace function inv_transfer_receive(p_company_id uuid, p_transfer_id uuid, p_key text, p_lines jsonb default null, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  tr inv_transfers; lt inv_locations; lf inv_locations; h jsonb; v_mid uuid; e jsonb; u inv_units; i inv_items; t record; r record;
  v_lines jsonb; v_seen uuid[] := '{}'; v_cond text; v_bin uuid; v_qty numeric; v_rental uuid; v_dest uuid; v_out jsonb := '[]'::jsonb; v_left integer;
  v_status text; v_sigs text[] := '{}'; v_sig text;
begin
  perform inv_ctx(p_company_id);
  select * into tr from inv_transfers where id = p_transfer_id;
  if tr.id is null then raise exception 'Transfer not found' using errcode = 'P0002'; end if;
  lt := inv_loc(p_company_id, tr.to_location_id);
  select * into lf from inv_locations where id = tr.from_location_id;
  h := inv_begin_movement(p_company_id, 'transfer_receive', p_key,
         jsonb_build_object('transfer', p_transfer_id, 'lines', p_lines, 'note', p_note),
         jsonb_build_object('transfer_id', tr.id, 'from_location_id', tr.from_location_id, 'to_location_id', lt.id, 'note', p_note));
  if (h->>'replay')::boolean then return h->'result'; end if;
  v_mid := (h->>'movement_id')::uuid;
  select * into tr from inv_transfers where id = p_transfer_id for update;
  if tr.status <> 'in_transit' then raise exception 'Transfer % is already %', tr.code, tr.status using errcode = '23514'; end if;
  -- NEW-V4: receiving everything has to be asked for. A missing, null or empty list is never "everything": it is refused, so a blank form or a half-built call cannot
  -- close a transfer. "Everything" is the explicit {"all": true}; a partial arrival is the list of what arrived.
  if p_lines is null or p_lines = '[]'::jsonb or p_lines = 'null'::jsonb then
    raise exception 'Say what arrived: list the items and quantities received, or choose to receive everything that is still in transit' using errcode = '22023';
  end if;
  if jsonb_typeof(p_lines) = 'object' then
    if p_lines is distinct from '{"all": true}'::jsonb then raise exception 'To receive everything, send exactly {"all": true}; otherwise list what arrived' using errcode = '22023'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('unit_id', x.id)), '[]'::jsonb) into v_lines from inv_units x
     where x.transfer_id = tr.id and x.custody_kind = 'transit' and x.lifecycle = 'active';
    select v_lines || coalesce(jsonb_agg(jsonb_build_object('item_id', b.item_id, 'qty', b.qty, 'from_condition', b.condition, 'condition', b.condition, 'rental_id', b.rental_id)), '[]'::jsonb) into v_lines
      from inv_balances b where b.transfer_id = tr.id and b.holder_kind = 'transit' and b.qty > 0;
  else
    v_lines := p_lines;
  end if;
  perform inv_lines_array(v_lines);
  perform inv_lock_lines(v_lines);
  for e in select x from jsonb_array_elements(v_lines) x loop
    v_bin := nullif(e->>'bin_id', '')::uuid;
    perform inv_check_bin(v_bin, lt.id);
    if nullif(e->>'unit_id', '') is not null then
      u := inv_unit_lock((e->>'unit_id')::uuid);
      if u.id = any (v_seen) then raise exception '% is listed twice', u.code using errcode = '22023'; end if;
      v_seen := v_seen || u.id;
      if u.custody_kind <> 'transit' or u.transfer_id is distinct from tr.id then
        raise exception '% is not part of transfer % (it is %)', u.code, tr.code, inv_custody_words(u.custody_kind) using errcode = '23514';
      end if;
      v_cond := inv_valid_condition(coalesce(e->>'condition', u.condition));
      perform inv_unit_move(u.id, 'warehouse', lt.id, v_bin, p_condition => v_cond);
      update inv_units set home_location_id = null where id = u.id;   -- a deliberate transfer makes the receiving warehouse the home
      perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, 'transit', 'warehouse', p_from_loc => tr.from_location_id, p_to_loc => lt.id, p_to_bin => v_bin,
                     p_cond_from => u.condition, p_cond_to => v_cond, p_note => e->>'note');
      v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'condition', v_cond, 'available', v_cond in ('good', 'fair'));
    else
      i := inv_get_item(nullif(e->>'item_id', '')::uuid);
      v_qty := inv_check_qty(i.id, (e->>'qty')::numeric);
      v_rental := nullif(e->>'rental_id', '')::uuid;
      -- A counted line repeated EXACTLY (same item, quantity, condition before and after, shelf, rental and note) is a double entry, not a second batch: refused, so a double click or
      -- a pasted row cannot receive twice what was meant once, even when enough is in transit for both. A different quantity, condition, shelf or rental is a real, separate line.
      v_sig := concat_ws('|', i.id::text, trim_scale(v_qty)::text, coalesce(nullif(e->>'from_condition', ''), '-'), coalesce(nullif(e->>'condition', ''), '-'), coalesce(v_bin::text, '-'), coalesce(v_rental::text, '-'), coalesce(btrim(e->>'note'), ''));
      if v_sig = any (v_sigs) then
        raise exception '% is listed twice with the same quantity and condition. Nothing was received: list it once, or change the condition, shelf or quantity if these are different batches', i.name using errcode = '22023';
      end if;
      v_sigs := v_sigs || v_sig;
      for t in select * from inv_take_qty(i.id, v_qty, 'transit', p_transfer => tr.id, p_condition => nullif(e->>'from_condition', ''), p_rental => v_rental,
                                           p_rentals => case when v_rental is null then 'any' else 'only' end, p_where => 'in transit on ' || tr.code) loop
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), t.condition), true);
        v_dest := inv_bal_ensure(i.company_id, i.id, 'warehouse', v_cond, lt.id, v_bin, p_rental => t.rental_id);
        perform inv_bal_change(t.balance_id, -t.taken);
        perform inv_bal_change(v_dest, t.taken);
        perform inv_ml(v_mid, p_company_id, i.id, null, t.taken, 'transit', 'warehouse', p_from_loc => tr.from_location_id, p_to_loc => lt.id, p_to_bin => v_bin,
                       p_from_bal => t.balance_id, p_to_bal => v_dest, p_cond_from => t.condition, p_cond_to => v_cond, p_note => e->>'note');
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', t.taken, 'condition', v_cond, 'available', v_cond = 'good');
      end loop;
    end if;
  end loop;
  select (select count(*) from inv_units x where x.transfer_id = tr.id and x.custody_kind = 'transit' and x.lifecycle = 'active')
       + (select count(*) from inv_balances b where b.transfer_id = tr.id and b.holder_kind = 'transit' and b.qty > 0) into v_left;
  if v_left = 0 then
    update inv_transfers set status = 'received', received_by = auth.uid(), received_at = now() where id = tr.id;
    v_status := 'received';
  else
    v_status := 'in_transit';
  end if;
  return inv_finish_movement(p_company_id, p_key, jsonb_build_object('transfer_id', tr.id, 'transfer_code', tr.code, 'status', v_status, 'still_on_the_way', v_left, 'lines', v_out));
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. A project return received at another warehouse (owner decision): counted once where it physically is, home unchanged until a deliberate transfer.
--    inv_units.location_id stays the physical warehouse (every count and availability read uses it), so the unit is counted in exactly one place.
--    home_location_id is null when the unit is at its home. It is set only by receiving a project return at a different warehouse, and it is cleared when the unit is
--    back at home or when a transfer is received (a deliberate transfer makes the receiving warehouse the new home). Counted (non-serialised) stock has no per-item home:
--    it is simply counted on the shelf where it was received until it is transferred.
-- -----------------------------------------------------------------------------
alter table inv_units add column if not exists home_location_id uuid references inv_locations(id);

create or replace function inv_units_home_sync() returns trigger language plpgsql as $$
begin
  if new.home_location_id is not null and new.custody_kind = 'warehouse' and new.location_id = new.home_location_id then new.home_location_id := null; end if;
  return new;
end;
$$;
drop trigger if exists inv_units_home_sync on inv_units;
create trigger inv_units_home_sync before update on inv_units for each row execute function inv_units_home_sync();
revoke all on function inv_units_home_sync() from public, anon, authenticated;

create or replace function inv_return_from_project(p_company_id uuid, p_location_id uuid, p_project_id uuid, p_key text, p_lines jsonb, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  l inv_locations; pr proj_projects; h jsonb; v_mid uuid; e jsonb; u inv_units; i inv_items; t record;
  v_seen uuid[] := '{}'; v_cond text; v_bin uuid; v_qty numeric; v_rental uuid; v_dest uuid; v_out jsonb := '[]'::jsonb; v_have numeric; v_note jsonb; v_was uuid;
begin
  perform inv_ctx(p_company_id);
  l := inv_loc(p_company_id, p_location_id);
  perform inv_lines_array(p_lines);
  pr := inv_get_project(p_project_id, false);
  h := inv_begin_movement(p_company_id, 'return_project', p_key,
         jsonb_build_object('location', p_location_id, 'project', p_project_id, 'lines', p_lines, 'note', p_note),
         jsonb_build_object('project_id', pr.id, 'to_location_id', l.id, 'note', p_note));
  if (h->>'replay')::boolean then return h->'result'; end if;
  v_mid := (h->>'movement_id')::uuid;
  perform inv_lock_lines(p_lines);
  for e in select x from jsonb_array_elements(p_lines) x loop
    v_bin := nullif(e->>'bin_id', '')::uuid;
    perform inv_check_bin(v_bin, l.id);
    if nullif(e->>'unit_id', '') is not null then
      u := inv_unit_lock((e->>'unit_id')::uuid);
      if u.id = any (v_seen) then raise exception '% is listed twice', u.code using errcode = '22023'; end if;
      v_seen := v_seen || u.id;
      i := inv_get_item(u.item_id);
      perform inv_check_sharing(i.company_id, l.company_id);
      if u.custody_kind <> 'project' or u.project_id is distinct from pr.id then
        raise exception '% was not dispatched to project % (it is %), so it cannot be returned from there', u.code, pr.reference, inv_custody_words(u.custody_kind) using errcode = '23514';
      end if;
      v_cond := inv_valid_condition(e->>'condition');
      v_was := u.location_id;
      perform inv_unit_move(u.id, 'warehouse', l.id, v_bin, p_condition => v_cond);
      -- Received at a warehouse other than the unit's own: it is physically here and counted here, once. Its home stays where it was until someone makes a deliberate transfer.
      if v_was is not null and v_was <> l.id then
        update inv_units set home_location_id = coalesce(home_location_id, v_was) where id = u.id;
      end if;
      perform inv_reservation_return(pr.id, u.item_id, u.id, 1);
      perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, 'project', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_from_proj => pr.id,
                     p_cond_from => u.condition, p_cond_to => v_cond, p_note => e->>'note');
      v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'condition', v_cond, 'available', v_cond in ('good', 'fair'));
    else
      i := inv_get_item(nullif(e->>'item_id', '')::uuid);
      perform inv_check_sharing(i.company_id, l.company_id);
      v_qty := inv_check_qty(i.id, (e->>'qty')::numeric);
      v_cond := inv_valid_condition(e->>'condition', true);
      v_rental := nullif(e->>'rental_id', '')::uuid;
      select coalesce(sum(b.qty), 0) into v_have from inv_balances b where b.item_id = i.id and b.holder_kind = 'project' and b.project_id = pr.id;
      if v_have = 0 then raise exception '% was never dispatched to project %, so it cannot be returned from there', i.name, pr.reference using errcode = '23514'; end if;
      for t in select * from inv_take_qty(i.id, v_qty, 'project', p_project => pr.id, p_rental => v_rental,
                                           p_rentals => case when v_rental is null then 'any' else 'only' end, p_where => 'on project ' || pr.reference) loop
        v_dest := inv_bal_ensure(i.company_id, i.id, 'warehouse', v_cond, l.id, v_bin, p_rental => t.rental_id);
        perform inv_bal_change(t.balance_id, -t.taken);
        perform inv_bal_change(v_dest, t.taken);
        perform inv_ml(v_mid, p_company_id, i.id, null, t.taken, 'project', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_from_proj => pr.id,
                       p_from_bal => t.balance_id, p_to_bal => v_dest, p_cond_from => t.condition, p_cond_to => v_cond, p_note => e->>'note');
      end loop;
      perform inv_reservation_return(pr.id, i.id, null, v_qty);
      v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty, 'condition', v_cond, 'available', v_cond = 'good');
    end if;
  end loop;
  perform inv_refresh_project_requests(pr.id);
  -- Return checklist (launch package 3): inside this same transaction, only for a company that switched it on. A note failure refuses the whole return.
  if inv_project_notes_enabled(p_company_id) then v_note := inv_make_project_note(v_mid); end if;
  return inv_finish_movement(p_company_id, p_key, jsonb_build_object('project_id', pr.id, 'lines', v_out)
           || case when v_note is null then '{}'::jsonb else jsonb_build_object('note_id', v_note->'note_id', 'note_no', v_note->'note_no') end);
end;
$$;
revoke all on function inv_return_from_project(uuid, uuid, uuid, text, jsonb, text) from public, anon;
grant execute on function inv_return_from_project(uuid, uuid, uuid, text, jsonb, text) to authenticated;
-- ===== END MIGRATION 20270126001300_warehouse_scope_and_transfer_receipt.sql =====

do $check$
declare bad text; n int;
begin
  select count(*), string_agg(check_name || ' => ' || result, E'\n' order by row_no) into n, bad from (
-- Batch 2, rows 98 to 101: READ-ONLY verification. Changes nothing. Run it after the four migrations. Every row must say PASS.
-- Each check looks for a marker that only the new definition contains (the marker text is shown), so a repeat of an older definition is caught.
with defs(check_name, marker, def) as (values
  ('proj_lock_handover (authority first, null-safe)', 'proj_handover_actor_ok', pg_get_functiondef('public.proj_lock_handover(uuid)'::regprocedure)),
  ('proj_withdraw_handover (founder cover, reason, none after acceptance)', 'crm_is_founder', pg_get_functiondef('public.proj_withdraw_handover(uuid, text)'::regprocedure)),
  ('crm_decide_approval (first decision wins)', 'already been decided', pg_get_functiondef('public.crm_decide_approval(uuid, text, text)'::regprocedure)),
  ('crm_quote_decide_approval (locks before the hash check)', 'for update', pg_get_functiondef('public.crm_quote_decide_approval(uuid, text, text, text)'::regprocedure)),
  ('crm_request_approval (names the blocker)', 'blocking_approval', pg_get_functiondef('public.crm_request_approval(uuid, uuid)'::regprocedure)),
  ('proj_dp_release (links a shared requirement, names a retired line)', 'tech:', pg_get_functiondef('public.proj_dp_release(uuid, uuid[])'::regprocedure)),
  ('inv_import_handover_internal (late import does not double)', 'already released from the Tracker plan', pg_get_functiondef('public.inv_import_handover_internal(uuid, uuid)'::regprocedure)),
  ('inv_refresh_request_status (settles after cancelled lines)', 'Every line was cancelled', pg_get_functiondef('public.inv_refresh_request_status(uuid)'::regprocedure)),
  ('inv_reservation_return (a returned missing unit is active again)', 'no longer missing', pg_get_functiondef('public.inv_reservation_return(uuid, uuid, uuid, numeric)'::regprocedure)),
  ('inv_adjust_stock (own warehouse only; found closes the reservation once)', 'belongs to another warehouse', pg_get_functiondef('public.inv_adjust_stock(uuid, uuid, text, text, jsonb, text)'::regprocedure)),
  ('inv_reserve (a finished project reserves nothing more)', 'project is finished', pg_get_functiondef('public.inv_reserve(uuid, uuid, uuid[], numeric, text, text)'::regprocedure)),
  ('inv_proj_after_status (closes unsent lines on completion)', 'not needed any more', pg_get_functiondef('public.inv_proj_after_status()'::regprocedure)),
  ('inv_transfer_receive (never everything by default)', 'Say what arrived', pg_get_functiondef('public.inv_transfer_receive(uuid, uuid, text, jsonb, text)'::regprocedure))
)
select row_number() over () as row_no, check_name, case when position(marker in def) > 0 then 'PASS' else 'FAIL: marker not found: ' || marker end as result from defs
union all select 100, 'policy proj_handovers_select reads for the Sales founder', case when exists (select 1 from pg_policies where tablename = 'proj_handovers' and policyname = 'proj_handovers_select' and qual like '%crm_is_founder%') then 'PASS' else 'FAIL' end
union all select 101, 'new internal helper crm_person_name exists', case when to_regprocedure('public.crm_person_name(uuid)') is not null then 'PASS' else 'FAIL' end
union all select 102, 'new function proj_dp_declare_same exists', case when to_regprocedure('public.proj_dp_declare_same(uuid, uuid, jsonb)') is not null then 'PASS' else 'FAIL' end
union all select 103, 'keyed writes exist (inv_create_request_once, inv_add_request_line_once)', case when to_regprocedure('public.inv_create_request_once(text, text, uuid, uuid, text, jsonb, text, text, uuid, text)') is not null and to_regprocedure('public.inv_add_request_line_once(text, uuid, uuid, numeric, text, integer)') is not null then 'PASS' else 'FAIL' end
union all select 104, 'client_key columns and their unique indexes exist', case when exists (select 1 from information_schema.columns where table_name = 'inv_requests' and column_name = 'client_key') and exists (select 1 from information_schema.columns where table_name = 'inv_request_lines' and column_name = 'client_key') and to_regclass('public.uq_inv_requests_client_key') is not null and to_regclass('public.uq_inv_request_lines_client_key') is not null then 'PASS' else 'FAIL' end
union all select 105, 'founder bindings: exactly one global CEO and one global CTO are bound, and each still holds the unscoped grant', case when to_regclass('public.executive_founder_bindings') is not null and (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.executive_founder_bindings b join public.user_roles r on r.user_id = b.user_id and r.role = b.role and r.revoked_at is null and r.company_id is null and r.country_code is null', false, true, '')))[1]::text::int = 2
            and (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.executive_founder_bindings', false, true, '')))[1]::text::int = 2 then 'PASS' else 'FAIL: expected 2 bindings that still hold their grants (an empty database has none by design)' end
union all select 106, 'founder guards installed (user_roles, profiles, employees)', case when (select count(*) from pg_trigger where not tgisinternal and tgname in ('user_roles_founder_guard', 'profiles_founder_guard', 'employees_founder_guard')) = 3 then 'PASS' else 'FAIL' end
union all select 107, 'account-deletion guard on auth.users (WARNING only if missing: the database owner installs it with b2_r98_101_96_install_login_delete_guard.sql, which changes no founder, role or account)', case when exists (select 1 from pg_trigger where not tgisinternal and tgname = 'auth_users_founder_delete_guard') then 'PASS' else 'WARN: not installed' end
union all select 108, 'revoke_role_grant lets a founder end only scoped CEO/CTO appointments', case when position('is_global_founder' in pg_get_functiondef('public.revoke_role_grant(uuid)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all select 109, 'client_fingerprint columns exist (a reused key cannot report a different request as saved)', case when exists (select 1 from information_schema.columns where table_name = 'inv_requests' and column_name = 'client_fingerprint') and exists (select 1 from information_schema.columns where table_name = 'inv_request_lines' and column_name = 'client_fingerprint') then 'PASS' else 'FAIL' end
union all select 110, 'inv_units.home_location_id exists (a project return received at another warehouse keeps its home)', case when exists (select 1 from information_schema.columns where table_name = 'inv_units' and column_name = 'home_location_id') then 'PASS' else 'FAIL' end
union all select 111, 'proj_dp_release names ambiguous lines instead of guessing', case when position('ambiguous' in pg_get_functiondef('public.proj_dp_release(uuid, uuid[])'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all select 112, 'inv_adjust_stock refuses a unit with no warehouse unless a founder', case when position('no warehouse recorded' in pg_get_functiondef('public.inv_adjust_stock(uuid, uuid, text, text, jsonb, text)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all select 113, 'the Sales-founder cover on a handover ends at acceptance', case when to_regprocedure('public.proj_handover_actor_ok(public.proj_handovers)') is null then 'FAIL' when position('accepted' in pg_get_functiondef(to_regprocedure('public.proj_handover_actor_ok(public.proj_handovers)'))) > 0 then 'PASS' else 'FAIL' end
union all select 114, 'country CEO/CTO appointments: roles guard is founder-only and sys_admin insert excludes ceo/cto', case when to_regprocedure('public.user_roles_founder_guard()') is null then 'FAIL' when position('is_global_founder' in pg_get_functiondef(to_regprocedure('public.user_roles_founder_guard()'))) > 0 and exists (select 1 from pg_policies where tablename = 'user_roles' and policyname = 'user_roles_insert_sysadmin' and with_check like '%ceo%') then 'PASS' else 'FAIL' end
union all select 115, 'keyed request lines remember who saved them (client_actor)', case when exists (select 1 from information_schema.columns where table_name = 'inv_request_lines' and column_name = 'client_actor') then 'PASS' else 'FAIL' end
union all select 116, 'quotation milestones balance the final instalment of an all-percentage schedule', case when position('v_bal' in pg_get_functiondef('public.crm_quote_build_content(uuid, date, jsonb)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all select 117, 'account deletion records exactly the employee links it unlinked (service-only ledger functions)', case when to_regprocedure('public.account_unlink_employees(uuid, uuid[], uuid)') is null or to_regprocedure('public.account_relink_employees(uuid, uuid)') is null or to_regclass('public.account_unlink_ledger') is null then 'FAIL' else 'PASS' end
order by 1
  ) q where result not like 'PASS%' and result not like 'WARN%';
  if n > 0 then raise exception 'Batch 2 install ABORTED, nothing is installed: % verification row(s) did not pass:%', n, E'\n' || bad; end if;
end
$check$;
commit;
select 'Batch 2 rows 98 to 101: committed (preflight guard, four migrations and every verification row in one transaction)' as result;
