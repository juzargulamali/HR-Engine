-- HR Batch 1, row 97 (policy closeout): READ-ONLY verification. Changes nothing. Run it after migration 20270126000900.
-- Every 'check' row must say PASS. FAIL is a failure even though the file ran to the end: read the result column. 'information' rows are facts to keep.
-- Rows 1 to 7: decision 1 (exception to send an approved, unsent run).  Rows 8 to 13: decision 4 (the full reconciliation file).
-- Rows 14 to 18: decision 6 (provisional Annual Leave).  Rows 19 to 22: privileges and what must be unchanged.
-- After hrb1_r97_90_forward_recovery.sql rows 3 and 12 say WITHDRAWN instead (expected then, FAIL otherwise).
with fn as (
  select p.oid, p.proname, p.prosrc, p.prosecdef, coalesce(p.proconfig::text, '') as cfg,
         has_function_privilege('anon', p.oid, 'execute') as anon_x, has_function_privilege('authenticated', p.oid, 'execute') as auth_x,
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as to_public
    from pg_proc p where p.pronamespace = 'public'::regnamespace
)
select 1 as row_no, 'check' as kind, 'the exception table exists with row security on, and one open request per run' as check_name,
       case when to_regclass('public.payroll_release_exceptions') is not null
                 and (select relrowsecurity from pg_class where oid = 'public.payroll_release_exceptions'::regclass)
                 and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'payroll_release_exceptions_one_open')
            then 'PASS' else 'FAIL' end as result
union all select 2, 'check', 'a release of a pay finding needs an approved exception on EVERY path: the trigger exists and the old resolver is unchanged',
       case when exists (select 1 from pg_trigger t where t.tgrelid = 'public.leave_pay_findings'::regclass and t.tgname = 'leave_pay_findings_release_guard' and not t.tgisinternal and t.tgenabled <> 'D')
                 and (select prosrc like '%release_as_approved%' from fn where proname = 'leave_pay_finding_resolve')
            then 'PASS' else 'FAIL' end
union all select 3, 'check', 'the four exception functions exist, are security definer with a fixed search_path, and are for signed-in people only (not anon, not PUBLIC)',
       case when (select count(*) from fn where proname in ('payroll_release_exception_request', 'payroll_release_exception_decide', 'payroll_release_exception_view', 'payroll_release_exception_list')
                    and prosecdef and cfg like '%search_path%' and auth_x and not anon_x and not to_public) = 4 then 'PASS'
            when (select count(*) from fn where proname in ('payroll_release_exception_request', 'payroll_release_exception_decide', 'payroll_release_exception_view', 'payroll_release_exception_list') and not auth_x and not anon_x and not to_public) = 4 then 'WITHDRAWN'
            else 'FAIL' end
union all select 4, 'check', 'the exception record cannot be edited or deleted (guard trigger) and the audit trigger is on',
       case when (select count(*) from pg_trigger t where t.tgrelid = 'public.payroll_release_exceptions'::regclass and t.tgname in ('payroll_release_exceptions_guard', 'audit_payroll_release_exceptions') and not t.tgisinternal and t.tgenabled <> 'D') = 2 then 'PASS' else 'FAIL' end
union all select 5, 'check', 'the helper that decides who is a founder is internal-to-policies only: not anon, not PUBLIC; the user-named variant, the global-executive test, the requester-eligibility test and the basis, decider-count helpers are owner-only; the founder test is the all-companies, all-countries grant (the function text names no country)',
       case when (select count(*) from fn where proname = 'payroll_is_founder' and auth_x and not anon_x and not to_public) = 1
                 and (select count(*) from fn where proname in ('payroll_is_founder_user', 'payroll_user_is_global_executive', 'payroll_exception_requester_eligible', 'payroll_release_exception_basis', 'payroll_release_exception_deciders', 'payroll_release_exceptions_guard', 'leave_pay_findings_release_guard')
                       and not auth_x and not anon_x and not to_public) = 7
                 and (select prosrc like '%ur.country_code is null%' and prosrc not like '%c.country_code%' from pg_proc where oid = to_regprocedure('public.payroll_user_is_global_executive(uuid)'))
                 and (select prosrc like '%payroll_user_is_global_executive%' and prosrc not like '%country_code%' from pg_proc where oid = to_regprocedure('public.payroll_is_founder(uuid)')) then 'PASS' else 'FAIL' end
