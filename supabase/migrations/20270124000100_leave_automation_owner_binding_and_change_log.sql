-- Leave automation, finish (row 80): the owner binding, the switch change log and a state version on the two switches. Additive, idempotent, one transaction.
-- Changes NO existing row and NO existing function body: both switches keep their current state (a reinstall never resets a switch). Posts no ledger row. Registers no scheduler.
-- WHAT THIS ADDS
--   1. public.leave_automation_operators: the explicit owner binding. Initially EMPTY. Rows are created only by the one-time owner pack (supabase/manual-sql/lvauto_80_provision_operator.sql).
--      No API role can read or write it. No hard-coded identity, no elevation for HR, managers, regional roles, all administrators or all founders.
--   2. public.lbc_owner_actor() / public.lbc_assert_owner(): the check every protected function repeats UNDER THE CALL. The caller (auth.uid()) must be an ACTIVE operator, the profile must be
--      active (is_active and account_status 'active'), the person must hold a GLOBAL System Administrator role (sys_admin, no company, no country, not revoked) and pay_session_active() must be true (a live session).
--      The web layout gate alone is not sufficient and no client-provided actor is ever read. One plain denial for every failure (no probing).
--   3. public.leave_automation_is_operator(): boolean for the signed-in user, never raises. Lets the page decide whether to show anything actionable.
--   4. public.automation_job_changes: append-only log of every switch change (who, which job, when, the request reference, the readiness fingerprint and review reference, the resulting state).
--   5. automation_job_settings.state_version (integer, starts at 0). A trigger bumps it and logs the change on EVERY change of the enabled flag, whoever makes it (the app function or the owner SQL files).
-- DEPENDS ON row 79 (20270123001100). INDEPENDENT of any other pending migration. ROLLBACK: supabase/manual-sql/lvauto_90_rollback.sql (refuses once any switch change or run is recorded).
begin;

do $$
begin
  if to_regclass('public.automation_job_settings') is null or to_regclass('public.automation_job_runs') is null or to_regprocedure('public.pay_session_active()') is null
     or to_regprocedure('public.leave_accrual_post_batch(uuid,jsonb)') is null then
    raise exception 'Install 20270123001100 (row 79) first. Nothing was changed.';
  end if;
end $$;

-- 1. Owner binding -------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.leave_automation_operators (
  user_id         uuid primary key references public.profiles(id),
  active          boolean not null default true,
  provisioned_at  timestamptz not null default now(),
  provisioned_by  text not null default 'owner pack',
  withdrawn_at    timestamptz
);
alter table public.leave_automation_operators enable row level security;
revoke all on public.leave_automation_operators from public, anon, authenticated;

create or replace function public.leave_automation_operators_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.audit_log (table_name, record_id, action, actor_id, before_data, after_data, origin)
  values ('leave_automation_operators', null, lower(tg_op), auth.uid(), case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end, case when tg_op in ('UPDATE', 'INSERT') then to_jsonb(new) end, 'owner_sql');
  return coalesce(new, old);
end;
$$;
revoke all on function public.leave_automation_operators_audit() from public, anon, authenticated;
drop trigger if exists audit_leave_automation_operators on public.leave_automation_operators;
create trigger audit_leave_automation_operators after insert or update on public.leave_automation_operators for each row execute function public.leave_automation_operators_audit();

-- 2. The owner check -------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.lbc_owner_actor()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select o.user_id
  from public.leave_automation_operators o
  join public.profiles p on p.id = o.user_id
  where auth.uid() is not null
    and o.user_id = auth.uid()
    and o.active
    and p.is_active
    and p.account_status = 'active'
    and exists (select 1 from public.user_roles ur where ur.user_id = o.user_id and ur.role = 'sys_admin' and ur.company_id is null and ur.country_code is null and ur.revoked_at is null)
    and public.pay_session_active();
$$;

create or replace function public.lbc_assert_owner()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v uuid := public.lbc_owner_actor();
begin
  if v is null then
    raise exception 'Only the system owner may do this.' using errcode = '42501';
  end if;
  return v;
