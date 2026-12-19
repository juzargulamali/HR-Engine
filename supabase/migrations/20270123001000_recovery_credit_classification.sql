-- Recovery: classify the remaining units of an UNCLASSIFIED credit once, with a traceable link (row 78). Additive, idempotent, one transaction. Changes NO existing row.
-- CONTEXT (20270123000900): when HR confirms a Recovery figure above the shared spendable balance without dates, the increase is posted as an UNDATED credit (comp_day_ledger 'earned', source 'unclassified_confirmation', reference_type
--   'balance_confirmation') that keeps its rights and never expires. This file lets HR supply the provenance later.
-- WHAT THIS ADDS
--   1. public.recovery_credit_classifications: one row per classified credit (unique credit_id: a credit is classified ONCE), append-only, audited, HR-read only, no direct writes.
--   2. hr_preview_recovery_classification(employee, credit, breakdown): READ-ONLY. Shows every part, which parts would expire at the next expiry run, and the spendable balance after.
--   3. hr_classify_recovery_credit(employee, credit, breakdown, reason, evidence token, idempotency key): classifies ONLY the credit's REMAINING units (breakdown must add up to them exactly). It posts ONE linked negative 'reversal' of the
--      undated credit (reversal_of_id = the credit, reference_type 'recovery_classification') and one dated 'earned' row per part in the same transaction with the same reference, so comp_day_replay orders the re-issue after the void (the row 76
--      linkage rule) and the balance is never duplicated. Expiry comes ONLY from a given expiry date or earned date + the existing Recovery window length (lbc_recovery_expiry). A part whose expiry has already passed is refused unless that part
--      carries acknowledge_lapsed = true (it is then NOT spendable and the next expiry run will post its expiry: never silent, the preview shows it first). After posting the shared spendable figure must equal the figure before minus the lapsed
--      parts, and the history review count must be unchanged, or everything rolls back.
--   Never touches the opening balance undated credits, dated credits, attendance, requests, approvals or Annual Leave.
-- ACCESS and CONCURRENCY: as hr_confirm_leave_balances (HR Admin of the employee's company and country, active session, both advisory locks, evidence token 40001, idempotency key).
-- CLOSEOUT (focused pass on PR #131, edited in place): reversed dates (earned after expiry) are refused in the preview and the save even with acknowledge_lapsed; every part is derived again under the save lock and compared with what the preview showed
--   (reviewed = {days, earned_date, expiry_date, lapsed} per part: any difference is stale, 40001, nothing written); the idempotency key is looked up FIRST and replays only for the same actor, employee and normalised request, returning exactly the original
--   result (spendable_before/after are stored for that); hr_replay_receipt answers the same question read-only for the web.
-- DEPENDS ON 20270123000900. ROLLBACK: supabase/manual-sql/lvauto_90_rollback.sql (refuses once a classification exists).
begin;

do $$
begin
  if to_regprocedure('public.hr_confirm_leave_balances(uuid,date,jsonb,jsonb,text,text,text)') is null then
    raise exception 'Install 20270123000900_leave_balance_confirmation.sql first. Nothing was changed.';
  end if;
end $$;

create table if not exists public.recovery_credit_classifications (
  id               uuid primary key default gen_random_uuid(),
  employee_id      uuid not null references public.employees(id),
  company_id       uuid not null references public.companies(id),
  credit_id        uuid not null references public.comp_day_ledger(id),
  confirmation_id  uuid references public.leave_balance_confirmations(id),
  classified_days  numeric(7,2) not null check (classified_days > 0),
  lapsing_days     numeric(7,2) not null default 0 check (lapsing_days >= 0),
  breakdown        jsonb not null,
  reversal_id      uuid not null references public.comp_day_ledger(id),
  reason           text not null check (length(btrim(reason)) > 0 and length(reason) <= 500),
  boundary_at      timestamptz not null,
  spendable_before numeric(7,2) not null,
  spendable_after  numeric(7,2) not null,
  evidence_token   text not null,
  request_hash     text not null,
  idempotency_key  text not null unique check (length(idempotency_key) between 1 and 200),
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  unique (credit_id)
);
create index if not exists recovery_credit_classifications_company on public.recovery_credit_classifications (company_id);

alter table public.recovery_credit_classifications enable row level security;
revoke all on public.recovery_credit_classifications from public, anon, authenticated;
grant select on public.recovery_credit_classifications to authenticated;
drop policy if exists recovery_credit_classifications_select_hr on public.recovery_credit_classifications;
create policy recovery_credit_classifications_select_hr on public.recovery_credit_classifications for select
  using (public.has_role('hr_admin', company_id, (select e.country_code from public.employees e where e.id = employee_id)) and public.pay_session_active());
drop policy if exists recovery_credit_classifications_active_session on public.recovery_credit_classifications;
create policy recovery_credit_classifications_active_session on public.recovery_credit_classifications as restrictive for select using (public.pay_session_active());

drop trigger if exists inactive_session_guard on public.recovery_credit_classifications;
create trigger inactive_session_guard before insert or update or delete on public.recovery_credit_classifications
  for each row execute function public.inactive_session_row_guard();

create or replace function public.recovery_credit_classifications_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'A Recovery credit classification is a permanent record and cannot be changed or deleted.' using errcode = '42501';
end;
$$;
revoke all on function public.recovery_credit_classifications_immutable() from public, anon, authenticated;
drop trigger if exists recovery_credit_classifications_immutable on public.recovery_credit_classifications;
create trigger recovery_credit_classifications_immutable before update or delete on public.recovery_credit_classifications
  for each row execute function public.recovery_credit_classifications_immutable();

drop trigger if exists audit_recovery_credit_classifications on public.recovery_credit_classifications;
create trigger audit_recovery_credit_classifications after insert on public.recovery_credit_classifications
  for each row execute function public.write_audit_log();

-- Parses and checks a breakdown against ONE credit. Returns {pieces, sum, lapsing, problems}. No authorisation (callers authorise).
create or replace function public.lbc_classify_check(p_employee_id uuid, p_credit_id uuid, p_breakdown jsonb)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_today date;
  v_lot record;
  v_item jsonb;
  v_idx int := 0;
  v_days numeric;
  v_earned date;
  v_expiry date;
  v_exp jsonb;
  v_sum numeric := 0;
  v_lapsing numeric := 0;
  v_pieces jsonb := '[]'::jsonb;
  v_problems text[] := '{}';
  v_lapsed boolean;
  v_ack boolean;
begin
  select * into e from public.employees where id = p_employee_id and deleted_at is null;
  if e.id is null then return jsonb_build_object('pieces', '[]'::jsonb, 'sum', 0, 'lapsing', 0, 'remaining', 0, 'problems', to_jsonb(array['Employee not found.']::text[])); end if;
  v_today := (now() at time zone public.country_timezone(e.country_code))::date;
  select x.lot_id, x.lot_remaining, x.lot_expiry, x.lot_source, x.lot_suspect into v_lot from public.comp_day_replay_lots(e.id, v_today) x where x.lot_id = p_credit_id;
  if v_lot.lot_id is null or v_lot.lot_remaining <= 0 then
    v_problems := array_append(v_problems, 'This credit has no remaining days to classify.');
  elsif v_lot.lot_source is distinct from 'unclassified_confirmation' or v_lot.lot_expiry is not null then
    v_problems := array_append(v_problems, 'Only an unclassified credit created by a leave balance confirmation can be classified. Other credits keep their existing dates.');
  elsif v_lot.lot_suspect then
    v_problems := array_append(v_problems, 'This credit is held for review and cannot be classified until that is resolved.');
  elsif exists (select 1 from public.recovery_credit_classifications c where c.credit_id = p_credit_id) then
    v_problems := array_append(v_problems, 'This credit was already classified. A classification is recorded once.');
  end if;
  if p_breakdown is null or jsonb_typeof(p_breakdown) <> 'array' or jsonb_array_length(p_breakdown) = 0 then
    v_problems := array_append(v_problems, 'Enter the earned or expiry date of each part.');
  else
    for v_item in select x from jsonb_array_elements(p_breakdown) x loop
      v_idx := v_idx + 1;
      if jsonb_typeof(v_item -> 'days') is distinct from 'number' or (v_item ->> 'days')::numeric <= 0 then
        v_problems := array_append(v_problems, 'Part ' || v_idx || ' needs a number of days above 0.');
        continue;
      end if;
      v_days := round((v_item ->> 'days')::numeric, 2);
      v_earned := nullif(v_item ->> 'earned_date', '')::date;
      v_expiry := nullif(v_item ->> 'expiry_date', '')::date;
      if v_earned is null and v_expiry is null then
        v_problems := array_append(v_problems, 'Part ' || v_idx || ' needs an earned date or an expiry date.');
        continue;
      end if;
      if v_earned is not null and v_expiry is not null and v_earned > v_expiry then
        v_problems := array_append(v_problems, 'Part ' || v_idx || ' is not valid: its earned date is after its expiry date. Check the two dates.');
        continue;
      end if;
      if v_earned is not null and (v_earned < e.hire_date or v_earned > v_today) then
        v_problems := array_append(v_problems, 'Part ' || v_idx || ' has an earned date outside the hire date and today.');
        continue;
      end if;
      if v_expiry is null then
        v_exp := public.lbc_recovery_expiry(e.id, v_earned);
        v_expiry := v_earned + (v_exp ->> 'days')::int;
      else
        v_exp := jsonb_build_object('days', null, 'source', 'given_expiry_date');
      end if;
      v_lapsed := v_expiry <= v_today;
      -- The acknowledgement is per part and rechecked here on every save: it is required for a part that has expired, and it is refused on a part that has not (an acknowledgement must describe what is true now).
      v_ack := coalesce(case when jsonb_typeof(v_item -> 'acknowledge_lapsed') = 'boolean' then (v_item ->> 'acknowledge_lapsed')::boolean end, false);
      if v_lapsed and not v_ack then
        v_problems := array_append(v_problems, 'Part ' || v_idx || ' expired on ' || v_expiry::text || '. It would not be spendable and the next expiry run would post its expiry. Confirm that part explicitly (acknowledge_lapsed) to continue.');
      elsif v_ack and not v_lapsed then
        v_problems := array_append(v_problems, 'Part ' || v_idx || ' has not expired (it runs to ' || v_expiry::text || '), so it needs no acknowledgement. Preview again.');
      end if;
      if v_lapsed then v_lapsing := v_lapsing + v_days; end if;
      v_sum := v_sum + v_days;
      v_pieces := v_pieces || jsonb_build_object('part', v_idx, 'days', v_days, 'earned_date', v_earned, 'expiry_date', v_expiry, 'expiry_source', v_exp ->> 'source', 'lapsed', v_lapsed,
                    'note', nullif(btrim(coalesce(v_item ->> 'note', '')), ''), 'will_expire_at_next_run', v_lapsed,
                    'needs_acknowledge_lapsed', v_lapsed, 'acknowledged_lapsed', v_lapsed and v_ack);
    end loop;
    if v_lot.lot_id is not null and round(v_sum, 2) <> round(v_lot.lot_remaining, 2) then
      v_problems := array_append(v_problems, 'The parts add up to ' || trim_scale(round(v_sum, 2))::text || ' but ' || trim_scale(round(v_lot.lot_remaining, 2))::text || ' day(s) remain on this credit. They must match exactly.');
    end if;
  end if;
  return jsonb_build_object('pieces', v_pieces, 'sum', round(v_sum, 2), 'lapsing', round(v_lapsing, 2), 'remaining', coalesce(v_lot.lot_remaining, 0), 'problems', to_jsonb(v_problems));
end;
$$;
revoke all on function public.lbc_classify_check(uuid, uuid, jsonb) from public, anon, authenticated;

create or replace function public.hr_preview_recovery_classification(p_employee_id uuid, p_credit_id uuid, p_breakdown jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid;
  v_country text;
  v_chk jsonb;
  v_spend numeric;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin of this employee''s company may classify Recovery days.' using errcode = '42501';
  end if;
  select e.company_id, e.country_code into v_company, v_country from public.employees e where e.id = p_employee_id and e.deleted_at is null;
  if v_company is null or not public.has_role('hr_admin', v_company, v_country) then
    raise exception 'Only HR Admin of this employee''s company may classify Recovery days.' using errcode = '42501';
  end if;
  v_chk := public.lbc_classify_check(p_employee_id, p_credit_id, p_breakdown);
  v_spend := public.comp_day_spendable(p_employee_id);
  return jsonb_build_object('valid', jsonb_array_length(v_chk -> 'problems') = 0, 'problems', v_chk -> 'problems', 'credit_remaining', v_chk -> 'remaining', 'pieces', v_chk -> 'pieces',
    'lapsing_days', v_chk -> 'lapsing', 'spendable_now', v_spend, 'spendable_after', round(v_spend - (v_chk ->> 'lapsing')::numeric, 2),
    'spendable_before', v_spend, 'needs_acknowledgement', (v_chk ->> 'lapsing')::numeric > 0,
    'later_sweep', coalesce((select jsonb_agg(jsonb_build_object('part', x.n, 'days', x.p ->> 'days', 'expiry_date', x.p ->> 'expiry_date',
                       'records', 'The daily expiry run records an expiry of ' || trim_scale((x.p ->> 'days')::numeric)::text || ' day(s) for this part. Spendable days do not change when it runs.') order by x.n)
                     from jsonb_array_elements(v_chk -> 'pieces') with ordinality as x(p, n) where (x.p ->> 'will_expire_at_next_run')::boolean), '[]'::jsonb),
    'evidence_token', public.lbc_evidence_token(p_employee_id));
end;
$$;
revoke all on function public.hr_preview_recovery_classification(uuid, uuid, jsonb) from public, anon;
grant execute on function public.hr_preview_recovery_classification(uuid, uuid, jsonb) to authenticated;

-- The classification request as the person made it, normalised (parts in order, blank dates and notes as null, per-part acknowledgement strictly boolean, reason trimmed). Reviewed dates and the evidence token are evidence, never part of the request.
create or replace function public.lbc_classify_request_hash(p_employee uuid, p_credit uuid, p_breakdown jsonb, p_reason text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select md5(jsonb_build_object('kind', 'classify', 'employee', p_employee, 'credit', p_credit, 'breakdown', public.lbc_norm_breakdown(p_breakdown, true), 'reason', btrim(coalesce(p_reason, '')))::text);
$$;
revoke all on function public.lbc_classify_request_hash(uuid, uuid, jsonb, text) from public, anon, authenticated;

-- THE result of a classification, built from the stored row for the first answer AND every replay, so a replay is exactly the original with replayed = true.
-- {replayed, classification_id, credit_id, classified_days, lapsing_days, pieces, spendable_before, spendable_after, ledger_entry_ids}
create or replace function public.lbc_class_result_json(p_id uuid, p_replayed boolean)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object('replayed', p_replayed, 'classification_id', c.id, 'credit_id', c.credit_id, 'classified_days', c.classified_days, 'lapsing_days', c.lapsing_days,
    'pieces', c.breakdown, 'spendable_before', c.spendable_before, 'spendable_after', c.spendable_after,
    'ledger_entry_ids', (select coalesce(jsonb_agg(l.id order by l.created_at, l.id), '[]'::jsonb) from public.comp_day_ledger l where l.reference_type = 'recovery_classification' and l.reference_id = c.id))
  from public.recovery_credit_classifications c where c.id = p_id;
$$;
revoke all on function public.lbc_class_result_json(uuid, boolean) from public, anon, authenticated;

create or replace function public.hr_classify_recovery_credit(
  p_employee_id uuid, p_credit_id uuid, p_breakdown jsonb, p_reason text, p_evidence_token text, p_idempotency_key text)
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
  v_chk jsonb;
  v_before numeric;
  v_after numeric;
  v_review_before int;
  v_review_after int;
  v_remaining numeric;
  v_conf uuid;
  v_id uuid;
  v_rev uuid;
  v_item jsonb;
  v_idx int := 0;
  v_existing public.recovery_credit_classifications%rowtype;
  v_why text;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin of this employee''s company may classify Recovery days.' using errcode = '42501';
  end if;
  select * into e from public.employees where id = p_employee_id and deleted_at is null;
  if e.id is null or not public.has_role('hr_admin', e.company_id, e.country_code) then
    raise exception 'Only HR Admin of this employee''s company may classify Recovery days.' using errcode = '42501';
  end if;
  if v_key = '' or length(v_key) > 200 then raise exception 'A request reference is required.'; end if;

  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));

  -- REPLAY FIRST: before any other check. The same actor, the same employee and the same normalised request (credit, parts, reason: never the reviewed dates or the evidence token) get exactly the original result back; anything else under the key is refused.
  v_hash := public.lbc_classify_request_hash(e.id, p_credit_id, p_breakdown, v_reason);
  select * into v_existing from public.recovery_credit_classifications where idempotency_key = v_key;
  if v_existing.id is not null then
    if v_existing.request_hash <> v_hash or v_existing.employee_id <> e.id or v_existing.created_by <> auth.uid() then
      raise exception 'This request reference was already used for a different classification. Reload the page and try again.' using errcode = '22023';
    end if;
    return public.lbc_class_result_json(v_existing.id, true);
  end if;

  if v_reason = '' then raise exception 'A reason is required: say where the dates come from.'; end if;
  if length(v_reason) > 500 then raise exception 'The reason must be 500 characters or fewer.'; end if;
  if e.employment_status <> 'active' then raise exception 'Only an active employee can have Recovery days classified.'; end if;

  if p_evidence_token is null or btrim(p_evidence_token) = '' then
    raise exception 'Reload this form before classifying: the evidence reference is missing.' using errcode = '40001';
  end if;
  if p_evidence_token is distinct from public.lbc_evidence_token(e.id) then
    raise exception 'The balances changed since you opened this. Reload and confirm again.' using errcode = '40001';
  end if;

  v_chk := public.lbc_classify_check(e.id, p_credit_id, p_breakdown);
  -- every part derived again under the lock (effective earned and expiry date, amount, lapse state) against what the preview showed: any material difference needs a fresh preview, nothing written
  v_why := public.lbc_reviewed_mismatch(p_breakdown, v_chk -> 'pieces');
  if v_why is not null then raise exception '%', v_why using errcode = '40001'; end if;
  if jsonb_array_length(v_chk -> 'problems') > 0 then raise exception '%', v_chk -> 'problems' ->> 0; end if;
  v_remaining := (v_chk ->> 'remaining')::numeric;
  select c.reference_id into v_conf from public.comp_day_ledger c where c.id = p_credit_id and c.reference_type = 'balance_confirmation';

  v_before := public.comp_day_spendable(e.id);
  select r.review_needed into v_review_before from public.comp_day_replay(e.id) r;
  if v_before is null then raise exception 'The Recovery Leave balance could not be read. Nothing was saved.'; end if;

  v_id := gen_random_uuid();
  insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, reversal_of_id, created_by, idempotency_key)
  values (e.id, (now() at time zone public.country_timezone(e.country_code))::date, 'reversal', -v_remaining, 'classification_void', 'recovery_classification', v_id, p_credit_id, auth.uid(), 'lbc:class:' || v_id::text || ':void')
  returning id into v_rev;
  for v_item in select x from jsonb_array_elements(v_chk -> 'pieces') x loop
    v_idx := v_idx + 1;
    insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, created_by, idempotency_key)
    values (e.id, coalesce((v_item ->> 'earned_date')::date, (now() at time zone public.country_timezone(e.country_code))::date), 'earned', (v_item ->> 'days')::numeric, 'classified_recovery',
            (v_item ->> 'expiry_date')::date, 'recovery_classification', v_id, auth.uid(), 'lbc:class:' || v_id::text || ':' || v_idx::text);
  end loop;
  v_after := public.comp_day_spendable(e.id);
  select r.review_needed into v_review_after from public.comp_day_replay(e.id) r;
  if v_after is null or abs(v_after - (v_before - (v_chk ->> 'lapsing')::numeric)) > 0.004 or coalesce(v_review_after, 0) > coalesce(v_review_before, 0) then
    raise exception 'The Recovery balance did not match the expected result after classifying (before %, after %). Nothing was saved.', v_before, coalesce(v_after::text, 'unreadable');
  end if;
  insert into public.recovery_credit_classifications (id, employee_id, company_id, credit_id, confirmation_id, classified_days, lapsing_days, breakdown, reversal_id, reason, boundary_at, spendable_before, spendable_after, evidence_token, request_hash, idempotency_key, created_by)
  values (v_id, e.id, e.company_id, p_credit_id, v_conf, v_remaining, (v_chk ->> 'lapsing')::numeric, v_chk -> 'pieces', v_rev, v_reason, clock_timestamp(), v_before, v_after, p_evidence_token, v_hash, v_key, auth.uid());

  return public.lbc_class_result_json(v_id, false);
