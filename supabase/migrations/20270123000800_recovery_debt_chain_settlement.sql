-- Recovery: settle a debt CHAIN once, never revive a voided award, and refuse a reduction of a credit that was already swept (row 76). Additive, idempotent, one transaction. Changes NO data
-- row: nothing is posted, rewritten or backfilled. Forward correction of 20270123000700 (rows 69-75 are never edited; they may be installed).
-- DEFECT 1 (20270123000700 comp_day_replay, 20270123000400 before it): when a cancelled redemption's refund reached the credit that had ABSORBED a voided award's debt, the refund was
--   added to that credit's remaining days even when HR had itself reversed that credit. Order dependent: award A spent by R, A reduced to zero, B earned (covers A's debt), B reduced to zero,
--   R cancelled left 1 day on the voided B, so B (expiry 14 Jun 2027) looked lapsed: spendable 24 and a proposed expiry debit of 1 against B; cancelling R first and then reversing B gave 25 / 0.
--   RULE NOW: the refund is a work queue. Returned days pay the debt tied to the credit the spend consumed, then each payer of that debt; a payer that was itself voided settles ITS OWN debt
--   first (chain), and only a true surplus returns to a credit with that credit's original expiry. A credit reversed in full that still holds days is held for review (never swept).
-- DEFECT 2 (same functions): a reduction posts the voiding reversal and the re-issued remainder in ONE transaction (identical created_at); the tie was broken by credit-before-spend, so with the
--   leave still ACTIVE the re-issued half sat unspent (expired: balance 24) while a re-issue one millisecond later absorbed the debt (24.5). RULE NOW: at the same instant a re-issued credit
--   (same reference as a negative reversal of an earned row) is ordered AFTER that reversal, by linkage, so both give 24.5 and the consumed half never expires. Cancelling R still returns the
--   unused half, which expires once.
-- DEFECT 3 (recovery_request_blocker): a window reduction approved AFTER the credit's days were swept (expired) posted a second deduction of the same days. The blocker now refuses that
--   decision in the database (decide_leave_approval / decide_recovery_credit_request raise it atomically: no ledger row, request and approval untouched, request stays pending and
--   reviewable); get_recovery_request_blocker shows the same text to HR. Everything else of the blocker is the 20261108000000 definition verbatim.
-- comp_day_replay keeps signature, SECURITY INVOKER, stability, search_path and grants; recovery_request_blocker keeps SECURITY DEFINER, stable, search_path and its (internal) grants.
-- ROLLBACK: supabase/manual-sql/led3_rollback.sql restores the 20270123000700 comp_day_replay and the 20261108000000 blocker; it aborts if any employee's figures would change.
begin;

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
  l_id uuid[] := '{}'; l_rem numeric[] := '{}'; l_exp date[] := '{}'; l_txn date[] := '{}'; l_sus boolean[] := '{}'; l_siz numeric[] := '{}'; l_rvd numeric[] := '{}';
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
  q_lot int[];
  q_amt numeric[];
  qi int;
  v_q numeric;
  v_ql int;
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
             case when l.entry_type = 'earned' and l.reference_id is not null and exists (
                    select 1 from comp_day_ledger v
                    where v.employee_id = l.employee_id and v.entry_type = 'reversal' and v.days < 0 and v.reversal_of_id is not null and v.reversal_of_id <> l.id
                      and v.reference_id = l.reference_id and v.created_at = l.created_at) then 2
                  when l.entry_type = 'earned' or (l.entry_type = 'adjustment' and l.days > 0) then 0 else 1 end,
             l.txn_date, l.id::text
  loop
    if v_ev.et = 'earned' or (v_ev.et = 'adjustment' and v_ev.days > 0) then
      l_id := l_id || v_ev.id;
      l_rem := l_rem || v_ev.days;
      l_exp := l_exp || (case when v_ev.et = 'earned' then v_ev.expiry_date else null end);
      l_txn := l_txn || v_ev.txn_date;
      l_sus := l_sus || false; l_siz := l_siz || v_ev.days; l_rvd := l_rvd || 0::numeric;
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
          -- The consumed credit may have been voided after this spend. The returned days first PAY the debt tied to that credit, then refund each credit that absorbed part of it; a payer
          -- that was itself voided settles ITS OWN debt first, and so on down the chain (a work queue). Only a true surplus returns to a credit, with its original expiry.
          q_lot := array[a_lot[i]]; q_amt := array[v_take]; qi := 1;
          while qi <= array_length(q_lot, 1) loop
            v_ql := q_lot[qi]; v_q := q_amt[qi]; qi := qi + 1;
            for j in 1 .. coalesce(array_length(d_open, 1), 0) loop
              exit when v_q <= 0;
              continue when d_lot[j] <> v_ql;
              v_own := least(v_q, d_open[j]);
              d_open[j] := d_open[j] - v_own;
              v_q := v_q - v_own;
              for k in 1 .. coalesce(array_length(p_debt, 1), 0) loop
                exit when v_q <= 0;
                continue when p_debt[k] <> j;
                v_back := least(v_q, p_amt[k]);
                continue when v_back <= 0;
                p_amt[k] := p_amt[k] - v_back;
                v_q := v_q - v_back;
                q_lot := q_lot || p_lot[k]; q_amt := q_amt || v_back;
              end loop;
            end loop;
            l_rem[v_ql] := l_rem[v_ql] + v_q;
          end loop;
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
        if v_ev.et = 'reversal' then l_rvd[v_idx] := l_rvd[v_idx] + (-v_ev.days); end if;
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
  -- Belt and braces: an award HR has reversed in full can never hold days that expire. Should any remain, the credit is held for review, never swept.
  for i in 1 .. coalesce(array_length(l_id, 1), 0) loop
    if l_siz[i] > 0 and l_rvd[i] >= l_siz[i] and l_rem[i] > 0 then
      l_sus[i] := true;
      v_review := v_review + 1;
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
    -- A reduction reverses the window's earned days. If any of them were already swept (expired and deducted by the expiry job), reversing them now would deduct the same days a second time.
    -- There is no safe automatic reconciliation, so this decision is refused here (the request stays open for review; nothing is written).
    if exists (
      select 1
      from comp_day_ledger e
      join recovery_credit_requests q on e.reference_type = 'recovery_credit_request' and e.reference_id = q.id
      where q.recovery_window_id = r.recovery_window_id and e.entry_type = 'earned'
        and not exists (select 1 from comp_day_ledger v where v.reversal_of_id = e.id)
        and exists (select 1 from comp_day_ledger x where x.entry_type = 'expired' and x.reference_id = e.id)
    ) then
      return 'Part of this credit has already expired and was deducted from the Recovery balance. Reducing it now would deduct the same days a second time, so this reduction cannot be approved automatically. The request stays open; ask the system administrator to review the balance before it is decided.';
    end if;
    select coalesce(sum(days), 0) into v_balance from comp_day_ledger where employee_id = r.employee_id;
    if v_balance - r.proposed_days < 0 and r.consumption_ack_at is null then
      return 'Part of this credit has already been used. HR must explicitly acknowledge the reduction before it is applied (it would otherwise leave a negative balance).';
    end if;
  end if;
  return null;
end;
$$;

commit;
