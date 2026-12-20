-- READ-ONLY. Owner order: pack 30, then this pack (the BASELINE), then migration 20270124000700, then pack 31, then this pack again (it must match the baseline), and again after any rollback.
-- (The two additive columns on file_integration_settings are left out of that table's fingerprint, so the comparison covers every row the earlier migrations wrote.) Run once BEFORE and once AFTER migration 20270124000700. The two outputs must be IDENTICAL: the migration adds objects and re-states functions, it never
-- changes a row. Each line is a count and a fingerprint of the whole table (no row content is shown).
select 'file_integration_settings' as table_name, count(*)::text as row_count, coalesce(md5(string_agg((to_jsonb(t) - 'working_root_ref' - 'protected_root_ref')::text, '|' order by (to_jsonb(t) - 'working_root_ref' - 'protected_root_ref')::text)), '-') as fingerprint from file_integration_settings t
union all select 'file_workspaces', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from file_workspaces t
union all select 'file_item_refs', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from file_item_refs t
union all select 'proj_output_pilot_submissions', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from proj_output_pilot_submissions t
union all select 'proj_output_protected_copies', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from proj_output_protected_copies t
union all select 'proj_pilot_submission_claims', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from proj_pilot_submission_claims t
union all select 'crm_file_requests', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from crm_file_requests t
union all select 'crm_file_cloud_items', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from crm_file_cloud_items t
union all select 'crm_file_cloud_claims', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from crm_file_cloud_claims t
union all select 'crm_handover_inputs', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from crm_handover_inputs t
union all select 'crm_files', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from crm_files t
union all select 'proj_output_approval_checks', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from proj_output_approval_checks t
union all select 'crm_upload_intents', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from crm_upload_intents t
union all select 'proj_task_output_versions', count(*)::text, coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from proj_task_output_versions t
order by table_name;
