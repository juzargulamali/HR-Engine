-- ROLLBACK (NOT ADVISED) for 20270123000800_recovery_debt_chain_settlement.sql (row 76). One transaction, safe to run twice. Touches NO data row.
-- Restores (1) the row 75 (20270123000700) body of comp_day_replay and (2) the 20261108000000 body of recovery_request_blocker. Roll the web app / expiry route back FIRST or together:
-- the TypeScript replay (packages/domain/src/compDayExpiry.ts) must be the same version as this function.
-- UNSAFE-STATE GUARDS (all inside the transaction; ABORT = nothing changes). Restoring brings back (a) the revival of a voided credit by a refund (a day expired that never existed, order
-- dependent), (b) the dependence on same-instant row order after a reduction, and (c) the second deduction when a reduction is approved after the credit was swept. So the script aborts if:
--   * any employee's spendable, lapsed-unswept or review figure would differ between the row 76 and the row 75 function, or
--   * any open window_reduction request is currently refused by the row 76 swept-credit check (restoring would let it be approved and deduct twice),
-- unless the owner deliberately runs `set attrec.accept_row76_changes = 'yes';` in the same session BEFORE this file. It also aborts if a row 75 / 20261108 helper is missing. Posted ledger rows are never undone.
begin;

do $$
begin
  if to_regprocedure('public.comp_day_replay(uuid,date)') is null or to_regprocedure('public.comp_day_pick_lot(numeric[],date[],date[],uuid[],int,date)') is null
     or to_regprocedure('public.recovery_request_blocker(uuid)') is null then
    raise exception 'ABORT: comp_day_replay / comp_day_pick_lot / recovery_request_blocker are not installed; nothing to roll back to.';
  end if;
end $$;

create or replace function pg_temp.comp_day_replay_row75(p_employee_id uuid, p_as_of date default null)
returns table (spendable numeric, lapsed_unswept numeric, review_needed int)
language plpgsql
stable
set search_path = public
as $$
declare
  v_cc text;
  v_tz text;
  v_asof date;
  l_id uuid[] := '{}'; l_rem numeric[] := '{}'; l_exp date[] := '{}'; l_txn date[] := '{}'; l_sus boolean[] := '{}';
  d_lot int[] := '{}'; d_open numeric[] := '{}';
  p_debt int[] := '{}'; p_lot int[] := '{}'; p_amt numeric[] := '{}';
  a_row uuid[] := '{}'; a_lot int[] := '{}'; a_left numeric[] := '{}';
  v_deficit numeric := 0;
  j int;
  k int;
  v_own numeric;
  v_back numeric;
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
      l_sus := l_sus || false;
      v_idx := array_length(l_id, 1);
      for j in 1 .. coalesce(array_length(d_open, 1), 0) loop
        exit when l_rem[v_idx] <= 0;
        continue when d_open[j] <= 0;
        v_take := least(d_open[j], l_rem[v_idx]);
        l_rem[v_idx] := l_rem[v_idx] - v_take;
        d_open[j] := d_open[j] - v_take;
        p_debt := p_debt || j; p_lot := p_lot || v_idx; p_amt := p_amt || v_take;
        if d_lot[j] = 0 then
          l_sus[v_idx] := true; -- absorbed an untraceable debt: not expired speculatively
          v_review := v_review + 1;
        end if;
      end loop;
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
          a_left[i] := a_left[i] - v_take;
          v_give := v_give - v_take;
          -- The consumed credit was voided after this spend: the returned days pay THAT debt once (then refund a later credit that absorbed part of it).
          for j in 1 .. coalesce(array_length(d_open, 1), 0) loop
            exit when v_take <= 0;
            continue when d_lot[j] <> a_lot[i];
            v_own := least(v_take, d_open[j]);
            d_open[j] := d_open[j] - v_own;
            v_take := v_take - v_own;
            for k in 1 .. coalesce(array_length(p_debt, 1), 0) loop
              exit when v_take <= 0;
              continue when p_debt[k] <> j;
              v_back := least(v_take, p_amt[k]);
              l_rem[p_lot[k]] := l_rem[p_lot[k]] + v_back;
              p_amt[k] := p_amt[k] - v_back;
              v_take := v_take - v_back;
            end loop;
          end loop;
          l_rem[a_lot[i]] := l_rem[a_lot[i]] + v_take;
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
          d_lot := d_lot || v_idx; d_open := d_open || (-v_ev.days - v_take); -- the credit's days were already spent: a debt tied to this voided credit (review only while unsettled)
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
        l_sus[v_idx] := true;
        v_take := least(v_need, l_rem[v_idx]);
        l_rem[v_idx] := l_rem[v_idx] - v_take;
        v_need := v_need - v_take;
        a_row := a_row || v_ev.id; a_lot := a_lot || v_idx; a_left := a_left || v_take;
      end loop;
    end if;
    if v_need > 0 then d_lot := d_lot || 0; d_open := d_open || v_need; end if;
  end loop;

  for j in 1 .. coalesce(array_length(d_open, 1), 0) loop
    v_deficit := v_deficit + d_open[j];
    if d_lot[j] > 0 then
      v_own := d_open[j];
      for k in 1 .. coalesce(array_length(p_debt, 1), 0) loop
        if p_debt[k] = j then v_own := v_own + p_amt[k]; end if;
      end loop;
      if v_own > 0 then v_review := v_review + 1; end if;
    end if;
  end loop;
  for i in 1 .. coalesce(array_length(l_id, 1), 0) loop
    if l_exp[i] is not null and l_exp[i] <= v_asof then
      if not l_sus[i] then v_lapsed := v_lapsed + l_rem[i]; end if;
    else v_spend := v_spend + l_rem[i];
    end if;
  end loop;
  return query select greatest(0, v_spend - v_deficit)::numeric, v_lapsed::numeric, v_review;
