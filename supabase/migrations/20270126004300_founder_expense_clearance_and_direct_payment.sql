-- Row 131.
-- Q9: the CEO or CTO who actually manages a Finance employee may confirm the purpose and clear that person's own straightforward expense
-- in one decision, stored as the two checks, bound to that exact version.
-- Q10: such a claim is paid through payroll by default. For a direct payment it is reserved first (so payroll and settlement pass over it),
-- the claimant records the proof, and the same approver confirms before anything counts as paid.
-- Additive. No data is rewritten. Every other claim keeps its two separate checks.

create table if not exists public.expense_founder_clearances (
  id          uuid primary key default gen_random_uuid(),
  claim_id    uuid not null references public.expense_items(claim_id),
  version     int not null,
  snapshot    text not null,
  founder_id  uuid not null references auth.users(id),
  note        text,
  at          timestamptz not null default now()
);
create index if not exists idx_expense_founder_clearances_claim on public.expense_founder_clearances (claim_id, at desc);
alter table public.expense_founder_clearances enable row level security;
revoke all on table public.expense_founder_clearances from public, anon, authenticated;

create table if not exists public.expense_direct_reservations (
  id            uuid primary key default gen_random_uuid(),
  claim_id      uuid not null references public.expense_items(claim_id),
  clearance_id  uuid not null references public.expense_founder_clearances(id),
  amount        numeric(14,3) not null,
  currency      text not null,
  status        text not null default 'reserved' check (status in ('reserved', 'proof_recorded', 'confirmed', 'released')),
  reserved_by   uuid not null references auth.users(id),
  reserved_at   timestamptz not null default now(),
  paid_on       date,
  reference     text,
  evidence_path text,
  evidence_sha256 text,
  proof_at      timestamptz,
  closed_by     uuid references auth.users(id),
  closed_at     timestamptz,
  close_note    text,
  payment_id    uuid references public.expense_payments(id)
);
create unique index if not exists uq_expense_direct_live on public.expense_direct_reservations (claim_id) where status in ('reserved', 'proof_recorded');
alter table public.expense_direct_reservations enable row level security;
revoke all on table public.expense_direct_reservations from public, anon, authenticated;

-- Everything the approval depends on. Any material change, even at the same amount, gives a different value.
create or replace function public.expense_claim_snapshot(p_claim uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select md5(jsonb_build_object(
    'claim', (select jsonb_build_array(c.employee_id, c.total_amount, c.currency) from public.reimbursement_claims c where c.id = p_claim),
    'item', (select jsonb_build_array(i.company_id, i.employee_id, i.recorded_by, i.incurred_by, i.paid_by, i.expense_date, i.category, i.purpose, i.kind, i.project_id,
                                      i.job_reference, i.orig_amount, i.orig_currency, i.fx_rate, i.receipt_sha256) from public.expense_items i where i.claim_id = p_claim),
    'lines', (select jsonb_agg(to_jsonb(l) - 'created_at' order by l.id) from public.reimbursement_claim_lines l where l.claim_id = p_claim),
    'parts', (select jsonb_agg(jsonb_build_array(a.seq, a.project_id, a.amount, a.covers) order by a.seq) from public.expense_allocations a where a.claim_id = p_claim),
    'evidence', (select jsonb_agg(jsonb_build_array(v.file_path, v.file_sha256) order by v.added_at, v.id) from public.expense_evidence v where v.claim_id = p_claim)
  )::text)
$$;
revoke all on function public.expense_claim_snapshot(uuid) from public, anon, authenticated;

-- Why this claim is not one the manager may clear alone (null = it is). The same rule feeds the screen and the decision.
create or replace function public.expense_founder_clear_block(p_claim uuid, p_user uuid) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; v_payable text; v_state text;
begin
  select * into i from public.expense_items where claim_id = p_claim;
  select * into e from public.employees where id = i.employee_id;
  if i.claim_id is null or e.user_id is null or not public.expense_is_finance(e.user_id, i.company_id) then return 'not_finance_claim'; end if;
  if p_user is null or p_user = e.user_id or not public._lc_founder(p_user)
     or not exists (select 1 from public.employees m where m.id = e.manager_id and m.user_id = p_user) then return 'not_their_manager'; end if;
  if i.stage not in ('waiting_review', 'waiting_finance') then return 'not_waiting'; end if;
  if i.recorded_by <> e.user_id or i.incurred_by <> i.employee_id then return 'entered_for_someone_else'; end if;
  if i.paid_by <> 'employee' then return 'not_own_money'; end if;
  if i.founder_required then return 'needs_exception'; end if;
  if (select count(*) from public.expense_allocations a where a.claim_id = p_claim) <> 1 then return 'split'; end if;
  select default_currency into v_payable from public.companies where id = i.company_id;
  if i.orig_currency <> v_payable then return 'conversion'; end if;
  if not exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = p_claim)
     or exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = p_claim and l.receipt_file_path is null) then return 'evidence_incomplete'; end if;
  if i.original_required and i.original_received_at is null then return 'original_not_received'; end if;
  if coalesce(i.days_after_expense, 0) > 15 then return 'sent_late'; end if;
  if exists (select 1 from public.expense_possible_duplicates(p_claim)) or public.expense_actual_matches(p_claim) then return 'possible_duplicate'; end if;
  if exists (select 1 from public.expense_evidence v where v.claim_id = p_claim and v.resolved_at is null) then return 'new_evidence'; end if;
  select public.expense_budget_state(p_claim, a.seq) into v_state from public.expense_allocations a where a.claim_id = p_claim;
  if v_state not in ('overhead', 'within') then return 'budget'; end if;
  -- a project or department check that belongs to someone else still has to be made by them first
  if exists (select 1 from public.expense_operational(p_claim) o join public.expense_allocations a on a.claim_id = p_claim and a.seq = o.seq
              where o.needed and o.user_id is distinct from p_user and a.reviewed_version is distinct from i.version) then return 'other_check_first'; end if;
  if public.expense_date_problem(i.employee_id, i.expense_date, true) is not null then return 'date'; end if;
  if exists (select 1 from public.expense_payments p where p.claim_id = p_claim and p.reversed_at is null)
     or exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim) then return 'already_paid'; end if;
  return null;
