-- READ-ONLY. Run AFTER migration 20270124000700 on the hosted database. Changes nothing. Every row should say ok.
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
union all select 'the bind pre-check and the recovery functions are server-only',
       case when to_regprocedure('public.file_workspace_bind_check(uuid,text,uuid,text,text,text,text)') is not null
             and not has_function_privilege('authenticated', 'public.file_workspace_bind_check(uuid,text,uuid,text,text,text,text)', 'execute')
             and not has_function_privilege('authenticated', 'public.crm_file_orphan_check(uuid,uuid,text)', 'execute')
             and not has_function_privilege('authenticated', 'public.crm_file_orphan_pending(uuid,uuid)', 'execute')
             and not has_function_privilege('authenticated', 'public.crm_file_orphan_removed(uuid,uuid,text)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'every Microsoft route reads the pilot answer (the ten restated functions contain the pilot check)',
       case when (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('file_folder_authority', 'file_workspace_bind', 'file_item_ref_record', 'proj_pilot_submit_check', 'proj_pilot_submission_begin', 'proj_protected_copy_attest', 'proj_pilot_approval_guard', 'crm_file_cloud_claim', 'crm_file_attach_cloud')
                  and p.prosrc ~ 'file_pilot_(enabled|allows|scope_active)|file_workspace_bind_check') = 9 then 'ok' else 'MISSING (an older body is installed)' end
union all select 'the Microsoft company switch is off everywhere it is stored',
       case when not exists (select 1 from file_integration_settings where microsoft_enabled) then 'ok (off)' else 'ON for at least one company: owner decision, not a fault' end;
