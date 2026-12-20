-- READ-ONLY. Run AFTER migrations 20270124000300, ...0400, ...0500 and ...0600 on the hosted database. Changes nothing. Every row should say ok.
select 'proj file reference guard' as check_name,
       case when exists (select 1 from pg_trigger where tgname = 'proj_files_reference_guard' and not tgisinternal) and exists (select 1 from pg_trigger where tgname = 'proj_file_ref_lock_guard' and not tgisinternal) then 'ok' else 'MISSING' end as result
union all select 'handover tables',
       case when to_regclass('public.crm_handover_inputs') is not null and to_regclass('public.crm_file_clearances') is not null then 'ok' else 'MISSING' end
union all select 'enquiry document checklist table', case when to_regclass('public.crm_file_requests') is not null then 'ok' else 'MISSING' end
union all select 'file integration tables',
       case when to_regclass('public.file_integration_settings') is not null and to_regclass('public.file_workspaces') is not null and to_regclass('public.file_item_refs') is not null
             and to_regclass('public.proj_output_pilot_submissions') is not null and to_regclass('public.proj_output_protected_copies') is not null then 'ok' else 'MISSING' end
union all select 'pilot approval guard trigger',
       case when exists (select 1 from pg_trigger where tgname = 'proj_pilot_approval_guard' and not tgisinternal) then 'ok' else 'MISSING' end
union all select 'Microsoft switch is off everywhere it is stored',
       case when not exists (select 1 from file_integration_settings where microsoft_enabled) then 'ok (off)' else 'ON for at least one company: owner decision, not a fault' end
union all select 'ordinary users cannot attest evidence (no execute for authenticated/anon)',
       case when not has_function_privilege('authenticated', 'public.proj_protected_copy_attest(uuid,text,text,text,text,text,bigint)', 'execute')
             and not has_function_privilege('authenticated', 'public.proj_pilot_submission_begin(uuid,uuid,uuid)', 'execute')
             and not has_function_privilege('anon', 'public.proj_protected_copy_attest(uuid,text,text,text,text,text,bigint)', 'execute') then 'ok' else 'EXPOSED' end
union all select 'approval check table exists and has no client privileges',
       case when to_regclass('public.proj_output_approval_checks') is not null
             and not has_table_privilege('authenticated', 'public.proj_output_approval_checks', 'select')
             and not has_table_privilege('authenticated', 'public.proj_output_approval_checks', 'insert')
             and not has_table_privilege('anon', 'public.proj_output_approval_checks', 'select') then 'ok' else 'MISSING or EXPOSED' end
