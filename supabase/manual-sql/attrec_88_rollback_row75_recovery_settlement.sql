-- ROLLBACK (NOT ADVISED) for 20270123000700_recovery_reduction_cancellation_settlement.sql . One transaction, safe to run twice. Touches NO data row.
-- Restores the row 72 (20270123000400) body of comp_day_replay. Roll the web app / expiry route back FIRST or together: the TypeScript replay (packages/domain/src/compDayExpiry.ts) must
-- be the same version as this function.
-- UNSAFE-STATE GUARD: restoring the old body brings back the double deduction after a reduction followed by a cancellation. The script therefore COMPARES the old and the new
-- function for every employee INSIDE the transaction and ABORTS (nothing changes) if any employee's spendable, lapsed-unswept or review figure would change, unless the owner
-- deliberately runs `set attrec.accept_changed_figures = 'yes';` in the same session BEFORE running this file (a session setting; the file reads it inside its own transaction). It also aborts if the installed body is not the row 75 one (nothing to roll back) or if the row 72 helpers are missing.
-- Does NOT undo any ledger row posted while the fix was installed (an expiry row the sweep posted stays, correctly linked).
begin;

do $$
begin
  if to_regprocedure('public.comp_day_replay(uuid,date)') is null or to_regprocedure('public.comp_day_pick_lot(numeric[],date[],date[],uuid[],int,date)') is null then
    raise exception 'ABORT: the row 72 helpers (comp_day_replay / comp_day_pick_lot) are not installed; nothing to roll back to.';
  end if;
end $$;

create or replace function pg_temp.comp_day_replay_row72(p_employee_id uuid, p_as_of date default null)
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

do $$
declare
  v_changed int;
  v_row75 boolean := pg_get_functiondef('public.comp_day_replay(uuid,date)'::regprocedure) like '%d_open%';
begin
  if not v_row75 then
    raise notice 'comp_day_replay is already the row 72 body: nothing to do.';
    return;
  end if;
  select count(*) into v_changed
  from employees e
  cross join lateral public.comp_day_replay(e.id, null) n
  cross join lateral pg_temp.comp_day_replay_row72(e.id, null) o
  where n.spendable is distinct from o.spendable or n.lapsed_unswept is distinct from o.lapsed_unswept or n.review_needed is distinct from o.review_needed;
  if v_changed > 0 and coalesce(current_setting('attrec.accept_changed_figures', true), '') <> 'yes' then
    raise exception 'ABORT: % employee(s) would get a different Recovery figure (the old body re-creates the double deduction after a reduction plus cancellation). Nothing was changed. Review them with attrec_20f_verify_recovery_settlement_readonly.sql, or deliberately set attrec.accept_changed_figures = yes.', v_changed;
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

revoke all on function comp_day_replay(uuid, date) from public, anon;
grant execute on function comp_day_replay(uuid, date) to authenticated;
commit;
