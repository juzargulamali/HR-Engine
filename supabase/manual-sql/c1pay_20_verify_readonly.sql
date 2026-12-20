-- READ-ONLY verification for 20270125000200_payroll_run_status_integrity. Changes nothing. 'check' rows must say OK; 'information' rows are counts only.
-- Preservation: run c1appr_05_preservation_check_readonly.sql before and after (it fingerprints payroll runs, payroll lines and approvals too); every row must match.
select 1 as row_no, 'check' as kind, 'trigger payroll_runs_status_transition_guard is on payroll_export_runs and enabled' as check_name,
       case when exists (select 1 from pg_trigger where tgname = 'payroll_runs_status_transition_guard' and tgrelid = 'public.payroll_export_runs'::regclass and tgenabled = 'O' and not tgisinternal) then 'OK' else 'FAIL' end as result
union all select 2, 'check', 'trigger approvals_payroll_run_guard is on approvals and enabled',
       case when exists (select 1 from pg_trigger where tgname = 'approvals_payroll_run_guard' and tgrelid = 'public.approvals'::regclass and tgenabled = 'O' and not tgisinternal) then 'OK' else 'FAIL' end
union all select 3, 'check', 'the guard functions exist and signed-out callers cannot call any of them',
       case when to_regprocedure('public.payroll_run_status_transition_guard()') is not null and to_regprocedure('public.approval_payroll_run_guard()') is not null
                 and to_regprocedure('public.payroll_run_has_approval_step(uuid)') is not null
                 and not has_function_privilege('anon', 'public.payroll_run_status_transition_guard()', 'execute')
                 and not has_function_privilege('anon', 'public.approval_payroll_run_guard()', 'execute')
                 and not has_function_privilege('authenticated', 'public.approval_payroll_run_guard()', 'execute')
                 and not has_function_privilege('anon', 'public.payroll_run_has_approval_step(uuid)', 'execute')
            then 'OK' else 'FAIL' end
union all select 4, 'check', 'the existing payroll protections are still present (authorisation, sent date, active session, encashment hold, audit)',
       case when (select count(*) from pg_trigger where not tgisinternal and tgrelid = 'public.payroll_export_runs'::regclass
                  and tgname in ('payroll_runs_guard_client_update', 'payroll_runs_sent_requires_approved', 'payroll_runs_active_session', 'payroll_runs_encashment_hold', 'audit_payroll_runs')) = 5
            then 'OK' else 'FAIL: an earlier migration is missing' end
union all select 5, 'information', 'payroll runs carrying an authorisation stamp or a sent date whose status is not approved (left from before; not repaired: owner decision)',
       (select count(*) from public.payroll_export_runs r where (r.authorized_by is not null or r.authorized_at is not null or r.sent_at is not null) and r.status <> 'approved')::text
union all select 6, 'information', 'payroll runs waiting for a decision',
       (select count(*) from public.payroll_export_runs where status in ('submitted', 'pending_approval'))::text
order by 1;