end $$;
revoke all on function public.expense_founder_clear_block(uuid, uuid) from public, anon, authenticated;

create or replace function public.expense_founder_clear(p_claim uuid, p_version int, p_note text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; v_block text; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform public._exp_require_session();
  perform 1 from public.reimbursement_claims where id = p_claim for update;
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null then raise exception 'This expense is not waiting for you.' using errcode = '42501'; end if;
  if i.stage = 'cleared' and exists (select 1 from public.expense_founder_clearances f where f.claim_id = p_claim and f.version = p_version and f.founder_id = auth.uid()) then return 'cleared'; end if;
  v_block := public.expense_founder_clear_block(p_claim, auth.uid());
  if v_block in ('not_finance_claim', 'not_their_manager') then raise exception 'This expense is not waiting for you.' using errcode = '42501'; end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  if v_block is not null then raise exception 'This expense needs the usual separate checks. Nothing was saved.' using errcode = '23514', hint = v_block; end if;
  perform public._exp_open();
  update public.expense_allocations set reviewed_by = auth.uid(), reviewed_at = now(), reviewed_version = i.version where claim_id = p_claim and reviewed_version is distinct from i.version;
  perform public._exp_log(p_claim, 'purpose verified', v_note);
  update public.expense_items set stage = 'cleared', stage_since = now() where claim_id = p_claim;
  update public.reimbursement_claims set status = 'approved', decided_at = now() where id = p_claim;
  perform public._exp_log(p_claim, 'cleared by the reporting manager', v_note);
  insert into public.expense_founder_clearances (claim_id, version, snapshot, founder_id, note)
    values (p_claim, i.version, public.expense_claim_snapshot(p_claim), auth.uid(), v_note);
  perform public._exp_notify(array[(select user_id from public.employees where id = i.employee_id)], p_claim, 'Your expense was approved.');
  return 'cleared';
end $$;
revoke all on function public.expense_founder_clear(uuid, int, text) from public, anon;
grant execute on function public.expense_founder_clear(uuid, int, text) to authenticated;

-- The clearance still holding for a claim: same version, same figures, same evidence.
create or replace function public._expense_live_clearance(p_claim uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select f.id from public.expense_founder_clearances f join public.expense_items i on i.claim_id = f.claim_id
   where f.claim_id = p_claim and i.stage = 'cleared' and f.version = i.version and f.snapshot = public.expense_claim_snapshot(p_claim)
   order by f.at desc limit 1
$$;
revoke all on function public._expense_live_clearance(uuid) from public, anon, authenticated;

create or replace function public._expense_reserved(p_claim uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.expense_direct_reservations r where r.claim_id = p_claim and r.status in ('reserved', 'proof_recorded'))
$$;
revoke all on function public._expense_reserved(uuid) from public, anon, authenticated;

create or replace function public.expense_direct_reserve(p_claim uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.reimbursement_claims%rowtype; e public.employees%rowtype; v_clear uuid; v_id uuid;
begin
  perform public._exp_require_session();
  select * into c from public.reimbursement_claims where id = p_claim for update;
  select * into e from public.employees where id = c.employee_id;
  if c.id is null or e.user_id is distinct from auth.uid() then raise exception 'Only the person who is owed can start this.' using errcode = '42501'; end if;
  select id into v_id from public.expense_direct_reservations where claim_id = p_claim and status in ('reserved', 'proof_recorded');
  if v_id is not null then return v_id; end if;
  v_clear := public._expense_live_clearance(p_claim);
  if v_clear is null then raise exception 'Direct payment is available only while the manager''s approval of this exact expense holds. It is paid through payroll.' using errcode = '23514', hint = 'no_live_clearance'; end if;
  if exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim) then
    raise exception 'This expense is already on a payroll run, so it is not paid a second time.' using errcode = '23514', hint = 'already_on_payroll';
  end if;
  if public.claim_not_owed_reason(p_claim) is not null then raise exception 'Nothing is owed on this expense.' using errcode = '23514'; end if;
  insert into public.expense_direct_reservations (claim_id, clearance_id, amount, currency, reserved_by) values (p_claim, v_clear, c.total_amount, c.currency, auth.uid()) returning id into v_id;
  perform public._exp_log(p_claim, 'reserved for direct payment');
  return v_id;
end $$;
revoke all on function public.expense_direct_reserve(uuid) from public, anon;
grant execute on function public.expense_direct_reserve(uuid) to authenticated;

create or replace function public.expense_direct_proof(p_claim uuid, p_paid_on date, p_reference text, p_evidence_path text, p_evidence_sha256 text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; c public.reimbursement_claims%rowtype; e public.employees%rowtype; v_founder uuid;
begin
  perform public._exp_require_session();
  select * into c from public.reimbursement_claims where id = p_claim for update;
  select * into e from public.employees where id = c.employee_id;
  if c.id is null or e.user_id is distinct from auth.uid() then raise exception 'Only the person who is owed records this.' using errcode = '42501'; end if;
  select * into r from public.expense_direct_reservations where claim_id = p_claim and status in ('reserved', 'proof_recorded') for update;
  if r.id is null then raise exception 'Start the direct payment first. Reload the page.' using errcode = '55000'; end if;
  if c.total_amount is distinct from r.amount or c.currency is distinct from r.currency or public._expense_live_clearance(p_claim) is distinct from r.clearance_id then
    raise exception 'The expense changed after it was reserved. Do not pay it. An independent Finance person must reconcile it.' using errcode = '23514', hint = 'direct_changed';
  end if;
  if p_paid_on is null or p_paid_on > public.leave_local_today((select country_code from public.companies where id = e.company_id)) then raise exception 'Enter the date it was paid; it cannot be in the future.' using errcode = '22023'; end if;
  if coalesce(length(btrim(p_reference)), 0) < 3 then raise exception 'Give the bank or payment reference.' using errcode = '22023'; end if;
  perform public._exp_own_file(p_claim, p_evidence_path, p_evidence_sha256, 'Attach the proof of payment (bank confirmation or signed receipt of cash).');
  update public.expense_direct_reservations set status = 'proof_recorded', paid_on = p_paid_on, reference = btrim(p_reference), evidence_path = p_evidence_path,
         evidence_sha256 = p_evidence_sha256, proof_at = now() where id = r.id;
  perform public._exp_log(p_claim, 'payment proof recorded', btrim(p_reference));
  select founder_id into v_founder from public.expense_founder_clearances where id = r.clearance_id;
  perform public._exp_notify(array[v_founder], p_claim, 'A payment proof is waiting for your confirmation.');
  return 'proof_recorded';
end $$;
revoke all on function public.expense_direct_proof(uuid, date, text, text, text) from public, anon;
grant execute on function public.expense_direct_proof(uuid, date, text, text, text) to authenticated;

-- May the approver of this reservation still confirm it?
create or replace function public._expense_confirmer_ok(p_claim uuid, p_founder uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public._lc_founder(p_founder) and exists (select 1 from public.expense_items i join public.employees e on e.id = i.employee_id
     join public.employees m on m.id = e.manager_id where i.claim_id = p_claim and m.user_id = p_founder and e.user_id is distinct from p_founder)
$$;
revoke all on function public._expense_confirmer_ok(uuid, uuid) from public, anon, authenticated;

create or replace function public._expense_direct_close(p_reservation uuid, p_note text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; c public.reimbursement_claims%rowtype; v_id uuid;
begin
  select * into r from public.expense_direct_reservations where id = p_reservation for update;
  select * into c from public.reimbursement_claims where id = r.claim_id for update;
  perform set_config('expense.direct_confirm', r.claim_id::text, true);
  insert into public.expense_payments (claim_id, paid_on, amount, currency, payee_employee_id, reference, note, recorded_by, evidence_path, evidence_sha256)
    values (r.claim_id, r.paid_on, r.amount, r.currency, c.employee_id, r.reference, p_note, auth.uid(), r.evidence_path, r.evidence_sha256) returning id into v_id;
  perform set_config('expense.direct_confirm', '', true);
  update public.expense_direct_reservations set status = 'confirmed', closed_by = auth.uid(), closed_at = now(), close_note = p_note, payment_id = v_id where id = r.id;
  perform public._exp_log(r.claim_id, 'reimbursed directly', r.reference);
  perform public._exp_notify(array[r.reserved_by], r.claim_id, 'Your expense payment was confirmed.');
  return v_id;
end $$;
revoke all on function public._expense_direct_close(uuid, text) from public, anon, authenticated;

create or replace function public.expense_direct_confirm(p_claim uuid, p_reference text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; v_founder uuid;
begin
  perform public._exp_require_session();
  perform 1 from public.reimbursement_claims where id = p_claim for update;
  select * into r from public.expense_direct_reservations where claim_id = p_claim order by (status in ('reserved', 'proof_recorded')) desc, reserved_at desc limit 1 for update;
  select founder_id into v_founder from public.expense_founder_clearances where id = r.clearance_id;
  if r.id is null or v_founder is distinct from auth.uid() or not public._expense_confirmer_ok(p_claim, auth.uid()) then
    raise exception 'This payment is not waiting for you.' using errcode = '42501';
  end if;
  if r.status = 'confirmed' then return 'confirmed'; end if;
  if r.status <> 'proof_recorded' then raise exception 'There is no payment proof to confirm. Reload the page.' using errcode = '55000'; end if;
  if p_reference is distinct from r.reference then raise exception 'The proof changed after you opened it. Reload and check it again.' using errcode = 'P0001', hint = 'direct_proof_changed'; end if;
  if public._expense_live_clearance(p_claim) is distinct from r.clearance_id then
    raise exception 'The expense changed after you approved it. An independent Finance person must reconcile this payment.' using errcode = '23514', hint = 'direct_changed';
  end if;
  perform public._expense_direct_close(r.id, 'Confirmed by the approving manager');
  return 'confirmed';
end $$;
revoke all on function public.expense_direct_confirm(uuid, text) from public, anon;
grant execute on function public.expense_direct_confirm(uuid, text) to authenticated;

-- Before any proof: the claimant gives the reservation back, saying it was not paid, and payroll takes it again.
create or replace function public.expense_direct_release(p_claim uuid, p_reason text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; e public.employees%rowtype;
begin
  perform public._exp_require_session();
  perform 1 from public.reimbursement_claims where id = p_claim for update;
  select * into r from public.expense_direct_reservations where claim_id = p_claim and status in ('reserved', 'proof_recorded') for update;
  select x.* into e from public.employees x join public.expense_items i on i.employee_id = x.id where i.claim_id = p_claim;
  if r.id is null or e.user_id is distinct from auth.uid() then raise exception 'There is nothing of yours to give back. Reload the page.' using errcode = '42501'; end if;
  if r.status <> 'reserved' then raise exception 'A payment proof was recorded, so it may have been paid. It is not returned to payroll; the approver or independent Finance decides.' using errcode = '55000', hint = 'direct_maybe_paid'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Confirm that nothing was paid, and why (at least 10 characters).' using errcode = '22023'; end if;
  update public.expense_direct_reservations set status = 'released', closed_by = auth.uid(), closed_at = now(), close_note = left(btrim(p_reason), 500) where id = r.id;
  perform public._exp_log(p_claim, 'direct payment given back', p_reason);
  return 'released';
end $$;
revoke all on function public.expense_direct_release(uuid, text) from public, anon;
grant execute on function public.expense_direct_release(uuid, text) to authenticated;

-- Approver gone or the expense changed: an independent Finance person of the company (not the claimant) settles what really happened.
create or replace function public.expense_direct_reconcile(p_claim uuid, p_paid boolean, p_reason text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; e public.employees%rowtype; v_founder uuid; v_company uuid;
begin
  perform public._exp_require_session();
  perform 1 from public.reimbursement_claims where id = p_claim for update;
  select * into r from public.expense_direct_reservations where claim_id = p_claim and status in ('reserved', 'proof_recorded') for update;
  select x.* into e from public.employees x join public.expense_items i on i.employee_id = x.id where i.claim_id = p_claim;
  select company_id into v_company from public.expense_items where claim_id = p_claim;
  if r.id is null or e.user_id is not distinct from auth.uid() or not public.expense_is_finance(auth.uid(), v_company) then
    raise exception 'An independent Finance person of this company reconciles it.' using errcode = '42501';
  end if;
  select founder_id into v_founder from public.expense_founder_clearances where id = r.clearance_id;
  if public._expense_confirmer_ok(p_claim, v_founder) and public._expense_live_clearance(p_claim) is not distinct from r.clearance_id then
    raise exception 'The approving manager can still confirm this, so it stays with them.' using errcode = '55000', hint = 'direct_confirmer_available';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Record what you checked (at least 10 characters).' using errcode = '22023'; end if;
  if p_paid then
    if r.status <> 'proof_recorded' then raise exception 'There is no payment proof to record as paid.' using errcode = '55000'; end if;
    perform public._expense_direct_close(r.id, left(btrim(p_reason), 500));
    return 'confirmed';
  end if;
  update public.expense_direct_reservations set status = 'released', closed_by = auth.uid(), closed_at = now(), close_note = left(btrim(p_reason), 500) where id = r.id;
  perform public._exp_log(p_claim, 'direct payment reconciled as not paid', p_reason);
  return 'released';
end $$;
revoke all on function public.expense_direct_reconcile(uuid, boolean, text) from public, anon;
grant execute on function public.expense_direct_reconcile(uuid, boolean, text) to authenticated;

-- A reserved expense reaches no payroll run and no other direct payment.
create or replace function public.expense_reserved_payment_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_table_name = 'expense_payments' then
    if public._expense_reserved(new.claim_id) and coalesce(current_setting('expense.direct_confirm', true), '') <> new.claim_id::text then
      raise exception 'This expense is held for a direct payment that is not confirmed yet. Nothing was recorded.' using errcode = '23514', hint = 'direct_reserved';
    end if;
    return new;
  end if;
  if new.source_reference_type is distinct from 'reimbursement_claim' or not public._expense_reserved(new.source_reference_id) then return new; end if;
  if new.is_manual then raise exception 'This expense is held for a direct payment that is not confirmed yet.' using errcode = '23514', hint = 'direct_reserved'; end if;
  return null;
end $$;
revoke all on function public.expense_reserved_payment_guard() from public, anon, authenticated;
drop trigger if exists expense_reserved_payment_guard on public.expense_payments;
create trigger expense_reserved_payment_guard before insert on public.expense_payments for each row execute function public.expense_reserved_payment_guard();
drop trigger if exists expense_a_reserved_payroll_guard on public.payroll_export_lines;
create trigger expense_a_reserved_payroll_guard before insert on public.payroll_export_lines for each row execute function public.expense_reserved_payment_guard();

-- The settlement and report readers already leave out anything not owed through payroll; a held claim is reported as held.
create or replace function public.claim_not_owed_reason(p_claim uuid) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when exists (select 1 from public.expense_payments p where p.claim_id = p_claim and p.reversed_at is null) then 'paid_directly'
    when public._expense_reserved(p_claim) then 'direct_not_confirmed'
    else coalesce(
      (select i.paid_by from public.expense_items i where i.claim_id = p_claim and i.paid_by <> 'employee'),
      (select 'outside_employment' from public.expense_items i where i.claim_id = p_claim and public.expense_date_problem(i.employee_id, i.expense_date, true) is not null))
  end;
$$;

-- One list for the screens: what this person can do now (clear, pay, confirm, reconcile) and what they are waiting for.
create or replace function public.expense_direct_list() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._exp_require_session();
  return coalesce((
    with c as (
      select i.claim_id, i.version, i.company_id, i.stage, i.category, i.purpose, i.expense_date, e.user_id as claimant, e.id as employee_id,
             btrim(e.first_name || ' ' || e.last_name) as claimant_name, cl.total_amount, cl.currency,
             public._expense_live_clearance(i.claim_id) as live, r.id as reservation, r.status as held, r.reference, r.paid_on, r.evidence_path, r.clearance_id,
             (select f.founder_id from public.expense_founder_clearances f where f.id = coalesce(r.clearance_id, public._expense_live_clearance(i.claim_id))) as founder
        from public.expense_items i
        join public.employees e on e.id = i.employee_id
        join public.reimbursement_claims cl on cl.id = i.claim_id
        left join public.expense_direct_reservations r on r.claim_id = i.claim_id and r.status in ('reserved', 'proof_recorded')
       where (i.stage in ('waiting_review', 'waiting_finance') and public.expense_founder_clear_block(i.claim_id, auth.uid()) is null)
          or (i.stage = 'cleared' and exists (select 1 from public.expense_founder_clearances f where f.claim_id = i.claim_id)
              and not exists (select 1 from public.expense_payments p where p.claim_id = i.claim_id and p.reversed_at is null)
              and not exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = i.claim_id))
    )
    select jsonb_agg(jsonb_build_object(
        'claim_id', c.claim_id, 'version', c.version, 'company_id', c.company_id, 'claimant_name', c.claimant_name, 'mine', c.claimant = auth.uid(),
        'category', c.category, 'purpose', c.purpose, 'expense_date', c.expense_date, 'amount', c.total_amount, 'currency', c.currency,
        'receipts', (select count(*) from public.reimbursement_claim_lines l where l.claim_id = c.claim_id and l.receipt_file_path is not null),
        'stage', c.stage, 'held', c.held, 'reference', c.reference, 'paid_on', c.paid_on, 'has_proof', c.evidence_path is not null,
        'approver_name', public.hr_person_name(c.founder),
        'can_clear', c.stage <> 'cleared',
        'can_reserve', c.stage = 'cleared' and c.claimant = auth.uid() and c.held is null and c.live is not null,
        'can_proof', c.claimant = auth.uid() and c.held is not null and c.live is not distinct from c.clearance_id,
        'can_release', c.claimant = auth.uid() and c.held = 'reserved',
        'can_confirm', c.held = 'proof_recorded' and c.founder = auth.uid() and c.live is not distinct from c.clearance_id and public._expense_confirmer_ok(c.claim_id, auth.uid()),
        'can_reconcile', c.held is not null and c.claimant is distinct from auth.uid() and public.expense_is_finance(auth.uid(), c.company_id)
             and (not public._expense_confirmer_ok(c.claim_id, c.founder) or c.live is distinct from c.clearance_id)
      ) order by c.claim_id)
      from c
     where (c.stage <> 'cleared' or c.claimant = auth.uid() or c.founder = auth.uid() or public.expense_is_finance(auth.uid(), c.company_id))
       and (c.stage = 'cleared' or public.expense_founder_clear_block(c.claim_id, auth.uid()) is null)
  ), '[]'::jsonb);
end $$;
revoke all on function public.expense_direct_list() from public, anon;
grant execute on function public.expense_direct_list() to authenticated;

-- The claim's own status line says it is held for direct payment, not that payroll will pick it up.
create or replace function public.expense_step(p_claim uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; v_people text[]; v_next text; v_blocker text; v_all boolean := false;
begin
  select * into i from public.expense_items where claim_id = p_claim;
  select * into e from public.employees where id = i.employee_id;
  case i.stage
    when 'draft' then v_next := 'Send it for review.';
    when 'returned' then v_next := 'Fix what was asked and send it again.';
    when 'waiting_confirmation' then
      if public.expense_offline_payer(e.id) then
        select array_agg(public.pbx_name(u) || case when u = i.recorded_by then ' (entered it)' else ' (Finance)' end) into v_people from public.expense_confirmers(p_claim) u;
        v_next := 'They record how the person who paid confirmed the details.';
        if public.expense_stranded(p_claim) then
          v_next := 'The date is outside the person''s employment and neither the person who paid nor whoever entered it can act: Finance resolves it.';
          v_blocker := case when v_people is null then 'No Finance person independent of this expense is available. A System Administrator gives the Finance role for this company to another person.'
                            else 'It cannot be confirmed or corrected, so it is waiting to be resolved.' end;
        else v_blocker := case when v_people is null then 'This person cannot sign in, and nobody who could record their confirmation has an active account. HR or a System Administrator gives the Finance role to somebody.'
                          else 'The person who paid cannot sign in, so their confirmation is recorded for them.' end;
        end if;
      else
        v_people := array[e.first_name || ' ' || e.last_name || ' (who paid)']; v_next := 'The person who paid confirms the details.';
      end if;
    when 'held_job' then
      select array_agg(public.pbx_name(u) || ' (Finance)') into v_people from (select distinct r.user_id u from public.user_roles r where r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = i.company_id) and public.expense_person_ok(r.user_id)) x;
      v_next := 'Finance identifies the job and sends it to its project manager.';
    when 'waiting_review' then
      -- one entry per group of alternatives ("X or Y"); more than one entry means every one of them is still needed
      select array_agg(who order by who) into v_people from (
        select distinct string_agg(distinct public.pbx_name(o.user_id) || ' (' || o.basis || ')', ' or ') as who
          from public.expense_operational(p_claim) o join public.expense_allocations a on a.claim_id = p_claim and a.seq = o.seq
         where o.needed and o.user_id is not null and a.reviewed_version is distinct from i.version group by o.seq) g;
      v_next := 'Next, they check what it was for.';
      v_all := coalesce(cardinality(v_people), 0) > 1;
      select case when o.basis = 'project manager' then 'The project has no project manager with an active account. Operations assigns one, or HR or Finance names a cover.'
                  else 'No reporting manager with an active account is recorded. HR records one, or names a cover.' end into v_blocker
        from public.expense_operational(p_claim) o join public.expense_allocations a on a.claim_id = p_claim and a.seq = o.seq
       where o.needed and a.reviewed_version is distinct from i.version group by o.seq, o.basis having count(o.user_id) = 0 limit 1;
    when 'waiting_finance' then
      select array_agg(public.pbx_name(u) || case when exists (select 1 from public.user_roles r where r.user_id = u and r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = i.company_id)) then ' (Finance)' else ' (Finance cover)' end) into v_people from public.expense_clearers(p_claim) u;
      v_next := case when public.expense_rate_missing(p_claim) then 'The exchange rate is recorded first; then someone in Finance who did not record it, or a Finance cover, checks and clears it.' else 'Finance checks and clears it.' end;
      if v_people is null then v_blocker := 'Nobody acting as Finance is independent of this expense. HR or Finance authorises the global CEO or CTO as Finance cover, or a System Administrator gives the Finance role to another person.'; end if;
    when 'waiting_founder' then
      select array_agg(public.pbx_name(u) || ' (authorised approver)') into v_people from public.expense_founder_deciders(p_claim) u;
      v_next := 'This is outside the approved budget: an authorised approver decides the exception. It stays pending until then.';
      if v_people is null then v_blocker := 'No independent authorised approver is set up for this company.'; end if;
    when 'cleared' then
      v_next := case public.claim_not_owed_reason(p_claim)
        when 'paid_directly' then 'Reimbursed directly.'
        when 'company_card' then 'Paid by company card: nothing is owed to the claimant.'
        when 'company_bill' then 'Billed to the company: nothing is owed to the claimant. Paying the supplier is not tracked here.'
        when 'advance' then 'Paid from a cash advance: nothing is owed to the claimant.'
        when 'direct_not_confirmed' then 'Held for direct payment: it is paid outside payroll and counts only when the approver confirms it.'
        when 'outside_employment' then 'The date is outside the person''s employment: Finance reopens it and returns it. Nothing is paid meanwhile.'
        else coalesce((select format('On the %s/%s payroll run%s.', r.period_month, r.period_year, case when r.sent_at is null then ', not sent yet' else ', marked as sent' end)
                         from public.payroll_export_lines l join public.payroll_export_runs r on r.id = l.run_id
                        where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim limit 1), 'Waiting for a payroll run to pick it up.') end;
    else v_next := null;
  end case;
  return jsonb_build_object('people', coalesce(to_jsonb(v_people), '[]'::jsonb), 'next', v_next, 'blocker', v_blocker, 'all', v_all, 'since', i.stage_since, 'submitted_at', i.submitted_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- Waiting on others: decisions the caller oversees that someone else has to take. A reader only: it opens no action, shows no amount and
-- lists nothing the caller asked for themselves or can decide. Oversight: company HR for people requests, HR, Finance or the CEO/CTO for
-- payroll, HR or Finance for older claims, and Finance or HR for an expense they may already open.
-- ---------------------------------------------------------------------------
create or replace function public.approvals_oversight() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('key', x.key, 'what', x.what, 'who', x.who, 'next', x.next, 'since', x.since) order by x.since, x.key)
    from (
      select 'step:' || a.id as key, t.label || ': ' || t.who_for as what,
             coalesce(
               case when a.reviewer_basis = 'hr_final' then (select string_agg(public.hr_person_name(h.user_id), ' or ') from public.leave_hr_final_holders(a.entity_id) h)
                    when a.approver_id is not null and public.user_is_active(a.approver_id) then public.hr_person_name(a.approver_id)
                    when a.approver_id is null then (select string_agg(distinct public.hr_person_name(r.user_id), ' or ') from public.user_roles r
                                                      where r.role = any(a.queue_roles) and r.revoked_at is null and (r.company_id is null or r.company_id = t.company_id) and public.user_is_active(r.user_id)) end,
               'Nobody yet: HR names a reviewer') as who,
             t.next, a.created_at as since
        from public.approvals a
        cross join lateral (
          select 'Leave' as label, btrim(e.first_name || ' ' || e.last_name) as who_for, e.company_id, 'HR makes the final decision' as next, e.user_id as owner
            from public.leave_requests q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'leave_request' and a.reviewer_basis = 'hr_final' and q.id = a.entity_id and q.deleted_at is null and q.status in ('submitted', 'pending_approval')
             and public.has_role('hr_admin', e.company_id) and not exists (select 1 from public.leave_hr_final_holders(q.id) h where h.user_id = auth.uid())
          union all
          select 'Recovery Leave', btrim(e.first_name || ' ' || e.last_name), e.company_id, 'Approve or reject the credit', e.user_id
            from public.recovery_credit_requests q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'recovery_credit' and q.id = a.entity_id and q.status in ('submitted', 'pending_approval') and public.has_role('hr_admin', e.company_id)
          union all
          select 'Timesheet', btrim(e.first_name || ' ' || e.last_name), e.company_id, 'Approve or reject the timesheet', e.user_id
            from public.timesheets q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'timesheet' and q.id = a.entity_id and q.status in ('submitted', 'pending_approval') and public.has_role('hr_admin', e.company_id)
          union all
          select 'Letter', btrim(e.first_name || ' ' || e.last_name), e.company_id, 'Approve or reject the letter', e.user_id
            from public.generated_letters q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'generated_letter' and q.id = a.entity_id and q.status::text in ('submitted', 'pending_approval') and public.has_role('hr_admin', e.company_id)
          union all
          select 'Expense claim', btrim(e.first_name || ' ' || e.last_name), e.company_id, 'Approve or reject the claim', e.user_id
            from public.reimbursement_claims q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'reimbursement_claim' and q.id = a.entity_id and q.deleted_at is null and q.status in ('submitted', 'pending_approval')
             and not exists (select 1 from public.expense_items i where i.claim_id = q.id)
             and (public.has_role('hr_admin', e.company_id) or public.has_role('finance', e.company_id))
          union all
          select 'Payroll', to_char(make_date(r.period_year, r.period_month, 1), 'FMMonth YYYY') || ', ' || c.legal_name, c.id, 'Approve or reject the run', null::uuid
            from public.payroll_export_runs r join public.companies c on c.id = r.company_id
           where a.entity_type::text = 'payroll_export_run' and r.id = a.entity_id and r.status::text in ('submitted', 'pending_approval')
             and (public.has_role('hr_admin', c.id) or public.has_role('finance', c.id) or public.payroll_is_founder(c.id))
        ) t
       where a.decision = 'pending' and a.approver_id is distinct from auth.uid() and t.owner is distinct from auth.uid()
         and not (a.approver_id is null and exists (select 1 from public.user_roles r where r.user_id = auth.uid() and r.revoked_at is null and r.role = any(a.queue_roles)
                                                     and (r.company_id is null or r.company_id = t.company_id)))
      union all
      select 'expense-step:' || i.claim_id, 'Expense: ' || btrim(e.first_name || ' ' || e.last_name),
             coalesce((select string_agg(v, ' or ') from jsonb_array_elements_text(s.j -> 'people') v), 'Nobody yet'),
             coalesce(s.j ->> 'blocker', s.j ->> 'next', 'A decision is needed'), i.stage_since
        from public.expense_items i join public.employees e on e.id = i.employee_id
        cross join lateral (select public.expense_step(i.claim_id) as j) s
       where (i.stage like 'waiting%' or i.stage = 'held_job') and e.user_id is distinct from auth.uid()
         and (public.has_role('finance', i.company_id) or public.has_role('hr_admin', i.company_id)) and public.expense_can_view(i.claim_id)
         and not exists (select 1 from jsonb_array_elements(public.expense_my_queue()) m where m ->> 'claim_id' = i.claim_id::text)
    ) x), '[]'::jsonb);
end;
$$;
revoke all on function public.approvals_oversight() from public, anon;
grant execute on function public.approvals_oversight() to authenticated;
