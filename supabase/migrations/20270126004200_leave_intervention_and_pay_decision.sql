-- Row 130.
-- Q7: ordinary leave still waiting at the manager after four working days (or urgent, after one) can be decided by an independent HR Admin.
-- Q8: a sole HR employee's own leave is one decision by their CEO/CTO manager. Q11: it can be moved to the other CEO/CTO, by hand and audited.
-- Q24: the pay-change step offered on screen is the one the database accepts (Finance checks; job title included).
-- Additive. No data is rewritten, no role is granted, no schedule or delivery switch changes.

-- Requests that were the sole HR employee's own when they were sent. The route is fixed then, so a temporary HR Admin given later
-- (cover while someone is away) does not change how the request is decided.
create table if not exists public.leave_sole_hr_requests (
  request_id uuid primary key references public.leave_requests(id) on delete cascade,
  marked_at  timestamptz not null default now()
);
alter table public.leave_sole_hr_requests enable row level security;
revoke all on table public.leave_sole_hr_requests from public, anon, authenticated;

create or replace function public._leave_sole_hr_mark() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.leave_sole_hr_requests (request_id)
    select lr.id from public.leave_requests lr join public.employees e on e.id = lr.employee_id
     where lr.id = new.entity_id and public.user_has_role(e.user_id, 'hr_admin', e.company_id) and not public._hr_other_hr_exists(e.id)
  on conflict (request_id) do nothing;
  return null;
end $$;
revoke all on function public._leave_sole_hr_mark() from public, anon, authenticated;
drop trigger if exists leave_sole_hr_mark on public.approvals;
create trigger leave_sole_hr_mark after insert on public.approvals
  for each row when (new.entity_type = 'leave_request') execute function public._leave_sole_hr_mark();
-- requests already waiting when this is installed
insert into public.leave_sole_hr_requests (request_id)
  select lr.id from public.leave_requests lr join public.employees e on e.id = lr.employee_id
   where lr.status in ('submitted', 'pending_approval') and lr.deleted_at is null
     and public.user_has_role(e.user_id, 'hr_admin', e.company_id) and not public._hr_other_hr_exists(e.id)
on conflict (request_id) do nothing;

-- Is this the sole HR employee's own request?
create or replace function public._leave_sole_hr_request(p_request_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.leave_requests lr join public.employees e on e.id = lr.employee_id
     where lr.id = p_request_id and public.user_has_role(e.user_id, 'hr_admin', e.company_id)
       and (exists (select 1 from public.leave_sole_hr_requests m where m.request_id = lr.id) or not public._hr_other_hr_exists(e.id)))
$$;
revoke all on function public._leave_sole_hr_request(uuid) from public, anon, authenticated;

