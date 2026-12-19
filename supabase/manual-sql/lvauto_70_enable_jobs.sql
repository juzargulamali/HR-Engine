-- SQL FALLBACK ONLY. Routine enable and pause are done in the app (Admin > Background processing > Leave automation), by the provisioned owner, after a fresh review. This file exists for the one case where the app cannot be used.
-- It CANNOT bypass the readiness check: it runs the SAME readiness function the app uses (public.leave_automation_readiness) and stops, changing nothing, unless every job you name is ready (first activation:
-- every eligible active person has both balances confirmed and nothing is in review; afterwards: nothing is in review). The change is logged ('sql_enable', actor 'owner SQL') and audited.
-- It changes data in automation_job_settings only, posts NO leave and activates NO scheduler. A scheduled run only posts while its switch is ON.
-- Run lvauto_20_verify_readonly.sql first (every 'check' row OK). Nothing happens unless you name the job in THIS session before running the file:
--     set lvauto.enable = 'leave_accrual';        -- or 'comp_day_expiry' or 'both'
-- With no setting (or any other value) the file stops with a message and changes nothing.
-- To switch OFF again run lvauto_71_disable_jobs.sql. Switching OFF stops further postings; it does not undo anything already posted (see lvauto_90_rollback.sql, forward recovery).
begin;

do $$
declare
  v text := nullif(current_setting('lvauto.enable', true), '');
  r jsonb;
  j text;
begin
  if to_regprocedure('public.leave_automation_readiness()') is null or to_regclass('public.automation_job_changes') is null then
    raise exception 'ABORT: rows 80 and 81 are not installed (20270124000100 and 20270124000200). Nothing changed.';
  end if;
  if v is null or v not in ('leave_accrual', 'comp_day_expiry', 'both') then
    raise exception 'ABORT: name the job first, in this session: set lvauto.enable = ''leave_accrual'' (or ''comp_day_expiry'' or ''both''). Nothing changed.';
  end if;
  r := public.leave_automation_readiness();
  foreach j in array case when v = 'both' then array['leave_accrual', 'comp_day_expiry'] else array[v] end loop
    if not coalesce((r -> 'jobs' -> j ->> 'ready')::boolean, false) then
      raise exception 'ABORT: % is not ready: %. Nothing changed. Finish the review in the app first.', j, coalesce(r -> 'jobs' -> j ->> 'reasons', 'no reason given');
    end if;
  end loop;
  perform set_config('lvauto.actor_label', 'owner SQL', true);
  perform set_config('lvauto.readiness_fingerprint', r ->> 'fingerprint', true);
  update public.automation_job_settings
     set enabled = true, enabled_at = now(), enabled_by = 'owner SQL', note = 'enabled by owner via lvauto_70_enable_jobs.sql after the readiness check', updated_at = now()
   where (v = 'both' or job_key = v) and not enabled;
end $$;

select job_key, enabled, enabled_at, state_version from public.automation_job_settings order by job_key;
commit;
