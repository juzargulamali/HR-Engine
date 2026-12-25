-- Batch 2 owner pack, file 96. Installs ONLY the account-deletion guard on auth.users, when the verify file (row 107) reports it missing.
-- Run it as the database OWNER (a role allowed to create a trigger on auth.users). It changes no founder, no role, no account and no data:
-- it creates/replaces one function and one trigger, and is safe to run twice. File 95 is NOT for this: it changes a founder post.
-- Never repair a missing guard by moving a login or a grant to someone else.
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
drop trigger if exists auth_users_founder_delete_guard on auth.users;
create trigger auth_users_founder_delete_guard before delete on auth.users for each row execute function public.auth_users_founder_delete_guard();
select 'installed' as result, exists (select 1 from pg_trigger where not tgisinternal and tgname = 'auth_users_founder_delete_guard') as trigger_present;
