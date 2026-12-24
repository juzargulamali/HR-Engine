-- HR Batch 1 R0E (personal adjustments and scoped approvals): READ-ONLY preflight. Changes nothing.
-- Run it before migration 20270126000700_hr_personal_adjustments_scoped_approvals.sql. It reads only objects that exist before that file.
-- Rows 1, 2 and 13 are 'check' rows and must say OK. If any says STOP, apply nothing.
-- The 'review' rows are not stop conditions: the migration installs with any value. They say what the new rules will meet in the data, so
-- nobody is surprised afterwards. Keep the whole result with the release record.
with recursive chain as (
  select e.id as start_id, e.manager_id as at_id, 1 as depth, array[e.id] as path from employees e where e.manager_id is not null
  union all
  select c.start_id, m.manager_id, c.depth + 1, c.path || m.id
  from chain c join employees m on m.id = c.at_id
  where c.at_id is not null and not (m.id = any (c.path)) and c.depth < 200
), in_circle as (
  select distinct c.start_id from chain c where c.at_id = c.start_id
), finance as (
  select c.id as company_id, c.legal_name,
         (select count(distinct ur.user_id) from user_roles ur join profiles pr on pr.id = ur.user_id
           where ur.role = 'finance' and ur.revoked_at is null and (ur.company_id is null or ur.company_id = c.id)
             and (ur.country_code is null or ur.country_code = c.country_code) and pr.is_active
             and not exists (select 1 from employees e2 where e2.user_id = ur.user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))) as holders
  from companies c
), pay_holders as (
  -- ROUND 2: the people who may prepare or approve a pay change for a company: an active account holding HR Admin or Finance for it.
  select c.id as company_id, c.legal_name,
         (select count(distinct ur.user_id) from user_roles ur join profiles pr on pr.id = ur.user_id
           where ur.role in ('hr_admin', 'finance') and ur.revoked_at is null and (ur.company_id is null or ur.company_id = c.id) and ur.country_code is null
             and pr.is_active and pr.account_status <> 'deactivated') as holders,
         (select count(*) from employees e where e.company_id = c.id and e.deleted_at is null and e.employment_status <> 'terminated') as staff
  from companies c
)
select 1 as row_no, 'check' as kind, 'R0A (migration 20270126000200) is installed' as check_name,
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null then 'OK' else 'STOP: install 20270126000200 first' end as result
union all select 2, 'check', 'the People & HR job-and-pay functions this file builds on exist',
       case when to_regprocedure('public._hr_apply_career_event(uuid)') is not null and to_regprocedure('public.record_employment_change(uuid, date, text, numeric, numeric, text)') is not null
                 and to_regclass('public.compensation_corrections') is not null and to_regprocedure('public.create_initial_approval(approvable_entity, uuid)') is not null
            then 'OK' else 'STOP: an earlier migration is missing' end
union all select 3, 'information', 'this migration is already installed (a repeat is safe)', (to_regclass('public.personal_correction_requests') is not null)::text
union all select 4, 'review', 'scheduled job or pay changes prepared by the employee they concern (after install the daily job holds each one for review instead of applying it; HR cancels it and another person records the change)',
       (select count(*)::text from employee_career_events ev join employees e on e.id = ev.employee_id where ev.applied_at is null and ev.dismissed_at is null and ev.created_by is not null and e.user_id = ev.created_by)
union all select 5, 'review', 'people recorded as their own manager (after install the line stays as it is until HR changes it; a new one is refused)',
       (select count(*)::text from employees where manager_id = id)
union all select 6, 'review', 'people whose reporting line runs in a circle (same: existing circles stay until HR corrects them; new ones are refused)',
       (select count(*)::text from in_circle)
union all select 7, 'review', 'active role grants with no company (see hrb1_r95_30_global_role_grants_readonly.sql for the list; who may hold a global executive, HR or Finance role is an owner decision)',
       (select count(*)::text from user_roles where revoked_at is null and company_id is null)
union all select 8, 'review', 'active role grants with a country and no company (they give no company access today and still will not)',
       (select count(*)::text from user_roles where revoked_at is null and company_id is null and country_code is not null)
union all select 9, 'review', 'active role grants a person gave themselves (kept as they are; a new one is refused)',
       (select count(*)::text from user_roles where revoked_at is null and granted_by = user_id)
union all select 10, 'review', 'companies with exactly one active Finance holder (payroll submission there needs a second authorised Finance person: the message will say so)',
       (select coalesce(string_agg(legal_name, '; ' order by legal_name), 'none') from finance where holders = 1)
union all select 11, 'review', 'companies with no active Finance holder',
       (select coalesce(string_agg(legal_name, '; ' order by legal_name), 'none') from finance where holders = 0)
union all select 12, 'review', 'payroll runs waiting on a first approval step now (not touched by this file)',
       (select count(*)::text from approvals where entity_type = 'payroll_export_run' and decision = 'pending')
union all select 13, 'check', 'row 94 (migration 20270126000600) is installed: this file reads its advance leave and Recovery exception records',
       case when to_regclass('public.leave_advance_agreements') is not null and to_regclass('public.recovery_limit_exceptions') is not null then 'OK' else 'STOP: install 20270126000600 first' end
union all select 14, 'review', 'active CEO or CTO grants for ALL companies (no company, no country). Only these people have their own leave processed at once after install; a CEO or CTO of one company is sent to one of them. With none, such a request waits for HR to name a reviewer',
       (select count(distinct ur.user_id)::text from user_roles ur join profiles pr on pr.id = ur.user_id and pr.is_active
         where ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null)