end;
$$;

create or replace function public.leave_automation_is_operator()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.lbc_owner_actor() is not null;
$$;

revoke all on function public.lbc_owner_actor() from public, anon, authenticated;
revoke all on function public.lbc_assert_owner() from public, anon, authenticated;
revoke all on function public.leave_automation_is_operator() from public, anon;
grant execute on function public.leave_automation_is_operator() to authenticated;

-- 3. Change log -------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.automation_job_changes (
  id                    uuid primary key default gen_random_uuid(),
  job_key               text not null check (job_key in ('leave_accrual', 'comp_day_expiry')),
  action                text not null check (action in ('enable', 'pause', 'sql_enable', 'sql_disable', 'emergency_disable_sql')),
  actor_user_id         uuid,
  actor_label           text not null,
  at                    timestamptz not null default now(),
  request_id            uuid unique,
  readiness_fingerprint text,
  review_hash           text,
  resulting_state       jsonb not null default '{}'::jsonb
);
create index if not exists automation_job_changes_job on public.automation_job_changes (job_key, at desc);
alter table public.automation_job_changes enable row level security;
revoke all on public.automation_job_changes from public, anon, authenticated;

create or replace function public.automation_job_changes_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'The switch change log is append-only.' using errcode = '42501';
end;
$$;
revoke all on function public.automation_job_changes_immutable() from public, anon, authenticated;
drop trigger if exists automation_job_changes_immutable on public.automation_job_changes;
create trigger automation_job_changes_immutable before update or delete on public.automation_job_changes for each row execute function public.automation_job_changes_immutable();
drop trigger if exists automation_job_changes_no_truncate on public.automation_job_changes;
create trigger automation_job_changes_no_truncate before truncate on public.automation_job_changes for each statement execute function public.automation_job_changes_immutable();

-- 4. State version and the one place every switch change is recorded --------------------------------------------------------------------------------------------------------------
alter table public.automation_job_settings add column if not exists state_version integer not null default 0;

create or replace function public.automation_job_settings_version_bump()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.enabled is distinct from old.enabled then new.state_version := old.state_version + 1; end if;
  return new;
end;
$$;
revoke all on function public.automation_job_settings_version_bump() from public, anon, authenticated;
drop trigger if exists automation_job_settings_version_bump on public.automation_job_settings;
create trigger automation_job_settings_version_bump before update on public.automation_job_settings for each row execute function public.automation_job_settings_version_bump();

-- A change made by the app function writes its own, richer row (it sets lvauto.in_owner_fn for the transaction). Any OTHER change of the flag (the owner SQL files, a hand-typed update)
-- is logged here, so no switch change is ever unrecorded. lvauto_71 names itself 'emergency_disable_sql'; nothing else can choose the action text.
create or replace function public.automation_job_settings_log_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.enabled is distinct from old.enabled and coalesce(current_setting('lvauto.in_owner_fn', true), '') <> 'on' then
    insert into public.automation_job_changes (job_key, action, actor_user_id, actor_label, readiness_fingerprint, resulting_state)
    values (new.job_key,
            case when not new.enabled and coalesce(current_setting('lvauto.action', true), '') = 'emergency_disable_sql' then 'emergency_disable_sql' when new.enabled then 'sql_enable' else 'sql_disable' end,
            auth.uid(),
            coalesce(nullif(left(current_setting('lvauto.actor_label', true), 120), ''), 'database owner (SQL)'),
            nullif(current_setting('lvauto.readiness_fingerprint', true), ''),
            jsonb_build_object('status', case when new.enabled then 'enabled' else 'paused' end, 'enabled', new.enabled, 'state_version', new.state_version));
  end if;
  return new;
end;
$$;
revoke all on function public.automation_job_settings_log_change() from public, anon, authenticated;
drop trigger if exists automation_job_settings_log_change on public.automation_job_settings;
create trigger automation_job_settings_log_change after update on public.automation_job_settings for each row execute function public.automation_job_settings_log_change();

commit;