-- The one person who may decide such a request alone: a CEO or CTO for all companies who is the employee's actual manager, or the one
-- it was moved to through leave_founder_cover. Never the employee, never anyone else, and no HR role is given.
create or replace function public.leave_sole_hr_decider(p_request_id uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null and public._leave_sole_hr_request(p_request_id) and public._lc_founder(p_user) and exists (
    select 1 from public.leave_requests lr join public.employees e on e.id = lr.employee_id
     where lr.id = p_request_id and e.user_id is distinct from p_user and (
       exists (select 1 from public.employees m where m.id = e.manager_id and m.user_id = p_user)
       or exists (select 1 from public.approvals a where a.entity_type = 'leave_request' and a.entity_id = lr.id and a.approver_id = p_user
                    and public._leave_step_named_by_hr(a.id, p_user))))
$$;
revoke all on function public.leave_sole_hr_decider(uuid, uuid) from public, anon, authenticated;

-- approval_decide_internal restated from 20270126002500_leave_manager_then_hr_decision.sql.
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
      where r.id = v_approval.entity_id and e.user_id is distinct from p_actor and (has_role('hr_admin', e.company_id, e.country_code) or leave_sole_hr_decider(r.id, p_actor))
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
    -- Row 130 (Q8): the sole HR employee's own leave, decided by their founder manager (or the founder it was moved to), is one decision:
    -- the HR items are recorded here, with the same functions and checks, and no second step is opened.
    if leave_sole_hr_decider(v_approval.entity_id, p_actor) then
      if length(btrim(coalesce(p_comments, ''))) < 3 then
        raise exception 'Add a short reason: this one decision also covers the HR items on this request. Nothing was saved.' using errcode = '22023', hint = 'sole_hr_reason';
      end if;
      perform _leave_hr_final_record(v_approval.entity_id, p_comments);
    else
    -- The manager's step only confirms cover or the absence: HR decides next, and nothing is deducted until then.
    insert into approvals (entity_type, entity_id, step_order, decision, reviewer_basis)
    values ('leave_request', v_approval.entity_id, v_approval.step_order + 1, 'pending', 'hr_final');
    update leave_requests set status = 'pending_approval' where id = v_approval.entity_id;
    perform _lc_notify(array(select h.user_id from leave_hr_final_holders(v_approval.entity_id) h), 'leave_hr_decision',
      jsonb_build_object('key', 'leave:' || v_approval.entity_id || ':hr', 'request_id', v_approval.entity_id, 'text', 'A leave request is waiting for the HR decision.'));
    return;
    end if;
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

-- hr_decide_leave_advance restated from 20270126000600_hr_leave_ledger_integrity.sql.
create or replace function public.hr_decide_leave_advance(p_request_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  lr public.leave_requests%rowtype;
  e public.employees%rowtype;
  v_x public.leave_advance_agreements%rowtype;
  v_chk jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may decide an advance of Annual Leave.' using errcode = '42501';
  end if;
  select * into lr from public.leave_requests where id = p_request_id and deleted_at is null for update;
  if lr.id is not null then
    select * into e from public.employees where id = lr.employee_id;
  end if;
  -- one answer for "not found" and "not yours"
  if lr.id is null or not (has_role('hr_admin', e.company_id, e.country_code) or (current_setting('leave.hr_final', true) = lr.id::text and leave_sole_hr_decider(lr.id, auth.uid()))) then
    raise exception 'Only HR Admin may decide an advance of Annual Leave.' using errcode = '42501';
  end if;
  if e.user_id = auth.uid() then
    raise exception 'You cannot decide the advance on your own leave request. Ask another HR Admin.' using errcode = '42501';
  end if;
  if coalesce(lr.advance_days, 0) <= 0 and not exists (select 1 from public.leave_advance_agreements x where x.leave_request_id = lr.id) then
    raise exception 'This request asks for no advance leave, so there is nothing to decide.';
  end if;
  if p_decision is null or p_decision not in ('agreed', 'declined') then
    raise exception 'Choose Agree or Decline.';
  end if;
  if p_decision = 'declined' and v_note is null then
    raise exception 'Give a reason for declining: the employee and the manager see it.';
  end if;
  if length(coalesce(v_note, '')) > 500 then
    raise exception 'The note must be 500 characters or fewer.';
  end if;

  if coalesce(lr.advance_days, 0) > 0 then
    insert into public.leave_advance_agreements (leave_request_id, employee_id, company_id, advance_days, consented_at)
    values (lr.id, lr.employee_id, e.company_id, lr.advance_days, lr.created_at)
    on conflict (leave_request_id) do nothing;
  end if;
  select * into v_x from public.leave_advance_agreements where leave_request_id = lr.id for update;
  if v_x.status <> 'requested' then
    if v_x.status = p_decision and v_x.decided_by = auth.uid() then
      return jsonb_build_object('request_id', lr.id, 'status', v_x.status, 'advance_days', v_x.advance_days, 'decided_at', v_x.decided_at, 'replayed', true);
    end if;
    raise exception 'The advance on this request has already been decided (%). A decision cannot be changed.', v_x.status;
  end if;
  if lr.status not in ('submitted', 'pending_approval') then
    raise exception 'This request is no longer waiting for a decision (%).', lr.status;
  end if;

  -- Round 2: HR agrees to the amount the advance really is NOW, never to a figure captured earlier. Same lock order as a decision
  -- (the request row, then the person's ledger locks). Declining is always possible.
  if p_decision = 'agreed' then
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || lr.employee_id::text));
    perform pg_advisory_xact_lock(hashtext('leave_ledger:' || lr.employee_id::text));
    v_chk := public.leave_advance_recheck(lr.id, null);
    if v_chk ->> 'state' = 'balance_unknown' then
      raise exception 'The advance on this request cannot be worked out: %. Confirm the Annual Leave balance on the employee''s Leave tab first, then decide the advance. Nothing was saved.',
        rtrim(coalesce(v_chk ->> 'confirmation_reason', 'HR has not confirmed this balance'), '.') using errcode = '23514', hint = 'advance_balance_unknown';
    elsif v_chk ->> 'state' = 'over_limit' then
      raise exception 'Agreeing would leave % day(s) of advance Annual Leave outstanding. The limit is % at any one time. Decline the advance, or ask the employee for a shorter request. Nothing was saved.',
        trim_scale((v_chk ->> 'advance_after')::numeric), trim_scale((v_chk ->> 'advance_limit')::numeric) using errcode = '23514', hint = 'advance_over_limit';
    elsif v_chk ->> 'state' = 'consent_needed' then
      raise exception 'This request now needs % day(s) of advance Annual Leave and the employee has agreed to % day(s). The employee must confirm the new figure on My Leave before HR can agree. Nothing was saved.',
        trim_scale((v_chk ->> 'advance_needed')::numeric), trim_scale((v_chk ->> 'consented_days')::numeric) using errcode = '23514', hint = 'advance_consent_needed';
    end if;
  end if;

  update public.leave_advance_agreements
     set status = p_decision, decided_by = auth.uid(), decided_at = now(), decision_note = v_note
   where id = v_x.id
  returning * into v_x;
  return jsonb_build_object('request_id', lr.id, 'status', v_x.status, 'advance_days', v_x.advance_days, 'decided_at', v_x.decided_at, 'replayed', false);
end;
$$;

-- leave_decide_request_review restated from 20270126000600_hr_leave_ledger_integrity.sql.
create or replace function public.leave_decide_request_review(p_request_id uuid, p_kind text, p_decision text, p_note text, p_basis_key text, p_reconciliation jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  lr public.leave_requests%rowtype;
  e public.employees%rowtype;
  v_r public.leave_request_reviews%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_refusal constant text := 'This review could not be found, or it is not yours to decide.';
  v_o record;
  v_same public.leave_request_reviews%rowtype;
  v_finance boolean := p_kind = 'closed_period';
  v_month text;
  v_rec jsonb;
  v_finding text;
  v_amount numeric;
  v_currency text;
  v_run uuid;
  v_basis jsonb;
  v_months text[] := '{}';
  v_state text;
  v_hr uuid;
  v_fid uuid;
  v_adj uuid;
  v_carry boolean;
  v_needs_hr boolean := false;
  v_holds text[] := '{}';
  v_carried integer := 0;
  v_stored jsonb;
  v_given jsonb;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception '%', v_refusal using errcode = '42501';
  end if;
  select * into lr from public.leave_requests where id = p_request_id and deleted_at is null for update;
  if lr.id is null then
    raise exception '%', v_refusal using errcode = '42501';
  end if;
  select * into e from public.employees where id = lr.employee_id;
  if p_kind is null or not (case when v_finance then has_role('finance', e.company_id) else has_role('hr_admin', e.company_id, e.country_code) or (current_setting('leave.hr_final', true) = p_request_id::text and leave_sole_hr_decider(p_request_id, auth.uid())) end) then
    raise exception '%', v_refusal using errcode = '42501';
  end if;
  -- ORDER: the same payroll period locks, in calendar order, that the leave approval and a payroll run leaving draft take. The facts are
  -- read after them, so a payroll submission and this decision never both act on the other's old state.
  perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || e.company_id::text || ':' || extract(year from m.d)::int::text || ':' || extract(month from m.d)::int::text, 0))
     from generate_series(date_trunc('month', lr.start_date), date_trunc('month', lr.end_date), interval '1 month') with ordinality as m(d, n)
    where m.n <= 24;
  select * into v_o from public.leave_request_reviews_outstanding(lr.id) o where o.kind = p_kind limit 1;
  if v_o.review_id is not null then
    select * into v_r from public.leave_request_reviews where id = v_o.review_id for update;
  end if;
  -- a decision already recorded for exactly the key that was sent (a retry, or another reviewer got there first)
  if p_basis_key is not null then
    select * into v_same from public.leave_request_reviews
     where leave_request_id = lr.id and kind = p_kind and status <> 'requested' and basis ->> 'key' = p_basis_key order by decided_at desc limit 1;
  end if;
  if v_o.kind is null and v_same.id is null
     and not exists (select 1 from public.leave_request_reviews x where x.leave_request_id = lr.id and x.kind = p_kind) then
    raise exception '%', v_refusal using errcode = '42501';
  end if;
  if e.user_id = auth.uid() then
    raise exception 'You cannot decide a review of your own leave request. Ask another % of your company.', case when v_finance then 'Finance person' else 'HR Admin' end using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('agreed', 'declined') then
    raise exception 'Choose Agree or Decline.';
  end if;
  if v_same.id is not null then
    if v_same.status = p_decision and v_same.decided_by = auth.uid() then
      -- A repeat is the SAME statement. A different finding or figure for the key already decided is not a repeat: the first decision
      -- stands, nothing is changed, and the answer says so (a changed figure is settled on the finding, never by deciding again).
      select jsonb_object_agg(to_char(make_date(f.period_year, f.period_month, 1), 'YYYY-MM'), f.stated) into v_stored from public.leave_pay_findings f where f.review_id = v_same.id;
      if v_stored is not null then
        select jsonb_object_agg(x.key, public.leave_pay_finding_normalise(x.value)) into v_given
          from jsonb_each(case when jsonb_typeof(p_reconciliation) = 'object' then p_reconciliation else '{}'::jsonb end) x;
        if v_given is distinct from v_stored then
          raise exception 'This review was already decided, with different payroll details from the ones sent now. Your first decision stands and nothing was changed. Refresh to see it; a changed figure is settled under "Leave pay differences".'
            using errcode = 'P0001', hint = 'review_already_decided';
        end if;
      end if;
      return jsonb_build_object('request_id', lr.id, 'kind', v_same.kind, 'status', v_same.status, 'decided_at', v_same.decided_at, 'months', v_same.basis -> 'months', 'replayed', true);
    end if;
    raise exception 'This review has already been decided (%). A decision cannot be changed. Refresh to see what is still waiting.', v_same.status using errcode = 'P0001', hint = 'review_already_decided';
  end if;
  if lr.status not in ('submitted', 'pending_approval') then
    raise exception 'This request is no longer waiting for a decision (%).', lr.status;
  end if;
  -- THE BINDING. What is outstanding now must be exactly what the reviewer was shown.
  if v_o.kind is null or v_o.status <> 'requested' or p_basis_key is null or p_basis_key is distinct from (v_o.basis ->> 'key') then
    raise exception '%', case when v_finance then 'Payroll changed. Review the updated months before deciding. Nothing was saved.'
                              else 'This request changed after you opened it. Review it again before deciding. Nothing was saved.' end
      using errcode = 'P0001', hint = 'review_basis_changed';
  end if;
  if p_decision = 'declined' and v_note is null then
    raise exception 'Give a reason for declining. Then tell the employee the reason yourself, in private.';
  end if;
  if length(coalesce(v_note, '')) > 500 then
    raise exception 'The note must be 500 characters or fewer.';
  end if;
  if p_kind = 'pl_part_day' and p_decision = 'agreed' then
    raise exception 'A half-day in Poland cannot be agreed yet: leave there is counted by scheduled hours and the app has no validated hours for this person. The request is kept. Decline it with a reason so the employee can send whole days, or leave it waiting. Nothing was saved.'
      using errcode = '23514', hint = 'second_review_on_hold';
  end if;

  v_basis := v_o.basis;
  -- EVERY month this agreement covers: Finance states what it found. A month that was not sent takes "unchanged", "difference" or
  -- "unresolved"; a month already sent takes the reconciliation finding. Checked for form here; nothing is worked out for the reviewer,
  -- and nothing sent by the browser decides eligibility.
  if v_finance and p_decision = 'agreed' then
    select coalesce(array_agg(m.value order by m.value), '{}') into v_months from jsonb_array_elements_text(coalesce(v_o.basis -> 'months', '[]'::jsonb)) m;
    if p_reconciliation is not null and (jsonb_typeof(p_reconciliation) <> 'object'
         or exists (select 1 from jsonb_object_keys(p_reconciliation) k where not (k = any (v_months)))) then
      raise exception 'The payroll details sent with this decision do not match the months shown. Refresh and decide again. Nothing was saved.' using errcode = 'P0001', hint = 'review_basis_changed';
    end if;
    foreach v_month in array v_months loop
      v_state := v_o.basis -> 'states' ->> v_month;
      v_rec := public.leave_pay_finding_normalise(p_reconciliation -> v_month);
      v_finding := v_rec ->> 'finding';
      if v_state is distinct from 'sent' then
        if v_finding is null or v_finding not in ('unchanged', 'difference', 'unresolved') then
          raise exception 'Payroll for % has not been sent. Say what this leave means for that run: its figures are unchanged, there is a known difference, or you cannot tell yet. Nothing was saved.', v_month using errcode = '22023';
        end if;
        if v_finding <> 'unchanged' and length(coalesce(v_rec ->> 'reason', '')) < 3 then
          raise exception 'Say what differs, or what you still have to find out, for %. Nothing was saved.', v_month using errcode = '22023';
        end if;
        continue;
      end if;
      if v_finding is null or v_finding not in ('no_difference', 'to_reconcile', 'underpaid', 'recover') then
        raise exception 'Payroll for % was already sent. Say what you found for that month: no pay difference, to reconcile outside the app, underpaid, or to recover. Nothing was saved.', v_month using errcode = '22023';
      end if;
      if v_finding = 'to_reconcile' and length(coalesce(v_rec ->> 'reason', '')) < 3 then
        raise exception 'Say what has to be reconciled for %. Nothing was saved.', v_month using errcode = '22023';
      end if;
      if v_finding in ('underpaid', 'recover') then
        if coalesce(v_rec ->> 'payment_confirmed', '') <> 'true' then
          raise exception 'A pay difference for % can be carried to the next payroll only after you have confirmed with whoever pays that the month was paid. Until then choose "to reconcile outside the app". Nothing was saved.', v_month using errcode = '22023';
        end if;
        v_amount := (v_rec ->> 'amount')::numeric;
        v_currency := coalesce(v_rec ->> 'currency', '');
        if v_amount is null or v_amount <= 0 or v_currency !~ '^[A-Z]{3}$' or length(coalesce(v_rec ->> 'reason', '')) < 3 then
          raise exception 'Give the amount as a positive number, its currency and the reason for the pay difference for %. Nothing was saved.', v_month using errcode = '22023';
        end if;
        v_run := (v_o.basis -> 'runs' ->> v_month)::uuid;
        if exists (select 1 from public.payroll_export_lines l where l.run_id = v_run and l.employee_id = lr.employee_id and l.component_code = 'basic_salary' and l.currency <> v_currency) then
          raise exception 'The currency for % must be the currency this person was paid in on that payroll run. Nothing was saved.', v_month using errcode = '22023';
        end if;
        if v_finding = 'recover' and length(coalesce(v_rec ->> 'authorisation', '')) < 3 then
          raise exception 'A recovery from pay for % needs who authorised it. Nothing was saved.', v_month using errcode = '22023';
        end if;
        -- Two people. The only HR agreement to this leave is this person's own: they cannot also state its pay figure as Finance.
        -- Nothing is saved, so the review stays in the list of every other Finance person of the company.
        if public.leave_request_hr_evidence(lr.id) is not null and public.leave_request_hr_evidence_from_other(lr.id, array[auth.uid()]) is null then
          raise exception 'You agreed to this leave as HR, so you cannot also state its pay figure as Finance. Another Finance person of your company decides this review: it stays in their list. Nothing was saved.'
            using errcode = '42501', hint = 'same_person_hr_and_finance';
        end if;
      end if;
    end loop;
  end if;

  -- The decision covers exactly the key that was shown. A stored row is decided in place; where none was stored the decision writes it.
  -- An earlier agreement is never touched. The review row carries no figure, reason or authorisation: the employee can read it.
  if v_r.id is not null then
    update public.leave_request_reviews
       set status = p_decision, decided_by = auth.uid(), decided_at = now(), decision_note = v_note, basis = v_basis
     where id = v_r.id
    returning * into v_r;
  else
    insert into public.leave_request_reviews (leave_request_id, employee_id, company_id, kind, reviewer_role, basis, status, requested_at, decided_by, decided_at, decision_note)
    values (lr.id, lr.employee_id, e.company_id, p_kind, v_o.reviewer_role, v_basis, p_decision, coalesce(v_o.requested_at, now()), auth.uid(), now(), v_note)
    returning * into v_r;
  end if;
  if v_finance and p_decision = 'agreed' then
    -- HR's own classification of this leave, if HR has already given one for the request as it is (reused; no extra step) -- given by
    -- somebody else: the Finance reviewer's own HR agreement is never the evidence for a figure they state here.
    v_hr := public.leave_request_hr_evidence_from_other(lr.id, array[auth.uid()]);
    foreach v_month in array v_months loop
      v_rec := public.leave_pay_finding_normalise(p_reconciliation -> v_month);
      v_finding := v_rec ->> 'finding';
      v_carry := v_finding in ('underpaid', 'recover') and v_hr is not null;
      -- An earlier hold of the SAME leave and month (its run was returned and the month prepared again, so Finance was asked again) is
      -- answered by this statement: it is closed with its history, so that one question never holds a month twice.
      update public.leave_pay_findings f
         set status = 'settled', resolution = jsonb_build_object('finding', 'superseded', 'reason', 'Finance reviewed this month again for the same leave'),
             resolved_by = auth.uid(), resolved_at = now(),
             history = f.history || jsonb_build_object('event', 'superseded by a later review of the same month', 'by', auth.uid(), 'at', now(), 'review_id', v_r.id, 'earlier_finding', f.finding)
       where f.leave_request_id = lr.id and f.period_year = split_part(v_month, '-', 1)::int and f.period_month = split_part(v_month, '-', 2)::int
         and f.status = 'open' and f.finding in ('difference', 'unresolved') and f.review_id <> v_r.id;
      insert into public.leave_pay_findings (leave_request_id, review_id, employee_id, company_id, period_year, period_month, run_id, run_state, stated, finding,
                                             payment_confirmed, amount, currency, reason, authorisation, status, hr_review_id, recorded_by, resolution, resolved_by, resolved_at, finance_actors)
      values (lr.id, v_r.id, lr.employee_id, e.company_id, split_part(v_month, '-', 1)::int, split_part(v_month, '-', 2)::int, (v_o.basis -> 'runs' ->> v_month)::uuid,
              v_o.basis -> 'states' ->> v_month, v_rec, v_finding, coalesce(v_rec ->> 'payment_confirmed', '') = 'true', (v_rec ->> 'amount')::numeric, v_rec ->> 'currency',
              v_rec ->> 'reason', v_rec ->> 'authorisation', case when v_finding in ('unchanged', 'no_difference') or v_carry then 'settled' else 'open' end,
              case when v_carry then v_hr end, auth.uid(),
              case when v_finding in ('unchanged', 'no_difference') or v_carry then v_rec end,
              case when v_finding in ('unchanged', 'no_difference') or v_carry then auth.uid() end,
              case when v_finding in ('unchanged', 'no_difference') or v_carry then now() end,
              case when v_finding in ('underpaid', 'recover') then array[auth.uid()] else '{}'::uuid[] end)
      returning id into v_fid;
      if v_carry then
        insert into public.leave_payroll_adjustments (leave_request_id, review_id, employee_id, company_id, original_period_year, original_period_month, original_run_id,
                                                      direction, amount, currency, reason, authorisation, recorded_by, finding_id, hr_evidence)
        values (lr.id, v_r.id, lr.employee_id, e.company_id, split_part(v_month, '-', 1)::int, split_part(v_month, '-', 2)::int, (v_o.basis -> 'runs' ->> v_month)::uuid,
                case when v_finding = 'recover' then 'recover' else 'pay_employee' end, (v_rec ->> 'amount')::numeric, v_rec ->> 'currency',
                v_rec ->> 'reason', v_rec ->> 'authorisation', auth.uid(), v_fid, 'HR agreement to the request (review ' || v_hr || ')')
        returning id into v_adj;
        update public.leave_pay_findings set adjustment_id = v_adj where id = v_fid;
        v_carried := v_carried + 1;
      elsif v_finding in ('underpaid', 'recover') then
        v_needs_hr := true;   -- kept as Finance's proposal; nothing is carried until HR has classified the leave
      elsif v_finding in ('difference', 'unresolved') then
        v_holds := v_holds || v_month;
      end if;
    end loop;
  end if;
  return jsonb_build_object('request_id', lr.id, 'kind', v_r.kind, 'status', v_r.status, 'decided_at', v_r.decided_at, 'months', v_r.basis -> 'months', 'replayed', false,
                            'carried', v_carried, 'needs_hr_classification', v_needs_hr, 'held_months', to_jsonb(v_holds));
