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
--      (otherwise {status:'review_again'}, nothing changed) AND an unconsumed server-recorded review of the same owner, job, version, readiness and effect hash; pause is always allowed and needs no readiness or review.
--   0. public.lbc_employee_in_scope(employee): the ONE scope rule (active, not deleted, hire date reached on the country's local date) used by the review, the readiness and BOTH posting batches (re-read under the employee locks at write time).
--      An out-of-scope row is refused with reason_code 'not_in_scope' (a hold, counted under counts.not_in_scope, never a failure) whatever its confirmation state.
--   0b. public.automation_job_reviews + public.leave_automation_record_review(): PROOF OF A GENUINE REVIEW. The web server (service role only) records the review it showed the owner; enabling needs an unconsumed review of the same owner, job,
--      state version, readiness fingerprint and effect hash (recorded within 30 minutes, same UTC day). A typed or invented review reference no longer enables anything.
--   0c. hr_leave_balance_status / lbc_facts re-issued: Recovery with ONLY deliberately undated, reviewed credits is 'confirmed' (the same rule the review uses). Genuine unresolved history stays 'needs_review'.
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

-- 0. The ONE scope rule --------------------------------------------------------------------------------------------------------------------------------------------------------------
-- In scope = not deleted AND employment_status 'active' AND hire date reached on the employee's own calendar date. Used by lbc_leave_review_rows, lbc_readiness_compute and (under the employee locks, at write time) by both posting
-- batches. Internal: no grant.
create or replace function public.lbc_employee_in_scope(p_employee uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.employees e
    where e.id = p_employee and e.deleted_at is null and e.employment_status::text = 'active'
      and e.hire_date <= (now() at time zone public.country_timezone(e.country_code))::date);
$$;
revoke all on function public.lbc_employee_in_scope(uuid) from public, anon, authenticated;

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
  where public.lbc_employee_in_scope(e.id);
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
  v_out int; v_out_lots int; v_out_days numeric; v_out_susp int;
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

  -- OUTSIDE THE SCOPE (any employment state, deleted or not, any confirmation state INCLUDING a current Recovery confirmation): people whose lapsed Recovery credits a run would otherwise expire. recovery = DISTINCT PEOPLE,
  -- recovery_lots = lots, recovery_days = days. Suspect lots are not proposed postings: they are held for review (held_for_review). None of these is ever posted (the batch refuses them as not_in_scope) but each blocks enabling,
  -- so the owner sees them. ANNUAL is a proven invariant 0: the planner loads only people in scope and the batch refuses an out-of-scope Annual row (RLS test leave_automation_scope A1/A2). A "would be due" count would flag every
  -- leaver with an old confirmation forever, so it is deliberately not computed.
  select count(distinct x.emp) filter (where not x.suspect), count(*) filter (where not x.suspect), coalesce(sum(x.rem) filter (where not x.suspect), 0), count(*) filter (where x.suspect)
    into v_out, v_out_lots, v_out_days, v_out_susp
  from (
    select e.id as emp, l.lot_remaining as rem, l.lot_suspect as suspect
    from public.employees e
    cross join lateral public.comp_day_replay_lots(e.id, (now() at time zone public.country_timezone(e.country_code))::date) l
    where not public.lbc_employee_in_scope(e.id)
      and exists (select 1 from public.comp_day_ledger c where c.employee_id = e.id)
      and l.lot_remaining > 0 and (l.lot_suspect or (l.lot_lapsed and l.lot_expiry is not null))
  ) x;

  v_first := not exists (select 1 from public.automation_job_runs)
         and not exists (select 1 from public.automation_job_changes c where c.action in ('enable', 'sql_enable'))
         and not exists (select 1 from public.automation_job_settings st where st.enabled);
  v_anom := v_nr + v_out_susp + v_out;
  v_left := v_elig - v_both;

  v_base := jsonb_build_object(
    'eligible', v_elig, 'confirmed_both', v_both, 'left', v_left, 'pending_annual', v_pa, 'pending_recovery', v_pr, 'needs_review', v_nr, 'companies', v_companies,
    'excluded', jsonb_build_array(jsonb_build_object('reason', 'future_hire', 'count', v_future), jsonb_build_object('reason', 'not_active', 'count', v_notactive)),
    'posting_outside_reviewed', jsonb_build_object('annual', 0, 'recovery', v_out, 'recovery_lots', v_out_lots, 'recovery_days', v_out_days, 'held_for_review', v_out_susp),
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
    if v_nr + v_out_susp > 0 then v_reasons := v_reasons || to_jsonb((v_nr + v_out_susp)::text || case when v_nr + v_out_susp = 1 then ' item needs' else ' items need' end || ' HR review first.'); end if;
    if v_out > 0 then
      v_reasons := v_reasons || to_jsonb(v_out::text || case when v_out = 1 then ' person who is' else ' people who are' end || ' no longer active (or ' || case when v_out = 1 then 'has' else 'have' end || ' not started) '
        || case when v_out = 1 then 'has ' else 'have ' end || trim_scale(v_out_days)::text || ' Recovery days that would expire; they will not be posted.');
    end if;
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

-- 1b. Proof of a genuine server review -------------------------------------------------------------------------------------------------------------------------------------------------
-- The web server records the review it computed and showed the owner. The owner function below enables a job ONLY against one of these rows, so a hand-typed or invented review reference enables nothing.
-- Closed to every API role (RLS on, no grant): only the two functions touch it.
create table if not exists public.automation_job_reviews (
  id                    uuid primary key default gen_random_uuid(),
  job_key               text not null check (job_key in ('leave_accrual', 'comp_day_expiry')),
  actor_user_id         uuid not null,
  state_version         integer not null,
  readiness_fingerprint text not null,
  effect_hash           text not null,
  review_day            date not null,
  created_at            timestamptz not null default now(),
  authorised_at         timestamptz,
  consumed_at           timestamptz
);
alter table public.automation_job_reviews add column if not exists authorised_at timestamptz;
create index if not exists automation_job_reviews_lookup on public.automation_job_reviews (job_key, actor_user_id, created_at desc);
alter table public.automation_job_reviews enable row level security;
revoke all on public.automation_job_reviews from public, anon, authenticated;

-- SERVICE ROLE ONLY. p_actor is the owner's user id taken by the server from the verified user session (never from the client). This function cannot see a browser session (a service call carries none), so it checks everything about the
-- ACCOUNT that can be checked without one (active operator, active profile, global System Administrator); the live-session check (pay_session_active) is repeated at ENABLE, under the owner's own call.
-- Anything that no longer matches the current switch version or readiness answers review_again and records nothing.
create or replace function public.leave_automation_record_review(p_actor uuid, p_job text, p_state_version integer, p_readiness_fingerprint text, p_effect_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  s public.automation_job_settings%rowtype;
  v_fp text;
  v_id uuid;
begin
  if p_actor is null or not exists (
       select 1 from public.leave_automation_operators o
       join public.profiles p on p.id = o.user_id
       where o.user_id = p_actor and o.active and p.is_active and p.account_status = 'active'
         and exists (select 1 from public.user_roles ur where ur.user_id = o.user_id and ur.role = 'sys_admin' and ur.company_id is null and ur.country_code is null and ur.revoked_at is null)) then
    raise exception 'Only the system owner may do this.' using errcode = '42501';
  end if;
  if p_job is null or p_job not in ('leave_accrual', 'comp_day_expiry') then raise exception 'Unknown automation job.'; end if;
  if nullif(btrim(coalesce(p_effect_hash, '')), '') is null or length(p_effect_hash) > 200 then raise exception 'A review reference is required.'; end if;
  select * into s from public.automation_job_settings where job_key = p_job;
  if s.job_key is null then raise exception 'The leave automation switches are not installed.'; end if;
  v_fp := public.lbc_readiness_compute() ->> 'fingerprint';
  if p_state_version is distinct from s.state_version or p_readiness_fingerprint is distinct from v_fp then
    return jsonb_build_object('status', 'review_again');
  end if;
  insert into public.automation_job_reviews (job_key, actor_user_id, state_version, readiness_fingerprint, effect_hash, review_day)
  values (p_job, p_actor, s.state_version, v_fp, p_effect_hash, (now() at time zone 'utc')::date)
  returning id into v_id;
  return jsonb_build_object('status', 'recorded', 'review_id', v_id);
end;
$$;
revoke all on function public.leave_automation_record_review(uuid, text, integer, text, text) from public, anon, authenticated;

-- SERVICE ROLE ONLY. The FINAL DECISION step: called by the web server at the moment the owner presses Enable or Resume, AFTER it has recomputed the planned effect now and found it equal to the reviewed one. It stamps the matching, unconsumed,
-- still-valid review as authorised. The owner function below refuses an enable whose review was not authorised within the last 2 minutes, so an old review (or a direct call by the signed-in owner, who cannot call this) cannot enable a job after the
-- material inputs (for example which dated credit is due) changed underneath it. Nothing here duplicates the planner: the planner's answer arrives as the effect hash.
create or replace function public.leave_automation_authorise_review(p_actor uuid, p_job text, p_state_version integer, p_readiness_fingerprint text, p_effect_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  s public.automation_job_settings%rowtype;
  v_fp text;
  v_id uuid;
begin
  if p_actor is null or not exists (
       select 1 from public.leave_automation_operators o
       join public.profiles p on p.id = o.user_id
       where o.user_id = p_actor and o.active and p.is_active and p.account_status = 'active'
         and exists (select 1 from public.user_roles ur where ur.user_id = o.user_id and ur.role = 'sys_admin' and ur.company_id is null and ur.country_code is null and ur.revoked_at is null)) then
    raise exception 'Only the system owner may do this.' using errcode = '42501';
  end if;
  if p_job is null or p_job not in ('leave_accrual', 'comp_day_expiry') then raise exception 'Unknown automation job.'; end if;
  select * into s from public.automation_job_settings where job_key = p_job;
  if s.job_key is null then raise exception 'The leave automation switches are not installed.'; end if;
  v_fp := public.lbc_readiness_compute() ->> 'fingerprint';
  if p_state_version is distinct from s.state_version or p_readiness_fingerprint is distinct from v_fp then
    return jsonb_build_object('status', 'review_again');
  end if;
  select r.id into v_id from public.automation_job_reviews r
  where r.effect_hash = p_effect_hash and r.actor_user_id = p_actor and r.job_key = p_job and r.state_version = s.state_version and r.readiness_fingerprint = v_fp
    and r.consumed_at is null and r.created_at > now() - interval '30 minutes' and r.review_day = (now() at time zone 'utc')::date
  order by r.created_at desc limit 1
  for update;
  if v_id is null then return jsonb_build_object('status', 'review_again'); end if;
  update public.automation_job_reviews set authorised_at = now() where id = v_id;
  return jsonb_build_object('status', 'authorised', 'review_id', v_id);
end;
$$;
revoke all on function public.leave_automation_authorise_review(uuid, text, integer, text, text) from public, anon, authenticated;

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
  v_review uuid;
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
  -- PROOF OF A GENUINE REVIEW: an unconsumed review recorded by the server (leave_automation_record_review) for THIS owner, THIS job, the CURRENT state version and readiness fingerprint and exactly this effect hash, within 30 minutes
  -- and on the same UTC day. No such row (nothing recorded, a typed string, another job's hash, another owner's review, an older state, different rows with the same totals): review again, nothing changes. Consumed here, once.
  select r.id into v_review from public.automation_job_reviews r
  where p_review_hash is not null and r.effect_hash = p_review_hash and r.actor_user_id = v_actor and r.job_key = p_job and r.state_version = s.state_version
    and r.readiness_fingerprint = (v_ready ->> 'fingerprint') and r.consumed_at is null and r.created_at > now() - interval '30 minutes' and r.review_day = (now() at time zone 'utc')::date
    and r.authorised_at is not null and r.authorised_at > now() - interval '2 minutes'
  order by r.created_at desc limit 1
  for update;
  if v_review is null then
    return jsonb_build_object('status', 'review_again', 'job', p_job, 'enabled', false, 'state_version', s.state_version, 'readiness', v_ready);
  end if;
  update public.automation_job_reviews set consumed_at = now() where id = v_review;
  update public.automation_job_settings set enabled = true, enabled_at = now(), enabled_by = v_label, note = 'enabled by the owner in the app', updated_at = now() where job_key = p_job;
  select * into s from public.automation_job_settings where job_key = p_job;
  v_res := jsonb_build_object('status', 'enabled', 'job', p_job, 'enabled', true, 'state_version', s.state_version, 'request_id', p_request_id, 'review_id', v_review);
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
  v_counts jsonb := jsonb_build_object('posted', 0, 'duplicate', 0, 'stale', 0, 'refused', 0, 'confirmation_pending', 0, 'not_in_scope', 0);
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
    if v_res ->> 'reason_code' = 'not_in_scope' then v_counts := jsonb_set(v_counts, '{not_in_scope}', to_jsonb(coalesce((v_counts ->> 'not_in_scope')::int, 0) + 1)); end if;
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
  select * into e from public.employees where id = v_emp;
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
  -- SCOPE (row 81, corrections): re-read UNDER the employee locks at write time. Deleted, not active or not started yet (whatever the confirmation state): held, nothing is posted, never a failure.
  if not public.lbc_employee_in_scope(e.id) then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason_code', 'not_in_scope', 'reason', 'Held: the employee is no longer active, was removed, or has not started yet (not_in_scope).');
  end if;
  if e.employment_status <> 'active' then -- unreachable since the scope rule above (kept as in row 79)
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
  v_counts jsonb := jsonb_build_object('posted', 0, 'duplicate', 0, 'stale', 0, 'refused', 0, 'confirmation_pending', 0, 'not_in_scope', 0);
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
    if v_res ->> 'reason_code' = 'not_in_scope' then v_counts := jsonb_set(v_counts, '{not_in_scope}', to_jsonb(coalesce((v_counts ->> 'not_in_scope')::int, 0) + 1)); end if;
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
  -- SCOPE (row 81, corrections): re-read UNDER the employee locks at write time. A leaver, a deleted employee or a future starter is held whatever their confirmation state; nothing is posted, never a failure.
  if not public.lbc_employee_in_scope(e.id) then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason_code', 'not_in_scope', 'reason', 'Held: the employee is no longer active, was removed, or has not started yet (not_in_scope).');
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
revoke all on function public.leave_automation_record_review(uuid, text, integer, text, text) from public, anon, authenticated;
revoke all on function public.leave_automation_authorise_review(uuid, text, integer, text, text) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.leave_accrual_post_batch(uuid, jsonb) to service_role;
    grant execute on function public.comp_expiry_post_batch(uuid, jsonb) to service_role;
    grant execute on function public.leave_automation_readiness() to service_role;
    grant execute on function public.leave_automation_record_review(uuid, text, integer, text, text) to service_role;
    grant execute on function public.leave_automation_authorise_review(uuid, text, integer, text, text) to service_role;
  end if;
end $$;

-- 6. One Recovery status (HR list, card and owner population agree) ------------------------------------------------------------------------------------------------------------------------
-- Same rule lbc_leave_review_rows uses: once a CURRENT Recovery confirmation exists, undated days HR deliberately left undated (acknowledge_unclassified) are reviewed: they stay spendable, are excluded from automatic expiry and are NOT an open
-- item. Recovery is needs_review only for genuine unresolved history (comp_day_replay review_needed > 0: ambiguous placement, unsettled linked debts and the like). No date is ever invented. Same signatures, grants, access and company
-- scope as before; the only differences from row 79 (hr_leave_balance_status) and row 77 (lbc_facts) are the removed 'undated credits are needs_review' branches below.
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
         when coalesce((select r2.review_needed from public.comp_day_replay(e.id) r2), 0) > 0 then 'needs_review'
         else 'confirmed' end,
    case when rc.id is null then 'No Recovery Leave confirmation is recorded yet.'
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
  v_fut_detail jsonb;
  v_any_annual boolean;
  v_grants_hist boolean;
  v_safe boolean := false;
  v_job_a boolean;
  v_job_r boolean;
  v_held text;
  v_has_conf boolean;
  v_later_a date;
  v_later_r date;
begin
  select * into e from public.employees where id = p_employee_id and deleted_at is null;
  if e.id is null then return null; end if;
  select legal_name into v_company from public.companies where id = e.company_id;
  v_today := (now() at time zone public.country_timezone(e.country_code))::date;

  select not exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual')
         and not exists (select 1 from public.leave_requests r where r.employee_id = e.id and r.deleted_at is null and r.leave_type_code = 'annual')
         and e.created_at <= ((e.hire_date::timestamp at time zone 'UTC') + interval '2 days' - interval '1 millisecond')
    into v_fresh_candidate;
  -- The joining-date default belongs to the FIRST-TIME flow only: a fresh candidate with no confirmation of either kind, current or superseded. After any confirmation (even a 0/0 that posted nothing) the default is employee-local today.
  select exists (select 1 from public.leave_balance_confirmations c where c.employee_id = e.id) into v_has_conf;
  v_through := coalesce(p_through, case when v_fresh_candidate and not v_has_conf and e.hire_date <= v_today then e.hire_date else v_today end);
  -- the latest date any confirmation of each kind was made through: a date before it cannot be rebuilt (that confirmation's postings would show as an earlier balance)
  select max(c.confirmed_through) filter (where c.leave_kind = 'annual'), max(c.confirmed_through) filter (where c.leave_kind = 'recovery') into v_later_a, v_later_r
    from public.leave_balance_confirmations c where c.employee_id = e.id;

  select exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and coalesce(l.reference_type, '') <> 'balance_confirmation'),
         exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.reference_type = 'opening_balance'),
         exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.entry_type = 'adjustment'
                   and l.reference_type is distinct from 'opening_balance' and l.reference_type is distinct from 'balance_confirmation' and l.reference_type is distinct from 'termination_settlement'),
         exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.entry_type = 'reversal' and l.reversal_of_id is null),
         (select coalesce(sum(l.amount_days), 0) from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual')
    into v_has_hist, v_has_open, v_has_untag, v_orphan, v_net;
  v_fut_detail := public.lbc_annual_future_detail(e.id, v_through);
  v_future := (v_fut_detail ->> 'future')::numeric;
  select coalesce(sum(r.total_days), 0) into v_pending from public.leave_requests r
    where r.employee_id = e.id and r.deleted_at is null and r.leave_type_code = 'annual' and r.status in ('submitted', 'pending_approval');

  -- reconstructable: a past date only when nothing was posted after it (other than the confirmation's own rows) and any leave spanning it can be recounted
  if v_through > v_today then
    v_a_recon := false; v_a_note := 'The confirmation date cannot be in the future.';
  elsif v_through < e.hire_date then
    v_a_recon := false; v_a_note := 'The confirmation date cannot be before the hire date: nothing accrues before employment.';
  elsif v_later_a is not null and v_later_a > v_through then
    v_a_recon := false; v_a_note := 'A later confirmation (through ' || v_later_a::text || ') already exists, so the balance on that earlier day cannot be rebuilt: the later confirmation''s postings would show as an earlier balance. Confirm the figure the person has today instead.';
  elsif v_through < v_today and exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and coalesce(l.reference_type, '') <> 'balance_confirmation'
                                          and (l.created_at at time zone public.country_timezone(e.country_code))::date > v_through) then
    v_a_recon := false; v_a_note := 'Annual Leave was recorded after that date, so the balance on that day cannot be rebuilt reliably. Confirm the figure the person has today instead.';
  elsif v_future is null then
    v_a_recon := false; v_a_note := coalesce(v_fut_detail ->> 'refuse', 'An approved leave request spans that date and its days after it cannot be counted. Choose a date outside that leave, or confirm after it ends.');
  end if;

  select * into v_a_cur from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'annual' and status = 'current';
  select exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual'),
         exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual'
                   and (l.entry_type in ('accrual', 'carryover') or (l.entry_type = 'adjustment' and l.reference_type = 'termination_settlement')))
    into v_any_annual, v_grants_hist;
  -- The accrual planner's own safe path for an UNCONFIRMED employee (annualAccrualPlanner.ts): nothing ambiguous on the ledger, and either grants already recorded or no ledger row at all with the record created on or
  -- before hire + 2 days. Everyone else is held until HR confirms the days remaining.
  v_safe := v_a_cur.id is null and not v_has_open and not v_has_untag and not v_orphan
            and (v_grants_hist or (not v_any_annual and e.created_at <= ((e.hire_date::timestamp at time zone 'UTC') + interval '2 days' - interval '1 millisecond')));
  if to_regclass('public.automation_job_settings') is not null then
    execute 'select s.enabled from public.automation_job_settings s where s.job_key = ''leave_accrual''' into v_job_a;
    execute 'select s.enabled from public.automation_job_settings s where s.job_key = ''comp_day_expiry''' into v_job_r;
  end if;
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
  elsif v_later_r is not null and v_later_r > v_through then
    v_r_recon := false; v_r_note := 'A later confirmation (through ' || v_later_r::text || ') already exists, so the balance on that earlier day cannot be rebuilt: the later confirmation''s postings would show as an earlier balance. Confirm the figure the person has today instead.';
  elsif v_through < v_today and exists (select 1 from public.comp_day_ledger c where c.employee_id = e.id and coalesce(c.reference_type, '') <> 'balance_confirmation'
                                          and (c.created_at at time zone public.country_timezone(e.country_code))::date > v_through) then
    v_r_recon := false; v_r_note := 'Recovery Leave was recorded after that date, so the balance on that day cannot be rebuilt reliably. Confirm the figure the person has today instead.';
  end if;

  select * into v_r_cur from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'recovery' and status = 'current';
  if v_r_cur.id is null then
    v_r_status := 'pending';
    v_r_reasons := array['No Recovery Leave confirmation is recorded yet.'];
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

  v_held := case when v_has_open then 'an opening balance is recorded and it is remaining days, not days granted to date'
                 when v_has_untag then 'a manual adjustment without a known source is recorded'
                 when v_orphan then 'a reversal without the entry it reverses is recorded'
                 else 'there is no grant history and nothing on this record proves it was created at the start date' end;
  v_next_a := case
    when v_a_status = 'confirmed' then 'A saved confirmation is a stored baseline, not an active job. '
        || case when v_job_a is null then 'The monthly accrual job is not installed. ' when v_job_a then 'The monthly accrual job is switched on. ' else 'The monthly accrual job is switched off by the owner, so nothing posts automatically yet. ' end
        || 'When it runs, each monthly run adds only the entitlement earned after ' || v_a_cur.confirmed_through::text || ' that is not already covered. It never tops up to a lifetime total.'
    when v_a_status = 'needs_review' then 'Automatic accrual is held for this employee until the review above is resolved. A saved confirmation does not switch the monthly job on.'
    when v_safe then 'This employee has no saved confirmation. '
        || case when v_job_a is null then 'The monthly accrual job is not installed. ' when v_job_a then 'The monthly accrual job is switched on. ' else 'The monthly accrual job is switched off by the owner. ' end
        || 'Once the owner switches it on, it may accrue this person without a confirmation, because nothing on the ledger needs checking and the record is consistent with the start date. Confirming the days remaining still records a baseline.'
    else 'Held: ' || v_held || '. Automatic accrual does not post for this employee until the days remaining are confirmed, whether or not the owner has switched the monthly job on.' end;
  v_next_r := case when v_r_status = 'confirmed' then 'Recovery days are never added by a job. '
        || case when v_job_r is null then '' when v_job_r then 'The daily expiry job is switched on and ' else 'The daily expiry job is switched off by the owner. When it runs, it ' end
        || 'only expires dated credits whose expiry has passed. Undated days never expire.'
    when v_r_status = 'needs_review' then 'Recovery days are never added by a job. Days without a date keep their rights and never expire until HR supplies the dates.'
    else 'Recovery days are never added by a job. Confirming a figure does not approve or credit any worked day.' end;

  return jsonb_build_object(
    'employee', jsonb_build_object('id', e.id, 'full_name', btrim(e.first_name || ' ' || e.last_name), 'company_id', e.company_id, 'company_name', v_company, 'hire_date', e.hire_date,
                  'country_code', e.country_code, 'employment_status', e.employment_status, 'local_today', v_today),
    'confirmed_through', v_through,
    'evidence_token', public.lbc_evidence_token(e.id),
    'annual', jsonb_build_object('status', v_a_status, 'reasons', to_jsonb(v_a_reasons), 'ledger_net', v_net, 'future_deducted_days', v_future,
        'figure_as_of_date', case when v_future is null or not v_a_recon then null else round(v_net + v_future, 2) end, 'pending_request_days', v_pending,
        'has_ledger_history', v_has_hist, 'has_opening_balance', v_has_open, 'has_untagged_adjustment', v_has_untag, 'has_orphan_reversal', v_orphan,
        'reconstructable', v_a_recon, 'reconstruct_note', v_a_note,
        'fresh_start_allowed', (v_fresh_candidate and v_through = e.hire_date and e.hire_date <= v_today and not v_any_annual and v_a_cur.id is null),
        'safe_unconfirmed_path', v_safe, 'future_deducted_note', v_fut_detail ->> 'refuse',
        'current', case when v_a_cur.id is null then null else public.lbc_conf_json(v_a_cur) end, 'history', v_a_hist),
    'recovery', jsonb_build_object('status', v_r_status, 'reasons', to_jsonb(v_r_reasons), 'spendable', v_spend, 'unclassified_days', v_unclass, 'undated_days', v_undated,
        'lapsing_days', v_lapsing, 'review_needed', coalesce(v_review, 0), 'has_ledger_history', v_comp_rows > 0, 'credits', v_credits,
        'fresh_zero_allowed', (v_comp_rows = 0 and v_r_cur.id is null and v_unclass = 0),
        'reconstructable', v_r_recon, 'reconstruct_note', v_r_note,
        'current', case when v_r_cur.id is null then null else public.lbc_conf_json(v_r_cur) end, 'history', v_r_hist),
    'automation_next', jsonb_build_object('annual', v_next_a, 'recovery', v_next_r, 'annual_job_enabled', v_job_a, 'recovery_job_enabled', v_job_r));
end;
$$;
revoke all on function public.lbc_facts(uuid, date) from public, anon, authenticated;


commit;
