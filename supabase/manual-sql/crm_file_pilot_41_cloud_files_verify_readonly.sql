-- READ-ONLY. Run AFTER migration 20270126000100 (install-order row 89) on the hosted database (owner order: pack 40, pack 42 as the baseline, the migration, THIS pack, pack 42 again and compare). Changes nothing.
-- Rows that start with 'row 91' check the follow-up migration 20270126000300 (install-order row 91): MISSING there only means row 91 is not installed yet.
-- SCOPE (checked against the lists below): 51 function entries covering 50 unique functions (crm_cloud_file_record appears twice, once as row 89 and once as the row 91 restatement); 39 of them are NOT callable by the server role
-- (service_role) and 11 retain that access. Row 91 section 4 revokes service_role execute from exactly those 39 signatures; there is no separate permission migration. On a hosted project row 89 ALONE leaves the default service_role
-- grant on those functions, so this pack reports them as EXPOSED until row 91 is installed: a committed row 89 alone is insufficient. The owner pack crm_file_pilot_51_b_install_atomic.sql installs rows 89 and 91 in ONE transaction and
-- embeds THIS pack's checks verbatim (any row that is not ok aborts that transaction before COMMIT). On the plain test harness (blanket test grant) one row, the first (tables owner/server only), reads not ok: that is the harness grant.
-- Every row should say ok. A switch that is ON, or a verification that exists, is reported as an owner decision (not a fault). The last rows check each function BY SIGNATURE: it exists, carries the new body
-- (the marker text), and has the intended privilege (the app role runs only the answer functions; every writer is service-only or owner-only; nothing is open to anon).
select 'new tables exist and are owner/server only (no select, insert, update or delete for the app roles)' as check_name,
       case when to_regclass('public.proj_output_copy_attempts') is null or to_regclass('public.file_cloud_audit') is null then 'MISSING'
            when has_table_privilege('authenticated', 'public.proj_output_copy_attempts', 'select') or has_table_privilege('authenticated', 'public.proj_output_copy_attempts', 'insert')
              or has_table_privilege('authenticated', 'public.file_cloud_audit', 'select') or has_table_privilege('anon', 'public.file_cloud_audit', 'select')
              or has_table_privilege('anon', 'public.proj_output_copy_attempts', 'select') then 'EXPOSED'
            when not (select bool_and(relrowsecurity) from pg_class where oid in ('public.proj_output_copy_attempts'::regclass, 'public.file_cloud_audit'::regclass)) then 'RLS OFF' else 'ok' end as result
union all select 'the cloud audit is append-only', case when exists (select 1 from pg_trigger where tgname = 'file_cloud_audit_frozen' and not tgisinternal) then 'ok' else 'MISSING' end
union all select 'settings: cloud switch (default OFF) and the verification columns exist',
       case when (select count(*) from information_schema.columns where table_name = 'file_integration_settings' and column_name in ('cloud_files_enabled', 'protected_verified_at', 'protected_verified_by', 'protected_verified_note', 'protected_verified_tenant', 'protected_verified_site', 'protected_verified_library', 'protected_verified_root')) = 8
             and (select column_default from information_schema.columns where table_name = 'file_integration_settings' and column_name = 'cloud_files_enabled') = 'false' then 'ok' else 'MISSING' end
union all select 'settings: changing the approved tenant, site, library or Protected root clears a verification (trigger), and every switch or verification change is audited (trigger)',
       case when exists (select 1 from pg_trigger where tgname = 'file_settings_verification_guard' and not tgisinternal) and exists (select 1 from pg_trigger where tgname = 'file_settings_cloud_audit' and not tgisinternal) then 'ok' else 'MISSING' end
