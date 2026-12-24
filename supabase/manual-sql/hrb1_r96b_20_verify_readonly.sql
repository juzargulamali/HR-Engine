-- HR Batch 1, row 96 part B: READ-ONLY verification. Changes nothing. Run it after migration 20270126000800.
-- Every 'check' row must say PASS. A row that says FAIL is a failure even though the file itself ran to the end: read the result column,
-- never the fact that the command finished. After hrb1_r96b_90_forward_recovery.sql rows 6 and 8 say WITHDRAWN instead (expected then, a
-- FAIL otherwise). 'information' rows are facts to keep with the result; they are neither a pass nor a failure.
-- Rows 24 to 29 cover the payroll correction (a rejected run can be replaced once by a linked draft; a run is submitted only after a
-- completed check). After forward recovery rows 25, 26 and 28 also say WITHDRAWN.
-- Rows 31 to 42 cover the payroll roles (block B10: an HR Admin prepares and submits, ONE Finance person checks, EITHER the CEO or the
-- CTO approves once, Finance marks as sent). They are not withdrawn by forward recovery. Rows 38 and 40 to 42 are information.
-- Rows 3, 5, 6 and 7 are the privilege rows (round 2). Each names what it checks and tests what a role can actually do
-- (has_function_privilege / has_table_privilege follow PUBLIC and role membership), so a project default that the migration did not take
-- away shows as FAIL with the object and the role. Row 11 is NOT the R0A verdict: that is r0a_20_verify_readonly.sql, unchanged.
with owner_only(name) as (values ('payroll_run_open_review_count'), ('payroll_run_inclusion_facts'), ('payroll_run_changed_cases'), ('payroll_run_review_guard'), ('payroll_line_actor_and_own_guard')),
signed_in(name) as (values ('payroll_record_review_decision'), ('payroll_reconciliation_export'), ('claim_payroll_positions'), ('payroll_run_changes_since_check')),
with_service(name) as (values ('generate_payroll_export_lines'), ('payroll_refresh_run_inclusions')),
roles_owner(name) as (values ('payroll_review_cases_enforced'), ('payroll_run_version'), ('payroll_role_holders'), ('payroll_run_personal_change'), ('payroll_run_actor_block'), ('payroll_run_eligible'),
                             ('payroll_run_alternates_text'), ('payroll_run_roles_guard'), ('approval_payroll_run_route_guard')),
roles_signed_in(name) as (values ('submit_payroll_run'), ('payroll_decide_prepare'), ('payroll_run_state'), ('payroll_runs_to_decide')),
correction(name) as (values ('payroll_run_assert_checked'), ('payroll_run_protected_columns_guard'), ('payroll_run_period_guard'), ('approval_payroll_run_checked_guard'), ('payroll_replace_rejected_run')),
fn as (
  select p.oid, p.proname, p.prosecdef, coalesce(p.proconfig::text, '') as cfg,
         has_function_privilege('anon', p.oid, 'execute') as anon_x,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_x,
         coalesce((select bool_or(has_function_privilege(r.oid, p.oid, 'execute')) from pg_roles r where r.rolname = 'service_role'), false) as service_x,
         -- EXECUTE granted to PUBLIC, or no access list ever set (which means PUBLIC)
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as to_public
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in (select name from owner_only union all select name from signed_in union all select name from with_service union all select name from correction)
), rfn as (
  -- the functions of the payroll roles block, with what each API role can actually do
  select p.oid, p.proname, p.prosecdef, coalesce(p.proconfig::text, '') as cfg,
         has_function_privilege('anon', p.oid, 'execute') as anon_x,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_x,
         coalesce((select bool_or(has_function_privilege(r.oid, p.oid, 'execute')) from pg_roles r where r.rolname = 'service_role'), false) as service_x,
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as to_public
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in (select name from roles_owner union all select name from roles_signed_in)
), tp as (
  -- Every table privilege an API role holds on the two tables, table-wide or on any column, however it was given.
  select c.relname as tbl, r.rolname as grantee, x.priv
  from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
  cross join (select oid, rolname from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) r
  cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) x(priv)
  where c.relkind = 'r' and c.relname in ('payroll_run_inclusions', 'payroll_run_exports')
    and (has_table_privilege(r.oid, c.oid, x.priv) or (x.priv in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') and has_any_column_privilege(r.oid, c.oid, x.priv)))
), tp_wrong as (
  -- anything other than "authenticated SELECT" on each of the two tables
  select grantee || ' ' || priv || ' on ' || tbl as what from tp where grantee in ('anon', 'authenticated') and not (grantee = 'authenticated' and priv = 'SELECT')
  union all
  select 'authenticated has no SELECT on ' || t.tbl from (values ('payroll_run_inclusions'), ('payroll_run_exports')) t(tbl)
   where not exists (select 1 from tp where tp.tbl = t.tbl and tp.grantee = 'authenticated' and tp.priv = 'SELECT')
), withdrawn as (
  select (select count(*) from pg_trigger t where not t.tgisinternal and t.tgname in ('payroll_runs_review_guard', 'payroll_lines_actor_and_own_guard')) = 0
     and not exists (select 1 from fn where proname in ('payroll_reconciliation_export', 'payroll_record_review_decision') and auth_x) as yes
), waiting as (
  select r.id, (select count(*) from public.payroll_run_changed_cases(r.id) c where c.material) as material_changes
  from payroll_export_runs r where r.status in ('submitted', 'pending_approval')
)
select 1 as row_no, 'check' as kind, 'the two new tables (payroll_run_inclusions, payroll_run_exports) exist with row level security on' as check_name,
       case when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('payroll_run_inclusions', 'payroll_run_exports') and c.relrowsecurity) = 2 then 'PASS' else 'FAIL' end as result