end;
$$;

-- hr_decide_recovery_limit_exception restated from 20270126000600_hr_leave_ledger_integrity.sql.
create or replace function public.hr_decide_recovery_limit_exception(p_request_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  lr public.leave_requests%rowtype;
  v_x public.recovery_limit_exceptions%rowtype;
  v_company uuid;
  v_ev jsonb;
  v_note text := btrim(coalesce(p_note, ''));
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may decide a Recovery Leave exception.' using errcode = '42501';
  end if;
  select * into lr from public.leave_requests where id = p_request_id and deleted_at is null for update;
  if lr.id is not null then
    select e.company_id into v_company from public.employees e where e.id = lr.employee_id;
  end if;
  if lr.id is null or not (has_role('hr_admin', v_company) or (current_setting('leave.hr_final', true) = lr.id::text and leave_sole_hr_decider(lr.id, auth.uid()))) then
    raise exception 'Only HR Admin may decide a Recovery Leave exception.' using errcode = '42501';
  end if;
  if lr.employee_id is not distinct from public.current_employee_id() then
    raise exception 'You cannot decide an exception on your own leave request. Ask another HR Admin.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'declined') then
    raise exception 'Choose Approve or Decline.';
  end if;
  if v_note = '' then
    raise exception 'A reason is required for this decision.';
  end if;
  if length(v_note) > 500 then
    raise exception 'The reason must be 500 characters or fewer.';
  end if;

  select * into v_x from public.recovery_limit_exceptions where leave_request_id = p_request_id for update;
  if v_x.id is null then
    raise exception 'No exception was asked for on this request.';
  end if;
  if v_x.status <> 'requested' then
    if v_x.status = p_decision and v_x.decided_by = auth.uid() then
      return jsonb_build_object('request_id', p_request_id, 'status', v_x.status, 'approved_for_days', v_x.recovery_days, 'usual_limit', v_x.usual_limit, 'decided_at', v_x.decided_at, 'replayed', true);
    end if;
    raise exception 'This exception has already been decided (%). A decision cannot be changed.', v_x.status;
  end if;
  if lr.status not in ('submitted', 'pending_approval') then
    raise exception 'This request is no longer waiting for a decision (%).', lr.status;
  end if;

  -- the break as it stands NOW: the approval covers exactly these days
  v_ev := public.recovery_break_evaluate(lr.employee_id, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end, lr.leave_type_code, lr.id);
  update public.recovery_limit_exceptions
  set status = p_decision, decided_by = auth.uid(), decided_at = now(), decision_note = v_note,
      break_start = (v_ev ->> 'break_start')::date, break_end = (v_ev ->> 'break_end')::date, joined_to_annual = (v_ev ->> 'joined_to_annual')::boolean,
      usual_limit = (v_ev ->> 'usual_limit')::numeric, recovery_days = greatest((v_ev ->> 'recovery_days')::numeric, 0.5)
  where id = v_x.id
  returning * into v_x;
  return jsonb_build_object('request_id', p_request_id, 'status', v_x.status, 'approved_for_days', v_x.recovery_days, 'usual_limit', v_x.usual_limit, 'decided_at', v_x.decided_at, 'replayed', false);
end;
$$;

-- _pay_change_view restated from 20270126000700_hr_personal_adjustments_scoped_approvals.sql.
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
  -- Row 130 (Q24): the names are the people the database will accept for this exact change.
  select coalesce(array_agg(distinct coalesce(hr_person_name(u.user_id), 'an authorised person')), '{}') into v_names
    from user_roles u where u.revoked_at is null and u.role in ('finance', 'hr_admin') and _pay_change_can_check(u.user_id, a.id);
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
    when a.status = 'waiting' and _pay_change_can_check(p_viewer, a.id) then 'approve'
    when a.status = 'waiting' and a.prepared_by = p_viewer then 'prepared'
    else 'view' end;
  v_next := case
    when a.status = 'waiting' and v_stale then 'Pay for this employee changed after this was prepared, so it can no longer be approved as it stands. ' || v_preparer || ' withdraws it and prepares it again.'
    when a.status = 'waiting' and pay_change_needs_authority(a.id) and pay_change_authorised_by(a.id, null) is null then 'Waiting for a CEO or CTO to authorise these terms. Finance checks them after that. Nothing changes until both are done.'
    when a.status = 'waiting' and cardinality(v_names) > 0 then case when hr_integrity_enabled('pay_founder_authority') then 'Waiting for the Finance check: ' else 'Waiting for a second authorised person to approve: ' end || array_to_string(v_names, ', ') || '. Nothing changes until then.'
    when a.status = 'waiting' and hr_integrity_enabled('pay_founder_authority') then 'Nobody can make the Finance check for ' || coalesce(v_company, 'this company') || ' yet. An administrator gives the Finance role for this company to someone who did not prepare or authorise it, in People & Access. Nothing changes until then.'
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

-- ---- Q7: delayed ordinary leave -----------------------------------------------------------------------------------------------------
-- One rule for the list and the decision: the employee's own working calendar and time zone, the age of the current step.
create or replace function public._leave_step_age(p_approval_id uuid, out age int, out urgent boolean, out ordinary boolean, out due boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a public.approvals%rowtype; lr public.leave_requests%rowtype; e public.employees%rowtype;
begin
  select * into a from public.approvals where id = p_approval_id;
  select * into lr from public.leave_requests where id = a.entity_id;
  select * into e from public.employees where id = lr.employee_id;
  age := public.hr_working_days_between(e.country_code, a.created_at, now());
  urgent := lr.start_date <= (now() at time zone public.country_timezone(e.country_code))::date + 2 or public._hr_leave_meets_payroll(lr.id);
  ordinary := a.reviewer_basis is distinct from 'hr_final' and jsonb_array_length(public.leave_hr_final_reasons(lr.id)) = 0
              and not exists (select 1 from public.leave_request_reviews_outstanding(lr.id));
  due := coalesce(age >= 4 or (urgent and age >= 1), false);
end $$;
revoke all on function public._leave_step_age(uuid) from public, anon, authenticated;

-- Manager steps still waiting, for HR Admins of the company: how long, whether HR may decide now, and if not, what has to happen.
create or replace function public.leave_manager_steps_waiting() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'approval_id', a.id, 'request_id', lr.id, 'employee_id', e.id, 'company_id', e.company_id, 'employee_name', btrim(e.first_name || ' ' || e.last_name),
        'leave_type_code', lr.leave_type_code, 'start_date', lr.start_date, 'end_date', lr.end_date, 'total_days', lr.total_days,
        'submitted_at', coalesce(lr.submitted_at, lr.created_at), 'step_since', a.created_at,
        'manager_name', public.hr_person_name(a.approver_id), 'working_days', s.age, 'urgent', s.urgent, 'ordinary', s.ordinary,
        'calendar_missing', s.age is null, 'can_decide', s.ordinary and s.due and not public._leave_sole_hr_request(lr.id))
      order by lr.start_date, lr.id)
      from public.approvals a
      join public.leave_requests lr on lr.id = a.entity_id and lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')
      join public.employees e on e.id = lr.employee_id
      cross join lateral public._leave_step_age(a.id) s
     where a.entity_type = 'leave_request' and a.decision = 'pending' and a.reviewer_basis is distinct from 'hr_final'
       and public.has_role('hr_admin', e.company_id, e.country_code) and e.user_id is distinct from auth.uid() and a.approver_id is distinct from auth.uid()
  ), '[]'::jsonb);
