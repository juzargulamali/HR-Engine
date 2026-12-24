-- HR Batch 1 R0E (personal adjustments and scoped approvals): READ-ONLY verification. Changes nothing.
-- Run it AFTER migration 20270126000700_hr_personal_adjustments_scoped_approvals.sql (before it, this file stops with "does not exist").
-- One row per check; every row must say PASS. After hrb1_r95_90_forward_recovery.sql only row 01 says FAIL (the rules are switched off);
-- that is the expected reading of a recovered database, not an installed one.
-- R0A is verified by its own file: run supabase/manual-sql/r0a_20_verify_readonly.sql as well; it must still report all eight rows OK.
-- Row 10a (round 2, Q19): the attendance category of a correction request is open to every current employee; nothing else about the request changed.
-- Rows 15 to 19 cover the correction section (section 6 of the migration: leave routing for executives, change of manager, reassignment).
-- Rows 19a to 19c cover round 2 of that section (Q13): a kept request, eligibility read again at assignment and at the decision, the
-- in-app notice. They check what is installed, not the data: a waiting request whose reviewer has since lost eligibility is ordinary work
-- for HR (it shows on Approvals), so it is counted in the detail of 19b and never reported as FAIL.
-- Rows 30 to 36 cover ROUND 2 (section 1b: a pay change is prepared by one authorised person and approved by another; and the link from
-- a correction request to the real change). Row 35 says FAIL when a pay record was replaced or corrected without an approval since
-- install: that happens only through the owner's own SQL or while the rules were switched off, and its detail gives the count.
with recursive st as (
  select s.enforce, s.installed_at from hr_personal_adjustment_settings s where s.id
), chain as (
  select e.id as start_id, e.manager_id as at_id, 1 as depth, array[e.id] as path from employees e where e.manager_id is not null
  union all
  select c.start_id, m.manager_id, c.depth + 1, c.path || m.id
  from chain c join employees m on m.id = c.at_id
  where c.at_id is not null and not (m.id = any (c.path)) and c.depth < 200
), fn as (
  select p.oid, p.proname, p.prosrc, p.prosecdef, coalesce(p.proconfig::text, '') as cfg,
         has_function_privilege('anon', p.oid, 'execute') as anon_x, has_function_privilege('authenticated', p.oid, 'execute') as auth_x
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
), callable as (
  select unnest(array['request_personal_correction', 'decide_personal_correction', 'reassign_personal_correction', 'mark_personal_correction_applied',
                      'withdraw_personal_correction', 'list_personal_corrections', 'can_request_personal_correction', 'pcr_i_handle', 'pcr_session_active', 'resolve_approver_for_company_excluding']) as name
), internal as (
  select unnest(array['hr_user_owns_employee_record', 'hr_personal_adjustment_rules_on', '_pcr_route', '_pcr_view', '_pcr_can_apply', '_hr_apply_career_event',
                      'compensation_no_self_change', 'career_event_no_self_change', 'employees_no_self_employment_change', 'user_roles_no_self_grant', 'employees_reporting_line_guard']) as name
), checks as (
  select '01 the personal-adjustment rules are switched on' as check_name,
         coalesce((select enforce from st), false) as ok,
         'enforce=' || coalesce((select enforce::text from st), 'no settings row') as detail
  union all select '02 the five guard triggers are present and enabled',
         (select count(*) = 5 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and (t.tgrelid::regclass::text, t.tgname) in (
            ('compensation_details', 'compensation_details_no_self_change'), ('employee_career_events', 'employee_career_events_no_self_change'),
            ('employees', 'employees_no_self_employment_change'), ('employees', 'employees_reporting_line_guard'), ('user_roles', 'user_roles_no_self_grant'))),
         (select coalesce(string_agg(t.tgrelid::regclass::text || '.' || t.tgname || '=' || t.tgenabled::text, ', ' order by t.tgname), 'none') from pg_trigger t
           where not t.tgisinternal and t.tgname in ('compensation_details_no_self_change', 'employee_career_events_no_self_change', 'employees_no_self_employment_change', 'employees_reporting_line_guard', 'user_roles_no_self_grant'))
  union all select '03 the scheduled applier holds a change prepared by the employee it concerns',
         (select count(*) = 1 and bool_and(prosrc like '%prepared by the employee it concerns%' and prosrc like '%hr_user_owns_employee_record(e.created_by, e.employee_id)%') from fn where proname = '_hr_apply_career_event'),
         'function _hr_apply_career_event'
  union all select '04 is_manager_of cannot loop on a circular line',
         (select count(*) = 1 and bool_and(prosrc !~* 'union\s+all' and prosrc ~* '\munion\M') from fn where proname = 'is_manager_of'),
         'function is_manager_of'
  union all select '05 a payroll run''s first step leaves the submitter out, and the routing function still finalises executive leave as before',
         (select count(*) = 1 and bool_and(prosrc like '%resolve_approver_for_company_excluding(v_approver_type, v_company_id%' and prosrc ~* 'perform\s+decide_leave_approval\s*\(') from fn where proname = 'create_initial_approval'),
         'function create_initial_approval'
  union all select '06 the ten functions people call exist, run with a fixed search path, and are closed to signed-out callers',
         (select count(*) = 10 and bool_and(f.prosecdef and f.cfg like '%search_path=public%' and not f.anon_x and f.auth_x) from callable c join fn f on f.proname = c.name),
         (select coalesce(string_agg(c.name, ', ' order by c.name), 'none missing') from callable c where not exists (select 1 from fn f where f.proname = c.name and f.prosecdef and not f.anon_x and f.auth_x))
  union all select '07 the internal helpers and trigger functions cannot be called by signed-in or signed-out people',
         (select count(*) = 11 and bool_and(f.prosecdef and not f.anon_x and not f.auth_x) from internal i join fn f on f.proname = i.name),
         (select coalesce(string_agg(i.name, ', ' order by i.name), 'none open') from internal i where not exists (select 1 from fn f where f.proname = i.name and f.prosecdef and not f.anon_x and not f.auth_x))
  union all select '08 correction requests: row security is on, with one read policy and no write policy',
         (select c.relrowsecurity from pg_class c where c.oid = 'public.personal_correction_requests'::regclass)
           and (select count(*) = 1 and bool_and(cmd = 'SELECT') from pg_policies where schemaname = 'public' and tablename = 'personal_correction_requests'),
         (select coalesce(string_agg(policyname || ':' || cmd, ', '), 'no policy') from pg_policies where schemaname = 'public' and tablename = 'personal_correction_requests')
  union all select '09 signed-out callers hold nothing on the two new tables, and the switch cannot be read or changed by signed-in people',
         not has_table_privilege('anon', 'public.personal_correction_requests', 'select, insert, update, delete')
           and not has_table_privilege('anon', 'public.hr_personal_adjustment_settings', 'select, insert, update, delete')
           and (select c.relrowsecurity from pg_class c where c.oid = 'public.hr_personal_adjustment_settings'::regclass)
           and (select count(*) = 0 from pg_policies where schemaname = 'public' and tablename = 'hr_personal_adjustment_settings'),
         'tables personal_correction_requests, hr_personal_adjustment_settings'
  union all select '10 no correction request was decided, arranged or marked by its own requester',
         (select count(*) = 0 from personal_correction_requests r where r.requested_by in (r.decided_by, r.applied_by, r.reassigned_by)
             or exists (select 1 from employees e where e.id = r.employee_id and e.user_id in (r.decided_by, r.applied_by, r.reassigned_by))),
         (select count(*)::text || ' request(s) in all' from personal_correction_requests)
  union all select '10a correction requests: any current employee may ask for an ATTENDANCE correction; the other kinds stay with HR Admin and Finance holders (Q19)',
         (select count(*) = 1 and bool_and(prosrc like '%has_role(''hr_admin'', emp.company_id) or has_role(''finance'', emp.company_id)) and p_category is distinct from ''attendance''%'
                                           and prosrc like '%emp.employment_status = ''terminated''%') from fn where proname = 'request_personal_correction'),
         'function request_personal_correction'
  union all select '11 since install, no job or pay change prepared by the employee it concerns was put in force',
         (select count(*) = 0 from employee_career_events ev join employees e on e.id = ev.employee_id, st where ev.created_by = e.user_id and ev.applied_at > st.installed_at)
           and (select count(*) = 0 from compensation_details c join employees e on e.id = c.employee_id, st where c.created_by = e.user_id and c.created_at > st.installed_at),
         'installed ' || coalesce((select installed_at::text from st), 'unknown')
  union all select '12 since install, nobody holds an active role they granted to themselves',
         (select count(*) = 0 from user_roles ur, st where ur.granted_by = ur.user_id and ur.revoked_at is null and ur.granted_at > st.installed_at),
         (select count(*)::text || ' older self-granted grant(s) still active (see the preflight, row 9)' from user_roles ur, st where ur.granted_by = ur.user_id and ur.revoked_at is null and ur.granted_at <= st.installed_at)
  union all select '13 nobody is their own manager and no reporting line runs in a circle',
         (select count(*) = 0 from employees where manager_id = id) and (select count(*) = 0 from chain where at_id = start_id),
         (select count(*)::text from employees where manager_id = id) || ' own-manager row(s), ' || (select count(distinct start_id)::text from chain where at_id = start_id) || ' person(s) in a circle (HR corrects these in People & Access)'
  union all select '14 R0A is intact: the decision function has exactly its two expected callers and the internal decision stays owner-only',
         (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
           where n.nspname = 'public' and c.proname <> 'decide_leave_approval' and c.prosrc ~* '(perform|select)\s+(public\.)?decide_leave_approval\s*\(')
           = 'create_initial_approval(approvable_entity,uuid); decide_recovery_credit_request(uuid,approval_decision,text,text)'
           and not has_function_privilege('authenticated', 'public.approval_decide_internal(uuid, approval_decision, text, uuid, text)', 'execute')
           and not has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute'),
         'also run r0a_20_verify_readonly.sql'
  union all select '15 leave routing: only an all-companies CEO or CTO is processed at once, and everyone else at that level is sent to one',
         (select count(*) = 1 and bool_and(prosrc like '%leave_is_global_executive(v_self_check_user_id)%' and prosrc like '%leave_other_global_executive(v_self_check_user_id)%'
                                           and prosrc like '%reassignment_needed_at%') from fn where proname = 'create_initial_approval'),
         'function create_initial_approval, section 6'
  union all select '16 leave steps: the history table, the two marker columns and the two triggers are present and enabled',
         to_regclass('public.approval_reassignments') is not null
           and (select count(*) = 2 from information_schema.columns where table_schema = 'public' and table_name = 'approvals' and column_name in ('reassignment_needed_at', 'reassignment_reason'))
           and (select count(*) = 2 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and (t.tgrelid::regclass::text, t.tgname) in (
                  ('employees', 'employees_manager_change_moves_leave_steps'), ('approvals', 'approvals_leave_no_requester_reviewer'))),
         (select coalesce(string_agg(t.tgrelid::regclass::text || '.' || t.tgname || '=' || t.tgenabled::text, ', ' order by t.tgname), 'none') from pg_trigger t
           where not t.tgisinternal and t.tgname in ('employees_manager_change_moves_leave_steps', 'approvals_leave_no_requester_reviewer'))
  union all select '17 leave steps: the five functions people call are closed to signed-out callers, and the eight helpers and trigger functions cannot be called by anyone signed in',
         (select count(*) = 5 and bool_and(f.prosecdef and f.cfg like '%search_path=public%' and not f.anon_x and f.auth_x) from fn f
           where f.proname in ('hr_reassign_leave_approval', 'leave_request_waiting_state', 'my_leave_waiting_states', 'hr_leave_requests_waiting_on_hr', 'my_leave_executive_route'))
           and (select count(*) = 8 and bool_and(f.prosecdef and f.cfg like '%search_path=public%' and not f.anon_x and not f.auth_x) from fn f
           where f.proname in ('leave_is_global_executive', 'leave_other_global_executive', '_leave_step_named_by_hr', '_leave_step_block_reason', '_leave_reviewer_candidates',
                               '_leave_waiting_state', 'approvals_leave_no_requester_reviewer', 'employees_manager_change_moves_leave_steps')),
         'section 6 functions'
  union all select '18 the reassignment history: row security is on, one read policy, no write policy, nothing for signed-out callers',
         (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.approval_reassignments'))
           and (select count(*) = 1 and bool_and(cmd = 'SELECT') from pg_policies where schemaname = 'public' and tablename = 'approval_reassignments')
           and not has_table_privilege('anon', 'public.approval_reassignments', 'select, insert, update, delete'),
         (select coalesce(string_agg(policyname || ':' || cmd, ', '), 'no policy') from pg_policies where schemaname = 'public' and tablename = 'approval_reassignments')
  union all select '19 no waiting leave request is with the person who sent it, and no reviewer was named by the requester',
         (select count(*) = 0 from approvals a join leave_requests lr on lr.id = a.entity_id join employees e on e.id = lr.employee_id
           where a.entity_type = 'leave_request' and a.decision = 'pending' and a.approver_id = e.user_id)
           and (select count(*) = 0 from approval_reassignments h join employees e on e.id = h.employee_id where h.kind = 'hr_reassignment' and (h.actor_id = e.user_id or h.to_approver_id = e.user_id)),
         (select count(*)::text from approvals where entity_type = 'leave_request' and decision = 'pending' and reassignment_needed_at is not null)
           || ' waiting leave request(s) marked as needing a reviewer (HR names one on Approvals); ' || (select count(*)::text from approval_reassignments) || ' history row(s)'
  union all select '19a leave routing (round 2): a leave request with no usable first reviewer is kept for HR, and an all-companies executive''s own leave is announced in the app',
         (select count(*) = 1 and bool_and(prosrc like '%v_keep_reason%' and prosrc like '%_leave_notify_executive_self_leave(p_entity_id)%') from fn where proname = 'create_initial_approval')
           and to_regclass('public.notifications') is not null,
         'function create_initial_approval; notices use the existing notifications table, type leave_executive_self_processed: '
           || (select count(*)::text from notifications where type = 'leave_executive_self_processed') || ' row(s)'
  union all select '19b leave steps (round 2): eligibility is read again when a step is given to anyone and when it is decided',
         (select count(*) = 1 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = 'public.approvals'::regclass
                and t.tgname = 'approvals_leave_decision_eligibility' and (t.tgtype & 2) = 2 and (t.tgtype & 16) = 16)
           and (select count(*) = 1 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = 'public.approvals'::regclass
                and t.tgname = 'approvals_leave_no_requester_reviewer' and (t.tgtype & 2) = 2 and (t.tgtype & 4) = 4 and (t.tgtype & 16) = 16)
           and (select count(*) = 3 and bool_and(f.prosecdef and f.cfg like '%search_path=public%' and not f.anon_x and not f.auth_x) from fn f
                 where f.proname in ('_leave_executive_reviewer_ok', 'approvals_leave_decision_eligibility', '_leave_notify_executive_self_leave'))
           and (select count(*) = 1 from information_schema.columns where table_schema = 'public' and table_name = 'approvals' and column_name = 'reviewer_basis'),
         (select count(*)::text from approvals a where a.entity_type = 'leave_request' and a.decision = 'pending' and a.approver_id is not null and a.reviewer_basis is null)
           || ' waiting leave step(s) with no record of how the reviewer was given (written directly by the database owner; none is expected on a live system); '
           || (select count(*)::text from approvals a where a.entity_type = 'leave_request' and a.decision = 'pending' and a.reassignment_needed_at is null
            and a.approver_id is not null and _leave_step_block_reason(a.id) is not null)
           || ' waiting leave request(s) whose reviewer can no longer decide (not a failure: each shows on Approvals for an HR Admin to name a reviewer)'
  union all select '19c leave steps (round 2): an executive''s own leave is offered and decided only by a different, active all-companies CEO or CTO, and a reviewer HR named is checked again',
         (select count(*) = 1 and bool_and(prosrc like '%when r.executive then ur.company_id is null and ur.country_code is null%') from fn where proname = '_leave_reviewer_candidates')
           and (select count(*) = 1 and bool_and(prosrc like '%_leave_executive_reviewer_ok(a.approver_id, r.user_id)%' and prosrc like '%The reviewer HR named is no longer eligible%')
                  from fn where proname = '_leave_step_block_reason')
           and (select count(*) = 1 and bool_and(prosrc like '%company_id is null and ur.country_code is null%') from fn where proname = '_leave_executive_reviewer_ok'),
         'functions _leave_reviewer_candidates, _leave_step_block_reason, _leave_executive_reviewer_ok'
  union all select '30 pay changes: the approval table has row security, one read policy, no write policy, and nothing for signed-out callers',
         (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.pay_change_approvals'))
           and (select count(*) = 1 and bool_and(cmd = 'SELECT') from pg_policies where schemaname = 'public' and tablename = 'pay_change_approvals')
           and not has_table_privilege('anon', 'public.pay_change_approvals', 'select, insert, update, delete')
           and not has_table_privilege('authenticated', 'public.pay_change_approvals', 'insert, update, delete'),
         (select coalesce(string_agg(policyname || ':' || cmd, ', '), 'no policy') from pg_policies where schemaname = 'public' and tablename = 'pay_change_approvals')
  union all select '31 pay changes: the boundary trigger on pay records, the direct-write guard that fires before it and the cancellation trigger are present and enabled',
         (select count(*) = 3 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and (t.tgrelid::regclass::text, t.tgname) in (
            ('compensation_details', 'compensation_details_pay_change_needs_approval'), ('compensation_details', 'compensation_details_pay_change_caller'),
            ('employee_career_events', 'employee_career_events_dismissal_closes_pay_approval')))
           -- the guard must run with the caller's rights (that is how it recognises a direct write) and the boundary with the owner's
           and (select count(*) = 1 and bool_and(not f.prosecdef) from fn f where f.proname = 'compensation_pay_change_caller')
           and (select count(*) = 1 and bool_and(f.prosecdef) from fn f where f.proname = 'compensation_pay_change_needs_approval'),
         (select coalesce(string_agg(t.tgrelid::regclass::text || '.' || t.tgname || '=' || t.tgenabled::text, ', ' order by t.tgname), 'none') from pg_trigger t
           where not t.tgisinternal and t.tgname in ('compensation_details_pay_change_needs_approval', 'compensation_details_pay_change_caller', 'employee_career_events_dismissal_closes_pay_approval'))
  union all select '32 pay changes: the change, the correction and the applier all wait for the second person''s approval',
         (select count(*) = 1 and bool_and(prosrc like '%''awaiting_approval''%' and prosrc like '%insert into pay_change_approvals%') from fn where proname = 'record_employment_change')
           and (select count(*) = 1 and bool_and(prosrc like '%''awaiting_approval''%' and prosrc like '%insert into pay_change_approvals%' and prosrc not like '%update compensation_details%') from fn where proname = 'correct_pay_record')
           and (select count(*) = 1 and bool_and(prosrc like '%v_appr.status <> ''approved''%' and prosrc like '%hrb1.pay_change_approval%') from fn where proname = '_hr_apply_career_event')
           and (select count(*) = 1 and bool_and(prosrc like '%a.prepared_by = auth.uid()%' and prosrc like '%hr_user_owns_employee_record(auth.uid(), a.employee_id)%') from fn where proname = 'decide_pay_change'),
         'functions record_employment_change, correct_pay_record, _hr_apply_career_event, decide_pay_change'
  union all select '33 pay changes: the four functions people call are closed to signed-out callers, and the eight helpers and trigger functions cannot be called by anyone signed in',
         (select count(*) = 4 and bool_and(f.prosecdef and f.cfg like '%search_path=public%' and not f.anon_x and f.auth_x) from fn f
           where f.proname in ('decide_pay_change', 'withdraw_pay_change', 'list_pay_change_approvals', 'list_personal_correction_links'))
           and (select count(*) = 8 and bool_and(f.cfg like '%search_path=public%' and not f.anon_x and not f.auth_x) from fn f
           where f.proname in ('_pay_change_can_approve', '_pay_change_approver_names', '_pay_change_resolver_names', '_pay_allowance_total', '_pay_change_view', '_hr_correct_pay',
                               'compensation_pay_change_needs_approval', 'career_event_dismissal_closes_pay_approval'))
           and (select count(*) = 1 and bool_and(not f.anon_x and not f.auth_x) from fn f where f.proname = '_pcr_link_candidates'),
         'section 1b functions'
  union all select '34 pay changes: none was decided by its preparer or by the employee concerned, and every one in force is linked to the pay record it produced',
         (select count(*) = 0 from pay_change_approvals a where a.decided_by = a.prepared_by
             or exists (select 1 from employees e where e.id = a.employee_id and e.user_id in (a.prepared_by, a.decided_by))
             or (a.status = 'applied' and (a.applied_compensation_id is null or (a.kind = 'correction' and a.applied_correction_id is null)))),
         (select count(*)::text || ' approval(s) in all; ' || count(*) filter (where status = 'waiting')::text || ' waiting' from pay_change_approvals)
  union all select '35 pay changes: since install, no pay record replaced or corrected another without an approval',
         (select count(*) = 0 from compensation_details c, st where c.created_at > st.installed_at
             and exists (select 1 from compensation_details o where o.employee_id = c.employee_id and o.id <> c.id and o.created_at < c.created_at)
             and not exists (select 1 from pay_change_approvals a where a.applied_compensation_id = c.id))
           and (select count(*) = 0 from compensation_corrections k, st where k.corrected_at > st.installed_at
             and not exists (select 1 from pay_change_approvals a where a.applied_correction_id = k.id)),
         (select count(*)::text from compensation_details c, st where c.created_at > st.installed_at
             and exists (select 1 from compensation_details o where o.employee_id = c.employee_id and o.id <> c.id and o.created_at < c.created_at)
             and not exists (select 1 from pay_change_approvals a where a.applied_compensation_id = c.id)) || ' pay record(s) and '
           || (select count(*)::text from compensation_corrections k, st where k.corrected_at > st.installed_at
             and not exists (select 1 from pay_change_approvals a where a.applied_correction_id = k.id)) || ' correction(s) written without an approval since install (the owner''s own SQL, or the rules were switched off)'
  union all select '36 correction requests: every one marked as corrected is linked to a real change, and no change closes two requests',
         (select count(*) = 0 from personal_correction_requests r where r.status = 'applied' and (r.applied_change_kind is null or r.applied_change_id is null))
           and (select count(*) = 0 from (select applied_change_kind, applied_change_id from personal_correction_requests where applied_change_id is not null group by 1, 2 having count(*) > 1) d)
           and to_regprocedure('public.mark_personal_correction_applied(uuid, text)') is null,
         (select count(*)::text || ' request(s) marked as corrected' from personal_correction_requests where status = 'applied')
)
select check_name, case when ok then 'PASS' else 'FAIL' end as result, detail from checks order by check_name;
