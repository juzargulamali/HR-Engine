-- Leave balance confirmation (HR "Confirm leave balances"): record, facts, confirm. Additive, idempotent, one transaction. Changes NO existing row: no ledger row, request, approval, balance or credit is rewritten, and nothing is posted or backfilled by this file.
--
-- WHAT THIS ADDS
--   1. public.leave_balance_confirmations: one row per employee per leave kind ('annual' | 'recovery') per confirmation; a correction is a NEW row (kind 'correction', supersedes_id) and only the old row's status flips
--      current -> superseded (the single permitted update, enforced by a trigger). Exactly one 'current' row per (employee, leave kind). Never deleted. RLS: HR Admin of the employee's company with an ACTIVE session may read; nobody may write directly.
--   2. hr_leave_balance_facts(employee, date): READ-ONLY evidence for the form (ledger figures, deducted-for-future-leave, pending requests separately, Recovery credits, statuses, evidence token).
--   3. hr_confirm_leave_balances(...): ONE atomic, idempotent, locked operation. It posts ONLY the signed difference (HR figure minus ledger figure through the date) as ONE linked ledger row per kind
--      (leave_ledger 'adjustment', reference_type 'balance_confirmation'; comp_day_ledger per the Recovery rules below). An exact match (including 0/0) records the confirmation and posts nothing.
--      Existing opening balances and manual adjustments stay exactly as they are (evidence, never added again). Nothing is back-dated, deleted or rewritten.
--   4. comp_day_replay_lots(): the per-credit view of the SAME replay as comp_day_replay (row 76), used for the Recovery credit list and for reductions that must map onto exactly one credit.
--   5. Helpers (internal, no grants): lbc_assert_hr, lbc_facts, lbc_evidence_token, lbc_annual_future_deducted, lbc_annual_grants_after, lbc_recovery_expiry, lbc_conf_json, lbc_result_json.
-- ACCESS: SECURITY DEFINER, auth.uid() required, pay_session_active() (inactive-account protection), has_role('hr_admin', <employee's company>, <employee's country>): the same test ldr_assert_hr uses, plus the country so a country-scoped HR role only
--   reaches its own country. Same denial text for a missing, other-company or non-HR caller (no probing).
-- ANNUAL: figure_as_of_date = net Annual balance + days already DEDUCTED (decide_leave_approval posts the deduction at final approval, dated the request start) for APPROVED leave whose days fall after the date. The HR figure is compared with that
--   figure, so already-deducted future leave is never subtracted twice; pending (not yet deducted) requests are shown separately and not counted.
--   mode 'fresh_start' (no Annual rows, date = hire date, a genuine new starter) also grants the entitlement due on the joining date (computed by the web action with computeConfirmationBasis and bounded here); 'imported_balance' grants nothing on top.
-- RECOVERY: never auto-approves or credits worked days; no fresh 180 days; undated existing credits keep their undated rights. HR figure == shared spendable posts nothing. Above it: a dated breakdown that sums EXACTLY to the increase (expiry only from a
--   given expiry date or earned date + the existing window length) or acknowledge_unclassified (an UNDATED credit tagged source 'unclassified_confirmation', flagged for review). Below it: only when exactly one spendable credit can absorb it
--   (a linked negative reversal of that credit); otherwise refused and pointed at the existing Recovery credit reduction approval. After posting, the shared spendable figure must equal the HR figure or the whole operation rolls back.
-- CONCURRENCY: takes pg_advisory_xact_lock(hashtext('comp_day_ledger:'||employee)) (the #130 lock used by approval, cancellation and reviews) AND hashtext('leave_ledger:'||employee), re-derives the evidence token and refuses a stale one with SQLSTATE 40001.
--   Idempotency: p_idempotency_key replays the stored result; the same key with different content is refused.
-- AUDIT: audit_leave_balance_confirmations (write_audit_log, insert + status update) and the existing ledger triggers record actor, employee, before/after and reason.
-- DEPENDS ON rows 69-76 (20270123000100 .. 000800). ROLLBACK: supabase/manual-sql/lvauto_90_rollback.sql (refuses once any confirmation exists with a posted ledger row; never deletes a staff balance).
begin;

do $$
begin
  if to_regprocedure('public.pay_session_active()') is null or to_regprocedure('public.ldr_assert_hr(uuid)') is null
     or to_regprocedure('public.comp_day_replay(uuid,date)') is null or to_regprocedure('public.leave_expected_total_days(text,date,date,boolean,boolean)') is null
     or to_regprocedure('public.inactive_session_row_guard()') is null then
    raise exception 'Install 20270123000100 .. 20270123000800 (rows 69-76) first. Nothing was changed.';
  end if;
end $$;

-- 1. The record ---------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.leave_balance_confirmations (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references public.employees(id),
  company_id            uuid not null references public.companies(id),
  leave_kind            text not null check (leave_kind in ('annual', 'recovery')),
  kind                  text not null check (kind in ('confirmation', 'correction')),
  status                text not null default 'current' check (status in ('current', 'superseded')),
  outcome               text not null check (outcome in ('confirmed', 'needs_review')),
  supersedes_id         uuid references public.leave_balance_confirmations(id),
  confirmed_through     date not null,
  hr_figure             numeric(7,2) not null check (hr_figure >= 0),
  ledger_figure         numeric(7,2) not null,
  posted_delta          numeric(7,2) not null,
  resulting_balance     numeric(7,2) not null check (resulting_balance >= 0),
  future_deducted_days  numeric(7,2) not null default 0,
  pending_request_days  numeric(7,2) not null default 0,
  mode                  text check (mode in ('fresh_start', 'imported_balance')),
  entitlement_covered   numeric(7,2) check (entitlement_covered is null or entitlement_covered >= 0),
  grant_due             numeric(7,2) not null default 0 check (grant_due >= 0),
  basis                 jsonb not null default '{}'::jsonb,
  basis_missing_reason  text,
  breakdown             jsonb not null default '[]'::jsonb,
  unclassified_days     numeric(7,2) not null default 0 check (unclassified_days >= 0),
  reason                text check (reason is null or (length(btrim(reason)) > 0 and length(reason) <= 500)),
  boundary_at           timestamptz not null,
  evidence_token        text not null,
  request_hash          text not null,
  idempotency_key       text not null check (length(idempotency_key) between 1 and 200),
  created_by            uuid not null,
  created_at            timestamptz not null default now(),
  check ((kind = 'confirmation' and supersedes_id is null) or (kind = 'correction' and supersedes_id is not null)),
  check (leave_kind = 'annual' or (mode is null and entitlement_covered is null and grant_due = 0)),
  check (outcome = 'confirmed' or leave_kind = 'annual')
);
create unique index if not exists leave_balance_confirmations_one_current on public.leave_balance_confirmations (employee_id, leave_kind) where status = 'current';
create unique index if not exists leave_balance_confirmations_key on public.leave_balance_confirmations (idempotency_key, leave_kind);
create index if not exists leave_balance_confirmations_company on public.leave_balance_confirmations (company_id, leave_kind, status);
create index if not exists leave_balance_confirmations_employee on public.leave_balance_confirmations (employee_id, created_at);

alter table public.leave_balance_confirmations enable row level security;
revoke all on public.leave_balance_confirmations from public, anon, authenticated;
grant select on public.leave_balance_confirmations to authenticated;

drop policy if exists leave_balance_confirmations_select_hr on public.leave_balance_confirmations;
create policy leave_balance_confirmations_select_hr on public.leave_balance_confirmations for select
  using (public.has_role('hr_admin', company_id, (select e.country_code from public.employees e where e.id = employee_id)) and public.pay_session_active());
drop policy if exists leave_balance_confirmations_active_session on public.leave_balance_confirmations;
create policy leave_balance_confirmations_active_session on public.leave_balance_confirmations as restrictive for select using (public.pay_session_active());

drop trigger if exists inactive_session_guard on public.leave_balance_confirmations;
create trigger inactive_session_guard before insert or update or delete on public.leave_balance_confirmations
  for each row execute function public.inactive_session_row_guard();

-- Append-only: never deleted; the only update is status current -> superseded with every other column unchanged.
create or replace function public.leave_balance_confirmations_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A leave balance confirmation is a permanent record and cannot be deleted.' using errcode = '42501';
  end if;
  if old.status <> 'current' or new.status <> 'superseded' or (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'A leave balance confirmation cannot be changed. Record a correction instead.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.leave_balance_confirmations_immutable() from public, anon, authenticated;
drop trigger if exists leave_balance_confirmations_immutable on public.leave_balance_confirmations;
create trigger leave_balance_confirmations_immutable before update or delete on public.leave_balance_confirmations
  for each row execute function public.leave_balance_confirmations_immutable();

drop trigger if exists audit_leave_balance_confirmations on public.leave_balance_confirmations;
create trigger audit_leave_balance_confirmations after insert or update on public.leave_balance_confirmations
  for each row execute function public.write_audit_log();

-- 2. Helpers (no grants: only the SECURITY DEFINER RPCs below call them) -------------------------------------------------------------------------------------------------------
create or replace function public.lbc_assert_hr(p_company_id uuid, p_country text)
returns void
language plpgsql
stable
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.pay_session_active() or p_company_id is null or not public.has_role('hr_admin', p_company_id, p_country) then
    raise exception 'Only HR Admin of this employee''s company may confirm leave balances.' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.lbc_assert_hr(uuid, text) from public, anon, authenticated;

-- The Annual days already DEDUCTED (net of reversals) for APPROVED leave whose days fall after p_through. NULL = a request spans the date and cannot be apportioned (no active leave policy to recount the days).
create or replace function public.lbc_annual_future_deducted(p_employee_id uuid, p_through date)
returns numeric
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_country text;
  r record;
  v_net numeric;
  v_after numeric;
  v_total numeric := 0;
begin
  select country_code into v_country from public.employees where id = p_employee_id;
  for r in
    select lr.id, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end, lr.total_days
    from public.leave_requests lr
    where lr.employee_id = p_employee_id and lr.deleted_at is null and lr.status = 'approved' and lr.leave_type_code = 'annual' and lr.end_date > p_through
  loop
    select -(coalesce(sum(d.amount_days), 0) + coalesce(sum((select coalesce(sum(x.amount_days), 0) from public.leave_ledger x where x.reversal_of_id = d.id)), 0))
      into v_net
    from public.leave_ledger d
    where d.employee_id = p_employee_id and d.reference_type = 'leave_request' and d.reference_id = r.id and d.entry_type = 'deduction' and d.leave_type_code = 'annual';
    if v_net is null or v_net <= 0 then continue; end if;
    if r.start_date > p_through then
      v_total := v_total + v_net;
    else
      v_after := public.leave_expected_total_days(v_country, p_through + 1, r.end_date, false, r.half_day_end);
      if v_after is null then return null; end if;
      v_total := v_total + round(v_net * least(v_after, r.total_days) / r.total_days, 2);
    end if;
  end loop;
  return round(v_total, 2);
end;
$$;
revoke all on function public.lbc_annual_future_deducted(uuid, date) from public, anon, authenticated;

-- Annual grants posted AFTER a confirmation's boundary: the same definition as the accrual job's classifyLedgerRows (accrual, carryover, termination_settlement adjustments, and reversals of those), net.
create or replace function public.lbc_annual_grants_after(p_employee_id uuid, p_boundary timestamptz)
returns numeric
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(sum(l.amount_days), 0)::numeric
  from public.leave_ledger l
  where l.employee_id = p_employee_id and l.leave_type_code = 'annual' and l.created_at > p_boundary
    and (l.entry_type in ('accrual', 'carryover')
         or (l.entry_type = 'adjustment' and l.reference_type = 'termination_settlement')
         or (l.entry_type = 'reversal' and exists (select 1 from public.leave_ledger o where o.id = l.reversal_of_id
               and (o.entry_type in ('accrual', 'carryover') or (o.entry_type = 'adjustment' and o.reference_type = 'termination_settlement')))));
$$;
revoke all on function public.lbc_annual_grants_after(uuid, timestamptz) from public, anon, authenticated;

-- The existing Recovery window length for a credit earned on p_earned: the employee's own period rules snapshot, else the active overtime_rules policy, else the platform default 180 that decide_leave_approval and
-- recovery_post_window_ledger already use. Returns {days, source}.
create or replace function public.lbc_recovery_expiry(p_employee_id uuid, p_earned date)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_days int;
  v_country text;
begin
  select (p.rules ->> 'expiry_days')::int into v_days
  from public.recovery_periods p
  where p.employee_id = p_employee_id and p.status <> 'superseded' and p.started_at::date <= p_earned and p.rules ? 'expiry_days'
  order by p.started_at desc limit 1;
  if v_days is not null and v_days > 0 then return jsonb_build_object('days', v_days, 'source', 'recovery_period_rules'); end if;
  select country_code into v_country from public.employees where id = p_employee_id;
  select (pv.payload -> 'rules' ->> 'expiry_days')::int into v_days
  from public.policy_versions pv
  where pv.country_code = v_country and pv.policy_type = 'overtime_rules' and pv.status = 'active' and pv.effective_from <= p_earned and (pv.effective_to is null or pv.effective_to >= p_earned)
    and pv.payload -> 'rules' ? 'expiry_days'
  order by pv.version_no desc limit 1;
  if v_days is not null and v_days > 0 then return jsonb_build_object('days', v_days, 'source', 'overtime_rules_policy'); end if;
  return jsonb_build_object('days', 180, 'source', 'platform_default_180');
end;
$$;
revoke all on function public.lbc_recovery_expiry(uuid, date) from public, anon, authenticated;

-- The per-credit view of the SAME replay as comp_day_replay (row 76). One row per credit; lot_lapsed = expiry on or before the as-of date; lot_suspect = held for review (never swept).
create or replace function comp_day_replay_lots(p_employee_id uuid, p_as_of date default null)
returns table (lot_id uuid, lot_remaining numeric, lot_expiry date, lot_txn date, lot_source text, lot_suspect boolean, lot_lapsed boolean)
language plpgsql
stable
set search_path = public
as $$
declare
  v_cc text;
  v_tz text;
  v_asof date;
  l_id uuid[] := '{}'; l_rem numeric[] := '{}'; l_exp date[] := '{}'; l_txn date[] := '{}'; l_sus boolean[] := '{}'; l_siz numeric[] := '{}'; l_rvd numeric[] := '{}'; l_src text[] := '{}';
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
    select l.id, l.entry_type::text as et, l.days, l.txn_date, l.expiry_date, l.source as src, l.reference_id, l.reversal_of_id, (l.created_at at time zone v_tz)::date as ev_date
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
      l_sus := l_sus || false; l_siz := l_siz || v_ev.days; l_rvd := l_rvd || 0::numeric; l_src := l_src || v_ev.src;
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
    return query select l_id[i], l_rem[i], l_exp[i], l_txn[i], l_src[i], l_sus[i], (l_exp[i] is not null and l_exp[i] <= v_asof);
  end loop;
end;
$$;
revoke all on function comp_day_replay_lots(uuid, date) from public, anon, authenticated;

create or replace function public.lbc_conf_json(c public.leave_balance_confirmations)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object('id', c.id, 'kind', c.kind, 'status', c.status, 'outcome', c.outcome, 'supersedes_id', c.supersedes_id, 'confirmed_through', c.confirmed_through, 'hr_figure', c.hr_figure,
    'posted_delta', c.posted_delta, 'resulting_balance', c.resulting_balance, 'entitlement_covered', c.entitlement_covered, 'mode', c.mode, 'grant_due', c.grant_due,
    'basis_missing_reason', c.basis_missing_reason, 'unclassified_days', c.unclassified_days, 'boundary_at', c.boundary_at, 'created_at', c.created_at,
    'created_by_name', (select coalesce(nullif(btrim(p.full_name), ''), 'HR Admin') from public.profiles p where p.id = c.created_by), 'reason', c.reason);
$$;
revoke all on function public.lbc_conf_json(public.leave_balance_confirmations) from public, anon, authenticated;

-- The evidence token: everything a confirmation relies on. Changes when ANY of it changes (a new ledger row of either kind, a new/decided/cancelled leave request, a new confirmation, the spendable figure, the local date).
create or replace function public.lbc_evidence_token(p_employee_id uuid)
returns text
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_today date;
begin
  select * into e from public.employees where id = p_employee_id;
  if e.id is null then return null; end if;
  v_today := (now() at time zone public.country_timezone(e.country_code))::date;
  return md5(concat_ws('|', 'lbc1', e.id::text, e.hire_date::text, e.country_code, e.employment_status::text, (e.deleted_at is null)::text, v_today::text,
    (select concat(count(*), ':', coalesce(sum(l.amount_days), 0), ':', coalesce(extract(epoch from max(l.created_at))::text, ''), ':', coalesce(max(l.id::text), '')) from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual'),
    (select concat(count(*), ':', coalesce(sum(c.days), 0), ':', coalesce(extract(epoch from max(c.created_at))::text, ''), ':', coalesce(max(c.id::text), '')) from public.comp_day_ledger c where c.employee_id = e.id),
    (select count(*)::text from public.leave_ledger l where l.employee_id = e.id and l.entry_type in ('deduction', 'reversal')),
    (select coalesce(string_agg(r.id::text || ':' || r.total_days::text || ':' || r.status::text || ':' || r.leave_type_code || ':' || r.start_date::text || ':' || r.end_date::text, ',' order by r.id), '')
       from public.leave_requests r where r.employee_id = e.id and r.deleted_at is null and r.status in ('submitted', 'pending_approval', 'approved')),
    (select coalesce(string_agg(c.id::text || ':' || c.status, ',' order by c.id), '') from public.leave_balance_confirmations c where c.employee_id = e.id),
    coalesce(public.comp_day_spendable(e.id)::text, 'unreadable')));
end;
$$;
revoke all on function public.lbc_evidence_token(uuid) from public, anon, authenticated;

-- The facts (no authorisation: callers authorise). p_through NULL = employee-local today, or the hire date for a genuine fresh starter.
create or replace function public.lbc_facts(p_employee_id uuid, p_through date)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_company text;
  v_today date;
  v_through date;
  v_fresh_candidate boolean;
  v_has_hist boolean;
  v_has_open boolean;
  v_has_untag boolean;
  v_orphan boolean;
  v_net numeric;
  v_future numeric;
  v_pending numeric;
  v_a_recon boolean := true;
  v_a_note text;
  v_a_reasons text[] := '{}';
  v_a_cur public.leave_balance_confirmations%rowtype;
  v_a_status text;
  v_r_cur public.leave_balance_confirmations%rowtype;
  v_r_status text;
  v_r_reasons text[] := '{}';
  v_r_recon boolean := true;
  v_r_note text;
  v_spend numeric;
  v_review int := 0;
  v_unclass numeric := 0;
  v_undated numeric := 0;
  v_lapsing numeric := 0;
  v_credits jsonb;
  v_a_hist jsonb;
  v_r_hist jsonb;
  v_comp_rows int;
  v_next_a text;
  v_next_r text;
begin
  select * into e from public.employees where id = p_employee_id and deleted_at is null;
  if e.id is null then return null; end if;
  select legal_name into v_company from public.companies where id = e.company_id;
  v_today := (now() at time zone public.country_timezone(e.country_code))::date;

  select not exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual')
         and not exists (select 1 from public.leave_requests r where r.employee_id = e.id and r.deleted_at is null and r.leave_type_code = 'annual')
         and e.created_at <= ((e.hire_date::timestamp at time zone 'UTC') + interval '2 days' - interval '1 millisecond')
    into v_fresh_candidate;
  v_through := coalesce(p_through, case when v_fresh_candidate and e.hire_date <= v_today then e.hire_date else v_today end);

  select exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and coalesce(l.reference_type, '') <> 'balance_confirmation'),
         exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.reference_type = 'opening_balance'),
         exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.entry_type = 'adjustment'
                   and l.reference_type is distinct from 'opening_balance' and l.reference_type is distinct from 'balance_confirmation' and l.reference_type is distinct from 'termination_settlement'),
         exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.entry_type = 'reversal' and l.reversal_of_id is null),
         (select coalesce(sum(l.amount_days), 0) from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual')
    into v_has_hist, v_has_open, v_has_untag, v_orphan, v_net;
  v_future := public.lbc_annual_future_deducted(e.id, v_through);
  select coalesce(sum(r.total_days), 0) into v_pending from public.leave_requests r
    where r.employee_id = e.id and r.deleted_at is null and r.leave_type_code = 'annual' and r.status in ('submitted', 'pending_approval');

  -- reconstructable: a past date only when nothing was posted after it (other than the confirmation's own rows) and any leave spanning it can be recounted
  if v_through > v_today then
    v_a_recon := false; v_a_note := 'The confirmation date cannot be in the future.';
  elsif v_through < e.hire_date then
    v_a_recon := false; v_a_note := 'The confirmation date cannot be before the hire date: nothing accrues before employment.';
  elsif v_through < v_today and exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and coalesce(l.reference_type, '') <> 'balance_confirmation'
                                          and (l.created_at at time zone public.country_timezone(e.country_code))::date > v_through) then
    v_a_recon := false; v_a_note := 'Annual Leave was recorded after that date, so the balance on that day cannot be rebuilt reliably. Confirm the figure the person has today instead.';
  elsif v_future is null then
    v_a_recon := false; v_a_note := 'An approved leave request spans that date and its days after it cannot be counted from the active leave policy. Choose a date outside that leave, or confirm after it ends.';
  end if;

  select * into v_a_cur from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'annual' and status = 'current';
  if e.hire_date > v_today then
    v_a_reasons := v_a_reasons || ('Starts on ' || e.hire_date::text || '. Nothing can be confirmed before the start date.');
  end if;
  if v_a_cur.id is null then
    v_a_status := 'pending';
    if v_has_open then v_a_reasons := v_a_reasons || 'An opening balance is recorded. It is remaining days, not granted-to-date, so automatic accrual is held until the days remaining are confirmed.'::text; end if;
    if v_has_untag then v_a_reasons := v_a_reasons || 'A manual adjustment is recorded without a known source. Automatic accrual is held until the days remaining are confirmed.'::text; end if;
    if v_orphan then v_a_reasons := v_a_reasons || 'A reversal is recorded without the entry it reverses. Review it before confirming.'::text; end if;
    if v_has_hist and not v_has_open and not v_has_untag and not v_orphan then v_a_reasons := v_a_reasons || 'Leave rows exist but no confirmed baseline. Automatic accrual is held until the days remaining are confirmed.'::text; end if;
    if not v_has_hist and not v_fresh_candidate then v_a_reasons := v_a_reasons || 'No grant history is recorded for this employee. Confirm the days remaining so automatic accrual can start.'::text; end if;
    if cardinality(v_a_reasons) = 0 then v_a_reasons := array['No balance confirmation is recorded yet.']; end if;
  elsif v_a_cur.outcome = 'needs_review' then
    v_a_status := 'needs_review';
    v_a_reasons := array[coalesce(v_a_cur.basis_missing_reason, 'The entitlement basis could not be determined. Review it before accrual can start.')];
  elsif v_orphan then
    v_a_status := 'needs_review';
    v_a_reasons := array['A reversal is recorded without the entry it reverses. Review it with HR before accrual continues.'];
  else
    v_a_status := 'confirmed';
  end if;

  -- Recovery
  v_spend := public.comp_day_spendable(e.id, v_through);
  select r.review_needed into v_review from public.comp_day_replay(e.id, v_through) r;
  select count(*) into v_comp_rows from public.comp_day_ledger c where c.employee_id = e.id;
  select coalesce(jsonb_agg(jsonb_build_object('id', x.lot_id, 'remaining', x.lot_remaining, 'earned_date', x.lot_txn, 'expiry_date', x.lot_expiry, 'undated', x.lot_expiry is null,
           'unclassified', x.lot_source = 'unclassified_confirmation', 'will_expire_at_next_run', x.lot_lapsed and not x.lot_suspect, 'source', x.lot_source) order by coalesce(x.lot_expiry, date '9999-12-31'), x.lot_txn, x.lot_id), '[]'::jsonb),
         coalesce(sum(x.lot_remaining) filter (where x.lot_source = 'unclassified_confirmation'), 0),
         coalesce(sum(x.lot_remaining) filter (where x.lot_expiry is null), 0),
         coalesce(sum(x.lot_remaining) filter (where x.lot_lapsed and not x.lot_suspect), 0)
    into v_credits, v_unclass, v_undated, v_lapsing
  from public.comp_day_replay_lots(e.id, v_through) x where x.lot_remaining > 0;

  if v_through > v_today then
    v_r_recon := false; v_r_note := 'The confirmation date cannot be in the future.';
  elsif v_through < e.hire_date then
    v_r_recon := false; v_r_note := 'The confirmation date cannot be before the hire date: nothing accrues before employment.';
  elsif v_through < v_today and exists (select 1 from public.comp_day_ledger c where c.employee_id = e.id and coalesce(c.reference_type, '') <> 'balance_confirmation'
                                          and (c.created_at at time zone public.country_timezone(e.country_code))::date > v_through) then
    v_r_recon := false; v_r_note := 'Recovery Leave was recorded after that date, so the balance on that day cannot be rebuilt reliably. Confirm the figure the person has today instead.';
  end if;

  select * into v_r_cur from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'recovery' and status = 'current';
  if v_r_cur.id is null then
    v_r_status := 'pending';
    v_r_reasons := array['No Recovery Leave confirmation is recorded yet.'];
  elsif v_unclass > 0 then
    v_r_status := 'needs_review';
    v_r_reasons := array[trim_scale(v_unclass)::text || ' Recovery day(s) have no earned or expiry date yet. They are kept without an expiry until HR supplies the dates.'];
  elsif coalesce(v_review, 0) > 0 then
    v_r_status := 'needs_review';
    v_r_reasons := array['The Recovery Leave history has ' || v_review::text || ' item(s) that need HR review.'];
  else
    v_r_status := 'confirmed';
  end if;
  if v_r_cur.id is null and coalesce(v_review, 0) > 0 then
    v_r_reasons := v_r_reasons || ('The Recovery Leave history has ' || v_review::text || ' item(s) that need HR review before a figure can be confirmed.');
  end if;

  select coalesce(jsonb_agg(public.lbc_conf_json(c) order by c.created_at desc, c.id), '[]'::jsonb) into v_a_hist from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'annual';
  select coalesce(jsonb_agg(public.lbc_conf_json(c) order by c.created_at desc, c.id), '[]'::jsonb) into v_r_hist from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'recovery';

  v_next_a := case v_a_status
    when 'confirmed' then 'Each monthly run adds only the entitlement earned after ' || v_a_cur.confirmed_through::text || ' that is not already covered. It never tops up to a lifetime total.'
    when 'needs_review' then 'Automatic accrual is held for this employee until the review above is resolved.'
    else 'Automatic accrual does not post for this employee until the days remaining are confirmed.' end;
  v_next_r := case when v_r_status = 'confirmed' then 'Recovery days are never added by a job. A daily run only expires dated credits whose expiry has passed. Undated days never expire.'
    when v_r_status = 'needs_review' then 'Recovery days are never added by a job. Days without a date keep their rights and never expire until HR supplies the dates.'
    else 'Recovery days are never added by a job. Confirming a figure does not approve or credit any worked day.' end;

  return jsonb_build_object(
    'employee', jsonb_build_object('id', e.id, 'full_name', btrim(e.first_name || ' ' || e.last_name), 'company_id', e.company_id, 'company_name', v_company, 'hire_date', e.hire_date,
                  'country_code', e.country_code, 'employment_status', e.employment_status, 'local_today', v_today),
    'confirmed_through', v_through,
    'evidence_token', public.lbc_evidence_token(e.id),
    'annual', jsonb_build_object('status', v_a_status, 'reasons', to_jsonb(v_a_reasons), 'ledger_net', v_net, 'future_deducted_days', v_future,
        'figure_as_of_date', case when v_future is null then null else round(v_net + v_future, 2) end, 'pending_request_days', v_pending,
        'has_ledger_history', v_has_hist, 'has_opening_balance', v_has_open, 'has_untagged_adjustment', v_has_untag, 'has_orphan_reversal', v_orphan,
        'reconstructable', v_a_recon, 'reconstruct_note', v_a_note,
        'fresh_start_allowed', (v_fresh_candidate and v_through = e.hire_date and e.hire_date <= v_today and not v_has_hist),
        'current', case when v_a_cur.id is null then null else public.lbc_conf_json(v_a_cur) end, 'history', v_a_hist),
    'recovery', jsonb_build_object('status', v_r_status, 'reasons', to_jsonb(v_r_reasons), 'spendable', v_spend, 'unclassified_days', v_unclass, 'undated_days', v_undated,
        'lapsing_days', v_lapsing, 'review_needed', coalesce(v_review, 0), 'has_ledger_history', v_comp_rows > 0, 'credits', v_credits,
        'reconstructable', v_r_recon, 'reconstruct_note', v_r_note,
        'current', case when v_r_cur.id is null then null else public.lbc_conf_json(v_r_cur) end, 'history', v_r_hist),
    'automation_next', jsonb_build_object('annual', v_next_a, 'recovery', v_next_r));
end;
$$;
revoke all on function public.lbc_facts(uuid, date) from public, anon, authenticated;

create or replace function public.lbc_result_json(p_key text, p_replayed boolean)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  a public.leave_balance_confirmations%rowtype;
  r public.leave_balance_confirmations%rowtype;
  v_through date;
  v_ids uuid[];
  v_main uuid;
begin
  select * into a from public.leave_balance_confirmations where idempotency_key = p_key and leave_kind = 'annual';
  select * into r from public.leave_balance_confirmations where idempotency_key = p_key and leave_kind = 'recovery';
  v_through := coalesce(a.confirmed_through, r.confirmed_through);
  return jsonb_build_object('replayed', p_replayed, 'confirmed_through', v_through,
    'annual', case when a.id is null then null else (
        select jsonb_build_object('confirmation_id', a.id, 'kind', a.kind, 'posted_delta', a.posted_delta, 'resulting_balance', a.resulting_balance,
                 'ledger_entry_id', (select l.id from public.leave_ledger l where l.reference_type = 'balance_confirmation' and l.reference_id = a.id order by (l.entry_type = 'adjustment') desc, l.created_at, l.id limit 1),
                 'ledger_entry_ids', coalesce((select jsonb_agg(l.id order by l.created_at, l.id) from public.leave_ledger l where l.reference_type = 'balance_confirmation' and l.reference_id = a.id), '[]'::jsonb),
                 'status', a.outcome, 'grant_due', a.grant_due)) end,
    'recovery', case when r.id is null then null else (
        select jsonb_build_object('confirmation_id', r.id, 'kind', r.kind, 'posted_delta', r.posted_delta, 'resulting_balance', r.resulting_balance,
                 'ledger_entry_id', (select c.id from public.comp_day_ledger c where c.reference_type = 'balance_confirmation' and c.reference_id = r.id order by c.created_at, c.id limit 1),
                 'ledger_entry_ids', coalesce((select jsonb_agg(c.id order by c.created_at, c.id) from public.comp_day_ledger c where c.reference_type = 'balance_confirmation' and c.reference_id = r.id), '[]'::jsonb),
                 'status', r.outcome, 'unclassified_days', r.unclassified_days)) end);
end;
$$;
revoke all on function public.lbc_result_json(text, boolean) from public, anon, authenticated;

-- 3. READ-ONLY facts for the form -----------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.hr_leave_balance_facts(p_employee_id uuid, p_confirmed_through date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid;
  v_country text;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin of this employee''s company may confirm leave balances.' using errcode = '42501';
  end if;
  select e.company_id, e.country_code into v_company, v_country from public.employees e where e.id = p_employee_id and e.deleted_at is null;
  perform public.lbc_assert_hr(v_company, v_country);
  return public.lbc_facts(p_employee_id, p_confirmed_through);
end;
$$;
revoke all on function public.hr_leave_balance_facts(uuid, date) from public, anon;
grant execute on function public.hr_leave_balance_facts(uuid, date) to authenticated;

-- 4. The confirmation ---------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.hr_confirm_leave_balances(
  p_employee_id uuid, p_confirmed_through date, p_annual jsonb, p_recovery jsonb, p_reason text, p_evidence_token text, p_idempotency_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_hash text;
  v_facts jsonb;
  v_today date;
  v_a jsonb;
  v_r jsonb;
  v_fa jsonb;
  v_fr jsonb;
  v_cur public.leave_balance_confirmations%rowtype;
  v_new_id uuid;
  v_need_reason boolean := false;
  v_boundary timestamptz;
  -- annual
  v_a_fig numeric; v_a_mode text; v_a_cov numeric; v_a_grant numeric; v_a_basis jsonb; v_a_missing text;
  v_a_ledger numeric; v_a_adj numeric; v_a_result numeric; v_a_net numeric; v_a_future numeric; v_a_pending numeric; v_a_kind text; v_a_outcome text;
  v_a_years numeric;
  -- recovery
  v_r_fig numeric; v_r_spend numeric; v_r_delta numeric; v_r_ack boolean; v_r_break jsonb; v_r_sum numeric := 0; v_r_unclass numeric := 0; v_r_kind text; v_r_review int;
  v_item jsonb; v_idx int := 0; v_days numeric; v_earned date; v_expiry date; v_exp jsonb; v_pieces jsonb := '[]'::jsonb;
  v_lot record; v_lots_ok int; v_lot_id uuid; v_after numeric;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin of this employee''s company may confirm leave balances.' using errcode = '42501';
  end if;
  select * into e from public.employees where id = p_employee_id and deleted_at is null;
  perform public.lbc_assert_hr(e.company_id, e.country_code);

  if v_key = '' or length(v_key) > 200 then raise exception 'A request reference is required.'; end if;
  if p_confirmed_through is null then raise exception 'Choose the date the figures are confirmed through.'; end if;
  if p_annual is null and p_recovery is null then raise exception 'Enter at least one figure: Annual days, Recovery days, or both. A blank figure stays unconfirmed.'; end if;
  if p_annual is not null and jsonb_typeof(p_annual) <> 'object' then raise exception 'The Annual figure is not valid.'; end if;
  if p_recovery is not null and jsonb_typeof(p_recovery) <> 'object' then raise exception 'The Recovery figure is not valid.'; end if;
  if length(v_reason) > 500 then raise exception 'The reason must be 500 characters or fewer.'; end if;
  if e.employment_status <> 'active' then raise exception 'Only an active employee can have balances confirmed.'; end if;

  -- The same two locks every ledger writer takes (approval, cancellation, review, accrual and expiry batches), in a fixed order.
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));

  v_hash := md5(jsonb_build_object('employee', e.id, 'through', p_confirmed_through, 'annual', p_annual, 'recovery', p_recovery, 'reason', v_reason)::text);
  if exists (select 1 from public.leave_balance_confirmations c where c.idempotency_key = v_key) then
    if exists (select 1 from public.leave_balance_confirmations c where c.idempotency_key = v_key and (c.request_hash <> v_hash or c.employee_id <> e.id)) then
      raise exception 'This request reference was already used for a different confirmation. Reload the page and confirm again.' using errcode = '22023';
    end if;
    return public.lbc_result_json(v_key, true);
  end if;

  if p_evidence_token is null or btrim(p_evidence_token) = '' then
    raise exception 'Reload this form before confirming: the evidence reference is missing.' using errcode = '40001';
  end if;
  if p_evidence_token is distinct from public.lbc_evidence_token(e.id) then
    raise exception 'The balances changed since you opened this. Reload and confirm again.' using errcode = '40001';
  end if;

  v_today := (now() at time zone public.country_timezone(e.country_code))::date;
  if p_confirmed_through > v_today then raise exception 'The confirmation date cannot be in the future.'; end if;
  if p_confirmed_through < e.hire_date then raise exception 'The confirmation date cannot be before the hire date: nothing accrues before employment.'; end if;

  v_facts := public.lbc_facts(e.id, p_confirmed_through);
  v_fa := v_facts -> 'annual';
  v_fr := v_facts -> 'recovery';
  v_boundary := clock_timestamp();

  -- ============================== ANNUAL ==============================
  if p_annual is not null then
    if jsonb_typeof(p_annual -> 'figure') is distinct from 'number' then raise exception 'Enter the Annual days remaining as a number (0 is a valid figure).'; end if;
    v_a_fig := round((p_annual ->> 'figure')::numeric, 2);
    if v_a_fig < 0 or v_a_fig > 400 then raise exception 'The Annual days remaining must be between 0 and 400.'; end if;
    v_a_mode := p_annual ->> 'mode';
    if v_a_mode is null or v_a_mode not in ('fresh_start', 'imported_balance') then raise exception 'Choose fresh start or imported balance for Annual Leave.'; end if;
    v_a_cov := case when jsonb_typeof(p_annual -> 'entitlement_covered') = 'number' then round((p_annual ->> 'entitlement_covered')::numeric, 2) else null end;
    v_a_grant := case when jsonb_typeof(p_annual -> 'grant_due') = 'number' then round((p_annual ->> 'grant_due')::numeric, 2) else 0 end;
    v_a_basis := case when jsonb_typeof(p_annual -> 'basis') = 'object' then p_annual -> 'basis' else '{}'::jsonb end;
    v_a_missing := nullif(btrim(coalesce(p_annual ->> 'basis_missing_reason', '')), '');
    if v_a_cov is null and v_a_missing is null then raise exception 'The entitlement basis (or the reason it could not be determined) is required for Annual Leave.'; end if;
    if v_a_grant < 0 then raise exception 'The grant due cannot be negative.'; end if;
    if v_a_cov is not null then
      v_a_years := greatest(0, floor((p_confirmed_through - e.hire_date) / 365.25));
      if v_a_cov < 0 or v_a_cov > 45 * (v_a_years + 1) then raise exception 'The entitlement covered (%) is outside what the policy can produce for this service.', v_a_cov; end if;
      if v_a_grant > v_a_cov then raise exception 'The grant due cannot exceed the entitlement covered.'; end if;
    end if;
    if v_a_grant > 0 and (v_a_mode <> 'fresh_start' or v_a_cov is null) then raise exception 'Only a fresh start with a computed entitlement can grant days on the joining date.'; end if;
    if v_a_mode = 'fresh_start' and not coalesce((v_fa ->> 'fresh_start_allowed')::boolean, false) then
      raise exception 'A fresh start is only for a new starter with no Annual Leave rows, confirmed on the joining date. Confirm the figure the person actually has instead.';
    end if;
    if not coalesce((v_fa ->> 'reconstructable')::boolean, false) then raise exception '%', coalesce(v_fa ->> 'reconstruct_note', 'That date cannot be reconstructed reliably.'); end if;

    v_a_net := (v_fa ->> 'ledger_net')::numeric;
    v_a_future := (v_fa ->> 'future_deducted_days')::numeric;
    v_a_pending := (v_fa ->> 'pending_request_days')::numeric;
    v_a_ledger := (v_fa ->> 'figure_as_of_date')::numeric;
    if v_a_mode = 'fresh_start' then
      v_a_adj := v_a_fig;                                  -- a fresh start's ledger figure is 0 (no rows); the figure is extra days carried in, on top of the joining-date grant
      v_a_result := round(v_a_fig + v_a_grant, 2);
    else
      v_a_adj := round(v_a_fig - v_a_ledger, 2);           -- the HR figure includes any grant through the date: only the difference is posted
      v_a_result := round(v_a_net + v_a_adj, 2);
    end if;
    if v_a_result < 0 then
      raise exception 'The Annual figure is lower than the days already deducted for approved leave after this date (%). Already deducted leave is never subtracted twice. Check the figure or the approved leave.', v_a_future;
    end if;
    select * into v_cur from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'annual' and status = 'current';
    if v_cur.id is not null and v_a_mode = 'fresh_start' then raise exception 'A correction confirms the figure the person has; a fresh start cannot be repeated.'; end if;
    if v_cur.id is not null or ((v_a_adj <> 0 or v_a_grant > 0) and coalesce((v_fa ->> 'has_ledger_history')::boolean, false)) then v_need_reason := true; end if;
  end if;

  -- ============================== RECOVERY (checks) ==============================
  if p_recovery is not null then
    if jsonb_typeof(p_recovery -> 'figure') is distinct from 'number' then raise exception 'Enter the Recovery days remaining as a number (0 is a valid figure).'; end if;
    v_r_fig := round((p_recovery ->> 'figure')::numeric, 2);
    if v_r_fig < 0 or v_r_fig > 400 then raise exception 'The Recovery days remaining must be between 0 and 400.'; end if;
    if not coalesce((v_fr ->> 'reconstructable')::boolean, false) then raise exception '%', coalesce(v_fr ->> 'reconstruct_note', 'That date cannot be reconstructed reliably.'); end if;
    v_r_review := coalesce((v_fr ->> 'review_needed')::int, 0);
    if v_r_review > 0 then raise exception 'The Recovery Leave history has % item(s) that need HR review first. Resolve them before confirming a figure.', v_r_review; end if;
    v_r_spend := (v_fr ->> 'spendable')::numeric;
    if v_r_spend is null then raise exception 'The Recovery Leave balance could not be read. Nothing was saved.'; end if;
    v_r_delta := round(v_r_fig - v_r_spend, 2);
    v_r_ack := coalesce((p_recovery ->> 'acknowledge_unclassified')::boolean, false);
    v_r_break := case when jsonb_typeof(p_recovery -> 'breakdown') = 'array' then p_recovery -> 'breakdown' else '[]'::jsonb end;
    select * into v_cur from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'recovery' and status = 'current';
    if v_cur.id is not null or (v_r_delta <> 0 and coalesce((v_fr ->> 'has_ledger_history')::boolean, false)) then v_need_reason := true; end if;
    if v_r_delta > 0 then
      if jsonb_array_length(v_r_break) = 0 and not v_r_ack then
        raise exception 'The Recovery figure is % higher than the shared balance. Enter the earned or expiry date of each part (the parts must add up to %), or acknowledge that the days have no dates yet.', v_r_delta, v_r_delta;
      end if;
      if jsonb_array_length(v_r_break) > 0 and v_r_ack then raise exception 'Either enter the dates of the extra days or acknowledge they are unclassified, not both.'; end if;
      if jsonb_array_length(v_r_break) > 0 then
        for v_item in select x from jsonb_array_elements(v_r_break) x loop
          v_idx := v_idx + 1;
          if jsonb_typeof(v_item -> 'days') is distinct from 'number' or (v_item ->> 'days')::numeric <= 0 then raise exception 'Part % of the Recovery breakdown needs a number of days above 0.', v_idx; end if;
          v_days := round((v_item ->> 'days')::numeric, 2);
          v_earned := nullif(v_item ->> 'earned_date', '')::date;
          v_expiry := nullif(v_item ->> 'expiry_date', '')::date;
          if v_earned is null and v_expiry is null then raise exception 'Part % of the Recovery breakdown needs an earned date or an expiry date.', v_idx; end if;
          if v_earned is not null and (v_earned < e.hire_date or v_earned > p_confirmed_through) then raise exception 'Part % has an earned date outside the hire date and the confirmation date.', v_idx; end if;
          if v_expiry is null then
            v_exp := public.lbc_recovery_expiry(e.id, v_earned);
            v_expiry := v_earned + (v_exp ->> 'days')::int;
          else
            v_exp := jsonb_build_object('days', null, 'source', 'given_expiry_date');
          end if;
          if v_expiry <= p_confirmed_through then raise exception 'Part % has already expired on % (it would not be spendable). Leave expired days out of the figure.', v_idx, v_expiry; end if;
          v_r_sum := v_r_sum + v_days;
          v_pieces := v_pieces || jsonb_build_object('days', v_days, 'earned_date', v_earned, 'expiry_date', v_expiry, 'expiry_source', v_exp ->> 'source', 'note', nullif(btrim(coalesce(v_item ->> 'note', '')), ''));
        end loop;
        if round(v_r_sum, 2) <> v_r_delta then raise exception 'The Recovery breakdown adds up to % but the increase is %. They must match exactly.', round(v_r_sum, 2), v_r_delta; end if;
      else
        v_r_unclass := v_r_delta;
      end if;
    elsif v_r_delta < 0 then
      select count(*), min(x.lot_id::text) into v_lots_ok, v_lot_id
      from public.comp_day_replay_lots(e.id, p_confirmed_through) x
      where x.lot_remaining > 0 and not x.lot_lapsed and not x.lot_suspect;
      -- exactly one spendable credit may hold days, and it must hold at least the reduction
      if v_lots_ok <> 1 or (select x.lot_remaining from public.comp_day_replay_lots(e.id, p_confirmed_through) x where x.lot_id = v_lot_id) < -v_r_delta then
        raise exception 'The Recovery figure is % lower than the shared balance and that reduction cannot be matched to a single credit without guessing. Use the Recovery credit reduction approval instead. Nothing was saved.', -v_r_delta;
      end if;
    end if;
  end if;

  if v_need_reason and v_reason = '' then raise exception 'A reason is required: this changes a confirmed or existing balance.'; end if;

  -- ============================== POST ==============================
  if p_annual is not null then
    select * into v_cur from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'annual' and status = 'current';
    v_a_kind := case when v_cur.id is null then 'confirmation' else 'correction' end;
    v_a_outcome := case when v_a_cov is null then 'needs_review' else 'confirmed' end;
    if v_cur.id is not null then update public.leave_balance_confirmations set status = 'superseded' where id = v_cur.id; end if;
    v_new_id := gen_random_uuid();
    insert into public.leave_balance_confirmations (id, employee_id, company_id, leave_kind, kind, status, outcome, supersedes_id, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance,
        future_deducted_days, pending_request_days, mode, entitlement_covered, grant_due, basis, basis_missing_reason, reason, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
      values (v_new_id, e.id, e.company_id, 'annual', v_a_kind, 'current', v_a_outcome, v_cur.id, p_confirmed_through, v_a_fig,
        case when v_a_mode = 'fresh_start' then 0 else v_a_ledger end, round(v_a_adj + v_a_grant, 2), v_a_result,
        coalesce(v_a_future, 0), v_a_pending, v_a_mode, v_a_cov, v_a_grant, v_a_basis, v_a_missing, nullif(v_reason, ''), clock_timestamp(), p_evidence_token, v_hash, v_key, auth.uid());
    if v_a_grant > 0 then
      insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, note, created_by, idempotency_key)
      values (e.id, 'annual', p_confirmed_through, 'accrual', v_a_grant, 'balance_confirmation', v_new_id,
        'Entitlement due on the joining date, granted by the leave balance confirmation', auth.uid(), 'lbc:' || v_new_id::text || ':grant');
    end if;
    if v_a_adj <> 0 then
      insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, note, created_by, idempotency_key)
      values (e.id, 'annual', p_confirmed_through, 'adjustment', v_a_adj, 'balance_confirmation', v_new_id,
        'Leave balance confirmation through ' || p_confirmed_through::text || ': HR figure ' || trim_scale(v_a_fig)::text || ', difference posted ' || trim_scale(v_a_adj)::text
        || case when v_reason <> '' then ' (' || v_reason || ')' else '' end, auth.uid(), 'lbc:' || v_new_id::text);
    end if;
    -- post-condition: the ledger now shows exactly the resulting balance
    if round((select coalesce(sum(l.amount_days), 0) from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual'), 2) <> v_a_result then
      raise exception 'The Annual balance did not match the expected result after posting. Nothing was saved.';
    end if;
  end if;

  if p_recovery is not null then
    select * into v_cur from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'recovery' and status = 'current';
    v_r_kind := case when v_cur.id is null then 'confirmation' else 'correction' end;
    if v_cur.id is not null then update public.leave_balance_confirmations set status = 'superseded' where id = v_cur.id; end if;
    v_new_id := gen_random_uuid();
    insert into public.leave_balance_confirmations (id, employee_id, company_id, leave_kind, kind, status, outcome, supersedes_id, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance,
        breakdown, unclassified_days, reason, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
      values (v_new_id, e.id, e.company_id, 'recovery', v_r_kind, 'current', 'confirmed', v_cur.id, p_confirmed_through, v_r_fig, v_r_spend, v_r_delta, v_r_fig,
        v_pieces, v_r_unclass, nullif(v_reason, ''), clock_timestamp(), p_evidence_token, v_hash, v_key, auth.uid());
    v_idx := 0;
    if v_r_delta > 0 and v_r_unclass > 0 then
      insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, created_by, idempotency_key)
      values (e.id, p_confirmed_through, 'earned', v_r_unclass, 'unclassified_confirmation', null, 'balance_confirmation', v_new_id, auth.uid(), 'lbc:' || v_new_id::text || ':0');
    elsif v_r_delta > 0 then
      for v_item in select x from jsonb_array_elements(v_pieces) x loop
        v_idx := v_idx + 1;
        insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, created_by, idempotency_key)
        values (e.id, coalesce((v_item ->> 'earned_date')::date, p_confirmed_through), 'earned', (v_item ->> 'days')::numeric, 'confirmation_dated', (v_item ->> 'expiry_date')::date,
                'balance_confirmation', v_new_id, auth.uid(), 'lbc:' || v_new_id::text || ':' || v_idx::text);
      end loop;
    elsif v_r_delta < 0 then
      insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, reversal_of_id, created_by, idempotency_key)
      values (e.id, p_confirmed_through, 'reversal', v_r_delta, 'confirmation_reduction', 'balance_confirmation', v_new_id, v_lot_id, auth.uid(), 'lbc:' || v_new_id::text || ':0');
    end if;
    -- post-condition: the shared spendable figure now equals the HR figure
    v_after := public.comp_day_spendable(e.id, p_confirmed_through);
    if v_after is null or abs(v_after - v_r_fig) > 0.004 then
      raise exception 'The Recovery balance did not match the HR figure after posting (%). Nothing was saved.', coalesce(v_after::text, 'unreadable');
    end if;
  end if;

  return public.lbc_result_json(v_key, false);
end;
$$;
revoke all on function public.hr_confirm_leave_balances(uuid, date, jsonb, jsonb, text, text, text) from public, anon;
grant execute on function public.hr_confirm_leave_balances(uuid, date, jsonb, jsonb, text, text, text) to authenticated;

commit;