end $$;
revoke all on function public.leave_manager_steps_waiting() from public, anon;
grant execute on function public.leave_manager_steps_waiting() to authenticated;

create or replace function public.leave_hr_direct_decide(p_approval_id uuid, p_approve boolean, p_note text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.approvals%rowtype; e public.employees%rowtype; s record;
  v_note text := btrim(coalesce(p_note, ''));
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into a from public.approvals where id = p_approval_id for update;
  if a.entity_type = 'leave_request' then
    select x.* into e from public.leave_requests lr join public.employees x on x.id = lr.employee_id where lr.id = a.entity_id and lr.deleted_at is null;
  end if;
  if e.id is null or not public.has_role('hr_admin', e.company_id, e.country_code) or e.user_id = auth.uid() then
    raise exception 'This request is not yours to decide.' using errcode = '42501';
  end if;
  if a.decision <> 'pending' then raise exception 'Someone already decided this request. Reload the page.' using errcode = '55000', hint = 'leave_already_decided'; end if;
  if public._leave_sole_hr_request(a.entity_id) then
    raise exception 'This is the only HR person''s own leave. Move it to the other CEO or CTO; HR cover does not decide it.' using errcode = '42501', hint = 'leave_sole_hr';
  end if;
  select * into s from public._leave_step_age(a.id);
  if not s.ordinary then raise exception 'This request needs its usual steps, so HR cannot decide it this way.' using errcode = '42501'; end if;
  if s.age is null then
    raise exception 'The working calendar for this country is not set up, so the waiting time cannot be worked out. Add the calendar, then try again. Nothing was saved.' using errcode = '55000', hint = 'leave_calendar_missing';
  end if;
  if not s.due then raise exception 'The manager still has time to decide this. HR can decide after four working days, or after one when it is urgent.' using errcode = '55000', hint = 'leave_not_due'; end if;
  if p_approve is null or char_length(v_note) not between 5 and 500 then
    raise exception 'Confirm the team cover, or that the absence happened, in a short reason (5 to 500 characters).' using errcode = '22023';
  end if;
  -- the step is taken and decided in this one transaction; the history row says who it was taken from and why
  update public.approvals set approver_id = auth.uid(), reviewer_basis = null, reassignment_needed_at = null, reassignment_reason = null where id = a.id;
  perform public.approval_decide_internal(a.id, case when p_approve then 'approved' else 'rejected' end::public.approval_decision, v_note, auth.uid(), 'user');
  update public.approvals set reviewer_basis = 'hr_direct' where id = a.id;
  insert into public.approval_reassignments (approval_id, leave_request_id, employee_id, company_id, kind, from_approver_id, to_approver_id, reason, actor_id)
    values (a.id, a.entity_id, e.id, e.company_id, 'hr_reassignment', a.approver_id, auth.uid(), left('HR decided after the waiting time. ' || v_note, 500), auth.uid());
  perform public._lc_notify(array[a.approver_id], 'approval_decided_by_hr',
    jsonb_build_object('key', a.id::text, 'request_id', a.entity_id, 'text', 'HR decided a leave request that was waiting for you.'));
  return case when p_approve then 'approved' else 'rejected' end;
end $$;
revoke all on function public.leave_hr_direct_decide(uuid, boolean, text) from public, anon;
grant execute on function public.leave_hr_direct_decide(uuid, boolean, text) to authenticated;

-- Naming a reviewer for the only HR person's own leave: only a CEO or CTO for all companies, never the person doing the naming.
create or replace function public._leave_sole_hr_reassign_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public._leave_sole_hr_request(new.leave_request_id) and (new.to_approver_id is not distinct from auth.uid() or not public._lc_founder(new.to_approver_id)) then
    raise exception 'This is the only HR person''s own leave. It can only be moved to the other CEO or CTO.' using errcode = '42501', hint = 'leave_sole_hr';
  end if;
  return new;
end $$;
revoke all on function public._leave_sole_hr_reassign_guard() from public, anon, authenticated;
drop trigger if exists leave_sole_hr_reassign_guard on public.approval_reassignments;
create trigger leave_sole_hr_reassign_guard before insert on public.approval_reassignments
  for each row when (new.kind = 'hr_reassignment') execute function public._leave_sole_hr_reassign_guard();

-- ---- Q11: the sole HR employee's own leave moved to the other CEO/CTO ----------------------------------------------------------------
-- Who may move it: someone who is not the employee and not the new approver, and who is an HR Admin of the company (the cover an
-- administrator grants) or a CEO/CTO for all companies. It moves once; it moves again only if the new approver can no longer act.
create or replace function public.leave_founder_cover_options() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'approval_id', a.id, 'request_id', lr.id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'company_id', e.company_id,
        'leave_type_code', lr.leave_type_code, 'start_date', lr.start_date, 'end_date', lr.end_date,
        'with_name', public.hr_person_name(a.approver_id), 'step_since', a.created_at, 'working_days', s.age, 'urgent', s.urgent,
        'founders', case when m.mover then f.list end, 'can_move', m.mover and f.list is not null,
        'mine', e.user_id = auth.uid(), 'applicant_name', btrim(e.first_name || ' ' || e.last_name)) order by lr.start_date, lr.id)
      from public.approvals a
      join public.leave_requests lr on lr.id = a.entity_id and lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')
      join public.employees e on e.id = lr.employee_id
      cross join lateral public._leave_step_age(a.id) s
      cross join lateral (select jsonb_agg(jsonb_build_object('employee_id', m.id, 'name', public.hr_person_name(m.user_id)) order by m.id) as list
                            from public.employees m where public._lc_founder(m.user_id) and m.deleted_at is null and m.user_id is distinct from e.user_id
                             and m.user_id is distinct from a.approver_id and m.user_id <> auth.uid()) f
      cross join lateral (select e.user_id is distinct from auth.uid() and (public.has_role('hr_admin', e.company_id, e.country_code) or public._lc_founder(auth.uid())) as mover) m
     where a.entity_type = 'leave_request' and a.decision = 'pending' and (a.approver_id is distinct from auth.uid() or f.list is not null)
       and public._leave_sole_hr_request(lr.id)
       and (e.user_id = auth.uid() or m.mover)
       and (public._leave_step_block_reason(a.id) is not null or ((coalesce(s.age >= 4, false) or (s.urgent and coalesce(s.age, 0) >= 1))
             and not public._leave_step_named_by_hr(a.id, a.approver_id)))
  ), '[]'::jsonb);
