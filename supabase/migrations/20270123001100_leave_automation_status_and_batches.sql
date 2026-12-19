-- Leave automation: HR status lists, the two automation switches, run bookkeeping and the write-time-verified posting batches (row 79). Additive, idempotent, one transaction. Changes NO existing row and
-- registers NO scheduler: both jobs stay OFF until the owner runs supabase/manual-sql/lvauto_70_enable_jobs.sql after hosted review.
-- WHAT THIS ADDS
--   1. public.automation_job_settings (job_key 'leave_accrual' | 'comp_day_expiry', enabled boolean NOT NULL DEFAULT false): two rows seeded OFF. No policy and no grant for any API role (service role only); changes are audited.
--   2. public.automation_job_runs: one row per recorded run (outcome, safe reason, counts incl. a per-company breakdown). Service role writes through automation_record_run only.
--   3. automation_job_enabled(job) and automation_record_run(job, outcome, reason, counts): SERVICE ROLE ONLY.
--   4. hr_leave_balance_status(company): one row per ELIGIBLE employee (active, not deleted) of the companies the caller administers: Annual and Recovery status Pending / Confirmed / Needs review with a reason. No names, no amounts.
--   5. hr_leave_automation_status(): per job enabled?, last run and counts for the caller's own companies only (never another company's rows, never a secret).
--   6. leave_accrual_post_batch(run, rows) and comp_expiry_post_batch(run, rows): SERVICE ROLE ONLY. They refuse to write while the job's switch is OFF, take the per-employee advisory locks
--      (comp_day_ledger first, leave_ledger second) and RE-VERIFY every row at write time: outcome per row in posted / duplicate / stale / refused with a reason; a stale row is skipped and the next run recomputes it.
--      QA revision: every accrual row must carry expected_hire_date, expected_country, expected_fte_signature (lbc_fte_signature) and expected_policy_version_id, and every expiry row expected_country; a row without them is REFUSED ('does not carry'), a mismatch is STALE. The batch also re-reads the
--      active policy and the policy cap (policy_leave_types.max_balance_days) at the transaction date, and an unconfirmed employee accrues only on the planner's safe path (no opening balance, no untagged adjustment, no orphan reversal, and grant rows exist or no Annual row at all and the record was created at hire).
--      Annual (confirmed employee): the current confirmation id must equal expected_confirmation_id, the grants posted after its boundary must equal expected_grants, the row's arithmetic must not exceed
--      entitlement_to_date - entitlement_covered - grants_after_boundary, and the amount is re-capped by the SQL net balance and the row's max_balance_days. Annual (no confirmation yet, the existing safe path): the Annual ledger
--      row count must equal expected_ledger_count and no ambiguous row (opening balance, untagged adjustment, orphan reversal) may exist. Recovery: the shared replay (comp_day_replay_lots) as of the employee's local today must still show
--      the credit lapsed with exactly the same remainder. Recovery is never accrued by this route.
-- DEPENDS ON 20270123000900 and 20270123001000. ROLLBACK: supabase/manual-sql/lvauto_90_rollback.sql (refuses once any run was recorded or a confirmation posted a ledger row).
begin;

do $$
begin
  if to_regprocedure('public.hr_confirm_leave_balances(uuid,date,jsonb,jsonb,text,text,text)') is null or to_regprocedure('public.comp_day_replay_lots(uuid,date)') is null
     or to_regprocedure('public.lbc_annual_grants_after(uuid,timestamptz)') is null then
    raise exception 'Install 20270123000900 and 20270123001000 first. Nothing was changed.';
  end if;
end $$;

-- 1. Switches ------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.automation_job_settings (
  job_key     text primary key check (job_key in ('leave_accrual', 'comp_day_expiry')),
  enabled     boolean not null default false,
  enabled_at  timestamptz,
  enabled_by  text,
  note        text check (note is null or length(note) <= 500),
  updated_at  timestamptz not null default now()
);
insert into public.automation_job_settings (job_key, enabled) values ('leave_accrual', false), ('comp_day_expiry', false) on conflict (job_key) do nothing;
alter table public.automation_job_settings enable row level security;
revoke all on public.automation_job_settings from public, anon, authenticated;

