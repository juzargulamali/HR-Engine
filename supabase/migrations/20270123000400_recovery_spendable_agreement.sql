-- Recovery approval and expiry must agree (independent QA item 1). Additive, idempotent, one transaction. Changes NO data row: no ledger row, request, approval, balance or
-- credit is ever rewritten, and nothing is posted or backfilled by this file.
-- THE DEFECT: the 20270123000100 helper pooled ALL spends of a lifetime against the earliest-expiring credits and ignored positive cancellation reversals, so (a) a spend made
-- while one credit was already expired was charged to that expired credit and the valid credit looked spendable again (a second approval over-spent it until the sweep ran), and
-- (b) a cancellation linked to the original spend made the credit look spendable even when its expiry had already passed.
-- THE RULE (one shared rule; its TypeScript twin is packages/domain/src/compDayExpiry.ts replayCompDayLedger, and the RLS test runs identical fixtures through both):
--   * credits = earned rows (dated, or undated openings that never expire) and positive manual adjustments (never expire);
--   * events replay in posting order (created_at, credits before spends on a tie, txn_date, id);
--   * a spend (redeemed, negative adjustment) is decided on its OWN posting date in the employee's country time zone, not on the leave start date held in txn_date, and consumes FIFO
--     from the credits that already existed and were unexpired that day (earliest expiry first, then txn_date, then id; expiry_date <= the day is expired);
--   * a positive cancellation reversal that points (reversal_of_id) at a spend returns the days to the credit(s) that spend consumed, never more, and they keep that credit's ORIGINAL expiry
--     (already passed = lapsed at once: spendable 0 immediately, and the sweep posts it);
--   * a swept 'expired' row that references a credit, and a negative reversal that points at a credit, reduce that credit;
--   * spendable = remaining days of credits with no expiry or expiry_date > as-of date; lapsed-unswept = remaining days of credits with expiry_date <= as-of date.
--   * history that cannot be attributed exactly (a spend larger than what was spendable when it was decided, a reversal with no determinable original, an unlinked expiry) is never guessed:
--     it is placed conservatively on the earliest credits (never creating days) and COUNTED as review_needed.
-- comp_day_spendable() is the single figure used by decide_leave_approval, the Leave card, the Approvals warning, the team balances and the employee profile. It is SECURITY INVOKER: the
-- caller sees exactly the ledger rows comp_day_ledger row-level security already lets them read (the same access as the comp_day_balances view), so no access widens; NULL means "could not
-- be read", never zero.
-- No approver, workflow, threshold, funding-order, 180-day-expiry or country-policy change. cancel_leave_request is NOT changed: its reversal already links to the original spend (reversal_of_id).
-- ROLLBACK: supabase/manual-sql/led_rollback.sql restores the 20270123000100 helper and decide_leave_approval bodies; it removes the new helpers and undoes no ledger row.
begin;

-- Pick the FIFO credit: mode 1 = spendable on p_date (no expiry or expiry > p_date), mode 2 = lapsed on p_date (expiry <= p_date), mode 3 = any. Returns 0 when none holds days.
create or replace function comp_day_pick_lot(p_rem numeric[], p_exp date[], p_txn date[], p_id uuid[], p_mode int, p_date date)
returns int
language plpgsql
immutable
set search_path = public
as $$
declare
  v_best int := 0;
  i int;
begin
  for i in 1 .. coalesce(array_length(p_rem, 1), 0) loop
    if p_rem[i] <= 0 then continue; end if;
    if p_mode = 1 and not (p_exp[i] is null or p_exp[i] > p_date) then continue; end if;
    if p_mode = 2 and not (p_exp[i] is not null and p_exp[i] <= p_date) then continue; end if;
    if v_best = 0
       or coalesce(p_exp[i], date '9999-12-31') < coalesce(p_exp[v_best], date '9999-12-31')
       or (coalesce(p_exp[i], date '9999-12-31') = coalesce(p_exp[v_best], date '9999-12-31') and (p_txn[i] < p_txn[v_best]
           or (p_txn[i] = p_txn[v_best] and p_id[i]::text < p_id[v_best]::text))) then
      v_best := i;
    end if;
  end loop;
  return v_best;
end;
$$;

-- The shared replay. No row for an employee the caller cannot see (the wrapper turns that into NULL).
create or replace function comp_day_replay(p_employee_id uuid, p_as_of date default null)
returns table (spendable numeric, lapsed_unswept numeric, review_needed int)
language plpgsql
stable
set search_path = public
as $$
declare
  v_cc text;
  v_tz text;
  v_asof date;
  l_id uuid[] := '{}'; l_rem numeric[] := '{}'; l_exp date[] := '{}'; l_txn date[] := '{}';
  a_row uuid[] := '{}'; a_lot int[] := '{}'; a_left numeric[] := '{}';
  v_deficit numeric := 0;
  v_review int := 0;
  v_ev record;
  v_idx int;
  v_need numeric;
  v_take numeric;
  v_give numeric;
  v_found boolean;
  v_target uuid;
  i int;
  v_spend numeric := 0;
  v_lapsed numeric := 0;
