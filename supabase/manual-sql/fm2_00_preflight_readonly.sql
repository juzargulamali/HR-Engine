-- READ-ONLY. Run BEFORE migration 20270126000400 (FM2 file accountability, install-order row 92) on the hosted database. Changes nothing. Output is counts and yes/no only.
-- Row 92 is its own migration: it is NOT part of pack 51 (rows 89 and 91). Install it only after the pack 51 / row 89 + 91 verify (pack 41) is all ok. It is independent of row 90 (Session C approval identity) and
-- applies with or without it. It is additive: nothing it adds is switched on, no existing row, function, constraint or policy is edited, and every existing record below stays exactly as it is
-- (run fm1_05_preservation_check_readonly.sql, the shared preservation pack of row 92, before and after and compare).
-- HISTORICAL EXECUTION IS UNKNOWN for rows 89 and 91 on the hosted database (owner packs 50 and 41 say what is installed). This pack REPORTS and never assumes; STOP on any MISMATCH or 'INSTALL FIRST'.
select 'earlier migrations present (rows 82 to 86, 89 and 91)' as check_name,
       case when to_regclass('public.file_integration_settings') is not null and to_regclass('public.file_workspaces') is not null and to_regclass('public.crm_file_requests') is not null
             and to_regclass('public.proj_output_copy_attempts') is not null and to_regclass('public.file_cloud_audit') is not null
             and not exists (select 1 from (values ('public.crm_file_cloud_states(uuid)', 'moved_out.\) then .missing..*observed_version is null then .unknown.', true, false),
 ('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)', 'crm_cloud_observe', false, true),
 ('public.crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)', 'p_replace', false, false),
 ('public.proj_file_plan_usable(uuid,uuid)', 'submission_export', true, false),
 ('public.proj_plan_file_choices(uuid)', 'proj_file_plan_usable', true, false),
 ('public.proj_dp_link_file(uuid,text,uuid,uuid,text)', 'proj_file_plan_usable', true, false),
 ('public.proj_dp_os_extras(uuid)', 'proj_file_plan_usable', true, false)) as t(sig, marker, app_can_run, server_can_run) where case when to_regprocedure(t.sig) is null then true when not (select p.prosrc ~ t.marker from pg_proc p where p.oid = to_regprocedure(t.sig)) then true else has_function_privilege('anon', t.sig, 'execute') or has_function_privilege('authenticated', t.sig, 'execute') is distinct from t.app_can_run or (exists (select 1 from pg_roles where rolname = 'service_role') and has_function_privilege('service_role', t.sig, 'execute') is distinct from t.server_can_run) end)
             and to_regprocedure('public.file_cloud_enabled(text,uuid)') is not null then 'ok' else 'INSTALL FIRST (rows 89 and 91 complete, by pack 50 then pack 51)' end as result
union all select 'this migration is not installed yet', case when to_regclass('public.fm2_settings') is null and to_regclass('public.fm2_items') is null and to_regclass('public.fm2_audit') is null then 'ok (not installed)' else 'already installed (some or all of its tables exist): run the verify pack (fm2_20) instead' end
union all select 'no foreign object already uses the fm2_ name prefix', case when not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'fm2\_%') and not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname like 'fm2\_%' and c.relname not in ('fm2_settings', 'fm2_items', 'fm2_audit')) then 'ok' else 'STOP: an object with this prefix exists that this migration did not create' end
union all select 'a migration history row for 20270126000400 (if the history table is available)', case when to_regclass('supabase_migrations.schema_migrations') is null then 'history table unavailable (not an error: identify by objects above)' when (xpath('/row/n/text()', query_to_xml('select count(*) as n from supabase_migrations.schema_migrations where version = ''20270126000400''', false, true, '')))[1]::text::int > 0 then 'already recorded: run the verify pack' else 'ok (no row)' end
union all select 'companies with the Microsoft switch ON', (select count(*)::text from file_integration_settings where microsoft_enabled)
union all select 'companies with cloud files ON', (select count(*)::text from file_integration_settings where cloud_files_enabled)
union all select 'workspaces that already exist (kept; never migrated, renamed or backfilled)', (select count(*)::text from file_workspaces)
union all select 'Sales checklist rows that already exist (kept)', (select count(*)::text from crm_file_requests)
union all select 'Tracker inputs that already exist (kept)', (select count(*)::text from proj_trk_inputs);