end $$;
revoke all on function public.leave_founder_cover_options() from public, anon;
grant execute on function public.leave_founder_cover_options() to authenticated;

create or replace function public.leave_founder_cover(p_approval_id uuid, p_founder_employee_id uuid, p_reason text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.approvals%rowtype; e public.employees%rowtype; f public.employees%rowtype; s record;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into a from public.approvals where id = p_approval_id for update;
  if a.entity_type = 'leave_request' then
    select x.* into e from public.leave_requests lr join public.employees x on x.id = lr.employee_id where lr.id = a.entity_id and lr.deleted_at is null;
  end if;
  if e.id is null or e.user_id = auth.uid() or not (public.has_role('hr_admin', e.company_id, e.country_code) or public._lc_founder(auth.uid()))
     or not public._leave_sole_hr_request(a.entity_id) then
    raise exception 'You cannot move this request.' using errcode = '42501';
  end if;
  select * into f from public.employees where id = p_founder_employee_id and deleted_at is null;
  if f.id is null or not public._lc_founder(f.user_id) or f.user_id = e.user_id then raise exception 'Choose the other CEO or CTO.' using errcode = '22023'; end if;
  if f.user_id = auth.uid() then raise exception 'You cannot move a request to yourself. Another authorised person must do it.' using errcode = '42501'; end if;
  if a.decision <> 'pending' then raise exception 'Someone already decided this request. Reload the page.' using errcode = '55000'; end if;
  if a.approver_id = f.user_id then return 'moved'; end if;
  select * into s from public._leave_step_age(a.id);
  if public._leave_step_block_reason(a.id) is null then
    if not (coalesce(s.age >= 4, false) or (s.urgent and coalesce(s.age, 0) >= 1)) then
      raise exception 'The present approver still has time. It can be moved when they cannot act, after four working days, or after one when urgent.' using errcode = '55000', hint = 'leave_not_due';
    end if;
    if public._leave_step_named_by_hr(a.id, a.approver_id) then
      raise exception 'This request was already moved once. It moves again only if the present approver can no longer act.' using errcode = '55000', hint = 'leave_already_moved';
    end if;
  end if;
  if char_length(v_reason) not between 5 and 500 then raise exception 'Say why it is being moved (5 to 500 characters).' using errcode = '22023'; end if;
  insert into public.approval_reassignments (approval_id, leave_request_id, employee_id, company_id, kind, from_approver_id, to_approver_id, reason, actor_id)
    values (a.id, a.entity_id, e.id, e.company_id, 'hr_reassignment', a.approver_id, f.user_id, v_reason, auth.uid());
  update public.approvals set approver_id = f.user_id, reviewer_basis = 'hr_named', reassignment_needed_at = null, reassignment_reason = null where id = a.id;
  perform public._lc_notify(array[f.user_id], 'approval_reassigned',
    jsonb_build_object('key', a.id || ':cover', 'request_id', a.entity_id, 'text', 'A leave request was moved to you for a decision.'));
  return 'moved';
end $$;
revoke all on function public.leave_founder_cover(uuid, uuid, text) from public, anon;
grant execute on function public.leave_founder_cover(uuid, uuid, text) to authenticated;

-- ---- Q24: one eligibility rule for the pay-change step -------------------------------------------------------------------------------
-- With founder authority on (row 115), the deciding step is Finance's check: a company Finance holder who did not prepare it, is not the
-- employee, and did not authorise the terms. A job title moving with the pay does not change that. With the switch off, the earlier rule.
create or replace function public._pay_change_can_check(p_user uuid, p_approval_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select case when public.hr_integrity_enabled('pay_founder_authority') then
             p_user is not null and p_user is distinct from a.prepared_by and not public.hr_user_owns_employee_record(p_user, a.employee_id)
             and exists (select 1 from public.profiles pr where pr.id = p_user and pr.is_active and pr.account_status <> 'deactivated')
             and public.user_has_role(p_user, 'finance', e.company_id)
             and (not public.pay_change_needs_authority(a.id) or public.pay_change_authorised_by(a.id, p_user) is not null)
           else public._pay_change_can_approve(p_user, a.employee_id, a.prepared_by, a.new_job_title is not null) end
      from public.pay_change_approvals a join public.employees e on e.id = a.employee_id where a.id = p_approval_id), false)
