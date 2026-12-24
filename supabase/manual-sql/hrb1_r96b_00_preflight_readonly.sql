-- HR Batch 1, row 96 part B (payroll runs, reconciliation file, claims position): READ-ONLY preflight. Changes nothing.
-- Run it before migration 20270126000800 and before hrb1_r96b_90_forward_recovery.sql. Keep the result.
-- 'check' rows must say OK. Any row that says STOP means: do not install, send the result back.
--   Row 1 state:  NOT INSTALLED  the payroll generator is the one from 20270122000500 and none of the new objects exist
--                 INSTALLED      part B of 20270126000800 is fully installed (re-running the migration is safe)
--                 WITHDRAWN      hrb1_r96b_90 was run after an installation (re-running the migration restores it)
--                 STOP           anything else: a partial installation, or a generator that is neither of the two known texts
-- Rows 15 to 20 are for the payroll roles (an HR Admin prepares and submits, ONE Finance person checks, EITHER the CEO or the CTO approves
-- once, Finance marks as sent). Row 15 is a check. Rows 16 to 20 are facts to read BEFORE installing: who can run a month in
-- each company from the day of installation, and which runs are already on their way. No row names a person.
with f as (
  select
    (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.generate_payroll_export_lines(uuid)')) as gen_fp,
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('payroll_run_inclusions', 'payroll_run_exports')) as n_tables,
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
       and p.proname in ('payroll_refresh_run_inclusions', 'payroll_record_review_decision', 'payroll_reconciliation_export', 'claim_payroll_positions', 'payroll_run_open_review_count', 'payroll_run_review_guard', 'payroll_line_actor_and_own_guard',
                         'payroll_run_inclusion_facts', 'payroll_run_changed_cases', 'payroll_run_changes_since_check')) as n_functions,
    (select count(*) from pg_trigger t where not t.tgisinternal and t.tgname in ('payroll_runs_review_guard', 'payroll_lines_actor_and_own_guard')) as n_triggers
), s as (
  select f.*, case
    when gen_fp = '699ef507c9facb3e26614a590b9080d7' and n_tables = 0 and n_functions = 0 and n_triggers = 0 then 'NOT INSTALLED'
    when gen_fp = 'a2cb66aa27de8684bb31312dab5f15be' and n_tables = 2 and n_functions = 10 and n_triggers = 2 then 'INSTALLED'
    when gen_fp = 'a2cb66aa27de8684bb31312dab5f15be' and n_tables = 2 and n_functions = 10 and n_triggers = 0 then 'WITHDRAWN'
    else 'STOP' end as state
  from f
)
select 1 as row_no, 'check' as kind, 'part B is in a recognised state' as check_name,
       case when state = 'STOP' then format('STOP: unrecognised (generator fingerprint %s, new tables %s of 2, new functions %s of 10, new triggers %s of 2)', coalesce(gen_fp, 'none'), n_tables, n_functions, n_triggers) else 'OK: ' || state end as result from s
union all select 2, 'check', 'row 90 (20270126000200, approval decision identity) is installed',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null
             and not has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then 'OK' else 'STOP: install row 90 first' end
union all select 3, 'check', 'the payroll objects this migration builds on exist (tables, active-session check, status guard, submit function)',
       case when to_regclass('public.payroll_export_runs') is not null and to_regclass('public.payroll_export_lines') is not null and to_regclass('public.compensation_details') is not null
             and to_regprocedure('public.pay_session_active()') is not null and to_regprocedure('public.payroll_run_has_approval_step(uuid, boolean)') is not null
             and to_regprocedure('public.submit_payroll_run(uuid)') is not null then 'OK' else 'STOP: an earlier migration is missing' end
union all select 4, 'check', 'the leave-encashment hold and the run guards are present and enabled (this migration keeps them and depends on them)',
       case when (select count(*) from pg_trigger where not tgisinternal and tgenabled = 'O' and tgname in ('payroll_runs_encashment_hold', 'approvals_payroll_encashment_hold', 'payroll_lines_encashment_marker',
                    'payroll_lines_encashment_protect', 'payroll_runs_status_transition_guard', 'approvals_payroll_run_guard', 'payroll_runs_sent_requires_approved')) = 7 then 'OK' else 'STOP: a payroll guard is missing or disabled' end
