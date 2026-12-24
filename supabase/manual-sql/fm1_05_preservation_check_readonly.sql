-- READ-ONLY. Run BEFORE and AFTER migration 20270126000400 (row 92) and compare the two outputs: every count below must be IDENTICAL (the migration adds objects, it changes no existing row). Changes nothing.
-- Covers FM1 and FM2. The rows of the new fm1_/fm2_ tables are not counted here (they do not exist before; the verify packs report them).
select 'workspaces' as what, count(*)::text as n from file_workspaces
union all select 'workspace path_key checksum (unchanged by installation)', coalesce(md5(string_agg(id::text || path_key, ',' order by id)), 'none') from file_workspaces
union all select 'file item references', count(*)::text from file_item_refs
union all select 'Sales files', count(*)::text from crm_files
union all select 'project files', count(*)::text from proj_files
union all select 'Sales checklist rows', count(*)::text from crm_file_requests
union all select 'Sales checklist rows checksum', coalesce(md5(string_agg(id::text || state || coalesce(file_id::text, '') || coalesce(owner_id::text, '') || revision, ',' order by id)), 'none') from crm_file_requests
union all select 'Tracker inputs', count(*)::text from proj_trk_inputs
union all select 'protected submissions', count(*)::text from proj_output_pilot_submissions
union all select 'protected copies', count(*)::text from proj_output_protected_copies
union all select 'copy attempts', count(*)::text from proj_output_copy_attempts
union all select 'cloud audit rows', count(*)::text from file_cloud_audit
union all select 'pilot audit rows', count(*)::text from file_pilot_audit
union all select 'companies with Microsoft ON / cloud ON', (select count(*) filter (where microsoft_enabled) || ' / ' || count(*) filter (where cloud_files_enabled) from file_integration_settings)
union all select 'opportunities / projects', (select count(*) from crm_opportunities) || ' / ' || (select count(*) from proj_projects);
