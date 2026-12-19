-- EMERGENCY: switch BOTH leave automation jobs OFF (kill switch). Not a migration. Safe to run any number of times. Touches only automation_job_settings (audited, and logged in automation_job_changes as 'emergency_disable_sql');
-- posts, changes and deletes NO ledger row. The normal way to pause is the Pause button in the app; use this file when the app cannot be used.
-- After this the posting batches refuse every row, and the two scheduled routes answer 'disabled' (HTTP 200, entriesPosted 0) WITHOUT posting. A disabled run records NO row in automation_job_runs (only an enabled run is recorded), so an empty run history after switch-off is expected, not a fault.
-- A batch that is already inside its transaction when you run this finishes (it checked ON before you paused); the next batch is refused. Anything already posted stays posted.
begin;
do $$
begin
  if to_regclass('public.automation_job_settings') is null then raise exception 'ABORT: rows 77 to 79 are not installed. Nothing changed.'; end if;
  perform set_config('lvauto.action', 'emergency_disable_sql', true);
  perform set_config('lvauto.actor_label', 'owner SQL (emergency disable)', true);
  update public.automation_job_settings set enabled = false, enabled_at = null, note = 'disabled by owner via lvauto_71_disable_jobs.sql', updated_at = now() where enabled;
end $$;
select job_key, enabled, enabled_at, state_version from public.automation_job_settings order by job_key;
commit;