union all select 2, 'check', 'the new tables can be read through one policy each and written through none (only the functions write them)',
       case when (select count(*) from pg_policies where schemaname = 'public' and tablename in ('payroll_run_inclusions', 'payroll_run_exports') and cmd = 'SELECT') = 2
             and (select count(*) from pg_policies where schemaname = 'public' and tablename in ('payroll_run_inclusions', 'payroll_run_exports') and cmd <> 'SELECT') = 0 then 'PASS' else 'FAIL' end
union all select 3, 'check', 'privileges on payroll_run_inclusions and payroll_run_exports: authenticated holds SELECT and nothing else; anon and PUBLIC hold nothing (checked: SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, table-wide and on any column)',
       case when not exists (select 1 from tp_wrong) then 'PASS' else 'FAIL: ' || (select string_agg(what, '; ' order by what) from tp_wrong) end
union all select 4, 'check', 'all sixteen functions exist once each (eleven of round 2, five of the payroll correction); every definer function pins its search path',
       case when (select count(*) from fn) = 16 and (select count(distinct proname) from fn) = 16 and not exists (select 1 from fn where prosecdef and cfg not like '%search_path=public%') then 'PASS'
            else 'FAIL: ' || (select count(*) from fn) || ' of 16 found' || coalesce('; no fixed search path: ' || (select string_agg(proname, ', ' order by proname) from fn where prosecdef and cfg not like '%search_path=public%'), '') end
union all select 5, 'check', 'owner only, no EXECUTE for anon, authenticated, the service role or PUBLIC: payroll_run_open_review_count, payroll_run_inclusion_facts, payroll_run_changed_cases, payroll_run_review_guard, payroll_line_actor_and_own_guard',
       case when (select count(*) from fn join owner_only o on o.name = fn.proname) = 5 and not exists (select 1 from fn join owner_only o on o.name = fn.proname where anon_x or auth_x or service_x or to_public) then 'PASS'
            else 'FAIL: ' || coalesce((select string_agg(proname || case when anon_x then ' [anon]' else '' end || case when auth_x then ' [authenticated]' else '' end || case when service_x then ' [service_role]' else '' end || case when to_public then ' [PUBLIC]' else '' end, ', ' order by proname)
                                       from fn join owner_only o on o.name = fn.proname where anon_x or auth_x or service_x or to_public), 'a function is missing') end