create or replace function public.automation_job_settings_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.audit_log (table_name, record_id, action, actor_id, before_data, after_data, origin)
  values ('automation_job_settings', null, lower(tg_op), auth.uid(), case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end, case when tg_op in ('UPDATE', 'INSERT') then to_jsonb(new) end, 'owner_sql');
  return coalesce(new, old);
end;
$$;
revoke all on function public.automation_job_settings_audit() from public, anon, authenticated;
drop trigger if exists audit_automation_job_settings on public.automation_job_settings;
create trigger audit_automation_job_settings after update on public.automation_job_settings for each row execute function public.automation_job_settings_audit();

-- 2. Runs ----------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.automation_job_runs (
  id           uuid primary key default gen_random_uuid(),
  job_key      text not null check (job_key in ('leave_accrual', 'comp_day_expiry')),
  outcome      text not null check (outcome in ('success', 'partial', 'failed', 'disabled')),
  reason       text check (reason is null or length(reason) <= 500),
  counts       jsonb not null default '{}'::jsonb,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz not null default now()
);
create index if not exists automation_job_runs_job on public.automation_job_runs (job_key, finished_at desc);
alter table public.automation_job_runs enable row level security;
revoke all on public.automation_job_runs from public, anon, authenticated;

create or replace function public.automation_job_enabled(p_job text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.enabled from public.automation_job_settings s where s.job_key = p_job;
$$;

create or replace function public.automation_record_run(p_job text, p_outcome text, p_reason text, p_counts jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if p_job is null or p_job not in ('leave_accrual', 'comp_day_expiry') then raise exception 'Unknown automation job.'; end if;
  if p_outcome is null or p_outcome not in ('success', 'partial', 'failed', 'disabled') then raise exception 'Unknown run outcome.'; end if;
  if p_counts is not null and jsonb_typeof(p_counts) <> 'object' then raise exception 'Run counts must be an object.'; end if;
  if length(coalesce(p_counts::text, '')) > 20000 then raise exception 'Run counts are too large.'; end if;
  insert into public.automation_job_runs (job_key, outcome, reason, counts) values (p_job, p_outcome, left(p_reason, 500), coalesce(p_counts, '{}'::jsonb)) returning id into v_id;
  return v_id;
end;
$$;

-- 3. HR visibility ---------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.hr_leave_balance_status(p_company_id uuid default null)
returns table (employee_id uuid, company_id uuid, annual_status text, annual_reason text, recovery_status text, recovery_reason text,
               annual_confirmed_through date, recovery_confirmed_through date, hire_date date, country_code text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.pay_session_active()
     or not exists (select 1 from public.user_roles ur where ur.user_id = auth.uid() and ur.role = 'hr_admin' and ur.revoked_at is null) then
    raise exception 'Only HR Admin may see leave balance confirmation status.' using errcode = '42501';
  end if;
  return query
  select e.id, e.company_id,
    case when ac.id is null then 'pending' when ac.outcome = 'needs_review' or fl.orphan then 'needs_review' else 'confirmed' end,
    case when ac.id is null then
           case when e.hire_date > (now() at time zone public.country_timezone(e.country_code))::date then 'Starts on ' || e.hire_date::text || '.'
                when fl.orphan then 'A reversal is recorded without the entry it reverses.'
                when fl.opening then 'An opening balance is recorded but the days remaining are not confirmed.'
                when fl.untag then 'A manual adjustment without a known source is recorded.'
                when fl.hist then 'Leave rows exist without a confirmed baseline.'
                else 'No balance confirmation is recorded yet.' end
         when ac.outcome = 'needs_review' then coalesce(ac.basis_missing_reason, 'The entitlement basis could not be determined.')
         when fl.orphan then 'A reversal is recorded without the entry it reverses.'
         else null end,
    case when rc.id is null then 'pending'
         when exists (select 1 from public.comp_day_ledger u where u.employee_id = e.id and u.source = 'unclassified_confirmation' and not exists (select 1 from public.recovery_credit_classifications cc where cc.credit_id = u.id))
              and (select coalesce(sum(x.lot_remaining), 0) from public.comp_day_replay_lots(e.id) x where x.lot_source = 'unclassified_confirmation') > 0 then 'needs_review'
         when coalesce((select r2.review_needed from public.comp_day_replay(e.id) r2), 0) > 0 then 'needs_review'
         else 'confirmed' end,
    case when rc.id is null then 'No Recovery Leave confirmation is recorded yet.'
         when exists (select 1 from public.comp_day_ledger u where u.employee_id = e.id and u.source = 'unclassified_confirmation' and not exists (select 1 from public.recovery_credit_classifications cc where cc.credit_id = u.id))
              and (select coalesce(sum(x.lot_remaining), 0) from public.comp_day_replay_lots(e.id) x where x.lot_source = 'unclassified_confirmation') > 0 then 'Some Recovery days have no earned or expiry date yet.'
         when coalesce((select r2.review_needed from public.comp_day_replay(e.id) r2), 0) > 0 then 'The Recovery Leave history has items that need HR review.'
         else null end,
    ac.confirmed_through, rc.confirmed_through, e.hire_date, e.country_code
  from public.employees e
  left join lateral (select c.* from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'annual' and c.status = 'current') ac on true
  left join lateral (select c.* from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'recovery' and c.status = 'current') rc on true
  left join lateral (
    select coalesce(bool_or(l.reference_type = 'opening_balance'), false) as opening,
           coalesce(bool_or(l.entry_type = 'adjustment' and l.reference_type is distinct from 'opening_balance' and l.reference_type is distinct from 'balance_confirmation' and l.reference_type is distinct from 'termination_settlement'), false) as untag,
           coalesce(bool_or(l.entry_type = 'reversal' and l.reversal_of_id is null), false) as orphan,
           count(*) > 0 as hist
    from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual') fl on true
  where e.deleted_at is null and e.employment_status = 'active'
    and (p_company_id is null or e.company_id = p_company_id)
    and public.has_role('hr_admin', e.company_id, e.country_code)
  order by e.company_id, e.hire_date, e.id;
end;
$$;
revoke all on function public.hr_leave_balance_status(uuid) from public, anon;
grant execute on function public.hr_leave_balance_status(uuid) to authenticated;

create or replace function public.hr_leave_automation_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_companies uuid[];
  v_jobs jsonb := '[]'::jsonb;
  s record;
  v_runs jsonb;
  v_counts jsonb;
begin
  if auth.uid() is null or not public.pay_session_active()
     or not exists (select 1 from public.user_roles ur where ur.user_id = auth.uid() and ur.role = 'hr_admin' and ur.revoked_at is null) then
    raise exception 'Only HR Admin may see leave automation status.' using errcode = '42501';
  end if;
  select coalesce(array_agg(distinct e.company_id), '{}') into v_companies
  from public.employees e where e.deleted_at is null and public.has_role('hr_admin', e.company_id, e.country_code);
  if cardinality(v_companies) = 0 then
    raise exception 'Only HR Admin may see leave automation status.' using errcode = '42501';
  end if;
  for s in select * from public.automation_job_settings order by job_key loop
    select coalesce(jsonb_agg(x.j order by x.finished_at desc), '[]'::jsonb) into v_runs
    from (
      select r.finished_at,
             jsonb_build_object('finished_at', r.finished_at, 'outcome', r.outcome, 'reason', r.reason,
               'counts', coalesce((select jsonb_object_agg(t.k, t.s) from (
                   select kv.key as k, sum(kv.value::numeric) as s
                   from jsonb_each(coalesce(r.counts -> 'by_company', '{}'::jsonb)) bc, jsonb_each_text(bc.value) kv
                   where bc.key = any (select unnest(v_companies)::text) and kv.value ~ '^-?[0-9]+(\.[0-9]+)?$'
                   group by kv.key) t), '{}'::jsonb)) as j
      from public.automation_job_runs r where r.job_key = s.job_key order by r.finished_at desc limit 5) x;
    v_jobs := v_jobs || jsonb_build_object('job_key', s.job_key, 'enabled', s.enabled, 'enabled_at', s.enabled_at, 'last_run', case when jsonb_array_length(v_runs) = 0 then null else v_runs -> 0 end, 'recent_runs', v_runs);
  end loop;
  select jsonb_build_object(
      'eligible', count(*),
      'annual_confirmed', count(*) filter (where ac.id is not null and ac.outcome = 'confirmed'),
      'annual_needs_review', count(*) filter (where ac.id is not null and ac.outcome = 'needs_review'),
      'annual_pending', count(*) filter (where ac.id is null),
      'recovery_confirmed', count(*) filter (where rc.id is not null),
      'recovery_pending', count(*) filter (where rc.id is null))
    into v_counts
  from public.employees e
  left join lateral (select c.id, c.outcome from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'annual' and c.status = 'current') ac on true
  left join lateral (select c.id from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'recovery' and c.status = 'current') rc on true
  where e.deleted_at is null and e.employment_status = 'active' and e.company_id = any (v_companies) and public.has_role('hr_admin', e.company_id, e.country_code);
  return jsonb_build_object('jobs', v_jobs, 'confirmations', v_counts);
end;
$$;
revoke all on function public.hr_leave_automation_status() from public, anon;
grant execute on function public.hr_leave_automation_status() to authenticated;

-- 4. Annual accrual batch -------------------------------------------------------------------------------------------------------------------------------------------------------
-- p_rows: [{employee_id, leave_type_code ('annual'), amount_days, txn_date, idempotency_key, max_balance_days?, expected_confirmation_id?, expected_grants?, entitlement_to_date?, expected_ledger_count?,
--           expected_hire_date, expected_country, expected_fte_signature, expected_policy_version_id}] (the last four are required: a row without them is refused, a mismatch is stale)
create or replace function public.leave_accrual_post_batch(p_run_id uuid, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row jsonb;
  v_out jsonb := '[]'::jsonb;
  v_res jsonb;
  v_n int := 0;
  v_enabled boolean;
  v_counts jsonb := jsonb_build_object('posted', 0, 'duplicate', 0, 'stale', 0, 'refused', 0);
begin
  if p_run_id is null then raise exception 'A run reference is required.'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'Rows must be an array.'; end if;
  if jsonb_array_length(p_rows) > 200 then raise exception 'At most 200 rows per batch.'; end if;
  v_enabled := coalesce(public.automation_job_enabled('leave_accrual'), false);
  for v_row in select x from jsonb_array_elements(p_rows) x loop
    v_n := v_n + 1;
    if not v_enabled then
      v_res := jsonb_build_object('employee_id', v_row ->> 'employee_id', 'idempotency_key', v_row ->> 'idempotency_key', 'outcome', 'refused', 'reason', 'The leave accrual job is switched off.');
    else
      begin
        v_res := public.lbc_accrual_one(p_run_id, v_row);
      exception when others then
        v_res := jsonb_build_object('employee_id', v_row ->> 'employee_id', 'idempotency_key', v_row ->> 'idempotency_key', 'outcome', 'refused', 'reason', 'The row was rejected by the database (' || sqlstate || ').');
      end;
    end if;
    v_out := v_out || v_res;
    v_counts := jsonb_set(v_counts, array[v_res ->> 'outcome'], to_jsonb(coalesce((v_counts ->> (v_res ->> 'outcome'))::int, 0) + 1));
  end loop;
  return jsonb_build_object('run_id', p_run_id, 'enabled', v_enabled, 'counts', v_counts, 'rows', v_out);
end;
$$;

create or replace function public.lbc_accrual_one(p_run_id uuid, p_row jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_emp uuid := nullif(p_row ->> 'employee_id', '')::uuid;
  v_key text := nullif(btrim(coalesce(p_row ->> 'idempotency_key', '')), '');
  v_amount numeric := round(coalesce((p_row ->> 'amount_days')::numeric, 0), 2);
  v_txn date := nullif(p_row ->> 'txn_date', '')::date;
  v_max numeric := case when jsonb_typeof(p_row -> 'max_balance_days') = 'number' then (p_row ->> 'max_balance_days')::numeric else null end;
  v_exp_conf uuid := nullif(p_row ->> 'expected_confirmation_id', '')::uuid;
  v_exp_grants numeric := case when jsonb_typeof(p_row -> 'expected_grants') = 'number' then (p_row ->> 'expected_grants')::numeric else null end;
  v_ent numeric := case when jsonb_typeof(p_row -> 'entitlement_to_date') = 'number' then (p_row ->> 'entitlement_to_date')::numeric else null end;
  v_exp_count int := case when jsonb_typeof(p_row -> 'expected_ledger_count') = 'number' then (p_row ->> 'expected_ledger_count')::int else null end;
  v_exp_hire date := nullif(p_row ->> 'expected_hire_date', '')::date;
  v_exp_country text := nullif(btrim(coalesce(p_row ->> 'expected_country', '')), '');
  v_exp_fte text := nullif(btrim(coalesce(p_row ->> 'expected_fte_signature', '')), '');
  v_exp_policy uuid := nullif(p_row ->> 'expected_policy_version_id', '')::uuid;
  v_policy uuid;
  v_cap numeric;
  v_conf public.leave_balance_confirmations%rowtype;
  v_today date;
  v_net numeric;
  v_grants numeric;
  v_owed numeric;
  v_post numeric;
  v_id uuid;
begin
  select * into e from public.employees where id = v_emp and deleted_at is null;
  if e.id is null or v_key is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'Unknown employee or missing request reference.');
  end if;
  if coalesce(p_row ->> 'leave_type_code', 'annual') <> 'annual' then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'Only Annual Leave is accrued by this job. Recovery Leave is never accrued here.');
  end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));
  if exists (select 1 from public.leave_ledger l where l.idempotency_key = v_key) then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'duplicate', 'reason', 'Already posted for this period.');
  end if;
  if e.employment_status <> 'active' then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The employee is no longer active.');
  end if;
  v_today := (now() at time zone public.country_timezone(e.country_code))::date;
  if v_txn is distinct from v_today then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The employee''s local date has changed since the plan was made.');
  end if;
  if v_txn < e.hire_date then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'Nothing accrues before the hire date.');
  end if;
  if v_amount <= 0 or v_amount > 60 then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The amount is outside what one run may post.');
  end if;

  -- The evidence the plan was made from must still be true at the moment of writing: hire date, country, contract (FTE) history, the active leave policy and its balance cap.
  if v_exp_hire is null or v_exp_country is null or v_exp_fte is null or v_exp_policy is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The row does not carry the hire, country, contract and policy evidence it was planned from.');
  end if;
  if v_exp_hire is distinct from e.hire_date then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The hire date changed since the plan was made.');
  end if;
  if v_exp_country is distinct from e.country_code then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The employee''s country changed since the plan was made.');
  end if;
  if v_exp_fte is distinct from public.lbc_fte_signature(e.id) then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The contract (FTE) history changed since the plan was made.');
  end if;
  v_policy := public.lbc_active_leave_policy_id(e.country_code, v_txn);
  if v_policy is distinct from v_exp_policy then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The active leave policy changed since the plan was made.');
  end if;
  select plt.max_balance_days into v_cap from public.policy_leave_types plt where plt.policy_version_id = v_policy and plt.leave_type_code = 'annual';
  if v_cap is distinct from v_max then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The policy balance cap changed since the plan was made.');
  end if;

  select * into v_conf from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'annual' and status = 'current';
  select coalesce(sum(l.amount_days), 0) into v_net from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual';

  if v_conf.id is not null then
    if v_exp_conf is distinct from v_conf.id then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The confirmation changed since the plan was made.');
    end if;
    if v_conf.outcome <> 'confirmed' or v_conf.entitlement_covered is null then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The confirmation is held for review.');
    end if;
    if exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.entry_type = 'reversal' and l.reversal_of_id is null) then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'A reversal without its original entry is recorded.');
    end if;
    v_grants := public.lbc_annual_grants_after(e.id, v_conf.boundary_at);
    if v_exp_grants is null or abs(v_grants - v_exp_grants) > 0.004 then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'Grants posted since the confirmation changed since the plan was made.');
    end if;
    if v_ent is null then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The entitlement to date is missing from the row.');
    end if;
    v_owed := round(v_ent - v_conf.entitlement_covered - v_grants, 2);
    if v_owed <= 0 then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'Nothing is owed after the confirmation and the grants already posted.');
    end if;
    if v_amount > v_owed + 0.004 then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The amount is more than the entitlement earned since the confirmation.');
    end if;
  else
    -- the existing safe path for records with a valid baseline: nothing may have changed and nothing ambiguous may exist
    if v_exp_conf is not null then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The confirmation changed since the plan was made.');
    end if;
    if v_exp_count is null or v_exp_count <> (select count(*) from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual') then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The Annual Leave ledger changed since the plan was made.');
    end if;
    if exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual'
               and ((l.entry_type = 'adjustment' and l.reference_type is distinct from 'termination_settlement') or (l.entry_type = 'reversal' and l.reversal_of_id is null))) then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The balance is not confirmed and an opening balance or manual adjustment is recorded. HR must confirm it first.');
    end if;
    -- the planner's safe path only: grants already recorded, or no Annual row at all and a record created on or before hire + 2 days. Anyone else is held until HR confirms the days remaining.
    if not exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and (l.entry_type in ('accrual', 'carryover') or (l.entry_type = 'adjustment' and l.reference_type = 'termination_settlement')))
       and (exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual')
            or e.created_at > ((e.hire_date::timestamp at time zone 'UTC') + interval '2 days' - interval '1 millisecond')) then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The balance is not confirmed and nothing proves a valid starting history. HR must confirm it first.');
    end if;
  end if;

  v_post := v_amount;
  if v_max is not null then v_post := least(v_amount, greatest(0, round(v_max - v_net, 2))); end if;
  if v_post <= 0 then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The balance is already at the policy maximum.');
  end if;
  insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by, created_at, idempotency_key)
  values (e.id, 'annual', v_txn, 'accrual', v_post, 'policy_run', p_run_id, '00000000-0000-0000-0000-000000000000', clock_timestamp(), v_key)
  returning id into v_id;
  return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'posted', 'reason', case when v_post < v_amount then 'Posted, reduced to stay within the policy maximum.' else null end,
    'amount_posted', v_post, 'ledger_entry_id', v_id);
