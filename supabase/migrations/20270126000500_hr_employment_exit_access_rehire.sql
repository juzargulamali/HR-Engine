-- HR Batch 1, row 93 (R0B): employment end dates, access cutoff, exit-date correction and rehire. ADDITIVE and IDEMPOTENT, one transaction. Safe to run twice.
-- NO DATA CHANGES: no employee, ledger row, account, role or grant is altered by running this file. No scheduled job is added or activated.
--
-- WHY (audit findings PEOPLE-01, 04, 05, 06, 13; owner answers Q21, Q23, Q05)
--   * PEOPLE-01: saving any profile field on a leaver called terminate_employee(), which overwrote the stored last day with today and could forfeit Recovery Leave again.
--   * PEOPLE-04: ending employment was one option of the general profile form, took effect at once for any date (including a future one) and had no reason or confirmation.
--   * PEOPLE-06: leaving never touched the linked account.  PEOPLE-05: no rehire path.  PEOPLE-13: a missed scheduled exit had no record to be overdue against.
--
-- WHAT THIS ADDS
--   1. employment_exits: one record per exit (last day, a SEPARATE access cutoff instant, reason, who, what was applied and when). A FUTURE last day changes nothing until the
--      employee's own country calendar reaches the day AFTER the last day (hr_business_date, the same clock as scheduled job and pay changes). Cancelling a scheduled exit keeps the
--      row as 'cancelled' and leaves no effect behind.
--   2. employment_exit_corrections: a proposed change of a RECORDED last day. It takes effect only when a DIFFERENT authorised person approves it (HR Admin, CEO or CTO of the
--      employee's company; never the preparer, never the employee concerned). The original date stays on the correction row and in the audit trail.
--   3. employment_periods: the earlier employment period of a rehired person (dates, exit record, balances as they stood). Rehire posts NOTHING to any ledger, restores no forfeited
--      Recovery Leave, repeats no forfeiture and does not reactivate the account.
--   4. Functions (all SECURITY DEFINER, search_path = public, caller checked inside):
--        hr_exit_impact, hr_schedule_exit, hr_cancel_exit, hr_apply_exit_now            HR Admin of the employee's company, active account, never on oneself
--        hr_exit_correction_impact, hr_request_exit_correction, hr_withdraw_exit_correction   the same
--        hr_decide_exit_correction                                                     HR Admin / CEO / CTO of the company, active, not the preparer, not the employee
--        hr_rehire_employee, hr_reconcile_period_balance                               HR Admin of the company, active, never on oneself
--        record_rehire_access_review, account_rehire_review_state                      System Administrator, active, never on oneself
--        session_employment_check                                                      any signed-in person, for THEIR OWN due access cutoff only
--        hr_process_due_exits                                                          service role only (the existing /api/cron/employment-changes route)
--   5. Guards: employees_exit_guard (a signed-in session can no longer set or clear 'terminated', or change termination_date, by a plain table update: only the functions above do),
--      leave_requests_period_isolation (Annual Leave cannot be booked or approved while an earlier period's Annual balance is marked "payment not tracked").
--
-- FUNCTIONS REPLACED (complete successors, written from the latest installed definition; every earlier check is kept)
--   * terminate_employee(uuid, date)                <- 20261101000000. KEPT: not-found and HR Admin checks and their wording, status + forfeiture in one transaction. CHANGED: an employee
--       who is ALREADY terminated is left exactly as stored (no date overwrite, no second forfeiture); a future date is refused; nobody ends their own employment; an exit record is written.
--   * forfeit_recovery_leave_on_termination(uuid)   <- 20261101000000. KEPT: not-found, HR Admin and "is terminated" checks, the same ledger row. CHANGED: at most ONE forfeiture per
--       employment period (a repeat posts nothing even if a new credit appeared after the exit).
--   * set_account_status(uuid, account_status, text) <- 20261216000300. KEPT VERBATIM: System Administrator only, the two statuses, the reason rules, self refusal, the advisory lock,
--       the deactivation blockers, the same columns. ADDED: reactivation is refused while the person's employment has ended, and after a rehire until the access review is recorded.
--       Deactivation (including the immediate emergency suspension) is UNCHANGED.
--   * guard_employee_self_update()                  <- 20261009000000. KEPT VERBATIM. ADDED: inside the exit functions of this file only, the three employment columns they write
--       (employment_status, hire_date, termination_date) pass; needed because the independent reviewer of a correction may be a CEO or CTO who is not an HR Admin.
--   * guard_profiles_self_update()                  <- 20261216000300. KEPT VERBATIM. ADDED: one pass-through for the access cutoff applied by _hr_process_exit (a transaction-local
--       setting that no API caller can set), so the cutoff can be applied from the person's own session or from an HR Admin's "apply now".
--
--   * (round 2, section 2b) pay_session_active(), session_account_active(), has_role(), has_role_any_scope(), current_employee_id(), employee_private_fields(uuid): each KEPT
--       VERBATIM with ONE added condition, so an already open session ends at the access cutoff IN THE DATABASE (no processing, navigation or page check needed), and a rehired
--       person's old account gives nothing back until the new period has started and its access review is recorded. Details, the last-administrator continuity rule and what is
--       NOT closed here are in the header of section 2b.
--   * (round 2) set_account_status: reactivation is also refused while a passed access cutoff of an open exit stands (HR cancels the exit first).
--   * (round 2, rehire) New internal helpers _hr_annual_closing_entry_ids and _hr_annual_isolated_days; hr_reconcile_period_balance records the closing entries and the days carried
--       into the new period, and refuses a carry recorded by the same HR Admin who confirmed the balance. Nothing is posted, zeroed or repaired by this file.
--
--   * ACCESS LISTS: terminate_employee, forfeit_recovery_leave_on_termination and set_account_status were executable by PUBLIC (and so by anon), relying on their own checks to refuse.
--       The checks are kept and the lists are now explicit: signed-in people only. (round 2) Section 9 states the access list of EVERY function of this file in full, for all
--       four API roles, because a hosted database makes a new function executable by anon, authenticated and service_role by default: internal helpers get none of them;
--       hr_process_due_exits is the one legitimate service-role function (the existing cron route calls it).
--   * PREDECESSOR GUARD: before anything is created this file checks that each of the eleven functions it replaces is EXACTLY the definition it was written from, or its own successor (a second
--       run). On any other definition it stops and changes nothing, so a change made by someone else in between is never dropped silently.
--
-- DEPENDS ON every migration up to 20270126000200 (uses pay_session_active 20270120000100, account_deactivation_blockers 20261216000300, hr_business_date and _hr_lock_employee
--   20270115000100, write_audit_log). Does NOT depend on any Session B migration (20270126000100, 000300, 000400).
-- VERIFY: supabase/manual-sql/hrb1_r93_20_verify_readonly.sql (preflight: hrb1_r93_00_preflight_readonly.sql).
-- FORWARD RECOVERY: supabase/manual-sql/hrb1_r93_90_forward_recovery.sql switches the NEW behaviour off by moving forward: the scheduled run and the own-session check apply nothing,
--   nothing can be scheduled for today or later, and correction and rehire are not callable. It never restores an older function body: the PEOPLE-01 protection, the guards and every
--   recorded exit stay, and HR can still end employment whose last day has passed. Running THIS file again switches everything back on.
begin;

do $$
declare
  r record;
  v_fp text;
  v_bad text := '';
begin
  if to_regprocedure('public.pay_session_active()') is null or to_regprocedure('public.account_deactivation_blockers(uuid)') is null
     or to_regprocedure('public.hr_business_date(text,timestamptz)') is null or to_regprocedure('public._hr_lock_employee(uuid)') is null
     or to_regprocedure('public.write_audit_log()') is null or to_regclass('public.leave_balance_confirmations') is null then
    raise exception 'Install every migration up to 20270126000200 first (pay_session_active, account_deactivation_blockers, hr_business_date, _hr_lock_employee, leave_balance_confirmations). Nothing was changed.';
  end if;
  -- The eleven functions this file replaces must be EXACTLY the definitions it was written from (state BEFORE) or exactly its own successors (state INSTALLED, a second run). Anything
  -- else means another change replaced one of them in between: this file would silently drop that change, so it stops instead. The fingerprint is the md5 of the function body with
  -- runs of white space collapsed, the same method as R0A. The same table is in supabase/manual-sql/hrb1_r93_00_preflight_readonly.sql and hrb1_r93_20_verify_readonly.sql.
  for r in select * from (values
      ('public.terminate_employee(uuid,date)',                    '4ecba1d3ee24b271654afc0706881905', '3512dc161011c9eb6e4943094fe41b3c'),
      ('public.forfeit_recovery_leave_on_termination(uuid)',      '4fdc8394e9acdb5643d8660cce554a93', '4dd4000fae5df42da9cdb0dc98625992'),
      ('public.set_account_status(uuid,account_status,text)',     '3d739fc46db35f51aea3079eeeb2ee36', '07b0b992fbb5f58cf2cf98f2c78f9945'),
      ('public.guard_employee_self_update()',                     '84810e3dba0b81152ab5222eb62c407e', 'ca0579b6cf6c7c164ae03eebc40d691b'),
      ('public.guard_profiles_self_update()',                     '44e979db9aed5d8f8c5b8af56ea51921', '0fcdf0e64b0f5a53a50cef86cf95f047'),
      -- round 2: the five session helpers (section 2b)
      ('public.pay_session_active()',                             'cfec7d4d53ad5a4e8412fa2eda951fc4', '3365525185d9d253c6d7e73cda7ccbaf'),
      ('public.session_account_active()',                         'cfec7d4d53ad5a4e8412fa2eda951fc4', '3365525185d9d253c6d7e73cda7ccbaf'),
      ('public.has_role(app_role,uuid,text)',                     '0541e4785068a77c084c798c213fb2b7', 'ea01569207a7b4c50f2dfa68fbb36d2c'),
      ('public.has_role_any_scope(app_role)',                     'a32720675bdb9b4804b9022b5e2893ee', 'eb434da4f0f0cf3533c4f28767104a15'),
      ('public.current_employee_id()',                            'cf5d6d34f92645b07ed01613ea642646', 'd08a0a6e56a2b9bba18af5095720d98b'),
      ('public.employee_private_fields(uuid)',                    '4a0628780033caf6a6e79f674234ccab', 'f02e9ede7f0638f564e665c5999e23e8')
    ) as t(fn, fp_before, fp_installed)
  loop
    select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) into v_fp from pg_proc p where p.oid = to_regprocedure(r.fn);
    if v_fp is null or v_fp not in (r.fp_before, r.fp_installed) then
      v_bad := v_bad || format(' %s (found %s)', r.fn, coalesce(v_fp, 'no such function'));
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 'HR Batch 1 row 93 was written from other definitions of:%. Run supabase/manual-sql/hrb1_r93_00_preflight_readonly.sql and send the result. Nothing was changed.', v_bad;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.employment_exits (
  id                       uuid primary key default gen_random_uuid(),
  employee_id              uuid not null references public.employees(id),
  company_id               uuid not null references public.companies(id),
  last_day                 date not null,
  access_cutoff_at         timestamptz not null,
  time_zone                text not null,
  reason                   text not null check (length(btrim(reason)) > 0 and length(reason) <= 500),
  status                   text not null default 'scheduled' check (status in ('scheduled', 'effective', 'cancelled')),
  origin                   text not null default 'end_employment' check (origin in ('end_employment', 'earlier_form')),
  scheduled_by             uuid not null,
  scheduled_at             timestamptz not null default now(),
  effect_applied_at        timestamptz,
  effect_applied_by        uuid,            -- null when the scheduled run applied it
  forfeited_recovery_days  numeric(7,2),
  access_applied_at        timestamptz,
  access_applied_by        uuid,            -- null when the scheduled run applied it
  access_outcome           text check (access_outcome in ('deactivated', 'no_account', 'already_inactive')),
  access_user_id           uuid,
  access_blocker           text,            -- why the account could not be deactivated when the cutoff was reached (for HR and a System Administrator)
  access_checked_at        timestamptz,
  cancelled_at             timestamptz,
  cancelled_by             uuid,
  cancel_reason            text check (cancel_reason is null or (length(btrim(cancel_reason)) > 0 and length(cancel_reason) <= 500)),
  closed_by_rehire_at      timestamptz,
  check ((status = 'cancelled') = (cancelled_at is not null)),
  check (status <> 'effective' or effect_applied_at is not null),
  check ((access_applied_at is null) = (access_outcome is null))
);
create unique index if not exists employment_exits_one_open on public.employment_exits (employee_id) where status in ('scheduled', 'effective') and closed_by_rehire_at is null;
create index if not exists employment_exits_employee on public.employment_exits (employee_id, scheduled_at);
create index if not exists employment_exits_due on public.employment_exits (last_day) where status = 'scheduled';
-- Running this file again turns back ON whatever supabase/manual-sql/hrb1_r93_90_forward_recovery.sql switched off: the function bodies and grants are re-created further down, and
-- the recovery file's own insert guard is removed here. On a database where the recovery file never ran these two statements do nothing.
drop trigger if exists employment_exits_recovery_guard on public.employment_exits;
drop function if exists public.employment_exits_recovery_guard();

create table if not exists public.employment_exit_corrections (
  id                 uuid primary key default gen_random_uuid(),
  employee_id        uuid not null references public.employees(id),
  company_id         uuid not null references public.companies(id),
  exit_id            uuid references public.employment_exits(id),
  original_last_day  date not null,
  proposed_last_day  date not null,
  reason             text not null check (length(btrim(reason)) > 0 and length(reason) <= 500),
  status             text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'withdrawn')),
  prepared_by        uuid not null,
  prepared_at        timestamptz not null default now(),
  decided_by         uuid,
  decided_at         timestamptz,
  decision_note      text check (decision_note is null or length(decision_note) <= 500),
  check (proposed_last_day <> original_last_day),
  check ((status = 'pending') = (decided_at is null)),
  check (status not in ('approved', 'rejected') or (decided_by is not null and decided_by <> prepared_by))
);
create unique index if not exists employment_exit_corrections_one_pending on public.employment_exit_corrections (employee_id) where status = 'pending';
create index if not exists employment_exit_corrections_employee on public.employment_exit_corrections (employee_id, prepared_at);

