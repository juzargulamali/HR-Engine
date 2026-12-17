-- Stability fix 1 of 3 (PRIORITY): a deactivated HR Admin or Finance account with an EXISTING session could still read and change pay.
-- Found in the 17 December stability review: has_role() ignores account status, and the three compensation_details policies use only has_role(), so
-- B3 (20270119000260: HR audit read and HR employee edit) did not cover the pay table.
--
-- WHAT THIS CHANGES (compensation only; no has_role, role grant, country scope or calculation change):
--   1. compensation_select, compensation_insert, compensation_update on compensation_details: the WHOLE existing permission expression (employee reading their
--      own pay, HR Admin of the company, Finance of the company) is wrapped in "and pay_session_active()". Both UPDATE conditions (using, with check)
--      carry it. There is no second permissive policy on the table, so nothing can defeat the clause.
--   2. compensation_corrections_select (the append-only correction history): the same wrapper.
--   3. correct_pay_record() (20270118000200, verbatim except ONE added line): refuses an inactive signed-in session before any read. Needed because a replay (same
--      request key) returned the stored correction, including the old and new pay figures, before any write, so the trigger below never fired.
--   4. compensation_active_session_guard(): a row trigger on compensation_details and compensation_corrections that refuses INSERT/UPDATE by a signed-in
--      session whose account is not active. It exists because the pay-changing SECURITY DEFINER functions (record_employment_change = "Update pay",
--      correct_pay_record, the onboarding insert) bypass row policies and only test has_role(); the trigger sees auth.uid() of the caller inside them.
--      A session with NO JWT (the daily employment-changes job, migrations, seeds, the SQL editor) is never constrained, the same convention as Stage B.
--   5. employee_career_events (the salary-bearing scheduled and applied pay/title events): career_events_select and career_events_insert get the same wrapper, and a
--      row trigger refuses INSERT/UPDATE by an inactive signed-in session. Needed because record_employment_change() ("Update pay") writes a FUTURE-dated event
--      (applied later by the trusted job) before any pay row changes, so the pay-row trigger alone did not stop an inactive HR session from scheduling a pay change;
--      the same trigger also stops an inactive session cancelling a pending event through dismiss_employment_change(). Trusted no-JWT processing (the daily job
--      applying valid pre-existing events) is not constrained.
-- NOT CHANGED: active HR/Finance/employee behaviour; company checks; other HR tables (reported separately).
-- ATOMIC: one transaction. IDEMPOTENT: drop-and-create. ROLLBACK (re-opens pay access to deactivated sessions): supabase/manual-sql/stab_comp_90_rollback.sql
begin;

-- The helper. Same meaning as session_account_active() (Stage B): true only when the SIGNED-IN session's profile is active. It is a separate function because the
-- policies below are also evaluated for the anonymous role (which reads 0 rows today); Postgres checks execute permission on a function used by a policy when the
-- query starts, so a helper that anon cannot execute would turn "0 rows" into "permission denied" for anon. This one answers false for anon. It reads only the
-- caller's own profile status. Independent of Stage B (so rolling Stage B back never hits a dependency from the pay tables).
create or replace function public.pay_session_active()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated');
$$;
revoke all on function public.pay_session_active() from public;
grant execute on function public.pay_session_active() to anon, authenticated;

drop policy if exists compensation_select on public.compensation_details;
create policy compensation_select on public.compensation_details for select
  using (
    public.pay_session_active()
    and (
      employee_id = current_employee_id()
      or has_role('hr_admin', (select company_id from employees where id = employee_id))
      or has_role('finance', (select company_id from employees where id = employee_id))
    )
  );

drop policy if exists compensation_insert on public.compensation_details;
create policy compensation_insert on public.compensation_details for insert
  with check (
    public.pay_session_active()
    and (
      has_role('hr_admin', (select company_id from employees where id = employee_id))
      or has_role('finance', (select company_id from employees where id = employee_id))
    )
  );

