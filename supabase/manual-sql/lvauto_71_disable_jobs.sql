-- OWNER DECISION: switch BOTH leave automation jobs OFF (kill switch). Not a migration. Safe to run any number of times. Touches only automation_job_settings (audited); posts, changes and deletes NO ledger row.
-- After this the posting batches refuse every row, and the two scheduled routes answer 'disabled' (HTTP 200, entriesPosted 0, with the preview of what a run would do) WITHOUT posting. A disabled run records NO row in automation_job_runs (only an enabled run is recorded), so an empty run history after switch-off is expected, not a fault.
begin;
do $$
begin
  if to_regclass('public.automation_job_settings') is null then raise exception 'ABORT: rows 77 to 79 are not installed. Nothing changed.'; end if;
  update public.automation_job_settings set enabled = false, note = 'disabled by owner via lvauto_71_disable_jobs.sql', updated_at = now() where enabled;
end $$;
select job_key, enabled, enabled_at from public.automation_job_settings order by job_key;
commit;