union all select 'the Microsoft cloud switch is OFF everywhere it is stored (turning it on is an owner decision)', case when not exists (select 1 from file_integration_settings where cloud_files_enabled) then 'ok (off)' else 'ON for at least one company: owner decision, not a fault' end
union all select 'a Protected verification is recorded (an owner action; none is created by the migration)', case when not exists (select 1 from file_integration_settings where protected_verified_at is not null) then 'ok (none)' else 'recorded for ' || (select count(*)::text from file_integration_settings where protected_verified_at is not null) || ' company: owner action, not a fault' end
union all select 'no verification is recorded for a root that differs from the approved one', case when not exists (select 1 from file_integration_settings s where s.protected_verified_at is not null and (s.protected_verified_tenant is distinct from s.tenant_ref or s.protected_verified_site is distinct from s.site_ref or s.protected_verified_library is distinct from s.library_ref or s.protected_verified_root is distinct from s.protected_root_ref)) then 'ok' else 'STALE VERIFICATION PRESENT' end
union all select 'the file kind cloud exists on enquiry files and project files with the exact shape constraints and one live row per item revision',
       case when not exists (select 1 from pg_constraint where conname = 'proj_files_cloud_shape') or not exists (select 1 from pg_constraint where conname = 'crm_files_cloud_shape')
              or not exists (select 1 from pg_constraint where conname = 'proj_files_kind_check' and pg_get_constraintdef(oid) like '%cloud%') or not exists (select 1 from pg_constraint where conname = 'crm_files_kind_check' and pg_get_constraintdef(oid) like '%cloud%')
              or to_regclass('public.uq_proj_files_cloud_live') is null or to_regclass('public.uq_crm_files_cloud_live') is null then 'MISSING' else 'ok' end
union all select 'the cloud file identity cannot be changed, a Microsoft file is never a commercial original, a Microsoft file reaches an output only through the Microsoft submission',
       case when exists (select 1 from pg_trigger where tgname = 'cloud_file_row_guard' and tgrelid = 'public.proj_files'::regclass) and exists (select 1 from pg_trigger where tgname = 'cloud_file_row_guard' and tgrelid = 'public.crm_files'::regclass)
             and exists (select 1 from pg_trigger where tgname = 'crm_cloud_not_commercial_guard' and tgrelid = 'public.crm_proposals'::regclass) and exists (select 1 from pg_trigger where tgname = 'crm_cloud_not_commercial_guard' and tgrelid = 'public.crm_quotation_lines'::regclass)
             and exists (select 1 from pg_trigger where tgname = 'proj_output_cloud_guard' and tgrelid = 'public.proj_task_output_versions'::regclass) then 'ok' else 'MISSING' end
union all select 'a Microsoft file has no stored copy: no cloud row carries a storage path or URL (counts must be 0)',
       case when (select count(*) from proj_files where kind = 'cloud' and (storage_path is not null or url is not null)) + (select count(*) from crm_files where kind = 'cloud' and (storage_path is not null or url is not null)) = 0 then 'ok (0)' else 'VIOLATION' end
union all select 'no commercial purpose on any Microsoft Sales file (counts must be 0)', case when (select count(*) from crm_files where kind = 'cloud' and purpose not in ('brief', 'other')) = 0 then 'ok (0)' else 'VIOLATION' end
union all select 'evidence: digest columns are nullable only together with the metadata shape (constraints present)',
       case when (select count(*) from pg_constraint where conname in ('proj_output_protected_copies_evidence_shape', 'proj_output_approval_checks_evidence_shape', 'proj_pilot_submission_claims_evidence_shape', 'proj_output_pilot_submissions_evidence_shape')) = 4 then 'ok' else 'MISSING' end
union all select 'evidence: every row is either a complete digest row or a complete metadata row (counts of rows breaking the shape must be 0)',
       case when (select count(*) from proj_output_protected_copies where evidence_kind = 'sha256' and sha256 is null) + (select count(*) from proj_output_protected_copies where evidence_kind = 'metadata' and (sha256 is not null or protected_etag is null or source_etag is null or attempt_no is null)) = 0 then 'ok (0)' else 'VIOLATION' end