union all select 'an approval of a pilot submission is one service-only transaction (check, decision and consumption together)',
       case when to_regprocedure('public.proj_pilot_decide_approved(uuid,uuid,text,text,text)') is not null
             and not has_function_privilege('authenticated', 'public.proj_pilot_decide_approved(uuid,uuid,text,text,text)', 'execute')
             and not has_function_privilege('anon', 'public.proj_pilot_decide_approved(uuid,uuid,text,text,text)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'folder binding and observations are server-only (a signed-in user cannot name a folder or an item)',
       case when to_regprocedure('public.file_workspace_bind(uuid,text,uuid,text,text,text,text,text)') is not null
             and to_regprocedure('public.file_item_ref_record(uuid,uuid,text,text,uuid,text,text,text,text,bigint,text)') is not null
             and not has_function_privilege('authenticated', 'public.file_workspace_bind(uuid,text,uuid,text,text,text,text,text)', 'execute')
             and not has_function_privilege('authenticated', 'public.file_item_ref_record(uuid,uuid,text,text,uuid,text,text,text,text,bigint,text)', 'execute')
             and not has_function_privilege('anon', 'public.file_workspace_bind(uuid,text,uuid,text,text,text,text,text)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'one submission, one claim: the claim table has no client privileges and the claim and submit functions exist for signed-in users only',
       case when to_regclass('public.proj_pilot_submission_claims') is not null
             and not has_table_privilege('authenticated', 'public.proj_pilot_submission_claims', 'select')
             and to_regprocedure('public.proj_pilot_submission_claim(uuid,text,uuid,text,text,text,text)') is not null
             and to_regprocedure('public.proj_pilot_submit_task_output(uuid,uuid,integer,text,text,integer,uuid,text)') is not null
             and not has_function_privilege('anon', 'public.proj_pilot_submission_claim(uuid,text,uuid,text,text,text,text)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'a file saved in the Microsoft folder attaches only through the trusted server (no client privilege; the cloud-item table is closed)',
       case when to_regprocedure('public.crm_file_attach_cloud(uuid,uuid,uuid,text,text,uuid,text,bigint,uuid)') is not null
             and to_regclass('public.crm_file_cloud_items') is not null
             and not has_function_privilege('authenticated', 'public.crm_file_attach_cloud(uuid,uuid,uuid,text,text,uuid,text,bigint,uuid)', 'execute')
             and not has_table_privilege('authenticated', 'public.crm_file_cloud_items', 'select') then 'ok' else 'MISSING or EXPOSED' end
union all select 'two simultaneous attaches of one revision are decided by a claim: the claim table is closed and the claim and release functions are server-only',
       case when to_regclass('public.crm_file_cloud_claims') is not null
             and not has_table_privilege('authenticated', 'public.crm_file_cloud_claims', 'select')
             and to_regprocedure('public.crm_file_cloud_claim(uuid,uuid,uuid,text,text)') is not null
             and to_regprocedure('public.crm_file_cloud_release(uuid,uuid,text,text,uuid)') is not null
             and to_regprocedure('public.crm_file_cloud_note_path(uuid,uuid,text,text,uuid,text)') is not null
             and not has_function_privilege('authenticated', 'public.crm_file_cloud_note_path(uuid,uuid,text,text,uuid,text)', 'execute')
             and not has_function_privilege('authenticated', 'public.crm_file_cloud_claim(uuid,uuid,uuid,text,text)', 'execute')
             and not has_function_privilege('authenticated', 'public.crm_file_cloud_release(uuid,uuid,text,text,uuid)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'the checklist changes a row by its id and revision (a stale screen cannot overwrite, recreate or lose a file), and a document name is unique per enquiry without regard to case',
       case when to_regprocedure('public.crm_file_request_add(uuid,text,text,uuid)') is not null and to_regprocedure('public.crm_file_request_save(uuid,bigint,text,text,uuid)') is not null
             and to_regprocedure('public.crm_file_request_set_owner(uuid,uuid)') is not null and to_regprocedure('public.crm_file_request_remove(uuid,bigint)') is not null
             and to_regprocedure('public.crm_file_request_save(uuid,text,text,text,text,uuid,uuid)') is null and to_regprocedure('public.crm_file_request_remove(uuid)') is null
             and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'crm_file_requests' and column_name = 'revision')
             and exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'crm_file_requests' and indexname = 'crm_file_requests_name_uq' and indexdef ilike '%unique%' and indexdef ilike '%crm_file_request_label_key%')
             and has_function_privilege('authenticated', 'public.crm_file_request_add(uuid,text,text,uuid)', 'execute') and has_function_privilege('authenticated', 'public.crm_file_request_save(uuid,bigint,text,text,uuid)', 'execute')
             and has_function_privilege('authenticated', 'public.crm_file_request_set_owner(uuid,uuid)', 'execute') and has_function_privilege('authenticated', 'public.crm_file_request_remove(uuid,bigint)', 'execute')
             and not has_function_privilege('anon', 'public.crm_file_request_add(uuid,text,text,uuid)', 'execute') and not has_function_privilege('anon', 'public.crm_file_request_save(uuid,bigint,text,text,uuid)', 'execute')
             and not has_function_privilege('anon', 'public.crm_file_request_set_owner(uuid,uuid)', 'execute') and not has_function_privilege('anon', 'public.crm_file_request_remove(uuid,bigint)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'one current version per replacement chain: the chain helpers exist and are server-internal',
       case when to_regprocedure('public.crm_handover_input_successor(uuid)') is not null and to_regprocedure('public.crm_handover_chain_tip(uuid)') is not null
             and exists (select 1 from information_schema.columns where table_name = 'crm_handover_inputs' and column_name = 'seq')
             and not has_function_privilege('authenticated', 'public.crm_handover_input_successor(uuid)', 'execute')
             and not has_function_privilege('authenticated', 'public.crm_handover_chain_tip(uuid)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'the handover picker uses the same eligibility rule and is for signed-in readers of the enquiry only',
       case when to_regprocedure('public.crm_handover_offerable_files(uuid)') is not null
             and has_function_privilege('authenticated', 'public.crm_handover_offerable_files(uuid)', 'execute')
             and not has_function_privilege('anon', 'public.crm_handover_offerable_files(uuid)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'one handover eligibility rule exists (never callable by clients)',
       case when to_regprocedure('public.crm_file_is_handover_eligible(uuid)') is not null
             and not has_function_privilege('authenticated', 'public.crm_file_is_handover_eligible(uuid)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'folder authority check exists and is for signed-in users only',
       case when to_regprocedure('public.file_folder_authority(text,uuid,uuid)') is not null and not has_function_privilege('anon', 'public.file_folder_authority(text,uuid,uuid)', 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'atomic pilot submit exists and is for signed-in users only',
       case when exists (select 1 from pg_proc where proname = 'proj_pilot_submit_task_output' and pronamespace = 'public'::regnamespace)
             and not has_function_privilege('anon', (select oid from pg_proc where proname = 'proj_pilot_submit_task_output' and pronamespace = 'public'::regnamespace limit 1), 'execute') then 'ok' else 'MISSING or EXPOSED' end
union all select 'no stored token or temporary link columns',
       case when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name in ('file_workspaces', 'file_item_refs', 'file_integration_settings', 'proj_output_protected_copies')
                               and column_name ~* '(token|secret|password|download_url|upload_url)') then 'ok' else 'REVIEW' end
union all select 'no commercial column is withdrawn from the Sales roles (reading is unchanged)',
       case when has_column_privilege('authenticated', 'public.crm_opportunities', 'value', 'select') then 'ok' else 'CHANGED' end;

select 'preservation counts (compare with the preflight)' as section, (select count(*) from crm_opportunities) as enquiries, (select count(*) from crm_files) as files,
       (select count(*) from crm_proposals) as proposals, (select count(*) from proj_task_output_versions) as output_versions, (select count(*) from proj_files) as project_files;