create table if not exists public.employment_periods (
  id                            uuid primary key default gen_random_uuid(),
  employee_id                   uuid not null references public.employees(id),
  company_id                    uuid not null references public.companies(id),
  period_no                     integer not null check (period_no >= 1),
  start_date                    date not null,
  end_date                      date not null,
  exit_id                       uuid references public.employment_exits(id),
  exit_reason                   text,
  rehire_start_date             date not null,
  rehire_reason                 text not null check (length(btrim(rehire_reason)) > 0 and length(rehire_reason) <= 500),
  rehired_by                    uuid not null,
  rehired_at                    timestamptz not null default now(),
  annual_balance_at_rehire      numeric(7,2) not null,
  recovery_balance_at_rehire    numeric(7,2) not null,
  recovery_forfeited_days       numeric(7,2),
  -- 'none': the earlier period ended with exactly zero Annual Leave. 'payment_not_tracked': a balance (positive or negative) remains and nobody has recorded whether it was paid;
  -- it is isolated (cannot be spent) until HR and Finance reconcile it. Nothing is cleared or paid automatically (owner answer Q05).
  annual_balance_status         text not null check (annual_balance_status in ('none', 'payment_not_tracked', 'reconciled')),
  annual_reconciled_at          timestamptz,
  annual_reconciled_by          uuid,
  annual_reconciliation_note    text check (annual_reconciliation_note is null or length(annual_reconciliation_note) <= 500),
  annual_reconciliation_confirmation_id uuid,
  linked_user_id                uuid,
  access_review_required        boolean not null default false,
  access_reviewed_at            timestamptz,
  access_reviewed_by            uuid,
  access_review_note            text check (access_review_note is null or length(access_review_note) <= 500),
  access_review_snapshot        jsonb,
  unique (employee_id, period_no),
  check (end_date >= start_date and rehire_start_date > end_date),
  check ((annual_balance_status = 'reconciled') = (annual_reconciled_at is not null))
);
create index if not exists employment_periods_employee on public.employment_periods (employee_id, period_no);
-- (round 2) What the reconciliation of the earlier period's Annual Leave consisted of: the ledger entries HR's corrections posted between the rehire and the reconciliation (they
-- CLOSE the earlier period; the settlement of the new period counts them with the earlier period, not as leave taken in the new one), and how many of the earlier days, if any,
-- HR and Finance decided to carry into the new period.
alter table public.employment_periods add column if not exists annual_reconciliation_entry_ids uuid[];
alter table public.employment_periods add column if not exists annual_carried_days numeric(7,2);

alter table public.employment_exits enable row level security;
alter table public.employment_exit_corrections enable row level security;
alter table public.employment_periods enable row level security;

