-- Session C1, finding S-02: an old Payroll page (or a second request, or a late routing failure) could move a payroll run that was already
-- with an approver, approved, marked sent or rejected back to "submitted" or "draft".
--
-- What was installed: guard_payroll_run_client_update() (20260929000000) lets a signed-in Finance person set a run's status to draft,
-- submitted or cancelled FROM ANY status, and decide_leave_approval() never looks at the run's status. So "Submit for approval" pressed on a
-- page loaded while the run was a draft moved an approved, sent run to "submitted": its authorisation stamp and sent date stayed, no approval
-- step was open (create_initial_approval() answers the existing first step), and nobody could act on it again from the app.
--
-- What this adds (nothing existing is redefined or dropped; no row is changed):
--   1. payroll_runs_status_transition_guard on payroll_export_runs. For a signed-in person writing directly, the only status moves are
--        draft -> submitted                       (Submit for approval; the encashment hold and every other guard still decide first or after)
--        submitted -> draft                       only while the run has NO approval step (the recovery from a routing failure)
--        draft -> cancelled, submitted -> cancelled (the latter only while the run has no approval step)
--      Everything else is refused: a run that is pending approval, approved, sent, rejected or cancelled is never moved by a direct write.
--      Decisions still move a run through decide_leave_approval() (a trusted definer function), exactly as before.
--   2. approvals_payroll_run_guard on approvals. For a signed-in person, a payroll step can be opened, approved or rejected only while the
--      run is submitted or pending approval. It locks the run first, so a decision, a submit and a recovery cannot interleave: one wins.
--      This also means a step left pending on a run that is not waiting (possible before this correction) can no longer be decided.
-- Trusted contexts (migrations, the service role, owner SQL: no signed-in person) are not restricted, as with the existing payroll guards.
-- Currencies, amounts, approval routes, the sent-date rule, the correction rules and the leave-encashment hold are untouched.
--   3. submit_payroll_run(): the status move and the first approval step in one transaction (see section 3 below).
-- Additive and repeatable. Independent of 20270125000100 (either can be installed, rolled back or re-applied without the other).

-- Whether a run has any approval step (or, with p_pending_only, a step still waiting for a decision). Finance cannot read approval rows
-- directly, and the status guard and submit_payroll_run() below run as the signed-in person, so this definer helper answers for them. It
-- answers ONLY an active Finance person of the run's own company; anyone else (ordinary staff, another company, a deactivated account,
-- a signed-out caller) is refused and learns nothing.
drop function if exists public.payroll_run_has_approval_step(uuid);   -- an earlier draft of this file: unscoped, one argument
create or replace function public.payroll_run_has_approval_step(p_run_id uuid, p_pending_only boolean default false)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_company uuid;
begin
  select r.company_id into v_company from payroll_export_runs r where r.id = p_run_id;
  if auth.uid() is null or v_company is null or not public.pay_session_active() or not public.has_role('finance'::app_role, v_company) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return exists (select 1 from approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id
                 and (not coalesce(p_pending_only, false) or a.decision = 'pending'));
end;
$$;
revoke all on function public.payroll_run_has_approval_step(uuid, boolean) from public, anon;
grant execute on function public.payroll_run_has_approval_step(uuid, boolean) to authenticated;

create or replace function public.payroll_run_status_transition_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  -- Same test as guard_payroll_run_client_update(): only a direct write by a signed-in person is restricted.
  if current_user <> 'authenticated' or new.status is not distinct from old.status then
    return new;
  end if;
  if old.status = 'draft' and new.status in ('submitted', 'cancelled') then
    return new;
  end if;
  if old.status = 'submitted' and new.status in ('draft', 'cancelled') then
    if public.payroll_run_has_approval_step(old.id) then
      raise exception 'This payroll run is already with an approver, so it cannot go back to %. Reload the page to see where it stands.', new.status using errcode = '23514';
    end if;
    return new;
  end if;
  if new.status = 'submitted' then
    raise exception 'This payroll run is no longer a draft (status: %), so it cannot be submitted again. Reload the page to see where it stands.', replace(old.status::text, '_', ' ') using errcode = '23514';
  end if;
  raise exception 'This payroll run is % and cannot be changed to % here. Reload the page to see where it stands.', replace(old.status::text, '_', ' '), replace(new.status::text, '_', ' ') using errcode = '23514';
end;
$$;
revoke all on function public.payroll_run_status_transition_guard() from public, anon;

drop trigger if exists payroll_runs_status_transition_guard on public.payroll_export_runs;
create trigger payroll_runs_status_transition_guard
  before update of status on public.payroll_export_runs
  for each row execute function public.payroll_run_status_transition_guard();

