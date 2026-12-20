-- Session C1 (audit findings F-01 and F-02): expense claims and timesheets.
--
-- Before this file a claim or timesheet could be cancelled while its approval step stayed 'pending' (the cancel was a plain status
-- update with no closure), and decide_leave_approval() never looked at the request's own status, so the approver could still approve
-- the withdrawn request; an approved claim is then picked up by generate_payroll_export_lines(). A draft claim with no expense line
-- could also be submitted (AED 0.00).
--
-- This file leaves decide_leave_approval(), create_initial_approval(), every policy and every existing row unchanged. It adds:
--   1. request_status_guard: the only legal status moves of a claim / timesheet, the "at least one expense" rule for a claim, and the
--      closure of every pending approval step IN THE SAME TRANSACTION as a cancellation, on every write path (direct writes too).
--   2. approval_source_guard: an approval step of a claim / timesheet can be created or decided only while the request itself is
--      waiting (submitted / pending_approval), exists, and has no other open step. A decided or closed step is never reopened.
--      A claim with no expense line is never approved, advanced or newly routed (it can be rejected or cancelled).
--   3. claim_line_claim_lock: an expense line changes only under the claim's row lock and only while it is a draft (so the last line
--      cannot be removed while a submit is in flight).
--   4. submit_reimbursement_claim / cancel_reimbursement_claim / submit_timesheet / cancel_timesheet: one transaction each, an honest
--      answer on every outcome (no zero-row "success"), safe to repeat.
--   5. my_stale_approval_ids: the pending steps assigned to the caller whose request can no longer be decided (rows left behind before
--      this file). The app hides them from queues and counts; nothing repairs them here (owner decision, see the c1appr packs).
--
-- Locking: a decision locks the approval step first, then the request (through approval_source_guard). A cancellation locks the request
-- first. If a decision is already in flight the cancellation normally waits on the request's row and then finds it decided (refused with
-- its status). In the narrow window where a decision holds the step but not yet the request, the cancellation takes its pending steps with
-- NOWAIT and is refused at once ("being decided right now") instead of waiting on a lock the decision can never release to it. If the
-- cancellation holds the step, the decision waits and then finds the step closed. Exactly one wins and there is no deadlock.
--
-- Additive and repeatable (create or replace, drop trigger if exists). No data is changed.

