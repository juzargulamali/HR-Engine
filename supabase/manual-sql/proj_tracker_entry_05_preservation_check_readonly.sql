-- READ ONLY. Run BEFORE and again AFTER 20270120000400. The two answers must be IDENTICAL: the migration only ADDS tables and functions (and one condition in proj_dp_seed_scope).
-- It never changes an activation, requirement, task, file, output version or equipment row. Save both results and compare them.
select 'proj_dp_items' as what, count(*)::text as n, md5(coalesce(string_agg(id::text || ':' || version::text || ':' || coalesce(source_key, ''), ',' order by id), '')) as fingerprint from proj_dp_items
union all select 'proj_dp_lines', count(*)::text, md5(coalesce(string_agg(id::text || ':' || version::text || ':' || coalesce(task_id::text, '') || ':' || coalesce(released_at::text, ''), ',' order by id), '')) from proj_dp_lines
union all select 'proj_dp_state', count(*)::text, md5(coalesce(string_agg(project_id::text || ':' || rev::text, ',' order by project_id), '')) from proj_dp_state
union all select 'proj_tasks', count(*)::text, md5(coalesce(string_agg(id::text || ':' || version::text || ':' || status, ',' order by id), '')) from proj_tasks
union all select 'proj_task_output_versions', count(*)::text, md5(coalesce(string_agg(id::text || ':' || status, ',' order by id), '')) from proj_task_output_versions
union all select 'proj_files', count(*)::text, md5(coalesce(string_agg(id::text || ':' || restricted::text || ':' || coalesce(deleted_at::text, ''), ',' order by id), '')) from proj_files
order by what;