begin
  select e.country_code into v_cc from employees e where e.id = p_employee_id;
  if not found then return; end if;
  v_tz := country_timezone(v_cc);
  v_asof := coalesce(p_as_of, (now() at time zone v_tz)::date);

  for v_ev in
    select l.id, l.entry_type::text as et, l.days, l.txn_date, l.expiry_date, l.reference_id, l.reversal_of_id, (l.created_at at time zone v_tz)::date as ev_date
    from comp_day_ledger l
    where l.employee_id = p_employee_id and (l.entry_type = 'earned' or l.days <> 0)
    order by l.created_at,
             case when l.entry_type = 'earned' or (l.entry_type = 'adjustment' and l.days > 0) then 0 else 1 end,
             l.txn_date, l.id::text
  loop
    if v_ev.et = 'earned' or (v_ev.et = 'adjustment' and v_ev.days > 0) then
      l_id := l_id || v_ev.id;
      l_rem := l_rem || v_ev.days;
      l_exp := l_exp || (case when v_ev.et = 'earned' then v_ev.expiry_date else null end);
      l_txn := l_txn || v_ev.txn_date;
      if v_deficit > 0 then
        v_take := least(v_deficit, v_ev.days);
        l_rem[array_length(l_rem, 1)] := l_rem[array_length(l_rem, 1)] - v_take;
        v_deficit := v_deficit - v_take;
        v_review := v_review + 1;
      end if;
      continue;
    end if;

    if v_ev.et = 'reversal' and v_ev.days > 0 then
      v_found := v_ev.reversal_of_id is not null and exists (select 1 from unnest(a_row) as x where x = v_ev.reversal_of_id);
      if not v_found then
        v_review := v_review + 1; -- no determinable original spend: never invent a credit
        continue;
      end if;
      v_give := v_ev.days;
      for i in 1 .. array_length(a_row, 1) loop
        exit when v_give <= 0;
        if a_row[i] = v_ev.reversal_of_id then
          v_take := least(v_give, a_left[i]);
          l_rem[a_lot[i]] := l_rem[a_lot[i]] + v_take;
          a_left[i] := a_left[i] - v_take;
          v_give := v_give - v_take;
        end if;
      end loop;
      if v_give > 0 then v_review := v_review + 1; end if;
      continue;
    end if;

    if v_ev.days >= 0 then
      v_review := v_review + 1; -- a positive row of a kind with no replay meaning: ignored, never guessed
      continue;
    end if;

    if v_ev.et in ('expired', 'reversal') then
      v_target := case when v_ev.et = 'expired' then v_ev.reference_id else v_ev.reversal_of_id end;
      v_idx := 0;
      if v_target is not null then
        for i in 1 .. coalesce(array_length(l_id, 1), 0) loop
          if l_id[i] = v_target then v_idx := i; exit; end if;
        end loop;
      end if;
      if v_idx > 0 then
        v_take := least(-v_ev.days, l_rem[v_idx]);
        l_rem[v_idx] := l_rem[v_idx] - v_take;
        if v_take < -v_ev.days then
          v_deficit := v_deficit + (-v_ev.days - v_take);
          v_review := v_review + 1;
        end if;
        continue;
      end if;
    end if;

    -- A spend (redeemed / negative adjustment) or an unlinked expiry / reversal outflow.
    v_need := -v_ev.days;
    loop
      exit when v_need <= 0;
      v_idx := comp_day_pick_lot(l_rem, l_exp, l_txn, l_id, case when v_ev.et = 'expired' then 2 else 1 end, v_ev.ev_date);
      exit when v_idx = 0;
      v_take := least(v_need, l_rem[v_idx]);
      l_rem[v_idx] := l_rem[v_idx] - v_take;
      v_need := v_need - v_take;
      a_row := a_row || v_ev.id; a_lot := a_lot || v_idx; a_left := a_left || v_take;
    end loop;
    if v_need > 0 then
      v_review := v_review + 1; -- exceeded what was spendable on its decision date: placed on the earliest remaining credits, flagged
      loop
        exit when v_need <= 0;
        v_idx := comp_day_pick_lot(l_rem, l_exp, l_txn, l_id, 3, v_ev.ev_date);
        exit when v_idx = 0;
        v_take := least(v_need, l_rem[v_idx]);
        l_rem[v_idx] := l_rem[v_idx] - v_take;
        v_need := v_need - v_take;
        a_row := a_row || v_ev.id; a_lot := a_lot || v_idx; a_left := a_left || v_take;
      end loop;
    end if;
    if v_need > 0 then v_deficit := v_deficit + v_need; end if;
  end loop;

  for i in 1 .. coalesce(array_length(l_id, 1), 0) loop
    if l_exp[i] is not null and l_exp[i] <= v_asof then v_lapsed := v_lapsed + l_rem[i];
    else v_spend := v_spend + l_rem[i];
    end if;
  end loop;
  return query select greatest(0, v_spend - v_deficit)::numeric, v_lapsed::numeric, v_review;