-- Read: HR Admin, CEO and CTO of the record's own company, with an active account. Nobody writes directly: every write is one of the functions below.
-- The employee concerned has NO read here (the reason for an exit is HR's record); their own session only ever calls session_employment_check().
do $$
declare t text;
begin
  foreach t in array array['employment_exits', 'employment_exit_corrections', 'employment_periods'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format($p$create policy %I on public.%I for select to authenticated using (
      public.pay_session_active() and (public.has_role('hr_admin', company_id) or public.has_role('ceo', company_id) or public.has_role('cto', company_id)))$p$, t || '_select', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('drop trigger if exists %I on public.%I', 'audit_' || t, t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.write_audit_log()', 'audit_' || t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 2. Guards
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- A signed-in session cannot end, restart or re-date employment by a plain table update (the general profile form, or a direct API call). A session with no JWT (migrations, seeds,
-- the SQL editor, the scheduled run) is never constrained, the same convention as the other employee guards. 'hrb1.exit_write' is transaction-local and set only inside the functions below.
create or replace function public.employees_exit_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or coalesce(current_setting('hrb1.exit_write', true), '') = 'on' then
    return new;
  end if;
  if new.employment_status is distinct from old.employment_status and (new.employment_status = 'terminated' or old.employment_status = 'terminated') then
    raise exception 'Employment is ended or restarted only through the End employment and Rehire steps on the employee profile. Nothing was saved.' using errcode = '42501';
  end if;
  if new.termination_date is distinct from old.termination_date then
    raise exception 'The last day of employment is changed only through the End employment and Correct exit date steps on the employee profile. Nothing was saved.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.employees_exit_guard() from public, anon, authenticated;
drop trigger if exists employees_exit_guard on public.employees;
create trigger employees_exit_guard before update on public.employees
  for each row when (old.employment_status is distinct from new.employment_status or old.termination_date is distinct from new.termination_date)
  execute function public.employees_exit_guard();

-- Successor of guard_employee_self_update (20261009000000), verbatim plus ONE narrowing: inside the exit functions of this file (transaction-local 'hrb1.exit_write', which no API
-- caller can set) the three employment columns those functions write (employment_status, hire_date, termination_date) are not treated as a self-service edit. Needed because the
-- independent reviewer of an exit-date correction may be the company's CEO or CTO, who is not an HR Admin. Every other column stays guarded exactly as before, flag or not.
create or replace function guard_employee_self_update()
returns trigger
language plpgsql
as $$
declare
  v_exit_write boolean := coalesce(current_setting('hrb1.exit_write', true), '') = 'on';   -- ADDED
begin
  -- Triggers fire regardless of role, unlike RLS — a trusted backend write
  -- (migration, seed, admin/service-role operation with no PostgREST JWT
  -- session) has auth.uid() = null and is never what this guard constrains.
  if auth.uid() is null or has_role('hr_admin', old.company_id) then
    return new;
  end if;

  if new.first_name is distinct from old.first_name
    or new.last_name is distinct from old.last_name
    or new.company_id is distinct from old.company_id
    or new.country_code is distinct from old.country_code
    or new.department_id is distinct from old.department_id
    or new.manager_id is distinct from old.manager_id
    or new.employee_number is distinct from old.employee_number
    or new.job_title is distinct from old.job_title
    or (not v_exit_write and new.employment_status is distinct from old.employment_status)   -- CHANGED: "not v_exit_write and"
    or new.employment_type is distinct from old.employment_type
    or (not v_exit_write and new.hire_date is distinct from old.hire_date)                   -- CHANGED: "not v_exit_write and"
    or (not v_exit_write and new.termination_date is distinct from old.termination_date)     -- CHANGED: "not v_exit_write and"
    or new.cost_center is distinct from old.cost_center
    or new.work_location is distinct from old.work_location
    or new.deleted_at is distinct from old.deleted_at
    or new.deleted_by is distinct from old.deleted_by
  then
    raise exception 'Only personal_email and phone can be self-updated — ask HR Admin to change anything else.';
  end if;

  return new;
end;
$$;

-- Successor of guard_profiles_self_update (20261216000300), verbatim plus the access-cutoff pass-through on the first line.
create or replace function guard_profiles_self_update()
returns trigger
language plpgsql
as $$
begin
  if auth.uid() is null or has_role('sys_admin') or coalesce(current_setting('hrb1.access_cutoff', true), '') = 'on' then   -- ADDED: the cutoff applied by _hr_process_exit
    return new;
  end if;

  if new.account_status is distinct from old.account_status
     and not (old.account_status = 'invited' and new.account_status = 'active') then
    raise exception 'account_status can only be changed by a System Administrator';
  end if;

  if new.email is distinct from old.email
    or new.is_active is distinct from old.is_active
    or new.status_reason is distinct from old.status_reason
    or new.status_changed_by is distinct from old.status_changed_by
    or new.status_changed_at is distinct from old.status_changed_at
  then
    raise exception 'Only full_name and locale can be self-updated — ask a System Administrator to change anything else.';
  end if;

  return new;
end;
$$;

-- Annual Leave of an earlier employment period that nobody has reconciled is isolated: it cannot be booked or approved in the new period. Reads employment_periods only.
create or replace function public.leave_requests_period_isolation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.leave_type_code is distinct from 'annual' then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if not (new.status = 'approved' and old.status is distinct from 'approved') then
      return new;
    end if;
  end if;
  if exists (select 1 from employment_periods p where p.employee_id = new.employee_id and p.annual_balance_status = 'payment_not_tracked') then
    raise exception 'Annual Leave from this person''s earlier employment period has not been reconciled (payment not tracked). HR and Finance reconcile it on the employee profile before Annual Leave can be booked or approved.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.leave_requests_period_isolation() from public, anon, authenticated;
drop trigger if exists leave_requests_period_isolation on public.leave_requests;
create trigger leave_requests_period_isolation before insert or update of status on public.leave_requests
  for each row execute function public.leave_requests_period_isolation();

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 2b. (round 2, QA R0B/R0C) AN OPEN SESSION ENDS AT THE CUTOFF, in the database, without waiting for processing or navigation
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- REPRODUCED before this block existed (packages/rls-tests/test/hr_exit_open_session.rls.test.ts): once HR's access cutoff had passed, a person who simply stayed signed in kept
-- every protected HR read, write, document and export until something PROCESSED the exit (the daily run, HR's Apply now, or their own next page load), and kept them indefinitely
-- when the account could not be deactivated (a continuity blocker). The account row only changes when the exit is processed, and every session check read the account row.
--
-- The rule now: the session helpers every policy, guard and function already ask answer from the EXIT RECORD as well. From the cutoff instant of an open exit (scheduled or in
-- force, not cancelled, not closed by a rehire) the signed-in person's session is treated as not active, whether or not anything has run, whether or not the account could be
-- deactivated, and whether or not the page check worked. An emergency suspension (set_account_status) keeps working as before and now also closes the own-record reads that only
-- asked current_employee_id().
--   pay_session_active(), session_account_active()   <- 20270120000100, 20270119000200. KEPT VERBATIM. ADDED: "and the caller's own access cutoff is not due".
--   has_role(role, company, country)                 <- 20260922000000. KEPT VERBATIM. ADDED: "and the caller's own access is not held" (see _hr_access_held below). It still
--                                                       answers for a DEACTIVATED account exactly as before (the account guards built on it keep their own wording).
--   has_role_any_scope(role)                         <- 20260929000000. KEPT VERBATIM. ADDED: the same.
--   current_employee_id()                            <- 20260922000000. KEPT VERBATIM. ADDED: the caller's session must be open (account active AND access not held), so the
--                                                       "my own record" policies and is_manager_of() close too, also for a suspended account that stayed signed in.
--   employee_private_fields(employee)                <- 20270119000100. KEPT VERBATIM. ADDED: "and the caller's own access cutoff is not due".
-- Roles, grants, company and country scope, and every active person's access are unchanged: for a signed-in person with an active account and no due cutoff each helper answers
-- exactly as before. A session with no signed-in person (migrations, the SQL editor, the scheduled run) was never answered true by these helpers and still is not.
--
-- CONTINUITY (the existing rule that the last active System Administrator is never deactivated is KEPT): when that person's own cutoff is due, has_role('sys_admin') and the
-- two active-session helpers keep answering true for them, so a successor can still be appointed in People & Access (the role tables refuse a session that is not active);
-- every other role they hold and their own-record access are closed like anyone else's. The exception ends by itself the moment another System Administrator is active. The other two blockers (the only CEO / CTO of a company, the only CEO / CTO approver of project budgets) keep the ACCOUNT from being deactivated, as
-- before, but give the open session nothing: a System Administrator appoints another holder, and the blocker is shown to HR BEFORE the cutoff (section 3, _hr_process_exit).
--
-- NOT CLOSED HERE (release hold, see the handoff): helpers of other modules that read the account row themselves (Sales crm_*, Inventory inv_*, Budget pbx_*, Chat chat_*,
-- JARVIS) close when the cutoff is PROCESSED or the account is suspended, as before; they do not read the exit record.
-- SWITCH: supabase/manual-sql/hrb1_r93_90_forward_recovery.sql replaces the bodies of _hr_access_held() (-> false) and _hr_session_open() (-> true): the five helpers then
-- answer exactly as they did before this migration, without any older function body being restored.

-- Is the signed-in person's access HELD by their own employment record? Two cases, both read from the record itself (indexed lookups through employees.user_id):
--   (a) the access cutoff of their open exit is due;
--   (b) they were rehired and the new period has not started yet (a future-dated rehire) or the fresh access review of the new period is not recorded yet. Without (b) a person
--       whose old account was never deactivated (a leaver from before this migration, or an account kept by a continuity blocker) would get every old role back the moment HR
--       recorded the rehire: the exit is closed by the rehire, so (a) no longer holds. Old access never carries into a new period by itself (owner answer Q23).
-- It answers false while _hr_process_exit is writing that very cutoff to the account row ('hrb1.access_cutoff', transaction-local, set only there and not settable through the
-- API): otherwise the existing inactive-session guard on profiles would refuse the person's own session the one write that deactivates their own account.
create or replace function public._hr_access_held()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and coalesce(current_setting('hrb1.access_cutoff', true), '') <> 'on'
     and exists (
       select 1 from public.employees e
        where e.user_id = auth.uid()
          and (exists (select 1 from public.employment_exits x
                        where x.employee_id = e.id and x.status in ('scheduled', 'effective') and x.closed_by_rehire_at is null and x.access_cutoff_at <= now())
            or exists (select 1 from public.employment_periods p
                        where p.employee_id = e.id and p.period_no = (select max(p2.period_no) from public.employment_periods p2 where p2.employee_id = e.id)
                          and ((p.access_review_required and p.access_reviewed_at is null) or p.rehire_start_date > public.hr_business_date(e.country_code, now())))));
$$;

-- Is the signed-in person's session open: an active account (the same test as pay_session_active) and no due cutoff.
create or replace function public._hr_session_open()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated')
     and not public._hr_access_held();
$$;

-- The one continuity exception: the signed-in person's cutoff is due, their account is still active, and no OTHER active System Administrator exists (the same test as the
-- first blocker of account_deactivation_blockers, 20261216000300).
create or replace function public._hr_last_admin_continuity()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and public._hr_access_held()
     and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status = 'active')
     and not exists (select 1 from public.user_roles ur join public.profiles p on p.id = ur.user_id
                      where ur.role = 'sys_admin' and ur.revoked_at is null and p.account_status = 'active' and p.is_active and ur.user_id <> auth.uid());
$$;

-- Successor of pay_session_active (20270120000100): verbatim plus the last line. Its access list (anon, authenticated) is not touched.
create or replace function public.pay_session_active()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated')
     and (not public._hr_access_held() or public._hr_last_admin_continuity());   -- ADDED
$$;

-- Successor of session_account_active (20270119000200): verbatim plus the last line. Its access list is not touched.
create or replace function public.session_account_active()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated')
     and (not public._hr_access_held() or public._hr_last_admin_continuity());   -- ADDED
$$;

-- Successor of has_role (20260922000000): verbatim plus the last line.
create or replace function has_role(p_role app_role, p_company_id uuid default null, p_country_code text default null)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from user_roles
    where user_id = auth.uid()
      and role = p_role
      and revoked_at is null
      and (company_id is null or company_id = p_company_id)
      and (country_code is null or country_code = p_country_code)
  )
  and (not public._hr_access_held() or (p_role = 'sys_admin' and public._hr_last_admin_continuity()));   -- ADDED
$$;

-- Successor of has_role_any_scope (20260929000000): verbatim plus the last clause.
create or replace function has_role_any_scope(p_role app_role)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from user_roles where user_id = auth.uid() and role = p_role and revoked_at is null)
     and not public._hr_access_held();   -- ADDED
$$;

-- Successor of current_employee_id (20260922000000): verbatim plus one condition.
create or replace function current_employee_id()
returns uuid
language sql stable security definer
as $$
  select id from employees where user_id = auth.uid() and deleted_at is null
     and public._hr_session_open()   -- ADDED
   limit 1;
$$;

-- Successor of employee_private_fields (20270119000100; personal e-mail, phone and date of birth): verbatim plus the line marked ADDED. It is the one HR reader that tests the
-- caller's account row itself instead of asking a helper, so it would otherwise stay open until the cutoff is processed. Its access list is not touched.
create or replace function public.employee_private_fields(p_employee_id uuid)
returns table (personal_email text, phone text, date_of_birth date)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select e.personal_email, e.phone, e.date_of_birth
  from public.employees e
  where e.id = p_employee_id
    and auth.uid() is not null
    and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated')
    and not public._hr_access_held()   -- ADDED
    and (
      (e.user_id = auth.uid() and e.deleted_at is null)
      or exists (
        select 1 from public.user_roles ur
        where ur.user_id = auth.uid() and ur.role = 'hr_admin' and ur.revoked_at is null
          and (ur.company_id is null or ur.company_id = e.company_id)
          and (ur.country_code is null or ur.country_code = e.country_code)
      )
    );
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 2c. (remaining corrections, Q21/Q23, PEOPLE-06) THE OTHER MODULES CLOSE AT THE CUTOFF TOO
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Demonstrated on the round 2 candidate (packages/rls-tests/test/hr_exit_open_session_modules.rls.test.ts): with the cutoff passed, nothing processed and the profile row
-- still active, an open session kept every Sales, Inventory, Budget, Projects / Operations, Chat and JARVIS read and write it had (10 of 10 probes). Section 2b closed the HR
-- records only: the other modules never ask has_role or pay_session_active. Their access helpers each read the account row themselves, all in one shape:
--     ... join profiles p on p.id = <grant>.user_id and p.is_active ...          (or: exists (select 1 from profiles p where p.id = <user> and p.is_active))
-- That shape is the shared boundary. Every module policy and every module function reaches the account row through one of the helpers listed below, so the smallest change
-- that closes them together is ONE added condition next to that read: "and not public._hr_account_held(p.id)". Nothing else in any helper changes: each is re-created from
-- its own installed definition (pg_get_functiondef) with that one condition added, so a helper that a later migration has changed keeps its later text.
--   * _hr_account_held(user) is _hr_access_held() for a named account: the same two cases (an open exit whose cutoff has passed; a rehire whose new period has not started
--     or whose access review is not recorded). It is asked about the account the helper is already reading, so the helpers that pick OTHER people (Finance for a budget
--     route, a project's operations manager, an eligible assignee) also stop choosing a person whose access has ended, exactly as they do once the account is deactivated.
--   * Immediate suspension is untouched: the helpers still read is_active first.
--   * Last-administrator continuity is untouched and stays minimal: that person keeps has_role('sys_admin') only (section 2b); no module access is kept for them.
--   * Stops, changing nothing, if a listed helper exists and does not have the shape above (it would otherwise be left open without anyone knowing).
--   * Repeatable: a helper that already carries the condition is left alone. Forward recovery switches _hr_account_held to "false" (no helper is touched again).
-- NOT covered here, listed for the owner (see the handoff): functions that read the account row inside a longer body for a purpose other than the caller's own access
-- (people directories, notification fan-out), user_is_active (approver resolution), and plpgsql bodies. No platform setting is changed.
create or replace function public._hr_account_held(p_user uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select p_user is not null
     and coalesce(current_setting('hrb1.access_cutoff', true), '') <> 'on'
     and exists (
       select 1 from public.employees e
        where e.user_id = p_user
          and (exists (select 1 from public.employment_exits x
                        where x.employee_id = e.id and x.status in ('scheduled', 'effective') and x.closed_by_rehire_at is null and x.access_cutoff_at <= now())
            or exists (select 1 from public.employment_periods p
                        where p.employee_id = e.id and p.period_no = (select max(p2.period_no) from public.employment_periods p2 where p2.employee_id = e.id)
                          and ((p.access_review_required and p.access_reviewed_at is null) or p.rehire_start_date > public.hr_business_date(e.country_code, now())))));
$$;
revoke all on function public._hr_account_held(uuid) from public, anon, authenticated;

do $modules$
declare
  v_names constant text[] := array[
    'crm_has_access', 'crm_has_any_access', 'crm_has_capability', 'crm_is_any_founder', 'crm_user_has_company_access', 'crm_accessible_company_ids',
    'inv_has_access', 'inv_has_any_access', 'inv_has_capability', 'inv_is_any_founder', 'inv_is_founder', 'inv_accessible_company_ids', 'inv_can_browse',
    'pbx_has_capability', 'pbx_has_any_access', 'pbx_accessible_company_ids', 'pbx_finance_company_ids', 'pbx_user_is_finance', 'pbx_route_approvers', 'pbx_project_person_ok',
    'proj_has_access', 'proj_has_any_access', 'proj_has_capability', 'proj_holds_assign_pm', 'proj_is_any_founder', 'proj_is_founder', 'proj_is_ops_manager',
    'proj_accessible_company_ids', 'proj_output_reviewer_pool', 'proj_is_team_head', 'proj_user_eligible', 'proj_user_is_participant', 'proj_site_technician_eligible',
    'ops_company_ids', 'chat_has_any_grant', 'chat_has_company_grant', 'chat_is_ops', 'jarvis_my_access'];
  f record;
  v_alias text;
  v_def text;
  v_new text;
begin
  for f in select p.oid, p.oid::regprocedure::text as sig, p.prosrc, p.prosecdef, l.lanname
             from pg_proc p join pg_language l on l.oid = p.prolang
            where p.pronamespace = 'public'::regnamespace and p.proname = any (v_names) order by 2
  loop
    continue when f.prosrc like '%_hr_account_held(%';
    v_alias := (regexp_match(f.prosrc, '(?:public\.)?profiles\s+(p|pr)\M'))[1];
    if f.lanname <> 'sql' or not f.prosecdef or v_alias is null or f.prosrc !~ ('\m' || v_alias || '\.is_active\M') then
      raise exception 'HR Batch 1 row 93 stopped: the access helper % does not read the account row in the form this migration knows, so it cannot be closed at the access cutoff here. Nothing was changed. Send this message back.', f.sig;
    end if;
    v_def := pg_get_functiondef(f.oid);
    v_new := regexp_replace(v_def, '\m' || v_alias || '\.is_active\M', v_alias || '.is_active and not public._hr_account_held(' || v_alias || '.id)', 'g');
    if v_new = v_def then
      raise exception 'HR Batch 1 row 93 stopped: the access helper % could not be given the access-cutoff condition. Nothing was changed. Send this message back.', f.sig;
    end if;
    execute v_new;
  end loop;
end
$modules$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 3. Internal helpers (no API grant)
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- The caller is a signed-in, ACTIVE HR Admin of the employee's own company and is not the employee. The same refusal for a missing employee, another company and a non-HR caller.
create or replace function public._hr_exit_assert(p_employee_id uuid, p_lock boolean)
returns public.employees
language plpgsql
security definer
set search_path = public
as $$
declare
  emp employees%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '28000'; end if;
  if not pay_session_active() then raise exception 'This account is not active, so it cannot manage the end of employment.' using errcode = '42501'; end if;
  if p_lock then
    emp := _hr_lock_employee(p_employee_id);
  else
    select * into emp from employees where id = p_employee_id;
  end if;
  if emp.id is null or emp.deleted_at is not null or not has_role('hr_admin', emp.company_id) then
    raise exception 'You are not allowed to manage the end of employment for this person.' using errcode = '42501';
  end if;
  if emp.user_id is not null and emp.user_id = auth.uid() then
    raise exception 'You cannot manage the end of your own employment. Another HR Admin must do it.' using errcode = '42501';
  end if;
  return emp;
end;
$$;
revoke all on function public._hr_exit_assert(uuid, boolean) from public, anon, authenticated;

create or replace function public._hr_exit_reason(p_reason text)
returns text
language plpgsql
immutable
as $$
begin
  if p_reason is null or length(btrim(p_reason)) = 0 then raise exception 'A reason is required.' using errcode = '22023'; end if;
  if length(p_reason) > 500 then raise exception 'The reason is too long (500 characters at most).' using errcode = '22023'; end if;
  return btrim(p_reason);
end;
$$;
revoke all on function public._hr_exit_reason(text) from public, anon, authenticated;

-- One Recovery Leave forfeiture per employment period: the same ledger row as before (a 'reversal' with source 'termination_forfeiture'), never a second one.
create or replace function public._hr_forfeit_recovery(p_employee_id uuid, p_actor uuid, p_txn_date date)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance numeric;
  v_since timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || p_employee_id::text));
  select coalesce(max(rehired_at), '-infinity'::timestamptz) into v_since from employment_periods where employee_id = p_employee_id;
  if exists (select 1 from comp_day_ledger where employee_id = p_employee_id and source = 'termination_forfeiture' and created_at > v_since) then
    return 0;
  end if;
  select coalesce(sum(days), 0) into v_balance from comp_day_ledger where employee_id = p_employee_id;
  if v_balance <= 0 then
    return 0;
  end if;
  insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, created_by)
  values (p_employee_id, p_txn_date, 'reversal', -v_balance, 'termination_forfeiture', 'employee', p_employee_id, p_actor);
  return v_balance;
end;
$$;
revoke all on function public._hr_forfeit_recovery(uuid, uuid, date) from public, anon, authenticated;