union all select 6, 'check', 'signed-in people only, EXECUTE for authenticated and not for anon, the service role or PUBLIC: payroll_record_review_decision, payroll_reconciliation_export, claim_payroll_positions, payroll_run_changes_since_check',
       case when (select count(*) from fn join signed_in o on o.name = fn.proname) = 4 and not exists (select 1 from fn join signed_in o on o.name = fn.proname where anon_x or service_x or to_public)
                 and (select yes from withdrawn) and (select count(*) from fn where auth_x and proname in ('claim_payroll_positions', 'payroll_run_changes_since_check')) = 2 then 'WITHDRAWN (forward recovery was run: the review decision and the reconciliation export are closed to signed-in people)'
            when (select count(*) from fn join signed_in o on o.name = fn.proname) = 4 and not exists (select 1 from fn join signed_in o on o.name = fn.proname where anon_x or service_x or to_public or not auth_x) then 'PASS'
            else 'FAIL: ' || coalesce((select string_agg(proname || case when anon_x then ' [anon]' else '' end || case when not auth_x then ' [authenticated cannot]' else '' end || case when service_x then ' [service_role]' else '' end || case when to_public then ' [PUBLIC]' else '' end, ', ' order by proname)
                                       from fn join signed_in o on o.name = fn.proname where anon_x or service_x or to_public or not auth_x), 'a function is missing') end
union all select 7, 'check', 'the generator and the re-check, EXECUTE for authenticated and not for anon or PUBLIC: generate_payroll_export_lines, payroll_refresh_run_inclusions (the service role is the documented exception: see the information rows)',
       case when (select count(*) from fn join with_service o on o.name = fn.proname) = 2 and not exists (select 1 from fn join with_service o on o.name = fn.proname where anon_x or to_public or not auth_x) then 'PASS'
            else 'FAIL: ' || coalesce((select string_agg(proname || case when anon_x then ' [anon]' else '' end || case when not auth_x then ' [authenticated cannot]' else '' end || case when to_public then ' [PUBLIC]' else '' end, ', ' order by proname)
                                       from fn join with_service o on o.name = fn.proname where anon_x or to_public or not auth_x), 'a function is missing') end
union all select 8, 'check', 'the review guard (open cases and changed records) and the own-line guard are attached and enabled',
       case when (select yes from withdrawn) then 'WITHDRAWN (forward recovery was run)'
            when (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O'
                    and ((t.tgname = 'payroll_runs_review_guard' and t.tgrelid = 'public.payroll_export_runs'::regclass) or (t.tgname = 'payroll_lines_actor_and_own_guard' and t.tgrelid = 'public.payroll_export_lines'::regclass))) = 2 then 'PASS' else 'FAIL' end
