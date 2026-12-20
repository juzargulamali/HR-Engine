-- READ-ONLY verification for 20270125000200_payroll_run_status_integrity. Changes nothing. 'check' rows must say OK; 'information' rows are counts only.
-- Preservation: run c1appr_05_preservation_check_readonly.sql before and after (it fingerprints payroll runs, payroll lines and approvals too); every row must match.
select 1 as row_no, 'check' as kind, 'trigger payroll_runs_status_transition_guard is on payroll_export_runs and enabled' as check_name,
       case when exists (select 1 from pg_trigger where tgname = 'payroll_runs_status_transition_guard' and tgrelid = 'public.payroll_export_runs'::regclass and tgenabled = 'O' and not tgisinternal) then 'OK' else 'FAIL' end as result
union all select 2, 'check', 'trigger approvals_payroll_run_guard is on approvals and enabled',
       case when exists (select 1 from pg_trigger where tgname = 'approvals_payroll_run_guard' and tgrelid = 'public.approvals'::regclass and tgenabled = 'O' and not tgisinternal) then 'OK' else 'FAIL' end
union all select 3, 'check', 'the guard functions exist and signed-out callers cannot call any of them',
       case when to_regprocedure('public.payroll_run_status_transition_guard()') is not null and to_regprocedure('public.approval_payroll_run_guard()') is not null
                 and not has_function_privilege('anon', 'public.payroll_run_status_transition_guard()', 'execute')
                 and not has_function_privilege('anon', 'public.approval_payroll_run_guard()', 'execute')
                 and not has_function_privilege('authenticated', 'public.approval_payroll_run_guard()', 'execute')
            then 'OK' else 'FAIL' end
union all select 4, 'check', 'the existing payroll protections are still present (authorisation, sent date, active session, encashment hold, audit)',
       case when (select count(*) from pg_trigger where not tgisinternal and tgrelid = 'public.payroll_export_runs'::regclass
                  and tgname in ('payroll_runs_guard_client_update', 'payroll_runs_sent_requires_approved', 'payroll_runs_active_session', 'payroll_runs_encashment_hold', 'audit_payroll_runs')) = 5
            then 'OK' else 'FAIL: an earlier migration is missing' end
union all select 5, 'check', 'the approval-step helper is the scoped one: (uuid, boolean) only, no unscoped (uuid) version left, signed-in callers only, and it checks the caller',
       case when to_regprocedure('public.payroll_run_has_approval_step(uuid, boolean)') is not null
                 and to_regprocedure('public.payroll_run_has_approval_step(uuid)') is null
                 and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'payroll_run_has_approval_step') = 1
                 and has_function_privilege('authenticated', 'public.payroll_run_has_approval_step(uuid, boolean)', 'execute')
                 and not has_function_privilege('anon', 'public.payroll_run_has_approval_step(uuid, boolean)', 'execute')
                 and not has_function_privilege('public', 'public.payroll_run_has_approval_step(uuid, boolean)', 'execute')
                 and (select p.prosecdef and p.prosrc like '%pay_session_active()%' and p.prosrc like '%has_role(''finance''%'
                      from pg_proc p where p.oid = to_regprocedure('public.payroll_run_has_approval_step(uuid, boolean)'))
            then 'OK' else 'FAIL' end
union all select 6, 'check', 'submit_payroll_run(uuid) exists, runs as the signed-in person (not a definer), and only signed-in callers may call it',
       case when to_regprocedure('public.submit_payroll_run(uuid)') is not null
                 and (select not p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.submit_payroll_run(uuid)'))
                 and has_function_privilege('authenticated', 'public.submit_payroll_run(uuid)', 'execute')
                 and not has_function_privilege('anon', 'public.submit_payroll_run(uuid)', 'execute')
                 and not has_function_privilege('public', 'public.submit_payroll_run(uuid)', 'execute')
            then 'OK' else 'FAIL' end
union all select 7, 'check', 'opening the first payroll approval step rechecks the run: no authorisation or sent date on it, and not on the leave-encashment hold',
       case when (select p.prosrc like '%carries an authorisation or a sent date%' and p.prosrc like '%payroll_run_has_auto_encashment%' and p.prosrc like '%payroll_run_has_missing_encashment%'
                  from pg_proc p where p.oid = to_regprocedure('public.approval_payroll_run_guard()'))
                 and to_regprocedure('public.payroll_run_has_auto_encashment(uuid)') is not null and to_regprocedure('public.payroll_run_has_missing_encashment(uuid)') is not null
            then 'OK' else 'FAIL' end
union all select 8, 'information', 'payroll runs carrying an authorisation stamp or a sent date whose status is not approved (left from before; not repaired: owner decision)',
       (select count(*) from public.payroll_export_runs r where (r.authorized_by is not null or r.authorized_at is not null or r.sent_at is not null) and r.status <> 'approved')::text
union all select 9, 'information', 'payroll runs waiting for a decision',
       (select count(*) from public.payroll_export_runs where status in ('submitted', 'pending_approval'))::text
union all select 10, 'information', 'payroll runs marked submitted with no approval step at all (a lost reply of the earlier build; not rerouted here: Finance opens the run on the corrected build and presses Send for approval)',
       (select count(*) from public.payroll_export_runs r where r.status = 'submitted'
          and not exists (select 1 from public.approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = r.id))::text
order by 1;