union all select 5, 'check', 'no reimbursement claim or leave entry is on two payroll lines (the unique index holds)',
       case when not exists (select 1 from payroll_export_lines where source_reference_id is not null group by source_reference_type, source_reference_id having count(*) > 1)
             and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'payroll_export_lines_source_uniq') then 'OK' else 'STOP: a source is on two lines, or the unique index is missing' end
union all select 6, 'information', 'payroll runs by status (drafts get their inclusion reasons the next time Finance presses "Re-check for new lines")',
       coalesce((select string_agg(status || '=' || n, ', ' order by status) from (select status::text as status, count(*) as n from payroll_export_runs group by status) x), 'no runs')
union all select 7, 'information', 'approved runs that will have no inclusion reasons (generated before this migration; their file says "not recorded")',
       (select count(*)::text from payroll_export_runs where status = 'approved')
union all select 8, 'information', 'employees with more than one pay record marked current (their case will read "pay history is out of order" where it matters)',
       (select count(*)::text from (select employee_id from compensation_details where is_current group by employee_id having count(*) > 1) x)
union all select 9, 'information', 'hand-entered payroll lines with no description (kept as they are; new ones need a reason)',
       (select count(*)::text from payroll_export_lines where is_manual and btrim(coalesce(label, '')) = '')
union all select 10, 'information', 'existing payroll lines whose recorded author is the paid person (history; not changed, listed for review)',
       (select count(*)::text from payroll_export_lines l join employees e on e.id = l.employee_id where e.user_id is not null and e.user_id = l.created_by and l.is_manual)
union all select 11, 'information', 'runs waiting for approval now (submitted or pending approval). After installation an approval is refused when the records changed, in a way that affects the period, since the run was last checked; a run with no recorded reasons is not judged',
       (select count(*)::text from payroll_export_runs where status in ('submitted', 'pending_approval'))