union all select 9, 'check', 'the payroll generator is exactly the one this migration installs (it runs with the owner''s rights and a fixed search path, because the HR Admin who prepares a run has no row policy to write a payroll line; it checks the caller itself)',
       case when (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.generate_payroll_export_lines(uuid)')) = 'a2cb66aa27de8684bb31312dab5f15be'
             and (select p.prosecdef and coalesce(p.proconfig::text, '') like '%search_path=public%' from pg_proc p where p.oid = to_regprocedure('public.generate_payroll_export_lines(uuid)')) then 'PASS' else 'FAIL' end
union all select 10, 'check', 'the earlier protections are still present and enabled (leave-encashment hold, status guard, sent rule, active session, approval guard)',
       case when (select count(*) from pg_trigger where not tgisinternal and tgenabled = 'O' and tgname in ('payroll_runs_encashment_hold', 'approvals_payroll_encashment_hold', 'payroll_lines_encashment_marker',
                    'payroll_lines_encashment_protect', 'payroll_runs_status_transition_guard', 'approvals_payroll_run_guard', 'payroll_runs_sent_requires_approved', 'payroll_runs_active_session', 'payroll_lines_active_session')) = 9 then 'PASS' else 'FAIL' end
union all select 11, 'check', 'row 90 objects this part relies on are still there: the decision function is not executable by a signed-out caller and the internal one exists (this is not the R0A verdict; run r0a_20_verify_readonly.sql for that)',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null
             and not has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then 'PASS' else 'FAIL' end
union all select 12, 'check', 'no claim or leave entry is on two payroll lines',
       case when not exists (select 1 from payroll_export_lines where source_reference_id is not null group by source_reference_type, source_reference_id having count(*) > 1) then 'PASS' else 'FAIL' end
union all select 13, 'check', 'no run that Finance has forwarded (with the executive, or approved) holds an undecided Finance review case (a submitted run may: the cases go to Finance with it and stop the forward)',
       case when not exists (select 1 from payroll_run_inclusions i join payroll_export_runs r on r.id = i.run_id
                             where r.status in ('pending_approval', 'approved') and i.outcome = 'needs_review'
                               and not (i.decided_at is not null and (i.decision = 'no_salary_line' or (i.decision = 'pay_amount' and i.decision_line_id is not null)))) then 'PASS' else 'FAIL' end
union all select 14, 'check', 'export versions are 1, 2, 3 ... per run with no gap, and only approved runs have any',
       case when not exists (select 1 from (select run_id, count(*) as n, max(version) as top, min(version) as low from payroll_run_exports group by run_id) x where x.low <> 1 or x.top <> x.n)
             and not exists (select 1 from payroll_run_exports x join payroll_export_runs r on r.id = x.run_id where r.status <> 'approved') then 'PASS' else 'FAIL' end
union all select 15, 'check', 'no automatic salary line exists for a person recorded as excluded or awaiting review on the same run',
       case when not exists (select 1 from payroll_export_lines l join payroll_run_inclusions i on i.run_id = l.run_id and i.employee_id = l.employee_id join payroll_export_runs r on r.id = l.run_id
                             where r.status = 'draft' and not l.is_manual and l.component_code in ('basic_salary', 'other_allowance') and i.outcome <> 'included' and i.computed_at >= r.generated_at) then 'PASS' else 'FAIL' end
union all select 16, 'check', 'the changed-records check is installed: the status guard calls payroll_run_changed_cases, and payroll_run_inclusions keeps the period facts of the last check',
       case when coalesce((select p.prosrc like '%payroll_run_changed_cases%' from pg_proc p where p.oid = to_regprocedure('public.payroll_run_review_guard()')), false)
             and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payroll_run_inclusions' and column_name = 'period_facts')
             and to_regprocedure('public.payroll_run_changed_cases(uuid)') is not null and to_regprocedure('public.payroll_run_inclusion_facts(uuid)') is not null then 'PASS' else 'FAIL' end
union all select 17, 'check', 'only a draft is re-checked, whoever asks: the re-check refuses every other status before it writes',
       case when coalesce((select p.prosrc ~ 'if v_run\.status <> ''draft'' then\s+raise exception' from pg_proc p where p.oid = to_regprocedure('public.payroll_refresh_run_inclusions(uuid)')), false) then 'PASS' else 'FAIL' end
union all select 18, 'information', 'runs with inclusion reasons recorded / all runs', (select count(distinct run_id)::text from payroll_run_inclusions) || ' / ' || (select count(*)::text from payroll_export_runs)
union all select 19, 'information', 'reconciliation files taken so far', (select count(*)::text from payroll_run_exports)
union all select 20, 'information', 'runs waiting for approval whose records changed in a way that affects their period (an approval is refused for these; the approver rejects the run)',
       (select count(*)::text from waiting where material_changes > 0) || ' of ' || (select count(*)::text from waiting) || ' waiting'
union all select 21, 'information', 'draft or waiting runs with no recorded reasons (prepared before this migration or never generated; the changed-records check does not judge them until Finance re-checks a draft)',
       (select count(*)::text from payroll_export_runs r where r.status in ('draft', 'submitted', 'pending_approval') and not exists (select 1 from payroll_run_inclusions i where i.run_id = r.id))
union all select 22, 'information', 'service role, EXECUTE on the generator and on the re-check (the documented exception: the generator existed before row 96 and is left as found; the re-check is given to the same roles and acts on a draft only)',
       coalesce((select string_agg(proname || '=' || case when service_x then 'yes' else 'no' end, ', ' order by proname) from fn join with_service o on o.name = fn.proname), 'not found')
union all select 23, 'information', 'service role, privileges on the two tables (the server''s own role; it bypasses row security on every table by design; nothing in row 96 uses it)',
       coalesce((select string_agg(tbl || ': ' || privs, '; ' order by tbl) from (select tbl, string_agg(priv, ', ' order by priv) as privs from tp where grantee = 'service_role' group by tbl) x), 'no privilege')
union all select 24, 'check', 'PAYROLL CORRECTION: the run carries the check record and the replacement link (lines_checked_at, lines_checked_by, replaces_run_id); one run per company and period that is not rejected (partial unique index, the old table constraint is gone); one replacement per rejected run',
       case when (select count(*) from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'payroll_export_runs' and c.column_name in ('lines_checked_at', 'lines_checked_by', 'replaces_run_id')) = 3
             and not exists (select 1 from pg_constraint c where c.conrelid = 'public.payroll_export_runs'::regclass and c.conname = 'payroll_export_runs_company_id_period_month_period_year_key')
             and (select count(*) from pg_index i where i.indrelid = 'public.payroll_export_runs'::regclass and i.indisunique and i.indisvalid and i.indpred is not null
                    and i.indexrelid in (to_regclass('public.payroll_export_runs_one_live_per_period'), to_regclass('public.payroll_export_runs_one_replacement'))) = 2 then 'PASS' else 'FAIL' end
union all select 25, 'check', 'PAYROLL CORRECTION: the creation guard and the protected-columns guard are attached and enabled on payroll_export_runs (never withdrawn), and the first-approval-step guard on approvals',
       case when (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = 'public.payroll_export_runs'::regclass and t.tgname in ('payroll_runs_period_guard', 'payroll_runs_protected_columns')) <> 2 then 'FAIL'
            when exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = 'public.approvals'::regclass and t.tgname = 'approvals_payroll_run_checked_guard') then 'PASS'
            when (select yes from withdrawn) then 'WITHDRAWN (forward recovery was run: a run found submitted with no approval step is routed without the completed-check question)'
            else 'FAIL' end
