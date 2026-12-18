-- Leave ledger correctness (Part B, F7 / F8 / F9). Additive, idempotent, one transaction. Changes NO data row: existing approved requests, balances, ledgers and credits are never rewritten.
-- F7 decide_leave_approval: Recovery (comp-day) credits whose expiry_date has passed are not spendable at approval even when the expiry sweep has not run yet (new helper comp_day_lapsed_unswept, same FIFO pooling as computeCompDayExpiry). No approver, workflow, threshold or priority-rule change.
-- F8 submit_leave_request: the stored total_days must equal the date calculation (new helper leave_expected_total_days mirrors packages/domain computeLeaveDays: calendar/working-day mode and extend-for-holidays from the active leave_rules policy at the start date, working_weekdays or week_start_day, public holidays, half-day flags). Where no active policy covers the start date the check is skipped (the app already blocks that case).
-- F9 recovery_sync_window_requests + recovery_credit_requests_active_adjustment_per_window: the adjustment lookup and the one-adjustment-per-window index consider PENDING rows only, so 0.5 -> 1 -> 0.5 creates the reduction request and a third change works. Windows, 13/17 and 2/6 h thresholds, 24 h periods, 180-day expiry are untouched.
-- ROLLBACK: supabase/manual-sql (owner pack db1 rollback) restores the previous bodies and the previous index; it undoes no ledger row created in the meantime.
begin;

-- Mirror of the sweep's pooling (packages/domain/src/compDayExpiry.ts): earned rows FIFO by expiry then txn_date, all non-earned outflow (redeemed, expired, negative adjustment) is one consumption pool. Returns the earned remainder whose expiry_date <= p_as_of that no 'expired' row covers yet.
create or replace function comp_day_lapsed_unswept(p_employee_id uuid, p_as_of date default null)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  with asof as (
    select coalesce(p_as_of, (now() at time zone country_timezone(e.country_code))::date) as d
    from employees e where e.id = p_employee_id
  ),
  pool as (
    select coalesce(sum(greatest(0, -l.days)), 0) as p from comp_day_ledger l where l.employee_id = p_employee_id and l.entry_type <> 'earned'
  ),
  ordered as (
    select l.days, l.expiry_date,
           coalesce(sum(l.days) over (order by coalesce(l.expiry_date, date '9999-12-31'), l.txn_date, l.id rows between unbounded preceding and 1 preceding), 0) as before_days
    from comp_day_ledger l where l.employee_id = p_employee_id and l.entry_type = 'earned'
  )
  select coalesce(sum(o.days - least(o.days, greatest(0, pool.p - o.before_days))), 0)::numeric
  from ordered o cross join pool cross join asof
  where o.expiry_date is not null and o.expiry_date <= asof.d;
$$;
revoke all on function comp_day_lapsed_unswept(uuid, date) from public, anon, authenticated;

-- Mirror of computeLeaveDays for one country. NULL = cannot be mirrored (no active leave_rules policy covers p_start), never a guess.
create or replace function leave_expected_total_days(p_country_code text, p_start date, p_end date, p_half_start boolean, p_half_end boolean)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_payload jsonb;
  v_found boolean;
  v_calendar boolean;
  v_extend boolean;
  v_weekdays int[];
  v_week_start int;
  v_total numeric := 0;
  v_day date;
  v_is_working boolean;
  v_excluded boolean;
  v_counted boolean;
  v_first boolean;
  v_last boolean;
begin
  select pv.payload, true into v_payload, v_found
  from policy_versions pv
  where pv.country_code = p_country_code and pv.policy_type = 'leave_rules' and pv.status = 'active'
    and pv.effective_from <= p_start and (pv.effective_to is null or pv.effective_to >= p_start)
  order by pv.version_no desc
  limit 1;
  if not coalesce(v_found, false) then
    return null;
  end if;
  select c.working_weekdays, c.week_start_day into v_weekdays, v_week_start from countries c where c.code = p_country_code;
  if not found then
    return null;
  end if;
  v_calendar := coalesce(v_payload ->> 'deduction_mode', '') = 'calendarDays';
  v_extend := (v_payload -> 'extend_for_holidays') = 'true'::jsonb;

  for v_day in select g::date from generate_series(p_start, p_end, interval '1 day') g loop
    v_excluded := exists (select 1 from public_holidays h where h.country_code = p_country_code and h.holiday_date = v_day)
                  and (not v_calendar or v_extend);
    if v_calendar then
      v_counted := not v_excluded;
    else
      if v_weekdays is not null and cardinality(v_weekdays) > 0 then
        v_is_working := extract(dow from v_day)::int = any (v_weekdays);
      else
        v_is_working := ((extract(dow from v_day)::int - v_week_start + 7) % 7) < 5;
      end if;
      v_counted := v_is_working and not v_excluded;
    end if;
    if v_counted then
      v_first := v_day = p_start;
      v_last := v_day = p_end;
      if v_first and v_last then
        v_total := v_total + case when p_half_start or p_half_end then 0.5 else 1 end;
      else
        v_total := v_total + 1 - case when v_first and p_half_start then 0.5 else 0 end - case when v_last and p_half_end then 0.5 else 0 end;
      end if;
    end if;
  end loop;
  return v_total;