union all select 'handover clearance can name one exact cloud item and revision (constraint present)', case when exists (select 1 from pg_constraint where conname = 'crm_file_clearances_shape') then 'ok' else 'MISSING' end
union all select 'function ' || f.sig,
       case when to_regprocedure(f.sig) is null then 'MISSING'
            when (select p.prosrc !~ f.marker from pg_proc p where p.oid = to_regprocedure(f.sig)) then 'OLD BODY INSTALLED'
            when has_function_privilege('anon', f.sig, 'execute') then 'EXPOSED to anon'
            when has_function_privilege('authenticated', f.sig, 'execute') is distinct from f.app_can_run then case when f.app_can_run then 'app role cannot run it' else 'EXPOSED to the app role' end
            when exists (select 1 from pg_roles where rolname = 'service_role') and has_function_privilege('service_role', f.sig, 'execute') is distinct from f.server_can_run then case when f.server_can_run then 'server role cannot run it' else 'EXPOSED to the server role (a hosted project grants it by default; row 91 revokes it: install or re-apply row 91)' end
            else 'ok' end
  from (values
  ('public.cloud_file_extension(text)', 'substring', true, false),
  ('public.cloud_file_extension_allowed(text)', 'unitypackage', true, false),
  ('public.cloud_file_name_valid(text)', 'cntrl', true, false),
  ('public.file_protected_verification_state(uuid)', '90 days', true, false),
  ('public.file_protected_verification_valid(uuid)', 'file_protected_verification_state', false, false),
  ('public.file_cloud_company_on(uuid)', 'cloud_files_enabled', false, false),
  ('public.file_cloud_enabled(text,uuid)', 'file_cloud_company_on', true, false),
  ('public.file_cloud_protected_ok(text,uuid)', 'file_protected_verification_valid', true, false),
  ('public.file_cloud_require(text,uuid,boolean)', 'not switched on for this company', false, false),
  ('public.file_protected_verification_set(uuid,text,text,text,text,text,text)', 'REFUSED', false, false),
  ('public.file_protected_verification_clear(uuid)', 'protected_verified_at = null', false, false),
  ('public.proj_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)', 'cloud_file_require|file_cloud_require', false, true),
  ('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)', 'stay in the normal Sales store', false, true),
  ('public.proj_cloud_file_open(uuid)', 'file_cloud_require', true, false),
  ('public.crm_cloud_file_open(uuid)', 'file_cloud_require', true, false),
  ('public.proj_file_usable(uuid,uuid)', 'enginious.cloud_output', false, false),
  ('public.crm_file_request_save(uuid,bigint,text,text,uuid)', 'Microsoft files hold briefs', true, false),
  ('public.crm_file_is_handover_eligible(uuid)', 'cloud', false, false),
  ('public.crm_input_still_cleared(uuid,uuid)', 'file_cloud_company_on', false, false),
  ('public.crm_file_clear_for_project(uuid,boolean)', 'cloud_revision', true, false),
  ('public.crm_handover_select_input(uuid,uuid,boolean,text,uuid)', 'CHANGED: cloud allowed', true, false),
  ('public.proj_handover_inputs(uuid,boolean)', '''kind''', true, false),
  ('public.proj_handover_input_access(uuid,boolean)', 'item_id', true, false),
  ('public.proj_pilot_submission_claim(uuid,text,uuid,text,text,text,text)', 'evidence_kind', true, false),
  ('public.proj_pilot_submit_task_output(uuid,uuid,integer,text,text,integer,uuid,text)', 'evidence_kind', true, false),
  ('public.proj_pilot_decide_approved(uuid,uuid,text,text,text)', 'verified by its Microsoft record', false, true),
  ('public.proj_pilot_approval_guard()', 'file_protected_verification_valid', false, false),
  ('public.proj_protected_copy_get(uuid)', 'evidence_kind', true, false),
  ('public.proj_cloud_submit_check(uuid,uuid)', 'file_cloud_require', false, false),
  ('public.proj_pilot_submission_claim_meta(uuid,text,uuid,text,text,text,text,bigint,text)', 'metadata', true, false),
  ('public.proj_pilot_submit_task_output_meta(uuid,uuid,integer,text,text,integer,uuid,boolean)', 'enginious.cloud_output', true, false),
  ('public.proj_cloud_actor_submission(uuid,uuid)', 'file_cloud_require', false, false),
  ('public.proj_copy_attempt_start(uuid,uuid,text)', 'interval ''10 minutes''', false, true),
  ('public.proj_copy_attempt_note_folder(uuid,uuid,integer,text,text)', 'different folder', false, true),
  ('public.proj_copy_attempt_note_destination(uuid,uuid,integer,text)', 'different item from the source', false, true),
  ('public.proj_copy_attempt_resume(uuid,uuid)', 'folder_parent_id', false, true),
  ('public.proj_cloud_approval_precheck(uuid,uuid,text,text,text,text,text)', 'config_mismatch', false, true),
  ('public.cloud_same_content(text,text,text,bigint,text,text,text,bigint)', 'current:', true, false),
  ('public.proj_task_latest_output(uuid)', 'latest_version_no', true, false),
  ('public.proj_output_versions_summary(uuid[])', 'unreadable', true, false),
  ('public.proj_copy_attempt_mark(uuid,uuid,integer,text)', 'replaced by a newer attempt', false, true),
  ('public.proj_cloud_copy_register(uuid,uuid,integer,text,text,text,text,bigint,text,text,text,text,bigint,text,timestamptz,boolean)', 'not in the folder recorded for this attempt', false, true),
  ('public.proj_copy_attempt_state(uuid)', 'can_start_new', true, false),
  ('public.proj_pilot_decide_approved_meta(uuid,uuid,text,text,text,text,bigint,text,boolean)', 'metadata', false, true)
  ) as f(sig, marker, app_can_run, server_can_run)
