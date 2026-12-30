-- Round A, decision 1 (row 113): leave that needs HR (advance Annual, probation, sent more than seven days after it started, Recovery over the usual limit)
-- goes to the manager first, who confirms team cover or the absence, and then to HR for one final decision. The manager's confirmation approves and deducts
-- nothing. The HR step belongs to whoever holds HR Admin for the company at the time (never the requester), so a granted or withdrawn cover applies at once.
-- Additive: replaces functions from earlier files; no data is rewritten. Requests already agreed by HR before this file keep that agreement.
-- Forward recovery: the switch leave_manager_then_hr (hr_integrity_switches) set to false returns to the earlier order. A missing row means ON.

-- A person's name for the screens: their profile name, else the name on their employee record. Never a role in place of a known person.
create or replace function hr_person_name(p_user uuid) returns text language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce((select nullif(btrim(pr.full_name), '') from public.profiles pr where pr.id = p_user),
                  (select btrim(e.first_name || ' ' || e.last_name) from public.employees e where e.user_id = p_user order by e.deleted_at nulls first limit 1))
$$;
revoke all on function hr_person_name(uuid) from public, anon, authenticated;

create or replace function leave_hr_final_holders(p_request_id uuid) returns table (user_id uuid, full_name text)
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select distinct ur.user_id, coalesce(public.hr_person_name(ur.user_id), 'HR Admin')
    from public.leave_requests lr
    join public.employees e on e.id = lr.employee_id
    join public.user_roles ur on ur.role = 'hr_admin' and ur.revoked_at is null
         and (ur.company_id is null or ur.company_id = e.company_id) and (ur.country_code is null or ur.country_code = e.country_code)
    join public.profiles pr on pr.id = ur.user_id
   where lr.id = p_request_id and ur.user_id is distinct from e.user_id and public.user_is_active(ur.user_id)
     and not exists (select 1 from public.employees x where x.user_id = ur.user_id and (x.employment_status = 'terminated' or x.deleted_at is not null))
$$;
revoke all on function leave_hr_final_holders(uuid) from public, anon, authenticated;

create or replace function leave_hr_final_names(p_request_id uuid) returns text
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select string_agg(h.full_name, ' or ' order by h.full_name, h.user_id) from public.leave_hr_final_holders(p_request_id) h
$$;
revoke all on function leave_hr_final_names(uuid) from public, anon, authenticated;

-- What HR still has to decide on this request. A declined item is not listed: the request cannot be approved and the existing refusal says so.
create or replace function leave_hr_final_reasons(p_request_id uuid) returns jsonb
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  with lr as (select * from public.leave_requests where id = p_request_id and public.hr_integrity_enabled('leave_manager_then_hr')),
  items as (
    select 1 as ord, 'advance'::text as kind, 'Advance Annual Leave'::text as label
      from lr
     where (coalesce(lr.advance_days, 0) > 0 or coalesce(public.leave_advance_recheck(lr.id, null) ->> 'state', '') = 'consent_needed')
       and not exists (select 1 from public.leave_advance_agreements x where x.leave_request_id = lr.id
                        and (x.status = 'declined' or (x.status = 'agreed' and x.advance_days >= coalesce(lr.advance_days, 0))))
       and public.hr_integrity_enabled('leave_advance_hr_agreement')
    union all
    select 2, o.kind, public.leave_request_review_label(o.kind) from public.leave_request_reviews_outstanding(p_request_id) o
     where o.reviewer_role = 'hr_admin' and o.status = 'requested' and exists (select 1 from lr)
    union all
    select 3, 'recovery_exception', 'Recovery Leave over the usual limit'
      from public.recovery_limit_exceptions x where x.leave_request_id = p_request_id and x.status = 'requested' and exists (select 1 from lr)
  )
  select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'label', label) order by ord, kind), '[]'::jsonb) from items
$$;
revoke all on function leave_hr_final_reasons(uuid) from public, anon, authenticated;

-- HR's single decision records every outstanding HR item with the existing functions, so their checks and history are unchanged.
create or replace function _leave_hr_final_record(p_request_id uuid, p_note text) returns void
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  r record;
begin
  perform set_config('leave.hr_final', p_request_id::text, true);
  if exists (select 1 from public.leave_requests lr where lr.id = p_request_id and coalesce(lr.advance_days, 0) > 0)
     and not exists (select 1 from public.leave_advance_agreements x where x.leave_request_id = p_request_id and x.status <> 'requested') then
    perform public.hr_decide_leave_advance(p_request_id, 'agreed', v_note);
  end if;
  for r in select o.kind, o.basis ->> 'key' as key from public.leave_request_reviews_outstanding(p_request_id) o
            where o.reviewer_role = 'hr_admin' and o.status = 'requested' order by o.kind loop
    perform public.leave_decide_request_review(p_request_id, r.kind, 'agreed', v_note, r.key);
  end loop;
  if exists (select 1 from public.recovery_limit_exceptions x where x.leave_request_id = p_request_id and x.status = 'requested') then
    perform public.hr_decide_recovery_limit_exception(p_request_id, 'approved', coalesce(v_note, 'Agreed with the leave decision.'));
  end if;
  perform set_config('leave.hr_final', '', true);
