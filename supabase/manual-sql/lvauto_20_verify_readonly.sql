-- READ-ONLY verifier for 20270123000900 / 20270123001000 / 20270123001100 (rows 77 to 79). Changes nothing. Aggregate OK / NOT OK rows only: no names, no per-person amounts.
-- Every 'check' row must say OK. Run it as the database owner (postgres) in the Supabase SQL editor; it reads catalogues only plus two counts.
with fn(sig, role_ok, role_no, what, definer) as (values
  -- signature, roles that MUST be able to execute, roles that must NOT, description
  ('public.hr_leave_balance_facts(uuid,date)',                                          'authenticated', 'anon', 'HR facts RPC', true),
  ('public.hr_confirm_leave_balances(uuid,date,jsonb,jsonb,text,text,text)',            'authenticated', 'anon', 'HR confirm RPC', true),
  ('public.hr_preview_recovery_classification(uuid,uuid,jsonb)',                        'authenticated', 'anon', 'HR classification preview RPC', true),
  ('public.hr_classify_recovery_credit(uuid,uuid,jsonb,text,text,text)',                'authenticated', 'anon', 'HR classify RPC', true),
  ('public.hr_leave_balance_status(uuid)',                                              'authenticated', 'anon', 'HR status RPC', true),
  ('public.hr_leave_automation_status()',                                               'authenticated', 'anon', 'HR automation status RPC', true),
  ('public.leave_accrual_post_batch(uuid,jsonb)',                                       null,            'authenticated', 'service-only accrual batch', true),
  ('public.comp_expiry_post_batch(uuid,jsonb)',                                         null,            'authenticated', 'service-only expiry batch', true),
  ('public.automation_job_enabled(text)',                                               null,            'authenticated', 'service-only switch read', true),
  ('public.automation_record_run(text,text,text,jsonb)',                                null,            'authenticated', 'service-only run record', true),
  ('public.lbc_accrual_one(uuid,jsonb)',                                                null,            'authenticated', 'internal helper', true),
  ('public.lbc_expiry_one(uuid,jsonb)',                                                 null,            'authenticated', 'internal helper', true),
  ('public.lbc_facts(uuid,date)',                                                       null,            'authenticated', 'internal helper', false),
  ('public.lbc_evidence_token(uuid)',                                                   null,            'authenticated', 'internal helper', false),
  ('public.lbc_assert_hr(uuid,text)',                                                   null,            'authenticated', 'internal helper', false),
  ('public.comp_day_replay_lots(uuid,date)',                                            null,            'authenticated', 'internal helper', false),
  ('public.lbc_issue_entitlement_basis(uuid,uuid,date,text,numeric,numeric,jsonb,text)', null,           'authenticated', 'service-only entitlement basis issuer', true),
  ('public.lbc_fte_signature(uuid)',                                                    null,            'authenticated', 'internal helper', false),
  ('public.lbc_entitlement_to_date(uuid,date)',                                         null,            'authenticated', 'internal helper', false),
  ('public.lbc_active_leave_policy_id(text,date)',                                      null,            'authenticated', 'internal helper', false),
  ('public.lbc_actor_is_hr(uuid,uuid,text)',                                            null,            'authenticated', 'internal helper', false),
  ('public.hr_replay_receipt(uuid,text,text,jsonb)',                                    'authenticated', 'anon', 'HR replay receipt RPC (read-only)', true),
  ('public.hr_preview_recovery_breakdown(uuid,date,jsonb)',                             'authenticated', 'anon', 'HR Recovery parts preview RPC (read-only)', true),
  ('public.lbc_confirm_request_hash(uuid,date,jsonb,jsonb,text)',                       null,            'authenticated', 'internal helper', false),
  ('public.lbc_classify_request_hash(uuid,uuid,jsonb,text)',                            null,            'authenticated', 'internal helper', false),
  ('public.lbc_confirm_pieces(uuid,date,jsonb)',                                        null,            'authenticated', 'internal helper', false),
  ('public.lbc_reviewed_mismatch(jsonb,jsonb)',                                         null,            'authenticated', 'internal helper', false),
  ('public.lbc_class_result_json(uuid,boolean)',                                        null,            'authenticated', 'internal helper', false),
  ('public.lbc_annual_future_detail(uuid,date)',                                        null,            'authenticated', 'internal helper', false),
  ('public.leave_ledger_employee_lock()',                                               null,            'authenticated', 'ledger writer lock trigger function', false)
), fnrows as (
  select row_number() over () as n, f.*, to_regprocedure(f.sig) as oid from fn f
)
select 1 as row_no, 'check' as kind, 'tables exist: leave_balance_confirmations, recovery_credit_classifications, automation_job_settings, automation_job_runs' as what,
       case when to_regclass('public.leave_balance_confirmations') is not null and to_regclass('public.recovery_credit_classifications') is not null
             and to_regclass('public.automation_job_settings') is not null and to_regclass('public.automation_job_runs') is not null then 'OK' else 'NOT OK' end as value