union all select 12, 'information', 'scheduled exits and scheduled pay changes not yet in force (each becomes a Finance review case on a run whose period reaches its date)',
       (select case when to_regclass('public.employment_exits') is null then 'exits: row 93 not installed' else 'exits: ' || (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.employment_exits where status = ''scheduled'' and closed_by_rehire_at is null', false, true, '')))[1]::text end)
       || ', pay changes: ' || (select count(*)::text from employee_career_events where new_base_salary is not null and applied_at is null and dismissed_at is null)
union all select 13, 'information', 'PAYROLL CORRECTION: rejected runs now (after installation Finance can prepare ONE linked replacement draft for each) / draft runs now (each needs "Re-check for new lines" once after installation before it can be submitted) / runs submitted with no approval step (routing them will ask for a completed check; they cannot be re-checked unless returned to draft)',
       (select count(*)::text from payroll_export_runs where status = 'rejected') || ' / ' || (select count(*)::text from payroll_export_runs where status = 'draft') || ' / '
       || (select count(*)::text from payroll_export_runs r where r.status = 'submitted' and not exists (select 1 from approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = r.id))
union all select 14, 'information', 'PAYROLL CORRECTION: companies and periods that already hold more than one run that is not rejected (must be 0: the table allowed one run per period, so anything else stops the installation)',
       (select count(*)::text from (select 1 from payroll_export_runs where status <> 'rejected' group by company_id, period_month, period_year having count(*) > 1) d)
union all select 15, 'check', 'PAYROLL ROLES: row 94 (20270126000600) is installed in its current form (the carried leave pay difference and the count of leave requests waiting for a Finance review, both read by this migration)',
       case when to_regclass('public.leave_payroll_adjustments') is not null and to_regprocedure('public.leave_payroll_open_finance_reviews(uuid, integer, integer)') is not null
                 and to_regclass('public.leave_pay_findings') is not null and to_regprocedure('public.leave_pay_findings_holding(uuid, integer, integer)') is not null then 'OK'
            else 'STOP: install row 94 (20270126000600) first' end
union all select 16, 'information', 'PAYROLL ROLES, companies whose active payroll approval route is NOT Finance first, then a CEO/CTO step, or that have no payroll route at all (a run there cannot be submitted: it says the route is not set up. Not changed by the installation: such a company could not complete a run before either)',
       (select count(*)::text from companies c where not exists (
                 select 1 from approval_workflows w where w.company_id = c.id and w.entity_type = 'payroll_export_run' and w.is_active
                    and exists (select 1 from approval_workflow_steps s where s.workflow_id = w.id and s.step_order = 1 and s.approver_type = 'role:finance')
                    and exists (select 1 from approval_workflow_steps s where s.workflow_id = w.id and s.step_order > 1 and s.approver_type = 'role:ceo')))
union all select 17, 'information', 'PAYROLL ROLES, people per company with employees (active accounts, the role for that company or for all companies): companies / with no HR Admin (nobody can start or submit a run there) / with no Finance person / with no CEO and no CTO',
       (select count(*)::text || ' / ' || count(*) filter (where hr = 0)::text || ' / ' || count(*) filter (where fin = 0)::text || ' / ' || count(*) filter (where ex = 0)::text
          from (select c.id,
                  (select count(distinct ur.user_id) from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.revoked_at is null and ur.role = 'hr_admin' and (ur.company_id is null or ur.company_id = c.id)) as hr,
                  (select count(distinct ur.user_id) from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.revoked_at is null and ur.role = 'finance' and (ur.company_id is null or ur.company_id = c.id)) as fin,
                  (select count(distinct ur.user_id) from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.revoked_at is null and ur.role in ('ceo', 'cto') and (ur.company_id is null or ur.company_id = c.id)) as ex
                from companies c where exists (select 1 from employees e where e.company_id = c.id and e.deleted_at is null)) x)
union all select 18, 'information', 'PAYROLL ROLES, companies where the ONLY Finance person is also the only HR Admin, or the only executive is also the only Finance person (one person cannot clear their own step: such a company needs a second person for that step before its first run)',
       (select count(*)::text from companies c where exists (select 1 from employees e where e.company_id = c.id and e.deleted_at is null)
          and (  (select array_agg(distinct ur.user_id) from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.revoked_at is null and ur.role = 'finance' and (ur.company_id is null or ur.company_id = c.id))
               = (select array_agg(distinct ur.user_id) from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.revoked_at is null and ur.role = 'hr_admin' and (ur.company_id is null or ur.company_id = c.id))
              and (select count(distinct ur.user_id) from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.revoked_at is null and ur.role = 'finance' and (ur.company_id is null or ur.company_id = c.id)) = 1
              or (select array_agg(distinct ur.user_id) from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.revoked_at is null and ur.role in ('ceo', 'cto') and (ur.company_id is null or ur.company_id = c.id))
               = (select array_agg(distinct ur.user_id) from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.revoked_at is null and ur.role = 'finance' and (ur.company_id is null or ur.company_id = c.id))
              and (select count(distinct ur.user_id) from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.revoked_at is null and ur.role = 'finance' and (ur.company_id is null or ur.company_id = c.id)) = 1))
union all select 19, 'information', 'PAYROLL ROLES, runs already on their way (none is changed, relabelled or approved by the installation): drafts prepared by somebody who is not an HR Admin of the company (HR submits each to a DIFFERENT Finance person, or deletes it and starts the period again) / submitted runs whose open Finance step is on the run''s own preparer (that person can only return it; HR then prepares the replacement) / runs with the executive now (either the CEO or the CTO decides)',
       (select count(*)::text from payroll_export_runs r where r.status = 'draft' and not exists (select 1 from user_roles ur where ur.user_id = r.generated_by and ur.revoked_at is null and ur.role = 'hr_admin' and (ur.company_id is null or ur.company_id = r.company_id))) || ' / '
       || (select count(*)::text from payroll_export_runs r where r.status = 'submitted' and exists (select 1 from approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = r.id and a.decision = 'pending' and a.approver_id = r.generated_by)) || ' / '
       || (select count(*)::text from payroll_export_runs r where r.status = 'pending_approval')
union all select 20, 'information', 'PAYROLL ROLES, approved runs not yet marked as sent (after installation only a Finance person marks a run as sent, the person is recorded, and a leave request still waiting for a Finance review of that month holds it)',
       (select count(*)::text from payroll_export_runs where status = 'approved' and sent_at is null)
order by 1;
