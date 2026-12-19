-- Leave automation, finish (row 81): the readiness review, the owner's switch protocol and the future-hire safeguard in the two posting batches. Additive, idempotent (create or replace), one transaction.
-- Changes NO existing row, resets NO switch, posts NO ledger row, registers NO scheduler. Both jobs keep whatever state they are in (OFF unless the owner switched one on).
-- WHAT THIS ADDS
--   1. public.leave_automation_readiness(): aggregate readiness (no names), the same figures for the owner's review, the cron route and the owner SQL file. Owner, service role or the database owner only.
--        eligible = active, not deleted, hired on or before today in the employee's own calendar. Future hires and non-active people are excluded WITH counts.
--        First activation (no job has ever been on: no run, no logged enable, no switch on) needs EVERY eligible person to have BOTH balances confirmed and no item in review, for either job.
--        After that a job's resume needs only that nothing is in review; the per-person hold below covers newcomers. Proposed Recovery postings for people outside the reviewed population are counted and shown.
--   2. public.owner_leave_automation_state(): per job, the switch, who/when, the last run, in one truthful state. Owner only.
--   3. public.owner_leave_automation_set(job, enable, state_version, fingerprint, review_hash, request_id): the ONLY app path that changes a switch. Owner only, serialised per job, idempotent per request
--      (a replay returns the ORIGINAL result and applies nothing, so a lost-response retry can never undo a later pause), enable needs the current state_version AND the current readiness fingerprint
--      (otherwise {status:'review_again'}, nothing changed), pause is always allowed and needs no readiness.
--   4. leave_accrual_post_batch / comp_expiry_post_batch (create or replace of the row 79 bodies): (a) FUTURE-HIRE SAFEGUARD under the existing locks: an employee without a current confirmation of that kind
--      is refused (outcome 'refused', reason_code 'confirmation_pending'), Annual and Recovery independently, including a genuine zero starter; (b) the IN-FLIGHT BOUNDARY: each batch takes a shared per-job advisory lock for its whole
--      transaction and reads the switch only after it holds it, while the owner function takes the same lock exclusively. Every other check, evidence field and idempotency rule is the row 79 text.
-- DEPENDS ON 20270124000100 (row 80). ROLLBACK: supabase/manual-sql/lvauto_90_rollback.sql (refuses once any switch change or run is recorded).
begin;

do $$
begin
  if to_regprocedure('public.lbc_assert_owner()') is null or to_regclass('public.automation_job_changes') is null then
    raise exception 'Install 20270124000100 (row 80) first. Nothing was changed.';
  end if;
end $$;

