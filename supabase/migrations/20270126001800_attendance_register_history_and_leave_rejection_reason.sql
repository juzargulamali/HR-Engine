-- Batch 4 / R3 corrections O2 and leave rejection (install-order row 106).
--
-- O2: a change to an existing entry of the daily register keeps the prior and new values, who, when, why and what it did to Recovery Leave.
--   * A trigger on attendance_records writes the history in the SAME transaction as the change, into the existing audit_log under the name
--     'attendance_register_correction', on every signed-in path that leaves the day with source 'manual'. An entry typed by HR (or imported)
--     cannot be changed without a reason; typing over a clock-derived day is recorded and needs none. A first entry is not a correction.
--     Clock (session) corrections keep their own history and are not touched.
--   * record_attendance_register(date, rows): the register screen's save. Rows as for record_attendance_and_recovery plus 'reason'. A row
--     identical to the stored manual entry is skipped, so sending the same save again changes nothing and records nothing twice.
--     record_attendance_and_recovery itself is NOT replaced.
--   * HR Admin of the company reads the history (one added, read-only policy on audit_log).
-- Leave rejection: a new rejection of a leave request by a signed-in person needs a short reason (3 to 500 characters), which the employee
--   sees on My Leave. Earlier decisions are not touched.
-- CALLERS: the previous web build keeps working for first entries, approvals and rejections WITH a reason. It can no longer change an
--   existing typed entry (it sends no reason) and a blank rejection is refused. Install this file before the new web build; the new build
--   needs record_attendance_register.
-- DEPENDS ON: 20270126001500 and earlier. Additive, idempotent.

create or replace function public.attendance_register_history_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_reason text := nullif(btrim(coalesce(current_setting('enginious.attendance_reason', true), '')), '');
  v_roles app_role[];
  v_id uuid;
begin
  if auth.uid() is null or new.source is distinct from 'manual' then return new; end if;
  if (new.status, new.work_mode, new.hours_worked) is not distinct from (old.status, old.work_mode, old.hours_worked) then return new; end if;
  -- an empty placeholder is not an entry yet
  if old.status = 'not_recorded' and old.work_mode is null and old.hours_worked is null then return new; end if;
  if old.source is distinct from 'self_clock' and (v_reason is null or length(v_reason) < 3) then
    raise exception 'Give the reason for changing an existing attendance entry. Nothing was saved.' using errcode = '23514', hint = 'attendance_reason_needed';
  end if;
  if length(coalesce(v_reason, '')) > 500 then
    raise exception 'The reason must be 500 characters or fewer. Nothing was saved.' using errcode = '23514';
  end if;
  select company_id into v_company from public.employees where id = old.employee_id;
  select array_agg(role order by granted_at desc) into v_roles from public.user_roles where user_id = auth.uid() and revoked_at is null;
  insert into public.audit_log (table_name, record_id, action, actor_id, actor_role, actor_roles, company_id, before_data, after_data)
  values ('attendance_register_correction', old.id, 'update', auth.uid(), v_roles[1], v_roles, v_company,
          jsonb_build_object('employee_id', old.employee_id, 'work_date', old.work_date, 'status', old.status, 'work_mode', old.work_mode, 'hours_worked', old.hours_worked, 'source', old.source),
          jsonb_build_object('employee_id', new.employee_id, 'work_date', new.work_date, 'status', new.status, 'work_mode', new.work_mode, 'hours_worked', new.hours_worked, 'source', new.source, 'reason', v_reason))
  returning id into v_id;
  perform set_config('enginious.attendance_history_id', v_id::text, true);
  return new;
end;
$$;
revoke all on function public.attendance_register_history_guard() from public, anon, authenticated;
drop trigger if exists attendance_register_history_guard on public.attendance_records;
create trigger attendance_register_history_guard before update of status, work_mode, hours_worked on public.attendance_records
  for each row execute function public.attendance_register_history_guard();

create or replace function public.record_attendance_register(p_work_date date, p_rows jsonb)
returns table(attendance_employee_id uuid, credited boolean, reversed boolean, needs_policy_review boolean, unchanged boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb;
  v_emp uuid;
  v_company uuid;
  v_old public.attendance_records%rowtype;
  v_out record;
  v_history text;
begin
  if not public.session_account_active() then
    raise exception 'This account is not active.' using errcode = '42501';
  end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_emp := (v_row ->> 'employee_id')::uuid;
    select company_id into v_company from public.employees where id = v_emp;
    if v_company is null or not public.has_role('hr_admin', v_company) then
      raise exception 'Only HR Admin may record attendance for this employee' using errcode = '42501';
    end if;
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_emp::text));
    select * into v_old from public.attendance_records a where a.employee_id = v_emp and a.work_date = p_work_date for update;
    if v_old.id is not null and v_old.source = 'manual' and v_old.presence_conflict is null
       and v_old.status is not distinct from (v_row ->> 'status') and v_old.work_mode is not distinct from nullif(v_row ->> 'work_mode', '')
       and v_old.hours_worked is not distinct from nullif(v_row ->> 'hours_worked', '')::numeric then
      attendance_employee_id := v_emp; credited := false; reversed := false; needs_policy_review := false; unchanged := true;
      return next;
      continue;
    end if;
    perform set_config('enginious.attendance_reason', coalesce(v_row ->> 'reason', ''), true);
    perform set_config('enginious.attendance_history_id', '', true);
    select * into v_out from public.record_attendance_and_recovery(p_work_date, jsonb_build_array(v_row - 'reason'));
    v_history := nullif(current_setting('enginious.attendance_history_id', true), '');
    if v_history is not null then
      update public.audit_log set after_data = after_data || jsonb_build_object('recovery_request_submitted', v_out.credited, 'recovery_credit_reversed', v_out.reversed, 'recovery_needs_review', v_out.needs_policy_review)
       where id = v_history::uuid;
    end if;
    perform set_config('enginious.attendance_reason', '', true);
    attendance_employee_id := v_emp; credited := v_out.credited; reversed := v_out.reversed; needs_policy_review := v_out.needs_policy_review; unchanged := false;
    return next;
  end loop;
end;
$$;
revoke all on function public.record_attendance_register(date, jsonb) from public, anon;
grant execute on function public.record_attendance_register(date, jsonb) to authenticated;

drop policy if exists audit_log_select_attendance_register on public.audit_log;
create policy audit_log_select_attendance_register on public.audit_log for select
  using (table_name = 'attendance_register_correction' and company_id is not null and public.has_role('hr_admin', company_id)
         -- the account-active rule of session_account_active(), written out so that this policy adds no dependency on that function
         and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated'));

create or replace function public.leave_rejection_reason_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is not null and new.entity_type = 'leave_request' and new.decision = 'rejected' and old.decision is distinct from 'rejected'
     and length(btrim(coalesce(new.comments, ''))) not between 3 and 500 then
    raise exception 'Give a short reason (3 to 500 characters) that the employee can read, without confidential details. Nothing was rejected.' using errcode = '23514', hint = 'leave_rejection_reason_needed';
  end if;
  return new;
end;
$$;
revoke all on function public.leave_rejection_reason_guard() from public, anon, authenticated;
drop trigger if exists leave_rejection_reason_guard on public.approvals;
create trigger leave_rejection_reason_guard before update of decision on public.approvals
  for each row execute function public.leave_rejection_reason_guard();
