-- ONE-TIME OWNER STEP (changes data; not a migration): name the ONE account that may enable and pause the leave automation in the app. Run it once, after rows 80 and 81 are installed.
-- The binding starts EMPTY: until you run this nobody can switch anything from the app. No identity is built into the software.
-- Type the owner's sign-in email (the account must be ACTIVE and hold the global System Administrator role) in THIS session, then run the file:
--     set lvauto.operator_email = 'owner@your-company.example';
-- To withdraw the binding later (no one can then switch from the app):   set lvauto.operator_action = 'withdraw';   (with the same email)
-- It refuses, changing nothing, when the email is empty, matches no account or more than one, the account is not active, or it is not a global System Administrator (no company, no country, not revoked).
-- It prints a count only, never an email, name or id. Every change is audited (audit_log, table leave_automation_operators).
begin;

do $$
declare
  v_email text := lower(btrim(coalesce(current_setting('lvauto.operator_email', true), '')));
  v_action text := lower(btrim(coalesce(current_setting('lvauto.operator_action', true), '')));
  v_ids uuid[];
begin
  if to_regclass('public.leave_automation_operators') is null then
    raise exception 'ABORT: row 80 (20270124000100) is not installed. Nothing changed.';
  end if;
  if v_email = '' then
    raise exception 'ABORT: name the owner account first, in this session: set lvauto.operator_email = ''owner@your-company.example''. Nothing changed.';
  end if;
  select array_agg(p.id) into v_ids from public.profiles p where lower(btrim(p.email)) = v_email;
  if v_ids is null then raise exception 'ABORT: no account has that email. Nothing changed.'; end if;
  if cardinality(v_ids) > 1 then raise exception 'ABORT: more than one account has that email. Nothing changed.'; end if;
  if v_action = 'withdraw' then
    update public.leave_automation_operators set active = false, withdrawn_at = now() where user_id = v_ids[1] and active;
    return;
  end if;
  if v_action <> '' then raise exception 'ABORT: unknown lvauto.operator_action. Nothing changed.'; end if;
  if not exists (select 1 from public.profiles p where p.id = v_ids[1] and p.is_active and p.account_status = 'active') then
    raise exception 'ABORT: that account is not active. Nothing changed.';
  end if;
  if not exists (select 1 from public.user_roles ur where ur.user_id = v_ids[1] and ur.role = 'sys_admin' and ur.company_id is null and ur.country_code is null and ur.revoked_at is null) then
    raise exception 'ABORT: that account is not a System Administrator for all companies. Nothing changed.';
  end if;
  insert into public.leave_automation_operators (user_id, active, provisioned_by) values (v_ids[1], true, 'owner pack lvauto_80')
  on conflict (user_id) do update set active = true, withdrawn_at = null, provisioned_by = 'owner pack lvauto_80';
end $$;

select count(*) filter (where active) as active_operators, count(*) as bindings_ever from public.leave_automation_operators;
commit;