-- 1. The reviewed population ------------------------------------------------------------------------------------------------------------------------------------------------------
-- One row per ELIGIBLE employee with the two statuses. Same meaning as hr_leave_balance_status (row 79) except: Recovery days HR deliberately left undated are NOT an anomaly (they are reviewed, excluded from expiry,
-- and counted in undated_days). Internal: no grant.
create or replace function public.lbc_leave_review_rows()
returns table (employee_id uuid, company_id uuid, annual_status text, recovery_status text, undated_days numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select e.id, e.company_id,
    case when ac.id is null then 'pending' when ac.outcome = 'needs_review' or coalesce(fl.orphan, false) then 'needs_review' else 'confirmed' end,
    case when rc.id is null then 'pending' when coalesce((select r2.review_needed from public.comp_day_replay(e.id) r2), 0) > 0 then 'needs_review' else 'confirmed' end,
    case when rc.id is null then 0::numeric
         else coalesce((select sum(x.lot_remaining) from public.comp_day_replay_lots(e.id) x
                        where x.lot_source = 'unclassified_confirmation' and not exists (select 1 from public.recovery_credit_classifications cc where cc.credit_id = x.lot_id)), 0) end
  from public.employees e
  left join lateral (select c.id, c.outcome from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'annual' and c.status = 'current') ac on true
  left join lateral (select c.id from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'recovery' and c.status = 'current') rc on true
  left join lateral (select bool_or(l.entry_type = 'reversal' and l.reversal_of_id is null) as orphan from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual') fl on true
  where e.deleted_at is null and e.employment_status::text = 'active'
    and e.hire_date <= (now() at time zone public.country_timezone(e.country_code))::date;
$$;
revoke all on function public.lbc_leave_review_rows() from public, anon, authenticated;

create or replace function public.lbc_readiness_compute()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_elig int; v_both int; v_pa int; v_pr int; v_nr int; v_undated numeric; v_companies int; v_sig text;
  v_future int; v_notactive int;
  v_out int; v_out_days numeric; v_out_susp int;
  v_first boolean; v_anom int; v_left int;
  v_jobs jsonb := '{}'::jsonb; s record; v_reasons jsonb; v_base jsonb; v_fp text;
begin
  select count(*), count(*) filter (where r.annual_status = 'confirmed' and r.recovery_status = 'confirmed'), count(*) filter (where r.annual_status = 'pending'),
         count(*) filter (where r.recovery_status = 'pending'), count(*) filter (where r.annual_status = 'needs_review' or r.recovery_status = 'needs_review'),
         coalesce(sum(r.undated_days), 0), count(distinct r.company_id),
         md5(coalesce(string_agg(r.employee_id::text || r.annual_status || r.recovery_status || r.undated_days::text, ',' order by r.employee_id), ''))
    into v_elig, v_both, v_pa, v_pr, v_nr, v_undated, v_companies, v_sig
  from public.lbc_leave_review_rows() r;

  select count(*) filter (where e.employment_status::text = 'active' and e.hire_date > (now() at time zone public.country_timezone(e.country_code))::date),
         count(*) filter (where e.employment_status::text <> 'active')
    into v_future, v_notactive
  from public.employees e where e.deleted_at is null;

  -- Recovery scans ledger history beyond the active directory: proposed expiry postings (lapsed, not held) for people who are NOT in the reviewed population and have no current Recovery confirmation.
  select count(*) filter (where not x.suspect), coalesce(sum(x.rem) filter (where not x.suspect), 0), count(*) filter (where x.suspect)
    into v_out, v_out_days, v_out_susp
  from (
    select l.lot_remaining as rem, l.lot_suspect as suspect
    from public.employees e
    cross join lateral public.comp_day_replay_lots(e.id, (now() at time zone public.country_timezone(e.country_code))::date) l
    where e.id not in (select rr.employee_id from public.lbc_leave_review_rows() rr)
      and not exists (select 1 from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'recovery' and c.status = 'current')
      and l.lot_remaining > 0 and (l.lot_suspect or (l.lot_lapsed and l.lot_expiry is not null))
  ) x;

  v_first := not exists (select 1 from public.automation_job_runs)
         and not exists (select 1 from public.automation_job_changes c where c.action in ('enable', 'sql_enable'))
         and not exists (select 1 from public.automation_job_settings st where st.enabled);
  v_anom := v_nr + v_out_susp;
  v_left := v_elig - v_both;

  v_base := jsonb_build_object(
    'eligible', v_elig, 'confirmed_both', v_both, 'left', v_left, 'pending_annual', v_pa, 'pending_recovery', v_pr, 'needs_review', v_nr, 'companies', v_companies,
    'excluded', jsonb_build_array(jsonb_build_object('reason', 'future_hire', 'count', v_future), jsonb_build_object('reason', 'not_active', 'count', v_notactive)),
    'posting_outside_reviewed', jsonb_build_object('annual', 0, 'recovery', v_out, 'recovery_days', v_out_days, 'held_for_review', v_out_susp),
    'intentionally_undated_days_excluded', v_undated, 'anomalies', v_anom, 'first_activation', v_first);
  -- The fingerprint covers everything the owner reviewed (counts, WHO is in which state, the calendar day) but not a job's own switch: that is the separate state_version.
  v_fp := md5(jsonb_build_object('population', v_base, 'who', v_sig, 'day', to_char(now() at time zone 'utc', 'YYYY-MM-DD'))::text);

  for s in select job_key, enabled, state_version from public.automation_job_settings order by job_key loop
    v_reasons := '[]'::jsonb;
    if v_first then
      if v_left > 0 then v_reasons := v_reasons || to_jsonb(v_both::text || ' of ' || v_elig::text || ' people have both balances confirmed; ' || v_left::text || ' left.'::text); end if;
      if v_pa > 0 then v_reasons := v_reasons || to_jsonb(v_pa::text || case when v_pa = 1 then ' person has' else ' people have' end || ' no Annual Leave confirmation yet.'); end if;
      if v_pr > 0 then v_reasons := v_reasons || to_jsonb(v_pr::text || case when v_pr = 1 then ' person has' else ' people have' end || ' no Recovery Leave confirmation yet.'); end if;
    end if;
    if v_anom > 0 then v_reasons := v_reasons || to_jsonb(v_anom::text || case when v_anom = 1 then ' item needs' else ' items need' end || ' HR review first.'); end if;
    v_jobs := v_jobs || jsonb_build_object(s.job_key, jsonb_build_object('enabled', s.enabled, 'state_version', s.state_version, 'ready', jsonb_array_length(v_reasons) = 0, 'reasons', v_reasons));
  end loop;
  return v_base || jsonb_build_object('jobs', v_jobs, 'fingerprint', v_fp);
end;
$$;
revoke all on function public.lbc_readiness_compute() from public, anon, authenticated;

-- Owner, service role (the cron routes) or the database owner. Not HR, not any other signed-in user, not anon.
create or replace function public.leave_automation_readiness()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    perform public.lbc_assert_owner();
  elsif coalesce(auth.role(), '') in ('anon', 'authenticated') then
    raise exception 'Only the system owner may do this.' using errcode = '42501';
  end if;
  return public.lbc_readiness_compute();
end;
$$;
revoke all on function public.leave_automation_readiness() from public, anon;
grant execute on function public.leave_automation_readiness() to authenticated;

-- 2. Owner state ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.owner_leave_automation_state()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  s record;
  r record;
  c record;
  v_state text;
  v_jobs jsonb := '[]'::jsonb;
  v_last jsonb;
  v_chg jsonb;
begin
  perform public.lbc_assert_owner();
  for s in select * from public.automation_job_settings order by job_key loop
    select * into r from public.automation_job_runs x where x.job_key = s.job_key and x.outcome <> 'disabled' order by x.finished_at desc limit 1;
    select * into c from public.automation_job_changes x where x.job_key = s.job_key order by x.at desc limit 1;
    v_last := case when r.id is null then null
      else jsonb_build_object('status', r.outcome, 'reason_code', r.reason, 'counts', coalesce(r.counts, '{}'::jsonb) - 'by_company', 'at', r.finished_at) end;
    v_chg := case when c.id is null then null else jsonb_build_object('action', c.action, 'actor_label', c.actor_label, 'at', c.at) end;
    v_state := case
      when not s.enabled then 'disabled'
      when s.enabled_at is null then 'unknown'
      when r.id is null or r.finished_at < s.enabled_at then 'enabled_awaiting_first_run'
      when r.outcome = 'success' then 'last_ok'
      when r.outcome = 'partial' then 'last_partial'
      when r.outcome = 'failed' then 'last_failed'
      else 'unknown' end;
    v_jobs := v_jobs || jsonb_build_object('job', s.job_key, 'enabled', s.enabled, 'state', v_state, 'state_version', s.state_version, 'enabled_at', s.enabled_at, 'last_change', v_chg, 'last_run', v_last);
  end loop;
  return jsonb_build_object('operator', true, 'jobs', v_jobs);
end;
$$;
revoke all on function public.owner_leave_automation_state() from public, anon;
grant execute on function public.owner_leave_automation_state() to authenticated;

-- 3. The switch protocol --------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.owner_leave_automation_set(p_job text, p_enable boolean, p_state_version integer, p_readiness_fingerprint text, p_review_hash text, p_request_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid;
  v_label text;
  s public.automation_job_settings%rowtype;
  v_prev public.automation_job_changes%rowtype;
  v_ready jsonb;
  v_job jsonb;
  v_res jsonb;
  v_status text;
begin
  v_actor := public.lbc_assert_owner();
  if p_job is null or p_job not in ('leave_accrual', 'comp_day_expiry') then raise exception 'Unknown automation job.'; end if;
  if p_enable is null or p_request_id is null then raise exception 'A request reference is required.'; end if;
  -- One change at a time per job. A batch that is posting holds the shared side of this lock: a pause waits for it to finish, a later batch sees the new state.
  perform pg_advisory_xact_lock(hashtext('automation_job:' || p_job));

  -- A replay returns the ORIGINAL result and applies nothing, however much has changed since.
  select * into v_prev from public.automation_job_changes where request_id = p_request_id;
  if found then
    if v_prev.job_key <> p_job or v_prev.actor_user_id is distinct from v_actor or (v_prev.action = 'enable') <> p_enable then
      raise exception 'This request reference was already used for a different change.' using errcode = '22023';
    end if;
    return v_prev.resulting_state || jsonb_build_object('replayed', true);
  end if;

  select * into s from public.automation_job_settings where job_key = p_job;
  if s.job_key is null then raise exception 'The leave automation switches are not installed.'; end if;
  select coalesce(nullif(btrim(pr.full_name), ''), pr.email) into v_label from public.profiles pr where pr.id = v_actor;
  perform set_config('lvauto.in_owner_fn', 'on', true);

  if not p_enable then
    -- Pause: always allowed, no readiness, no previews, no history.
    if s.enabled then
      update public.automation_job_settings set enabled = false, enabled_at = null, enabled_by = null, note = 'paused by the owner in the app', updated_at = now() where job_key = p_job;
      v_status := 'paused';
    else
      v_status := 'already_off';
    end if;
    select * into s from public.automation_job_settings where job_key = p_job;
    v_res := jsonb_build_object('status', v_status, 'job', p_job, 'enabled', false, 'state_version', s.state_version, 'request_id', p_request_id);
    insert into public.automation_job_changes (job_key, action, actor_user_id, actor_label, request_id, readiness_fingerprint, review_hash, resulting_state)
    values (p_job, 'pause', v_actor, v_label, p_request_id, p_readiness_fingerprint, p_review_hash, v_res);
    return v_res;
  end if;

  if s.enabled then
    v_res := jsonb_build_object('status', 'already_on', 'job', p_job, 'enabled', true, 'state_version', s.state_version, 'request_id', p_request_id);
    insert into public.automation_job_changes (job_key, action, actor_user_id, actor_label, request_id, readiness_fingerprint, review_hash, resulting_state)
    values (p_job, 'enable', v_actor, v_label, p_request_id, p_readiness_fingerprint, p_review_hash, v_res);
    return v_res;
  end if;

  -- Enable: recomputed NOW, under the lock. Anything that moved since the owner's review means review again, and nothing changes.
  v_ready := public.lbc_readiness_compute();
  v_job := v_ready -> 'jobs' -> p_job;
  if p_state_version is distinct from s.state_version or p_readiness_fingerprint is distinct from (v_ready ->> 'fingerprint') then
    return jsonb_build_object('status', 'review_again', 'job', p_job, 'enabled', false, 'state_version', s.state_version, 'readiness', v_ready);
  end if;
  if not coalesce((v_job ->> 'ready')::boolean, false) then
    return jsonb_build_object('status', 'not_ready', 'job', p_job, 'enabled', false, 'state_version', s.state_version, 'reasons', v_job -> 'reasons', 'readiness', v_ready);
  end if;
  if nullif(btrim(coalesce(p_review_hash, '')), '') is null then raise exception 'A review reference is required to switch a job on.'; end if;
  update public.automation_job_settings set enabled = true, enabled_at = now(), enabled_by = v_label, note = 'enabled by the owner in the app', updated_at = now() where job_key = p_job;
  select * into s from public.automation_job_settings where job_key = p_job;
  v_res := jsonb_build_object('status', 'enabled', 'job', p_job, 'enabled', true, 'state_version', s.state_version, 'request_id', p_request_id);
  insert into public.automation_job_changes (job_key, action, actor_user_id, actor_label, request_id, readiness_fingerprint, review_hash, resulting_state)
  values (p_job, 'enable', v_actor, v_label, p_request_id, p_readiness_fingerprint, p_review_hash, v_res);
  return v_res;
end;
$$;
revoke all on function public.owner_leave_automation_set(text, boolean, integer, text, text, uuid) from public, anon;
grant execute on function public.owner_leave_automation_set(text, boolean, integer, text, text, uuid) to authenticated;

-- 4. Posting batches: the row 79 bodies with the safeguard and the in-flight boundary ----------------------------------------------------------------------------------------------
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
  v_counts jsonb := jsonb_build_object('posted', 0, 'duplicate', 0, 'stale', 0, 'refused', 0, 'confirmation_pending', 0);
begin
  if p_run_id is null then raise exception 'A run reference is required.'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'Rows must be an array.'; end if;
  if jsonb_array_length(p_rows) > 200 then raise exception 'At most 200 rows per batch.'; end if;
  -- IN-FLIGHT BOUNDARY: a batch holds the SHARED job lock for its whole transaction and reads the switch only after it has the lock. A pause (exclusive lock) waits for a batch that already
  -- checked ON and let it finish; a batch that starts after the pause committed reads OFF and refuses every row. Nothing already posted is ever reversed.
  perform pg_advisory_xact_lock_shared(hashtext('automation_job:leave_accrual'));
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
    if v_res ->> 'reason_code' = 'confirmation_pending' then v_counts := jsonb_set(v_counts, '{confirmation_pending}', to_jsonb(coalesce((v_counts ->> 'confirmation_pending')::int, 0) + 1)); end if;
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
  -- FUTURE-HIRE SAFEGUARD (row 81): an active employee WITHOUT a current Annual confirmation is held for Annual only, whatever the ledger looks like (including a genuine zero starter).
  -- Recovery is independent. The branch below that handled an unconfirmed employee (the row 79 'safe path') is therefore no longer reachable; it is kept unchanged.
  if v_conf.id is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason_code', 'confirmation_pending', 'reason', 'Held: the Annual Leave balance is not confirmed yet (confirmation_pending).');
  end if;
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
  v_counts jsonb := jsonb_build_object('posted', 0, 'duplicate', 0, 'stale', 0, 'refused', 0, 'confirmation_pending', 0);
begin
  if p_run_id is null then raise exception 'A run reference is required.'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'Rows must be an array.'; end if;
  if jsonb_array_length(p_rows) > 200 then raise exception 'At most 200 rows per batch.'; end if;
  -- IN-FLIGHT BOUNDARY: a batch holds the SHARED job lock for its whole transaction and reads the switch only after it has the lock. A pause (exclusive lock) waits for a batch that already
  -- checked ON and let it finish; a batch that starts after the pause committed reads OFF and refuses every row. Nothing already posted is ever reversed.
  perform pg_advisory_xact_lock_shared(hashtext('automation_job:comp_day_expiry'));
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
    if v_res ->> 'reason_code' = 'confirmation_pending' then v_counts := jsonb_set(v_counts, '{confirmation_pending}', to_jsonb(coalesce((v_counts ->> 'confirmation_pending')::int, 0) + 1)); end if;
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
  -- FUTURE-HIRE SAFEGUARD (row 81): no current Recovery confirmation, no expiry posting (an employee outside the reviewed population, a leaver never reviewed, a new hire HR has not confirmed).
  -- Annual is independent. A credit HR deliberately left undated stays undated (it never expires) and is not a pending confirmation.
  if not exists (select 1 from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'recovery' and c.status = 'current') then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason_code', 'confirmation_pending', 'reason', 'Held: the Recovery Leave balance is not confirmed yet (confirmation_pending).');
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
-- Grants stay exactly as row 79 left them (create or replace keeps them); asserted again so a reinstall can never widen them.
revoke all on function public.leave_accrual_post_batch(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.comp_expiry_post_batch(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.lbc_accrual_one(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.lbc_expiry_one(uuid, jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.leave_accrual_post_batch(uuid, jsonb) to service_role;
    grant execute on function public.comp_expiry_post_batch(uuid, jsonb) to service_role;
    grant execute on function public.leave_automation_readiness() to service_role;
  end if;
end $$;

commit;