end;
$$;


do $$
declare
  v_changed int := 0;
  v_blocked int := 0;
  v_row76 boolean := pg_get_functiondef('public.comp_day_replay(uuid,date)'::regprocedure) like '%q_lot%';
  v_blk76 boolean := pg_get_functiondef('public.recovery_request_blocker(uuid)'::regprocedure) like '%already expired and was deducted%';
begin
  if not v_row76 and not v_blk76 then
    raise notice 'Neither the row 76 comp_day_replay nor the row 76 blocker is installed: nothing to do.';
    return;
  end if;
  if v_row76 then
    select count(*) into v_changed
    from employees e
    cross join lateral public.comp_day_replay(e.id, null) n
    cross join lateral pg_temp.comp_day_replay_row75(e.id, null) o
    where n.spendable is distinct from o.spendable or n.lapsed_unswept is distinct from o.lapsed_unswept or n.review_needed is distinct from o.review_needed;
  end if;
  if v_blk76 then
    select count(*) into v_blocked from recovery_credit_requests r
    where r.event_type = 'window_reduction' and r.status::text = 'submitted'
      and public.recovery_request_blocker(r.id) like '%already expired and was deducted%';
  end if;
  if (v_changed > 0 or v_blocked > 0) and coalesce(current_setting('attrec.accept_row76_changes', true), '') <> 'yes' then
    raise exception 'ABORT: % employee(s) would get a different Recovery figure and % open reduction request(s) are refused by the swept-credit check. Nothing was changed. Review them with attrec_20g_verify_debt_chain_readonly.sql, or deliberately run set attrec.accept_row76_changes = ''yes'' in the same session first.', v_changed, v_blocked;
  end if;
