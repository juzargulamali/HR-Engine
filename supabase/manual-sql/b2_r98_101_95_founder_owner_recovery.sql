-- Batch 2, rows 98 to 101: OWNER-ONLY founder recovery. NOT part of the install. It CHANGES the database. Run it only when the owner has decided, outside the app, that a permanent post must change
-- (a lockout, a departure, a legal change). It works because owner SQL has no signed-in identity: the founder guards (row 98, section 4) do not apply to it, and nothing in the app, an invitation, an
-- administrator, a founder or a service key can do what this file does. Nothing here is automatic: the owner edits the two marked lines, runs the file once, and keeps the output.
--
-- What it can do: (A) move one permanent post to another existing, active account; (B) allow ONE auth.users deletion for an account that is no longer a founder.
-- What it never does: promote or remove anyone on its own, touch any other grant, change a scoped country appointment, or run in the app.
--
-- Before: run b2_r98_101_00_preflight_readonly.sql and b2_r98_101_30_preservation_readonly.sql and keep both results.
-- After: run b2_r98_101_20_verify_readonly.sql (rows 105 to 107 must PASS) and the preservation file; user_roles and executive_founder_bindings are the only things that change here.
begin;

-- >>> EDIT 1: the post (ceo or cto) and the account that takes it over. Both must already exist; the new holder must be an active account.
select set_config('b2.recover_role', 'ceo', true);                                   -- 'ceo' or 'cto'
select set_config('b2.recover_new_holder', '00000000-0000-0000-0000-000000000000', true);   -- auth.users.id of the new holder (replace the zeros)

do $recover$
declare v_role app_role := current_setting('b2.recover_role')::app_role; v_new uuid := current_setting('b2.recover_new_holder')::uuid; v_old uuid;
begin
  if v_new = '00000000-0000-0000-0000-000000000000'::uuid then raise exception 'Edit the new holder first (EDIT 1). Nothing was changed.'; end if;
  if v_role not in ('ceo', 'cto') then raise exception 'Only the ceo or cto post can be recovered.'; end if;
  if auth.uid() is not null or current_user in ('authenticated', 'anon', 'service_role') then raise exception 'This file is for the database owner only.'; end if;
  if not exists (select 1 from public.profiles where id = v_new and account_status = 'active') then raise exception 'The new holder must be an existing, active account.'; end if;
  if exists (select 1 from public.executive_founder_bindings where user_id = v_new and role <> v_role) then raise exception 'That account already holds the other permanent post.'; end if;
  select user_id into v_old from public.executive_founder_bindings where role = v_role;
  -- end the old holder's global grant (kept as history), grant the new holder, move the binding. The guards let owner SQL through.
  update public.user_roles set revoked_at = now() where role = v_role and revoked_at is null and company_id is null and country_code is null and user_id is distinct from v_new;
  if not exists (select 1 from public.user_roles where user_id = v_new and role = v_role and revoked_at is null and company_id is null and country_code is null) then
    insert into public.user_roles (user_id, role, granted_by) values (v_new, v_role, v_new);
  end if;
  delete from public.executive_founder_bindings where role = v_role;
  insert into public.executive_founder_bindings (role, user_id) values (v_role, v_new);
  raise notice 'Recovered the % post: % -> %', v_role, v_old, v_new;
end
$recover$;

-- >>> OPTIONAL (B): allow ONE deletion of an auth.users row that the guard would stop. Uncomment, put the id in, run, and the setting ends with this transaction.
-- select set_config('app.founder_owner_recovery', 'on', true);
-- delete from auth.users where id = '00000000-0000-0000-0000-000000000000' and id not in (select user_id from public.executive_founder_bindings);

-- The result, for the owner's records:
select b.role, b.user_id, u.email, (select count(*) from public.user_roles r where r.user_id = b.user_id and r.role = b.role and r.revoked_at is null and r.company_id is null and r.country_code is null) as active_global_grants
  from public.executive_founder_bindings b join auth.users u on u.id = b.user_id order by b.role;
commit;