end;
$$;

-- The ONE spendable figure. NULL = employee not readable / could not be computed (never a trustworthy zero).
create or replace function comp_day_spendable(p_employee_id uuid, p_as_of date default null)
returns numeric
language sql
stable
set search_path = public
as $$
  select (select r.spendable from comp_day_replay(p_employee_id, p_as_of) r);
$$;

-- Bounded batch for the Approvals warning and team balances (callers chunk; the cap keeps one call cheap).
create or replace function comp_day_spendable_many(p_employee_ids uuid[])
returns table (employee_id uuid, spendable numeric, review_needed int)
language plpgsql
stable
set search_path = public
as $$
declare
  v_id uuid;
begin
  if coalesce(array_length(p_employee_ids, 1), 0) > 500 then
    raise exception 'comp_day_spendable_many accepts at most 500 employees per call';
  end if;
  for v_id in select distinct x from unnest(p_employee_ids) as x loop
    return query select v_id, r.spendable, r.review_needed from comp_day_replay(v_id, null) r;
  end loop;
end;
$$;

revoke all on function comp_day_pick_lot(numeric[], date[], date[], uuid[], int, date) from public, anon;
revoke all on function comp_day_replay(uuid, date) from public, anon;
revoke all on function comp_day_spendable(uuid, date) from public, anon;
revoke all on function comp_day_spendable_many(uuid[]) from public, anon;
grant execute on function comp_day_pick_lot(numeric[], date[], date[], uuid[], int, date) to authenticated;
grant execute on function comp_day_replay(uuid, date) to authenticated;
grant execute on function comp_day_spendable(uuid, date) to authenticated;
grant execute on function comp_day_spendable_many(uuid[]) to authenticated;

-- Same name, signature, security and grants as 20270123000100; now the lapsed remainder of the shared replay (kept for the owner pack and for any caller of the old helper).
create or replace function comp_day_lapsed_unswept(p_employee_id uuid, p_as_of date default null)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select r.lapsed_unswept from comp_day_replay(p_employee_id, p_as_of) r), 0);
$$;
revoke all on function comp_day_lapsed_unswept(uuid, date) from public, anon, authenticated;

create or replace function decide_leave_approval(p_approval_id uuid, p_decision approval_decision, p_comments text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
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
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Decision must be ''approved'' or ''rejected''';
  end if;

  select * into v_approval from approvals where id = p_approval_id for update;
  if not found then
    raise exception 'Approval not found';
  end if;

  if v_approval.approver_id is not null then
    if auth.uid() is not null and v_approval.approver_id <> auth.uid() then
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
          values (v_leave_request.employee_id, v_leave_request.start_date, 'redeemed', -v_draw, 'leave_request', v_leave_request.id, coalesce(auth.uid(), v_requester_user_id));
          v_remaining := v_remaining - v_draw;
        end if;
      elsif v_rule.source_ledger = 'leave_ledger' then
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by)
        values (v_leave_request.employee_id, v_leave_request.leave_type_code, v_leave_request.start_date, 'deduction', -v_remaining, 'leave_request', v_leave_request.id, coalesce(auth.uid(), v_requester_user_id));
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
        values (v_leave_request.employee_id, v_leave_request.leave_type_code, v_leave_request.start_date, 'deduction', -v_remaining, 'leave_request', v_leave_request.id, coalesce(auth.uid(), v_requester_user_id));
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
    -- The C-level exec's decision (ceo or cto — the final, always-present
    -- step) stamps authorized_by/at — the one place this column is ever
    -- set, since there's no direct UPDATE policy on those columns for
    -- anyone.
    update payroll_export_runs
    set status = 'approved', authorized_by = coalesce(auth.uid(), v_requester_user_id), authorized_at = now()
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
      perform recovery_post_window_ledger(v_recovery_request.id, coalesce(auth.uid(), v_requester_user_id));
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
        coalesce(auth.uid(), v_requester_user_id)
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
$$;

commit;