union all select 26, 'check', 'PAYROLL CORRECTION, privileges: payroll_run_assert_checked and the three new trigger functions are owner only (no EXECUTE for anon, authenticated, the service role or PUBLIC); payroll_replace_rejected_run is for signed-in people only',
       case when (select count(*) from fn where proname in ('payroll_run_assert_checked', 'payroll_run_protected_columns_guard', 'payroll_run_period_guard', 'approval_payroll_run_checked_guard')) <> 4
              or exists (select 1 from fn where proname in ('payroll_run_assert_checked', 'payroll_run_protected_columns_guard', 'payroll_run_period_guard', 'approval_payroll_run_checked_guard') and (anon_x or auth_x or service_x or to_public))
              or (select count(*) from fn where proname = 'payroll_replace_rejected_run') <> 1
              or exists (select 1 from fn where proname = 'payroll_replace_rejected_run' and (anon_x or service_x or to_public)) then 'FAIL'
            when exists (select 1 from fn where proname = 'payroll_replace_rejected_run' and auth_x) then 'PASS'
            when (select yes from withdrawn) then 'WITHDRAWN (forward recovery was run: no replacement run can be prepared; a rejected run blocks its period again)'
            else 'FAIL' end
union all select 27, 'check', 'PAYROLL CORRECTION, records: every replacement names a REJECTED run of the same company and period, and no company and period has two runs that are not rejected',
       case when not exists (select 1 from payroll_export_runs n join payroll_export_runs o on o.id = n.replaces_run_id
                              where o.status <> 'rejected' or o.company_id <> n.company_id or o.period_month <> n.period_month or o.period_year <> n.period_year)
             and not exists (select 1 from payroll_export_runs r where r.status <> 'rejected' group by r.company_id, r.period_month, r.period_year having count(*) > 1) then 'PASS' else 'FAIL' end
union all select 28, 'check', 'PAYROLL CORRECTION: a submission asks for a completed check (the status guard calls payroll_run_assert_checked) and only the re-check records one',
       case when (select yes from withdrawn) then 'WITHDRAWN (forward recovery was run)'
            when exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.payroll_run_review_guard()') and p.prosrc like '%payroll_run_assert_checked(new.id)%')
             and exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.payroll_refresh_run_inclusions(uuid)') and p.prosrc like '%set lines_checked_at = now()%') then 'PASS' else 'FAIL' end
union all select 29, 'information', 'PAYROLL CORRECTION, for Finance: drafts never checked (each needs "Re-check for new lines" before it can be submitted) / runs already submitted or with an approver that were never checked (not judged by this correction) / rejected runs with no replacement',
       (select count(*)::text from payroll_export_runs where status = 'draft' and lines_checked_at is null) || ' / '
       || (select count(*)::text from payroll_export_runs where status in ('submitted', 'pending_approval') and lines_checked_at is null) || ' / '
       || (select count(*)::text from payroll_export_runs o where o.status = 'rejected' and not exists (select 1 from payroll_export_runs n where n.replaces_run_id = o.id))
union all select 30, 'check', 'PAYROLL RETRY: the replacement action answers the draft AND whether this request created it, so only the creating request generates lines (a retry or a second tab opens the existing draft and writes nothing)',
       case when exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.payroll_replace_rejected_run(uuid)') and p.prorettype = 'jsonb'::regtype
                           and p.prosrc like '%''created'', false%' and p.prosrc like '%''created'', true%' and p.prosrc like '%pg_advisory_xact_lock%') then 'PASS'
            else 'FAIL: payroll_replace_rejected_run is missing or is the earlier form that answered a bare id' end