end;
$$;
revoke all on function _leave_hr_final_record(uuid, text) from public, anon, authenticated;

-- No separate HR answer while a step is open: HR cannot go ahead of the manager, and a page opened before this release cannot apply the old order.
create or replace function leave_hr_item_order_guard() returns trigger
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_basis text;
begin
  if auth.uid() is null or new.status not in ('agreed', 'declined', 'approved') or not public.hr_integrity_enabled('leave_manager_then_hr') then return new; end if;
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
  if tg_table_name = 'leave_request_reviews' and to_jsonb(new) ->> 'reviewer_role' <> 'hr_admin' then return new; end if;
  if current_setting('leave.hr_final', true) = new.leave_request_id::text then return new; end if;
  select coalesce(a.reviewer_basis, '') into v_basis from public.approvals a
   where a.entity_type = 'leave_request' and a.entity_id = new.leave_request_id and a.decision = 'pending' limit 1;
  if not found then return new; end if;
  if v_basis = 'hr_final' then
    raise exception 'HR decides this request in one decision, in Approvals. Nothing was saved.' using errcode = 'P0001', hint = 'hr_final_decision';
  end if;
  raise exception 'The manager first confirms team cover or the absence; HR decides after that. Nothing was saved.' using errcode = 'P0001', hint = 'manager_confirms_first';
end;
$$;
revoke all on function leave_hr_item_order_guard() from public, anon, authenticated;
drop trigger if exists leave_hr_item_order_guard on leave_advance_agreements;
create trigger leave_hr_item_order_guard before insert or update on leave_advance_agreements for each row execute function leave_hr_item_order_guard();
drop trigger if exists leave_hr_item_order_guard on leave_request_reviews;
create trigger leave_hr_item_order_guard before insert or update on leave_request_reviews for each row execute function leave_hr_item_order_guard();
drop trigger if exists leave_hr_item_order_guard on recovery_limit_exceptions;
create trigger leave_hr_item_order_guard before insert or update on recovery_limit_exceptions for each row execute function leave_hr_item_order_guard();

-- The HR decisions waiting for the signed-in person.
create or replace function leave_hr_final_waiting() returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'approval_id', a.id, 'request_id', lr.id, 'employee_id', e.id, 'company_id', e.company_id,
             'employee_name', btrim(e.first_name || ' ' || e.last_name), 'leave_type_code', lr.leave_type_code,
             'start_date', lr.start_date, 'end_date', lr.end_date, 'total_days', lr.total_days, 'reason', lr.reason,
             'submitted_at', coalesce(lr.submitted_at, lr.created_at), 'step_since', a.created_at,
             'reasons', public.leave_hr_final_reasons(lr.id),
             'manager_name', (select public.hr_person_name(m.approver_id) from public.approvals m
                               where m.entity_type = 'leave_request' and m.entity_id = lr.id and m.step_order = a.step_order - 1),
             'manager_note', (select m.comments from public.approvals m where m.entity_type = 'leave_request' and m.entity_id = lr.id and m.step_order = a.step_order - 1),
             'finance_waiting', exists (select 1 from public.leave_request_reviews_outstanding(lr.id) o where o.reviewer_role = 'finance'))
           order by lr.start_date, lr.id)
      from public.approvals a
      join public.leave_requests lr on lr.id = a.entity_id and lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')
      join public.employees e on e.id = lr.employee_id
     where a.entity_type = 'leave_request' and a.decision = 'pending' and a.reviewer_basis = 'hr_final'
       and public.has_role('hr_admin', e.company_id, e.country_code) and e.user_id is distinct from auth.uid()
  ), '[]'::jsonb);
end;
$$;
revoke all on function leave_hr_final_waiting() from public, anon;
grant execute on function leave_hr_final_waiting() to authenticated;