end $$;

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
  l_id uuid[] := '{}'; l_rem numeric[] := '{}'; l_exp date[] := '{}'; l_txn date[] := '{}'; l_sus boolean[] := '{}';
  d_lot int[] := '{}'; d_open numeric[] := '{}';
  p_debt int[] := '{}'; p_lot int[] := '{}'; p_amt numeric[] := '{}';
  a_row uuid[] := '{}'; a_lot int[] := '{}'; a_left numeric[] := '{}';
  v_deficit numeric := 0;
  j int;
  k int;
  v_own numeric;
  v_back numeric;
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
      l_sus := l_sus || false;
      v_idx := array_length(l_id, 1);
      for j in 1 .. coalesce(array_length(d_open, 1), 0) loop
        exit when l_rem[v_idx] <= 0;
        continue when d_open[j] <= 0;
        v_take := least(d_open[j], l_rem[v_idx]);
        l_rem[v_idx] := l_rem[v_idx] - v_take;
        d_open[j] := d_open[j] - v_take;
        p_debt := p_debt || j; p_lot := p_lot || v_idx; p_amt := p_amt || v_take;
        if d_lot[j] = 0 then
          l_sus[v_idx] := true; -- absorbed an untraceable debt: not expired speculatively
          v_review := v_review + 1;
        end if;
      end loop;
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
          a_left[i] := a_left[i] - v_take;
          v_give := v_give - v_take;
          -- The consumed credit was voided after this spend: the returned days pay THAT debt once (then refund a later credit that absorbed part of it).
          for j in 1 .. coalesce(array_length(d_open, 1), 0) loop
            exit when v_take <= 0;
            continue when d_lot[j] <> a_lot[i];
            v_own := least(v_take, d_open[j]);
            d_open[j] := d_open[j] - v_own;
            v_take := v_take - v_own;
            for k in 1 .. coalesce(array_length(p_debt, 1), 0) loop
              exit when v_take <= 0;
              continue when p_debt[k] <> j;
              v_back := least(v_take, p_amt[k]);
              l_rem[p_lot[k]] := l_rem[p_lot[k]] + v_back;
              p_amt[k] := p_amt[k] - v_back;
              v_take := v_take - v_back;
            end loop;
          end loop;
          l_rem[a_lot[i]] := l_rem[a_lot[i]] + v_take;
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
          d_lot := d_lot || v_idx; d_open := d_open || (-v_ev.days - v_take); -- the credit's days were already spent: a debt tied to this voided credit (review only while unsettled)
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
        l_sus[v_idx] := true;
        v_take := least(v_need, l_rem[v_idx]);
        l_rem[v_idx] := l_rem[v_idx] - v_take;
        v_need := v_need - v_take;
        a_row := a_row || v_ev.id; a_lot := a_lot || v_idx; a_left := a_left || v_take;
      end loop;
    end if;
    if v_need > 0 then d_lot := d_lot || 0; d_open := d_open || v_need; end if;
  end loop;

  for j in 1 .. coalesce(array_length(d_open, 1), 0) loop
    v_deficit := v_deficit + d_open[j];
    if d_lot[j] > 0 then
      v_own := d_open[j];
      for k in 1 .. coalesce(array_length(p_debt, 1), 0) loop
        if p_debt[k] = j then v_own := v_own + p_amt[k]; end if;
      end loop;
      if v_own > 0 then v_review := v_review + 1; end if;
    end if;
  end loop;
  for i in 1 .. coalesce(array_length(l_id, 1), 0) loop
    if l_exp[i] is not null and l_exp[i] <= v_asof then
      if not l_sus[i] then v_lapsed := v_lapsed + l_rem[i]; end if;
    else v_spend := v_spend + l_rem[i];
    end if;
  end loop;
  return query select greatest(0, v_spend - v_deficit)::numeric, v_lapsed::numeric, v_review;
end;
$$;

revoke all on function comp_day_replay(uuid, date) from public, anon;
grant execute on function comp_day_replay(uuid, date) to authenticated;

create or replace function recovery_request_blocker(p_request_id uuid)
returns text
language plpgsql stable security definer
set search_path = public
as $$
declare
  r recovery_credit_requests%rowtype;
  w recovery_windows%rowtype;
  v_credited numeric;
  v_expected numeric;
  v_balance numeric;
begin
  select * into r from recovery_credit_requests where id = p_request_id;
  if not found then return 'Recovery credit request not found.'; end if;
  if r.event_type not in ('window', 'window_top_up', 'window_reduction') then return null; end if;

  select * into w from recovery_windows where id = r.recovery_window_id;
  if not found then return 'The recovery window for this request no longer exists.'; end if;
  if w.status <> 'closed' then
    return 'This recovery window has not closed yet. A credit can only be approved for a closed window.';
  end if;
  if exists (select 1 from recovery_periods p where p.id = w.period_id and p.status = 'superseded') then
    return 'The working period for this request was re-derived after a correction; this request is stale.';
  end if;

  v_credited := recovery_window_credited_days(w.id);
  if r.event_type = 'window' then
    v_expected := w.entitlement_days;
  elsif r.event_type = 'window_top_up' then
    v_expected := w.entitlement_days - v_credited;
  else
    v_expected := v_credited - w.entitlement_days;
  end if;
  if r.proposed_days is distinct from v_expected or v_expected <= 0 then
    return 'The evidence for this window changed after the request was created, so its amount is out of date. It is being recalculated; try again shortly.';
  end if;
  if r.window_revision_no is distinct from w.revision_no then
    return 'The window was recalculated after this request was created. Wait for the request to be refreshed.';
  end if;

  if w.hr_verification_required and w.hr_verified_at is null then
    return 'HR must verify this window before it can be approved (reason: ' || array_to_string(w.review_flags, ', ') || ').';
  end if;

  if r.event_type = 'window_reduction' then
    select coalesce(sum(days), 0) into v_balance from comp_day_ledger where employee_id = r.employee_id;
    if v_balance - r.proposed_days < 0 and r.consumption_ack_at is null then
      return 'Part of this credit has already been used. HR must explicitly acknowledge the reduction before it is applied (it would otherwise leave a negative balance).';
    end if;
  end if;
  return null;
end;
$$;

commit;