union all select 31, 'check', 'PAYROLL ROLES: the run records the people of each step (submitted_by, submitted_at, finance_checked_by, finance_checked_at, checked_version, sent_by)',
       case when (select count(*) from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'payroll_export_runs'
                    and c.column_name in ('submitted_by', 'submitted_at', 'finance_checked_by', 'finance_checked_at', 'checked_version', 'sent_by')) = 6 then 'PASS' else 'FAIL' end
union all select 32, 'check', 'PAYROLL ROLES: the role guard is attached and enabled on payroll_export_runs, and the decision guard on approvals (a payroll decision is checked again inside its own transaction)',
       case when exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = 'public.payroll_export_runs'::regclass and t.tgname = 'payroll_runs_roles_guard')
             and exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = 'public.approvals'::regclass and t.tgname = 'approvals_payroll_run_route_guard') then 'PASS' else 'FAIL' end
union all select 33, 'check', 'PAYROLL ROLES: a draft is started by an HR Admin of the company (insert policy) and deleted by an HR Admin, or by the Finance person who prepared it (delete policy); the earlier Finance policies for both are gone',
       case when exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'payroll_export_runs' and policyname = 'payroll_runs_insert' and cmd = 'INSERT' and with_check like '%hr_admin%' and with_check not like '%finance%')
             and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'payroll_export_runs' and policyname = 'payroll_runs_delete_draft' and cmd = 'DELETE' and qual like '%hr_admin%' and qual like '%generated_by = auth.uid()%')
             and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'payroll_export_runs' and policyname = 'payroll_runs_delete_finance')
             and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'payroll_export_runs' and cmd in ('INSERT', 'DELETE') and permissive = 'PERMISSIVE') = 2 then 'PASS' else 'FAIL' end
union all select 34, 'check', 'PAYROLL ROLES, privileges: the nine internal functions are owner only (no EXECUTE for anon, authenticated, the service role or PUBLIC): payroll_review_cases_enforced, payroll_run_version, payroll_role_holders, payroll_run_personal_change, payroll_run_actor_block, payroll_run_eligible, payroll_run_alternates_text, payroll_run_roles_guard, approval_payroll_run_route_guard',
       case when (select count(*) from rfn join roles_owner o on o.name = rfn.proname) = 9 and not exists (select 1 from rfn join roles_owner o on o.name = rfn.proname where anon_x or auth_x or service_x or to_public) then 'PASS'
            else 'FAIL: ' || coalesce((select string_agg(proname || case when anon_x then ' [anon]' else '' end || case when auth_x then ' [authenticated]' else '' end || case when service_x then ' [service_role]' else '' end || case when to_public then ' [PUBLIC]' else '' end, ', ' order by proname)
                                       from rfn join roles_owner o on o.name = rfn.proname where anon_x or auth_x or service_x or to_public), 'a function is missing') end
union all select 35, 'check', 'PAYROLL ROLES, privileges: signed-in people only (EXECUTE for authenticated; not for anon, the service role or PUBLIC), each once, each with a fixed search path: submit_payroll_run, payroll_decide_prepare, payroll_run_state, payroll_runs_to_decide',
       case when (select count(*) from rfn join roles_signed_in o on o.name = rfn.proname) = 4
             and not exists (select 1 from rfn join roles_signed_in o on o.name = rfn.proname where anon_x or service_x or to_public or not auth_x or not prosecdef or cfg not like '%search_path=public%') then 'PASS'
            else 'FAIL: ' || coalesce((select string_agg(proname || case when anon_x then ' [anon]' else '' end || case when not auth_x then ' [authenticated cannot]' else '' end || case when service_x then ' [service_role]' else '' end || case when to_public then ' [PUBLIC]' else '' end, ', ' order by proname)
                                       from rfn join roles_signed_in o on o.name = rfn.proname where anon_x or service_x or to_public or not auth_x or not prosecdef or cfg not like '%search_path=public%'), 'a function is missing or duplicated') end