-- ---- install-order row 91: migration 20270126000300 (follow-up). MISSING here means row 91 is not installed yet (on a clean database pack 51 installs it WITH row 89; a row 89 present without row 91 is a reviewer matter, pack 50). ----
union all select 'row 91 function ' || g.sig,
       case when to_regprocedure(g.sig) is null then 'MISSING'
            when (select p.prosrc !~ g.marker from pg_proc p where p.oid = to_regprocedure(g.sig)) then 'OLD BODY INSTALLED'
            when has_function_privilege('anon', g.sig, 'execute') then 'EXPOSED to anon'
            when has_function_privilege('authenticated', g.sig, 'execute') is distinct from g.app_can_run then case when g.app_can_run then 'app role cannot run it' else 'EXPOSED to the app role' end
            when exists (select 1 from pg_roles where rolname = 'service_role') and has_function_privilege('service_role', g.sig, 'execute') is distinct from g.server_can_run then case when g.server_can_run then 'server role cannot run it' else 'EXPOSED to the server role (a hosted project grants it by default; row 91 revokes it: install or re-apply row 91)' end
            else 'ok' end
  from (values
  ('public.crm_file_cloud_states(uuid)', 'moved_out.\) then .missing..*observed_version is null then .unknown.', true, false),
  ('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)', 'crm_cloud_observe', false, true),
  ('public.crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)', 'p_replace', false, false),
  ('public.proj_file_plan_usable(uuid,uuid)', 'submission_export', true, false),
  ('public.proj_plan_file_choices(uuid)', 'proj_file_plan_usable', true, false),
  ('public.proj_dp_link_file(uuid,text,uuid,uuid,text)', 'proj_file_plan_usable', true, false),
  ('public.proj_dp_os_extras(uuid)', 'proj_file_plan_usable', true, false)
  ) as g(sig, marker, app_can_run, server_can_run)
union all select 'row 91: each follow-up function exists exactly once (no second overload makes the state ambiguous)',
       case when (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('crm_file_cloud_states', 'crm_cloud_observe', 'crm_cloud_file_record', 'proj_file_plan_usable', 'proj_plan_file_choices', 'proj_dp_link_file', 'proj_dp_os_extras')) = 7 then 'ok'
            when to_regprocedure('public.proj_file_plan_usable(uuid,uuid)') is null then 'MISSING (row 91 not installed)' else 'AMBIGUOUS (a second overload exists)' end
union all select 'row 91: proj_file_usable is NOT relaxed (still refuses a Microsoft file outside the Microsoft submission)',
       case when to_regprocedure('public.proj_file_usable(uuid,uuid)') is not null and (select p.prosrc ~ 'enginious.cloud_output' from pg_proc p where p.oid = to_regprocedure('public.proj_file_usable(uuid,uuid)')) then 'ok' else 'CHANGED' end
union all select 'row 91: no delivery-plan attachment links a Microsoft file that belongs to a DIFFERENT project than the link (cross-project mismatches only; this does not prove every link is visible to every caller) (count must be 0)',
       case when to_regprocedure('public.proj_file_plan_usable(uuid,uuid)') is null then 'MISSING (row 91 not installed)'
            when (select count(*) from proj_trk_file_links l join proj_files f on f.id = l.file_id where f.kind = 'cloud' and f.project_id is distinct from l.project_id) = 0 then 'ok (0)' else 'VIOLATION' end;
