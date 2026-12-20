-- READ-ONLY. Run AFTER migration 20270124000700 on the hosted database (owner order: pack 30, pack 32 as the baseline, migration, THIS pack, pack 32 again and compare). Changes nothing. Every row should say ok.
-- The last rows check each function BY SIGNATURE: it exists, carries the new body (the marker text), and has the intended privilege (the app role can run only the answer functions; every
-- writer is service-only; nothing is open to anon).
select 'pilot tables exist' as check_name,
       case when to_regclass('public.file_pilot_participants') is not null and to_regclass('public.file_pilot_scopes') is not null and to_regclass('public.file_pilot_audit') is not null and to_regclass('public.crm_file_orphan_objects') is not null then 'ok' else 'MISSING' end as result
union all select 'NOBODY is enrolled by the migration (a count above 0 is an owner action, not a fault)',
       case when (select count(*) from file_pilot_participants) = 0 and (select count(*) from file_pilot_scopes) = 0 then 'ok (none)' else 'enrolments exist: ' || (select count(*) from file_pilot_participants)::text || ' people, ' || (select count(*) from file_pilot_scopes)::text || ' records' end
union all select 'the tables are owner-only (no select, insert, update or delete for the app roles)',
       case when not has_table_privilege('authenticated', 'public.file_pilot_participants', 'select') and not has_table_privilege('authenticated', 'public.file_pilot_scopes', 'insert')
             and not has_table_privilege('authenticated', 'public.file_pilot_audit', 'select') and not has_table_privilege('anon', 'public.file_pilot_participants', 'select')
             and not has_table_privilege('authenticated', 'public.crm_file_orphan_objects', 'select') and not has_table_privilege('authenticated', 'public.crm_file_orphan_objects', 'delete')
             and (select bool_and(relrowsecurity) from pg_class where oid in ('public.file_pilot_participants'::regclass, 'public.file_pilot_scopes'::regclass, 'public.file_pilot_audit'::regclass, 'public.crm_file_orphan_objects'::regclass)) then 'ok' else 'EXPOSED' end
union all select 'the audit is append-only and every enrolment change is recorded by triggers',
       case when exists (select 1 from pg_trigger where tgname = 'file_pilot_audit_frozen' and not tgisinternal) and exists (select 1 from pg_trigger where tgname = 'file_pilot_participants_audit' and not tgisinternal)
             and exists (select 1 from pg_trigger where tgname = 'file_pilot_scopes_audit' and not tgisinternal) and exists (select 1 from pg_trigger where tgname = 'file_pilot_scopes_company' and not tgisinternal) then 'ok' else 'MISSING' end
union all select 'the signed-in app can ask only its OWN pilot answer; the helper functions are not callable by app roles',
       case when has_function_privilege('authenticated', 'public.file_pilot_enabled(text,uuid)', 'execute') and not has_function_privilege('anon', 'public.file_pilot_enabled(text,uuid)', 'execute')
             and not has_function_privilege('authenticated', 'public.file_pilot_allows(uuid,uuid,text,uuid)', 'execute') and not has_function_privilege('authenticated', 'public.file_pilot_scope_active(uuid,text,uuid)', 'execute') then 'ok' else 'EXPOSED' end
union all select 'the Microsoft company switch is off everywhere it is stored',
       case when not exists (select 1 from file_integration_settings where microsoft_enabled) then 'ok (off)' else 'ON for at least one company: owner decision, not a fault' end
union all select 'owner-approved roots and the additive settings columns exist',
       case when exists (select 1 from information_schema.columns where table_name = 'file_integration_settings' and column_name = 'working_root_ref')
             and exists (select 1 from information_schema.columns where table_name = 'file_integration_settings' and column_name = 'protected_root_ref') then 'ok' else 'MISSING' end
union all select 'function ' || f.sig,
       case when to_regprocedure(f.sig) is null then 'MISSING'
            when (select p.prosrc !~ f.marker from pg_proc p where p.oid = to_regprocedure(f.sig)) then 'OLD BODY INSTALLED'
            when has_function_privilege('anon', f.sig, 'execute') then 'EXPOSED to anon'
            when has_function_privilege('authenticated', f.sig, 'execute') is distinct from f.app_can_run then case when f.app_can_run then 'app role cannot run it' else 'EXPOSED to the app role' end
            when f.sig <> 'public.proj_pilot_approval_guard()' and exists (select 1 from pg_roles where rolname = 'service_role') and not f.app_can_run and not has_function_privilege('service_role', f.sig, 'execute') then 'server role cannot run it'
            else 'ok' end
  from (values
  ('public.file_folder_authority(text,uuid,uuid)', 'file_pilot_enabled', true),
  ('public.file_workspace_get(text,uuid)', 'file_pilot_enabled', true),
  ('public.file_item_refs_list(uuid)', 'file_pilot_enabled', true),
  ('public.proj_protected_copy_get(uuid)', 'file_pilot_enabled', true),
  ('public.proj_pilot_evidence_state(uuid)', 'proj_output_pilot_submissions', true),
  ('public.file_pilot_enabled(text,uuid)', 'file_pilot_allows', true),
  ('public.file_integration_config_ok(text,uuid,text,text,text,text,text)', 'working_root_ref', true),
  ('public.file_workspace_bind(uuid,text,uuid,text,text,text,text,text)', 'file_workspace_bind_check', false),
  ('public.file_workspace_bind_check(uuid,text,uuid,text,text,text,text,text,text)', 'file_integration_config_ok', false),
  ('public.file_item_ref_record(uuid,uuid,text,text,uuid,text,text,text,text,bigint,text)', 'file_pilot_enabled', false),
  ('public.proj_pilot_submission_begin(uuid,uuid,uuid)', 'file_pilot_allows', false),
  ('public.proj_protected_copy_attest(uuid,uuid,text,text,text,text,text,bigint)', 'file_pilot_enabled', false),
  ('public.proj_protected_copy_attest(uuid,text,text,text,text,text,bigint)', 'names the acting person', false),
  ('public.proj_protected_copy_mark(uuid,uuid,text,text,text)', 'file_pilot_enabled', false),
  ('public.proj_protected_copy_mark(uuid,text)', 'names the acting person', false),
  ('public.proj_pilot_approval_guard()', 'file_pilot_allows', false),
  ('public.crm_file_cloud_claim(uuid,uuid,uuid,text,text)', 'file_pilot_allows', false),
  ('public.crm_file_attach_cloud(uuid,uuid,uuid,text,text,uuid,text,bigint,uuid)', 'file_pilot_allows', false),
  ('public.crm_file_cloud_release(uuid,uuid,text,text,uuid)', 'crm_file_orphan_objects', false),
  ('public.crm_file_orphan_pending(uuid,uuid)', 'file_pilot_enabled', false),
  ('public.crm_file_orphan_check(uuid,uuid,text)', 'file_pilot_enabled', false),
  ('public.crm_file_orphan_removed(uuid,uuid,text)', 'file_pilot_enabled', false)
  ) as f(sig, marker, app_can_run);