create or replace function public.approval_payroll_run_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_status request_status;
  v_stamped boolean;
begin
  if new.entity_type <> 'payroll_export_run' or auth.uid() is null then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.decision is not distinct from old.decision then
      return new;
    end if;
    if old.decision <> 'pending' then
      raise exception 'This approval has already been decided' using errcode = '23514';
    end if;
  elsif new.decision <> 'pending' then
    return new;
  end if;
  select r.status, (r.authorized_by is not null or r.authorized_at is not null or r.sent_at is not null) into v_status, v_stamped
    from payroll_export_runs r where r.id = new.entity_id for update;
  if not found then
    raise exception 'This payroll run no longer exists, so there is nothing to decide. Refresh the page.' using errcode = 'P0002';
  end if;
  if v_status not in ('submitted', 'pending_approval') then
    raise exception 'This payroll run is not waiting for a decision (status: %), so nothing was changed. Refresh the page.', replace(v_status::text, '_', ' ') using errcode = '23514';
  end if;
  -- Opening the FIRST step (routing). A normal submit has just passed the hold on its status move; a run that was already "submitted" with
  -- no step (see submit_payroll_run) makes no status move, so the same conditions are checked here, at the database, for every routing path.
  if tg_op = 'INSERT' and new.step_order = 1 then
    if v_stamped then
      raise exception 'This payroll run carries an authorisation or a sent date, so it cannot be sent for approval again. Nothing was changed. It needs the administrator.' using errcode = '23514';
    end if;
    if public.payroll_run_has_auto_encashment(new.entity_id) or public.payroll_run_has_missing_encashment(new.entity_id) then
      raise exception 'This payroll run is on hold: an approved monetary basis for leave encashment is pending, so it cannot be sent for approval yet. Nothing was changed.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.approval_payroll_run_guard() from public, anon, authenticated;

drop trigger if exists approvals_payroll_run_guard on public.approvals;
create trigger approvals_payroll_run_guard
  before insert or update of decision on public.approvals
  for each row execute function public.approval_payroll_run_guard();

-- ---------------------------------------------------------------------------------------------------------------- 3. submit in one transaction
-- "Submit for approval" as ONE call: the status move and the first approval step succeed or fail together, so a reply lost on the way back
-- can never leave a run submitted with nobody to decide it. It runs as the signed-in person (SECURITY INVOKER): the row policies, the
-- active-session guard, the leave-encashment hold, the status guard above and create_initial_approval()'s own checks (workflow, approver,
-- no self-approval) all apply exactly as they do to the two separate requests the earlier web build makes.
--   'submitted'          the draft was submitted and routed now; or a run found submitted with NO approval step at all (a lost reply of the
--                        earlier two-request build) was routed now, at the explicit request of its company's Finance
--   'already_submitted'  the run is already waiting on a pending step: nothing changed (double press, lost reply, second tab)
-- Anything else is refused with the run's status. A failure rolls everything back: the draft, its lines and its history are untouched.
create or replace function public.submit_payroll_run(p_run_id uuid)
returns text language plpgsql set search_path = public, pg_temp as $$
declare
  v_status request_status;
  v_moved integer;
begin
  select r.status into v_status from payroll_export_runs r where r.id = p_run_id for update;
  if not found then
    raise exception 'Payroll run not found, or it is not yours to submit.' using errcode = 'P0002';
  end if;

  if v_status = 'draft' then
    update payroll_export_runs set status = 'submitted' where id = p_run_id and status = 'draft';
    get diagnostics v_moved = row_count;
    if v_moved <> 1 then
      raise exception 'Payroll run not found, or it is not yours to submit.' using errcode = 'P0002';
    end if;
    perform create_initial_approval('payroll_export_run', p_run_id);
    return 'submitted';
  end if;

  if v_status in ('submitted', 'pending_approval') then
    if public.payroll_run_has_approval_step(p_run_id, true) then
      return 'already_submitted';
    end if;
    if v_status = 'submitted' and not public.payroll_run_has_approval_step(p_run_id) then
      perform create_initial_approval('payroll_export_run', p_run_id);
      return 'submitted';
    end if;
    raise exception 'This payroll run is marked % but no approval step is open for it. Nothing was changed. It needs the administrator.', replace(v_status::text, '_', ' ') using errcode = '23514';
  end if;

  raise exception 'This payroll run is no longer a draft (status: %), so it cannot be submitted again. Reload the page to see where it stands.', replace(v_status::text, '_', ' ') using errcode = '23514';
end;
$$;
revoke all on function public.submit_payroll_run(uuid) from public, anon;
grant execute on function public.submit_payroll_run(uuid) to authenticated;
