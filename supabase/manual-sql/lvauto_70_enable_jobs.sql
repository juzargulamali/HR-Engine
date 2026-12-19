-- RETIRED. This file no longer switches anything on. It only stops with a message and changes nothing.
-- Why: routine enable and pause are done in the app (Admin > Background processing > Leave automation), by the provisioned owner, after a fresh review. The app records the review on the server and the database
-- enables a job only against that recorded review (the same owner, job, switch version, readiness and effect), so a switch-on can no longer be done by hand with a typed review reference. Keeping an SQL path that
-- did the same would have been a second, weaker door.
-- What stays: lvauto_71_disable_jobs.sql (emergency pause, logged) and the Pause button in the app. Switching OFF is always allowed.
-- NOTE ON SUPERUSERS (nothing here can change this): a person who is the database owner can still type `update automation_job_settings set enabled = true`. The database does not try to stop a superuser. It does
-- LOG it: the trigger records the change in automation_job_changes as 'sql_enable' with the version bump, and the verifier (lvauto_20, row 83) reads that log. Do not do it: use the app.
do $$
begin
  raise exception 'RETIRED: lvauto_70_enable_jobs.sql no longer enables anything. Use the app (Admin > Background processing > Leave automation) as the provisioned owner. To switch OFF use the Pause button or lvauto_71_disable_jobs.sql. Nothing changed.';
end $$;
