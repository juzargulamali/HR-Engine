-- Batch 2, rows 98 to 101: READ-ONLY effective privileges. Changes nothing. Run it after the four migrations. 'FAIL' names the object and the role.
-- The founder bindings table is closed to everyone: see the last row.
-- has_function_privilege follows PUBLIC and role membership, so this is what each role can really do on the hosted project, default grants included.
with objs(sig, anon_ok, auth_ok) as (values
  ('public.proj_lock_handover(uuid)', false, false), ('public.proj_withdraw_handover(uuid, text)', false, true), ('public.crm_person_name(uuid)', false, false),
  ('public.crm_decide_approval(uuid, text, text)', false, true), ('public.crm_quote_decide_approval(uuid, text, text, text)', false, true), ('public.crm_request_approval(uuid, uuid)', false, true),
  ('public.proj_dp_release(uuid, uuid[])', false, true), ('public.proj_dp_declare_same(uuid, uuid, jsonb)', false, true), ('public.inv_import_handover_internal(uuid, uuid)', false, false),
  ('public.inv_refresh_request_status(uuid)', false, false), ('public.inv_reservation_return(uuid, uuid, uuid, numeric)', false, false), ('public.inv_adjust_stock(uuid, uuid, text, text, jsonb, text)', false, true),
  ('public.inv_reserve(uuid, uuid, uuid[], numeric, text, text)', false, true), ('public.inv_transfer_receive(uuid, uuid, text, jsonb, text)', false, true),
  ('public.inv_create_request_once(text, text, uuid, uuid, text, jsonb, text, text, uuid, text)', false, true), ('public.inv_add_request_line_once(text, uuid, uuid, numeric, text, integer)', false, true),
  ('public.is_global_founder()', false, true), ('public.is_protected_founder(uuid)', false, true), ('public._founder_binding_role(uuid)', false, true), ('public._founder_role_is_bound(app_role)', false, true), ('public._founder_guarded_caller()', false, true),
  ('public.account_unlink_employees(uuid, uuid[], uuid)', false, false), ('public.account_unlinked_by(uuid)', false, false), ('public.account_relink_employees(uuid, uuid)', false, false), ('public.account_unlink_forget(uuid)', false, false),
  ('public.revoke_role_grant(uuid)', false, true), ('public.inv_return_from_project(uuid, uuid, uuid, text, jsonb, text)', false, true),
  ('public.user_roles_founder_guard()', false, false), ('public.profiles_founder_guard()', false, false), ('public.employees_founder_guard()', false, false), ('public.inv_units_home_sync()', false, false))
select o.sig as object, has_function_privilege('anon', o.sig, 'execute') as anon_has, has_function_privilege('authenticated', o.sig, 'execute') as authenticated_has,
       (o.anon_ok, o.auth_ok) as expected_anon_auth,
       case when has_function_privilege('anon', o.sig, 'execute') = o.anon_ok and has_function_privilege('authenticated', o.sig, 'execute') = o.auth_ok then 'ok' else 'FAIL' end as verdict
from objs o
union all select 'executive_founder_bindings (table)', has_table_privilege('anon', 'public.executive_founder_bindings', 'select'), has_table_privilege('authenticated', 'public.executive_founder_bindings', 'select'), (false, false),
       case when not has_table_privilege('anon', 'public.executive_founder_bindings', 'select') and not has_table_privilege('authenticated', 'public.executive_founder_bindings', 'select') then 'ok' else 'FAIL' end
order by 1;