union all select 36, 'check', 'PAYROLL ROLES: the prepared decisions (payroll_decision_intents) are not readable or writable by any API role (anon, authenticated, the service role, PUBLIC), table-wide or on any column, and row level security is on',
       case when (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.payroll_decision_intents'))
             and not exists (select 1 from pg_roles r cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) x(priv)
                              where r.rolname in ('anon', 'authenticated', 'service_role')
                                and (has_table_privilege(r.oid, 'public.payroll_decision_intents'::regclass, x.priv)
                                     or (x.priv in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') and has_any_column_privilege(r.oid, 'public.payroll_decision_intents'::regclass, x.priv))))
             and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'payroll_decision_intents') then 'PASS' else 'FAIL' end
union all select 37, 'check', 'PAYROLL ROLES: the approver lookup is the successor installed here (it leaves out the people named for the current decision) and still exists once; the decision function of row 90 is called by no other function (the R0A verdict itself is r0a_20_verify_readonly.sql)',
       case when (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'resolve_approver_for_company') = 1
             and exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.resolve_approver_for_company(text, uuid)') and p.prosrc like '%app.approver_exclude%')
             and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'payroll%' and p.prosrc ~* '(perform|select)\s+(public\.)?decide_leave_approval\s*\(') then 'PASS' else 'FAIL' end
union all select 38, 'information', 'PAYROLL ROLES, companies whose active payroll approval route is not Finance first, then a CEO/CTO step, or that have no payroll route (a run there cannot be submitted; not changed by the installation)',
       (select count(*)::text from companies c where not exists (
                 select 1 from approval_workflows w where w.company_id = c.id and w.entity_type = 'payroll_export_run' and w.is_active
                    and exists (select 1 from approval_workflow_steps s where s.workflow_id = w.id and s.step_order = 1 and s.approver_type = 'role:finance')
                    and exists (select 1 from approval_workflow_steps s where s.workflow_id = w.id and s.step_order > 1 and s.approver_type = 'role:ceo')))
union all select 39, 'check', 'PAYROLL ROLES, records: no run records the same person as preparer or submitter AND Finance checker, or as Finance checker AND final approver, where the check was recorded by this rule',
       case when not exists (select 1 from payroll_export_runs r where r.finance_checked_by is not null
                              and (r.finance_checked_by = r.generated_by or r.finance_checked_by = r.submitted_by or r.finance_checked_by = r.authorized_by
                                   or (r.authorized_by is not null and r.authorized_by in (r.generated_by, r.submitted_by)))) then 'PASS' else 'FAIL' end
union all select 40, 'information', 'PAYROLL ROLES, runs already on their way: drafts prepared by somebody who is not an HR Admin of the company (HR submits each to a DIFFERENT Finance person, or deletes it and starts again) / submitted runs whose open Finance step is on the run''s own preparer or submitter (that person can only return it; HR prepares the replacement) / runs with the executive, either of whom may decide',
       (select count(*)::text from payroll_export_runs r where r.status = 'draft' and not exists (select 1 from user_roles ur where ur.user_id = r.generated_by and ur.revoked_at is null and ur.role = 'hr_admin' and (ur.company_id is null or ur.company_id = r.company_id))) || ' / '
       || (select count(*)::text from payroll_export_runs r where r.status = 'submitted' and exists (select 1 from approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = r.id and a.decision = 'pending' and a.approver_id in (r.generated_by, r.submitted_by))) || ' / '
       || (select count(*)::text from payroll_export_runs r where r.status = 'pending_approval')
union all select 41, 'information', 'PAYROLL ROLES, submitted or forwarded runs for which nobody eligible is available now (the run page says who is missing; a System Administrator gives the role to an alternate in People & Access): no eligible Finance person / no eligible CEO or CTO',
       (select count(*)::text from payroll_export_runs r where r.status = 'submitted' and not exists (select 1 from public.payroll_run_eligible(r.id, 'finance'))) || ' / '
       || (select count(*)::text from payroll_export_runs r where r.status in ('submitted', 'pending_approval') and not exists (select 1 from public.payroll_run_eligible(r.id, 'executive')))
union all select 42, 'information', 'PAYROLL ROLES: Finance review cases are asked for at the Finance forward (yes), or the review guard was withdrawn by forward recovery and they are read by hand (no) / approved runs not yet marked as sent',
       case when public.payroll_review_cases_enforced() then 'yes' else 'no' end || ' / ' || (select count(*)::text from payroll_export_runs where status = 'approved' and sent_at is null)
union all select 43, 'check', 'LATE LEAVE PAYROLL CORRECTIONS: a carried leave pay correction is locked. The trigger payroll_lines_carried_lock is present and enabled on payroll_export_lines, separate from the actor guard (forward recovery of part B does not remove it), and its function cannot be called by any API role',
       case when (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgname = 'payroll_lines_carried_lock' and t.tgrelid = 'public.payroll_export_lines'::regclass
                    and (t.tgtype & 2) = 2 and (t.tgtype & 4) = 4 and (t.tgtype & 8) = 8 and (t.tgtype & 16) = 16) = 1
             and coalesce((select p.prosrc like '%carried_correction_locked%' and not p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.payroll_line_carried_lock()')), false)
             and not exists (select 1 from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') and has_function_privilege(r.oid, 'public.payroll_line_carried_lock()', 'execute'))
            then 'PASS' else 'FAIL' end
union all select 44, 'check', 'LATE LEAVE PAYROLL CORRECTIONS: one definition says which corrections are due on a run (the generator and the changed-records check both read it); a month with an unsettled leave pay difference is held at the Finance forward, the final approval, the prepared decision, the file and "sent"; the two helpers are owner only',
       case when to_regprocedure('public.payroll_run_carried_due(uuid)') is not null and to_regprocedure('public.payroll_run_carried_issues(uuid)') is not null
             and not exists (select 1 from pg_roles r cross join (values ('public.payroll_run_carried_due(uuid)'), ('public.payroll_run_carried_issues(uuid)')) f(sig)
                              where r.rolname in ('anon', 'authenticated', 'service_role') and has_function_privilege(r.oid, f.sig, 'execute'))
             and coalesce((select p.prosrc like '%payroll_run_carried_due%' and p.prosrc like '%for update%' from pg_proc p where p.oid = to_regprocedure('public.generate_payroll_export_lines(uuid)')), false)
             and coalesce((select p.prosrc like '%payroll_run_carried_issues%' from pg_proc p where p.oid = to_regprocedure('public.payroll_run_changed_cases(uuid)')), false)
             and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('payroll_run_roles_guard', 'payroll_decide_prepare', 'payroll_reconciliation_export')
                    and p.prosrc like '%leave_pay_findings_holding%') = 3
             and coalesce((select p.prosrc like '%leave_pay_holds%' and p.prosrc like '%carried_issues%' from pg_proc p where p.oid = to_regprocedure('public.payroll_run_state(uuid)')), false)
            then 'PASS' else 'FAIL' end
union all select 45, 'information', 'LATE LEAVE PAYROLL CORRECTIONS: carried lines on draft runs / on runs with Finance or the executive / on approved runs; carried lines whose source is missing or no longer open (expected 0 on an approved run; on a waiting run it means "return this run"); draft runs with a correction due that is not on them yet (each needs "Re-check for new lines")',
       (select count(*)::text from payroll_export_lines l join payroll_export_runs r on r.id = l.run_id where l.source_reference_type = 'leave_pay_adjustment' and r.status = 'draft') || ' / '
       || (select count(*)::text from payroll_export_lines l join payroll_export_runs r on r.id = l.run_id where l.source_reference_type = 'leave_pay_adjustment' and r.status in ('submitted', 'pending_approval')) || ' / '
       || (select count(*)::text from payroll_export_lines l join payroll_export_runs r on r.id = l.run_id where l.source_reference_type = 'leave_pay_adjustment' and r.status = 'approved') || '; '
       || (select count(*)::text from payroll_export_runs r where r.status in ('draft', 'submitted', 'pending_approval') and exists (select 1 from public.payroll_run_carried_issues(r.id) c where c.kind = 'carried_correction_changed')) || '; '
       || (select count(*)::text from payroll_export_runs r where r.status = 'draft' and exists (select 1 from public.payroll_run_carried_issues(r.id) c where c.kind = 'carried_correction_due'))
union all select 46, 'information', 'LATE LEAVE PAYROLL CORRECTIONS: runs not yet sent whose month is held by an unsettled leave pay difference (Finance settles it, or releases an approved run with a reason, in Approvals under "Leave pay differences")',
       (select count(*)::text from payroll_export_runs r where r.sent_at is null and r.status in ('submitted', 'pending_approval', 'approved') and public.leave_pay_findings_holding(r.company_id, r.period_year, r.period_month) > 0)
order by 1;
