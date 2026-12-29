-- Round A, decision 7 (row 116): correcting an already recorded last day is approved by an independent CEO or CTO for all companies, not by a second HR Admin.
-- The person is told privately and can raise a concern (or HR records their written answer when access has ended). Changed resignation terms already need a fresh
-- acceptance of the exact version (row 108), unchanged here. Additive and repeat-safe; no recorded date changes on install.
-- Forward recovery: hr_integrity_switches key exit_correction_executive = false returns to "a different HR Admin, CEO or CTO".

alter table hr_correction_notices drop constraint if exists hr_correction_notices_kind_check;
alter table hr_correction_notices add constraint hr_correction_notices_kind_check check (kind in ('leave_balance', 'attendance', 'exit_date'));

create or replace function hr_exit_correction_notice() returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    perform public._hr_notice_add(new.employee_id, 'exit_date', new.id, jsonb_build_object('last_day', new.original_last_day), jsonb_build_object('last_day', new.proposed_last_day),
      'Your recorded last working day was corrected.', 'Your last working day is now ' || to_char(new.proposed_last_day, 'DD Mon YYYY') || '. It is in effect.', true, true, new.prepared_by);
  end if;
  return null;
end;
$$;
revoke all on function hr_exit_correction_notice() from public, anon, authenticated;
drop trigger if exists hr_exit_correction_notice on employment_exit_corrections;
create trigger hr_exit_correction_notice after update of status on employment_exit_corrections for each row execute function hr_exit_correction_notice();


CREATE OR REPLACE FUNCTION public._hr_exit_correction_reviewers(p_company_id uuid, p_prepared_by uuid, p_employee_user uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select count(distinct ur.user_id)::int
    from user_roles ur join profiles p on p.id = ur.user_id and p.is_active and p.account_status <> 'deactivated'
   where ur.revoked_at is null and (case when hr_integrity_enabled('exit_correction_executive') then ur.role in ('ceo', 'cto') and ur.company_id is null else ur.role in ('hr_admin', 'ceo', 'cto') and (ur.company_id is null or ur.company_id = p_company_id) end) and ur.country_code is null
     and ur.user_id is distinct from p_prepared_by and ur.user_id is distinct from p_employee_user;
$function$;

CREATE OR REPLACE FUNCTION public.hr_decide_exit_correction(p_correction_id uuid, p_approve boolean, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if emp.id is null or not (_lc_founder(auth.uid()) or has_role('hr_admin', emp.company_id) or (not hr_integrity_enabled('exit_correction_executive') and (has_role('ceo', emp.company_id) or has_role('cto', emp.company_id)))) then
    raise exception 'You are not allowed to review this correction.' using errcode = '42501';
  end if;
  if p_approve and not _lc_founder(auth.uid()) and hr_integrity_enabled('exit_correction_executive') then
    raise exception 'A CEO or CTO for all companies approves a corrected last day, from HR''s evidence. A second HR Admin is not needed and cannot approve it.' using errcode = '42501', hint = 'exit_correction_executive';
  end if;
  select * into c from employment_exit_corrections where id = p_correction_id for update;
  if c.prepared_by = auth.uid() then
    raise exception 'The person who prepared a correction cannot review it. A CEO or CTO for all companies must decide.' using errcode = '42501';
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
$function$;
