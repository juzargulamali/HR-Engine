-- Recovery: a cancelled redemption must settle a reduced credit ONCE (closeout item 1). Additive, idempotent, one transaction. Changes NO data row: nothing is posted, rewritten or backfilled.
-- THE DEFECT (20270123000400 comp_day_replay): when HR reduces a Recovery window whose day was already SPENT, the negative reversal of that earning found nothing left to reduce and became a
-- pool-wide deficit. Cancelling the redemption later put the redeemed day back on the original, now voided credit; the deficit survived, so the voided credit looked lapsed and the sweep
-- expired it again (reduced to zero: expiry debit 1 instead of 0, remaining 24 instead of 25; reduced to half: debit 1.5 instead of 0.5).
-- THE RULE (shared with packages/domain/src/compDayExpiry.ts replayCompDayLedger; the RLS test runs both on the same ledger rows):
--   * the shortfall of a reversal of a spent credit is a DEBT TIED TO THAT CREDIT (it stays voided), not a debt on the pool;
--   * a later positive reversal of the spend that consumed it first PAYS that debt (and refunds any later credit that absorbed part of it); only a surplus, if any, returns to the credit
--     with its original expiry; a voided award is never revived, the same quantity never expires twice, no expiry moves to another credit, outstanding debt is never erased (leave kept
--     active: the debt stays and the spendable figure keeps it);
--   * an untraceable debt (an overspend with no credit to blame) is still a pool debt; the credits it touches are SUSPECT and are excluded from lapsed_unswept so the sweep writes nothing
--     speculative for them (other employees and other credits are processed normally); review_needed counts unsettled linked debts and every ambiguous placement.
-- comp_day_replay keeps its signature, SECURITY INVOKER, stability, search_path and grants. Everything else of 20270123000400 (pick_lot, spendable, spendable_many, lapsed_unswept, decide) is unchanged.
-- ROLLBACK: supabase/manual-sql/led2_rollback.sql restores the 20270123000400 body; no ledger row is undone.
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

commit;