-- ---------------------------------------------------------------------------------------------------------------- 1. status moves
create or replace function public.request_status_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_type approvable_entity := tg_argv[0]::approvable_entity;
  v_noun text := case tg_argv[0] when 'reimbursement_claim' then 'claim' else 'timesheet' end;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  -- A signed-in caller (a person's own write, or decide_leave_approval() running for them) may only make these moves.
  -- A trusted context with no user session (migrations, maintenance by the owner) is not second-guessed here; the closure below still runs.
  if auth.uid() is not null then
    if old.status = 'draft' and new.status = 'submitted' then
      null;
    elsif old.status = 'submitted' and new.status in ('pending_approval', 'approved', 'rejected', 'cancelled') then
      null;
    elsif old.status = 'pending_approval' and new.status in ('approved', 'rejected', 'cancelled') then
      null;
    elsif new.status = 'cancelled' then
      raise exception 'This % can no longer be cancelled (status: %).', v_noun, old.status using errcode = '23514';
    elsif new.status = 'submitted' then
      raise exception 'This % is no longer a draft (status: %), so it cannot be submitted again.', v_noun, old.status using errcode = '23514';
    else
      raise exception 'This % is % and cannot be changed to %.', v_noun, old.status, new.status using errcode = '23514';
    end if;
  end if;

  if old.status = 'draft' and new.status = 'submitted' and v_type = 'reimbursement_claim'
     and not exists (select 1 from reimbursement_claim_lines l where l.claim_id = new.id and l.amount > 0) then
    raise exception 'Add an expense before submitting.' using errcode = '23514';
  end if;

  if new.status = 'cancelled' then
    begin
      perform 1 from approvals a
      where a.entity_type = v_type and a.entity_id = new.id and a.decision = 'pending'
      for update nowait;
    exception when lock_not_available then
      raise exception 'This % is being decided right now. Refresh the page and try again.', v_noun using errcode = '55P03';
    end;
    update approvals a
    set decision = 'cancelled', decided_at = now(), comments = coalesce(a.comments, 'Cancelled by requester')
    where a.entity_type = v_type and a.entity_id = new.id and a.decision = 'pending';
  end if;

  return new;
end;
$$;
revoke all on function public.request_status_guard() from public, anon, authenticated;

drop trigger if exists reimbursement_claims_status_guard on public.reimbursement_claims;
create trigger reimbursement_claims_status_guard
  before update of status on public.reimbursement_claims
  for each row execute function public.request_status_guard('reimbursement_claim');

drop trigger if exists timesheets_status_guard on public.timesheets;
create trigger timesheets_status_guard
  before update of status on public.timesheets
  for each row execute function public.request_status_guard('timesheet');

-- ---------------------------------------------------------------------------------------------------------------- 2. approval steps
create or replace function public.approval_source_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_status request_status;
  v_found boolean;
  v_noun text;
begin
  -- Signed-in people only (they reach this table solely through definer functions). Trusted contexts with no signed-in person
  -- (migrations, owner SQL, the service role) are not restricted, the same rule the existing payroll and session guards follow.
  if new.entity_type not in ('reimbursement_claim', 'timesheet') or auth.uid() is null then
    return new;
  end if;
  v_noun := case new.entity_type when 'reimbursement_claim' then 'claim' else 'timesheet' end;

  if tg_op = 'UPDATE' then
    if new.decision is not distinct from old.decision then
      return new;
    end if;
    if old.decision <> 'pending' then
      raise exception 'This approval has already been decided' using errcode = '23514';
    end if;
    if new.decision not in ('approved', 'rejected') then
      return new;   -- closing a pending step (cancelled / skipped) needs no eligible request
    end if;
  elsif new.decision <> 'pending' then
    return new;     -- a history row written already decided creates nothing to act on
  end if;

  -- The request's row lock: taken after the step's own lock (decide_leave_approval() locks the step first), held to the end of the transaction.
  if new.entity_type = 'reimbursement_claim' then
    select c.status, true into v_status, v_found from reimbursement_claims c where c.id = new.entity_id and c.deleted_at is null for update;
  else
    select t.status, true into v_status, v_found from timesheets t where t.id = new.entity_id for update;
  end if;

  if v_found is not true then
    raise exception 'This % no longer exists, so there is nothing to decide. Refresh the page.', v_noun using errcode = '23514';
  end if;
  if v_status not in ('submitted', 'pending_approval') then
    if v_status = 'cancelled' then
      raise exception 'This % was cancelled by the person who sent it, so there is nothing to decide. Refresh the page.', v_noun using errcode = '23514';
    end if;
    raise exception 'This % is no longer waiting for a decision (status: %). Refresh the page.', v_noun, v_status using errcode = '23514';
  end if;

  -- A claim with no expense is never approved, advanced or newly routed. Drafts cannot be submitted empty (request_status_guard); this covers
  -- a claim that was already submitted empty before this file. It can still be rejected by its approver or cancelled by its owner.
  if new.entity_type = 'reimbursement_claim' and (tg_op = 'INSERT' or new.decision = 'approved')
     and not exists (select 1 from reimbursement_claim_lines l where l.claim_id = new.entity_id and l.amount > 0) then
    if tg_op = 'INSERT' then
      raise exception 'This claim has no expense, so it cannot be sent for a decision. Cancel it and start a new claim.' using errcode = '23514';
    end if;
    raise exception 'This claim has no expense, so it cannot be approved. Reject it, or ask the person who sent it to cancel it.' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' and exists (
    select 1 from approvals a where a.entity_type = new.entity_type and a.entity_id = new.entity_id and a.decision = 'pending'
  ) then
    raise exception 'This % is already waiting for a decision.', v_noun using errcode = '23505';
  end if;

  return new;
end;
$$;
revoke all on function public.approval_source_guard() from public, anon, authenticated;

drop trigger if exists approvals_source_guard on public.approvals;
create trigger approvals_source_guard
  before insert or update of decision on public.approvals
  for each row execute function public.approval_source_guard();

-- ---------------------------------------------------------------------------------------------------------------- 3. expense lines
create or replace function public.claim_line_claim_lock()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claim_id uuid := case when tg_op = 'DELETE' then old.claim_id else new.claim_id end;
  v_status request_status;
begin
  select c.status into v_status from reimbursement_claims c where c.id = v_claim_id for update;
  -- Not found: the claim itself is being deleted in this transaction (its lines go with it). Nothing to protect.
  if found and v_status <> 'draft' and auth.uid() is not null then
    raise exception 'Expenses can only be changed while the claim is a draft (status: %).', v_status using errcode = '23514';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public.claim_line_claim_lock() from public, anon, authenticated;

drop trigger if exists reimbursement_claim_lines_claim_lock on public.reimbursement_claim_lines;
create trigger reimbursement_claim_lines_claim_lock
  before insert or update or delete on public.reimbursement_claim_lines
  for each row execute function public.claim_line_claim_lock();

-- ---------------------------------------------------------------------------------------------------------------- 4. the four actions
-- Each returns what happened in one word. A repeat of a call that already succeeded answers 'already_...' and changes nothing.