create or replace function public._hr_exit_json(x public.employment_exits)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'id', x.id, 'employee_id', x.employee_id, 'last_day', x.last_day, 'access_cutoff_at', x.access_cutoff_at, 'time_zone', x.time_zone, 'status', x.status,
    'effect_applied_at', x.effect_applied_at, 'forfeited_recovery_days', x.forfeited_recovery_days,
    'access_applied_at', x.access_applied_at, 'access_outcome', x.access_outcome, 'access_blocker', x.access_blocker, 'access_user_id', x.access_user_id);
$$;
revoke all on function public._hr_exit_json(public.employment_exits) from public, anon, authenticated;

-- THE one place an exit takes effect. Safe to call any number of times, from any path, at the same time: it locks the employee, then the exit, and re-reads both.
--   p_mode 'all'    the exit effect (once the employee's local date is AFTER the last day) and the access cutoff (once its instant is reached)
--          'access' the access cutoff only (the person's own session: it never ends its own employment or posts to a ledger)
--          'force'  as 'all', and the exit effect is applied now whatever the date (only terminate_employee uses it, for a last day of today or earlier)
-- Order: employees and the Recovery ledger first, the exit row next, the account LAST (once the caller's own account is inactive nothing else may be written by that session).
create or replace function public._hr_process_exit(p_exit_id uuid, p_at timestamptz, p_mode text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  x employment_exits%rowtype;
  emp employees%rowtype;
  v_employee uuid;
  v_today date;
  v_actor uuid := auth.uid();
  v_forfeited numeric;
  v_effect boolean := false;
  v_access text := null;
  v_blockers text[];
  v_status account_status;
  v_active boolean;
begin
  select employee_id into v_employee from employment_exits where id = p_exit_id;
  if v_employee is null then return jsonb_build_object('found', false); end if;
  emp := _hr_lock_employee(v_employee);
  select * into x from employment_exits where id = p_exit_id for update;
  if x.status = 'cancelled' or x.closed_by_rehire_at is not null then
    return jsonb_build_object('found', true, 'effect_applied', false, 'access', null, 'exit', _hr_exit_json(x));
  end if;
  v_today := hr_business_date(emp.country_code, p_at);

  if p_mode in ('all', 'force') and x.status = 'scheduled' and (p_mode = 'force' or v_today > x.last_day) then
    v_forfeited := 0;
    if emp.employment_status <> 'terminated' then
      perform set_config('hrb1.exit_write', 'on', true);
      update employees set employment_status = 'terminated', termination_date = x.last_day, updated_at = now(), updated_by = coalesce(v_actor, x.scheduled_by) where id = emp.id;
      perform set_config('hrb1.exit_write', '', true);
      v_forfeited := _hr_forfeit_recovery(emp.id, coalesce(v_actor, x.scheduled_by), v_today);
    end if;
    update employment_exits set status = 'effective', effect_applied_at = now(), effect_applied_by = v_actor, forfeited_recovery_days = v_forfeited where id = x.id returning * into x;
    v_effect := true;
  end if;

  if x.access_applied_at is null and x.access_cutoff_at <= p_at then
    if emp.user_id is null then
      v_access := 'no_account';
    else
      perform pg_advisory_xact_lock(hashtext('profiles:set_account_status'));   -- the same lock as set_account_status, so two deactivations see each other
      select account_status, is_active into v_status, v_active from profiles where id = emp.user_id;
      if not found then
        v_access := 'no_account';
      elsif v_status = 'deactivated' and not v_active then
        v_access := 'already_inactive';
      else
        v_blockers := account_deactivation_blockers(emp.user_id);
        if coalesce(array_length(v_blockers, 1), 0) > 0 then
          v_access := 'blocked';
        else
          v_access := 'deactivated';
        end if;
      end if;
    end if;
    if v_access = 'blocked' then
      update employment_exits set access_blocker = v_blockers[1], access_checked_at = now() where id = x.id returning * into x;
    else
      update employment_exits set access_applied_at = now(), access_applied_by = v_actor, access_outcome = v_access, access_user_id = emp.user_id, access_blocker = null, access_checked_at = now()
       where id = x.id returning * into x;
      if v_access = 'deactivated' then
        perform set_config('hrb1.access_cutoff', 'on', true);
        update profiles
           set account_status = 'deactivated', is_active = false, status_reason = 'Employment ended: the access cutoff set by HR was reached.',
               status_changed_by = x.scheduled_by, status_changed_at = now()
         where id = emp.user_id;
        perform set_config('hrb1.access_cutoff', '', true);
      end if;
    end if;
  elsif x.access_applied_at is null and emp.user_id is not null then
    -- ADDED (round 2): BEFORE the cutoff. Record what would stop the account being deactivated when the cutoff comes (or clear it once resolved), so HR sees the blocker in time
    -- on the profile and under Alerts and a System Administrator can resolve it. The account, the roles and the exit itself are not touched.
    v_blockers := '{}'::text[];
    if exists (select 1 from profiles where id = emp.user_id and is_active and account_status <> 'deactivated') then
      v_blockers := account_deactivation_blockers(emp.user_id);
    end if;
    if x.access_blocker is distinct from v_blockers[1] then
      update employment_exits set access_blocker = v_blockers[1], access_checked_at = now() where id = x.id returning * into x;
    end if;
  end if;

  return jsonb_build_object('found', true, 'effect_applied', v_effect, 'access', v_access, 'exit', _hr_exit_json(x));
end;
$$;
revoke all on function public._hr_process_exit(uuid, timestamptz, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 4. Ending employment (HR Admin)
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- READ-ONLY. What ending employment on p_last_day would touch, as it stands now. Counts, dates and names of things only; no pay, no document contents.
create or replace function public.hr_exit_impact(p_employee_id uuid, p_last_day date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  emp employees%rowtype;
  v_tz text;
  v_today date;
  v_day date;
  x employment_exits%rowtype;
  v_equipment integer := null;
begin
  emp := _hr_exit_assert(p_employee_id, false);
  v_tz := hr_business_time_zone(emp.country_code);
  v_today := hr_business_date(emp.country_code, now());
  select * into x from employment_exits where employee_id = emp.id and status in ('scheduled', 'effective') and closed_by_rehire_at is null;
  v_day := coalesce(p_last_day, x.last_day, emp.termination_date, v_today);
  if to_regclass('public.inv_units') is not null then
    execute 'select count(*)::int from inv_units u where u.employee_id = $1 and u.custody_kind = ''employee'' and u.lifecycle <> ''retired''' into v_equipment using emp.id;
  end if;
  return jsonb_build_object(
    'employee', jsonb_build_object('id', emp.id, 'status', emp.employment_status, 'hire_date', emp.hire_date, 'termination_date', emp.termination_date, 'country_code', emp.country_code),
    'time_zone', v_tz, 'local_today', v_today, 'last_day', v_day,
    'takes_effect_on', v_day + 1, 'takes_effect_now', v_today > v_day,
    'default_access_cutoff_at', ((v_day + 1)::timestamp at time zone v_tz),
    'open_exit', case when x.id is null then null else _hr_exit_json(x) end,
    'recovery_days_to_forfeit', greatest((select coalesce(sum(days), 0) from comp_day_ledger where employee_id = emp.id), 0),
    'annual_leave_balance', (select coalesce(sum(amount_days), 0) from leave_ledger where employee_id = emp.id and leave_type_code = 'annual'),
    'leave_after_last_day', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'leave_type_code', r.leave_type_code, 'start_date', r.start_date, 'end_date', r.end_date, 'total_days', r.total_days, 'status', r.status) order by r.start_date)
        from leave_requests r
       where r.employee_id = emp.id and r.deleted_at is null and r.status in ('submitted', 'pending_approval', 'approved') and r.end_date > v_day), '[]'::jsonb),
    'assets_outstanding', coalesce((
      select jsonb_agg(jsonb_build_object('asset_tag', a.asset_tag, 'category', a.category, 'issued_date', aa.issued_date) order by aa.issued_date, a.asset_tag)
        from asset_assignments aa join assets a on a.id = aa.asset_id where aa.employee_id = emp.id and aa.returned_date is null), '[]'::jsonb),
    'equipment_held', v_equipment,
    'account', case when emp.user_id is null then jsonb_build_object('linked', false)
      else (select jsonb_build_object('linked', true, 'status', p.account_status::text, 'active', p.is_active) from profiles p where p.id = emp.user_id) end,
    'access_blockers', case when emp.user_id is null then '[]'::jsonb else to_jsonb(account_deactivation_blockers(emp.user_id)) end,
    'roles', case when emp.user_id is null then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('role', ur.role::text, 'company', co.legal_name) order by ur.role::text, co.legal_name nulls first)
        from user_roles ur left join companies co on co.id = ur.company_id where ur.user_id = emp.user_id and ur.revoked_at is null), '[]'::jsonb) end,
    'pending_approvals', case when emp.user_id is null then 0 else (select count(*)::int from approvals a where a.approver_id = emp.user_id and a.decision = 'pending') end,
    'direct_reports', (select count(*)::int from employees r where r.manager_id = emp.id and r.deleted_at is null and r.employment_status <> 'terminated'),
    'scheduled_changes', (select count(*)::int from employee_career_events ev where ev.employee_id = emp.id and ev.applied_at is null and ev.dismissed_at is null)
  );
end;
$$;
revoke all on function public.hr_exit_impact(uuid, date) from public, anon;
grant execute on function public.hr_exit_impact(uuid, date) to authenticated;