end;
$$;

-- 5. Recovery expiry batch ----------------------------------------------------------------------------------------------------------------------------------------------------
-- p_rows: [{employee_id, credit_id, days, txn_date, idempotency_key, expected_country}]
create or replace function public.comp_expiry_post_batch(p_run_id uuid, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row jsonb;
  v_out jsonb := '[]'::jsonb;
  v_res jsonb;
  v_enabled boolean;
  v_counts jsonb := jsonb_build_object('posted', 0, 'duplicate', 0, 'stale', 0, 'refused', 0);
begin
  if p_run_id is null then raise exception 'A run reference is required.'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'Rows must be an array.'; end if;
  if jsonb_array_length(p_rows) > 200 then raise exception 'At most 200 rows per batch.'; end if;
  v_enabled := coalesce(public.automation_job_enabled('comp_day_expiry'), false);
  for v_row in select x from jsonb_array_elements(p_rows) x loop
    if not v_enabled then
      v_res := jsonb_build_object('employee_id', v_row ->> 'employee_id', 'idempotency_key', v_row ->> 'idempotency_key', 'outcome', 'refused', 'reason', 'The Recovery expiry job is switched off.');
    else
      begin
        v_res := public.lbc_expiry_one(p_run_id, v_row);
      exception when others then
        v_res := jsonb_build_object('employee_id', v_row ->> 'employee_id', 'idempotency_key', v_row ->> 'idempotency_key', 'outcome', 'refused', 'reason', 'The row was rejected by the database (' || sqlstate || ').');
      end;
    end if;
    v_out := v_out || v_res;
    v_counts := jsonb_set(v_counts, array[v_res ->> 'outcome'], to_jsonb(coalesce((v_counts ->> (v_res ->> 'outcome'))::int, 0) + 1));
  end loop;
  return jsonb_build_object('run_id', p_run_id, 'enabled', v_enabled, 'counts', v_counts, 'rows', v_out);
end;
$$;

create or replace function public.lbc_expiry_one(p_run_id uuid, p_row jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_emp uuid := nullif(p_row ->> 'employee_id', '')::uuid;
  v_credit uuid := nullif(p_row ->> 'credit_id', '')::uuid;
  v_key text := nullif(btrim(coalesce(p_row ->> 'idempotency_key', '')), '');
  v_days numeric := round(coalesce((p_row ->> 'days')::numeric, 0), 2);
  v_txn date := nullif(p_row ->> 'txn_date', '')::date;
  v_exp_country text := nullif(btrim(coalesce(p_row ->> 'expected_country', '')), '');
  v_today date;
  v_lot record;
  v_id uuid;
begin
  select * into e from public.employees where id = v_emp;
  if e.id is null or v_key is null or v_credit is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'Unknown employee, credit or request reference.');
  end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));
  if exists (select 1 from public.comp_day_ledger c where c.idempotency_key = v_key) then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'duplicate', 'reason', 'Already posted.');
  end if;
  if v_exp_country is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The row does not carry the country it was planned from.');
  end if;
  if v_exp_country is distinct from e.country_code then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The employee''s country changed since the plan was made.');
  end if;
  v_today := (now() at time zone public.country_timezone(e.country_code))::date;
  if v_txn is distinct from v_today then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The employee''s local date has changed since the plan was made.');
  end if;
  if v_days <= 0 or v_days > 60 then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The amount is outside what one run may post.');
  end if;
  select x.lot_id, x.lot_remaining, x.lot_expiry, x.lot_lapsed, x.lot_suspect into v_lot from public.comp_day_replay_lots(e.id, v_today) x where x.lot_id = v_credit;
  if v_lot.lot_id is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The credit is no longer in the replayed ledger.');
  end if;
  if v_lot.lot_suspect then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The credit is held for review.');
  end if;
  if not v_lot.lot_lapsed or v_lot.lot_expiry is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The credit has not lapsed.');
  end if;
  if abs(v_lot.lot_remaining - v_days) > 0.004 then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The remaining days on the credit changed since the plan was made.');
  end if;
  insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by, created_at, idempotency_key)
  values (e.id, v_today, 'expired', -v_days, 'comp_day_expiry_sweep', v_credit, '00000000-0000-0000-0000-000000000000', clock_timestamp(), v_key)
  returning id into v_id;
  return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'posted', 'amount_posted', v_days, 'ledger_entry_id', v_id);
end;
$$;

-- No API role may call any of the service-only functions. service_role (where the platform has it) may.
revoke all on function public.automation_job_enabled(text) from public, anon, authenticated;
revoke all on function public.automation_record_run(text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.leave_accrual_post_batch(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.comp_expiry_post_batch(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.lbc_accrual_one(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.lbc_expiry_one(uuid, jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.automation_job_enabled(text) to service_role;
    grant execute on function public.automation_record_run(text, text, text, jsonb) to service_role;
    grant execute on function public.leave_accrual_post_batch(uuid, jsonb) to service_role;
    grant execute on function public.comp_expiry_post_batch(uuid, jsonb) to service_role;
  end if;
end $$;

commit;
