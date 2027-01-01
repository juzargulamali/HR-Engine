-- WRITES (ends access granted by rows 132 and 133; removes nothing, drops nothing). OWNER-RUN FORWARD RECOVERY for 20270126004400 and 20270126004500.
-- WHEN TO USE IT: only if these rows cause a problem and you decide to pause the new file access while it is fixed.
-- READ THIS FIRST: the rows are additive and their history tables must be kept, so this file does NOT drop them. It (1) stops every extra file assignee, (2) withdraws every site-technician file selection,
-- (3) withdraws every outside share and marks its provider link to be revoked (the revoking itself is done by the application's retry, or by hand in Microsoft 365), (4) closes the signed-in entry points
-- of the new functions, and (5) records that it ran. It does NOT restore the earlier text of the functions these rows restated (file_integration_enabled, file_scope_can, proj_remove_file, the guards):
-- their new behaviour only matters once an assignee or selection exists, except that removing a file is manager-only and a completed project takes no new file; undoing THOSE needs a new forward migration,
-- never an edit of the installed files. Safe to run twice. Afterwards m365gov_20_verify_readonly.sql reports rows 4 as FAIL for the closed functions (that is how it shows the pause).
begin;
update proj_file_assignees set removed_at = now(), removed_by = assigned_by, removal_reason = 'forward recovery' where removed_at is null;
update proj_site_file_grants set withdrawn_at = now(), withdrawn_by = granted_by where withdrawn_at is null;
update proj_file_shares set status = 'withdrawn', withdrawn_at = now(), withdrawn_by = issued_by, revoke_pending = (provider_ref is not null) where status in ('pending', 'active');
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname in ('proj_file_assignee_set','proj_site_file_select','proj_site_file_open','proj_my_site_files','proj_file_share_authorise') loop
    execute format('revoke execute on function %s from authenticated', f.sig);
  end loop;
end $$;
insert into proj_file_events (project_id, event, detail)
  select distinct project_id, 'share_withdrawn', jsonb_build_object('by', 'forward recovery') from proj_file_shares where status = 'withdrawn' and withdrawn_at > now() - interval '1 minute';
commit;