union all select 15, 'review', 'active CEO or CTO grants limited to a company or country (their own leave is no longer approved on the spot)',
       (select count(distinct ur.user_id)::text from user_roles ur join profiles pr on pr.id = ur.user_id and pr.is_active
         where ur.role in ('ceo', 'cto') and ur.revoked_at is null and (ur.company_id is not null or ur.country_code is not null)
           and not exists (select 1 from user_roles g where g.user_id = ur.user_id and g.role in ('ceo', 'cto') and g.revoked_at is null and g.company_id is null and g.country_code is null))
union all select 16, 'review', 'leave requests waiting now with a reviewer whose account is not active or who has left (after install an HR Admin of the company can name another reviewer on Approvals)',
       (select count(*)::text from approvals a where a.entity_type = 'leave_request' and a.decision = 'pending' and a.approver_id is not null
          and (not exists (select 1 from profiles pr where pr.id = a.approver_id and pr.is_active and pr.account_status <> 'deactivated')
               or exists (select 1 from employees e2 where e2.user_id = a.approver_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))))
union all select 17, 'review', 'leave requests waiting now with a former manager (the manager changed before install; nothing moves them afterwards, but an HR Admin can name the present manager)',
       (select count(*)::text from approvals a join leave_requests lr on lr.id = a.entity_id join employees e on e.id = lr.employee_id
          join approval_workflow_steps s on s.workflow_id = a.workflow_id and s.step_order = a.step_order and s.approver_type = 'direct_manager'
         where a.entity_type = 'leave_request' and a.decision = 'pending' and a.approver_id is not null and e.manager_id is not null
           and not exists (select 1 from employees m where m.id = e.manager_id and m.user_id = a.approver_id))
union all select 18, 'review', 'round 2: waiting leave requests of a CEO or CTO that are with someone who is not an active CEO or CTO for all companies (after install that person is refused at the decision; the request is kept and an HR Admin names an all-companies CEO or CTO on Approvals; with none it waits)',
       (select count(*)::text from approvals a join leave_requests lr on lr.id = a.entity_id join employees e on e.id = lr.employee_id
         where a.entity_type = 'leave_request' and a.decision = 'pending' and a.step_order = 1 and a.approver_id is not null and a.approver_id <> e.user_id
           and is_c_level(e.user_id, e.company_id)
           and not exists (select 1 from user_roles g join profiles pr on pr.id = g.user_id and pr.is_active
                            where g.user_id = a.approver_id and g.role in ('ceo', 'cto') and g.revoked_at is null and g.company_id is null and g.country_code is null))
union all select 19, 'review', 'round 2: employees whose recorded manager has no active account or has left (a leave request they send after install is kept with nobody assigned until an HR Admin names a reviewer or records another manager; before install it was refused)',
       (select count(*)::text from employees e join employees m on m.id = e.manager_id
         where e.deleted_at is null and e.employment_status <> 'terminated'
           and (m.deleted_at is not null or m.employment_status = 'terminated' or m.user_id is null
                or not exists (select 1 from profiles pr where pr.id = m.user_id and pr.is_active)))
union all select 30, 'review', 'ROUND 2. Companies with staff and FEWER THAN TWO active people holding HR Admin or Finance for them. After install a salary or allowance change there is saved and waits: nobody can approve it until a System Administrator gives HR Admin or Finance for that company to a named alternate in People & Access, HR roles (the screen says so). Format: company (holders)',
       (select coalesce(string_agg(legal_name || ' (' || holders || ')', '; ' order by legal_name), 'none') from pay_holders where staff > 0 and holders < 2)
union all select 31, 'review', 'ROUND 2. Companies with EXACTLY TWO such people. Ordinary pay changes work (one prepares, the other approves); a change to the pay of either of the two needs a third person, because nobody prepares or approves their own',
       (select coalesce(string_agg(legal_name, '; ' order by legal_name), 'none') from pay_holders where staff > 0 and holders = 2)
union all select 32, 'review', 'ROUND 2. Pay changes scheduled and not yet applied (a first salary for someone with no pay record is set-up, not a change, and is not counted). After install each one waits for a second person (not the person who scheduled it, not the employee) to approve or decline it on the employee''s record; unapproved on its date, the daily job holds it instead of applying it',
       (select count(*)::text from employee_career_events ev where ev.applied_at is null and ev.dismissed_at is null and ev.new_base_salary is not null and ev.base_compensation_id is not null)
union all select 33, 'review', 'ROUND 2. Of those, scheduled pay changes with no recorded preparer (they get no approval and stay held: an HR Admin cancels each and records the change again)',
       (select count(*)::text from employee_career_events ev where ev.applied_at is null and ev.dismissed_at is null and ev.new_base_salary is not null and ev.base_compensation_id is not null
          and (ev.created_by is null or not exists (select 1 from auth.users u where u.id = ev.created_by)))
union all select 34, 'review', 'ROUND 2. Active System Administrators (the people who can grant the alternate). With none, nobody in the app can resolve a company listed in row 30',
       (select count(distinct ur.user_id)::text from user_roles ur join profiles pr on pr.id = ur.user_id
         where ur.role = 'sys_admin' and ur.revoked_at is null and pr.is_active and pr.account_status <> 'deactivated')
order by 1;