$$;
revoke all on function public._pay_change_can_check(uuid, uuid) from public, anon, authenticated;

-- Declining keeps its earlier eligibility: HR Admin or Finance of the company, not the preparer and not the employee.
create or replace function public._pay_change_can_decline(p_user uuid, p_approval_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select p_user is distinct from a.prepared_by and not public.hr_user_owns_employee_record(p_user, a.employee_id)
       and (public.user_has_role(p_user, 'hr_admin', e.company_id) or public.user_has_role(p_user, 'finance', e.company_id))
       and (a.new_job_title is null or public.hr_integrity_enabled('pay_founder_authority') or public.user_has_role(p_user, 'hr_admin', e.company_id))
      from public.pay_change_approvals a join public.employees e on e.id = a.employee_id where a.id = p_approval_id), false)
$$;
revoke all on function public._pay_change_can_decline(uuid, uuid) from public, anon, authenticated;

-- What the screens add to list_pay_change_approvals: may this person check or decline, and who the check is waiting for.
create or replace function public.pay_change_steps(p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', a.id, 'can_check', a.status = 'waiting' and public._pay_change_can_check(auth.uid(), a.id),
        'can_decline', a.status = 'waiting' and public._pay_change_can_decline(auth.uid(), a.id),
        'needs_authority', public.pay_change_needs_authority(a.id), 'authorised_by', public.hr_person_name(public.pay_change_authorised_by(a.id, null)),
        'founder_names', (select public._hr_names(array_agg(ur.user_id)) from public.user_roles ur where ur.role in ('ceo', 'cto') and public._lc_founder(ur.user_id)
                            and ur.user_id <> a.prepared_by and not public.hr_user_owns_employee_record(ur.user_id, a.employee_id)),
        'check_names', (select public._hr_names(array_agg(ur.user_id)) from public.user_roles ur where ur.role in ('finance', 'hr_admin') and ur.revoked_at is null
                            and public._pay_change_can_check(ur.user_id, a.id)
                            and (not public.pay_change_needs_authority(a.id) or public.pay_change_authorised_by(a.id, ur.user_id) is not null)),
        'finance_names', (select public._hr_names(array_agg(ur.user_id)) from public.user_roles ur where ur.role = 'finance' and ur.revoked_at is null
                            and (ur.company_id is null or ur.company_id = a.company_id) and ur.user_id <> a.prepared_by
                            and not public.hr_user_owns_employee_record(ur.user_id, a.employee_id))))
      from public.pay_change_approvals a join public.employees e on e.id = a.employee_id
     where a.id = any (p_ids) and e.user_id is distinct from auth.uid()
       and (public.has_role('hr_admin', e.company_id) or public.has_role('finance', e.company_id) or public._lc_founder(auth.uid()))
  ), '[]'::jsonb);