end;
$$;
revoke all on function public.hr_classify_recovery_credit(uuid, uuid, jsonb, text, text, text) from public, anon;
grant execute on function public.hr_classify_recovery_credit(uuid, uuid, jsonb, text, text, text) to authenticated;

-- READ-ONLY replay receipt for the web (the action asks this BEFORE it rechecks balances or credits, so a retry of a committed call is recognised).
--   p_kind 'confirm':  p_request = {confirmed_through, annual: {figure, mode} | null, recovery: {figure, acknowledge_unclassified, breakdown: [{days, earned_date, expiry_date, note}]} | null, reason}
--   p_kind 'classify': p_request = {credit_id, breakdown: [{days, earned_date, expiry_date, note, acknowledge_lapsed}], reason}
-- Returns NULL when THIS actor never used the key for THIS employee (another actor's, another employee's or an unused key all read as NULL: nothing about them is revealed);
-- {"status": "replay", "result": <exactly what the original call returned, replayed = true>} when the request matches the stored one;
-- {"status": "conflict"} when the key exists for this actor and employee but the request differs. Writes nothing. HR Admin of the employee's company only (the same denial text as the saves).
create or replace function public.hr_replay_receipt(p_employee_id uuid, p_kind text, p_idempotency_key text, p_request jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_denied text;
  v_hash text;
  v_conf public.leave_balance_confirmations%rowtype;
  v_cls public.recovery_credit_classifications%rowtype;
begin
  if p_kind is null or p_kind not in ('confirm', 'classify') then raise exception 'The receipt kind must be confirm or classify.'; end if;
  v_denied := case when p_kind = 'confirm' then 'Only HR Admin of this employee''s company may confirm leave balances.' else 'Only HR Admin of this employee''s company may classify Recovery days.' end;
  if auth.uid() is null or not public.pay_session_active() then raise exception '%', v_denied using errcode = '42501'; end if;
  select * into e from public.employees where id = p_employee_id and deleted_at is null;
  if e.id is null or not public.has_role('hr_admin', e.company_id, e.country_code) then raise exception '%', v_denied using errcode = '42501'; end if;
  if v_key = '' or length(v_key) > 200 then return null; end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then raise exception 'The request to compare is not valid.'; end if;

  if p_kind = 'confirm' then
    select * into v_conf from public.leave_balance_confirmations c where c.idempotency_key = v_key and c.employee_id = e.id and c.created_by = auth.uid() order by c.created_at limit 1;
    if v_conf.id is null then return null; end if;
    v_hash := public.lbc_confirm_request_hash(e.id, nullif(p_request ->> 'confirmed_through', '')::date, nullif(p_request -> 'annual', 'null'::jsonb), nullif(p_request -> 'recovery', 'null'::jsonb), p_request ->> 'reason');
    if v_conf.request_hash <> v_hash then return jsonb_build_object('status', 'conflict'); end if;
    return jsonb_build_object('status', 'replay', 'result', public.lbc_result_json(v_key, true));
  end if;

  select * into v_cls from public.recovery_credit_classifications c where c.idempotency_key = v_key and c.employee_id = e.id and c.created_by = auth.uid();
  if v_cls.id is null then return null; end if;
  v_hash := public.lbc_classify_request_hash(e.id, nullif(p_request ->> 'credit_id', '')::uuid, p_request -> 'breakdown', p_request ->> 'reason');
  if v_cls.request_hash <> v_hash then return jsonb_build_object('status', 'conflict'); end if;
  return jsonb_build_object('status', 'replay', 'result', public.lbc_class_result_json(v_cls.id, true));
end;
$$;
revoke all on function public.hr_replay_receipt(uuid, text, text, jsonb) from public, anon;
grant execute on function public.hr_replay_receipt(uuid, text, text, jsonb) to authenticated;

commit;