union all select 6, 'check', 'a released finding with no approved exception behind it can only be one released BEFORE this file (information row 7 counts them); none is released since without an exception',
       case when not exists (select 1 from leave_pay_findings f where f.released_at is not null and f.history::text like '%released as approved by exception%'
                              and not exists (select 1 from payroll_release_exceptions x where x.status = 'approved' and x.findings @> jsonb_build_array(jsonb_build_object('finding_id', f.id::text)))) then 'PASS' else 'FAIL' end
union all select 7, 'information', 'exceptions by status (requested / approved / declined / superseded)',
       (select coalesce(string_agg(s.status || '=' || s.n, ' / ' order by s.status), 'none') from (select status, count(*)::text as n from payroll_release_exceptions group by status) s)
union all select 8, 'check', 'the full reconciliation file function uses the download rule (Finance of the company, or a founder: the all-companies, all-countries CEO or CTO) and no longer lists HR Admin, CEO or CTO of the company',
       case when (select prosrc like '%payroll_reconciliation_download_allowed%' and prosrc not like '%hr_admin%' from fn where proname = 'payroll_reconciliation_export')
            then 'PASS' else 'FAIL' end
union all select 9, 'check', 'the stored export history is readable by the same rule (policy) and by nobody else',
       case when (select count(*) from pg_policies where schemaname = 'public' and tablename = 'payroll_run_exports' and cmd = 'SELECT' and qual like '%payroll_reconciliation_download_allowed%') = 1
                 and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'payroll_run_exports') = 1 then 'PASS' else 'FAIL' end
union all select 10, 'check', 'the run state offers the download only to those allowed (viewer can_export) and still reports every earlier viewer field',
       case when (select prosrc like '%payroll_reconciliation_download_allowed%' and prosrc like '%can_mark_sent%' and prosrc like '%can_replace%' and prosrc like '%leave_pay_holds%' from fn where proname = 'payroll_run_state') then 'PASS' else 'FAIL' end
union all select 11, 'check', 'the download rule function is for signed-in people only, security definer, fixed search_path',
       case when (select count(*) from fn where proname = 'payroll_reconciliation_download_allowed' and prosrc is not null and prosecdef and cfg like '%search_path%' and auth_x and not anon_x and not to_public) = 1 then 'PASS' else 'FAIL' end
union all select 12, 'check', 'the reconciliation export function is for signed-in people only',
       case when (select count(*) from fn where proname = 'payroll_reconciliation_export' and auth_x and not anon_x and not to_public) = 1 then 'PASS'
            when (select count(*) from fn where proname = 'payroll_reconciliation_export' and not auth_x and not anon_x and not to_public) = 1 then 'WITHDRAWN' else 'FAIL' end
union all select 13, 'information', 'reconciliation files on record (the history is kept as it is) / by version one only',
       (select count(*)::text from payroll_run_exports) || ' / ' || (select count(*)::text from payroll_run_exports where version = 1)
union all select 14, 'check', 'leave_advance_recheck holds an unconfirmed balance: it knows the state confirmation_needed, tests the confirmation before covered, and keeps every earlier state',
       case when (select prosrc like '%confirmation_needed%' and prosrc like '%balance_unknown%' and prosrc like '%consent_needed%' and prosrc like '%over_limit%' and prosrc like '%hr_declined%' and prosrc like '%hr_needed%'
                         and position('confirmation_needed' in prosrc) < position('''covered''' in prosrc) from fn where proname = 'leave_advance_recheck') then 'PASS' else 'FAIL' end