union all select 2, 'check', 'row level security is enabled on all four tables',
       case when (select count(*) from pg_class where oid in (to_regclass('public.leave_balance_confirmations'), to_regclass('public.recovery_credit_classifications'), to_regclass('public.automation_job_settings'), to_regclass('public.automation_job_runs')) and relrowsecurity) = 4 then 'OK' else 'NOT OK' end
union all select 3, 'check', 'no API role (anon, authenticated) can write any of the four tables (only SELECT on the two HR-read tables)',
       case when not exists (select 1 from (values ('public.leave_balance_confirmations'), ('public.recovery_credit_classifications'), ('public.automation_job_settings'), ('public.automation_job_runs')) t(r), (values ('anon'), ('authenticated')) g(role)
                             where to_regclass(t.r) is not null and (has_table_privilege(g.role, t.r, 'insert') or has_table_privilege(g.role, t.r, 'update') or has_table_privilege(g.role, t.r, 'delete') or has_table_privilege(g.role, t.r, 'truncate'))) then 'OK' else 'NOT OK' end
union all select 4, 'check', 'anon and authenticated cannot read the two switch tables directly',
       case when not (has_table_privilege('authenticated', 'public.automation_job_settings', 'select') or has_table_privilege('anon', 'public.automation_job_settings', 'select')
                   or has_table_privilege('authenticated', 'public.automation_job_runs', 'select') or has_table_privilege('anon', 'public.automation_job_runs', 'select')) then 'OK' else 'NOT OK' end
union all select 5, 'check', 'anon cannot read the two HR-read tables', case when not (has_table_privilege('anon', 'public.leave_balance_confirmations', 'select') or has_table_privilege('anon', 'public.recovery_credit_classifications', 'select')) then 'OK' else 'NOT OK' end
union all select 6, 'check', 'both automation switches exist and are in a known state (leave_accrual, comp_day_expiry)', case when (select count(*) from automation_job_settings where job_key in ('leave_accrual', 'comp_day_expiry')) = 2 then 'OK' else 'NOT OK' end
union all select 7, 'information', 'switch state now (enabled = true means the owner has switched that job on)', (select coalesce(string_agg(job_key || '=' || case when enabled then 'ON' else 'OFF' end, ', ' order by job_key), 'none') from automation_job_settings)
union all select 8, 'information', 'recorded automation runs (0 until the owner enables a job and a scheduled run is made)', (select count(*)::text from automation_job_runs)
union all select 20 + n, 'check', 'function ' || sig || ' (' || what || '): exists, '
         || case when role_ok is not null then 'authenticated can execute, anon cannot' else 'authenticated and anon cannot execute' end,
       case when oid is null then 'NOT OK (missing)'
            when definer and not (select prosecdef from pg_proc where pg_proc.oid = fnrows.oid) then 'NOT OK (not security definer)'
            when role_ok is not null and not has_function_privilege('authenticated', oid, 'execute') then 'NOT OK (authenticated cannot execute)'
            when has_function_privilege('anon', oid, 'execute') then 'NOT OK (anon can execute)'
            when role_ok is null and has_function_privilege('authenticated', oid, 'execute') then 'NOT OK (authenticated can execute)'
            else 'OK' end
from fnrows
union all select 50, 'check', 'every new SECURITY DEFINER function pins its search_path (no mutable path)',
       case when not exists (select 1 from fnrows f join pg_proc p on p.oid = f.oid where f.oid is not null and p.prosecdef and not coalesce(p.proconfig::text like '%search_path%', false)) then 'OK' else 'NOT OK' end
union all select 53, 'check', 'service_role (where the platform has it) can execute the four service-only functions',
       case when not exists (select 1 from pg_roles where rolname = 'service_role') then 'OK (no service_role on this database)'
            when has_function_privilege('service_role', 'public.leave_accrual_post_batch(uuid,jsonb)', 'execute') and has_function_privilege('service_role', 'public.comp_expiry_post_batch(uuid,jsonb)', 'execute')
             and has_function_privilege('service_role', 'public.automation_job_enabled(text)', 'execute') and has_function_privilege('service_role', 'public.automation_record_run(text,text,text,jsonb)', 'execute') then 'OK' else 'NOT OK' end
union all select 51, 'check', 'append-only guards exist (confirmations immutable, classifications immutable) and audit triggers are installed',
       case when exists (select 1 from pg_trigger where tgrelid = to_regclass('public.leave_balance_confirmations') and tgname = 'leave_balance_confirmations_immutable')
             and exists (select 1 from pg_trigger where tgrelid = to_regclass('public.recovery_credit_classifications') and tgname = 'recovery_credit_classifications_immutable')
             and exists (select 1 from pg_trigger where tgrelid = to_regclass('public.leave_balance_confirmations') and tgname = 'audit_leave_balance_confirmations')
             and exists (select 1 from pg_trigger where tgrelid = to_regclass('public.automation_job_settings') and tgname = 'audit_automation_job_settings') then 'OK' else 'NOT OK' end