end $$;
revoke all on function public.pay_change_steps(uuid[]) from public, anon;
grant execute on function public.pay_change_steps(uuid[]) to authenticated;

-- Q24. The Finance person who checks an approved change has no HR role, so the job title that is part of that exact approved change
-- was refused by the self-update guard. The guard function is left as it is (older owner checks recognise it); its trigger passes only
-- an update that changes that approved title and nothing else, made by the person who decided the change, while it is being applied.
create or replace function public._approved_title_write(p_employee uuid, p_title text) returns boolean
language sql volatile security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.pay_change_approvals a
     where a.employee_id = p_employee and p_title is not null and a.new_job_title is not distinct from p_title and a.decided_by = auth.uid()
       and (a.status = 'approved' or (a.status = 'applied' and a.applied_at = now())))
$$;
revoke all on function public._approved_title_write(uuid, text) from public, anon;
grant execute on function public._approved_title_write(uuid, text) to authenticated, service_role;

drop trigger if exists employees_guard_self_update on public.employees;
create trigger employees_guard_self_update before update on public.employees
  for each row when (coalesce(current_setting('ic.write', true), '') <> 'on'
    and not (new.job_title is distinct from old.job_title and public._approved_title_write(new.id, new.job_title)
             and (to_jsonb(new) - 'job_title' - 'updated_at') = (to_jsonb(old) - 'job_title' - 'updated_at')))
  execute function public.guard_employee_self_update();