-- Record the exit. A last day already past (by the employee's own calendar) takes effect in the same transaction; a later one waits. The access cutoff defaults to the end of the
-- last day in the employee's country time zone (local midnight). Retry-safe: the same request again returns the same record and posts nothing.
create or replace function public.hr_schedule_exit(p_employee_id uuid, p_last_day date, p_access_cutoff_at timestamptz, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  emp employees%rowtype;
  x employment_exits%rowtype;
  v_reason text;
  v_tz text;
  v_cutoff timestamptz;
  v_id uuid;
  v_res jsonb;
begin
  emp := _hr_exit_assert(p_employee_id, true);
  v_reason := _hr_exit_reason(p_reason);
  if p_last_day is null then raise exception 'Enter the last day of employment.' using errcode = '22023'; end if;
  v_tz := hr_business_time_zone(emp.country_code);
  v_cutoff := coalesce(p_access_cutoff_at, ((p_last_day + 1)::timestamp at time zone v_tz));

  select * into x from employment_exits where employee_id = emp.id and status in ('scheduled', 'effective') and closed_by_rehire_at is null;
  if found then
    if x.last_day = p_last_day and x.access_cutoff_at = v_cutoff and x.reason = v_reason then
      return jsonb_build_object('status', x.status, 'replayed', true, 'effect_applied', false, 'access', null, 'exit', _hr_exit_json(x));
    end if;
    if x.status = 'scheduled' then
      raise exception 'An exit is already scheduled for this person (last day %). Cancel it before recording a different one.', x.last_day using errcode = '22023';
    end if;
  end if;
  if emp.employment_status = 'terminated' then
    raise exception 'This person''s employment has already ended. To change the recorded last day, use Correct exit date.' using errcode = '22023';
  end if;
  if p_last_day < emp.hire_date then
    raise exception 'The last day cannot be before the start date (%).', emp.hire_date using errcode = '22023';
  end if;

  insert into employment_exits (employee_id, company_id, last_day, access_cutoff_at, time_zone, reason, scheduled_by)
  values (emp.id, emp.company_id, p_last_day, v_cutoff, v_tz, v_reason, auth.uid())
  returning id into v_id;
  v_res := _hr_process_exit(v_id, now(), 'all');
  return v_res || jsonb_build_object('status', v_res -> 'exit' ->> 'status', 'replayed', false);
end;
$$;
revoke all on function public.hr_schedule_exit(uuid, date, timestamptz, text) from public, anon;
grant execute on function public.hr_schedule_exit(uuid, date, timestamptz, text) to authenticated;

-- Cancel a scheduled exit before it takes effect. The row stays as 'cancelled' (history); nothing else was changed by scheduling, so nothing is left behind. An access cutoff that
-- was set EARLIER than the last day and has already been applied is not undone here: a System Administrator reactivates the account (the result says so).
create or replace function public.hr_cancel_exit(p_exit_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  x employment_exits%rowtype;
  v_employee uuid;
  v_reason text;
begin
  select employee_id into v_employee from employment_exits where id = p_exit_id;   -- an unlocked read, only to know whose lock to take first
  perform _hr_exit_assert(v_employee, true);
  v_reason := _hr_exit_reason(p_reason);
  select * into x from employment_exits where id = p_exit_id for update;
  if x.status = 'cancelled' then
    return jsonb_build_object('status', 'cancelled', 'replayed', true, 'access_already_removed', x.access_outcome is not distinct from 'deactivated', 'exit', _hr_exit_json(x));
  end if;
  if x.status = 'effective' then
    raise exception 'This exit has already taken effect, so it cannot be cancelled. Use Correct exit date, or Rehire if the person is returning.' using errcode = '22023';
  end if;
  update employment_exits set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = v_reason where id = x.id returning * into x;
  return jsonb_build_object('status', 'cancelled', 'replayed', false, 'access_already_removed', x.access_outcome is not distinct from 'deactivated', 'exit', _hr_exit_json(x));
end;
$$;
revoke all on function public.hr_cancel_exit(uuid, text) from public, anon;
grant execute on function public.hr_cancel_exit(uuid, text) to authenticated;

-- HR's "apply now": applies whatever is DUE on this exit at this moment (never anything early). The catch-up for a missed scheduled run.
create or replace function public.hr_apply_exit_now(p_exit_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_employee uuid;
begin
  select employee_id into v_employee from employment_exits where id = p_exit_id;
  perform _hr_exit_assert(v_employee, true);
  return _hr_process_exit(p_exit_id, now(), 'all');
end;
$$;
revoke all on function public.hr_apply_exit_now(uuid) from public, anon;
grant execute on function public.hr_apply_exit_now(uuid) to authenticated;

-- The scheduled run (service role only; called by the existing /api/cron/employment-changes route, no new schedule). Each exit in its own sub-transaction: one failure never undoes
-- or blocks the others, and the next run tries it again. `p_at` exists so a test can name the instant; the route never passes it.
create or replace function public.hr_process_due_exits(p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_res jsonb;
  v_effects integer := 0;
  v_access integer := 0;
  v_failed integer := 0;
  v_blocked jsonb := '[]'::jsonb;
  v_users jsonb := '[]'::jsonb;
  v_failures jsonb := '[]'::jsonb;
  v_ahead jsonb := '[]'::jsonb;   -- ADDED (round 2)
begin
  perform set_config('lock_timeout', '10s', true);
  for r in
    select x.id, x.employee_id
      from employment_exits x join employees em on em.id = x.employee_id
     where x.closed_by_rehire_at is null and x.status in ('scheduled', 'effective')
       -- CHANGED (round 2): every open exit whose access is not yet removed is visited, due or not, so that a blocker is recorded BEFORE the cutoff (nothing else is done early)
       and ((x.status = 'scheduled' and hr_business_date(em.country_code, p_at) > x.last_day) or x.access_applied_at is null)
     order by x.last_day, x.scheduled_at
  loop
    begin
      v_res := _hr_process_exit(r.id, p_at, 'all');
      if (v_res ->> 'effect_applied')::boolean then v_effects := v_effects + 1; end if;
      if v_res ->> 'access' = 'deactivated' then
        v_access := v_access + 1;
        v_users := v_users || to_jsonb(v_res -> 'exit' ->> 'access_user_id');
      elsif v_res ->> 'access' = 'blocked' then
        v_blocked := v_blocked || jsonb_build_object('exit_id', r.id, 'employee_id', r.employee_id, 'reason', v_res -> 'exit' ->> 'access_blocker');
      elsif v_res ->> 'access' is null and v_res -> 'exit' ->> 'access_blocker' is not null and v_res -> 'exit' ->> 'access_applied_at' is null then
        v_ahead := v_ahead || jsonb_build_object('exit_id', r.id, 'employee_id', r.employee_id, 'access_cutoff_at', v_res -> 'exit' -> 'access_cutoff_at', 'reason', v_res -> 'exit' ->> 'access_blocker');
      end if;
    exception when others then
      v_failed := v_failed + 1;
      v_failures := v_failures || jsonb_build_object('exit_id', r.id, 'employee_id', r.employee_id, 'sqlstate', sqlstate, 'message', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('ran_at', p_at, 'effects_applied', v_effects, 'access_removed', v_access, 'deactivated_user_ids', v_users, 'access_blocked', v_blocked, 'failed', v_failed, 'failures', v_failures,
                            'access_blocked_ahead', v_ahead);
end;
$$;
revoke all on function public.hr_process_due_exits(timestamptz) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.hr_process_due_exits(timestamptz) to service_role;
  end if;
end $$;

-- A signed-in person's own session, on each page load of the app shell: applies THEIR OWN access cutoff if its time has come (nothing else, and nothing for anyone else), then says
-- whether the account is active. One indexed lookup in the ordinary case. This is a courtesy (the "Your access has ended" page and the sign-in block), NOT the gate: section 2b
-- closes the session in the database from the cutoff instant whether or not this function is ever called.
create or replace function public.session_employment_check()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exit uuid;
  v_res jsonb := null;
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '28000'; end if;
  select x.id into v_exit
    from employment_exits x join employees e on e.id = x.employee_id
   where e.user_id = auth.uid() and e.deleted_at is null and x.closed_by_rehire_at is null and x.status in ('scheduled', 'effective')
     and x.access_applied_at is null and x.access_cutoff_at <= now()
   limit 1;
  if v_exit is not null then
    v_res := _hr_process_exit(v_exit, now(), 'access');
  end if;
  -- CHANGED (round 2): 'active' is false from the cutoff instant even when the account could not be deactivated (pay_session_active reads the exit record). ADDED: whether the
  -- account row itself is still active (the sign-in block is placed only when it is not), whether access is held by the employment record (cutoff due, or rehired and not yet started or reviewed), and the last-administrator continuity case.
  return jsonb_build_object('active', pay_session_active(), 'cutoff_applied', coalesce(v_res ->> 'access', '') = 'deactivated', 'user_id', auth.uid(),
    'account_active', exists (select 1 from profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated'),
    'access_held', _hr_access_held(), 'continuity_admin', _hr_last_admin_continuity());
end;
$$;
revoke all on function public.session_employment_check() from public, anon;
grant execute on function public.session_employment_check() to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 5. Successors: terminate_employee, forfeit_recovery_leave_on_termination
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function forfeit_recovery_leave_on_termination(p_employee_id uuid)
returns table(forfeited_days numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
  v_country text;
  v_employment_status employment_status;
begin
  select company_id, country_code, employment_status into v_company_id, v_country, v_employment_status
  from employees where id = p_employee_id;
  if v_company_id is null then
    raise exception 'Employee % not found', p_employee_id;
  end if;

  if not has_role('hr_admin', v_company_id) then
    raise exception 'Only HR Admin may forfeit recovery leave on termination';
  end if;

  if v_employment_status is distinct from 'terminated' then
    raise exception 'Employee % is not marked terminated', p_employee_id;
  end if;

  -- CHANGED: at most one forfeiture per employment period (see _hr_forfeit_recovery); a repeat returns 0 and posts nothing.
  forfeited_days := _hr_forfeit_recovery(p_employee_id, auth.uid(), hr_business_date(v_country, now()));
  return next;
end;
$$;

create or replace function terminate_employee(p_employee_id uuid, p_termination_date date default current_date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  emp employees%rowtype;
  v_tz text;
  v_id uuid;
begin
  select * into emp from employees where id = p_employee_id and deleted_at is null for update;
  if emp.id is null then
    raise exception 'Employee % not found', p_employee_id;
  end if;

  if not has_role('hr_admin', emp.company_id) then
    raise exception 'Only HR Admin may terminate an employee';
  end if;

  -- CHANGED (PEOPLE-01): a person who has already left is left exactly as stored. No date is overwritten and nothing is forfeited again.
  if emp.employment_status = 'terminated' then
    return;
  end if;

  if not pay_session_active() then
    raise exception 'This account is not active, so it cannot end employment.' using errcode = '42501';
  end if;
  if emp.user_id is not null and emp.user_id = auth.uid() then
    raise exception 'You cannot manage the end of your own employment. Another HR Admin must do it.' using errcode = '42501';
  end if;
  if p_termination_date is null then
    raise exception 'Enter the last day of employment.' using errcode = '22023';
  end if;
  -- CHANGED (PEOPLE-04): a future last day never ends employment early through this function.
  if p_termination_date > hr_business_date(emp.country_code, now()) then
    raise exception 'A future last day is recorded with End employment on the employee profile, so that employment and access continue until then. Nothing was changed.' using errcode = '22023';
  end if;
  if exists (select 1 from employment_exits where employee_id = emp.id and status = 'scheduled' and closed_by_rehire_at is null) then
    raise exception 'An exit is already scheduled for this person. Apply or cancel it on the employee profile.' using errcode = '22023';
  end if;

  v_tz := hr_business_time_zone(emp.country_code);
  insert into employment_exits (employee_id, company_id, last_day, access_cutoff_at, time_zone, reason, origin, scheduled_by)
  values (emp.id, emp.company_id, p_termination_date, ((p_termination_date + 1)::timestamp at time zone v_tz), v_tz, 'Ended without the End employment step (no reason recorded).', 'earlier_form', auth.uid())
  returning id into v_id;
  -- status + forfeiture in this same transaction, as before
  perform _hr_process_exit(v_id, now(), 'force');
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 6. Correcting a recorded last day: prepared by HR, decided by a different authorised person
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Who may review: an ACTIVE HR Admin, CEO or CTO of the employee's company who is neither the preparer nor the employee concerned.
create or replace function public._hr_exit_correction_reviewers(p_company_id uuid, p_prepared_by uuid, p_employee_user uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(distinct ur.user_id)::int
    from user_roles ur join profiles p on p.id = ur.user_id and p.is_active and p.account_status <> 'deactivated'
   where ur.revoked_at is null and ur.role in ('hr_admin', 'ceo', 'cto') and ur.country_code is null and (ur.company_id is null or ur.company_id = p_company_id)
     and ur.user_id is distinct from p_prepared_by and ur.user_id is distinct from p_employee_user;
$$;
revoke all on function public._hr_exit_correction_reviewers(uuid, uuid, uuid) from public, anon, authenticated;

-- READ-ONLY preview of a correction.
create or replace function public.hr_exit_correction_impact(p_employee_id uuid, p_new_last_day date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  emp employees%rowtype;
  x employment_exits%rowtype;
  v_from date;
  v_to date;
begin
  emp := _hr_exit_assert(p_employee_id, false);
  select * into x from employment_exits where employee_id = emp.id and status = 'effective' and closed_by_rehire_at is null;
  v_from := least(emp.termination_date, p_new_last_day);
  v_to := greatest(emp.termination_date, p_new_last_day);
  return jsonb_build_object(
    'current_last_day', emp.termination_date, 'proposed_last_day', p_new_last_day,
    'difference_days', case when emp.termination_date is null or p_new_last_day is null then null else p_new_last_day - emp.termination_date end,
    'local_today', hr_business_date(emp.country_code, now()), 'hire_date', emp.hire_date, 'country_code', emp.country_code,
    'recovery_forfeited_days', x.forfeited_recovery_days,
    'leave_in_changed_days', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'leave_type_code', r.leave_type_code, 'start_date', r.start_date, 'end_date', r.end_date, 'total_days', r.total_days, 'status', r.status) order by r.start_date)
        from leave_requests r
       where r.employee_id = emp.id and r.deleted_at is null and r.status in ('submitted', 'pending_approval', 'approved') and r.end_date > v_from and r.start_date <= v_to), '[]'::jsonb),
    -- (remaining corrections) the true-up of THIS exit only; an earlier exit's record is not shown as if it were this one's
    'poland_true_up_recorded_for', (select t.termination_date from poland_termination_leave_reconciliations t where t.id = public._hr_poland_reconciliation_id(emp.id)),
    'pending', (select jsonb_build_object('id', c.id, 'proposed_last_day', c.proposed_last_day, 'prepared_at', c.prepared_at) from employment_exit_corrections c where c.employee_id = emp.id and c.status = 'pending'),
    'eligible_reviewers', _hr_exit_correction_reviewers(emp.company_id, auth.uid(), emp.user_id)
  );
end;
$$;
revoke all on function public.hr_exit_correction_impact(uuid, date) from public, anon;
grant execute on function public.hr_exit_correction_impact(uuid, date) to authenticated;

create or replace function public.hr_request_exit_correction(p_employee_id uuid, p_new_last_day date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  emp employees%rowtype;
  c employment_exit_corrections%rowtype;
  v_reason text;
  v_exit uuid;
  v_id uuid;
begin
  emp := _hr_exit_assert(p_employee_id, true);
  v_reason := _hr_exit_reason(p_reason);
  if emp.employment_status <> 'terminated' or emp.termination_date is null then
    raise exception 'Only a recorded last day can be corrected. For a scheduled exit, cancel it and record it again.' using errcode = '22023';
  end if;
  if p_new_last_day is null then raise exception 'Enter the corrected last day.' using errcode = '22023'; end if;
  select * into c from employment_exit_corrections where employee_id = emp.id and status = 'pending';
  if found then
    if c.proposed_last_day = p_new_last_day and c.reason = v_reason and c.prepared_by = auth.uid() then
      return jsonb_build_object('status', 'pending', 'replayed', true, 'correction_id', c.id);
    end if;
    raise exception 'A correction of this last day is already waiting for review. It must be decided or withdrawn first.' using errcode = '22023';
  end if;
  if p_new_last_day = emp.termination_date then raise exception 'That is already the recorded last day.' using errcode = '22023'; end if;
  if p_new_last_day < emp.hire_date then raise exception 'The last day cannot be before the start date (%).', emp.hire_date using errcode = '22023'; end if;
  if p_new_last_day >= hr_business_date(emp.country_code, now()) then
    raise exception 'A corrected last day must already have passed. If the person is still employed or is returning, use Rehire instead.' using errcode = '22023';
  end if;
  select id into v_exit from employment_exits where employee_id = emp.id and status = 'effective' and closed_by_rehire_at is null;
  insert into employment_exit_corrections (employee_id, company_id, exit_id, original_last_day, proposed_last_day, reason, prepared_by)
  values (emp.id, emp.company_id, v_exit, emp.termination_date, p_new_last_day, v_reason, auth.uid())
  returning id into v_id;
  return jsonb_build_object('status', 'pending', 'replayed', false, 'correction_id', v_id,
    'eligible_reviewers', _hr_exit_correction_reviewers(emp.company_id, auth.uid(), emp.user_id));
end;
$$;
revoke all on function public.hr_request_exit_correction(uuid, date, text) from public, anon;
grant execute on function public.hr_request_exit_correction(uuid, date, text) to authenticated;

-- The preparer (or another HR Admin of the company) takes a pending correction back. Nothing else changes.
create or replace function public.hr_withdraw_exit_correction(p_correction_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c employment_exit_corrections%rowtype;
  v_employee uuid;
begin
  select employee_id into v_employee from employment_exit_corrections where id = p_correction_id;
  perform _hr_exit_assert(v_employee, true);
  select * into c from employment_exit_corrections where id = p_correction_id for update;
  if c.status = 'withdrawn' then return jsonb_build_object('status', 'withdrawn', 'replayed', true); end if;
  if c.status <> 'pending' then raise exception 'This correction has already been decided.' using errcode = '22023'; end if;
  update employment_exit_corrections set status = 'withdrawn', decided_by = auth.uid(), decided_at = now() where id = c.id;
  return jsonb_build_object('status', 'withdrawn', 'replayed', false);
end;
$$;
revoke all on function public.hr_withdraw_exit_correction(uuid) from public, anon;
grant execute on function public.hr_withdraw_exit_correction(uuid) to authenticated;

-- The independent decision. Approval writes the new last day (the original stays on the correction row and in the audit trail); rejection changes nothing but the correction row.
-- Recovery Leave already forfeited is neither repeated nor reversed.
create or replace function public.hr_decide_exit_correction(p_correction_id uuid, p_approve boolean, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c employment_exit_corrections%rowtype;
  emp employees%rowtype;
  v_employee uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '28000'; end if;
  if not pay_session_active() then raise exception 'This account is not active, so it cannot review a correction.' using errcode = '42501'; end if;
  if p_approve is null then raise exception 'Choose approve or reject.' using errcode = '22023'; end if;
  select employee_id into v_employee from employment_exit_corrections where id = p_correction_id;
  emp := _hr_lock_employee(v_employee);
  if emp.id is null or not (has_role('hr_admin', emp.company_id) or has_role('ceo', emp.company_id) or has_role('cto', emp.company_id)) then
    raise exception 'You are not allowed to review this correction.' using errcode = '42501';
  end if;
  select * into c from employment_exit_corrections where id = p_correction_id for update;
  if c.prepared_by = auth.uid() then
    raise exception 'The person who prepared a correction cannot review it. A different HR Admin, the CEO or the CTO of the company must decide.' using errcode = '42501';
  end if;
  if emp.user_id is not null and emp.user_id = auth.uid() then
    raise exception 'You cannot review a correction of your own last day.' using errcode = '42501';
  end if;
  if c.status <> 'pending' then
    if c.decided_by = auth.uid() and c.status = (case when p_approve then 'approved' else 'rejected' end) then
      return jsonb_build_object('status', c.status, 'replayed', true, 'last_day', emp.termination_date);
    end if;
    raise exception 'This correction has already been decided.' using errcode = '22023';
  end if;
  if length(coalesce(v_note, '')) > 500 then raise exception 'The note is too long (500 characters at most).' using errcode = '22023'; end if;

  if not p_approve then
    if v_note is null then raise exception 'Say why the correction is rejected.' using errcode = '22023'; end if;
    update employment_exit_corrections set status = 'rejected', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = c.id;
    return jsonb_build_object('status', 'rejected', 'replayed', false, 'last_day', emp.termination_date);
  end if;

  if emp.employment_status <> 'terminated' or emp.termination_date is distinct from c.original_last_day then
    raise exception 'The recorded last day changed after this correction was prepared, so it cannot be approved. Reject it and prepare a new one.' using errcode = '40001';
  end if;
  perform set_config('hrb1.exit_write', 'on', true);
  update employees set termination_date = c.proposed_last_day, updated_at = now(), updated_by = auth.uid() where id = emp.id;
  perform set_config('hrb1.exit_write', '', true);
  if c.exit_id is not null then
    update employment_exits set last_day = c.proposed_last_day where id = c.exit_id;
  end if;
  update employment_exit_corrections set status = 'approved', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = c.id;
  return jsonb_build_object('status', 'approved', 'replayed', false, 'last_day', c.proposed_last_day);
end;
$$;
revoke all on function public.hr_decide_exit_correction(uuid, boolean, text) from public, anon;
grant execute on function public.hr_decide_exit_correction(uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 7. Rehire: the same person, a new employment period
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Writes: one employment_periods row (the earlier period), the exit record closed, and the employee row (status active, the new start date, last day cleared).
-- Does NOT: post to leave_ledger or comp_day_ledger, restore or repeat a forfeiture, touch the account, a role or a module grant.
create or replace function public.hr_rehire_employee(p_employee_id uuid, p_start_date date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  emp employees%rowtype;
  x employment_exits%rowtype;
  p employment_periods%rowtype;
  v_reason text;
  v_annual numeric;
  v_recovery numeric;
  v_no integer;
  v_id uuid;
begin
  emp := _hr_exit_assert(p_employee_id, true);
  v_reason := _hr_exit_reason(p_reason);
  if p_start_date is null then raise exception 'Enter the new start date.' using errcode = '22023'; end if;
  select * into p from employment_periods where employee_id = emp.id order by period_no desc limit 1;
  if emp.employment_status <> 'terminated' then
    if p.id is not null and p.rehire_start_date = p_start_date and p.rehire_reason = v_reason and p.rehired_by = auth.uid() and emp.hire_date = p_start_date then
      return jsonb_build_object('status', 'rehired', 'replayed', true, 'period_id', p.id, 'annual_balance_status', p.annual_balance_status, 'access_review_required', p.access_review_required and p.access_reviewed_at is null);
    end if;
    raise exception 'Only a person whose employment has ended can be rehired.' using errcode = '22023';
  end if;
  if emp.termination_date is null then
    raise exception 'This person has no recorded last day, so a new period cannot be started. A database administrator must record the earlier last day first.' using errcode = '22023';
  end if;
  if exists (select 1 from employment_exit_corrections where employee_id = emp.id and status = 'pending') then
    raise exception 'A correction of the last day is waiting for review. It must be decided or withdrawn before a rehire.' using errcode = '22023';
  end if;
  if exists (select 1 from employment_exits where employee_id = emp.id and status = 'scheduled' and closed_by_rehire_at is null) then
    raise exception 'An exit is still scheduled for this person. Apply or cancel it first.' using errcode = '22023';
  end if;
  if p_start_date <= emp.termination_date then
    raise exception 'The new start date must be after the earlier last day (%).', emp.termination_date using errcode = '22023';
  end if;

  select * into x from employment_exits where employee_id = emp.id and status = 'effective' and closed_by_rehire_at is null for update;
  select coalesce(sum(amount_days), 0) into v_annual from leave_ledger where employee_id = emp.id and leave_type_code = 'annual';
  select coalesce(sum(days), 0) into v_recovery from comp_day_ledger where employee_id = emp.id;
  v_no := coalesce(p.period_no, 0) + 1;

  insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, exit_id, exit_reason, rehire_start_date, rehire_reason, rehired_by,
                                  annual_balance_at_rehire, recovery_balance_at_rehire, recovery_forfeited_days, annual_balance_status, linked_user_id, access_review_required)
  values (emp.id, emp.company_id, v_no, least(emp.hire_date, emp.termination_date), emp.termination_date, x.id, x.reason, p_start_date, v_reason, auth.uid(),
          v_annual, v_recovery, x.forfeited_recovery_days, case when v_annual = 0 then 'none' else 'payment_not_tracked' end, emp.user_id, emp.user_id is not null)
  returning id into v_id;
  if x.id is not null then
    update employment_exits set closed_by_rehire_at = now() where id = x.id;
  end if;
  perform set_config('hrb1.exit_write', 'on', true);
  update employees set employment_status = 'active', hire_date = p_start_date, termination_date = null, updated_at = now(), updated_by = auth.uid() where id = emp.id;
  perform set_config('hrb1.exit_write', '', true);

  return jsonb_build_object('status', 'rehired', 'replayed', false, 'period_id', v_id, 'period_no', v_no,
    'annual_balance_at_rehire', v_annual, 'annual_balance_status', case when v_annual = 0 then 'none' else 'payment_not_tracked' end,
    'recovery_balance_at_rehire', v_recovery, 'access_review_required', emp.user_id is not null);
end;
$$;
revoke all on function public.hr_rehire_employee(uuid, date, text) from public, anon;
grant execute on function public.hr_rehire_employee(uuid, date, text) to authenticated;

-- (round 2) The ledger entries that CLOSE the earlier period's Annual Leave for this person: HR's corrections posted since the rehire (a balance confirmation or a reviewed
-- balance change). While the earlier balance is "payment not tracked" they are the reconciliation in progress; once it is reconciled they are the entries recorded on the period.
-- They are dated in the new period (a confirmation cannot be dated before the start date) but they are not leave earned or taken in it. Read by final_settlement_view
-- (20270126000800, fss_collect) so the NEXT exit's statement counts them with the earlier period instead of reporting them as leave taken in advance.
create or replace function public._hr_annual_closing_entry_ids(p_employee_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case p.annual_balance_status
             when 'reconciled' then coalesce(p.annual_reconciliation_entry_ids, '{}'::uuid[])
             when 'payment_not_tracked' then (select coalesce(array_agg(l.id), '{}'::uuid[]) from leave_ledger l
                                               where l.employee_id = p.employee_id and l.leave_type_code = 'annual' and l.created_at > p.rehired_at
                                                 and l.reference_type in ('balance_confirmation', 'balance_change_review'))
             else '{}'::uuid[] end
      from employment_periods p
     where p.employee_id = p_employee_id
     order by p.period_no desc limit 1), '{}'::uuid[]);
$$;

-- (round 2) The Annual Leave days that are ISOLATED for this person right now: while the earlier period is "payment not tracked", everything on the Annual ledger from before
-- the rehire plus the closing entries above. 0 when nothing is isolated. Read by leave_balance_position (20270126000600) so that the AVAILABLE figure of the new period never
-- includes the earlier period's days; booking is refused by the trigger above until the reconciliation is recorded.
create or replace function public._hr_annual_isolated_days(p_employee_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select (select coalesce(sum(l.amount_days), 0) from leave_ledger l
             where l.employee_id = p.employee_id and l.leave_type_code = 'annual'
               and (l.created_at <= p.rehired_at or l.id = any(public._hr_annual_closing_entry_ids(p.employee_id))))
      from employment_periods p
     where p.employee_id = p_employee_id and p.annual_balance_status = 'payment_not_tracked'
       and p.period_no = (select max(p2.period_no) from employment_periods p2 where p2.employee_id = p_employee_id)), 0);
$$;

-- HR records that the earlier period's Annual Leave balance has been reconciled with Finance. It needs a CURRENT Annual Leave balance confirmation made AFTER the rehire (the
-- existing "Confirm leave balances" step is what sets the figure and posts any difference); this function posts nothing itself.
create or replace function public.hr_reconcile_period_balance(p_period_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p employment_periods%rowtype;
  v_employee uuid;
  v_note text;
  v_conf uuid;
  v_conf_by uuid;
  v_entries uuid[];
  v_closing numeric;
  v_carried numeric;
begin
  select employee_id into v_employee from employment_periods where id = p_period_id;
  perform _hr_exit_assert(v_employee, true);
  v_note := _hr_exit_reason(p_note);
  select * into p from employment_periods where id = p_period_id for update;
  if p.annual_balance_status = 'reconciled' then return jsonb_build_object('status', 'reconciled', 'replayed', true); end if;
  if p.annual_balance_status <> 'payment_not_tracked' then raise exception 'There is no earlier Annual Leave balance to reconcile for this period.' using errcode = '22023'; end if;
  select id, created_by into v_conf, v_conf_by from leave_balance_confirmations
   where employee_id = p.employee_id and leave_kind = 'annual' and status = 'current' and outcome = 'confirmed' and created_at > p.rehired_at and confirmed_through >= p.rehire_start_date;
  if v_conf is null then
    raise exception 'Confirm this person''s Annual Leave balance for the new period first (Leave tab, Confirm leave balances, dated on or after the new start date). Then record the reconciliation here.' using errcode = '22023';
  end if;
  -- ADDED (round 2). What HR's corrections since the rehire did to the earlier period's days: the entries are recorded on the period (they close it), and whatever is left of
  -- the earlier balance is a TRANSFER into the new period. A transfer is never one person's decision: the HR Admin who confirmed the balance cannot also record the reconciliation.
  -- (When the whole earlier balance was removed, the confirmation itself already needed a second reviewer: 20270126000600, lbc_independent_review_guard.)
  v_entries := _hr_annual_closing_entry_ids(p.employee_id);
  select coalesce(sum(l.amount_days), 0) into v_closing from leave_ledger l where l.id = any(v_entries);
  v_carried := p.annual_balance_at_rehire + v_closing;
  if v_carried <> 0 and v_conf_by = auth.uid() then
    raise exception '% day(s) of the earlier period''s Annual Leave would carry into the new period. A different HR Admin from the one who confirmed the balance must record this reconciliation.', trim_scale(v_carried)
      using errcode = '42501';
  end if;
  update employment_periods set annual_balance_status = 'reconciled', annual_reconciled_at = now(), annual_reconciled_by = auth.uid(), annual_reconciliation_note = v_note,
         annual_reconciliation_confirmation_id = v_conf, annual_reconciliation_entry_ids = v_entries, annual_carried_days = v_carried where id = p.id;
  return jsonb_build_object('status', 'reconciled', 'replayed', false, 'carried_days', v_carried, 'closing_entries', coalesce(array_length(v_entries, 1), 0));
end;
$$;
revoke all on function public.hr_reconcile_period_balance(uuid, text) from public, anon;
grant execute on function public.hr_reconcile_period_balance(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 8. Accounts: the fresh access review after a rehire, and the successor of set_account_status
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- What a System Administrator needs to know before reactivating: has employment ended, and is an access review waiting? No reasons, balances or dates of the exit itself.
create or replace function public.account_rehire_review_state(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  e record;
  p employment_periods%rowtype;
begin
  if auth.uid() is null or not has_role('sys_admin') then
    raise exception 'Only a System Administrator can see the access review state of an account' using errcode = '42501';
  end if;
  if not pay_session_active() then raise exception 'This account is not active.' using errcode = '42501'; end if;
  select id, employment_status into e from employees where user_id = p_user_id and deleted_at is null limit 1;
  if not found then return jsonb_build_object('employee', false, 'employment_ended', false, 'review_required', false); end if;
  select * into p from employment_periods where employee_id = e.id order by period_no desc limit 1;
  return jsonb_build_object('employee', true, 'employment_ended', e.employment_status = 'terminated',
    'review_required', p.id is not null and p.access_review_required and p.access_reviewed_at is null,
    'rehire_start_date', p.rehire_start_date, 'reviewed_at', p.access_reviewed_at);
end;
$$;
revoke all on function public.account_rehire_review_state(uuid) from public, anon;
grant execute on function public.account_rehire_review_state(uuid) to authenticated;

-- A System Administrator records that the roles and module access of a rehired person were reviewed for the NEW period. It stores what the account held at that moment
-- (account_holdings: roles, module access, counts) and changes no role or grant itself.
create or replace function public.record_rehire_access_review(p_user_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_employee uuid;
  p employment_periods%rowtype;
  v_note text;
begin
  if auth.uid() is null or not has_role('sys_admin') then
    raise exception 'Only a System Administrator can record an access review' using errcode = '42501';
  end if;
  if not pay_session_active() then raise exception 'This account is not active.' using errcode = '42501'; end if;
  if p_user_id = auth.uid() then raise exception 'You cannot record the access review of your own account. Ask another System Administrator.' using errcode = '42501'; end if;
  v_note := _hr_exit_reason(p_note);
  select id into v_employee from employees where user_id = p_user_id and deleted_at is null limit 1;
  select * into p from employment_periods where employee_id = v_employee order by period_no desc limit 1 for update;
  if p.id is null or not p.access_review_required then
    raise exception 'No access review is waiting for this account.' using errcode = '22023';
  end if;
  if p.access_reviewed_at is not null then
    return jsonb_build_object('status', 'reviewed', 'replayed', true, 'reviewed_at', p.access_reviewed_at);
  end if;
  update employment_periods set access_reviewed_at = now(), access_reviewed_by = auth.uid(), access_review_note = v_note, access_review_snapshot = account_holdings(p_user_id) where id = p.id;
  return jsonb_build_object('status', 'reviewed', 'replayed', false);
end;
$$;
revoke all on function public.record_rehire_access_review(uuid, text) from public, anon;
grant execute on function public.record_rehire_access_review(uuid, text) to authenticated;

-- Successor of set_account_status (20261216000300): verbatim, plus the three reactivation refusals marked ADDED. Deactivation is unchanged.
create or replace function set_account_status(p_user_id uuid, p_new_status account_status, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current_status account_status;
  v_blockers text[];
  v_employee uuid;
  v_employment employment_status;
begin
  if auth.uid() is null or not has_role('sys_admin') then
    raise exception 'Only a System Administrator may change an account''s status';
  end if;

  if p_new_status not in ('active', 'deactivated') then
    raise exception 'Status must be set to active or deactivated through this operation';
  end if;

  if p_reason is null or length(trim(p_reason)) = 0 then
    raise exception 'A reason is required';
  end if;

  -- Matches the app-layer max (setAccountStatusSchema in lib/actions/account-status.ts).
  if length(p_reason) > 500 then
    raise exception 'Reason is too long (500 characters max)';
  end if;

  if p_user_id = auth.uid() then
    raise exception 'You can''t change your own account status — ask another System Administrator to do it';
  end if;

  perform pg_advisory_xact_lock(hashtext('profiles:set_account_status'));

  select account_status into v_current_status from profiles where id = p_user_id;
  if v_current_status is null then
    raise exception 'This account no longer exists';
  end if;

  -- Only ever reachable when the target isn't the caller (guarded above). The last active System Administrator, the only CEO / CTO approver of a company's
  -- project budgets and the only CEO / CTO of a company are never deactivated: the lock above serialises two deactivations, so the second sees the first.
  if p_new_status = 'deactivated' then
    v_blockers := account_deactivation_blockers(p_user_id);
    if coalesce(array_length(v_blockers, 1), 0) > 0 then
      raise exception '%', v_blockers[1];
    end if;
  end if;

  -- ADDED (Q21, Q23). Reactivation never brings back access for a person whose employment has ended, and after a rehire it waits for a fresh access review of the new period.
  if p_new_status = 'active' then
    select id, employment_status into v_employee, v_employment from employees where user_id = p_user_id and deleted_at is null limit 1;
    if v_employee is not null and v_employment = 'terminated' then
      raise exception 'This person''s employment has ended, so the account cannot be reactivated. If they are returning, HR rehires them on the employee profile first.';
    end if;
    -- ADDED (round 2). An access cutoff that HR set and that has passed keeps the session closed while the exit stands (section 2b), so reactivating would show an active account with no access.
    if v_employee is not null and exists (
         select 1 from employment_exits x
          where x.employee_id = v_employee and x.status in ('scheduled', 'effective') and x.closed_by_rehire_at is null and x.access_cutoff_at <= now()) then
      raise exception 'HR set an access cutoff for this person and it has passed, so the account cannot be reactivated while their exit stands. If they are staying, HR cancels the scheduled exit on the employee profile first.';
    end if;
    if v_employee is not null and exists (
         select 1 from employment_periods p
          where p.employee_id = v_employee and p.access_review_required and p.access_reviewed_at is null
            and p.period_no = (select max(period_no) from employment_periods where employee_id = v_employee)) then
      raise exception 'This person was rehired. Review their roles and module access for the new employment period and record the access review before reactivating the account.';
    end if;
  end if;

  update profiles
  set account_status = p_new_status,
      is_active = (p_new_status = 'active'),
      status_reason = p_reason,
      status_changed_by = auth.uid(),
      status_changed_at = now()
  where id = p_user_id;
end;
$$;

-- The three callable functions this file replaces were executable by PUBLIC (and so by anon), relying on their own "signed in and permitted" checks to refuse. Those checks are all
-- kept; the access list is now explicit as well: signed-in people only. (The two guard_* functions are trigger functions and are not callable.)
revoke all on function public.terminate_employee(uuid, date) from public, anon;
grant execute on function public.terminate_employee(uuid, date) to authenticated;
revoke all on function public.forfeit_recovery_leave_on_termination(uuid) from public, anon;
grant execute on function public.forfeit_recovery_leave_on_termination(uuid) to authenticated;
revoke all on function public.set_account_status(uuid, account_status, text) from public, anon;
grant execute on function public.set_account_status(uuid, account_status, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 8b. (remaining corrections, Q05/Q22/Q23, PEOPLE-05/19) POLAND: the termination leave reconciliation belongs to ONE exit
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 20261102000000 keeps one reconciliation record per PERSON (primary key employee_id), one ledger key per person, and every reader looks
-- it up by person. After a rehire that is wrong three ways: the FIRST exit's record answers for the second exit ("already posted", nothing
-- recorded for the exit actually being settled); a second record cannot exist at all; and the settlement reads the first exit's figures.
-- This section ties the record, the ledger posting and every lookup to the exit (the end of one employment period):
--   * poland_termination_leave_reconciliations gains id (the new primary key) and exit_id (the exit it belongs to; null for a record made
--     before exits were recorded). At most one record per exit, and at most one unattributed record per person. NO EXISTING ROW IS
--     CHANGED, moved or deleted: earlier records stay exactly as they are, as evidence of the earlier period.
--   * _hr_poland_reconciliation_id(employee): the record of the person's CURRENT ending, or null. It is the record of the current exit;
--     or, for someone who was never rehired, their one unattributed record (it can only be about their one ending). An unattributed
--     record of a person who HAS been rehired is ambiguous (nothing says which ending it was about): it is never reused, never changed,
--     and is reported for HR review.
--   * the three functions of 20261102000000 are replaced by successors that use that lookup. The posting itself (amount, floor, excess)
--     is unchanged for a first exit. For a person who was rehired:
--       - the AUTOMATIC true-up is refused and posts nothing. The amount the app sends compares the entitlement of one period with the
--         grants of the person's WHOLE ledger history; no per-period method is validated, and none is invented here (dependency, handoff).
--         Refusing is what prevents a duplicate credit or a revived earlier balance.
--       - HR's own confirmation that the ledger was reconciled by hand (confirm_poland_termination_leave_manually_reconciled) is the HR
--         review route: it records a zero-delta marker for THIS exit and posts nothing. It is refused while the earlier period's Annual
--         Leave is still unreconciled (employment_periods.annual_balance_status = 'payment_not_tracked'): that history is reconciled first.
--   * a retry for the same exit answers "already posted" and writes nothing, as before.
--   * a corrected last day does NOT re-run or change the true-up: the record keeps the date it was made for, the lookups report the
--     mismatch, and the statement stays blocked for HR review (what a corrected date should do to a true-up already posted is not decided).
-- Payment recording is untouched (off). Forward recovery (hrb1_r93_90) does not undo this section: the successors keep refusing reuse, and
-- the primary key is not moved back (with two records for one person it could not be).
alter table public.poland_termination_leave_reconciliations add column if not exists id uuid not null default gen_random_uuid();
alter table public.poland_termination_leave_reconciliations add column if not exists exit_id uuid references public.employment_exits(id);
do $poland_key$
begin
  if exists (select 1 from pg_constraint c where c.conrelid = 'public.poland_termination_leave_reconciliations'::regclass and c.contype = 'p'
                and pg_get_constraintdef(c.oid) = 'PRIMARY KEY (employee_id)') then
    alter table public.poland_termination_leave_reconciliations drop constraint poland_termination_leave_reconciliations_pkey;
    alter table public.poland_termination_leave_reconciliations add constraint poland_termination_leave_reconciliations_pkey primary key (id);
  end if;
end
$poland_key$;
create unique index if not exists poland_termination_leave_reconciliations_one_per_exit on public.poland_termination_leave_reconciliations (exit_id) where exit_id is not null;
create unique index if not exists poland_termination_leave_reconciliations_one_unattributed on public.poland_termination_leave_reconciliations (employee_id) where exit_id is null;
create index if not exists idx_poland_termination_leave_reconciliations_employee on public.poland_termination_leave_reconciliations (employee_id, created_at);

-- The exit that is ending the person's employment now: the latest one in force that a rehire has not closed. Null for a person with no exit record.
create or replace function public._hr_current_exit_id(p_employee_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select x.id from public.employment_exits x
   where x.employee_id = p_employee_id and x.status in ('scheduled', 'effective') and x.closed_by_rehire_at is null
   order by x.scheduled_at desc limit 1;
$$;

create or replace function public._hr_poland_reconciliation_id(p_employee_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select r.id from public.poland_termination_leave_reconciliations r
   where r.employee_id = p_employee_id
     and ((r.exit_id is not null and r.exit_id = public._hr_current_exit_id(p_employee_id))
       or (r.exit_id is null and not exists (select 1 from public.employment_periods p where p.employee_id = p_employee_id)))
   order by (r.exit_id is not null) desc limit 1;
$$;

-- What the screens and the settlement read about the current ending. Never another exit's figures.
--   recorded        a record exists for THIS ending
--   ready           recorded, made for the present last day, and any excess acknowledged
--   review          null, or why HR must look: 'last_day_changed' (recorded for another date), 'rehired_no_record' (a second or later
--                   exit with no record: the automatic true-up does not apply), 'earlier_record_unattributed' (an old record that cannot
--                   be tied to an exit, on a person since rehired)
--   earlier_records how many records of earlier endings are kept (evidence; never reused)
create or replace function public._hr_poland_reconciliation_state(p_employee_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with e as (select emp.id, emp.termination_date from public.employees emp where emp.id = p_employee_id),
       cur as (select r.* from public.poland_termination_leave_reconciliations r where r.id = public._hr_poland_reconciliation_id(p_employee_id)),
       f as (select exists (select 1 from public.employment_periods p where p.employee_id = p_employee_id) as rehired,
                    (select count(*) from public.poland_termination_leave_reconciliations r where r.employee_id = p_employee_id and r.id is distinct from (select id from cur)) as earlier,
                    exists (select 1 from public.poland_termination_leave_reconciliations r where r.employee_id = p_employee_id and r.exit_id is null and r.id is distinct from (select id from cur)) as unattributed)
  select jsonb_build_object(
    'recorded', (select id from cur) is not null,
    'exit_id', (select exit_id from cur),
    'termination_date', (select termination_date from cur),
    'raw_delta_days', (select raw_delta_days from cur), 'applied_days', (select applied_days from cur),
    'excess_requiring_review_days', coalesce((select excess_requiring_review_days from cur), 0),
    'excess_reviewed', (select excess_reviewed_at from cur) is not null,
    'ready', (select id from cur) is not null and (select termination_date from cur) is not distinct from (select termination_date from e)
             and (coalesce((select excess_requiring_review_days from cur), 0) = 0 or (select excess_reviewed_at from cur) is not null),
    'review', case when (select id from cur) is not null and (select termination_date from cur) is distinct from (select termination_date from e) then 'last_day_changed'
                   when (select id from cur) is null and f.unattributed then 'earlier_record_unattributed'
                   when (select id from cur) is null and f.rehired then 'rehired_no_record'
                   else null end,
    'rehired', f.rehired, 'earlier_records', f.earlier)
  from f;
$$;

create or replace function public.post_poland_termination_leave_adjustment(p_employee_id uuid, p_amount_days numeric, p_note text default null)
returns table (applied_days numeric, excess_requiring_review numeric, already_posted boolean)
language plpgsql security definer set search_path = public
as $$
declare
  v_company_id uuid;
  v_country_code text;
  v_employment_status employment_status;
  v_termination_date date;
  v_current_balance numeric;
  v_floor numeric;
  v_applied numeric;
  v_excess numeric := 0;
  v_key text;
  v_exit uuid;
begin
  select company_id, country_code, employment_status, termination_date
    into v_company_id, v_country_code, v_employment_status, v_termination_date
    from employees where id = p_employee_id;
  if v_company_id is null then
    raise exception 'Employee % not found', p_employee_id;
  end if;
  if not has_role('hr_admin', v_company_id) then
    raise exception 'Only HR Admin may post a termination Annual Leave adjustment';
  end if;
  if v_country_code is distinct from 'PL' then
    raise exception 'post_poland_termination_leave_adjustment only applies to Poland employees';
  end if;
  if v_employment_status is distinct from 'terminated' then
    raise exception 'Employee % is not marked terminated', p_employee_id;
  end if;

  -- Locked before the idempotency check AND the balance read below (unchanged, 20261102000000).
  perform pg_advisory_xact_lock(hashtext('leave_ledger_annual:' || p_employee_id::text));

  -- The completion marker OF THIS ENDING is the single source of truth for "has this already run" (row 93: no longer any record of the person).
  if public._hr_poland_reconciliation_id(p_employee_id) is not null then
    applied_days := 0;
    excess_requiring_review := 0;
    already_posted := true;
    return next;
    return;
  end if;

  -- Row 93: a person who was rehired. The automatic amount is not valid for a second employment period (see the section comment), so
  -- nothing is posted and no marker is written. The earlier exit's record is left exactly as it is.
  if exists (select 1 from employment_periods p where p.employee_id = p_employee_id) then
    raise exception 'This person was rehired, so the automatic Annual Leave true-up does not apply to this exit: it would compare one employment period''s entitlement with the whole leave history. Nothing was posted and the earlier exit''s record is unchanged. An HR Admin reviews the balance and, once the ledger is right, confirms the manual reconciliation on the settlement card.'
      using errcode = '23514', hint = 'poland_rehire_needs_review';
  end if;

  v_exit := public._hr_current_exit_id(p_employee_id);
  v_key := 'termination_settlement:' || p_employee_id::text;
  v_applied := 0;

  if p_amount_days <> 0 then
    select coalesce(sum(amount_days), 0) into v_current_balance
      from leave_ledger where employee_id = p_employee_id and leave_type_code = 'annual';
    -- The floor is the lesser of the current balance and zero (unchanged, 20261102000000).
    v_floor := least(v_current_balance, 0);
    v_applied := p_amount_days;
    if p_amount_days < 0 then
      v_applied := greatest(p_amount_days, v_floor - v_current_balance);
      v_excess := p_amount_days - v_applied;
    end if;
    if v_applied <> 0 then
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, note, created_by, idempotency_key)
      values (p_employee_id, 'annual', coalesce(v_termination_date, current_date), 'adjustment', v_applied, 'termination_settlement', p_employee_id, p_note, auth.uid(), v_key)
      on conflict (idempotency_key) do nothing;
    end if;
  end if;

  insert into poland_termination_leave_reconciliations (employee_id, exit_id, termination_date, raw_delta_days, applied_days, excess_requiring_review_days, note, created_by)
  values (p_employee_id, v_exit, coalesce(v_termination_date, current_date), p_amount_days, v_applied, abs(v_excess), p_note, auth.uid())
  on conflict do nothing;

  applied_days := v_applied;
  excess_requiring_review := abs(v_excess);
  already_posted := false;
  return next;
end;
$$;

create or replace function public.acknowledge_poland_termination_leave_excess(p_employee_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_company_id uuid;
  v_id uuid;
begin
  select company_id into v_company_id from employees where id = p_employee_id;
  if v_company_id is null then
    raise exception 'Employee % not found', p_employee_id;
  end if;
  if not has_role('hr_admin', v_company_id) then
    raise exception 'Only HR Admin may acknowledge a termination Annual Leave excess';
  end if;
  -- Row 93: the record of THIS ending only. An earlier exit's record is never acknowledged in its place.
  v_id := public._hr_poland_reconciliation_id(p_employee_id);
  if v_id is null then
    raise exception 'No termination Annual Leave reconciliation exists for employee %', p_employee_id;
  end if;
  update poland_termination_leave_reconciliations
     set excess_reviewed_at = now(), excess_reviewed_by = auth.uid()
   where id = v_id and excess_reviewed_at is null;
end;
$$;

create or replace function public.confirm_poland_termination_leave_manually_reconciled(p_employee_id uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_company_id uuid;
  v_country_code text;
  v_employment_status employment_status;
  v_termination_date date;
begin
  select company_id, country_code, employment_status, termination_date
    into v_company_id, v_country_code, v_employment_status, v_termination_date
    from employees where id = p_employee_id;
  if v_company_id is null then
    raise exception 'Employee % not found', p_employee_id;
  end if;
  if not has_role('hr_admin', v_company_id) then
    raise exception 'Only HR Admin may confirm a manual termination Annual Leave reconciliation';
  end if;
  if v_country_code is distinct from 'PL' then
    raise exception 'confirm_poland_termination_leave_manually_reconciled only applies to Poland employees';
  end if;
  if v_employment_status is distinct from 'terminated' then
    raise exception 'Employee % is not marked terminated', p_employee_id;
  end if;
  if v_termination_date is null then
    raise exception 'Employee % has no termination_date recorded', p_employee_id;
  end if;

  perform pg_advisory_xact_lock(hashtext('leave_ledger_annual:' || p_employee_id::text));

  -- Row 93: one marker per ending. A repeat changes nothing; an earlier exit's record does not stand in for this one.
  if public._hr_poland_reconciliation_id(p_employee_id) is not null then
    return;
  end if;
  -- Row 93: a rehired person whose earlier period's Annual Leave is still unreconciled. That history is HR's to settle first; confirming
  -- this exit on top of it would hide it.
  if exists (select 1 from employment_periods p where p.employee_id = p_employee_id and p.annual_balance_status = 'payment_not_tracked') then
    raise exception 'The Annual Leave of this person''s earlier employment period has not been reconciled yet. Reconcile that period first (Employment, Earlier employment periods), then confirm this exit. Nothing was recorded.'
      using errcode = '23514', hint = 'poland_earlier_period_unreconciled';
  end if;

  insert into poland_termination_leave_reconciliations (employee_id, exit_id, termination_date, raw_delta_days, applied_days, excess_requiring_review_days, note, created_by)
  values (p_employee_id, public._hr_current_exit_id(p_employee_id), v_termination_date, 0, 0, 0, coalesce(p_note, 'Confirmed by HR Admin: Annual Leave ledger manually reconciled for this termination.'), auth.uid())
  on conflict do nothing;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 9. (round 2) ACCESS LISTS, stated in full
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- The hosted project gives EXECUTE on every NEW function to anon, authenticated AND service_role by default (owner-reported), so "revoke from public, anon" alone leaves the
-- service role (and, for an internal helper, sometimes authenticated) on the list. Every function this file CREATES is therefore set to exactly its intended list here, whatever
-- the defaults were. The same table is checked, grantee by grantee, by supabase/manual-sql/hrb1_r93_20_verify_readonly.sql (row 9).
--   'none'           internal helpers and trigger functions: no API role at all. They are reached only from inside this file's SECURITY DEFINER functions, or as triggers.
--   'authenticated'  what a signed-in person calls; each checks auth.uid() and the caller's permission itself. NOT the service role: no server code calls them with the service key.
--   'service_role'   THE ONE EXCEPTION for a legitimate service task: hr_process_due_exits, called by the existing /api/cron/employment-changes route with the service key.
-- The five session helpers of section 2b and the two guard_* trigger functions are REPLACED, not created: their access lists are left exactly as they were
-- (pay_session_active must stay executable by anon, see 20270120000100).
do $$
declare
  r record;
begin
  for r in select * from (values
      ('public._hr_exit_assert(uuid,boolean)', 'none'), ('public._hr_exit_reason(text)', 'none'), ('public._hr_forfeit_recovery(uuid,uuid,date)', 'none'),
      ('public._hr_exit_json(public.employment_exits)', 'none'), ('public._hr_process_exit(uuid,timestamptz,text)', 'none'), ('public._hr_exit_correction_reviewers(uuid,uuid,uuid)', 'none'),
      ('public.employees_exit_guard()', 'none'), ('public.leave_requests_period_isolation()', 'none'),
      ('public._hr_access_held()', 'none'), ('public._hr_account_held(uuid)', 'none'), ('public._hr_current_exit_id(uuid)', 'none'), ('public._hr_poland_reconciliation_id(uuid)', 'none'), ('public._hr_poland_reconciliation_state(uuid)', 'none'), ('public._hr_session_open()', 'none'), ('public._hr_last_admin_continuity()', 'none'), ('public._hr_annual_isolated_days(uuid)', 'none'), ('public._hr_annual_closing_entry_ids(uuid)', 'none'),
      ('public.hr_exit_impact(uuid,date)', 'authenticated'), ('public.hr_schedule_exit(uuid,date,timestamptz,text)', 'authenticated'), ('public.hr_cancel_exit(uuid,text)', 'authenticated'),
      ('public.hr_apply_exit_now(uuid)', 'authenticated'), ('public.session_employment_check()', 'authenticated'), ('public.hr_exit_correction_impact(uuid,date)', 'authenticated'),
      ('public.hr_request_exit_correction(uuid,date,text)', 'authenticated'), ('public.hr_withdraw_exit_correction(uuid)', 'authenticated'),
      ('public.hr_decide_exit_correction(uuid,boolean,text)', 'authenticated'), ('public.hr_rehire_employee(uuid,date,text)', 'authenticated'),
      ('public.hr_reconcile_period_balance(uuid,text)', 'authenticated'), ('public.account_rehire_review_state(uuid)', 'authenticated'),
      ('public.record_rehire_access_review(uuid,text)', 'authenticated'),
      ('public.terminate_employee(uuid,date)', 'authenticated'), ('public.forfeit_recovery_leave_on_termination(uuid)', 'authenticated'),
      ('public.set_account_status(uuid,account_status,text)', 'authenticated'),
      ('public.hr_process_due_exits(timestamptz)', 'service_role')
    ) as t(fn, grantee)
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.fn);
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('revoke all on function %s from service_role', r.fn);
    end if;
    if r.grantee = 'authenticated' or (r.grantee = 'service_role' and exists (select 1 from pg_roles where rolname = 'service_role')) then
      execute format('grant execute on function %s to %I', r.fn, r.grantee);
    end if;
  end loop;
end $$;

commit;