union all select 52, 'check', 'one current confirmation per employee and kind (unique partial index present)', case when to_regclass('public.leave_balance_confirmations_one_current') is not null then 'OK' else 'NOT OK' end
union all select 60, 'check', 'no employee has two current confirmations of the same kind', case when not exists (select 1 from leave_balance_confirmations where status = 'current' group by employee_id, leave_kind having count(*) > 1) then 'OK' else 'NOT OK' end
union all select 61, 'check', 'a ledger row posted by a confirmation always has its confirmation row (no orphan)',
       case when not exists (select 1 from leave_ledger l where l.reference_type = 'balance_confirmation' and not exists (select 1 from leave_balance_confirmations c where c.id = l.reference_id))
             and not exists (select 1 from comp_day_ledger l where l.reference_type = 'balance_confirmation' and not exists (select 1 from leave_balance_confirmations c where c.id = l.reference_id)) then 'OK' else 'NOT OK' end
union all select 62, 'check', 'every annual confirmation (current and superseded) has resulting_balance >= 0 and posted_delta equal to the SUM of ALL the annual ledger rows it posted (the joining-date grant and the difference row together: posted_delta already includes the grant)',
       case when not exists (select 1 from leave_balance_confirmations c where c.leave_kind = 'annual' and c.status in ('current', 'superseded')
                              and (c.resulting_balance < 0
                                   or c.posted_delta <> coalesce((select sum(l.amount_days) from leave_ledger l where l.reference_type = 'balance_confirmation' and l.reference_id = c.id and l.leave_type_code = 'annual'), 0))) then 'OK' else 'NOT OK' end
union all select 54, 'check', 'leave_entitlement_bases exists, row level security is on, and no API role (anon, authenticated) has any privilege on it',
       case when to_regclass('public.leave_entitlement_bases') is null then 'NOT OK (missing)'
            when not (select relrowsecurity from pg_class where oid = 'public.leave_entitlement_bases'::regclass) then 'NOT OK (row level security off)'
            when has_table_privilege('anon', 'public.leave_entitlement_bases', 'select') or has_table_privilege('authenticated', 'public.leave_entitlement_bases', 'select')
              or has_table_privilege('anon', 'public.leave_entitlement_bases', 'insert') or has_table_privilege('authenticated', 'public.leave_entitlement_bases', 'insert')
              or has_table_privilege('anon', 'public.leave_entitlement_bases', 'update') or has_table_privilege('authenticated', 'public.leave_entitlement_bases', 'update')
              or has_table_privilege('anon', 'public.leave_entitlement_bases', 'delete') or has_table_privilege('authenticated', 'public.leave_entitlement_bases', 'delete') then 'NOT OK (an API role has table privileges)'
            else 'OK' end
union all select 55, 'check', 'service_role (where the platform has it) can execute lbc_issue_entitlement_basis; the web server uses it to issue the entitlement basis HR confirms against',
       case when not exists (select 1 from pg_roles where rolname = 'service_role') then 'OK (no service_role on this database)'
            when to_regprocedure('public.lbc_issue_entitlement_basis(uuid,uuid,date,text,numeric,numeric,jsonb,text)') is not null
             and has_function_privilege('service_role', 'public.lbc_issue_entitlement_basis(uuid,uuid,date,text,numeric,numeric,jsonb,text)', 'execute') then 'OK' else 'NOT OK' end
union all select 56, 'check', 'the ledger writer lock trigger leave_ledger_employee_lock is installed on leave_ledger (before insert)',
       case when exists (select 1 from pg_trigger where tgrelid = 'public.leave_ledger'::regclass and tgname = 'leave_ledger_employee_lock' and not tgisinternal and (tgtype & 2) = 2 and (tgtype & 4) = 4) then 'OK' else 'NOT OK' end
union all select 57, 'check', 'no entitlement basis is consumed twice and none is consumed after it expired (a basis is single use and lasts 15 minutes)',
       case when to_regclass('public.leave_entitlement_bases') is not null and not exists (select 1 from leave_entitlement_bases where consumed_at is not null and consumed_at > expires_at) then 'OK' else 'NOT OK' end
union all select 63, 'check', 'every current or superseded confirmation posted its annual ledger rows with created_at equal to its own boundary_at (the boundary is taken under the employee lock, so a later grant always sorts after it)',
       case when not exists (select 1 from leave_balance_confirmations c join leave_ledger l on l.reference_type = 'balance_confirmation' and l.reference_id = c.id where l.created_at <> c.boundary_at) then 'OK' else 'NOT OK' end
union all select 70, 'information', 'confirmations by kind and status (annual current / recovery current / superseded)',
       (select coalesce(string_agg(leave_kind || ':' || status || '=' || n, ', ' order by leave_kind, status), 'none') from (select leave_kind, status, count(*) n from leave_balance_confirmations group by 1, 2) x)
order by 1;
