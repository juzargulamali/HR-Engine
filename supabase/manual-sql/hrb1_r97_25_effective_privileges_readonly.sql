-- HR Batch 1, row 97: READ-ONLY effective privileges. Changes nothing. Run it after migration 20270126000900.
-- It tests what each role can really do (has_function_privilege / has_table_privilege follow PUBLIC and role membership), for every object row 97 adds
-- or replaces. 'FAIL' names the object and the role. The expected value is in the 'expected' column; 'ok' says whether they agree.
-- service_role is asserted only for objects row 97 ADDS (withdrawn there); for objects it replaces, the access list row 94 or 96 left is kept and not judged here.
with objs(kind, sig, anon_ok, auth_ok, service_ok) as (values
  ('function', 'public.payroll_release_exception_request(uuid, text)', false, true, false),
  ('function', 'public.payroll_release_exception_decide(uuid, text, text, text)', false, true, false),
  ('function', 'public.payroll_release_exception_view(uuid)', false, true, false),
  ('function', 'public.payroll_release_exception_list()', false, true, false),
  ('function', 'public.payroll_reconciliation_download_allowed(uuid)', false, true, false),
  ('function', 'public.payroll_reconciliation_export(uuid)', false, true, null),
  ('function', 'public.payroll_run_state(uuid)', false, true, null),
  ('function', 'public.hr_leave_advance_rechecks()', false, true, null),
  ('function', 'public.payroll_is_founder(uuid)', false, true, false),
  ('function', 'public.payroll_is_founder_user(uuid, uuid)', false, false, false),
  ('function', 'public.payroll_user_is_global_executive(uuid)', false, false, false),
  ('function', 'public.payroll_exception_requester_eligible(uuid, uuid)', false, false, false),
  ('function', 'public.payroll_release_exception_basis(uuid)', false, false, false),
  ('function', 'public.payroll_release_exception_deciders(uuid, uuid)', false, false, false),
  ('function', 'public.payroll_release_exceptions_guard()', false, false, false),
  ('function', 'public.leave_pay_findings_release_guard()', false, false, false),
  ('function', 'public.leave_advance_recheck(uuid, numeric)', false, false, null),
  ('function', 'public.leave_ledger_integrity_guard()', false, false, null),
  ('table', 'public.payroll_release_exceptions', false, true, false),
  ('table', 'public.payroll_run_exports', false, true, null))
select o.kind, o.sig as object,
       case o.kind when 'function' then has_function_privilege('anon', o.sig, 'execute') else has_table_privilege('anon', o.sig, 'select') end as anon_has,
       case o.kind when 'function' then has_function_privilege('authenticated', o.sig, 'execute') else has_table_privilege('authenticated', o.sig, 'select') end as authenticated_has,
       case when not exists (select 1 from pg_roles where rolname = 'service_role') then null
            when o.kind = 'function' then has_function_privilege('service_role', o.sig, 'execute') else has_table_privilege('service_role', o.sig, 'select') end as service_role_has,
       case o.kind when 'table' then has_table_privilege('authenticated', o.sig, 'insert') or has_table_privilege('authenticated', o.sig, 'update') or has_table_privilege('authenticated', o.sig, 'delete') end as authenticated_can_write,
       (o.anon_ok, o.auth_ok, o.service_ok) as expected_anon_auth_service,
       case when (case o.kind when 'function' then has_function_privilege('anon', o.sig, 'execute') else has_table_privilege('anon', o.sig, 'select') end) = o.anon_ok
                 and (case o.kind when 'function' then has_function_privilege('authenticated', o.sig, 'execute') else has_table_privilege('authenticated', o.sig, 'select') end) = o.auth_ok
                 and coalesce((case when not exists (select 1 from pg_roles where rolname = 'service_role') then o.service_ok
                                    when o.kind = 'function' then has_function_privilege('service_role', o.sig, 'execute') else has_table_privilege('service_role', o.sig, 'select') end) = o.service_ok, true)
                 and (o.kind = 'function' or not (has_table_privilege('authenticated', o.sig, 'insert') or has_table_privilege('authenticated', o.sig, 'update') or has_table_privilege('authenticated', o.sig, 'delete')))
            then 'ok' else 'FAIL' end as verdict
from objs o order by 1, 2;