end;
$$;
revoke all on function leave_expected_total_days(text, date, date, boolean, boolean) from public, anon, authenticated;

-- F8 ---------------------------------------------------------------------------------------------------------------
create or replace function submit_leave_request(
  p_leave_type_code text,
  p_start_date date,
  p_end_date date,
  p_half_day_start boolean,
  p_half_day_end boolean,
  p_total_days numeric,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_employee_id uuid;
  v_request_id uuid;
  v_country text;
  v_expected numeric;
begin
  select id, country_code into v_employee_id, v_country from employees where user_id = auth.uid() and deleted_at is null;
  if v_employee_id is null then
    raise exception 'No employee record is linked to your account.';
  end if;

  -- F8: the stored charge must agree with the date calculation (same rule as the app's computeLeaveDays).
  -- Only enforced where leave_expected_total_days() can mirror it (an active leave_rules policy covers the start date).
  v_expected := leave_expected_total_days(v_country, p_start_date, p_end_date, coalesce(p_half_day_start, false), coalesce(p_half_day_end, false));
  if v_expected is not null and p_total_days is distinct from v_expected then
    raise exception 'The number of leave days (%) does not match these dates and your country''s calendar (%). Please resubmit.', p_total_days, v_expected;
  end if;

  insert into leave_requests (employee_id, leave_type_code, start_date, end_date, half_day_start, half_day_end, total_days, reason)
  values (v_employee_id, p_leave_type_code, p_start_date, p_end_date, coalesce(p_half_day_start, false), coalesce(p_half_day_end, false), p_total_days, p_reason)
  returning id into v_request_id;

  -- Same function the old two-call path used for its second call — reused
  -- here rather than duplicated, so routing stays the single implementation
  -- every other entity type (reimbursement_claim, timesheet, ...) shares.
  -- Calling it from inside this function, rather than as a separate RPC,
  -- is what makes the two writes atomic: a plpgsql function body runs
  -- inside the same transaction as its own invoking statement, so an
  -- exception raised here unwinds the insert above too.
  perform create_initial_approval('leave_request', v_request_id);

  return v_request_id;
end;
$$;

-- F7 ---------------------------------------------------------------------------------------------------------------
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
        -- coalesce(sum(days), 0) already nets out every prior redemption,
        -- reversal AND expiry entry for this employee — the comp-day-expiry
        -- cron posts a negative 'expired' row whenever an earned entry's
        -- remaining balance lapses, so this sum is already the correct
        -- CURRENTLY-AVAILABLE (unexpired) balance, not a raw lifetime total.
        -- F7 (owner rule: expired credits cannot be spent even when the expiry job is late):
        -- the ledger sum is reduced by what the expiry sweep WOULD post today but has not posted yet
        -- (an earned remainder whose expiry_date has passed in the employee's country time zone). Never consumes
        -- a lapsed credit, never assigns an expiry to an earned row that has none.
        select coalesce(sum(days), 0) - comp_day_lapsed_unswept(v_leave_request.employee_id) into v_available from comp_day_ledger where employee_id = v_leave_request.employee_id;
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

-- F9 ---------------------------------------------------------------------------------------------------------------
create or replace function recovery_sync_window_requests(p_window_id uuid, p_actor uuid, p_reason text, p_origin text)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  w recovery_windows%rowtype;
  v_emp record;
  v_orig recovery_credit_requests%rowtype;
  v_adj recovery_credit_requests%rowtype;
  v_credited numeric;
  v_target numeric;
  v_delta numeric;
  v_anchor record;
  v_route text;
  v_request_id uuid;
  v_created int := 0;
  v_creator uuid;
  v_material boolean;
  v_kind text;
begin
  select * into w from recovery_windows where id = p_window_id;
  if not found or w.status <> 'closed' then return 0; end if;
  select e.id, e.employment_status into v_emp from employees e where e.id = w.employee_id;
  if v_emp.employment_status = 'terminated' then return 0; end if;

  v_creator := coalesce(p_actor, auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid);
  v_target := w.entitlement_days;
  v_credited := recovery_window_credited_days(w.id);

  select * into v_orig from recovery_credit_requests
  where recovery_window_id = w.id and event_type = 'window' and status not in ('cancelled', 'rejected');

  if v_orig.id is null then
    -- A rejected/cancelled request for this exact (or a later) revision is a
    -- final answer: never re-request the same evidence in a loop.
    if v_target > 0 and not exists (
      select 1 from recovery_credit_requests
      where recovery_window_id = w.id and event_type = 'window' and status in ('rejected', 'cancelled') and window_revision_no >= w.revision_no
    ) then
      select a.segment_id, a.work_mode, a.project_name, a.project_lead_employee_id into v_anchor
      from recovery_window_allocations a
      where a.window_id = w.id
      order by (a.work_mode = 'site_work') desc, (a.project_lead_employee_id is not null) desc, a.alloc_start asc, a.segment_id
      limit 1;
      if v_anchor.segment_id is null then return 0; end if;
      v_route := recovery_route_for_employee(w.employee_id, v_anchor.project_lead_employee_id);

      insert into recovery_credit_requests (
        employee_id, segment_id, work_date, event_type, proposed_days, created_by,
        work_mode, project_name, project_lead_employee_id, applicant_route, awaiting_project_lead, needs_policy_review,
        recovery_window_id, window_revision_no
      )
      values (
        w.employee_id, v_anchor.segment_id, w.starting_local_date, 'window', v_target, v_creator,
        v_anchor.work_mode, v_anchor.project_name, v_anchor.project_lead_employee_id, v_route, v_route is null, w.hr_verification_required,
        w.id, w.revision_no
      )
      returning id into v_request_id;
      v_created := v_created + 1;
      if v_route is not null then
        perform recovery_route_request(v_request_id);
      end if;
    end if;
    return v_created;
  end if;

  if v_orig.status in ('submitted', 'pending_approval') then
    if v_target = 0 then
      perform recovery_cancel_request(v_orig.id, 'Cancelled: the corrected evidence no longer earns a Recovery Leave day.');
      return 0;
    end if;
    v_material := v_orig.proposed_days is distinct from v_target or v_orig.window_revision_no is distinct from w.revision_no;
    if v_material then
      perform 1 from approvals where entity_type = 'recovery_credit' and entity_id = v_orig.id for update;
      perform 1 from recovery_credit_requests where id = v_orig.id for update;
      update recovery_credit_requests
      set proposed_days = v_target,
          window_revision_no = w.revision_no,
          needs_policy_review = w.hr_verification_required,
          correction_reason = coalesce(p_reason, 'Evidence recalculated'),
          corrected_by = case when v_creator = '00000000-0000-0000-0000-000000000000'::uuid then corrected_by else v_creator end,
          corrected_at = now()
      where id = v_orig.id;
      -- A MATERIAL change after the project lead already approved needs the
      -- lead's renewed approval before anything can be credited.
      if v_orig.applicant_route = 'employee_lead_then_hr' then
        update approvals
        set decision = 'pending', decided_at = null,
            comments = coalesce(comments || ' — ', '') || 'Reset for renewed approval after the evidence changed.'
        where entity_type = 'recovery_credit' and entity_id = v_orig.id and step_order = 1 and decision = 'approved';
      end if;
    elsif v_orig.needs_policy_review is distinct from w.hr_verification_required then
      update recovery_credit_requests set needs_policy_review = w.hr_verification_required where id = v_orig.id;
    end if;
    return 0;
  end if;

  -- Approved: compare with what the ledger really holds for this window.
  v_delta := v_target - v_credited;
  v_kind := case when v_delta > 0 then 'window_top_up' else 'window_reduction' end;
  select * into v_adj from recovery_credit_requests
  where recovery_window_id = w.id and event_type in ('window_top_up', 'window_reduction') and status in ('submitted', 'pending_approval');

  if v_delta = 0 then
    if v_adj.id is not null and v_adj.status in ('submitted', 'pending_approval') then
      perform recovery_cancel_request(v_adj.id, 'Cancelled: no difference remains between the evidence and the credit already posted.');
    end if;
    return 0;
  end if;

  if v_adj.id is not null and v_adj.status in ('submitted', 'pending_approval') then
    if v_adj.event_type = v_kind and v_adj.proposed_days = abs(v_delta) then
      return 0; -- already requesting exactly this
    end if;
    perform recovery_cancel_request(v_adj.id, 'Superseded by a newer calculation of the difference.');
  elsif v_adj.id is not null then
    return 0; -- an approved adjustment is already reflected in v_credited
  end if;

  if exists (
    select 1 from recovery_credit_requests
    where recovery_window_id = w.id and event_type = v_kind
      and status in ('rejected', 'cancelled') and window_revision_no >= w.revision_no
  ) then
    return 0; -- this exact revision's difference was already answered
  end if;

  insert into recovery_credit_requests (
    employee_id, segment_id, work_date, event_type, proposed_days, created_by,
    work_mode, project_name, project_lead_employee_id, applicant_route, awaiting_project_lead, needs_policy_review,
    recovery_window_id, window_revision_no, adjusts_request_id
  )
  values (
    w.employee_id, v_orig.segment_id, w.starting_local_date,
    v_kind,
    abs(v_delta), v_creator,
    v_orig.work_mode, v_orig.project_name, v_orig.project_lead_employee_id, v_orig.applicant_route, false, true,
    w.id, w.revision_no, v_orig.id
  )
  returning id into v_request_id;
  v_created := v_created + 1;
  perform recovery_route_request(v_request_id);
  return v_created;
end;
$$;

-- The one-adjustment-per-window unique index covered APPROVED rows too, so a third change raised 23505 inside the HR correction. Same name, pending rows only.
drop index if exists recovery_credit_requests_active_adjustment_per_window;
create unique index recovery_credit_requests_active_adjustment_per_window
  on recovery_credit_requests (recovery_window_id, event_type)
  where event_type in ('window_top_up', 'window_reduction') and status in ('submitted', 'pending_approval');

commit;