CREATE OR REPLACE FUNCTION public.approval_decide_internal(p_approval_id uuid, p_decision approval_decision, p_comments text, p_actor uuid, p_origin text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_approval approvals%rowtype;
  v_employee_id uuid;
  v_requester_user_id uuid;
  v_amount numeric(12,2);
  v_leave_request leave_requests%rowtype;
  v_remaining numeric(6,2);
  v_rule record;
  v_available numeric(6,2);
  v_draw numeric(6,2);
  v_had_configured_rule boolean;
  v_timesheet timesheets%rowtype;
  v_payroll_company_id uuid;
  v_recovery_request recovery_credit_requests%rowtype;
  v_comp_day_ledger_id uuid;
  v_step record;
  v_next_approver uuid;
  v_found_next boolean := false;
  v_queue_role text;
  v_queue_company_id uuid;
  v_queue_beneficiary_user_id uuid;
  v_dup_ref_type text;
  v_dup_ref_id uuid;
  v_blocker text;
begin
  -- R0A: who is deciding is stated by the trusted caller and checked here; it is never inferred from a missing identity.
  -- 'user': a signed-in person. The stated actor must be the session's own identity and the account must be active.
  -- 'system:executive_recovery_auto': the one automated decision that exists (a CEO or CTO's own Recovery credit, with no approver above
  -- them). It needs positive evidence of the trusted automation, not just the absence of a person: either the scheduled processor
  -- (recovery_process_due marks its transaction, and it is reached only with the service key) or a session of the database owner itself
  -- (owner SQL, local rehearsal). The step it may decide is checked further down.
  if p_origin = 'user' then
    if p_actor is null or p_actor is distinct from auth.uid() then
      raise exception 'Sign in to decide an approval.' using errcode = '42501';
    end if;
    if not exists (select 1 from profiles pr where pr.id = p_actor and pr.is_active and pr.account_status <> 'deactivated') then
      raise exception 'This account is not active, so it cannot decide approvals.' using errcode = '42501';
    end if;
  elsif p_origin = 'system:executive_recovery_auto' then
    if p_actor is not null or auth.uid() is not null then
      raise exception 'An automated decision cannot carry a person''s identity.' using errcode = '42501';
    end if;
    if not (session_user = current_user or (coalesce(auth.role(), '') = 'service_role' and coalesce(current_setting('app.audit_origin', true), '') = 'processor')) then
      raise exception 'This automated decision can only be made by the background processor.' using errcode = '42501';
    end if;
  else
    raise exception 'Unknown decision origin.' using errcode = '42501';
  end if;

  if p_decision not in ('approved', 'rejected') then
    raise exception 'Decision must be ''approved'' or ''rejected''';
  end if;

  select * into v_approval from approvals where id = p_approval_id for update;
  if not found then
    raise exception 'Approval not found';
  end if;

  if v_approval.entity_type = 'leave_request' and v_approval.reviewer_basis = 'hr_final' then
    if p_origin <> 'user' or not exists (
      select 1 from leave_requests r join employees e on e.id = r.employee_id
      where r.id = v_approval.entity_id and has_role('hr_admin', e.company_id, e.country_code) and e.user_id is distinct from p_actor
    ) then
      raise exception 'Only an HR Admin of the company, other than the person who sent it, may make the HR decision on this request.' using errcode = '42501';
    end if;
  elsif v_approval.approver_id is not null then
    if p_origin = 'user' then
      if v_approval.approver_id <> p_actor then
        raise exception 'Only the assigned approver may decide this';
      end if;
    elsif v_approval.entity_type <> 'recovery_credit' or p_decision <> 'approved' or not exists (
      select 1 from recovery_credit_requests r join employees e on e.id = r.employee_id
      where r.id = v_approval.entity_id and e.user_id = v_approval.approver_id and is_c_level(e.user_id, e.company_id)
    ) then
      -- The automated origin decides nothing but a CEO or CTO's own Recovery credit step.
      raise exception 'Only the assigned approver may decide this';
    end if;
  elsif v_approval.queue_roles is not null then
    -- NEW self-clock queue step (approvals.queue_roles' own doc comment) —
    -- ANY user currently holding ONE of these role(s) IN THE APPROVAL'S OWN
    -- COMPANY may decide it (more than one role only for the shared
    -- CEO/CTO queue). Company/beneficiary resolved the same way the LEGACY
    -- role_queue branch below does.
    if v_approval.entity_type = 'recovery_credit' then
      select e.company_id, e.user_id into v_queue_company_id, v_queue_beneficiary_user_id
      from recovery_credit_requests r join employees e on e.id = r.employee_id
      where r.id = v_approval.entity_id;
    else
      raise exception 'queue_roles approval steps are only supported for recovery_credit.';
    end if;

    if auth.uid() is null or not exists (select 1 from unnest(v_approval.queue_roles) qr where has_role(qr, v_queue_company_id)) then
      raise exception 'Only an active % may decide this.', array_to_string(v_approval.queue_roles, ' or ');
    end if;
    if auth.uid() = v_queue_beneficiary_user_id then
      raise exception 'You cannot decide a recovery credit request for your own attendance. Ask another eligible approver to decide it.';
    end if;

    -- The 'employee_lead_then_hr' route's step 2 (this HR queue step) may
    -- only be decided once step 1 (the project lead's own decision) is
    -- ITSELF 'approved' — required so a MATERIAL correction that resets
    -- step 1 back to pending (see adjust_recovery_credit_request()'s own
    -- "renewed lead approval" doc comment) can never be bypassed by HR
    -- deciding step 2 while step 1 sits un-re-approved. A no-op for every
    -- single-step route (step_order is always 1 there).
    if v_approval.step_order > 1 and not exists (
      select 1 from approvals a2
      where a2.entity_type = v_approval.entity_type and a2.entity_id = v_approval.entity_id
        and a2.step_order = v_approval.step_order - 1 and a2.decision = 'approved'
    ) then
      raise exception 'Awaiting a renewed project lead approval after a correction before this may be decided.';
    end if;
  else
    -- LEGACY role_queue:% mechanism via approval_workflow_steps (currently
    -- only the manual/overnight recovery_credit family's single HR step —
    -- see that column's own doc comment): there's no single assigned
    -- approver_id to compare against auth.uid(); instead ANY user currently
    -- holding the step's named role IN THE APPROVAL'S OWN COMPANY may
    -- decide it. Resolved here, before entity dispatch below (which only
    -- runs after the decision is already recorded), since this needs the
    -- company + beneficiary user up front. Unchanged by the new
    -- queue_roles mechanism above — never reached for a self-clock-routed
    -- recovery_credit row, since those always carry queue_roles instead.
    select approver_type into v_queue_role
    from approval_workflow_steps where workflow_id = v_approval.workflow_id and step_order = v_approval.step_order;
    if v_queue_role is null or v_queue_role not like 'role_queue:%' then
      raise exception 'This approval has no assigned approver and is not a recognized role-queue step.';
    end if;

    if v_approval.entity_type = 'recovery_credit' then
      select e.company_id, e.user_id into v_queue_company_id, v_queue_beneficiary_user_id
      from recovery_credit_requests r join employees e on e.id = r.employee_id
      where r.id = v_approval.entity_id;
    else
      raise exception 'Role-queue approval steps are only supported for recovery_credit.';
    end if;

    if auth.uid() is null or not has_role(replace(v_queue_role, 'role_queue:', '')::app_role, v_queue_company_id) then
      raise exception 'Only an active % may decide this.', replace(v_queue_role, 'role_queue:', '');
    end if;
    -- The project lead HR checked the work with is never an application
    -- approver (no role, no seat in this table) — the only self-decision
    -- risk here is the BENEFICIARY employee themselves also happening to
    -- hold hr_admin and trying to decide their own request.
    if auth.uid() = v_queue_beneficiary_user_id then
      raise exception 'You cannot decide a recovery credit request for your own attendance. Ask another HR Admin to decide it.';
    end if;
  end if;

  if v_approval.decision <> 'pending' then
    raise exception 'This approval has already been decided';
  end if;

  update approvals set decision = p_decision, decided_at = now(), comments = p_comments where id = p_approval_id;

  if v_approval.entity_type = 'leave_request' then
    select * into v_leave_request from leave_requests where id = v_approval.entity_id for update;
    v_employee_id := v_leave_request.employee_id;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  elsif v_approval.entity_type = 'reimbursement_claim' then
    select employee_id, total_amount into v_employee_id, v_amount
    from reimbursement_claims where id = v_approval.entity_id for update;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  elsif v_approval.entity_type = 'timesheet' then
    select * into v_timesheet from timesheets where id = v_approval.entity_id for update;
    v_employee_id := v_timesheet.employee_id;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  elsif v_approval.entity_type = 'generated_letter' then
    select employee_id into v_employee_id from generated_letters where id = v_approval.entity_id for update;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  elsif v_approval.entity_type = 'payroll_export_run' then
    select company_id, generated_by into v_payroll_company_id, v_requester_user_id
    from payroll_export_runs where id = v_approval.entity_id for update;
  elsif v_approval.entity_type = 'recovery_credit' then
    select * into v_recovery_request from recovery_credit_requests where id = v_approval.entity_id for update;
    v_employee_id := v_recovery_request.employee_id;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  else
    return; -- reserved for future entity types; nothing further to do here
  end if;

  if p_decision = 'rejected' then
    if v_approval.entity_type = 'leave_request' then
      update leave_requests set status = 'rejected', decided_at = now() where id = v_approval.entity_id;
    elsif v_approval.entity_type = 'reimbursement_claim' then
      update reimbursement_claims set status = 'rejected', decided_at = now() where id = v_approval.entity_id;
    elsif v_approval.entity_type = 'timesheet' then
      update timesheets set status = 'rejected', decided_at = now() where id = v_approval.entity_id;
    elsif v_approval.entity_type = 'generated_letter' then
      update generated_letters set status = 'void' where id = v_approval.entity_id;
    elsif v_approval.entity_type = 'payroll_export_run' then
      update payroll_export_runs set status = 'rejected' where id = v_approval.entity_id;
      -- Release this run's claim on its source rows (approved reimbursements,
      -- leave-encashment ledger entries) so a rejected run doesn't
      -- permanently block them from ever being paid — otherwise
      -- generate_payroll_export_lines()'s "not exists" check (keyed only on
      -- source_reference_type/id, with no regard for the referencing run's
      -- status) would treat them as already exported, forever.
      delete from payroll_export_lines where run_id = v_approval.entity_id;
    elsif v_approval.entity_type = 'recovery_credit' then
      update recovery_credit_requests set status = 'rejected', decided_at = now() where id = v_approval.entity_id;
    end if;
    return; -- rejection stops the chain; earlier decisions in the log are untouched
  end if;

  if v_approval.entity_type = 'recovery_credit' and v_recovery_request.applicant_route is not null then
    -- NEW self-clock 4-tier routing — bypasses the generic
    -- approval_workflow_steps walk below entirely (see
    -- recovery_credit_requests.applicant_route's own doc comment: the four
    -- routes have different total step counts, which that generic walk
    -- doesn't fit). Only the 'employee_lead_then_hr' route ever advances
    -- (its own step 1, the lead's decision, to step 2, the HR queue); every
    -- other route — and this route's own step 2 — IS the final step, so it
    -- falls straight through to the shared finalize block below exactly
    -- like v_found_next = false does for every other entity type.
    if v_recovery_request.applicant_route = 'employee_lead_then_hr' and v_approval.step_order = 1 then
      if not exists (select 1 from approvals where entity_type = 'recovery_credit' and entity_id = v_approval.entity_id and step_order = 2) then
        insert into approvals (entity_type, entity_id, step_order, queue_roles, decision)
        values ('recovery_credit', v_approval.entity_id, 2, array['hr_admin']::app_role[], 'pending');
      end if;
      -- The lead's "provisional release" — nothing is credited yet.
      update recovery_credit_requests set status = 'pending_approval' where id = v_approval.entity_id;
      return;
    end if;
  else
    -- Walk every remaining step in order (not just the next one) — a step
    -- whose condition doesn't apply (amount below its threshold) is skipped,
    -- and a step that resolves to the requester themselves is skipped too
    -- (self-approval prevention). A step that resolves to NO ONE AT ALL (the
    -- role has zero holders in this company) is different: that's not "skip
    -- and keep going", it's "this cannot legitimately proceed" — abort the
    -- whole decision rather than silently finalizing as if this step had
    -- been satisfied.
    for v_step in
      select step_order, approver_type, condition
      from approval_workflow_steps
      where workflow_id = v_approval.workflow_id and step_order > v_approval.step_order
      order by step_order asc
    loop
      if v_step.condition is not null and v_step.condition ? 'amount_gt' then
        if v_amount is null or v_amount <= (v_step.condition ->> 'amount_gt')::numeric then
          continue; -- this step's threshold doesn't apply to this entity
        end if;
      end if;

      if v_approval.entity_type = 'payroll_export_run' then
        v_next_approver := resolve_approver_for_company(v_step.approver_type, v_payroll_company_id);
      else
        v_next_approver := resolve_approver(v_step.approver_type, v_employee_id);
      end if;

      if v_next_approver is null then
        raise exception 'Cannot advance this approval: no one currently holds the "%" role required for the next step. Ask HR Admin to assign that role, then try again.', v_step.approver_type;
      end if;

      if v_next_approver <> v_requester_user_id then
        insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id)
        values (v_approval.entity_type, v_approval.entity_id, v_approval.workflow_id, v_step.step_order, v_next_approver);
        v_found_next := true;
        exit;
      end if;
      -- self-approval: keep walking forward to find a different eligible approver
    end loop;

    if v_found_next then
      if v_approval.entity_type = 'leave_request' then
        update leave_requests set status = 'pending_approval' where id = v_approval.entity_id;
      elsif v_approval.entity_type = 'reimbursement_claim' then
        update reimbursement_claims set status = 'pending_approval' where id = v_approval.entity_id;
      elsif v_approval.entity_type = 'timesheet' then
        update timesheets set status = 'pending_approval' where id = v_approval.entity_id;
      elsif v_approval.entity_type = 'payroll_export_run' then
        update payroll_export_runs set status = 'pending_approval' where id = v_approval.entity_id;
      elsif v_approval.entity_type = 'recovery_credit' then
        -- The manager's "provisional release" — nothing is credited yet.
        update recovery_credit_requests set status = 'pending_approval' where id = v_approval.entity_id;
      end if;
      -- generated_letter has only ever had one step (role:ceo) so it never reaches here
      return;
    end if;
  end if;

  -- Final approval — entity-specific finalization.
  if v_approval.entity_type = 'leave_request' and p_origin = 'user' and v_approval.reviewer_basis is distinct from 'hr_final'
     and jsonb_array_length(leave_hr_final_reasons(v_approval.entity_id)) > 0 then
    -- The manager's step only confirms cover or the absence: HR decides next, and nothing is deducted until then.
    insert into approvals (entity_type, entity_id, step_order, decision, reviewer_basis)
    values ('leave_request', v_approval.entity_id, v_approval.step_order + 1, 'pending', 'hr_final');
    update leave_requests set status = 'pending_approval' where id = v_approval.entity_id;
    perform _lc_notify(array(select h.user_id from leave_hr_final_holders(v_approval.entity_id) h), 'leave_hr_decision',
      jsonb_build_object('key', 'leave:' || v_approval.entity_id || ':hr', 'request_id', v_approval.entity_id, 'text', 'A leave request is waiting for the HR decision.'));
    return;
  end if;

  if v_approval.entity_type = 'leave_request' and v_approval.reviewer_basis = 'hr_final' then
    perform _leave_hr_final_record(v_approval.entity_id, p_comments);
  end if;

  if v_approval.entity_type = 'leave_request' then
    v_remaining := v_leave_request.total_days;

    -- The row-level "for update" locks above only cover this one
    -- leave_request/approval pair -- they don't stop a SECOND, independent
    -- leave request for the SAME employee from being finalized concurrently
    -- (two approvers, or one approver clicking through two pending items
    -- quickly). Both would otherwise read the same comp_day_ledger SUM
    -- before either commits its deduction, letting both draw from what
    -- looks like an independent full balance and overdraw it. An advisory
    -- lock keyed on the employee serializes comp-day balance reads+writes
    -- across concurrent decisions for that employee; it's released
    -- automatically at transaction end.
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_leave_request.employee_id::text));

    v_had_configured_rule := false;
    for v_rule in
      select dpr.source_ledger
      from deduction_priority_rules dpr
      join employees e on e.id = v_leave_request.employee_id
      where dpr.leave_type_code = v_leave_request.leave_type_code
        and (dpr.company_id = e.company_id or (dpr.company_id is null and dpr.country_code = e.country_code))
        and dpr.effective_from <= v_leave_request.start_date
      order by dpr.priority_order asc
    loop
      v_had_configured_rule := true;
      exit when v_remaining <= 0;

      if v_rule.source_ledger = 'comp_day' then
        -- QA item 1: the spendable Recovery balance is the SHARED replay figure (comp_day_spendable): each credit's own remaining days, a spend consumed FIFO from the credits unexpired on
        -- the approval date, a cancellation returning to the credit its spend consumed and keeping that credit's original expiry. A credit that has expired (even when the sweep is late) is never
        -- spendable, and a cancellation cannot make an expired credit spendable. The employee advisory lock above serialises concurrent decisions for this employee.
        v_available := coalesce(comp_day_spendable(v_leave_request.employee_id), 0);
        if v_available > 0 then
          v_draw := least(v_remaining, v_available);
          -- A single aggregate 'redeemed' entry, not linked to one specific
          -- earned row — oldest-expiring-first is a property of how the
          -- expiry cron's pooling algorithm (computeCompDayExpiry) reads
          -- the ledger afterward (it always consumes the earliest-expiring
          -- surviving balance first), not of which earned row a redemption
          -- names, so this draw participates correctly in FIFO consumption
          -- without needing per-request linkage.
          insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by)
          values (v_leave_request.employee_id, v_leave_request.start_date, 'redeemed', -v_draw, 'leave_request', v_leave_request.id, coalesce(p_actor, v_requester_user_id));
          v_remaining := v_remaining - v_draw;
        end if;
      elsif v_rule.source_ledger = 'leave_ledger' then
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by)
        values (v_leave_request.employee_id, v_leave_request.leave_type_code, v_leave_request.start_date, 'deduction', -v_remaining, 'leave_request', v_leave_request.id, coalesce(p_actor, v_requester_user_id));
        v_remaining := 0;
      end if;
    end loop;

    if v_remaining > 0 then
      if v_had_configured_rule then
        -- At least one deduction_priority_rules row WAS configured for this
        -- leave type (e.g. Recovery Leave's comp_day-only rule) and it
        -- could not cover the full request — refuse outright rather than
        -- falling through to an unconfigured leave_ledger balance that has
        -- no real accrual behind it at all. This whole function call rolls
        -- back on this exception (including the partial comp_day
        -- 'redeemed' entry just above and the approvals row updated
        -- earlier), so nothing is left half-applied.
        raise exception 'Insufficient balance to approve this %: % day(s) requested, only % day(s) available from the configured funding source(s) for this leave type.',
          v_leave_request.leave_type_code, v_leave_request.total_days, (v_leave_request.total_days - v_remaining);
      else
        -- No deduction_priority_rules row has ever been configured for
        -- this leave type at all (true of every leave type this system
        -- shipped with before Recovery Leave, e.g. annual/sick) — same
        -- unconditional leave_ledger fallback as always, unchanged.
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by)
        values (v_leave_request.employee_id, v_leave_request.leave_type_code, v_leave_request.start_date, 'deduction', -v_remaining, 'leave_request', v_leave_request.id, coalesce(p_actor, v_requester_user_id));
      end if;
    end if;

    update leave_requests set status = 'approved', decided_at = now() where id = v_leave_request.id;

  elsif v_approval.entity_type = 'reimbursement_claim' then
    -- No ledger write here — approved claims are picked up by the payroll
    -- export job. Finalizing just unblocks that downstream step.
    update reimbursement_claims set status = 'approved', decided_at = now() where id = v_approval.entity_id;

  elsif v_approval.entity_type = 'timesheet' then
    -- Deliberately no ledger write — timesheets are deprecated. Comp-days
    -- for weekend/holiday work come from Attendance instead (see
    -- bulkRecordAttendance in apps/web/src/lib/actions/attendance.ts).
    update timesheets set status = 'approved', decided_at = now() where id = v_timesheet.id;

  elsif v_approval.entity_type = 'generated_letter' then
    update generated_letters set status = 'issued' where id = v_approval.entity_id;

  elsif v_approval.entity_type = 'payroll_export_run' then
    -- R0A: the authoriser is the person who decided, never the requester by default.
    if p_actor is null then
      raise exception 'A payroll run is authorised by a signed-in person.' using errcode = '42501';
    end if;
    -- The C-level exec's decision (ceo or cto — the final, always-present
    -- step) stamps authorized_by/at — the one place this column is ever
    -- set, since there's no direct UPDATE policy on those columns for
    -- anyone.
    update payroll_export_runs
    set status = 'approved', authorized_by = p_actor, authorized_at = now()
    where id = v_approval.entity_id;

  elsif v_approval.entity_type = 'recovery_credit' then
    -- HR Admin's (or, for the self-clock 4-tier routes, whichever queue/
    -- lead step is actually final for this request's applicant_route —
    -- see the step-advancement block above) final approval — the ONLY
    -- point anywhere in this system that posts the actual earned
    -- comp_day_ledger row for a recovery credit. Defensively re-checks for
    -- an existing active credit first (decide_leave_approval() already
    -- refuses to re-decide a non-'pending' approval, so this can only run
    -- once per approvals row in practice — this is a second, independent
    -- backstop, the same "already credited?" check
    -- record_attendance_and_recovery()/sync_attendance_recovery_for_day()
    -- use). The reference is the LEGACY attendance_record for that family,
    -- or the request itself for the self-clock family (segment_id set,
    -- attendance_record_id null) — see recovery_credit_requests' own doc
    -- comment for why there's no single evidence row to point at there (a
    -- day's total can span more than one segment).
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_recovery_request.employee_id::text));

    -- Window-based requests (working period / 24-elapsed-hour windows): final
    -- approval is refused HERE, in the database, unless the window is closed,
    -- the amount still matches the evidence, and any required HR verification
    -- has happened — a direct call can never skip what the UI shows. Legacy
    -- request types return NULL from the blocker and behave exactly as before.
    v_blocker := recovery_request_blocker(v_recovery_request.id);
    if v_blocker is not null then
      raise exception '%', v_blocker;
    end if;
    if v_recovery_request.event_type in ('window', 'window_top_up', 'window_reduction') then
      perform recovery_post_window_ledger(v_recovery_request.id, coalesce(p_actor, v_requester_user_id));
      return;
    end if;

    if v_recovery_request.attendance_record_id is not null then
      v_dup_ref_type := 'attendance_record';
      v_dup_ref_id := v_recovery_request.attendance_record_id;
    else
      v_dup_ref_type := 'recovery_credit_request';
      v_dup_ref_id := v_recovery_request.id;
    end if;

    if not exists (
      select 1 from comp_day_ledger cl
      where cl.reference_type = v_dup_ref_type and cl.reference_id = v_dup_ref_id and cl.entry_type = 'earned'
        and not exists (select 1 from comp_day_ledger r where r.reversal_of_id = cl.id)
    ) then
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, created_by)
      values (
        v_recovery_request.employee_id,
        v_recovery_request.work_date,
        'earned',
        v_recovery_request.proposed_days,
        case v_recovery_request.event_type when 'overnight' then 'overnight_extension' else 'holiday_worked' end,
        v_recovery_request.work_date + interval '180 days',
        v_dup_ref_type,
        v_dup_ref_id,
        coalesce(p_actor, v_requester_user_id)
      )
      returning id into v_comp_day_ledger_id;

      update recovery_credit_requests
      set status = 'approved', decided_at = now(), comp_day_ledger_id = v_comp_day_ledger_id
      where id = v_recovery_request.id;
    else
      update recovery_credit_requests set status = 'approved', decided_at = now() where id = v_recovery_request.id;
    end if;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public._leave_step_block_reason(p_approval_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a approvals%rowtype;
  r employees%rowtype;
  v_step text;
begin
  select * into a from approvals where id = p_approval_id;
  if not found or a.entity_type <> 'leave_request' or a.decision <> 'pending' then return null; end if;
  if a.reviewer_basis = 'hr_final' then
    if exists (select 1 from leave_hr_final_holders(a.entity_id)) then return null; end if;
    return 'No HR Admin other than the person who sent it can decide this. HR Admin access (cover) must be given in People & Access.';
  end if;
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
$function$;

CREATE OR REPLACE FUNCTION public._leave_waiting_state(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      v_reviewer := case when a.reviewer_basis = 'hr_final' then leave_hr_final_names(lr.id) else hr_person_name(a.approver_id) end;
      if a.reviewer_basis = 'hr_final' then v_nameable := false; end if;
      v_step := jsonb_build_object(
        'approval_id', a.id,
        'state', case when v_block is null then 'with_reviewer' else 'needs_reassignment' end,
        'reviewer_name', v_reviewer,
        'role', case when a.reviewer_basis = 'hr_final' then 'HR'
                     when coalesce(v_executive, false) then 'CEO or CTO'
                     when exists (select 1 from employees le join employees m on m.id = le.manager_id where le.id = lr.employee_id and m.user_id = a.approver_id) then 'Manager'
                     else 'Reviewer' end,
        'since', a.created_at,
        'submitted_at', coalesce(lr.submitted_at, lr.created_at),
        'hr_reasons', case when a.reviewer_basis = 'hr_final' or a.approver_id is not null then leave_hr_final_reasons(lr.id) else '[]'::jsonb end,
        'hr_names', case when a.reviewer_basis is distinct from 'hr_final' and jsonb_array_length(leave_hr_final_reasons(lr.id)) > 0 then leave_hr_final_names(lr.id) end,
        'reason', v_block,
        'who_arranges', case when v_block is null then null else 'An HR Admin of the company can name a reviewer.' end,
        'owner', case when v_block is null then 'reviewer' else 'hr' end,
        'reviewer_rule', case when coalesce(v_executive, false) then 'global_executive' else 'line_or_executive' end,
        'can_be_named', v_block is not null and v_nameable,
        'next_action', case
          when v_block is null and a.reviewer_basis is distinct from 'hr_final' and jsonb_array_length(leave_hr_final_reasons(lr.id)) > 0
            then coalesce(v_reviewer, 'The reviewer') || ' confirms cover first, then HR decides.'
          when v_block is null then coalesce(v_reviewer, 'The reviewer') || ' decides this request.'
          when a.reviewer_basis = 'hr_final' then 'HR Admin access (cover) must be given to an eligible person. The request is kept.'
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
$function$;

CREATE OR REPLACE FUNCTION public.hr_leave_requests_waiting_on_hr()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
           and ((w.state #>> '{step,state}' = 'needs_reassignment' and w.state #>> '{step,role}' is distinct from 'HR')
                or (not hr_integrity_enabled('leave_manager_then_hr') and (w.state #>> '{advance,status}' = 'requested' or w.state #>> '{recovery_exception,status}' = 'requested')))
      ) t), '[]'::jsonb);
end;
$function$;

CREATE OR REPLACE FUNCTION public.leave_request_reviews_to_decide()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'request_id', lr.id, 'kind', r.kind, 'label', public.leave_request_review_label(r.kind), 'reviewer_role', r.reviewer_role, 'basis', r.basis,
             'can_agree', r.kind <> 'pl_part_day',
             'employee_name', btrim(e.first_name || ' ' || e.last_name), 'leave_type_code', lr.leave_type_code,
             'start_date', lr.start_date, 'end_date', lr.end_date, 'total_days', lr.total_days, 'requested_at', r.requested_at)
           order by lr.start_date, lr.id, r.kind)
      -- (leave QA) every WAITING request the caller could review, and what each still needs NOW: a review with no stored row is listed too
      from public.leave_requests lr
      join public.employees e on e.id = lr.employee_id
      cross join lateral public.leave_request_reviews_outstanding(lr.id) r
     where lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')
       and (has_role('finance', e.company_id) or has_role('hr_admin', e.company_id, e.country_code))
       and r.status = 'requested' and e.user_id is distinct from auth.uid()
       and (r.reviewer_role = 'finance' or not public.hr_integrity_enabled('leave_manager_then_hr')
            or not exists (select 1 from public.approvals p where p.entity_type = 'leave_request' and p.entity_id = lr.id and p.decision = 'pending'))
       and (case when r.reviewer_role = 'finance' then has_role('finance', e.company_id) else has_role('hr_admin', e.company_id, e.country_code) end)
  ), '[]'::jsonb);
end;
$function$;
