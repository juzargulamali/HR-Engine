-- OWNER DECISION: switch the leave automation jobs ON. This is NOT a migration. It changes data in automation_job_settings only (the change is audited), and it activates NO scheduler:
-- the scheduled route only posts while its switch is ON, and the schedule itself is a separate owner step in the deployment settings.
-- Run lvauto_20_verify_readonly.sql first (all 'check' rows OK) and decide per job. Nothing happens unless you name the job in THIS session before running the file:
--     set lvauto.enable = 'leave_accrual';        -- or 'comp_day_expiry' or 'both'
-- With no setting (or any other value) the file stops with a message and changes nothing.
-- A saved confirmation is a stored baseline, not an active job: nothing runs until you switch a job on here AND a schedule exists (a separate deployment decision).
-- Before enabling leave_accrual: HR has confirmed the people they want accrued (the scheduled run holds every unconfirmed person with an imported, adjusted or opening balance; see lvauto_30_report_status_readonly.sql).
-- Before enabling comp_day_expiry: HR has dated or accepted every Recovery credit they want kept (an undated credit never expires; a dated one that has lapsed is swept on the next run).
-- To switch OFF again run lvauto_71_disable_jobs.sql. Switching OFF stops further postings; it does not undo anything already posted (see lvauto_90_rollback.sql, forward recovery).
begin;

do $$
declare
  v text := nullif(current_setting('lvauto.enable', true), '');
begin
  if to_regclass('public.automation_job_settings') is null then
    raise exception 'ABORT: rows 77 to 79 are not installed. Nothing changed.';
  end if;
  if v is null or v not in ('leave_accrual', 'comp_day_expiry', 'both') then
    raise exception 'ABORT: name the job first, in this session: set lvauto.enable = ''leave_accrual'' (or ''comp_day_expiry'' or ''both''). Nothing changed.';
  end if;
  update public.automation_job_settings
     set enabled = true, enabled_at = now(), enabled_by = 'owner_sql', note = 'enabled by owner via lvauto_70_enable_jobs.sql', updated_at = now()
   where (v = 'both' or job_key = v) and not enabled;
end $$;

select job_key, enabled, enabled_at from public.automation_job_settings order by job_key;
commit;