create or replace function public.submit_reimbursement_claim(p_claim_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claim reimbursement_claims%rowtype;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot change reimbursement claims.' using errcode = '42501';
  end if;

  select c.* into v_claim from reimbursement_claims c
  where c.id = p_claim_id and c.employee_id = current_employee_id() and c.deleted_at is null
  for update;
  if v_claim.id is null then
    raise exception 'Claim not found, or it is not yours to submit' using errcode = 'P0002';
  end if;

  if v_claim.status in ('submitted', 'pending_approval') then
    -- A repeated or late submit. If an earlier routing failure left it submitted with no step at all, route it now; otherwise nothing changes.
    if not exists (select 1 from approvals a where a.entity_type = 'reimbursement_claim' and a.entity_id = p_claim_id) then
      perform create_initial_approval('reimbursement_claim', p_claim_id);
    end if;
    return 'already_submitted';
  end if;
  if v_claim.status <> 'draft' then
    raise exception 'This claim is no longer a draft (status: %), so it cannot be submitted again.', v_claim.status using errcode = '23514';
  end if;

  update reimbursement_claims set status = 'submitted' where id = p_claim_id;   -- request_status_guard refuses a claim with no expense
  -- Routing raises when nobody can decide it; the whole call then rolls back and the claim is still an editable draft with its expenses and receipts.
  perform create_initial_approval('reimbursement_claim', p_claim_id);
  return 'submitted';
end;
$$;

create or replace function public.cancel_reimbursement_claim(p_claim_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claim reimbursement_claims%rowtype;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot change reimbursement claims.' using errcode = '42501';
  end if;

  select c.* into v_claim from reimbursement_claims c
  where c.id = p_claim_id and c.employee_id = current_employee_id() and c.deleted_at is null
  for update;
  if v_claim.id is null then
    raise exception 'Claim not found, or it is not yours to cancel' using errcode = 'P0002';
  end if;
  if v_claim.status = 'cancelled' then
    return 'already_cancelled';
  end if;
  if v_claim.status not in ('submitted', 'pending_approval') then
    raise exception 'This claim can no longer be cancelled (status: %).', v_claim.status using errcode = '23514';
  end if;

  update reimbursement_claims set status = 'cancelled' where id = p_claim_id;   -- request_status_guard closes every pending step here
  return 'cancelled';
end;
$$;

create or replace function public.submit_timesheet(p_timesheet_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_timesheet timesheets%rowtype;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot change timesheets.' using errcode = '42501';
  end if;

  select t.* into v_timesheet from timesheets t
  where t.id = p_timesheet_id and t.employee_id = current_employee_id()
  for update;
  if v_timesheet.id is null then
    raise exception 'Timesheet not found, or it is not yours to submit' using errcode = 'P0002';
  end if;

  if v_timesheet.status in ('submitted', 'pending_approval') then
    if not exists (select 1 from approvals a where a.entity_type = 'timesheet' and a.entity_id = p_timesheet_id) then
      perform create_initial_approval('timesheet', p_timesheet_id);
    end if;
    return 'already_submitted';
  end if;
  if v_timesheet.status <> 'draft' then
    raise exception 'This timesheet is no longer a draft (status: %), so it cannot be submitted again.', v_timesheet.status using errcode = '23514';
  end if;
  if not exists (select 1 from timesheet_entries e where e.timesheet_id = p_timesheet_id) then
    raise exception 'Add at least one entry before submitting.' using errcode = '23514';
  end if;

  update timesheets set status = 'submitted' where id = p_timesheet_id;
  perform create_initial_approval('timesheet', p_timesheet_id);
  return 'submitted';
end;
$$;

create or replace function public.cancel_timesheet(p_timesheet_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_timesheet timesheets%rowtype;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot change timesheets.' using errcode = '42501';
  end if;

  select t.* into v_timesheet from timesheets t
  where t.id = p_timesheet_id and t.employee_id = current_employee_id()
  for update;
  if v_timesheet.id is null then
    raise exception 'Timesheet not found, or it is not yours to cancel' using errcode = 'P0002';
  end if;
  if v_timesheet.status = 'cancelled' then
    return 'already_cancelled';
  end if;
  if v_timesheet.status not in ('submitted', 'pending_approval') then
    raise exception 'This timesheet can no longer be cancelled (status: %).', v_timesheet.status using errcode = '23514';
  end if;

  update timesheets set status = 'cancelled' where id = p_timesheet_id;
  return 'cancelled';
end;
$$;

revoke all on function public.submit_reimbursement_claim(uuid) from public, anon;
revoke all on function public.cancel_reimbursement_claim(uuid) from public, anon;
revoke all on function public.submit_timesheet(uuid) from public, anon;
revoke all on function public.cancel_timesheet(uuid) from public, anon;
grant execute on function public.submit_reimbursement_claim(uuid) to authenticated;
grant execute on function public.cancel_reimbursement_claim(uuid) to authenticated;
grant execute on function public.submit_timesheet(uuid) to authenticated;
grant execute on function public.cancel_timesheet(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------- 5. stale steps
-- Pending steps assigned to the caller that can no longer be decided: the claim / timesheet is missing, or is not waiting for a decision.
-- New ones cannot arise after this file; this is for rows left behind before it. Read-only. The caller sees only their own steps.
create or replace function public.my_stale_approval_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select a.id
  from approvals a
  where a.approver_id = auth.uid()
    and a.decision = 'pending'
    and (
      (a.entity_type = 'reimbursement_claim' and not exists (
        select 1 from reimbursement_claims c
        where c.id = a.entity_id and c.deleted_at is null and c.status in ('submitted', 'pending_approval')))
      or
      (a.entity_type = 'timesheet' and not exists (
        select 1 from timesheets t
        where t.id = a.entity_id and t.status in ('submitted', 'pending_approval')))
    );
$$;
revoke all on function public.my_stale_approval_ids() from public, anon;
grant execute on function public.my_stale_approval_ids() to authenticated;
