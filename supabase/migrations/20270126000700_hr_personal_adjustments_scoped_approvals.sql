-- HR Batch 1, R0E: personal adjustments and scoped approvals (owner answers Q08, Q13, Q24 and its clarification, Q27 part; audit findings
-- PEOPLE-07, PEOPLE-11, FOUND-02, FOUND-06, NEW-V2, NEW-V5).
--
-- THE RULE: HR and Finance make justified corrections to OTHER people within their company scope. Nobody posts, approves or grants their
-- OWN adjustment by any path: a screen, a direct request, a scheduled change, an import that names them as preparer, an extra role or
-- temporary cover.
--
-- WHAT IT DOES
--   1. Own job and pay. Row triggers on compensation_details and employee_career_events refuse any write by the signed-in person to their own
--      employee record (create, schedule, correct, cancel), and any new row that names the employee concerned as its preparer (created_by),
--      whatever role wrote it. They sit under record_employment_change, correct_pay_record, dismiss_employment_change and the direct table
--      policies (the two functions are replaced in 7 for a different reason). _hr_apply_career_event (20270115000100) is replaced by a complete successor with ONE added check: a
--      scheduled change prepared by the employee it concerns is held for review with a reason and never applied, so the daily applier
--      cannot put a self-prepared change in force, including one prepared before this file was installed.
--      A row trigger on employees refuses a signed-in person's change to their own job title, hire date, employment type, company or
--      country (HR Admin included; contact details and every other self-service field are untouched).
--   2. Roles. A row trigger on user_roles refuses a self-grant (and any update that would widen or restore the signer's own grant) and
--      records the real grantor. No policy is changed: a System Administrator still grants any role to OTHER people.
--   3. Reporting lines. A row trigger on employees refuses a self or circular reporting line whichever path writes it, and refuses a
--      signed-in person changing their own manager. is_manager_of (20260922000000) is replaced by a successor that cannot loop.
--   4. An HR or Finance person's own correction request: table personal_correction_requests and seven functions. The request is decided
--      by the requester's CURRENT reporting manager, read at decision time; if that person is missing, has left, is inactive or is the
--      requester, the request is kept and shown as needing a reviewer, which another HR Admin of the company arranges. After approval a
--      different authorised person makes the correction with the normal tool and links it. The requester can never decide, arrange or
--      mark their own request.
--   5. Payroll with one Finance holder. resolve_approver_for_company_excluding (new) and a complete successor of create_initial_approval
--      (20261216000300), with ONE changed branch: a payroll run's first step goes to the longest-standing eligible holder OTHER than the
--      submitter; when the submitter is the only holder, nothing is created and the message says a second authorised person is needed
--      and who arranges it. Every other line of that function is unchanged, and it still calls decide_leave_approval for a CEO or CTO's
--      own leave exactly as before, so the R0A state check (callers of the decision function) is unchanged.
--   6. CORRECTION SECTION (added after the six areas were joined; owner answer Q13). A leave request always waits with someone who can
--      decide it: only an all-companies CEO or CTO has their own ordinary leave processed at once (a CEO or CTO of one company goes to an
--      all-companies CEO or CTO who is not the requester); a change of manager moves the employee's waiting manager steps to the new
--      manager in the same transaction; an HR Admin of the employee's company names a reviewer for a step that cannot be decided where it
--      is. Two columns on approvals, table approval_reassignments (the history), two triggers and the functions of section 6. The second
--      changed branch of create_initial_approval is marked "HR Batch 1 correction".
--      ROUND 2 of section 6 (independent review, Q13 / LEAVE-18; marked "round 2" where it sits): an executive's own leave is given to,
--      named for and decided by ONLY a different, active CEO or CTO for all companies; eligibility is read again when any waiting leave step
--      is decided (trigger approvals_leave_decision_eligibility; the decision functions are not replaced); a leave request with no usable
--      first reviewer is KEPT for HR instead of refused; an all-companies executive's own leave writes an in-app notice for HR and the
--      other executive (the existing notifications table). One more column on approvals (reviewer_basis). In the run that adds that
--      column, and only then, the leave steps already waiting get it filled from their workflow step; nothing else in any existing row
--      is touched.
--
--   7. ROUND 2 (Q24, Q25, Q27; section 1b and the end of section 4). A salary or allowance change is prepared by one authorised person
--      and approved by another before it takes effect: now, scheduled, corrected, written directly or with the service key. Table
--      pay_change_approvals binds the approval to the employee, the pay as it stood, the pay proposed, the reason, the effective date and
--      both people, and is linked to the pay record the change produced. record_employment_change (20270115000100) and correct_pay_record
--      (20270120000100) are replaced by complete successors; a row trigger on compensation_details is the boundary. A correction request
--      (4) is now closed by linking the real change, never by typed words.
--
-- NOT CHANGED: decide_leave_approval, approval_decide_internal, recovery_route_request, resolve_approver, resolve_approver_for_company,
-- dismiss_employment_change, apply_due_employment_changes, revoke_role_grant, has_role, every existing policy and every existing row
-- (except: the one new column on waiting leave steps, above; and a pay change already scheduled and not yet applied is given a waiting
-- approval, section 1b). No scheduled job, timer or cron entry is added.
--
-- DEPENDS ON every migration up to 20270126000200 (R0A), and on 20270126000600 (row 94), which comes before this file in file-name order:
-- section 6 reads leave_requests.advance_days, leave_advance_agreements and recovery_limit_exceptions. Needs none of 20270126000100 /
-- 000300 / 000400.
-- PREFLIGHT  supabase/manual-sql/hrb1_r95_00_preflight_readonly.sql   VERIFY  supabase/manual-sql/hrb1_r95_20_verify_readonly.sql
-- FORWARD RECOVERY  supabase/manual-sql/hrb1_r95_90_forward_recovery.sql (switches the new refusals off by moving forward; it restores no
-- older function body and deletes no row).
-- RE-RUNNABLE: every statement is create or replace / if not exists / drop ... if exists. One transaction: all of it or none of it.
begin;

do $dep$
begin
  if to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is null then
    raise exception 'HR Batch 1 R0E stopped: migration 20270126000200 (R0A approval decision identity) is not installed. Nothing was changed.';
  end if;
  if to_regprocedure('public._hr_apply_career_event(uuid)') is null or to_regclass('public.compensation_corrections') is null then
    raise exception 'HR Batch 1 R0E stopped: the People & HR job-and-pay migrations (20270115000100, 20270118000200) are not installed. Nothing was changed.';
  end if;
  if to_regclass('public.leave_advance_agreements') is null or to_regclass('public.recovery_limit_exceptions') is null then
    raise exception 'HR Batch 1 R0E stopped: migration 20270126000600 (row 94, leave and Recovery integrity) is not installed. Install it first. Nothing was changed.';
  end if;
end
$dep$;

-- =====================================================================================================================================
-- 1. Own job and pay
-- =====================================================================================================================================

-- Internal: is this login the person this employee record is about? Deliberately not limited to live records: a removed or departed
-- person's login is still that person.
create or replace function public.hr_user_owns_employee_record(p_user_id uuid, p_employee_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select p_user_id is not null and p_employee_id is not null
     and exists (select 1 from employees e where e.id = p_employee_id and e.user_id = p_user_id);
$$;
revoke all on function public.hr_user_owns_employee_record(uuid, uuid) from public, anon, authenticated;

-- The switch the forward-recovery file turns off. Absent or true = the refusals are on.
create table if not exists public.hr_personal_adjustment_settings (
  id          boolean primary key default true check (id),
  enforce     boolean not null default true,
  installed_at timestamptz not null default now(),   -- when this file first ran: the verify file checks what happened after it
  changed_at  timestamptz not null default now(),
  note        text
);
insert into public.hr_personal_adjustment_settings (id) values (true) on conflict (id) do nothing;
alter table public.hr_personal_adjustment_settings enable row level security;
revoke all on public.hr_personal_adjustment_settings from public, anon, authenticated;

create or replace function public.hr_personal_adjustment_rules_on()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((select s.enforce from hr_personal_adjustment_settings s where s.id), true);
$$;
revoke all on function public.hr_personal_adjustment_rules_on() from public, anon, authenticated;

create or replace function public.compensation_no_self_change()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if not hr_personal_adjustment_rules_on() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if auth.uid() is not null and (
       (tg_op <> 'INSERT' and hr_user_owns_employee_record(auth.uid(), old.employee_id))
    or (tg_op <> 'DELETE' and hr_user_owns_employee_record(auth.uid(), new.employee_id))) then
    raise exception 'You cannot change your own pay, allowances or bank details. Another authorised person must make the change. You can ask for a correction from your own record.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and hr_user_owns_employee_record(new.created_by, new.employee_id) then
    raise exception 'This pay record names the employee it concerns as the person who prepared it. A person cannot prepare their own pay change. Nothing was saved.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.compensation_no_self_change() from public, anon, authenticated;
drop trigger if exists compensation_details_no_self_change on public.compensation_details;
create trigger compensation_details_no_self_change before insert or update or delete on public.compensation_details
  for each row execute function public.compensation_no_self_change();

create or replace function public.career_event_no_self_change()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if not hr_personal_adjustment_rules_on() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if auth.uid() is not null and (
       (tg_op <> 'INSERT' and hr_user_owns_employee_record(auth.uid(), old.employee_id))
    or (tg_op <> 'DELETE' and hr_user_owns_employee_record(auth.uid(), new.employee_id))) then
    raise exception 'You cannot record, schedule or cancel a job or pay change on your own record. Another authorised person must do it. You can ask for a correction from your own record.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and hr_user_owns_employee_record(new.created_by, new.employee_id) then
    raise exception 'This job or pay change names the employee it concerns as the person who prepared it. A person cannot prepare their own change. Nothing was saved.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.career_event_no_self_change() from public, anon, authenticated;
drop trigger if exists employee_career_events_no_self_change on public.employee_career_events;
create trigger employee_career_events_no_self_change before insert or update or delete on public.employee_career_events
  for each row execute function public.career_event_no_self_change();

-- Complete successor of _hr_apply_career_event (previous and only earlier definition: 20270115000100_people_hr_phase1.sql). Kept: the lock
-- order (employee, then the change), every return value and every write. ADDED: the block marked HR Batch 1, and the blocks marked
-- HR Batch 1 round 2 (section 1b explains them): a change that moves pay is put in force only when a second authorised person approved
-- exactly that change, and the pay record it writes is linked to that approval. Nothing else differs.
create or replace function _hr_apply_career_event(p_event_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  e employee_career_events%rowtype;
  emp employees%rowtype;
  v_cur compensation_details%rowtype;
  v_employee uuid;
  v_currency text;
  v_appr record;        -- HR Batch 1 round 2: the approval of this pay change (a record, so this function does not depend on section 1b's table at install)
  v_approval uuid;
  v_new_pay uuid;
begin
  select employee_id into v_employee from employee_career_events where id = p_event_id;   -- an unlocked read, only to know whose lock to take first
  if v_employee is null then return 'already'; end if;
  emp := _hr_lock_employee(v_employee);                                                    -- lock 1: the employee
  select * into e from employee_career_events where id = p_event_id for update;            -- lock 2: the change
  if not found or e.applied_at is not null or e.dismissed_at is not null then return 'already'; end if;
  if emp.id is null or emp.deleted_at is not null or emp.employment_status = 'terminated' then return 'left'; end if;
  -- HR Batch 1: a change prepared by the employee it concerns is never put in force, whenever it was prepared and whatever roles the
  -- person holds now. It is held with a reason (the same "held for review" state as a pay conflict), so HR sees it and nothing is lost.
  if hr_personal_adjustment_rules_on() and hr_user_owns_employee_record(e.created_by, e.employee_id) then
    update employee_career_events
       set conflict_at = now(),
           conflict_reason = 'This change was prepared by the employee it concerns, so it was not applied. Another authorised person must cancel it and record the change.'
     where id = e.id;
    return 'conflict';
  end if;
  -- HR Batch 1 round 2: a change that moves pay is put in force only when a second authorised person approved exactly this change
  -- (two different people, neither of them the employee). On every path: the save, a late approval and the daily job. Until then it
  -- stays saved, not applied and held with a reason (the existing "held for review" state, which the Employment tab, the HR queue and
  -- the earlier verify packs already understand); approving it releases the hold and, when its date has come, puts it in force.
  -- The FIRST salary of an employee who has no pay record at all is set-up at hiring, not a change: one person records it, as before.
  if e.new_base_salary is not null and hr_personal_adjustment_rules_on()
     and (e.base_compensation_id is not null or exists (select 1 from compensation_details c where c.employee_id = e.employee_id)) then
    select a.id, a.status, a.prepared_by, a.decided_by into v_appr from pay_change_approvals a where a.career_event_id = e.id;
    if not found or v_appr.status <> 'approved' or v_appr.decided_by is null or v_appr.decided_by = v_appr.prepared_by
       or hr_user_owns_employee_record(v_appr.decided_by, e.employee_id) or hr_user_owns_employee_record(v_appr.prepared_by, e.employee_id) then
      update employee_career_events
         set conflict_at = coalesce(conflict_at, now()),
             conflict_reason = 'Waiting for a second authorised person to approve this pay change, so it was not applied. Another HR Admin or Finance holder for the company approves or declines it on the employee''s record.'
       where id = e.id and (conflict_reason is null or conflict_reason not like 'Waiting for a second authorised person%');
      return 'conflict';
    end if;
    v_approval := v_appr.id;
  end if;
  if e.new_base_salary is not null then
    select * into v_cur from compensation_details where employee_id = e.employee_id and is_current order by effective_from desc, created_at desc limit 1;
    if v_cur.id is distinct from e.base_compensation_id then
      update employee_career_events
         set conflict_at = now(),
             conflict_reason = case when v_cur.id is null then 'The pay this change was based on is no longer on record.'
                                    else format('Pay changed after this change was scheduled (the current pay has been in force since %s). It was not applied.', v_cur.effective_from) end
       where id = e.id;
      return 'conflict';
    end if;
  end if;
  if e.new_job_title is not null then
    update employees set job_title = e.new_job_title where id = e.employee_id;
  end if;
  if e.new_base_salary is not null then
    v_currency := coalesce(e.currency, v_cur.currency, (select c.default_currency from companies c where c.id = emp.company_id));
    -- HR Batch 1 round 2: the write carries its approval (the row trigger of section 1b checks it against the figures being written),
    -- and the approval is linked to the pay record the change actually produced.
    if v_approval is not null then perform set_config('hrb1.pay_change_approval', v_approval::text, true); end if;
    v_new_pay := _hr_set_current_pay(e.employee_id, e.effective_date, e.new_base_salary, coalesce(e.new_allowances, '{}'::jsonb), v_currency, e.created_by);
    if v_approval is not null then
      perform set_config('hrb1.pay_change_approval', '', true);
      update pay_change_approvals set status = 'applied', applied_at = now(), applied_compensation_id = v_new_pay where id = v_approval;
    end if;
  end if;
  update employee_career_events set applied_at = now(), conflict_reason = null, conflict_at = null where id = e.id;
  return 'applied';
end;
$$;
revoke all on function _hr_apply_career_event(uuid) from public, anon, authenticated;

-- A signed-in person's own employment details (HR Admin included). Contact details and the other self-service fields are not listed, so
-- they stay editable; status, exit date and removal belong to the exit process and are not decided here.
create or replace function public.employees_no_self_employment_change()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if auth.uid() is null or old.user_id is distinct from auth.uid() or not hr_personal_adjustment_rules_on() then return new; end if;
  if new.job_title is distinct from old.job_title
     or new.hire_date is distinct from old.hire_date
     or new.employment_type is distinct from old.employment_type
     or new.company_id is distinct from old.company_id
     or new.country_code is distinct from old.country_code then
    raise exception 'You cannot change your own job title, hire date, employment type, company or country. Another HR Admin must make the change. You can ask for a correction from your own record.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.employees_no_self_employment_change() from public, anon, authenticated;
drop trigger if exists employees_no_self_employment_change on public.employees;
create trigger employees_no_self_employment_change before update on public.employees
  for each row execute function public.employees_no_self_employment_change();

-- =====================================================================================================================================
-- 1b. ROUND 2 (Q24, Q25, Q27; PEOPLE-07): a salary or allowance change is PREPARED by one authorised person and APPROVED by another
-- =====================================================================================================================================
-- THE RULE. Routine HR and Finance work is unchanged: a job title change, bank and payment details, and the first pay record of a new
-- employee are saved by one authorised person as before. A change to the salary or allowances of someone who already has a pay record
-- takes effect only after a SECOND person who holds HR Admin or Finance for the employee's company approved exactly that change. The
-- approver is never the preparer and never the employee concerned, whatever roles they hold. No name is written into this file: who can
-- approve is read from the role grants at the moment of the decision, so a named alternate granted the role for the company in
-- People & Access can approve from their next request, and stops being able to on the request after the grant is removed.
--
-- HOW, reusing what exists.
--   * A pay change (now, or dated later) is still one row in employee_career_events saved NOT applied (the existing scheduled-change
--     mechanism). pay_change_approvals holds the approval of it: the employee, the pay as it stood, the pay proposed, the reason, the
--     effective date, who prepared it and who decided it, and afterwards the pay record the change actually produced.
--   * A pay CORRECTION (correct_pay_record) is validated and kept as a proposal in the same table; the pay record is rewritten, and the
--     permanent compensation_corrections row written, only at approval. The approval is linked to that correction row.
--   * _hr_apply_career_event (above) puts a pay change in force only when its approval says approved. That is the one place the
--     immediate path, the daily job and a late approval all pass through.
--   * A row trigger on compensation_details refuses every other way of moving a salary, an allowance, the currency, the dates or the
--     "current" marker: a direct table write by HR Admin or Finance, and a write with the service key (an import). It lets a write through
--     only when it carries an approval that is approved, names this employee, has two different people on it, and whose proposed figures
--     are the figures being written. A session with no sign-in at all (the owner's own SQL, a migration, test fixtures) is not constrained,
--     the same convention as every other guard in this schema; such a write is counted by the verify file.
--   * An approved payroll run is never touched: payroll lines are their own records and nothing here writes them. The approval shows which
--     approved runs cover the period, for Finance to decide an adjustment in the usual way.
--   * The existing independent review of a manual leave balance change (leave_balance_change_reviews, row 94) is not touched.
-- The forward-recovery switch (hr_personal_adjustment_settings.enforce) also covers this section: switched off, a pay change and a pay
-- correction are again applied at once by the one person who makes them.

create table if not exists public.pay_change_approvals (
  id                       uuid primary key default gen_random_uuid(),
  company_id               uuid not null references public.companies(id),
  employee_id              uuid not null references public.employees(id),
  kind                     text not null check (kind in ('change', 'correction')),
  -- The links below go when the row they point at is removed. No signed-in person can remove a change row or a pay record (there is no
  -- delete policy); only the owner's own SQL can (an earlier rollback file, the permanent removal of an employee), and it is not blocked here.
  career_event_id          uuid references public.employee_career_events(id) on delete cascade,   -- kind change: the saved, not yet applied change
  compensation_id          uuid references public.compensation_details(id) on delete cascade,     -- change: the pay record current when prepared; correction: the record to correct
  request_key              text check (request_key is null or char_length(request_key) between 8 and 100),
  new_job_title            text,                                                 -- a job title travelling with the pay change (they are applied together)
  current_effective_from   date,
  current_base_salary      numeric(14,2),
  current_allowances       jsonb,
  proposed_effective_date  date not null,
  proposed_base_salary     numeric(14,2) not null check (proposed_base_salary > 0),
  proposed_allowances      jsonb not null check (jsonb_typeof(proposed_allowances) = 'object'),
  currency                 text,
  reason                   text not null check (char_length(btrim(reason)) between 5 and 500),
  prepared_by              uuid not null references auth.users(id),
  prepared_at              timestamptz not null default now(),
  status                   text not null default 'waiting' check (status in ('waiting', 'approved', 'applied', 'declined', 'withdrawn')),
  decided_by               uuid references auth.users(id),
  decided_at               timestamptz,
  decision_note            text check (decision_note is null or char_length(decision_note) <= 500),
  withdrawn_by             uuid references auth.users(id),
  withdrawn_at             timestamptz,
  applied_at               timestamptz,
  applied_compensation_id  uuid references public.compensation_details(id) on delete cascade,     -- the pay record the approved change actually produced or corrected
  applied_correction_id    uuid,   -- kind correction: its permanent row in compensation_corrections (no foreign key on purpose: an earlier owner rollback file drops that table, and nothing created here may stand in its way)
  impact                   jsonb,
  check (decided_by is null or decided_by <> prepared_by),
  check ((kind = 'change' and career_event_id is not null) or (kind = 'correction' and compensation_id is not null and request_key is not null)),
  check (status not in ('approved', 'applied', 'declined') or (decided_by is not null and decided_at is not null)),
  check (status <> 'applied' or (applied_at is not null and applied_compensation_id is not null))
);
create unique index if not exists pay_change_approvals_event on public.pay_change_approvals (career_event_id) where career_event_id is not null;
create unique index if not exists pay_change_approvals_correction_key on public.pay_change_approvals (employee_id, request_key) where kind = 'correction';
create unique index if not exists pay_change_approvals_one_waiting_correction on public.pay_change_approvals (compensation_id) where kind = 'correction' and status = 'waiting';
create index if not exists pay_change_approvals_employee on public.pay_change_approvals (employee_id, prepared_at desc);
create index if not exists pay_change_approvals_open on public.pay_change_approvals (company_id, status) where status in ('waiting', 'approved');

alter table public.pay_change_approvals enable row level security;
revoke all on public.pay_change_approvals from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.pay_change_approvals from authenticated;
grant select on public.pay_change_approvals to authenticated;
-- Read: exactly the people who read the pay history it belongs to (HR Admin or Finance of the employee's company, active account), and
-- never the employee the change concerns. No write policy: only the functions below write.
drop policy if exists pay_change_approvals_select on public.pay_change_approvals;
create policy pay_change_approvals_select on public.pay_change_approvals for select
  using (public.pay_session_active() and (has_role('hr_admin', company_id) or has_role('finance', company_id))
         and not exists (select 1 from public.employees e where e.id = employee_id and e.user_id = auth.uid()));
drop trigger if exists audit_pay_change_approvals on public.pay_change_approvals;
create trigger audit_pay_change_approvals after insert or update on public.pay_change_approvals
  for each row execute function write_audit_log();

-- Internal: may this person approve a pay change for this employee right now? Holds HR Admin or Finance for the employee's company (the
-- roles that may change pay today), has an active account, is not the preparer and is not the employee concerned. A change that also
-- moves the job title needs HR Admin: Finance cannot change a job title today, and approving is no way round that.
create or replace function public._pay_change_can_approve(p_user_id uuid, p_employee_id uuid, p_prepared_by uuid, p_with_job_title boolean)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select p_user_id is not null and p_user_id is distinct from p_prepared_by
     and not hr_user_owns_employee_record(p_user_id, p_employee_id)
     and exists (select 1 from profiles pr where pr.id = p_user_id and pr.is_active and pr.account_status <> 'deactivated')
     and exists (select 1 from employees e where e.id = p_employee_id
                   and (user_has_role(p_user_id, 'hr_admin', e.company_id) or (not coalesce(p_with_job_title, false) and user_has_role(p_user_id, 'finance', e.company_id))));
$$;
revoke all on function public._pay_change_can_approve(uuid, uuid, uuid, boolean) from public, anon, authenticated;

-- Internal: the names of the people who could approve a change prepared by p_prepared_by for this employee. Empty = nobody can yet.
create or replace function public._pay_change_approver_names(p_employee_id uuid, p_prepared_by uuid, p_with_job_title boolean)
returns text[]
language sql stable security definer
set search_path = public
as $$
  select coalesce(array_agg(n order by n), '{}') from (
    select distinct coalesce(nullif(btrim(pr.full_name), ''), pr.email) as n
      from user_roles ur join profiles pr on pr.id = ur.user_id
     where ur.role in ('hr_admin', 'finance') and ur.revoked_at is null
       and _pay_change_can_approve(ur.user_id, p_employee_id, p_prepared_by, p_with_job_title)) s;
$$;
revoke all on function public._pay_change_approver_names(uuid, uuid, boolean) from public, anon, authenticated;

-- Internal: who can resolve "nobody can approve": the active System Administrators, who grant a role for a company in People & Access.
create or replace function public._pay_change_resolver_names()
returns text[]
language sql stable security definer
set search_path = public
as $$
  select coalesce(array_agg(n order by n), '{}') from (
    select distinct coalesce(nullif(btrim(pr.full_name), ''), pr.email) as n
      from user_roles ur join profiles pr on pr.id = ur.user_id
     where ur.role = 'sys_admin' and ur.revoked_at is null and pr.is_active and pr.account_status <> 'deactivated') s;
$$;
revoke all on function public._pay_change_resolver_names() from public, anon, authenticated;

-- Internal: the sum of the numeric allowances of a pay record.
create or replace function public._pay_allowance_total(p_allowances jsonb)
returns numeric
language sql immutable
set search_path = public
as $$
  select coalesce(sum((value #>> '{}')::numeric), 0) from jsonb_each(coalesce(p_allowances, '{}'::jsonb)) where jsonb_typeof(value) = 'number';
$$;
revoke all on function public._pay_allowance_total(jsonb) from public, anon, authenticated;

-- THE BOUNDARY. Every write that would move a salary, an allowance, the currency, a date or the "current" marker of a pay record.
create or replace function public.compensation_pay_change_needs_approval()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  a pay_change_approvals%rowtype;
  v_ctx text;
  v_figures boolean := true;
  v_marker boolean := false;
  v_refused constant text := 'A salary or allowance change takes effect only after one authorised person prepared it and a second approved it. Use "Change job or pay" or "Correct this record" on the employee''s record; nothing was saved.';
begin
  if not hr_personal_adjustment_rules_on() then return new; end if;
  if tg_op = 'UPDATE' then
    v_figures := new.base_salary is distinct from old.base_salary or new.allowances is distinct from old.allowances or new.currency is distinct from old.currency
              or new.effective_from is distinct from old.effective_from or new.effective_to is distinct from old.effective_to;
    v_marker := new.is_current is distinct from old.is_current or new.superseded_by is distinct from old.superseded_by;
    if not v_figures and not v_marker then return new; end if;   -- bank and payment details, as before
  end if;
  v_ctx := nullif(current_setting('hrb1.pay_change_approval', true), '');
  if v_ctx is not null then
    select * into a from pay_change_approvals where id = v_ctx::uuid;
    if found and a.employee_id = new.employee_id and a.status = 'approved' and a.decided_by is not null and a.decided_by <> a.prepared_by
       and not hr_user_owns_employee_record(a.prepared_by, a.employee_id) and not hr_user_owns_employee_record(a.decided_by, a.employee_id) then
      if tg_op = 'INSERT' and a.kind = 'change' and new.base_salary = a.proposed_base_salary and new.allowances = a.proposed_allowances
         and new.effective_from = a.proposed_effective_date then
        return new;
      end if;
      if tg_op = 'UPDATE' and a.kind = 'change' and not v_figures then return new; end if;   -- the earlier record stops being the current one
      if tg_op = 'UPDATE' and a.kind = 'correction' and new.id = a.compensation_id and not v_marker and new.base_salary = a.proposed_base_salary
         and new.allowances = a.proposed_allowances and new.effective_from = a.proposed_effective_date
         and new.currency is not distinct from old.currency and new.effective_to is not distinct from old.effective_to then
        return new;
      end if;
    end if;
    raise exception 'This pay record does not match an approved pay change for this employee, so it was not saved.' using errcode = '42501';
  end if;
  -- The first pay record of an employee who has none is set-up at hiring, not a change.
  if tg_op = 'INSERT' and not exists (select 1 from compensation_details c where c.employee_id = new.employee_id) then return new; end if;
  -- No sign-in at all: the owner's own SQL, a migration, a fixture. A signed-in person and the service key are both held to the rule.
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then return new; end if;
  raise exception '%', v_refused using errcode = '42501';
end;
$$;
revoke all on function public.compensation_pay_change_needs_approval() from public, anon, authenticated;
drop trigger if exists compensation_details_pay_change_needs_approval on public.compensation_details;
create trigger compensation_details_pay_change_needs_approval before insert or update on public.compensation_details
  for each row execute function public.compensation_pay_change_needs_approval();

-- The approval a write carries (the setting hrb1.pay_change_approval) is honoured only when the write comes from inside this file's own
-- functions. Anyone can set a setting in their own request, so a request that writes the table DIRECTLY (a signed-in person, the service
-- key, an import) has it cleared before the boundary above looks at it: naming somebody else's approved change is worth nothing.
-- This function runs with the rights of the caller on purpose (that is how it tells a direct write from one made by the functions), and
-- its trigger name sorts before the boundary's, so it fires first.
create or replace function public.compensation_pay_change_caller()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon', 'service_role') and nullif(current_setting('hrb1.pay_change_approval', true), '') is not null then
    perform set_config('hrb1.pay_change_approval', '', true);
  end if;
  return new;
end;
$$;
drop trigger if exists compensation_details_pay_change_caller on public.compensation_details;
create trigger compensation_details_pay_change_caller before insert or update on public.compensation_details
  for each row execute function public.compensation_pay_change_caller();

-- A change cancelled on the Employment tab (dismiss_employment_change, not replaced) closes its approval, so a cancelled change can never
-- be approved afterwards. A declined one is already closed and is left as declined.
create or replace function public.career_event_dismissal_closes_pay_approval()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if new.dismissed_at is not null and old.dismissed_at is null then
    update pay_change_approvals
       set status = 'withdrawn', withdrawn_by = coalesce(new.dismissed_by, auth.uid()), withdrawn_at = now()
     where career_event_id = new.id and status in ('waiting', 'approved');
  end if;
  return new;
end;
$$;
revoke all on function public.career_event_dismissal_closes_pay_approval() from public, anon, authenticated;
drop trigger if exists employee_career_events_dismissal_closes_pay_approval on public.employee_career_events;
-- (Not "update of dismissed_at": a column-specific trigger would make the column depend on it, and an earlier owner rollback file drops that column.)
create trigger employee_career_events_dismissal_closes_pay_approval after update on public.employee_career_events
  for each row execute function public.career_event_dismissal_closes_pay_approval();

-- Complete successor of record_employment_change (previous and only earlier definition: 20270115000100_people_hr_phase1.sql). Kept: the
-- signature, the lock, every permission and every validation, and a job-title-only change exactly as before. CHANGED (marked HR Batch 1):
-- a change that moves pay needs a reason, is saved not applied with a waiting approval, and answers 'awaiting_approval'; Finance's pay
-- change is saved the same way (it used to be written at once with no change row). With the forward-recovery switch off, every line
-- behaves as the earlier definition did.
create or replace function record_employment_change(
  p_employee_id uuid, p_effective_date date, p_job_title text, p_basic numeric, p_other numeric, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  emp employees%rowtype;
  cur compensation_details%rowtype;
  v_hr boolean;
  v_finance boolean;
  v_title text := nullif(btrim(coalesce(p_job_title, '')), '');
  v_today date;
  v_cur_other numeric := 0;
  v_base_allow jsonb;
  v_new_allow jsonb;
  v_title_changed boolean;
  v_pay_changed boolean;
  v_event_id uuid;
  v_due boolean;
  v_currency text;
  v_new_basic numeric;
  v_new_other numeric;
  v_reason text := nullif(btrim(coalesce(p_note, '')), '');
  v_two_person boolean;
  v_approval uuid;
  v_names text[];
begin
  if auth.uid() is null then raise exception 'Sign in to change job or pay.' using errcode = '42501'; end if;
  emp := _hr_lock_employee(p_employee_id);   -- lock 1 (the same first lock as the daily job and the cancellation): serialises every change to this employee
  v_hr := emp.id is not null and has_role('hr_admin', emp.company_id);
  v_finance := emp.id is not null and has_role('finance', emp.company_id);
  if not (v_hr or v_finance) then raise exception 'You are not allowed to change this employee''s job or pay.' using errcode = '42501'; end if;
  if emp.deleted_at is not null or emp.employment_status = 'terminated' then raise exception 'This employee has left or was removed, so their job and pay cannot be changed.' using errcode = '22023'; end if;
  if p_effective_date is null then raise exception 'Enter the date the change takes effect.' using errcode = '22023'; end if;
  if p_effective_date < emp.hire_date then raise exception 'The change cannot take effect before the hire date (%).', emp.hire_date using errcode = '22023'; end if;
  if p_basic is not null and not (p_basic > 0) then raise exception 'Basic salary must be more than zero.' using errcode = '22023'; end if;
  if p_other is not null and p_other < 0 then raise exception 'Others cannot be negative.' using errcode = '22023'; end if;

  v_today := hr_business_today(emp.country_code);
  select * into cur from compensation_details where employee_id = emp.id and is_current order by effective_from desc, created_at desc limit 1;
  if found and jsonb_typeof(cur.allowances -> 'other') = 'number' then v_cur_other := (cur.allowances ->> 'other')::numeric; end if;
  v_base_allow := coalesce(cur.allowances, '{}'::jsonb);

  v_title_changed := v_title is not null and v_title is distinct from btrim(coalesce(emp.job_title, ''));
  v_pay_changed := (p_basic is not null and (cur.id is null or p_basic <> cur.base_salary)) or (p_other is not null and p_other <> v_cur_other);
  if not v_title_changed and not v_pay_changed then raise exception 'Nothing changed. Enter a new job title and/or new pay.' using errcode = '22023'; end if;
  if v_pay_changed and cur.id is null and p_basic is null then raise exception 'Enter the basic salary: there is no salary on record yet.' using errcode = '22023'; end if;
  if v_pay_changed and cur.id is not null and p_effective_date < cur.effective_from then raise exception 'The new pay cannot take effect before the current pay did (%).', cur.effective_from using errcode = '22023'; end if;

  v_due := p_effective_date <= v_today;
  v_new_basic := coalesce(p_basic, cur.base_salary);
  v_new_other := coalesce(p_other, v_cur_other);
  -- Only "Others" is edited here. Every other allowance on the current pay version (housing, transport, whatever HR or Finance recorded) is carried over exactly; a blank "Others" leaves it alone.
  v_new_allow := case when p_other is null then v_base_allow
                      when p_other > 0 then v_base_allow || jsonb_build_object('other', p_other)
                      else v_base_allow - 'other' end;
  v_currency := coalesce(cur.currency, (select default_currency from companies where id = emp.company_id));

  -- HR Batch 1 round 2: a pay change needs a second person. Decided before anything is written. The FIRST salary of an employee with no
  -- pay record at all (cur.id is null) is set-up at hiring, not a change, and is recorded by one person as before.
  v_two_person := v_pay_changed and cur.id is not null and hr_personal_adjustment_rules_on();
  if v_two_person then
    if hr_user_owns_employee_record(auth.uid(), emp.id) then
      raise exception 'You cannot record, schedule or cancel a job or pay change on your own record. Another authorised person must do it. You can ask for a correction from your own record.' using errcode = '42501';
    end if;
    if v_reason is null or char_length(v_reason) < 5 then
      raise exception 'Enter the reason for the pay change (at least 5 characters). The person who approves it reads it.' using errcode = '22023';
    end if;
    if char_length(v_reason) > 500 then raise exception 'Keep the reason under 500 characters.' using errcode = '22023'; end if;
    if exists (select 1 from pay_change_approvals a where a.employee_id = emp.id and a.kind = 'change' and a.status = 'waiting') then
      raise exception 'A pay change for this employee is already waiting for a second person''s approval. It must be approved, declined or withdrawn before another is prepared.' using errcode = '22023';
    end if;
  end if;

  if not v_hr then
    -- Finance: pay only, dated today or earlier.
    if v_title_changed then raise exception 'Only an HR Admin can change the job title.' using errcode = '42501'; end if;
    if not v_due then raise exception 'Only an HR Admin can schedule a pay change for a later date.' using errcode = '42501'; end if;
    if not v_two_person then   -- the switch is off: as before, in force at once with no change row
      perform _hr_set_current_pay(emp.id, p_effective_date, v_new_basic, v_new_allow, v_currency, auth.uid());
      return jsonb_build_object('status', 'applied', 'title_changed', false, 'pay_changed', true, 'event_id', null, 'business_date', v_today);
    end if;
  end if;

  insert into employee_career_events (employee_id, event_type, effective_date, previous_job_title, new_job_title, previous_base_salary, new_base_salary, previous_allowances, new_allowances, currency, note, created_by, applied_at, base_compensation_id)
  values (emp.id,
          case when v_title_changed and v_pay_changed then 'promotion' when v_title_changed then 'title_change' else 'salary_change' end,
          p_effective_date, emp.job_title, case when v_title_changed then v_title end,
          cur.base_salary, case when v_pay_changed then v_new_basic end,
          cur.allowances, case when v_pay_changed then v_new_allow end,
          v_currency, v_reason, auth.uid(), null, case when v_pay_changed then cur.id end)
  returning id into v_event_id;

  if v_two_person then
    insert into pay_change_approvals (company_id, employee_id, kind, career_event_id, compensation_id, new_job_title, current_effective_from, current_base_salary, current_allowances,
                                      proposed_effective_date, proposed_base_salary, proposed_allowances, currency, reason, prepared_by)
    values (emp.company_id, emp.id, 'change', v_event_id, cur.id, case when v_title_changed then v_title end, cur.effective_from, cur.base_salary, cur.allowances,
            p_effective_date, v_new_basic, v_new_allow, v_currency, v_reason, auth.uid())
    returning id into v_approval;
    -- Held for review from the start (the existing state for a saved change that must not be applied as it stands), with the reason.
    update employee_career_events
       set conflict_at = now(), conflict_reason = 'Waiting for a second authorised person to approve this pay change. Nothing changes until then.'
     where id = v_event_id;
    v_names := _pay_change_approver_names(emp.id, auth.uid(), v_title_changed);
    return jsonb_build_object('status', 'awaiting_approval', 'title_changed', v_title_changed, 'pay_changed', true, 'event_id', v_event_id, 'approval_id', v_approval,
                              'business_date', v_today, 'approvers', to_jsonb(v_names), 'resolvers', to_jsonb(_pay_change_resolver_names()));
  end if;

  if v_due and _hr_apply_career_event(v_event_id) <> 'applied' then
    raise exception 'The change could not be put in force because pay changed while it was being saved. Nothing was saved; try again.' using errcode = '40001';
  end if;
  return jsonb_build_object('status', case when v_due then 'applied' else 'scheduled' end, 'title_changed', v_title_changed, 'pay_changed', v_pay_changed, 'event_id', v_event_id, 'business_date', v_today);
end;
$$;
revoke all on function record_employment_change(uuid, date, text, numeric, numeric, text) from public, anon;
grant execute on function record_employment_change(uuid, date, text, numeric, numeric, text) to authenticated;

-- Internal: the whole of the earlier correct_pay_record (latest definition: 20270120000100_compensation_active_session.sql) after its sign-in,
-- permission and replay checks: every rule, the impact and, when p_apply, the one write and its permanent correction row. With p_apply
-- false it checks and reports and writes nothing (that is the preparation). p_actor is the person recorded as having made the
-- correction: the preparer.
create or replace function public._hr_correct_pay(
  p_compensation_id uuid, p_effective_from date, p_basic numeric, p_allowances jsonb, p_reason text, p_request_key text, p_actor uuid, p_apply boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_employee uuid;
  emp employees%rowtype;
  rec compensation_details%rowtype;
  prev compensation_details%rowtype;
  nxt compensation_details%rowtype;
  v_today date;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_date date;
  v_basic numeric;
  v_allow jsonb;
  v_amount_changed boolean;
  v_date_changed boolean;
  v_key text;
  v_val jsonb;
  v_from date;
  v_to date;
  v_runs jsonb;
  v_settlement jsonb := null;
  v_pending jsonb;
  v_before jsonb;
  v_after jsonb := null;
  v_impact jsonb;
  v_pending_event employee_career_events%rowtype;
  v_correction uuid := null;
  v_denied constant text := 'You are not allowed to correct this pay record.';
begin
  select employee_id into v_employee from compensation_details where id = p_compensation_id;
  if v_employee is null then raise exception '%', v_denied using errcode = '42501'; end if;
  emp := _hr_lock_employee(v_employee);
  select * into rec from compensation_details where id = p_compensation_id and employee_id = emp.id for update;
  if not found then raise exception '%', v_denied using errcode = '42501'; end if;

  if emp.deleted_at is not null then raise exception 'This employee was removed, so their pay records cannot be corrected.' using errcode = '22023'; end if;
  if char_length(v_reason) < 5 then raise exception 'Enter the reason for the correction (at least 5 characters).' using errcode = '22023'; end if;
  if char_length(v_reason) > 500 then raise exception 'Keep the reason under 500 characters.' using errcode = '22023'; end if;

  -- Rule 4: the new figures.
  v_date := coalesce(p_effective_from, rec.effective_from);
  v_basic := round(coalesce(p_basic, rec.base_salary), 2);
  v_allow := coalesce(p_allowances, rec.allowances);
  if not (v_basic > 0) then raise exception 'Basic salary must be more than zero.' using errcode = '22023'; end if;
  if v_basic >= 1000000000000 then raise exception 'That basic salary is too large.' using errcode = '22023'; end if;
  if jsonb_typeof(v_allow) <> 'object' then raise exception 'The allowances are not valid. Reload the page and try again.' using errcode = '22023'; end if;
  for v_key, v_val in select * from jsonb_each(v_allow) loop
    if v_key <> 'other' and not (rec.allowances ? v_key) then raise exception 'This pay record has no allowance called "%".', left(v_key, 40) using errcode = '22023'; end if;
    if jsonb_typeof(v_val) <> 'number' or (v_val #>> '{}')::numeric < 0 then raise exception 'Allowances must be numbers of zero or more.' using errcode = '22023'; end if;
    if (v_val #>> '{}')::numeric >= 1000000000000 then raise exception 'That allowance is too large.' using errcode = '22023'; end if;
  end loop;
  v_date_changed := v_date is distinct from rec.effective_from;
  v_amount_changed := v_basic is distinct from rec.base_salary or v_allow is distinct from rec.allowances;
  if not v_date_changed and not v_amount_changed then raise exception 'Nothing changed. Enter a new effective date and/or new pay.' using errcode = '22023'; end if;

  v_today := hr_business_today(emp.country_code);

  -- Rules 1 and 2: the date.
  select * into prev from compensation_details
    where employee_id = emp.id and id <> rec.id and (effective_from, created_at) < (rec.effective_from, rec.created_at)
    order by effective_from desc, created_at desc limit 1;
  select * into nxt from compensation_details
    where employee_id = emp.id and id <> rec.id and (effective_from, created_at) > (rec.effective_from, rec.created_at)
    order by effective_from asc, created_at asc limit 1;
  if v_date_changed then
    if v_date < emp.hire_date then raise exception 'The pay record cannot start before the hire date (%).', emp.hire_date using errcode = '22023'; end if;
    if v_date > v_today then raise exception 'The effective date cannot be later than today (%). To schedule a future pay change, use Update pay.', v_today using errcode = '22023'; end if;
    if prev.id is not null and v_date = prev.effective_from then raise exception 'Another pay record already starts on %. Two pay records cannot start on the same day.', prev.effective_from using errcode = '22023'; end if;
    if nxt.id is not null and v_date = nxt.effective_from then raise exception 'Another pay record already starts on %. Two pay records cannot start on the same day.', nxt.effective_from using errcode = '22023'; end if;
    if prev.id is not null and v_date < prev.effective_from then raise exception 'That date is before the pay record that starts on %, which would put the records out of order. Pick a date after %, or correct that record first.', prev.effective_from, prev.effective_from using errcode = '22023'; end if;
    if nxt.id is not null and v_date > nxt.effective_from then raise exception 'That date is after the next pay record, which starts on %, and would put the records out of order. Pick a date before %, or correct that record first.', nxt.effective_from, nxt.effective_from using errcode = '22023'; end if;
    if rec.effective_to is not null and v_date > rec.effective_to then raise exception 'That date is after the end date of this pay record (%).', rec.effective_to using errcode = '22023'; end if;
  end if;

  -- Rule 3: pending pay changes.
  for v_pending_event in
    select * from employee_career_events
    where employee_id = emp.id and applied_at is null and dismissed_at is null and new_base_salary is not null and conflict_at is null
    order by effective_date
  loop
    if v_amount_changed and v_pending_event.base_compensation_id = rec.id then
      raise exception 'A pay change for % is already scheduled from this pay record''s current figures. Cancel that scheduled change first, correct this record, then record the change again.', v_pending_event.effective_date using errcode = '22023';
    end if;
    if v_date_changed and v_pending_event.effective_date <= v_date then
      raise exception 'A pay change is scheduled for %. The corrected date must be before it. Cancel that scheduled change first, or pick an earlier date.', v_pending_event.effective_date using errcode = '22023';
    end if;
  end loop;

  -- Impact: this record's period before and after (from its own date to the day before the next record's date; open-ended for the latest record).
  v_from := least(rec.effective_from, v_date);
  v_to := case when nxt.id is null then null else nxt.effective_from - 1 end;
  select coalesce(jsonb_agg(jsonb_build_object('run_id', r.id, 'period_month', r.period_month, 'period_year', r.period_year, 'status', r.status, 'sent_at', r.sent_at) order by r.period_year, r.period_month), '[]'::jsonb)
    into v_runs
    from payroll_export_runs r
    where r.company_id = emp.company_id and r.status = 'approved'
      and (make_date(r.period_year, r.period_month, 1) + interval '1 month' - interval '1 day')::date >= v_from
      and make_date(r.period_year, r.period_month, 1) <= coalesce(v_to, 'infinity'::date)
      and exists (select 1 from payroll_export_lines l where l.run_id = r.id and l.employee_id = emp.id and l.component_code in ('basic_salary', 'other_allowance'));
  if emp.employment_status = 'terminated' and emp.termination_date is not null
     and (rec.is_current or (emp.termination_date >= v_from and emp.termination_date <= coalesce(v_to, 'infinity'::date))) then
    v_settlement := jsonb_build_object('termination_date', emp.termination_date, 'reads_current_pay', rec.is_current,
                                       'statutory_rate_recorded', exists (select 1 from termination_settlement_inputs t where t.employee_id = emp.id));
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('event_id', e.id, 'effective_date', e.effective_date, 'held', e.conflict_at is not null) order by e.effective_date), '[]'::jsonb)
    into v_pending
    from employee_career_events e
    where e.employee_id = emp.id and e.applied_at is null and e.dismissed_at is null and e.new_base_salary is not null;

  v_before := _hr_pay_in_force(emp.id, v_today);
  if p_apply then
    update compensation_details set effective_from = v_date, base_salary = v_basic, allowances = v_allow where id = rec.id;   -- the only row changed; the audit trigger records old and new
    v_after := _hr_pay_in_force(emp.id, v_today);
  end if;

  v_impact := jsonb_build_object('payroll_runs', v_runs, 'final_settlement', v_settlement, 'pending_changes', v_pending, 'in_force_today_before', v_before, 'in_force_today_after', v_after);
  if p_apply then
    insert into compensation_corrections (company_id, employee_id, compensation_id, request_key, previous_effective_from, previous_base_salary, previous_allowances,
                                          new_effective_from, new_base_salary, new_allowances, currency, reason, corrected_by, impact)
    values (emp.company_id, emp.id, rec.id, p_request_key, rec.effective_from, rec.base_salary, rec.allowances, v_date, v_basic, v_allow, rec.currency, v_reason, p_actor, v_impact)
    returning id into v_correction;
  end if;

  return jsonb_build_object('status', case when p_apply then 'applied' else 'checked' end, 'correction_id', v_correction, 'compensation_id', rec.id, 'employee_id', emp.id,
                            'company_id', emp.company_id, 'currency', rec.currency,
                            'previous', jsonb_build_object('effective_from', rec.effective_from, 'base_salary', rec.base_salary, 'allowances', rec.allowances),
                            'new', jsonb_build_object('effective_from', v_date, 'base_salary', v_basic, 'allowances', v_allow),
                            'impact', v_impact);
end;
$$;
revoke all on function public._hr_correct_pay(uuid, date, numeric, jsonb, text, text, uuid, boolean) from public, anon, authenticated;

-- Complete successor of correct_pay_record (latest earlier definition: 20270120000100_compensation_active_session.sql). Kept: the signature,
-- the sign-in, active-account, permission and replay checks in the same order, and (through _hr_correct_pay) every rule and the impact.
-- CHANGED (HR Batch 1 round 2): the correction is checked and kept as a proposal that a second authorised person approves; the pay record
-- and the permanent correction row are written at approval, never here. A repeat with the same request key answers what that request
-- became and writes nothing. With the forward-recovery switch off it applies at once as before.
create or replace function correct_pay_record(
  p_compensation_id uuid,
  p_effective_from date,      -- the corrected date; null = leave the date as it is
  p_basic numeric,            -- the corrected basic salary; null = leave it
  p_allowances jsonb,         -- the corrected allowances as a whole object; null = leave them
  p_reason text,
  p_request_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_employee uuid;
  emp employees%rowtype;
  rec compensation_details%rowtype;
  v_existing compensation_corrections%rowtype;
  a pay_change_approvals%rowtype;
  v jsonb;
  v_approval uuid;
  v_denied constant text := 'You are not allowed to correct this pay record.';
begin
  if auth.uid() is null then raise exception 'Sign in to correct a pay record.' using errcode = '42501'; end if;
  if not public.pay_session_active() then raise exception 'This account is not active, so it cannot change pay records.' using errcode = '42501'; end if;   -- stability fix: decided before ANY read, so a replay (same request key) by a deactivated session is refused too

  select employee_id into v_employee from compensation_details where id = p_compensation_id;   -- an unlocked read, only to know whose lock to take first
  if v_employee is null then raise exception '%', v_denied using errcode = '42501'; end if;
  emp := _hr_lock_employee(v_employee);                                                          -- lock 1: the employee (the same first lock as the save, the daily job and the cancellation)
  if emp.id is null or not (has_role('hr_admin', emp.company_id) or has_role('finance', emp.company_id)) then raise exception '%', v_denied using errcode = '42501'; end if;
  select * into rec from compensation_details where id = p_compensation_id and employee_id = emp.id for update;   -- lock 2: the pay record; read only now, under both locks
  if not found then raise exception '%', v_denied using errcode = '42501'; end if;
  -- HR Batch 1: your own pay record, whatever roles you hold. (The row trigger said this at the write; a proposal writes no pay row, so it is said here.)
  if hr_personal_adjustment_rules_on() and hr_user_owns_employee_record(auth.uid(), emp.id) then
    raise exception 'You cannot change your own pay, allowances or bank details. Another authorised person must make the change. You can ask for a correction from your own record.' using errcode = '42501';
  end if;

  -- A retry (the same request key) returns what was stored the first time and writes nothing. Decided before any rule below, because those rules look at the data AFTER the first save.
  if p_request_key is null or char_length(p_request_key) not between 8 and 100 then raise exception 'Reload the page and try again.' using errcode = '22023'; end if;
  select * into v_existing from compensation_corrections where employee_id = emp.id and request_key = p_request_key;
  if found then
    if v_existing.compensation_id <> rec.id then raise exception 'This request was already used for a different pay record. Reload the page and try again.' using errcode = '22023'; end if;
    return jsonb_build_object('status', 'already_applied', 'correction_id', v_existing.id, 'compensation_id', rec.id, 'employee_id', emp.id,
                              'previous', jsonb_build_object('effective_from', v_existing.previous_effective_from, 'base_salary', v_existing.previous_base_salary, 'allowances', v_existing.previous_allowances),
                              'new', jsonb_build_object('effective_from', v_existing.new_effective_from, 'base_salary', v_existing.new_base_salary, 'allowances', v_existing.new_allowances),
                              'impact', v_existing.impact);
  end if;
  select * into a from pay_change_approvals where employee_id = emp.id and kind = 'correction' and request_key = p_request_key;
  if found then
    if a.compensation_id <> rec.id then raise exception 'This request was already used for a different pay record. Reload the page and try again.' using errcode = '22023'; end if;
    return jsonb_build_object('status', case a.status when 'waiting' then 'awaiting_approval' else 'already_' || a.status end, 'approval_id', a.id, 'correction_id', a.applied_correction_id,
                              'compensation_id', rec.id, 'employee_id', emp.id,
                              'previous', jsonb_build_object('effective_from', a.current_effective_from, 'base_salary', a.current_base_salary, 'allowances', a.current_allowances),
                              'new', jsonb_build_object('effective_from', a.proposed_effective_date, 'base_salary', a.proposed_base_salary, 'allowances', a.proposed_allowances),
                              'impact', coalesce(a.impact, '{}'::jsonb), 'approvers', to_jsonb(_pay_change_approver_names(emp.id, a.prepared_by, false)), 'resolvers', to_jsonb(_pay_change_resolver_names()));
  end if;

  if not hr_personal_adjustment_rules_on() then   -- the switch is off: applied at once by the one person, as before
    return _hr_correct_pay(p_compensation_id, p_effective_from, p_basic, p_allowances, p_reason, p_request_key, auth.uid(), true) - 'company_id' - 'currency';
  end if;

  v := _hr_correct_pay(p_compensation_id, p_effective_from, p_basic, p_allowances, p_reason, p_request_key, auth.uid(), false);   -- every rule; writes nothing
  if exists (select 1 from pay_change_approvals x where x.compensation_id = rec.id and x.kind = 'correction' and x.status = 'waiting') then
    raise exception 'A correction to this pay record is already waiting for a second person''s approval. It must be approved, declined or withdrawn before another is prepared.' using errcode = '22023';
  end if;
  insert into pay_change_approvals (company_id, employee_id, kind, compensation_id, request_key, current_effective_from, current_base_salary, current_allowances,
                                    proposed_effective_date, proposed_base_salary, proposed_allowances, currency, reason, prepared_by, impact)
  values (emp.company_id, emp.id, 'correction', rec.id, p_request_key, rec.effective_from, rec.base_salary, rec.allowances,
          (v -> 'new' ->> 'effective_from')::date, (v -> 'new' ->> 'base_salary')::numeric, v -> 'new' -> 'allowances', rec.currency, btrim(p_reason), auth.uid(), v -> 'impact')
  returning id into v_approval;
  return jsonb_build_object('status', 'awaiting_approval', 'approval_id', v_approval, 'correction_id', null, 'compensation_id', rec.id, 'employee_id', emp.id,
                            'previous', v -> 'previous', 'new', v -> 'new', 'impact', v -> 'impact',
                            'approvers', to_jsonb(_pay_change_approver_names(emp.id, auth.uid(), false)), 'resolvers', to_jsonb(_pay_change_resolver_names()));
end;
$$;
revoke all on function correct_pay_record(uuid, date, numeric, jsonb, text, text) from public, anon;
grant execute on function correct_pay_record(uuid, date, numeric, jsonb, text, text) to authenticated;

-- Internal: one approval as the screens show it, for one viewer. Callers decide who may see it.
create or replace function public._pay_change_view(p_approval_id uuid, p_viewer uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  a pay_change_approvals%rowtype;
  emp employees%rowtype;
  cur compensation_details%rowtype;
  v_company text;
  v_names text[];
  v_resolvers text[];
  v_preparer text;
  v_decider text;
  v_stale boolean := false;
  v_runs jsonb;
  v_next text;
  v_part text;
  v_from date;
begin
  select * into a from pay_change_approvals where id = p_approval_id;
  if not found then return null; end if;
  select * into emp from employees where id = a.employee_id;
  select c.legal_name into v_company from companies c where c.id = emp.company_id;
  select coalesce(nullif(btrim(pr.full_name), ''), 'an authorised person') into v_preparer from profiles pr where pr.id = a.prepared_by;
  select coalesce(nullif(btrim(pr.full_name), ''), 'an authorised person') into v_decider from profiles pr where pr.id = a.decided_by;
  v_names := _pay_change_approver_names(a.employee_id, a.prepared_by, a.new_job_title is not null);
  v_resolvers := _pay_change_resolver_names();
  if a.status = 'waiting' then
    if a.kind = 'change' then
      select * into cur from compensation_details where employee_id = a.employee_id and is_current order by effective_from desc, created_at desc limit 1;
    else
      select * into cur from compensation_details where id = a.compensation_id;
    end if;
    v_stale := cur.id is distinct from a.compensation_id or cur.base_salary is distinct from a.current_base_salary
            or cur.allowances is distinct from a.current_allowances or cur.effective_from is distinct from a.current_effective_from;
  end if;
  -- Approved payroll runs that cover the period this change reaches: shown, never changed.
  v_from := least(coalesce(a.current_effective_from, a.proposed_effective_date), a.proposed_effective_date);
  if a.kind = 'change' then v_from := a.proposed_effective_date; end if;
  select coalesce(jsonb_agg(jsonb_build_object('run_id', r.id, 'period_month', r.period_month, 'period_year', r.period_year, 'sent_at', r.sent_at) order by r.period_year, r.period_month), '[]'::jsonb)
    into v_runs
    from payroll_export_runs r
   where r.company_id = emp.company_id and r.status = 'approved'
     and (make_date(r.period_year, r.period_month, 1) + interval '1 month' - interval '1 day')::date >= v_from
     and exists (select 1 from payroll_export_lines l where l.run_id = r.id and l.employee_id = emp.id);
  v_part := case
    when a.status = 'waiting' and _pay_change_can_approve(p_viewer, a.employee_id, a.prepared_by, a.new_job_title is not null) then 'approve'
    when a.status = 'waiting' and a.prepared_by = p_viewer then 'prepared'
    else 'view' end;
  v_next := case
    when a.status = 'waiting' and v_stale then 'Pay for this employee changed after this was prepared, so it can no longer be approved as it stands. ' || v_preparer || ' withdraws it and prepares it again.'
    when a.status = 'waiting' and cardinality(v_names) > 0 then 'Waiting for a second authorised person to approve: ' || array_to_string(v_names, ', ') || '. Nothing changes until then.'
    when a.status = 'waiting' then 'Nobody else can approve this for ' || coalesce(v_company, 'this company') || ' yet: no second '
         || case when a.new_job_title is not null then 'HR Admin (a change that also moves the job title needs one)' else 'HR Admin or Finance holder' end || ' exists apart from the person who prepared it and the employee. '
         || case when cardinality(v_resolvers) > 0 then 'A System Administrator (' || array_to_string(v_resolvers, ', ') || ')' else 'A System Administrator' end
         || ' can give the ' || case when a.new_job_title is not null then 'HR Admin' else 'HR Admin or Finance' end
         || ' role for this company to a named alternate in People & Access, HR roles. Nothing changes until then.'
    when a.status = 'approved' then 'Approved by ' || v_decider || '. It takes effect on ' || to_char(a.proposed_effective_date, 'DD Mon YYYY') || ' and is applied automatically that day.'
    when a.status = 'applied' and a.kind = 'correction' then 'Approved by ' || v_decider || '. The pay record was corrected.'
    when a.status = 'applied' then 'Approved by ' || v_decider || '. In force from ' || to_char(a.proposed_effective_date, 'DD Mon YYYY') || '.'
    when a.status = 'declined' then 'Declined by ' || v_decider || coalesce(': ' || a.decision_note, '.') || ' Nothing was changed.'
    else 'Withdrawn before it took effect. Nothing was changed.' end;
  return jsonb_build_object(
    'id', a.id, 'employee_id', a.employee_id, 'employee_name', btrim(emp.first_name || ' ' || emp.last_name), 'company_id', emp.company_id, 'company_name', v_company,
    'kind', a.kind, 'career_event_id', a.career_event_id, 'compensation_id', a.compensation_id, 'new_job_title', a.new_job_title, 'currency', a.currency,
    'current_effective_from', a.current_effective_from, 'current_base_salary', a.current_base_salary, 'current_allowances', a.current_allowances,
    'proposed_effective_date', a.proposed_effective_date, 'proposed_base_salary', a.proposed_base_salary, 'proposed_allowances', a.proposed_allowances,
    'basic_difference', case when a.current_base_salary is not null then a.proposed_base_salary - a.current_base_salary end,
    'allowance_difference', case when a.current_allowances is not null then _pay_allowance_total(a.proposed_allowances) - _pay_allowance_total(a.current_allowances) end,
    'reason', a.reason, 'status', a.status, 'stale', v_stale,
    'prepared_by_name', v_preparer, 'prepared_at', a.prepared_at,
    'decided_by_name', case when a.decided_by is not null then v_decider end, 'decided_at', a.decided_at, 'decision_note', a.decision_note,
    'applied_at', a.applied_at, 'applied_compensation_id', a.applied_compensation_id, 'applied_correction_id', a.applied_correction_id,
    'approvers', to_jsonb(v_names), 'resolvers', to_jsonb(v_resolvers), 'approved_payroll_runs', v_runs,
    'my_part', v_part, 'next_step', v_next);
end;
$$;
revoke all on function public._pay_change_view(uuid, uuid) from public, anon, authenticated;

-- What the signed-in person may see. With an employee: that employee's pay changes and corrections, newest first (the Employment and
-- Compensation tabs). Without: every one still open in the companies where the person holds HR Admin or Finance (Approvals). Never a
-- change that concerns the person's own pay.
create or replace function public.list_pay_change_approvals(p_employee_id uuid default null)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_out jsonb := '[]'::jsonb;
  r record;
begin
  if auth.uid() is null or not pay_session_active() then raise exception 'Sign in to see pay changes waiting for approval.' using errcode = '42501'; end if;
  for r in
    select a.id from pay_change_approvals a join employees e on e.id = a.employee_id
     where (has_role('hr_admin', e.company_id) or has_role('finance', e.company_id))
       and e.user_id is distinct from auth.uid()
       and ((p_employee_id is not null and a.employee_id = p_employee_id) or (p_employee_id is null and a.status in ('waiting', 'approved')))
     order by (a.status in ('waiting', 'approved')) desc, a.prepared_at desc
     limit case when p_employee_id is null then 200 else 50 end
  loop
    v_out := v_out || _pay_change_view(r.id, auth.uid());
  end loop;
  return v_out;
end;
$$;
revoke all on function public.list_pay_change_approvals(uuid) from public, anon;
grant execute on function public.list_pay_change_approvals(uuid) to authenticated;

-- THE SECOND PERSON decides. Who may is read now, under the employee's lock: the roles held at this moment, never a list kept from
-- earlier. Approving re-reads the pay the change was prepared from; if it moved, nothing is approved. A change dated today or earlier is
-- put in force in the same transaction; a later one stays scheduled and the daily job applies it on its date.
create or replace function public.decide_pay_change(p_approval_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  a pay_change_approvals%rowtype;
  emp employees%rowtype;
  cur compensation_details%rowtype;
  ev employee_career_events%rowtype;
  v_employee uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_outcome text;
  v jsonb;
  v_denied constant text := 'You are not allowed to decide this pay change.';
  v_moved constant text := 'Pay for this employee changed after this was prepared, so it was not approved. Nothing was changed. The person who prepared it withdraws it and prepares it again.';
begin
  if auth.uid() is null then raise exception 'Sign in to decide a pay change.' using errcode = '42501'; end if;
  if not pay_session_active() then raise exception 'This account is not active, so it cannot change pay records.' using errcode = '42501'; end if;
  if not hr_personal_adjustment_rules_on() then raise exception 'Two-person approval of pay changes is switched off, so there is nothing to decide here.' using errcode = '22023'; end if;
  if p_decision is null or p_decision not in ('approved', 'declined') then raise exception 'Choose approve or decline.' using errcode = '22023'; end if;
  select employee_id into v_employee from pay_change_approvals where id = p_approval_id;   -- an unlocked read, only to know whose lock to take first
  if v_employee is null then raise exception '%', v_denied using errcode = '42501'; end if;
  emp := _hr_lock_employee(v_employee);                                                     -- lock 1: the employee, as on every pay path
  if emp.id is null or not (has_role('hr_admin', emp.company_id) or has_role('finance', emp.company_id)) then raise exception '%', v_denied using errcode = '42501'; end if;
  select * into a from pay_change_approvals where id = p_approval_id for update;
  if not found then raise exception '%', v_denied using errcode = '42501'; end if;
  if hr_user_owns_employee_record(auth.uid(), a.employee_id) then
    raise exception 'This change is to your own pay, so you cannot decide it. Another authorised person must.' using errcode = '42501';
  end if;
  if a.prepared_by = auth.uid() then
    raise exception 'You prepared this pay change, so you cannot approve or decline it. A second authorised person must. You can withdraw it.' using errcode = '42501';
  end if;
  if a.new_job_title is not null and not has_role('hr_admin', emp.company_id) then
    raise exception 'This change also moves the job title, which only an HR Admin can change, so an HR Admin of the company decides it.' using errcode = '42501';
  end if;
  if a.status <> 'waiting' then
    if a.decided_by = auth.uid() and ((p_decision = 'approved' and a.status in ('approved', 'applied')) or (p_decision = 'declined' and a.status = 'declined')) then
      return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'already_decided');   -- a second press changes nothing
    end if;
    raise exception 'This pay change is no longer waiting (it is %). Reload the page.', a.status using errcode = '22023';
  end if;
  if char_length(coalesce(v_note, '')) > 500 then raise exception 'Keep the note under 500 characters.' using errcode = '22023'; end if;

  if p_decision = 'declined' then
    if v_note is null or char_length(v_note) < 5 then raise exception 'Enter a short reason for declining (at least 5 characters).' using errcode = '22023'; end if;
    update pay_change_approvals set status = 'declined', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = a.id;
    if a.kind = 'change' then
      update employee_career_events set dismissed_at = now(), dismissed_by = auth.uid() where id = a.career_event_id and applied_at is null and dismissed_at is null;
    end if;
    return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'declined');
  end if;

  if emp.deleted_at is not null or (a.kind = 'change' and emp.employment_status = 'terminated') then
    raise exception 'This employee has left or was removed, so this pay change cannot be approved. Nothing was changed.' using errcode = '22023';
  end if;
  if a.kind = 'change' then
    select * into ev from employee_career_events where id = a.career_event_id for update;   -- lock 2: the change
    if not found or ev.applied_at is not null or ev.dismissed_at is not null then
      raise exception 'This change was cancelled or is already in force, so it cannot be approved. Reload the page.' using errcode = '22023';
    end if;
    if ev.new_base_salary is distinct from a.proposed_base_salary or ev.new_allowances is distinct from a.proposed_allowances or ev.effective_date is distinct from a.proposed_effective_date then
      raise exception 'The saved change no longer matches what was prepared for approval. Nothing was changed. It must be withdrawn and prepared again.' using errcode = '22023';
    end if;
    select * into cur from compensation_details where employee_id = a.employee_id and is_current order by effective_from desc, created_at desc limit 1;
  else
    select * into cur from compensation_details where id = a.compensation_id for update;
  end if;
  if cur.id is distinct from a.compensation_id or cur.base_salary is distinct from a.current_base_salary
     or cur.allowances is distinct from a.current_allowances or cur.effective_from is distinct from a.current_effective_from then
    raise exception '%', v_moved using errcode = '22023';
  end if;

  update pay_change_approvals set status = 'approved', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = a.id;
  if a.kind = 'change' then
    if a.proposed_effective_date <= hr_business_today(emp.country_code) then
      v_outcome := _hr_apply_career_event(a.career_event_id);
      if v_outcome <> 'applied' then
        raise exception 'The change could not be put in force (%). Nothing was changed; reload the page and try again.',
          case v_outcome when 'left' then 'the employee has left' when 'conflict' then 'pay changed while it was being approved' else 'it was already handled' end using errcode = '40001';
      end if;
      return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'approved_in_force');
    end if;
    -- The hold "waiting for a second person" is released; the change is now an ordinary scheduled change. One held for another reason stays held.
    update employee_career_events set conflict_at = null, conflict_reason = null
     where id = a.career_event_id and conflict_reason like 'Waiting for a second authorised person%';
    return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'approved_scheduled');
  end if;

  perform set_config('hrb1.pay_change_approval', a.id::text, true);
  v := _hr_correct_pay(a.compensation_id, a.proposed_effective_date, a.proposed_base_salary, a.proposed_allowances, a.reason, a.request_key, a.prepared_by, true);
  perform set_config('hrb1.pay_change_approval', '', true);
  update pay_change_approvals
     set status = 'applied', applied_at = now(), applied_compensation_id = a.compensation_id, applied_correction_id = (v ->> 'correction_id')::uuid, impact = v -> 'impact'
   where id = a.id;
  return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'approved_in_force');
end;
$$;
revoke all on function public.decide_pay_change(uuid, text, text) from public, anon;
grant execute on function public.decide_pay_change(uuid, text, text) to authenticated;

-- The preparer takes back a change nobody has decided yet. Nothing was in force, so nothing moves; the saved change is marked cancelled.
create or replace function public.withdraw_pay_change(p_approval_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  a pay_change_approvals%rowtype;
  v_employee uuid;
  v_denied constant text := 'You can only withdraw a pay change you prepared.';
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  if not pay_session_active() then raise exception 'This account is not active, so it cannot change pay records.' using errcode = '42501'; end if;
  select employee_id into v_employee from pay_change_approvals where id = p_approval_id;
  if v_employee is null then raise exception '%', v_denied using errcode = '42501'; end if;
  perform _hr_lock_employee(v_employee);
  select * into a from pay_change_approvals where id = p_approval_id for update;
  if not found or a.prepared_by <> auth.uid() then raise exception '%', v_denied using errcode = '42501'; end if;
  if a.status = 'withdrawn' then return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'already_withdrawn'); end if;
  if a.status <> 'waiting' then raise exception 'This pay change was already decided (it is %), so it cannot be withdrawn.', a.status using errcode = '22023'; end if;
  update pay_change_approvals set status = 'withdrawn', withdrawn_by = auth.uid(), withdrawn_at = now() where id = a.id;
  if a.kind = 'change' then
    update employee_career_events set dismissed_at = now(), dismissed_by = auth.uid() where id = a.career_event_id and applied_at is null and dismissed_at is null;
  end if;
  return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'withdrawn');
end;
$$;
revoke all on function public.withdraw_pay_change(uuid) from public, anon;
grant execute on function public.withdraw_pay_change(uuid) to authenticated;

-- Pay changes scheduled BEFORE this rule (saved, not applied, not cancelled, with no approval) are given a waiting approval naming the
-- person who scheduled them as the preparer, so a second person can approve or decline each one on the employee's record. Until then
-- the daily job holds it on its date instead of applying it. One with no recorded preparer gets none: an HR Admin cancels it and records
-- the change again. A repeat of this file adds nothing (the unique index on the change).
insert into public.pay_change_approvals (company_id, employee_id, kind, career_event_id, compensation_id, new_job_title, current_effective_from, current_base_salary, current_allowances,
                                         proposed_effective_date, proposed_base_salary, proposed_allowances, currency, reason, prepared_by, prepared_at)
select e.company_id, ev.employee_id, 'change', ev.id, ev.base_compensation_id, ev.new_job_title, c.effective_from, c.base_salary, c.allowances,
       ev.effective_date, ev.new_base_salary, coalesce(ev.new_allowances, '{}'::jsonb), ev.currency,
       case when char_length(btrim(coalesce(ev.note, ''))) between 5 and 500 then btrim(ev.note) else 'Scheduled before two-person approval of pay changes was introduced.' end,
       ev.created_by, ev.created_at
  from public.employee_career_events ev
  join public.employees e on e.id = ev.employee_id
  left join public.compensation_details c on c.id = ev.base_compensation_id
 where ev.applied_at is null and ev.dismissed_at is null and ev.new_base_salary is not null and ev.new_base_salary > 0 and ev.created_by is not null
   and ev.base_compensation_id is not null   -- a first salary (no pay record to change) is set-up, not a change
   and exists (select 1 from auth.users u where u.id = ev.created_by)
   and not exists (select 1 from public.pay_change_approvals a where a.career_event_id = ev.id)
on conflict do nothing;
update public.employee_career_events ev
   set conflict_at = now(), conflict_reason = 'Waiting for a second authorised person to approve this pay change. Nothing changes until then.'
 where ev.applied_at is null and ev.dismissed_at is null and ev.conflict_at is null
   and exists (select 1 from public.pay_change_approvals a where a.career_event_id = ev.id and a.status = 'waiting');

-- =====================================================================================================================================
-- 2. Roles: no self-grant, and the real grantor on every signed-in grant
-- =====================================================================================================================================
create or replace function public.user_roles_no_self_grant()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return new; end if;   -- owner SQL and the service key: the first administrator is created this way
  if tg_op = 'INSERT' then
    if new.user_id = auth.uid() and hr_personal_adjustment_rules_on() then
      raise exception 'You cannot give yourself a role or widen your own access. Another System Administrator must do it.' using errcode = '42501';
    end if;
    -- The grantor is the real actor, never a caller-supplied id: a blank is filled in, and someone else's id is refused.
    if new.granted_by is not null and new.granted_by <> auth.uid() then
      raise exception 'The person granting a role is recorded automatically and cannot be set to someone else.' using errcode = '42501';
    end if;
    new.granted_by := auth.uid();
    return new;
  end if;
  if new.user_id = auth.uid() and hr_personal_adjustment_rules_on() and (
       old.user_id is distinct from new.user_id
    or old.role is distinct from new.role
    or old.company_id is distinct from new.company_id
    or old.country_code is distinct from new.country_code
    or (old.revoked_at is not null and new.revoked_at is null)) then
    raise exception 'You cannot give yourself a role or widen your own access. Another System Administrator must do it.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.user_roles_no_self_grant() from public, anon, authenticated;
drop trigger if exists user_roles_no_self_grant on public.user_roles;
create trigger user_roles_no_self_grant before insert or update on public.user_roles
  for each row execute function public.user_roles_no_self_grant();

-- =====================================================================================================================================
-- 3. Reporting lines
-- =====================================================================================================================================
-- Complete successor of is_manager_of (previous and only earlier definition: 20260922000000_phase0_foundations.sql). Same answer on every
-- line without a circle. UNION (not UNION ALL) drops a row already seen, so a circle in the data ends the walk instead of running forever.
create or replace function is_manager_of(target_employee_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  with recursive chain as (
    select id, manager_id from employees where id = target_employee_id
    union
    select e.id, e.manager_id
    from employees e
    join chain c on e.id = c.manager_id
  )
  select exists (select 1 from chain where manager_id = current_employee_id());
$$;

create or replace function public.employees_reporting_line_guard()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_cursor uuid;
  v_seen uuid[] := '{}';
begin
  if tg_op = 'UPDATE' and new.manager_id is not distinct from old.manager_id then return new; end if;
  if not hr_personal_adjustment_rules_on() then return new; end if;
  if tg_op = 'UPDATE' and auth.uid() is not null and old.user_id = auth.uid() then
    raise exception 'You cannot change your own reporting manager. Another HR Admin must make the change.' using errcode = '42501';
  end if;
  if new.manager_id is null then return new; end if;
  if new.manager_id = new.id then
    raise exception 'A person cannot be their own manager.' using errcode = '23514';
  end if;
  -- One reporting-line change at a time, so two changes that would close a circle between them cannot both pass. Released at commit.
  perform pg_advisory_xact_lock(hashtext('employees:reporting_line'));
  v_cursor := new.manager_id;
  while v_cursor is not null loop
    if v_cursor = new.id then
      raise exception 'That would make a reporting circle: the chosen manager already reports, directly or not, to this person.' using errcode = '23514';
    end if;
    if v_cursor = any (v_seen) then
      raise exception 'The chosen manager''s own reporting line already contains a circle. HR must correct that line first.' using errcode = '23514';
    end if;
    v_seen := v_seen || v_cursor;
    select e.manager_id into v_cursor from employees e where e.id = v_cursor;
    if not found then v_cursor := null; end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.employees_reporting_line_guard() from public, anon, authenticated;
drop trigger if exists employees_reporting_line_guard on public.employees;
create trigger employees_reporting_line_guard before insert or update on public.employees
  for each row execute function public.employees_reporting_line_guard();

-- =====================================================================================================================================
-- 4. An HR or Finance person's own correction request
-- =====================================================================================================================================
-- One row per request. The requester writes what is recorded now, what it should be, the difference, the date it takes effect and why.
-- The row holds the CASE only: the reviewer reads this row and needs no access to the pay, leave or attendance tables.
-- status: waiting (with the current manager, or needing a reviewer: worked out live, never stored) -> approved | declined | withdrawn;
-- approved -> applied (a different authorised person made the correction with the normal tool and linked it).
create table if not exists public.personal_correction_requests (
  id                             uuid primary key default gen_random_uuid(),
  company_id                     uuid not null references public.companies(id),
  employee_id                    uuid not null references public.employees(id),
  requested_by                   uuid not null references auth.users(id),
  request_key                    text not null check (char_length(request_key) between 8 and 100),
  category                       text not null check (category in ('attendance', 'leave_balance', 'employment_detail', 'pay_input')),
  subject                        text not null check (char_length(btrim(subject)) between 3 and 200),
  current_value                  text not null check (char_length(btrim(current_value)) between 1 and 500),
  proposed_value                 text not null check (char_length(btrim(proposed_value)) between 1 and 500),
  difference                     text check (difference is null or char_length(difference) <= 200),
  effective_date                 date not null,
  reason                         text not null check (char_length(btrim(reason)) between 5 and 1000),
  status                         text not null default 'waiting' check (status in ('waiting', 'approved', 'declined', 'applied', 'withdrawn')),
  assigned_reviewer_employee_id  uuid references public.employees(id),
  reassigned_by                  uuid references auth.users(id),
  reassigned_at                  timestamptz,
  reassignment_note              text,
  decided_by                     uuid references auth.users(id),
  decided_at                     timestamptz,
  decision_note                  text,
  applied_by                     uuid references auth.users(id),
  applied_at                     timestamptz,
  applied_reference              text,
  withdrawn_at                   timestamptz,
  created_at                     timestamptz not null default now(),
  unique (employee_id, request_key),
  check (decided_by is null or decided_by <> requested_by),
  check (applied_by is null or applied_by <> requested_by),
  check (reassigned_by is null or reassigned_by <> requested_by),
  check (assigned_reviewer_employee_id is null or assigned_reviewer_employee_id <> employee_id)
);
create index if not exists idx_personal_correction_requests_employee on public.personal_correction_requests (employee_id, created_at desc);
create index if not exists idx_personal_correction_requests_open on public.personal_correction_requests (company_id, status) where status in ('waiting', 'approved');
-- ROUND 2: the link to the REAL change that carried the correction out (which record, and its id). It replaces the typed reference: a
-- note, or the manager's decision on the case, is not evidence that a correction was made. applied_reference is kept and is now written
-- by the database as a description of the linked record. One real change can close one request only.
alter table public.personal_correction_requests add column if not exists applied_change_kind text;
alter table public.personal_correction_requests add column if not exists applied_change_id uuid;
do $pcr_link$
begin
  if not exists (select 1 from pg_constraint where conname = 'personal_correction_requests_link_kind' and conrelid = 'public.personal_correction_requests'::regclass) then
    alter table public.personal_correction_requests add constraint personal_correction_requests_link_kind
      check (applied_change_kind is null or applied_change_kind in ('pay_change', 'balance_review', 'attendance_correction', 'job_change', 'employee_record_change'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'personal_correction_requests_applied_linked' and conrelid = 'public.personal_correction_requests'::regclass) then
    alter table public.personal_correction_requests add constraint personal_correction_requests_applied_linked
      check (status <> 'applied' or (applied_change_kind is not null and applied_change_id is not null));
  end if;
end
$pcr_link$;
create unique index if not exists personal_correction_requests_one_link on public.personal_correction_requests (applied_change_kind, applied_change_id) where applied_change_id is not null;

alter table public.personal_correction_requests enable row level security;
revoke all on public.personal_correction_requests from public, anon;
revoke insert, update, delete, truncate on public.personal_correction_requests from authenticated;
grant select on public.personal_correction_requests to authenticated;

drop trigger if exists audit_personal_correction_requests on public.personal_correction_requests;
create trigger audit_personal_correction_requests after insert or update on public.personal_correction_requests
  for each row execute function write_audit_log();

-- Is the signed-in account active? The same test as session_account_active() (20270119000200), kept as this file's own function so that
-- no object created here depends on an earlier migration's function that an older owner rollback file drops.
create or replace function public.pcr_session_active()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select auth.uid() is not null
     and exists (select 1 from profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated');
$$;
revoke all on function public.pcr_session_active() from public, anon;
grant execute on function public.pcr_session_active() to authenticated;

-- Internal: who handles this request NOW. Read from the live reporting line (or the named reviewer) every time it is asked, so a change
-- of manager in People & Access changes who handles a waiting request at once, and a handler who has left or been deactivated stops.
--   state 'with_reviewer'       handler_employee_id / handler_user_id / source ('manager' or 'named')
--   state 'needs_reviewer'      why: no_manager | reviewer_left | reviewer_is_requester | reviewer_no_login | reviewer_inactive
create or replace function public._pcr_route(p_request_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  r personal_correction_requests%rowtype;
  v_candidate uuid;
  v_source text;
  m employees%rowtype;
begin
  select * into r from personal_correction_requests where id = p_request_id;
  if not found then return null; end if;
  if r.assigned_reviewer_employee_id is not null then
    v_candidate := r.assigned_reviewer_employee_id; v_source := 'named';
  else
    select e.manager_id into v_candidate from employees e where e.id = r.employee_id; v_source := 'manager';
  end if;
  if v_candidate is null then return jsonb_build_object('state', 'needs_reviewer', 'why', 'no_manager', 'source', v_source); end if;
  select * into m from employees where id = v_candidate;
  if not found or m.deleted_at is not null or m.employment_status = 'terminated' then
    return jsonb_build_object('state', 'needs_reviewer', 'why', 'reviewer_left', 'source', v_source);
  end if;
  if m.id = r.employee_id or m.user_id = r.requested_by then
    return jsonb_build_object('state', 'needs_reviewer', 'why', 'reviewer_is_requester', 'source', v_source);
  end if;
  if m.user_id is null then
    return jsonb_build_object('state', 'needs_reviewer', 'why', 'reviewer_no_login', 'source', v_source, 'handler_employee_id', m.id);
  end if;
  if not exists (select 1 from profiles pr where pr.id = m.user_id and pr.is_active and pr.account_status <> 'deactivated') then
    return jsonb_build_object('state', 'needs_reviewer', 'why', 'reviewer_inactive', 'source', v_source, 'handler_employee_id', m.id);
  end if;
  return jsonb_build_object('state', 'with_reviewer', 'source', v_source, 'handler_employee_id', m.id, 'handler_user_id', m.user_id);
end;
$$;
revoke all on function public._pcr_route(uuid) from public, anon, authenticated;

-- Internal: may this login make the correction for this category in this company? The roles the code already authorises for the
-- underlying records: HR Admin for attendance, leave and employment details; HR Admin or Finance for pay inputs.
create or replace function public._pcr_can_apply(p_user_id uuid, p_company_id uuid, p_category text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select user_has_role(p_user_id, 'hr_admin', p_company_id)
      or (p_category = 'pay_input' and user_has_role(p_user_id, 'finance', p_company_id));
$$;
revoke all on function public._pcr_can_apply(uuid, uuid, text) from public, anon, authenticated;

-- Used by the row policy: is the signed-in person the one who handles this request now?
create or replace function public.pcr_i_handle(p_request_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select auth.uid() is not null
     and coalesce((_pcr_route(p_request_id) ->> 'state') = 'with_reviewer'
                  and (_pcr_route(p_request_id) ->> 'handler_user_id')::uuid = auth.uid(), false)
     and exists (select 1 from personal_correction_requests r where r.id = p_request_id and r.status = 'waiting' and r.requested_by <> auth.uid());
$$;
revoke all on function public.pcr_i_handle(uuid) from public, anon;
grant execute on function public.pcr_i_handle(uuid) to authenticated;

-- Who sees a request: the requester; the person handling it now (that one case, nothing wider); whoever decided it; and, never for
-- their own request, an HR Admin of the company (to arrange a reviewer or make the correction) or Finance for a pay input.
drop policy if exists personal_correction_requests_select on public.personal_correction_requests;
create policy personal_correction_requests_select on public.personal_correction_requests for select
  using (
    public.pcr_session_active()
    and (
      requested_by = auth.uid()
      or decided_by = auth.uid()
      or public.pcr_i_handle(id)
      or (requested_by <> auth.uid() and (has_role('hr_admin', company_id) or (category = 'pay_input' and has_role('finance', company_id))))
    )
  );
-- No insert, update or delete policy: every write goes through the functions below.

-- Internal: one request as the screens show it. Callers decide who may see it.
create or replace function public._pcr_view(p_request_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  r personal_correction_requests%rowtype;
  v_route jsonb;
  v_requester text;
  v_handler text;
  v_arrangers text[];
  v_arrange text;
  v_why text;
  v_responsible text;
  v_next text;
  v_decider text;
  v_applier text;
  v_company text;
begin
  select * into r from personal_correction_requests where id = p_request_id;
  if not found then return null; end if;
  v_route := _pcr_route(r.id);
  select btrim(e.first_name || ' ' || e.last_name) into v_requester from employees e where e.id = r.employee_id;
  select c.legal_name into v_company from companies c where c.id = r.company_id;
  if v_route ? 'handler_employee_id' then
    select btrim(e.first_name || ' ' || e.last_name) into v_handler from employees e where e.id = (v_route ->> 'handler_employee_id')::uuid;
  end if;
  select coalesce(pr.full_name, 'the reviewer') into v_decider from profiles pr where pr.id = r.decided_by;
  select coalesce(pr.full_name, 'an authorised person') into v_applier from profiles pr where pr.id = r.applied_by;
  -- Who can arrange a reviewer: the other HR Admins of this company (active accounts, never the requester).
  select coalesce(array_agg(distinct coalesce(pr.full_name, pr.email) order by coalesce(pr.full_name, pr.email)), '{}') into v_arrangers
    from user_roles ur join profiles pr on pr.id = ur.user_id
   where ur.role = 'hr_admin' and ur.revoked_at is null and (ur.company_id is null or ur.company_id = r.company_id) and ur.country_code is null
     and ur.user_id <> r.requested_by and pr.is_active and pr.account_status <> 'deactivated';
  v_arrange := case when cardinality(v_arrangers) > 0
    then 'An HR Admin for ' || coalesce(v_company, 'this company') || ' other than the requester can name a reviewer or set the reporting manager in People & Access: ' || array_to_string(v_arrangers, ', ') || '.'
    else 'No other HR Admin exists for ' || coalesce(v_company, 'this company') || '. A System Administrator can give the HR Admin role for this company to a substitute in People & Access, HR roles, who can then name a reviewer.' end;
  v_why := case v_route ->> 'why'
    when 'no_manager' then 'no reporting manager is set for the requester'
    when 'reviewer_left' then 'the reviewer has left or was removed'
    when 'reviewer_is_requester' then 'the reviewer is the requester'
    when 'reviewer_no_login' then coalesce(v_handler, 'the reviewer') || ' has no account to sign in with'
    when 'reviewer_inactive' then coalesce(v_handler, 'the reviewer') || '''s account is not active'
    else null end;
  if r.status = 'waiting' and v_route ->> 'state' = 'with_reviewer' then
    v_responsible := v_handler;
    v_next := 'Waiting for ' || coalesce(v_handler, 'the reviewer') || ' to decide.';
  elsif r.status = 'waiting' then
    v_responsible := case when cardinality(v_arrangers) > 0 then 'HR Admin (' || array_to_string(v_arrangers, ', ') || ')' else 'System Administrator' end;
    v_next := 'Kept, and needs a reviewer: ' || coalesce(v_why, 'no eligible reviewer') || '. ' || v_arrange;
  elsif r.status = 'approved' then
    v_responsible := case when r.category = 'pay_input' then 'HR Admin or Finance (not the requester)' else 'HR Admin (not the requester)' end;
    v_next := 'Approved by ' || coalesce(v_decider, 'the reviewer') || '. That decision is on the request only and changes no record. An authorised person other than the requester now makes the correction with the usual tool'
              || case when r.category = 'pay_input' then ' (a pay change still needs its own second approval before it takes effect)' when r.category = 'leave_balance' then ' (a balance change still needs its own independent review)' else '' end
              || ', then links that record here.';
  elsif r.status = 'declined' then
    v_responsible := null;
    v_next := 'Declined by ' || coalesce(v_decider, 'the reviewer') || coalesce(': ' || r.decision_note, '.') ;
  elsif r.status = 'applied' then
    v_responsible := null;
    v_next := 'Corrected. Linked by ' || coalesce(v_applier, 'an authorised person') || ' to: ' || coalesce(r.applied_reference, 'the recorded change') || '.';
  else
    v_responsible := null;
    v_next := 'Withdrawn by the requester.';
  end if;
  return jsonb_build_object(
    'id', r.id, 'company_id', r.company_id, 'company_name', v_company, 'employee_id', r.employee_id, 'requester_name', v_requester,
    'category', r.category, 'subject', r.subject, 'current_value', r.current_value, 'proposed_value', r.proposed_value, 'difference', r.difference,
    'effective_date', r.effective_date, 'reason', r.reason, 'status', r.status, 'created_at', r.created_at,
    'route_state', case when r.status = 'waiting' then v_route ->> 'state' end,
    'route_source', case when r.status = 'waiting' then v_route ->> 'source' end,
    'route_why', case when r.status = 'waiting' then v_why end,
    'handler_name', case when r.status = 'waiting' then v_handler end,
    'arrangers', to_jsonb(v_arrangers), 'responsible', v_responsible, 'next_step', v_next,
    'decided_by_name', case when r.decided_by is not null then v_decider end, 'decided_at', r.decided_at, 'decision_note', r.decision_note,
    'applied_by_name', case when r.applied_by is not null then v_applier end, 'applied_at', r.applied_at, 'applied_reference', r.applied_reference,
    'applied_change_kind', r.applied_change_kind, 'applied_change_id', r.applied_change_id,
    'reassigned_at', r.reassigned_at);
end;
$$;
revoke all on function public._pcr_view(uuid) from public, anon, authenticated;

-- The requester starts a request about THEIR OWN record. Only for a person who holds HR Admin or Finance for their own company: for them
-- the ordinary correction would be their own to post, which is refused. Everyone else keeps the ordinary requests, unchanged.
-- HR Batch 1 round 2 (owner answer Q19, "Allow an employee correction with a reason and manager verification"): the ATTENDANCE category is
-- open to every current employee, because an employee has no other way to propose a correction to their own clock times. It is the same
-- request and nothing else changes: the current reporting manager decides, an HR Admin other than the requester then makes the correction
-- with the usual attendance tool (which keeps the original times and the correction history) and links it. The requester applies nothing.
-- The other three categories stay as they were, for HR Admin and Finance holders only.
create or replace function public.request_personal_correction(
  p_category text, p_subject text, p_current_value text, p_proposed_value text, p_difference text, p_effective_date date, p_reason text, p_request_key text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  emp employees%rowtype;
  v_existing uuid;
  v_id uuid;
  v_open integer;
begin
  if auth.uid() is null then raise exception 'Sign in to ask for a correction.' using errcode = '42501'; end if;
  if not pcr_session_active() then raise exception 'This account is not active, so it cannot ask for a correction.' using errcode = '42501'; end if;
  select * into emp from employees where user_id = auth.uid() and deleted_at is null order by created_at limit 1;
  if not found or emp.employment_status = 'terminated' then
    raise exception 'Your sign-in is not linked to a current employee record, so there is no record to correct. Contact HR.' using errcode = '42501';
  end if;
  if not (has_role('hr_admin', emp.company_id) or has_role('finance', emp.company_id)) and p_category is distinct from 'attendance' then
    raise exception 'Only an attendance correction can be asked for here. For anything else use the usual request on the record itself, or speak to HR.' using errcode = '42501';
  end if;
  if p_request_key is null or char_length(p_request_key) not between 8 and 100 then raise exception 'Reload the page and try again.' using errcode = '22023'; end if;
  select id into v_existing from personal_correction_requests where employee_id = emp.id and request_key = p_request_key;
  if v_existing is not null then return _pcr_view(v_existing) || jsonb_build_object('result', 'already_sent'); end if;

  if p_category is null or p_category not in ('attendance', 'leave_balance', 'employment_detail', 'pay_input') then raise exception 'Choose what the correction is about.' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_subject, ''))) not between 3 and 200 then raise exception 'Say which record needs correcting (3 to 200 characters).' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_current_value, ''))) not between 1 and 500 then raise exception 'Enter what is recorded now.' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_proposed_value, ''))) not between 1 and 500 then raise exception 'Enter what it should be.' using errcode = '22023'; end if;
  if btrim(p_current_value) = btrim(p_proposed_value) then raise exception 'What it should be is the same as what is recorded now. Nothing to correct.' using errcode = '22023'; end if;
  if char_length(coalesce(p_difference, '')) > 200 then raise exception 'Keep the difference under 200 characters.' using errcode = '22023'; end if;
  if p_effective_date is null then raise exception 'Enter the date the correction takes effect.' using errcode = '22023'; end if;
  if p_effective_date < emp.hire_date then raise exception 'The correction cannot take effect before your hire date (%).', emp.hire_date using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 1000 then raise exception 'Enter the reason (5 to 1000 characters).' using errcode = '22023'; end if;
  select count(*) into v_open from personal_correction_requests where employee_id = emp.id and status = 'waiting';
  if v_open >= 10 then raise exception 'You already have 10 requests waiting. Withdraw one or wait for a decision.' using errcode = '22023'; end if;

  begin
    insert into personal_correction_requests (company_id, employee_id, requested_by, request_key, category, subject, current_value, proposed_value, difference, effective_date, reason)
    values (emp.company_id, emp.id, auth.uid(), p_request_key, p_category, btrim(p_subject), btrim(p_current_value), btrim(p_proposed_value),
            nullif(btrim(coalesce(p_difference, '')), ''), p_effective_date, btrim(p_reason))
    returning id into v_id;
  exception when unique_violation then   -- the same request sent twice at the same moment: answer the one that was saved
    select id into v_id from personal_correction_requests where employee_id = emp.id and request_key = p_request_key;
    return _pcr_view(v_id) || jsonb_build_object('result', 'already_sent');
  end;
  return _pcr_view(v_id) || jsonb_build_object('result', 'sent');
end;
$$;
revoke all on function public.request_personal_correction(text, text, text, text, text, date, text, text) from public, anon;
grant execute on function public.request_personal_correction(text, text, text, text, text, date, text, text) to authenticated;

-- The current handler decides. Who that is is read NOW, under the row lock: a manager changed a minute ago no longer decides, and the new
-- one does. The requester never decides, whatever else they hold.
create or replace function public.decide_personal_correction(p_request_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r personal_correction_requests%rowtype;
  v_route jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_denied constant text := 'You are not the person who decides this request.';
begin
  if auth.uid() is null then raise exception 'Sign in to decide a request.' using errcode = '42501'; end if;
  if not pcr_session_active() then raise exception 'This account is not active, so it cannot decide a request.' using errcode = '42501'; end if;
  if p_decision is null or p_decision not in ('approved', 'declined') then raise exception 'Choose approve or decline.' using errcode = '22023'; end if;
  select * into r from personal_correction_requests where id = p_request_id for update;
  if not found or r.requested_by = auth.uid() or hr_user_owns_employee_record(auth.uid(), r.employee_id) then raise exception '%', v_denied using errcode = '42501'; end if;
  if r.status <> 'waiting' then
    if r.decided_by = auth.uid() and r.status = p_decision then return _pcr_view(r.id) || jsonb_build_object('result', 'already_decided'); end if;   -- a second press changes nothing
    if r.decided_by = auth.uid() or pcr_i_handle(r.id) then raise exception 'This request is no longer waiting (it is %). Reload the page.', r.status using errcode = '22023'; end if;
    raise exception '%', v_denied using errcode = '42501';
  end if;
  v_route := _pcr_route(r.id);
  if v_route ->> 'state' is distinct from 'with_reviewer' or (v_route ->> 'handler_user_id')::uuid is distinct from auth.uid() then
    raise exception '%', v_denied using errcode = '42501';
  end if;
  if p_decision = 'declined' and (v_note is null or char_length(v_note) < 5) then raise exception 'Enter a short reason for declining (at least 5 characters).' using errcode = '22023'; end if;
  if char_length(coalesce(v_note, '')) > 500 then raise exception 'Keep the note under 500 characters.' using errcode = '22023'; end if;
  update personal_correction_requests set status = p_decision, decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = r.id;
  return _pcr_view(r.id) || jsonb_build_object('result', 'decided');
end;
$$;
revoke all on function public.decide_personal_correction(uuid, text, text) from public, anon;
grant execute on function public.decide_personal_correction(uuid, text, text) to authenticated;

-- Another HR Admin of the company names a reviewer for a waiting request. The reviewer must be a current employee with an active
-- account who holds a manager or executive role for that company; never the requester, and never the person arranging it (arranging a
-- reviewer gives no right to decide). Recorded with who arranged it, when and why.
create or replace function public.reassign_personal_correction(p_request_id uuid, p_reviewer_employee_id uuid, p_note text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r personal_correction_requests%rowtype;
  m employees%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_denied constant text := 'You are not allowed to arrange a reviewer for this request.';
begin
  if auth.uid() is null then raise exception 'Sign in to arrange a reviewer.' using errcode = '42501'; end if;
  if not pcr_session_active() then raise exception 'This account is not active, so it cannot arrange a reviewer.' using errcode = '42501'; end if;
  select * into r from personal_correction_requests where id = p_request_id for update;
  if not found or r.requested_by = auth.uid() or hr_user_owns_employee_record(auth.uid(), r.employee_id) or not has_role('hr_admin', r.company_id) then
    raise exception '%', v_denied using errcode = '42501';
  end if;
  if r.status <> 'waiting' then raise exception 'This request is no longer waiting (it is %), so its reviewer cannot be changed.', r.status using errcode = '22023'; end if;
  if v_note is null or char_length(v_note) < 5 then raise exception 'Enter why a reviewer is being named (at least 5 characters).' using errcode = '22023'; end if;
  if char_length(v_note) > 500 then raise exception 'Keep the note under 500 characters.' using errcode = '22023'; end if;
  select * into m from employees where id = p_reviewer_employee_id;
  if not found or m.deleted_at is not null or m.employment_status = 'terminated' then raise exception 'Choose a current employee as the reviewer.' using errcode = '22023'; end if;
  if m.id = r.employee_id or m.user_id = r.requested_by then raise exception 'The requester cannot review their own request.' using errcode = '22023'; end if;
  if m.user_id = auth.uid() then raise exception 'You cannot name yourself: arranging a reviewer gives no right to decide. Choose someone else.' using errcode = '22023'; end if;
  if m.user_id is null or not exists (select 1 from profiles pr where pr.id = m.user_id and pr.is_active and pr.account_status <> 'deactivated') then
    raise exception 'That person has no active account to sign in with. Choose someone else.' using errcode = '22023';
  end if;
  if not (user_has_role(m.user_id, 'line_manager', r.company_id) or user_has_role(m.user_id, 'ceo', r.company_id) or user_has_role(m.user_id, 'cto', r.company_id)) then
    raise exception 'The reviewer must hold a manager or executive role for this company. Choose someone else.' using errcode = '22023';
  end if;
  update personal_correction_requests
     set assigned_reviewer_employee_id = m.id, reassigned_by = auth.uid(), reassigned_at = now(), reassignment_note = v_note
   where id = r.id;
  return _pcr_view(r.id) || jsonb_build_object('result', 'reviewer_named');
end;
$$;
revoke all on function public.reassign_personal_correction(uuid, uuid, text) from public, anon;
grant execute on function public.reassign_personal_correction(uuid, uuid, text) to authenticated;

-- After approval: a different authorised person makes the correction with the normal tool, then links THAT RECORD here. This function
-- posts nothing itself; the normal tools keep their own checks (they refuse the requester on their own record, a pay change needs its
-- second approval, a balance change its independent review).
-- ROUND 2: the link is a real record, not typed words. _pcr_link_candidates lists the records that can be linked to one request: changes
-- to the requester's own record of the kind the request is about, made after the request was approved, by someone other than the
-- requester, and not already linked to another request.
--   pay_input          a pay change or pay correction that a second person approved and that is in force (pay_change_approvals, applied)
--   leave_balance      a manual balance change that passed its independent review (leave_balance_change_reviews, approved; row 94)
--   attendance         an attendance correction (attendance_session_corrections)
--   employment_detail  a job title change in force (employee_career_events), or an edit of the employee record (audit_log)
create or replace function public._pcr_link_candidates(p_request_id uuid)
returns table (change_kind text, change_id uuid, label text, happened_at timestamptz)
language plpgsql stable security definer
set search_path = public
as $$
declare
  r personal_correction_requests%rowtype;
begin
  select * into r from personal_correction_requests where id = p_request_id;
  if not found or r.decided_at is null then return; end if;
  if r.category = 'pay_input' then
    return query
      select 'pay_change'::text, a.id,
             (case a.kind when 'correction' then 'Pay correction' else 'Pay change' end) || ': basic ' || coalesce(a.current_base_salary::text, 'none') || ' to ' || a.proposed_base_salary::text || ' ' || coalesce(a.currency, '')
               || ', from ' || to_char(a.proposed_effective_date, 'DD Mon YYYY') || '; prepared by ' || coalesce((select pr.full_name from profiles pr where pr.id = a.prepared_by), 'an authorised person')
               || ', approved by ' || coalesce((select pr.full_name from profiles pr where pr.id = a.decided_by), 'a second authorised person'),
             a.applied_at
        from pay_change_approvals a
       where a.employee_id = r.employee_id and a.status = 'applied' and a.applied_at >= r.decided_at
         and a.prepared_by <> r.requested_by and a.decided_by <> r.requested_by and a.decided_by <> a.prepared_by;
  elsif r.category = 'leave_balance' then
    return query
      select 'balance_review'::text, b.id,
             'Balance change (' || b.leave_type_code || '): ' || b.current_figure::text || ' to ' || b.proposed_figure::text || ' days, from ' || to_char(b.effective_date, 'DD Mon YYYY')
               || '; prepared by ' || coalesce((select pr.full_name from profiles pr where pr.id = b.prepared_by), 'an authorised person')
               || ', reviewed by ' || coalesce((select pr.full_name from profiles pr where pr.id = b.decided_by), 'a second authorised person'),
             b.decided_at
        from leave_balance_change_reviews b
       where b.employee_id = r.employee_id and b.status = 'approved' and b.decided_at >= r.decided_at
         and b.prepared_by <> r.requested_by and b.decided_by <> r.requested_by;
  elsif r.category = 'attendance' then
    return query
      select 'attendance_correction'::text, c.id,
             'Attendance correction: ' || to_char(c.corrected_clock_in_at, 'DD Mon YYYY HH24:MI') || ' to ' || to_char(c.corrected_clock_out_at, 'HH24:MI') || ' (UTC)'
               || '; made by ' || coalesce((select pr.full_name from profiles pr where pr.id = c.actor_id), 'an authorised person'),
             c.created_at
        from attendance_session_corrections c
       where c.employee_id = r.employee_id and c.created_at >= r.decided_at and c.actor_id <> r.requested_by;
  elsif r.category = 'employment_detail' then
    return query
      select 'job_change'::text, ev.id,
             'Job title change to "' || ev.new_job_title || '" from ' || to_char(ev.effective_date, 'DD Mon YYYY')
               || '; recorded by ' || coalesce((select pr.full_name from profiles pr where pr.id = ev.created_by), 'an authorised person'),
             ev.applied_at
        from employee_career_events ev
       where ev.employee_id = r.employee_id and ev.new_job_title is not null and ev.applied_at is not null and ev.applied_at >= r.decided_at
         and ev.created_by is not null and ev.created_by <> r.requested_by
      union all
      select 'employee_record_change'::text, al.id,
             'Employee record edited on ' || to_char(al.occurred_at, 'DD Mon YYYY HH24:MI') || ' (UTC) by ' || coalesce((select pr.full_name from profiles pr where pr.id = al.actor_id), 'an authorised person'),
             al.occurred_at
        from audit_log al
       where al.table_name = 'employees' and al.record_id = r.employee_id and lower(al.action) = 'update' and al.occurred_at >= r.decided_at
         and al.actor_id is not null and al.actor_id <> r.requested_by;
  end if;
end;
$$;
revoke all on function public._pcr_link_candidates(uuid) from public, anon, authenticated;

-- For the person who links: the records that can be linked to this approved request, newest first. Empty means the correction has not
-- been made (or not finished: a pay change still waiting for its second approval is not listed).
create or replace function public.list_personal_correction_links(p_request_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  r personal_correction_requests%rowtype;
  v_denied constant text := 'You are not allowed to mark this request as corrected.';
begin
  if auth.uid() is null or not pcr_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into r from personal_correction_requests where id = p_request_id;
  if not found or r.requested_by = auth.uid() or hr_user_owns_employee_record(auth.uid(), r.employee_id) or not _pcr_can_apply(auth.uid(), r.company_id, r.category) then
    raise exception '%', v_denied using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('change_kind', c.change_kind, 'change_id', c.change_id, 'label', c.label, 'happened_at', c.happened_at) order by c.happened_at desc)
      from _pcr_link_candidates(r.id) c
     where not exists (select 1 from personal_correction_requests o where o.applied_change_kind = c.change_kind and o.applied_change_id = c.change_id)), '[]'::jsonb);
end;
$$;
revoke all on function public.list_personal_correction_links(uuid) from public, anon;
grant execute on function public.list_personal_correction_links(uuid) to authenticated;

drop function if exists public.mark_personal_correction_applied(uuid, text);   -- round 1 signature (a typed reference), never published
create or replace function public.mark_personal_correction_applied(p_request_id uuid, p_change_kind text, p_change_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r personal_correction_requests%rowtype;
  v_label text;
  v_denied constant text := 'You are not allowed to mark this request as corrected.';
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  if not pcr_session_active() then raise exception 'This account is not active.' using errcode = '42501'; end if;
  select * into r from personal_correction_requests where id = p_request_id for update;
  if not found or r.requested_by = auth.uid() or hr_user_owns_employee_record(auth.uid(), r.employee_id) or not _pcr_can_apply(auth.uid(), r.company_id, r.category) then
    raise exception '%', v_denied using errcode = '42501';
  end if;
  if r.status = 'applied' then
    if r.applied_by = auth.uid() and r.applied_change_kind is not distinct from p_change_kind and r.applied_change_id is not distinct from p_change_id then
      return _pcr_view(r.id) || jsonb_build_object('result', 'already_marked');
    end if;
    raise exception 'This request was already marked as corrected. Reload the page.' using errcode = '22023';
  end if;
  if r.status <> 'approved' then raise exception 'Only an approved request can be marked as corrected (this one is %).', r.status using errcode = '22023'; end if;
  if p_change_kind is null or p_change_id is null then
    raise exception 'Choose the recorded change that carried out this correction. A note is not enough: make the correction with the usual tool first, then link it.' using errcode = '22023';
  end if;
  select c.label into v_label from _pcr_link_candidates(r.id) c where c.change_kind = p_change_kind and c.change_id = p_change_id;
  if v_label is null then
    raise exception 'That is not a completed change to this person''s record of the kind this request is about, made after the request was approved by someone other than the requester. %Nothing was marked.',
      case when r.category = 'pay_input' then 'A pay change counts only once a second authorised person approved it and it is in force. '
           when r.category = 'leave_balance' then 'A balance change counts only once its independent review approved it. ' else '' end using errcode = '22023';
  end if;
  begin
    update personal_correction_requests
       set status = 'applied', applied_by = auth.uid(), applied_at = now(), applied_reference = left(v_label, 200), applied_change_kind = p_change_kind, applied_change_id = p_change_id
     where id = r.id;
  exception when unique_violation then
    raise exception 'That change is already linked to another request. Each recorded change closes one request. Nothing was marked.' using errcode = '22023';
  end;
  return _pcr_view(r.id) || jsonb_build_object('result', 'marked');
end;
$$;
revoke all on function public.mark_personal_correction_applied(uuid, text, uuid) from public, anon;
grant execute on function public.mark_personal_correction_applied(uuid, text, uuid) to authenticated;

create or replace function public.withdraw_personal_correction(p_request_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r personal_correction_requests%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into r from personal_correction_requests where id = p_request_id for update;
  if not found or r.requested_by <> auth.uid() then raise exception 'You can only withdraw your own request.' using errcode = '42501'; end if;
  if r.status = 'withdrawn' then return _pcr_view(r.id) || jsonb_build_object('result', 'already_withdrawn'); end if;
  if r.status <> 'waiting' then raise exception 'This request was already decided (it is %), so it cannot be withdrawn.', r.status using errcode = '22023'; end if;
  update personal_correction_requests set status = 'withdrawn', withdrawn_at = now() where id = r.id;
  return _pcr_view(r.id) || jsonb_build_object('result', 'withdrawn');
end;
$$;
revoke all on function public.withdraw_personal_correction(uuid) from public, anon;
grant execute on function public.withdraw_personal_correction(uuid) to authenticated;

-- What the signed-in person may see, with their part in each: 'requester', 'decide' (they handle it now), 'arrange' (an HR Admin who can
-- name a reviewer), 'apply' (they can make the correction and link it) or 'view'. The same rule as the row policy.
create or replace function public.list_personal_corrections()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_out jsonb := '[]'::jsonb;
  r record;
  v_part text;
begin
  if auth.uid() is null or not pcr_session_active() then raise exception 'Sign in to see correction requests.' using errcode = '42501'; end if;
  for r in
    select q.* from personal_correction_requests q
    where q.requested_by = auth.uid() or q.decided_by = auth.uid() or pcr_i_handle(q.id)
       or (q.requested_by <> auth.uid() and (has_role('hr_admin', q.company_id) or (q.category = 'pay_input' and has_role('finance', q.company_id))))
    order by (q.status in ('waiting', 'approved')) desc, q.created_at desc
    limit 200
  loop
    v_part := case
      when r.requested_by = auth.uid() then 'requester'
      when r.status = 'waiting' and pcr_i_handle(r.id) then 'decide'
      when r.status = 'waiting' and has_role('hr_admin', r.company_id) and not hr_user_owns_employee_record(auth.uid(), r.employee_id) then 'arrange'
      when r.status = 'approved' and _pcr_can_apply(auth.uid(), r.company_id, r.category) and not hr_user_owns_employee_record(auth.uid(), r.employee_id) then 'apply'
      else 'view' end;
    v_out := v_out || (_pcr_view(r.id) || jsonb_build_object('my_part', v_part));
  end loop;
  return v_out;
end;
$$;
revoke all on function public.list_personal_corrections() from public, anon;
grant execute on function public.list_personal_corrections() to authenticated;

-- May the signed-in person start a request of this kind (an HR Admin or Finance holder for their own company, with a current record)?
create or replace function public.can_request_personal_correction()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select auth.uid() is not null and exists (
    select 1 from employees e
    where e.user_id = auth.uid() and e.deleted_at is null and e.employment_status <> 'terminated'
      and (has_role('hr_admin', e.company_id) or has_role('finance', e.company_id)));
$$;
revoke all on function public.can_request_personal_correction() from public, anon;
grant execute on function public.can_request_personal_correction() to authenticated;

-- =====================================================================================================================================
-- 5. Payroll with one Finance holder
-- =====================================================================================================================================
-- The same rule as resolve_approver_for_company (latest definition: 20261216000810_approval_routing_country_scope.sql, NOT replaced),
-- leaving one person out: the longest-standing eligible holder of the role for the company who is not p_exclude_user.
create or replace function resolve_approver_for_company_excluding(p_approver_type text, p_company_id uuid, p_exclude_user uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result uuid;
  v_country text;
begin
  if p_approver_type like 'role:%' then
    select country_code into v_country from companies where id = p_company_id;
    select ur.user_id into v_result
    from user_roles ur
    where (
        case when p_approver_type = 'role:ceo' then ur.role in ('ceo', 'cto')
        else ur.role = replace(p_approver_type, 'role:', '')::app_role end
      )
      and ur.revoked_at is null
      and (ur.company_id is null or ur.company_id = p_company_id)
      and (ur.country_code is null or ur.country_code = v_country)
      and ur.user_id is distinct from p_exclude_user
      and not exists (
        select 1 from employees e2
        where e2.user_id = ur.user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null)
      )
      and user_is_active(ur.user_id)
    order by ur.granted_at asc
    limit 1;
  end if;
  return v_result;
end;
$$;
revoke all on function resolve_approver_for_company_excluding(text, uuid, uuid) from public, anon;
grant execute on function resolve_approver_for_company_excluding(text, uuid, uuid) to authenticated;

-- Complete successor of create_initial_approval (latest earlier definition: 20261216000300_account_deactivation_inactive_people.sql).
-- Every line is that definition's, except the payroll branch marked HR Batch 1 and the executive leave branch marked HR Batch 1
-- correction (section 6 explains it).
create or replace function create_initial_approval(p_entity_type approvable_entity, p_entity_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
  v_employee_id uuid;
  v_workflow_id uuid;
  v_approver_type text;
  v_approver_id uuid;
  v_approval_id uuid;
  v_self_check_user_id uuid;
  v_applicant_route text;
  v_project_lead_employee_id uuid;
  v_needs_hr boolean;
  v_keep_reason text;
begin
  -- Every recovery_credit row is now created under a real logged-in user
  -- session — the employee's own session for a self-clock candidate (see
  -- attendance_segments' doc comment), or the acting HR Admin/manager's
  -- session for the legacy manual/overnight paths — so is_entity_owner()'s
  -- created_by = auth.uid() check applies uniformly, with no service-role,
  -- no-session exception needed. (is_entity_owner()'s own recovery_credit
  -- branch ALSO accepts any HR Admin of the request's company — needed for
  -- resolve_recovery_credit_project_lead() below, which routes a self-clock
  -- request an EMPLOYEE created after HR supplies its missing lead.)
  if not is_entity_owner(p_entity_type, p_entity_id) then
    raise exception 'You do not own this % (or it does not exist)', p_entity_type;
  end if;

  -- Idempotent under concurrent double-submission — moved up front so it
  -- covers the new self-clock route-driven branch below the same way as
  -- the legacy workflow-driven path further down (see that path's own doc
  -- comment on reimbursement claims/timesheets/payroll runs).
  select id into v_approval_id from approvals
  where entity_type = p_entity_type and entity_id = p_entity_id and step_order = 1;
  if v_approval_id is not null then
    return v_approval_id;
  end if;

  if p_entity_type = 'leave_request' then
    select e.company_id, r.employee_id into v_company_id, v_employee_id
    from leave_requests r join employees e on e.id = r.employee_id where r.id = p_entity_id;
  elsif p_entity_type = 'reimbursement_claim' then
    select e.company_id, c.employee_id into v_company_id, v_employee_id
    from reimbursement_claims c join employees e on e.id = c.employee_id where c.id = p_entity_id;
  elsif p_entity_type = 'timesheet' then
    select e.company_id, t.employee_id into v_company_id, v_employee_id
    from timesheets t join employees e on e.id = t.employee_id where t.id = p_entity_id;
  elsif p_entity_type = 'generated_letter' then
    select e.company_id, l.employee_id into v_company_id, v_employee_id
    from generated_letters l join employees e on e.id = l.employee_id where l.id = p_entity_id;
  elsif p_entity_type = 'payroll_export_run' then
    select company_id into v_company_id from payroll_export_runs where id = p_entity_id;
  elsif p_entity_type = 'recovery_credit' then
    select e.company_id, r.employee_id, r.applicant_route, r.project_lead_employee_id
    into v_company_id, v_employee_id, v_applicant_route, v_project_lead_employee_id
    from recovery_credit_requests r join employees e on e.id = r.employee_id where r.id = p_entity_id;
  else
    raise exception 'Unsupported entity type: %', p_entity_type;
  end if;

  -- NEW self-clock 4-tier routing (recovery_credit_requests.applicant_route
  -- is set — see that column's own doc comment) — bypasses
  -- approval_workflows/approval_workflow_steps entirely: the four routes
  -- have different total step counts and different step_order meanings,
  -- which doesn't fit the single company-wide workflow the generic engine
  -- below otherwise assumes. The LEGACY attendance_record_id-anchored
  -- recovery_credit family (applicant_route null) falls through to that
  -- same generic engine completely unchanged.
  if p_entity_type = 'recovery_credit' and v_applicant_route is not null then
    select user_id into v_self_check_user_id from employees where id = v_employee_id;

    if v_applicant_route = 'employee_lead_then_hr' then
      select user_id into v_approver_id from employees where id = v_project_lead_employee_id;
      if v_approver_id is null then
        raise exception 'The named project lead has no HR Engine account to approve with. Contact HR Admin.';
      end if;
      -- Defense in depth — resolve_recovery_credit_route() only ever
      -- returns this route when the lead is NOT the applicant themselves,
      -- so this should be unreachable in practice.
      if v_approver_id = v_self_check_user_id then
        raise exception 'The resolved project lead is you — this should have routed to self_led_hr_direct instead. Contact HR Admin.';
      end if;
      begin
        insert into approvals (entity_type, entity_id, step_order, approver_id, decision)
        values (p_entity_type, p_entity_id, 1, v_approver_id, 'pending')
        returning id into v_approval_id;
      exception when unique_violation then
        select id into v_approval_id from approvals where entity_type = p_entity_type and entity_id = p_entity_id and step_order = 1;
      end;
    else
      -- Single-step queue routes: manager_hr_direct/self_led_hr_direct go
      -- to any current hr_admin; hr_admin_ceo_cto_queue goes to either a
      -- ceo or a cto (approvals.queue_roles' own doc comment — the
      -- existing row-lock-plus-pending-check every decision already takes
      -- is what makes "whoever decides first wins" hold here too).
      begin
        insert into approvals (entity_type, entity_id, step_order, queue_roles, decision)
        values (
          p_entity_type, p_entity_id, 1,
          case v_applicant_route when 'hr_admin_ceo_cto_queue' then array['ceo', 'cto']::app_role[] else array['hr_admin']::app_role[] end,
          'pending'
        )
        returning id into v_approval_id;
      exception when unique_violation then
        select id into v_approval_id from approvals where entity_type = p_entity_type and entity_id = p_entity_id and step_order = 1;
      end;
    end if;

    return v_approval_id;
  end if;

  select id into v_workflow_id from approval_workflows
  where company_id = v_company_id and entity_type = p_entity_type and is_active = true
  order by created_at asc
  limit 1;
  if v_workflow_id is null then
    raise exception 'No approval workflow is configured for your company. Contact HR Admin.';
  end if;

  select approver_type into v_approver_type
  from approval_workflow_steps where workflow_id = v_workflow_id and step_order = 1;
  if v_approver_type is null then
    raise exception 'This workflow has no first step configured. Contact HR Admin.';
  end if;

  -- CEO/CTO applicant (docs/08-decisions-log.md): there is nobody above them,
  -- so their LEAVE needs no approver and is approved on the spot (through the
  -- same decide_leave_approval() finalisation every approval uses, so the
  -- balance/ledger work is identical), and their REIMBURSEMENT CLAIMS go
  -- straight to Finance instead of to a manager. Everything else (timesheets,
  -- letters, payroll runs, every other applicant) is unchanged. Leave and
  -- claims are always submitted by the requester's own session, which is what
  -- lets decide_leave_approval() accept the system's decision below.
  if p_entity_type in ('leave_request', 'reimbursement_claim') and v_employee_id is not null then
    select user_id into v_self_check_user_id from employees where id = v_employee_id;
    if is_c_level(v_self_check_user_id, v_company_id) then
      if p_entity_type = 'leave_request' then
        -- HR Batch 1 correction (Q13). Processed at once ONLY for an all-companies CEO or CTO, and only for ordinary leave: a request
        -- that also needs HR (advance leave, a Recovery Leave exception that is not approved) is never decided on the spot. With the
        -- forward-recovery switch off, every CEO or CTO of the company is processed at once as before.
        select coalesce(lr.advance_days, 0) > 0
               or public.leave_request_needs_hr_first(lr.id)   -- round 2 (Q01): the balance does not cover it and the shortfall is unknown, or an advance is not agreed
               or exists (select 1 from recovery_limit_exceptions x where x.leave_request_id = lr.id and x.status <> 'approved')
          into v_needs_hr from leave_requests lr where lr.id = p_entity_id;
        if not coalesce(v_needs_hr, false) and (not hr_personal_adjustment_rules_on() or leave_is_global_executive(v_self_check_user_id)) then
          begin
            insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id, decision, reviewer_basis)
            values (p_entity_type, p_entity_id, v_workflow_id, 1, v_self_check_user_id, 'pending', 'self:global_executive')
            returning id into v_approval_id;
          exception when unique_violation then
            select id into v_approval_id from approvals
            where entity_type = p_entity_type and entity_id = p_entity_id and step_order = 1;
            return v_approval_id;
          end;
          perform decide_leave_approval(
            v_approval_id, 'approved',
            'Approved automatically: a CEO or CTO''s leave needs no approver.'
          );
          -- HR Batch 1 round 2 (Q13): HR Admin of the company and every other all-companies CEO or CTO are told, in the app only.
          perform _leave_notify_executive_self_leave(p_entity_id);
          return v_approval_id;
        end if;
        -- Everyone else at this level goes to an active all-companies CEO or CTO who is not the requester. With none, the request is
        -- kept: nobody is assigned and the step says a reviewer must be named, which an HR Admin of the company does.
        v_approver_id := leave_other_global_executive(v_self_check_user_id);
        begin
          insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id, decision, reassignment_needed_at, reassignment_reason, reviewer_basis)
          values (p_entity_type, p_entity_id, v_workflow_id, 1, v_approver_id, 'pending',
                  case when v_approver_id is null then now() end,
                  case when v_approver_id is null then 'No CEO or CTO for all companies, other than the person who sent the request, is available to decide it. An HR Admin of the company can name a reviewer.' end,
                  case when v_approver_id is not null then 'route:global_executive' end)
          returning id into v_approval_id;
        exception when unique_violation then
          select id into v_approval_id from approvals
          where entity_type = p_entity_type and entity_id = p_entity_id and step_order = 1;
          return v_approval_id;
        end;
        if v_approver_id is null then
          insert into approval_reassignments (approval_id, leave_request_id, employee_id, company_id, kind, from_approver_id, to_approver_id, reason, actor_id)
          values (v_approval_id, p_entity_id, v_employee_id, v_company_id, 'needs_reassignment', null, null,
                  'No CEO or CTO for all companies, other than the person who sent the request, is available to decide it.', auth.uid());
        end if;
        return v_approval_id;
      else
        v_approver_type := 'role:finance';
      end if;
    end if;
  end if;

  if v_approver_type like 'role_queue:%' then
    -- Company-scoped role queue (currently only recovery_credit's single
    -- HR step) — no single resolved approver_id; ANY current holder of
    -- this role in the company may later decide it (see
    -- decide_leave_approval()'s own null-approver_id authorization branch).
    -- Still hard-stops here if literally no one currently holds the role,
    -- for the same "never create an unroutable approval" reason every
    -- other branch below does.
    if not exists (
      select 1 from user_roles ur
      where ur.role = replace(v_approver_type, 'role_queue:', '')::app_role
        and ur.revoked_at is null
        and (ur.company_id is null or ur.company_id = v_company_id)
        and not exists (
          select 1 from employees e2
          where e2.user_id = ur.user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null)
        )
        and user_is_active(ur.user_id)
    ) then
      raise exception 'No approver could be resolved (no one currently holds the "%" role in your company). Contact Sys Admin.', replace(v_approver_type, 'role_queue:', '');
    end if;
    v_approver_id := null;
  else
    if p_entity_type = 'payroll_export_run' then
      -- HR Batch 1 (NEW-V2): the person submitting the run is never its first approver. The step goes to the longest-standing OTHER
      -- eligible holder of the role, so with two Finance holders either can submit and the other decides. With only the submitter
      -- holding the role, nothing is created and the message says what is needed and who arranges it. (With the forward-recovery switch
      -- off nobody is left out, and the earlier refusal a few lines below answers as it did before.)
      v_approver_id := resolve_approver_for_company_excluding(v_approver_type, v_company_id, case when hr_personal_adjustment_rules_on() then auth.uid() end);
      if v_approver_id is null and resolve_approver_for_company(v_approver_type, v_company_id) is not null then
        raise exception 'This payroll run needs a second authorised % person for this company to approve it, and you are the only one. Nothing was sent. A System Administrator can give that role for this company to an alternate in People & Access, HR roles.',
          case v_approver_type when 'role:finance' then 'Finance' when 'role:ceo' then 'executive' when 'role:hr_admin' then 'HR' else replace(replace(v_approver_type, 'role:', ''), '_', ' ') end
          using errcode = '42501';
      end if;
    else
      v_approver_id := resolve_approver(v_approver_type, v_employee_id);
    end if;
    -- HR Batch 1 round 2 (Q13): a LEAVE request whose first reviewer is missing, cannot act, or would be the requester is KEPT, not
    -- refused. Nobody is assigned, the step says why and that an HR Admin of the company names a reviewer, and the history keeps the
    -- reason. Nothing is widened: nobody gains a right to decide until HR names an eligible person. (With the forward-recovery switch
    -- off the earlier refusals just below answer as before. Every other kind of request is refused as before.)
    if p_entity_type = 'leave_request' and hr_personal_adjustment_rules_on()
       and (v_approver_id is null or v_approver_id = auth.uid() or v_approver_id = v_self_check_user_id) then
      v_keep_reason := case
        when v_approver_id is not null then 'The approval route leads back to the person who sent the request, who cannot decide it.'
        when v_approver_type in ('direct_manager', 'manager_of_manager')
             and exists (select 1 from employees e where e.id = v_employee_id and e.manager_id is not null)
          then 'This person''s manager cannot decide it: the manager has no active account or is not a current employee, or there is nobody above the manager.'
        when v_approver_type in ('direct_manager', 'manager_of_manager')
          then 'No manager is recorded for this person, and no CEO or CTO of the company is available to decide it.'
        else 'Nobody is available in the role this step needs.' end;
      v_approver_id := null;
    end if;
    if v_approver_id is null and v_keep_reason is null then
      raise exception 'No approver could be resolved (e.g. no manager assigned, or no one holds the required role). Contact HR Admin.';
    end if;

    -- Self-approval prevention for step 1 — decide_leave_approval() already
    -- refuses to route any LATER step back to the requester; this is the
    -- same check for the first step, which that function never sees.
    -- Compares against the ENTITY's own beneficiary, not always the
    -- caller: every other entity type is self-submitted (the caller IS the
    -- requester, so auth.uid() is correct), but recovery_credit is
    -- manager/HR-initiated ON BEHALF OF the employee — the direct manager
    -- routinely is both the one recording eligibility AND the resolved
    -- step-1 approver for their own report, which is never "self-approval"
    -- (they aren't approving their OWN leave). Only block if the resolved
    -- approver equals the beneficiary. A role_queue step has no single
    -- resolved approver to compare here at all — its own self-decision
    -- block instead happens at decision time, in decide_leave_approval().
    if p_entity_type = 'recovery_credit' then
      select user_id into v_self_check_user_id from employees where id = v_employee_id;
    else
      v_self_check_user_id := auth.uid();
    end if;
    if v_approver_id = v_self_check_user_id then
      raise exception 'The resolved approver for this workflow''s first step (%) is you — you can''t approve your own request. Contact HR Admin to assign a different approver.', v_approver_type;
    end if;
  end if;

  -- Idempotent under concurrent double-submission: reimbursement claims,
  -- timesheets, and payroll runs submit against an EXISTING row (an
  -- UPDATE then this call), so two racing calls can both pass every check
  -- above before either has inserted. Returning the existing step-1
  -- approval instead of raising or duplicating means the "loser" of the
  -- race gets back the same approval the "winner" created, rather than
  -- its caller (e.g. submitPayrollRun()) treating this as a routing
  -- failure and reverting the entity's status out from under a real,
  -- already-pending approval. The unique index above is the backstop for
  -- the rare case where both SELECTs below race past each other too.
  select id into v_approval_id from approvals
  where entity_type = p_entity_type and entity_id = p_entity_id and step_order = 1;
  if v_approval_id is not null then
    return v_approval_id;
  end if;

  begin
    if v_keep_reason is null then
      -- round 2: a leave step records how its reviewer was found (read again at the decision); other kinds of request record nothing
      insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id, decision, reviewer_basis)
      values (p_entity_type, p_entity_id, v_workflow_id, 1, v_approver_id, 'pending',
              case when p_entity_type = 'leave_request' and v_approver_id is not null then 'route:' || v_approver_type end)
      returning id into v_approval_id;
    else
      -- HR Batch 1 round 2 (Q13): the kept leave request. One step, nobody assigned, marked for HR, with one history entry.
      insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id, decision, reassignment_needed_at, reassignment_reason)
      values (p_entity_type, p_entity_id, v_workflow_id, 1, null, 'pending', now(), v_keep_reason || ' An HR Admin of the company can name a reviewer.')
      returning id into v_approval_id;
      insert into approval_reassignments (approval_id, leave_request_id, employee_id, company_id, kind, from_approver_id, to_approver_id, reason, actor_id)
      values (v_approval_id, p_entity_id, v_employee_id, v_company_id, 'needs_reassignment', null, null, v_keep_reason, auth.uid());
    end if;
  exception when unique_violation then
    select id into v_approval_id from approvals
    where entity_type = p_entity_type and entity_id = p_entity_id and step_order = 1;
  end;

  return v_approval_id;
end;
$$;

-- =====================================================================================================================================
-- 6. CORRECTION SECTION (HR Batch 1, after the six areas were joined): a leave request always waits with someone who can decide it (Q13)
-- =====================================================================================================================================
-- WHAT IT DOES. decide_leave_approval, approval_decide_internal and recovery_route_request are NOT replaced and not called from here: they
-- go on checking the step's assigned approver_id. This section keeps that ASSIGNMENT right instead.
--   a. An executive's own leave (the branch of create_initial_approval above). Only a person holding an active CEO or CTO grant for ALL
--      companies (no company, no country) has their own ordinary leave processed at once, as before. A CEO or CTO of one company or country
--      is sent to an active all-companies CEO or CTO who is not the requester. If there is none, the request is KEPT, nobody is assigned,
--      and the step is marked as needing a reviewer. An executive's request that also needs HR (advance leave, a Recovery Leave exception)
--      is never processed at once.
--   b. A change of manager. When employees.manager_id changes, the employee's waiting leave steps that were with the former manager
--      BECAUSE they were the manager (a direct_manager step, not a person HR named) move to the new manager in the same transaction. If the
--      new manager is missing, has left, has no active account or is the requester, the step is left with nobody and marked as needing a
--      reviewer. The former manager can no longer decide it either way.
--   c. Reassignment by HR. When a waiting leave step cannot be decided by the person it is with (marked as above, nobody assigned, account
--      not active, left the company, no longer the manager or no longer holding the role the step needs), an HR Admin of the employee's
--      company names another eligible, active person for that ONE step, with a reason. Never for their own request, never themselves, never
--      the requester. Eligible: a CEO or CTO for the company, or a person above the employee in the reporting line, so the named person is
--      someone who may already see that leave. It grants no role: the named person gets that decision and nothing else.
--   d. History. approval_reassignments keeps one row per move, mark and naming (from, to, reason, who, when). The audit trigger on
--      approvals records the change of the step itself.
-- The forward-recovery switch of this file (hr_personal_adjustment_settings.enforce) also covers a and b: switched off, an executive's own
-- leave is processed at once as before and a change of manager moves nothing. c stays available (it only ever acts on a step that cannot
-- be decided). Nothing here adds a scheduled job, grants a role or changes an existing row.
--
-- ROUND 2 (independent review, Q13 / LEAVE-18). Four things were tightened; each is marked "round 2" where it sits.
--   e. An executive's own leave is decided ONLY by a different, active CEO or CTO for ALL companies. That is now the rule when the step is
--      first given (create_initial_approval), when it is given to anyone later (trigger approvals_leave_no_requester_reviewer, on every
--      path), in the list HR names from and in HR's naming itself (_leave_reviewer_candidates), and again when the decision is recorded
--      (trigger approvals_leave_decision_eligibility). A CEO or CTO of one company or country is never accepted for it. With no such
--      person the request stays, with nobody assigned, on HR's list. No role is widened to fill the gap.
--   f. Eligibility is checked again at the decision, for every waiting leave step: the person a step is with (first reviewer, new manager
--      or a person HR named) must still satisfy the rule that made them eligible. A person who lost it is refused, nothing is written, and
--      the step appears on HR's list. R0A's decide_leave_approval and approval_decide_internal are not replaced: the check is a trigger on
--      the approvals row, beside the one that already guards it.
--      HOW A STEP WAS GIVEN is recorded on the step (approvals.reviewer_basis) by every route that gives one: first routing, a change of
--      manager, HR's naming, a later step of the same workflow. "Still the manager" and "still holds the role" are read against that
--      record. Leave steps already waiting when this file is first installed are stamped once, from their workflow step, so they are
--      checked the same way. A step with NO record (written directly by the database owner; no signed-in person can insert one) is still
--      checked for everything that needs no record: an active account, current employment, never the requester, the executive rule and
--      a person HR named.
--   g. A leave request whose first reviewer is missing, cannot act or would be the requester is KEPT (create_initial_approval above): one
--      request, one step with nobody assigned, the reason, and one history entry. When a manager is then recorded or changed, the step
--      moves to that manager if they can act.
--   h. When an all-companies CEO or CTO's own ordinary leave is processed at once, an in-app notice (the existing notifications table, a
--      row per reader; no e-mail, no message outside the app) goes to each active HR Admin of the company and each other active
--      all-companies CEO or CTO. Balance checks, the ledger posting and the audit entry are unchanged.
-- e and f follow the forward-recovery switch of this file; g does too (off: the earlier refusal). h is a notice only and is always sent.

alter table public.approvals add column if not exists reassignment_needed_at timestamptz;
alter table public.approvals add column if not exists reassignment_reason text;
comment on column public.approvals.reassignment_needed_at is
  'Set when a waiting leave step has nobody who can decide it (HR Batch 1). An HR Admin of the employee''s company names a reviewer with hr_reassign_leave_approval(); that clears it.';

-- Round 2 (Q13): how the person a leave step is with came to hold it. Written by the routes that give a step; read again at the decision.
--   route:<step type>        first routing or a later step of the workflow (route:direct_manager, route:role:hr_admin, ...)
--   route:global_executive   an executive's own leave, given to a different CEO or CTO for all companies
--   self:global_executive    an all-companies CEO or CTO's own ordinary leave, decided in the call that created it
--   hr_named                 named by an HR Admin of the company for this one step
-- The column is added once. In that same run the leave steps already waiting are stamped from their workflow step, so a step that was
-- waiting before this file is checked like one created after it. A repeat of this file adds and stamps nothing.
do $basis$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'approvals' and column_name = 'reviewer_basis') then
    alter table public.approvals add column reviewer_basis text;
    update public.approvals a
       set reviewer_basis = 'route:' || s.approver_type
      from public.approval_workflow_steps s
     where s.workflow_id = a.workflow_id and s.step_order = a.step_order
       and a.entity_type = 'leave_request' and a.decision = 'pending' and a.approver_id is not null;
  end if;
end
$basis$;
comment on column public.approvals.reviewer_basis is
  'How the person a waiting leave step is with came to hold it (HR Batch 1 round 2). Read again when the step is decided: see approvals_leave_decision_eligibility().';

create table if not exists public.approval_reassignments (
  id                uuid primary key default gen_random_uuid(),
  approval_id       uuid not null references public.approvals(id),
  leave_request_id  uuid not null references public.leave_requests(id),
  employee_id       uuid not null references public.employees(id),
  company_id        uuid not null references public.companies(id),
  kind              text not null check (kind in ('manager_change', 'hr_reassignment', 'needs_reassignment')),
  from_approver_id  uuid,
  to_approver_id    uuid,
  reason            text not null check (length(btrim(reason)) > 0 and length(reason) <= 500),
  actor_id          uuid,
  created_at        timestamptz not null default clock_timestamp(),
  check (kind = 'needs_reassignment' or to_approver_id is not null),
  check (to_approver_id is null or to_approver_id is distinct from from_approver_id)
);
create index if not exists idx_approval_reassignments_approval on public.approval_reassignments (approval_id, created_at desc);
create index if not exists idx_approval_reassignments_employee on public.approval_reassignments (employee_id);
alter table public.approval_reassignments enable row level security;
revoke all on public.approval_reassignments from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.approval_reassignments from authenticated;
grant select on public.approval_reassignments to authenticated;
-- Read: the requester, the people the step moved between, and HR Admin of the employee's company. No write policy: only the functions below write.
drop policy if exists approval_reassignments_select on public.approval_reassignments;
create policy approval_reassignments_select on public.approval_reassignments for select
  using (public.pcr_session_active() and (
    employee_id = public.current_employee_id() or from_approver_id = auth.uid() or to_approver_id = auth.uid() or has_role('hr_admin', company_id)));

-- Internal: does this person hold CEO or CTO for ALL companies (no company and no country on the grant)?
create or replace function public.leave_is_global_executive(p_user_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select p_user_id is not null and exists (
    select 1 from user_roles ur
     where ur.user_id = p_user_id and ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null);
$$;
revoke all on function public.leave_is_global_executive(uuid) from public, anon, authenticated;

-- Internal: the longest-standing active all-companies CEO or CTO other than one person (the requester). Null when there is none.
create or replace function public.leave_other_global_executive(p_exclude_user uuid)
returns uuid
language sql stable security definer
set search_path = public
as $$
  select ur.user_id
    from user_roles ur
   where ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null
     and ur.user_id is distinct from p_exclude_user
     and not exists (select 1 from employees e2 where e2.user_id = ur.user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))
     and exists (select 1 from profiles pr where pr.id = ur.user_id and pr.is_active and pr.account_status <> 'deactivated')
   order by ur.granted_at asc, ur.user_id asc
   limit 1;
$$;
revoke all on function public.leave_other_global_executive(uuid) from public, anon, authenticated;

-- Internal (round 2): may this person decide an EXECUTIVE's own leave? Only a CEO or CTO for all companies (no company, no country on the
-- grant) who is not the requester, has an active account and is a current employee wherever they are employed. Read at assignment, at
-- naming and again at the decision.
create or replace function public._leave_executive_reviewer_ok(p_user_id uuid, p_requester_user_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select p_user_id is not null and p_user_id is distinct from p_requester_user_id
     and exists (select 1 from user_roles ur
                  where ur.user_id = p_user_id and ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null)
     and not exists (select 1 from employees e2 where e2.user_id = p_user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))
     and exists (select 1 from profiles pr where pr.id = p_user_id and pr.is_active and pr.account_status <> 'deactivated');
$$;
revoke all on function public._leave_executive_reviewer_ok(uuid, uuid) from public, anon, authenticated;

-- Internal: was the person this step is with named for it by HR (the latest entry in its history)? Such a step stays where HR put it.
create or replace function public._leave_step_named_by_hr(p_approval_id uuid, p_approver_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((
    select h.kind = 'hr_reassignment' and h.to_approver_id is not distinct from p_approver_id
      from approval_reassignments h where h.approval_id = p_approval_id
     order by h.created_at desc, h.id desc limit 1), false);
$$;
revoke all on function public._leave_step_named_by_hr(uuid, uuid) from public, anon, authenticated;

-- Internal: why a waiting leave step cannot be decided by the person it is with, in plain words; null when it can.
create or replace function public._leave_step_block_reason(p_approval_id uuid)
returns text
language plpgsql stable security definer
set search_path = public
as $$
declare
  a approvals%rowtype;
  r employees%rowtype;
  v_step text;
begin
  select * into a from approvals where id = p_approval_id;
  if not found or a.entity_type <> 'leave_request' or a.decision <> 'pending' then return null; end if;
  if a.reassignment_needed_at is not null then
    return coalesce(a.reassignment_reason, 'Nobody is assigned to decide this request.');
  end if;
  if a.approver_id is null then return 'Nobody is assigned to decide this request.'; end if;
  select e.* into r from leave_requests lr join employees e on e.id = lr.employee_id where lr.id = a.entity_id;
  if not found then return null; end if;
  if a.approver_id = r.user_id then return 'The request is with the person who sent it, who cannot decide it.'; end if;
  if not exists (select 1 from profiles pr where pr.id = a.approver_id and pr.is_active and pr.account_status <> 'deactivated') then
    return 'The reviewer''s account is not active.';
  end if;
  if exists (select 1 from employees e2 where e2.user_id = a.approver_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null)) then
    return 'The reviewer has left the company.';
  end if;
  select s.approver_type into v_step from approval_workflow_steps s where s.workflow_id = a.workflow_id and s.step_order = a.step_order;
  -- Round 2 (Q13). An executive's own leave: the step that stands in for "their manager" is decided only by a different, active CEO or CTO
  -- for all companies, whether that person was the first reviewer or one HR named.
  if is_c_level(r.user_id, r.company_id) and (a.step_order = 1 or v_step is null or v_step in ('direct_manager', 'manager_of_manager')) then
    if _leave_executive_reviewer_ok(a.approver_id, r.user_id) then return null; end if;
    return 'The reviewer is not a CEO or CTO for all companies, which an executive''s own leave needs.';
  end if;
  -- Round 2 (Q13). A person HR named stays where HR put them only while they are still someone HR could name today.
  if _leave_step_named_by_hr(a.id, a.approver_id) then
    if exists (select 1 from _leave_reviewer_candidates(r.id) c where c.user_id = a.approver_id) then return null; end if;
    return 'The reviewer HR named is no longer eligible to decide this request.';
  end if;
  -- "Still the manager" and "still holds the role" are read against how the step was given. With no record of that (a step written
  -- directly by the database owner) there is nothing to compare with, and only the checks above apply.
  if a.reviewer_basis is null then return null; end if;

  if v_step = 'direct_manager' then
    if exists (select 1 from employees m where m.id = r.manager_id and m.user_id = a.approver_id) then return null; end if;
    -- people with no manager, and executives, are routed to a CEO or CTO: that person stays eligible while they hold the role
    if exists (select 1 from user_roles ur where ur.user_id = a.approver_id and ur.role in ('ceo', 'cto') and ur.revoked_at is null
                and (ur.company_id is null or ur.company_id = r.company_id) and (ur.country_code is null or ur.country_code = r.country_code)) then
      return null;
    end if;
    return 'The reviewer is no longer this person''s manager.';
  elsif v_step like 'role:%' then
    if exists (select 1 from user_roles ur where ur.user_id = a.approver_id and ur.revoked_at is null
                and (case when v_step = 'role:ceo' then ur.role in ('ceo', 'cto') else ur.role::text = replace(v_step, 'role:', '') end)
                and (ur.company_id is null or ur.company_id = r.company_id) and (ur.country_code is null or ur.country_code = r.country_code)) then
      return null;
    end if;
    return 'The reviewer no longer holds the role this step needs.';
  end if;
  return null;
end;
$$;
revoke all on function public._leave_step_block_reason(uuid) from public, anon, authenticated;

-- Internal: the people an HR Admin may name for a leave step of this employee. Current employees with an active account who ALREADY may
-- see this person's leave: a CEO or CTO for the employee's company, or anyone above the employee in the reporting line (their manager, the
-- manager's manager, and so on). Naming therefore opens no record to anyone new. Never the requester.
-- Round 2 (Q13): when the requester is a CEO or CTO of the company, ONLY a CEO or CTO for all companies (no company and no country on the
-- grant). A CEO or CTO of the same company or country is not offered and cannot be named.
create or replace function public._leave_reviewer_candidates(p_employee_id uuid)
returns table (employee_id uuid, user_id uuid, full_name text)
language sql stable security definer
set search_path = public
as $$
  with recursive r as (
    select e.id, e.user_id, e.company_id, e.country_code, e.manager_id, is_c_level(e.user_id, e.company_id) as executive
      from employees e where e.id = p_employee_id
  ), line as (
    select m.id, m.manager_id, m.user_id from employees m, r where m.id = r.manager_id
    union
    select m.id, m.manager_id, m.user_id from employees m join line l on m.id = l.manager_id
  ), holders as (
    select ur.user_id
      from user_roles ur, r
     where ur.revoked_at is null and ur.role in ('ceo', 'cto')
       and case when r.executive then ur.company_id is null and ur.country_code is null
                else (ur.company_id is null or ur.company_id = r.company_id) and (ur.country_code is null or ur.country_code = r.country_code) end
    union
    select l.user_id from line l, r where not r.executive and l.user_id is not null
  )
  select c.id, c.user_id, coalesce(nullif(btrim(pr.full_name), ''), btrim(c.first_name || ' ' || c.last_name))
    from holders h
    join employees c on c.user_id = h.user_id and c.deleted_at is null and c.employment_status <> 'terminated'
    join profiles pr on pr.id = h.user_id and pr.is_active and pr.account_status <> 'deactivated'
    cross join r
   where h.user_id is distinct from r.user_id and c.id <> r.id;
$$;
revoke all on function public._leave_reviewer_candidates(uuid) from public, anon, authenticated;

-- A waiting leave step is never handed to the person who sent the request, whichever path changes who it is with.
-- Round 2 (Q13): and the first step of an EXECUTIVE's own leave is never given to anyone but a different, active CEO or CTO for all
-- companies, whichever path gives it (first routing, HR's naming, a direct write). The one step a requester holds is the one
-- create_initial_approval makes for an all-companies CEO or CTO's own ordinary leave, which it decides in the same call.
create or replace function public.approvals_leave_no_requester_reviewer()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_requester uuid;
  v_company uuid;
begin
  if new.entity_type <> 'leave_request' or new.approver_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.approver_id is not distinct from old.approver_id then return new; end if;
  -- A later step of the same workflow is created by the decision function (R0A's, not replaced), which resolves its reviewer from the
  -- workflow step: the record of how it was given is written here, since that function cannot be changed.
  if tg_op = 'INSERT' and new.step_order > 1 and new.reviewer_basis is null and new.workflow_id is not null and auth.uid() is not null then
    new.reviewer_basis := (select 'route:' || s.approver_type from approval_workflow_steps s where s.workflow_id = new.workflow_id and s.step_order = new.step_order);
  end if;
  select e.user_id, e.company_id into v_requester, v_company
    from leave_requests lr join employees e on e.id = lr.employee_id where lr.id = new.entity_id;
  if not found then return new; end if;
  if tg_op = 'UPDATE' and new.approver_id = v_requester then
    raise exception 'A leave request cannot be given to the person who sent it. Choose someone else.' using errcode = '23514';
  end if;
  if new.step_order = 1 and hr_personal_adjustment_rules_on() and v_requester is not null and is_c_level(v_requester, v_company) then
    if tg_op = 'INSERT' and new.approver_id = v_requester then
      if not leave_is_global_executive(v_requester) then
        raise exception 'Only a CEO or CTO for all companies has their own leave processed without a reviewer.' using errcode = '23514';
      end if;
    elsif not _leave_executive_reviewer_ok(new.approver_id, v_requester) then
      raise exception 'An executive''s own leave can only be given to a different, active CEO or CTO for all companies.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.approvals_leave_no_requester_reviewer() from public, anon, authenticated;
drop trigger if exists approvals_leave_no_requester_reviewer on public.approvals;
create trigger approvals_leave_no_requester_reviewer before insert or update of approver_id on public.approvals
  for each row execute function public.approvals_leave_no_requester_reviewer();

-- Round 2 (Q13): eligibility is read AGAIN when a leave step is decided. R0A's functions go on checking that the decider is the signed-in,
-- active, assigned person; this adds that the assigned person still satisfies the rule that made them eligible (still the manager, still
-- holding the role, still someone HR could name, and for an executive's own leave still a different active CEO or CTO for all companies).
-- A refusal writes nothing: the request, its step and its history stay as they were, and the step shows on HR's list.
create or replace function public.approvals_leave_decision_eligibility()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_requester uuid;
  v_block text;
begin
  if new.entity_type <> 'leave_request' or old.decision <> 'pending' or new.decision not in ('approved', 'rejected') then return new; end if;
  if not hr_personal_adjustment_rules_on() then return new; end if;
  -- a role-queue step (nobody assigned, not marked for HR) is decided under R0A's own queue rule
  if old.approver_id is null and old.reassignment_needed_at is null then return new; end if;
  select e.user_id into v_requester from leave_requests lr join employees e on e.id = lr.employee_id where lr.id = old.entity_id;
  if old.approver_id is not null and old.approver_id = v_requester then
    -- The one self-held step: an all-companies CEO or CTO's own ordinary leave, approved in the call that created it.
    if new.decision = 'approved' and auth.uid() = v_requester and leave_is_global_executive(v_requester)
       and not exists (select 1 from leave_requests lr where lr.id = old.entity_id and coalesce(lr.advance_days, 0) > 0)
       and not exists (select 1 from recovery_limit_exceptions x where x.leave_request_id = old.entity_id and x.status <> 'approved') then
      return new;
    end if;
    raise exception 'A leave request cannot be decided by the person who sent it. The request is kept. An HR Admin of the company can name a reviewer.' using errcode = '42501';
  end if;
  v_block := _leave_step_block_reason(old.id);
  if v_block is not null then
    raise exception 'This request can no longer be decided by its present reviewer. % Nothing was changed and the request is kept. An HR Admin of the company can name a reviewer.', v_block using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.approvals_leave_decision_eligibility() from public, anon, authenticated;
drop trigger if exists approvals_leave_decision_eligibility on public.approvals;
create trigger approvals_leave_decision_eligibility before update of decision on public.approvals
  for each row execute function public.approvals_leave_decision_eligibility();

-- Round 2 (Q13): the in-app notice for an all-companies CEO or CTO's own leave that was processed at once. One row per reader in the existing
-- notifications table (each person reads only their own rows there): every active HR Admin of the employee's company and every other active
-- CEO or CTO for all companies. Never the requester. A repeat for the same request adds nothing. No e-mail and nothing outside the app.
create or replace function public._leave_notify_executive_self_leave(p_request_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  lr leave_requests%rowtype;
  e employees%rowtype;
begin
  select * into lr from leave_requests where id = p_request_id;
  if not found then return; end if;
  select * into e from employees where id = lr.employee_id;
  -- only for the case the notice describes (with the forward-recovery switch off, a company executive is processed as before, unannounced)
  if not found or not leave_is_global_executive(e.user_id) then return; end if;
  insert into notifications (user_id, type, payload)
  select t.user_id, 'leave_executive_self_processed',
         jsonb_build_object('dedupe_key', lr.id::text, 'leave_request_id', lr.id, 'employee_id', e.id, 'company_id', e.company_id,
                            'employee_name', btrim(e.first_name || ' ' || e.last_name), 'leave_type_code', lr.leave_type_code,
                            'start_date', lr.start_date, 'end_date', lr.end_date, 'total_days', lr.total_days, 'reader', min(t.reader))
    from (
      select ur.user_id, 'hr' as reader from user_roles ur
       where ur.role = 'hr_admin' and ur.revoked_at is null
         and (ur.company_id is null or ur.company_id = e.company_id) and (ur.country_code is null or ur.country_code = e.country_code)
      union all
      select ur.user_id, 'executive' from user_roles ur
       where ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null
    ) t
   where t.user_id is distinct from e.user_id
     and exists (select 1 from profiles pr where pr.id = t.user_id and pr.is_active and pr.account_status <> 'deactivated')
     and not exists (select 1 from employees e2 where e2.user_id = t.user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))
     and not exists (select 1 from notifications n where n.user_id = t.user_id and n.type = 'leave_executive_self_processed' and n.payload ->> 'dedupe_key' = lr.id::text)
   group by t.user_id;
end;
$$;
revoke all on function public._leave_notify_executive_self_leave(uuid) from public, anon, authenticated;

-- b. A change of manager moves the employee's waiting manager steps, in the same transaction as the change.
create or replace function public.employees_manager_change_moves_leave_steps()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_old_user uuid;
  m employees%rowtype;
  v_why text;
  a record;
begin
  if new.manager_id is not distinct from old.manager_id then return null; end if;
  if not hr_personal_adjustment_rules_on() then return null; end if;
  -- Round 2 (Q13): an executive's own leave never follows the reporting line; it stays with an all-companies CEO or CTO, or with HR.
  if new.user_id is not null and is_c_level(new.user_id, new.company_id) then return null; end if;
  -- v_old_user may be null (no manager before, or one with no account): then only the steps kept for HR with nobody assigned can move.
  select e.user_id into v_old_user from employees e where e.id = old.manager_id;

  if new.manager_id is null then
    v_why := 'This person''s manager was removed and no new manager is on record.';
  else
    select * into m from employees where id = new.manager_id;
    if not found or m.deleted_at is not null or m.employment_status = 'terminated' then
      v_why := 'This person''s new manager is not a current employee.';
    elsif m.user_id is null or not exists (select 1 from profiles pr where pr.id = m.user_id and pr.is_active and pr.account_status <> 'deactivated') then
      v_why := 'This person''s new manager has no active account to decide with.';
    elsif m.id = new.id or m.user_id = new.user_id then
      v_why := 'This person''s new manager is the person who sent the request.';
    end if;
  end if;

  for a in
    select ap.id, ap.entity_id, ap.approver_id
      from approvals ap
      join leave_requests lr on lr.id = ap.entity_id and lr.employee_id = new.id and lr.deleted_at is null
      join approval_workflow_steps s on s.workflow_id = ap.workflow_id and s.step_order = ap.step_order and s.approver_type = 'direct_manager'
     where ap.entity_type = 'leave_request' and ap.decision = 'pending'
       and ((ap.approver_id = v_old_user and not _leave_step_named_by_hr(ap.id, ap.approver_id))
            -- round 2: a step kept for HR with nobody assigned (no usable manager when it was sent, or after an earlier change)
            or (ap.approver_id is null and ap.reassignment_needed_at is not null))
     order by ap.id
       for update of ap
  loop
    if v_why is null then
      update approvals set approver_id = m.user_id, reassignment_needed_at = null, reassignment_reason = null, reviewer_basis = 'route:direct_manager' where id = a.id;
      insert into approval_reassignments (approval_id, leave_request_id, employee_id, company_id, kind, from_approver_id, to_approver_id, reason, actor_id)
      values (a.id, a.entity_id, new.id, new.company_id, 'manager_change', a.approver_id, m.user_id, 'The reporting manager changed while the request was waiting.', auth.uid());
    elsif a.approver_id is null then
      null; -- already kept for HR with nobody assigned: nothing to move and nothing new to record
    else
      update approvals set approver_id = null, reassignment_needed_at = now(), reviewer_basis = null,
             reassignment_reason = v_why || ' An HR Admin of the company can name a reviewer.' where id = a.id;
      insert into approval_reassignments (approval_id, leave_request_id, employee_id, company_id, kind, from_approver_id, to_approver_id, reason, actor_id)
      values (a.id, a.entity_id, new.id, new.company_id, 'needs_reassignment', v_old_user, null, v_why, auth.uid());
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public.employees_manager_change_moves_leave_steps() from public, anon, authenticated;
drop trigger if exists employees_manager_change_moves_leave_steps on public.employees;
create trigger employees_manager_change_moves_leave_steps after update of manager_id on public.employees
  for each row execute function public.employees_manager_change_moves_leave_steps();

-- c. An HR Admin of the employee's company names a reviewer for ONE waiting leave step that cannot be decided where it is.
create or replace function public.hr_reassign_leave_approval(p_approval_id uuid, p_reviewer_employee_id uuid, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  a approvals%rowtype;
  r employees%rowtype;
  v_reviewer_user uuid;
  v_reviewer_name text;
  v_block text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_denied constant text := 'You are not allowed to name a reviewer for this request.';
begin
  if auth.uid() is null then raise exception 'Sign in to name a reviewer.' using errcode = '42501'; end if;
  if not pcr_session_active() then raise exception 'This account is not active, so it cannot name a reviewer.' using errcode = '42501'; end if;
  -- The step's own lock first: the order a decision takes, so a decision and a reassignment at the same instant wait for each other.
  select * into a from approvals where id = p_approval_id for update;
  if found and a.entity_type = 'leave_request' then
    select e.* into r from leave_requests lr join employees e on e.id = lr.employee_id where lr.id = a.entity_id and lr.deleted_at is null;
  end if;
  -- one answer for "not found", "not a leave step" and "not yours": no probing
  if r.id is null or not has_role('hr_admin', r.company_id, r.country_code) then
    raise exception '%', v_denied using errcode = '42501';
  end if;
  if r.user_id = auth.uid() then
    raise exception 'You cannot name the reviewer of your own leave request. Another HR Admin of your company must do it.' using errcode = '42501';
  end if;
  if a.decision <> 'pending' then
    raise exception 'This request is no longer waiting for a decision, so its reviewer cannot be changed. Refresh the page.' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) < 5 then raise exception 'Enter why a reviewer is being named (at least 5 characters).' using errcode = '22023'; end if;
  if char_length(v_reason) > 500 then raise exception 'Keep the reason under 500 characters.' using errcode = '22023'; end if;

  select c.user_id, c.full_name into v_reviewer_user, v_reviewer_name from _leave_reviewer_candidates(r.id) c where c.employee_id = p_reviewer_employee_id;

  -- A repeat of a naming this person already made changes nothing more.
  if v_reviewer_user is not null and a.approver_id = v_reviewer_user and exists (
       select 1 from approval_reassignments h where h.approval_id = a.id and h.kind = 'hr_reassignment' and h.to_approver_id = v_reviewer_user and h.actor_id = auth.uid()
          and h.id = (select h2.id from approval_reassignments h2 where h2.approval_id = a.id order by h2.created_at desc, h2.id desc limit 1)) then
    return jsonb_build_object('approval_id', a.id, 'leave_request_id', a.entity_id, 'reviewer_name', v_reviewer_name, 'replayed', true);
  end if;

  v_block := _leave_step_block_reason(a.id);
  if v_block is null then
    raise exception 'This request is with %, who can still decide it. A reviewer is named only when the present one cannot act.',
      coalesce((select pr.full_name from profiles pr where pr.id = a.approver_id), 'its reviewer') using errcode = '22023';
  end if;

  if exists (select 1 from employees x where x.id = p_reviewer_employee_id and (x.id = r.id or x.user_id = r.user_id)) then
    raise exception 'The person who sent the request cannot review it. Choose someone else.' using errcode = '22023';
  end if;
  if exists (select 1 from employees x where x.id = p_reviewer_employee_id and x.user_id = auth.uid()) then
    raise exception 'You cannot name yourself: naming a reviewer gives no right to decide. Choose someone else.' using errcode = '22023';
  end if;
  -- Round 2 (Q13): for an executive's own leave the list holds only all-companies CEOs and CTOs, so nobody else can be named.
  if v_reviewer_user is null and is_c_level(r.user_id, r.company_id) then
    raise exception 'An executive''s own leave can only be decided by a different, active CEO or CTO for all companies. Choose one of them. If there is none, the request stays here until one is available: no other role can decide it.' using errcode = '22023';
  end if;
  if v_reviewer_user is null then
    raise exception 'Choose a current employee with an active account who is a CEO or CTO for this company, or who is above this person in the reporting line.' using errcode = '22023';
  end if;
  if v_reviewer_user is not distinct from a.approver_id then
    raise exception 'That person is the present reviewer and cannot act. Choose someone else.' using errcode = '22023';
  end if;

  update approvals set approver_id = v_reviewer_user, reassignment_needed_at = null, reassignment_reason = null, reviewer_basis = 'hr_named' where id = a.id;
  insert into approval_reassignments (approval_id, leave_request_id, employee_id, company_id, kind, from_approver_id, to_approver_id, reason, actor_id)
  values (a.id, a.entity_id, r.id, r.company_id, 'hr_reassignment', a.approver_id, v_reviewer_user, v_reason, auth.uid());
  return jsonb_build_object('approval_id', a.id, 'leave_request_id', a.entity_id, 'reviewer_name', v_reviewer_name, 'replayed', false);
end;
$$;
revoke all on function public.hr_reassign_leave_approval(uuid, uuid, text) from public, anon;
grant execute on function public.hr_reassign_leave_approval(uuid, uuid, text) to authenticated;

-- Internal: where one leave request stands while it waits (who it is with, and what HR still has to decide on it).
create or replace function public._leave_waiting_state(p_request_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  lr leave_requests%rowtype;
  a approvals%rowtype;
  v_block text;
  v_step jsonb;
  v_advance jsonb;
  v_exception jsonb;
  v_executive boolean;
  v_nameable boolean;
  v_reviewer text;
begin
  select * into lr from leave_requests where id = p_request_id and deleted_at is null;
  if not found then return null; end if;
  if lr.status in ('submitted', 'pending_approval') then
    select * into a from approvals where entity_type = 'leave_request' and entity_id = lr.id and decision = 'pending' order by step_order desc limit 1;
    if found then
      v_block := _leave_step_block_reason(a.id);
      -- Round 2 (Q13): who holds the request now, and what happens next, in words the requester, the reviewer and HR all read.
      select is_c_level(e.user_id, e.company_id) into v_executive from employees e where e.id = lr.employee_id;
      v_nameable := exists (select 1 from _leave_reviewer_candidates(lr.employee_id) c where c.user_id is distinct from a.approver_id);
      v_reviewer := (select pr.full_name from profiles pr where pr.id = a.approver_id);
      v_step := jsonb_build_object(
        'approval_id', a.id,
        'state', case when v_block is null then 'with_reviewer' else 'needs_reassignment' end,
        'reviewer_name', v_reviewer,
        'reason', v_block,
        'who_arranges', case when v_block is null then null else 'An HR Admin of the company can name a reviewer.' end,
        'owner', case when v_block is null then 'reviewer' else 'hr' end,
        'reviewer_rule', case when coalesce(v_executive, false) then 'global_executive' else 'line_or_executive' end,
        'can_be_named', v_block is not null and v_nameable,
        'next_action', case
          when v_block is null then coalesce(v_reviewer, 'The reviewer') || ' decides this request.'
          when v_nameable then 'An HR Admin of the company names a reviewer. The request is kept.'
          when coalesce(v_executive, false) then 'Nobody can decide it yet: an executive''s own leave needs a different, active CEO or CTO for all companies, and there is none. The request is kept with HR until one is available.'
          else 'Nobody can be named yet: there is no active CEO or CTO for the company and nobody above this person in the reporting line. The request is kept with HR until a manager is recorded for this person or such a person is available.' end);
    end if;
  end if;
  -- Both tables belong to migration 20270126000600, which is installed before this file.
  select jsonb_build_object('days', x.advance_days, 'status', x.status, 'decided_at', x.decided_at, 'decision_note', x.decision_note)
    into v_advance from leave_advance_agreements x where x.leave_request_id = lr.id;
  if v_advance is null and coalesce(lr.advance_days, 0) > 0 then
    v_advance := jsonb_build_object('days', lr.advance_days, 'status', 'requested', 'decided_at', null, 'decision_note', null);
  end if;
  select jsonb_build_object('status', x.status, 'reason', x.reason, 'recovery_days', x.recovery_days, 'usual_limit', x.usual_limit, 'decision_note', x.decision_note)
    into v_exception from recovery_limit_exceptions x where x.leave_request_id = lr.id;
  return jsonb_build_object(
    'request_id', lr.id, 'status', lr.status, 'waiting', lr.status in ('submitted', 'pending_approval'),
    'step', v_step, 'advance', v_advance, 'recovery_exception', v_exception,
    -- Remaining corrections (Q11, Q12): the second reviews of the request (kind, words, status; never a note). 20270126000600.
    'reviews', public.leave_request_review_states(lr.id));
end;
$$;
revoke all on function public._leave_waiting_state(uuid) from public, anon, authenticated;

-- Read for the people who handle one request: its requester, a person assigned a step of it, the manager line, HR Admin of the company.
create or replace function public.leave_request_waiting_state(p_request_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  e employees%rowtype;
begin
  if auth.uid() is null or not pcr_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select emp.* into e from leave_requests lr join employees emp on emp.id = lr.employee_id where lr.id = p_request_id and lr.deleted_at is null;
  if e.id is null or not (
       e.user_id = auth.uid()
       or exists (select 1 from approvals ap where ap.entity_type = 'leave_request' and ap.entity_id = p_request_id and ap.approver_id = auth.uid())
       or is_manager_of(e.id)
       or has_role('hr_admin', e.company_id, e.country_code)) then
    raise exception 'This leave request could not be found, or you may not see it.' using errcode = '42501';
  end if;
  return _leave_waiting_state(p_request_id) || jsonb_build_object(
    'mine', e.user_id = auth.uid(),
    'can_act_for_hr', e.user_id is distinct from auth.uid() and has_role('hr_admin', e.company_id, e.country_code));
end;
$$;
revoke all on function public.leave_request_waiting_state(uuid) from public, anon;
grant execute on function public.leave_request_waiting_state(uuid) to authenticated;

-- Read for My Leave: the signed-in person's own waiting requests, one entry each.
create or replace function public.my_leave_waiting_states()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_employee uuid;
begin
  if auth.uid() is null or not pcr_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select id into v_employee from employees where user_id = auth.uid() and deleted_at is null;
  return coalesce((
    select jsonb_agg(_leave_waiting_state(lr.id) order by lr.start_date, lr.id)
      from leave_requests lr
     where lr.employee_id = v_employee and lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')), '[]'::jsonb);
end;
$$;
revoke all on function public.my_leave_waiting_states() from public, anon;
grant execute on function public.my_leave_waiting_states() to authenticated;

-- Read for HR on Approvals: the waiting leave requests of the HR Admin's companies on which HR has something to do (name a reviewer, agree to
-- an advance, decide a Recovery Leave exception). Never the HR Admin's own request. With each one that needs a reviewer, the people who
-- can be named. An account that is HR Admin of no company gets an empty list.
create or replace function public.hr_leave_requests_waiting_on_hr()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not pcr_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(t.item order by t.start_date, t.id)
      from (
        select lr.id, lr.start_date,
               w.state || jsonb_build_object(
                 'employee_id', e.id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'company_id', e.company_id,
                 'leave_type_code', lr.leave_type_code, 'start_date', lr.start_date, 'end_date', lr.end_date, 'total_days', lr.total_days,
                 'reviewer_candidates', case when w.state #>> '{step,state}' = 'needs_reassignment' then coalesce((
                     select jsonb_agg(jsonb_build_object('employee_id', c.employee_id, 'name', c.full_name) order by c.full_name, c.employee_id)
                       from _leave_reviewer_candidates(e.id) c
                      where c.user_id <> auth.uid() and c.user_id::text is distinct from (select ap.approver_id::text from approvals ap where ap.id = (w.state #>> '{step,approval_id}')::uuid)), '[]'::jsonb)
                   else '[]'::jsonb end) as item
          from leave_requests lr
          join employees e on e.id = lr.employee_id
          cross join lateral (select _leave_waiting_state(lr.id) as state) w
         where lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')
           and e.user_id is distinct from auth.uid()
           and has_role('hr_admin', e.company_id, e.country_code)
           and (w.state #>> '{step,state}' = 'needs_reassignment' or w.state #>> '{advance,status}' = 'requested' or w.state #>> '{recovery_exception,status}' = 'requested')
      ) t), '[]'::jsonb);
end;
$$;
revoke all on function public.hr_leave_requests_waiting_on_hr() from public, anon;
grant execute on function public.hr_leave_requests_waiting_on_hr() to authenticated;

-- Read for My Leave: how the signed-in person's OWN leave is routed when they are a CEO or CTO of their company. Null for everyone else
-- (their route is the ordinary one). About the caller only.
--   {"kind":"auto"}            processed at once (a CEO or CTO for all companies; ordinary leave only)
--   {"kind":"person","name"}   waits with that all-companies CEO or CTO
--   {"kind":"needs_reviewer"}  kept; an HR Admin of the company names a reviewer
create or replace function public.my_leave_executive_route()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  e employees%rowtype;
  v_other uuid;
begin
  if auth.uid() is null or not pcr_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into e from employees where user_id = auth.uid() and deleted_at is null;
  if e.id is null or not is_c_level(auth.uid(), e.company_id) then return null; end if;
  if not hr_personal_adjustment_rules_on() or leave_is_global_executive(auth.uid()) then return jsonb_build_object('kind', 'auto'); end if;
  v_other := leave_other_global_executive(auth.uid());
  if v_other is null then return jsonb_build_object('kind', 'needs_reviewer'); end if;
  return jsonb_build_object('kind', 'person', 'name', (select pr.full_name from profiles pr where pr.id = v_other));
end;
$$;
revoke all on function public.my_leave_executive_route() from public, anon;
grant execute on function public.my_leave_executive_route() to authenticated;

-- ROUND 2 (installation review): explicit access for the internal helpers of this file. ------------------------------------------------------------
-- On the hosted project a new function is executable by anon, authenticated and service_role unless a migration says otherwise. The helpers
-- below are called only from inside this file's own SECURITY DEFINER functions (which run as the owner), so no API role needs to call them
-- directly: the service key loses the direct call as well. Documented exceptions that stay open to service_role because a trigger that runs as
-- the writer, or a scheduled job, reaches them: recovery_credit_position, recovery_waiting_message, leave_expected_total_days (row 94) and
-- hr_process_due_exits (row 93). Trigger functions are never called directly. Read-only check: supabase/manual-sql/hrb1_all_25_access_readonly.sql.
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (array[
    '_hr_correct_pay', '_leave_executive_reviewer_ok', '_leave_notify_executive_self_leave', '_leave_reviewer_candidates', '_leave_step_block_reason', '_leave_step_named_by_hr',
    '_leave_waiting_state', '_pay_allowance_total', '_pay_change_approver_names', '_pay_change_can_approve', '_pay_change_resolver_names', '_pay_change_view',
    '_pcr_can_apply', '_pcr_link_candidates', '_pcr_route', '_pcr_view', 'hr_personal_adjustment_rules_on', 'hr_user_owns_employee_record',
    'leave_is_global_executive', 'leave_other_global_executive']) loop
    execute format('revoke all on function %s from public, anon, service_role', f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype
             and p.proname = any (array['compensation_pay_change_caller']) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
end $$;

commit;