drop policy if exists compensation_update on public.compensation_details;
create policy compensation_update on public.compensation_details for update
  using (
    public.pay_session_active()
    and (
      has_role('hr_admin', (select company_id from employees where id = employee_id))
      or has_role('finance', (select company_id from employees where id = employee_id))
    )
  )
  with check (
    public.pay_session_active()
    and (
      has_role('hr_admin', (select company_id from employees where id = employee_id))
      or has_role('finance', (select company_id from employees where id = employee_id))
    )
  );

drop policy if exists compensation_corrections_select on public.compensation_corrections;
create policy compensation_corrections_select on public.compensation_corrections for select
  using (public.pay_session_active() and (has_role('hr_admin', company_id) or has_role('finance', company_id)));

create or replace function public.compensation_active_session_guard()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null and not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot change pay records.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.compensation_active_session_guard() from public, anon, authenticated;

drop trigger if exists compensation_details_active_session on public.compensation_details;
create trigger compensation_details_active_session before insert or update on public.compensation_details
  for each row execute function public.compensation_active_session_guard();
drop trigger if exists compensation_corrections_active_session on public.compensation_corrections;
create trigger compensation_corrections_active_session before insert on public.compensation_corrections
  for each row execute function public.compensation_active_session_guard();

-- Salary-bearing career events: same wrapper on the two existing policies (no update/delete policy exists; none is added).
drop policy if exists career_events_select on public.employee_career_events;
create policy career_events_select on public.employee_career_events for select
  using (
    public.pay_session_active()
    and (
      employee_id = current_employee_id()
      or has_role('hr_admin', (select company_id from employees where id = employee_id))
      or has_role('finance', (select company_id from employees where id = employee_id))
    )
  );
drop policy if exists career_events_insert on public.employee_career_events;
create policy career_events_insert on public.employee_career_events for insert
  with check (public.pay_session_active() and has_role('hr_admin', (select company_id from employees where id = employee_id)));
drop trigger if exists employee_career_events_active_session on public.employee_career_events;
create trigger employee_career_events_active_session before insert or update on public.employee_career_events
  for each row execute function public.compensation_active_session_guard();

-- correct_pay_record: same signature, security definer and search_path; create or replace keeps its grants.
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
  prev compensation_details%rowtype;
  nxt compensation_details%rowtype;
  v_existing compensation_corrections%rowtype;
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
  v_after jsonb;
  v_impact jsonb;
  v_pending_event employee_career_events%rowtype;
  v_correction uuid;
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
  update compensation_details set effective_from = v_date, base_salary = v_basic, allowances = v_allow where id = rec.id;   -- the only row changed; the audit trigger records old and new
  v_after := _hr_pay_in_force(emp.id, v_today);

  v_impact := jsonb_build_object('payroll_runs', v_runs, 'final_settlement', v_settlement, 'pending_changes', v_pending, 'in_force_today_before', v_before, 'in_force_today_after', v_after);
  insert into compensation_corrections (company_id, employee_id, compensation_id, request_key, previous_effective_from, previous_base_salary, previous_allowances,
                                        new_effective_from, new_base_salary, new_allowances, currency, reason, corrected_by, impact)
  values (emp.company_id, emp.id, rec.id, p_request_key, rec.effective_from, rec.base_salary, rec.allowances, v_date, v_basic, v_allow, rec.currency, v_reason, auth.uid(), v_impact)
  returning id into v_correction;

  return jsonb_build_object('status', 'applied', 'correction_id', v_correction, 'compensation_id', rec.id, 'employee_id', emp.id,
                            'previous', jsonb_build_object('effective_from', rec.effective_from, 'base_salary', rec.base_salary, 'allowances', rec.allowances),
                            'new', jsonb_build_object('effective_from', v_date, 'base_salary', v_basic, 'allowances', v_allow),
                            'impact', v_impact);
end;
$$;
commit;