union all select 15, 'check', 'the leave ledger guard refuses confirmation_needed and fails closed on a state it does not know; its trigger is on',
       case when (select prosrc like '%advance_confirmation_needed%' and prosrc like '%advance_state_unknown%' and prosrc like '%balance_unknown%' from fn where proname = 'leave_ledger_integrity_guard')
                 and exists (select 1 from pg_trigger t where t.tgrelid = 'public.leave_ledger'::regclass and t.tgname = 'leave_ledger_integrity_guard' and not t.tgisinternal and t.tgenabled <> 'D')
            then 'PASS' else 'FAIL' end
union all select 16, 'check', 'HR sees a request waiting for its confirmation (the HR list includes confirmation_needed)',
       case when (select prosrc like '%confirmation_needed%' from fn where proname = 'hr_leave_advance_rechecks') then 'PASS' else 'FAIL' end
union all select 17, 'information', 'no balance, confirmation or approval is written by installing this file: compare hrb1_r97_30_preservation_readonly.sql run before and after (the two results must be identical)', 'see file 30'
union all select 18, 'information', 'waiting Annual Leave requests held now for HR to confirm the balance (state confirmation_needed)',
       (select count(*)::text from leave_requests lr where lr.deleted_at is null and lr.leave_type_code = 'annual' and lr.status in ('submitted', 'pending_approval')
          and public.leave_advance_recheck(lr.id, null) ->> 'state' = 'confirmation_needed')
union all select 19, 'check', 'every function of this file has a fixed search_path and none is open to anon or PUBLIC',
       case when not exists (select 1 from fn where proname in ('payroll_is_founder', 'payroll_is_founder_user', 'payroll_user_is_global_executive', 'payroll_exception_requester_eligible', 'payroll_release_exception_basis', 'payroll_release_exception_deciders', 'payroll_release_exceptions_guard',
                                  'leave_pay_findings_release_guard', 'payroll_release_exception_request', 'payroll_release_exception_decide', 'payroll_release_exception_view', 'payroll_release_exception_list',
                                  'payroll_reconciliation_download_allowed', 'payroll_reconciliation_export', 'payroll_run_state', 'leave_advance_recheck', 'leave_ledger_integrity_guard', 'hr_leave_advance_rechecks')
                                 and (cfg not like '%search_path%' or anon_x or to_public)) then 'PASS' else 'FAIL' end
union all select 20, 'check', 'the exception table is closed to anon and PUBLIC, readable by signed-in people only through its policy, writable by nobody directly',
       case when not has_table_privilege('anon', 'public.payroll_release_exceptions', 'select')
                 and not has_table_privilege('authenticated', 'public.payroll_release_exceptions', 'insert, update, delete')
                 and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'payroll_release_exceptions' and cmd = 'SELECT') = 1 then 'PASS' else 'FAIL' end
union all select 21, 'check', 'preserved: R0A approval decision identity (row 90) is still installed, and rows 89 to 96 objects this file replaces keep their signatures',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null
                 and to_regprocedure('public.leave_advance_recheck(uuid, numeric)') is not null and to_regprocedure('public.payroll_run_state(uuid)') is not null
                 and to_regprocedure('public.payroll_reconciliation_export(uuid)') is not null and to_regprocedure('public.hr_leave_advance_rechecks()') is not null
                 and to_regprocedure('public.leave_pay_finding_resolve(uuid, jsonb)') is not null then 'PASS' else 'FAIL' end
union all select 22, 'information', 'released findings kept from before this file (no exception record exists for them, none is needed)',
       (select count(*)::text from leave_pay_findings f where f.released_at is not null and not exists (select 1 from payroll_release_exceptions x where x.status = 'approved' and x.findings @> jsonb_build_array(jsonb_build_object('finding_id', f.id::text))))
order by 1;
