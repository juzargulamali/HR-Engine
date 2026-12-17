-- READ ONLY. Run BEFORE applying 20270120000400_proj_tracker_entry_languages_inputs_media.sql. Changes nothing.
-- Expect: rows 1 to 6 'OK'; row 7 'not installed yet' (or 'already installed' on a second run). Rows 8 to 10 are numbers for information.
select n, item, result from (
  select 1 as n, 'Project Plan, Quick add and order are installed (proj_dp_save_line, proj_dp_add_lines, proj_dp_seed_scope, proj_dp_plan)' as item,
         case when to_regprocedure('public.proj_dp_save_line(uuid, uuid, jsonb, integer, text)') is not null and to_regprocedure('public.proj_dp_add_lines(uuid, text, jsonb, boolean)') is not null
                   and to_regprocedure('public.proj_dp_seed_scope(uuid)') is not null and to_regprocedure('public.proj_dp_plan(uuid)') is not null then 'OK' else 'STOP - apply 20270105000100 first' end as result
  union all select 2, 'Phase 2 deliverables are installed (output versions and proj_file_usable)',
         case when to_regclass('public.proj_task_output_versions') is not null and to_regprocedure('public.proj_file_usable(uuid, uuid)') is not null then 'OK' else 'STOP - apply 20270106000100 first' end
  union all select 3, 'project files exist (proj_files with restricted and deleted_at)',
         case when exists (select 1 from information_schema.columns where table_name = 'proj_files' and column_name = 'restricted') and exists (select 1 from information_schema.columns where table_name = 'proj_files' and column_name = 'deleted_at') then 'OK' else 'STOP' end
  union all select 4, 'the access helpers exist (proj_can_view_details, proj_can_manage, proj_is_active_member, proj_lock_project, proj_check_version, proj_display_name)',
         case when to_regprocedure('public.proj_can_view_details(uuid)') is not null and to_regprocedure('public.proj_can_manage(uuid)') is not null and to_regprocedure('public.proj_is_active_member(uuid)') is not null
                   and to_regprocedure('public.proj_lock_project(uuid)') is not null and to_regprocedure('public.proj_check_version(integer, integer)') is not null and to_regprocedure('public.proj_display_name(uuid)') is not null then 'OK' else 'STOP' end
  union all select 5, 'the activation source key exists (proj_dp_items.source_key, which the accepted-scope grouping relies on)',
         case when exists (select 1 from information_schema.columns where table_name = 'proj_dp_items' and column_name = 'source_key') then 'OK' else 'STOP - apply 20270104000100 first' end
  union all select 6, 'the accepted handover technologies are readable (proj_project_details.technologies)',
         case when exists (select 1 from information_schema.columns where table_name = 'proj_project_details' and column_name = 'technologies') then 'OK' else 'STOP' end
  union all select 7, 'Tracker entry, languages, inputs and media', case when to_regclass('public.proj_trk_inputs') is null then 'not installed yet' else 'already installed' end
  union all select 8, 'activations in plans (information)', (select count(*)::text from proj_dp_items where removed_at is null)
  union all select 9, 'requirements in plans (information)', (select count(*)::text from proj_dp_lines where removed_at is null)
  union all select 10, 'stored files and links (information)', (select count(*)::text from proj_files where deleted_at is null)
) x order by n;
