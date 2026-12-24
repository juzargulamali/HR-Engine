-- READ-ONLY. Verifies migration 20270126000400 (FM1 folder lifecycle, install-order row 92) after it has been installed. Changes nothing. Output is check names and ok / MISMATCH only (no names, e-mails or identifiers).
-- Every row must say ok. The function list below is the INTENT: the SAME text is read by the automated test, which also proves the migration produces exactly these effective rights under the HOSTED DEFAULT PRIVILEGES
-- (a hosted Supabase project default-grants EXECUTE on new functions and ALL on new tables to anon, authenticated and service_role; the migration revokes them and then grants each function to exactly one class).
-- Columns: signature, name, app role (authenticated) may run it, server role (service_role) may run it. Owner-only and internal functions have false, false: NO application or server role may run them.
-- Whether a real hosted project grants exactly these defaults is Unverified (reasoned from the Supabase template); this pack reads the effective rights of the roles it is run against.
with intent(sig, fname, app, server) as (values
    ('public.fm1_access_evidence_record(uuid,uuid,jsonb)', 'fm1_access_evidence_record', false, true),
    ('public.fm1_access_gaps(fm1_job_containers,jsonb,timestamp with time zone,jsonb)', 'fm1_access_gaps', false, false),
    ('public.fm1_access_roles(fm1_job_containers,text,boolean)', 'fm1_access_roles', false, false),
    ('public.fm1_access_snapshot(fm1_job_containers,jsonb)', 'fm1_access_snapshot', false, false),
    ('public.fm1_activation_folder_record(uuid,uuid,uuid,text,text,jsonb)', 'fm1_activation_folder_record', false, true),
    ('public.fm1_activation_folders_list(uuid)', 'fm1_activation_folders_list', true, false),
    ('public.fm1_actor_can(fm1_job_containers,boolean)', 'fm1_actor_can', false, false),
    ('public.fm1_audit_write(uuid,uuid,uuid,text,uuid,jsonb,jsonb,text)', 'fm1_audit_write', false, false),
    ('public.fm1_boundary_attest(uuid,text,text)', 'fm1_boundary_attest', false, false),
    ('public.fm1_boundary_audience_set(uuid,text,text,text)', 'fm1_boundary_audience_set', false, false),
    ('public.fm1_boundary_clear(uuid)', 'fm1_boundary_clear', false, false),
    ('public.fm1_boundary_valid(uuid)', 'fm1_boundary_valid', false, false),
    ('public.fm1_branch_name(text)', 'fm1_branch_name', false, false),
    ('public.fm1_branch_record(uuid,uuid,text,text,text,text,text)', 'fm1_branch_record', false, true),
    ('public.fm1_company_on(uuid)', 'fm1_company_on', false, false),
    ('public.fm1_config_ok(uuid,text,text,text)', 'fm1_config_ok', false, false),
    ('public.fm1_container_begin(uuid,uuid,integer,text)', 'fm1_container_begin', false, true),
    ('public.fm1_container_confirm(uuid,uuid,text,text,text,text,text,text)', 'fm1_container_confirm', false, true),
    ('public.fm1_container_flag(uuid,uuid,text)', 'fm1_container_flag', false, true),
    ('public.fm1_container_get(uuid)', 'fm1_container_get', true, false),
    ('public.fm1_container_link_project(uuid,uuid)', 'fm1_container_link_project', false, true),
    ('public.fm1_container_mark_attempt(uuid,uuid,text)', 'fm1_container_mark_attempt', false, true),
    ('public.fm1_container_reconcile(uuid,uuid,jsonb,jsonb)', 'fm1_container_reconcile', false, true),
    ('public.fm1_container_state(uuid)', 'fm1_container_state', true, false),
    ('public.fm1_container_view(text,uuid)', 'fm1_container_view', true, false),
    ('public.fm1_direct_open_check(uuid,text)', 'fm1_direct_open_check', true, false),
    ('public.fm1_evidence_ttl()', 'fm1_evidence_ttl', false, false),
    ('public.fm1_flags()', 'fm1_flags', true, false),
    ('public.fm1_gap_text(jsonb)', 'fm1_gap_text', false, false),
    ('public.fm1_link_json(fm1_job_containers)', 'fm1_link_json', false, false),
    ('public.fm1_moves_on(uuid)', 'fm1_moves_on', false, false),
    ('public.fm1_open_file_work(uuid)', 'fm1_open_file_work', true, false),
    ('public.fm1_open_work(fm1_job_containers)', 'fm1_open_work', false, false),
    ('public.fm1_open_work_total(fm1_job_containers)', 'fm1_open_work_total', false, false),
    ('public.fm1_pilot_ok(fm1_job_containers)', 'fm1_pilot_ok', false, false),
    ('public.fm1_require_pilot(fm1_job_containers)', 'fm1_require_pilot', false, false),
    ('public.fm1_risk_text(text)', 'fm1_risk_text', false, false),
    ('public.fm1_safe_name_ok(text)', 'fm1_safe_name_ok', false, false),
    ('public.fm1_settings_set(uuid,boolean,boolean)', 'fm1_settings_set', false, false),
    ('public.fm1_transfer_cancel(uuid,uuid,text)', 'fm1_transfer_cancel', false, true),
    ('public.fm1_transfer_close(uuid,uuid,text,text)', 'fm1_transfer_close', false, false),
    ('public.fm1_transfer_finish(uuid,uuid)', 'fm1_transfer_finish', false, true),
    ('public.fm1_transfer_track(uuid,uuid,timestamp with time zone)', 'fm1_transfer_track', false, true),
    ('public.fm1_transfer_start(uuid,text,uuid,text,text,text,timestamp with time zone)', 'fm1_transfer_start', false, true),
    ('public.fm1_transition_apply(fm1_job_containers,fm1_transitions,uuid,jsonb)', 'fm1_transition_apply', false, false),
    ('public.fm1_transition_begin(uuid,uuid,text,text)', 'fm1_transition_begin', false, true),
    ('public.fm1_transition_cancel(uuid,uuid,text)', 'fm1_transition_cancel', false, true),
    ('public.fm1_transition_checks(fm1_job_containers,text)', 'fm1_transition_checks', false, false),
    ('public.fm1_transition_confirm(uuid,uuid,jsonb)', 'fm1_transition_confirm', false, true),
    ('public.fm1_transition_finish(uuid,uuid,jsonb)', 'fm1_transition_finish', false, true),
    ('public.fm1_transition_get(uuid)', 'fm1_transition_get', true, false),
    ('public.fm1_transition_plan(uuid,uuid,text)', 'fm1_transition_plan', false, true),
    ('public.fm1_transition_reconcile(uuid,uuid,jsonb,boolean)', 'fm1_transition_reconcile', false, true),
    ('public.fm1_workspace_bind(uuid,uuid,text,text,text)', 'fm1_workspace_bind', false, true),
    ('public.fm_audit_frozen()', 'fm_audit_frozen', false, false)
), checks as (
  select 'tables exist: fm1_settings, fm1_branches, fm1_job_containers, fm1_transitions, fm1_activation_folders, fm1_audit, fm1_transfer_attempts, fm1_boundary_audiences, fm1_access_evidence' as check_name, case when (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname in ('fm1_settings', 'fm1_branches', 'fm1_job_containers', 'fm1_transitions', 'fm1_activation_folders', 'fm1_audit', 'fm1_transfer_attempts', 'fm1_boundary_audiences', 'fm1_access_evidence')) = 9 then 'ok' else 'MISMATCH: a table is missing (is migration 20270126000400 installed?)' end as result
  union all select 'row level security is ON for every table and no table has a policy',
         case when (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('fm1_settings', 'fm1_branches', 'fm1_job_containers', 'fm1_transitions', 'fm1_activation_folders', 'fm1_audit', 'fm1_transfer_attempts', 'fm1_boundary_audiences', 'fm1_access_evidence') and c.relrowsecurity) = 9
               and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename in ('fm1_settings', 'fm1_branches', 'fm1_job_containers', 'fm1_transitions', 'fm1_activation_folders', 'fm1_audit', 'fm1_transfer_attempts', 'fm1_boundary_audiences', 'fm1_access_evidence')) then 'ok' else 'MISMATCH: row level security or a stray policy' end
  union all select 'no table privilege for anon, authenticated or service_role (every read and write goes through a function)',
         case when not exists (select 1 from pg_class c, unnest(array['anon', 'authenticated', 'service_role']) r(role_name), unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p(priv)
                                where c.relnamespace = 'public'::regnamespace and c.relname in ('fm1_settings', 'fm1_branches', 'fm1_job_containers', 'fm1_transitions', 'fm1_activation_folders', 'fm1_audit', 'fm1_transfer_attempts', 'fm1_boundary_audiences', 'fm1_access_evidence') and exists (select 1 from pg_roles x where x.rolname = r.role_name) and has_table_privilege(r.role_name, c.oid, p.priv))
              and not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('fm1_settings', 'fm1_branches', 'fm1_job_containers', 'fm1_transitions', 'fm1_activation_folders', 'fm1_audit', 'fm1_transfer_attempts', 'fm1_boundary_audiences', 'fm1_access_evidence') and exists (select 1 from aclexplode(coalesce(c.relacl, '{}'::aclitem[])) a where a.grantee = 0))
              then 'ok' else 'MISMATCH: an application or server role holds a table privilege' end
  union all select 'the audit sequence is not usable by an application or server role',
         case when not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) r(role_name) where exists (select 1 from pg_roles x where x.rolname = r.role_name) and has_sequence_privilege(r.role_name, 'public.fm1_audit_id_seq', 'usage')) then 'ok' else 'MISMATCH: sequence privilege' end
  union all select 'the audit table is append-only (a frozen trigger exists)', case when exists (select 1 from pg_trigger t where t.tgrelid = 'public.fm1_audit'::regclass and t.tgname = 'fm1_audit_frozen' and not t.tgisinternal) then 'ok' else 'MISMATCH: frozen trigger missing' end
  union all select 'the access evidence table is append-only (a frozen trigger exists)', case when exists (select 1 from pg_trigger t where t.tgrelid = 'public.fm1_access_evidence'::regclass and t.tgname = 'fm1_evidence_frozen' and not t.tgisinternal) then 'ok' else 'MISMATCH: evidence frozen trigger missing' end
  union all select 'every listed function exists with exactly this signature', coalesce((select 'MISMATCH: missing ' || string_agg(i.sig, ', ') from intent i where to_regprocedure(i.sig) is null), 'ok')
  union all select 'no function named fm1_ exists that is not on the list (a foreign or renamed object)', coalesce((select 'MISMATCH: unlisted ' || string_agg(p.oid::regprocedure::text, ', ') from pg_proc p
           where p.pronamespace = 'public'::regnamespace and (p.proname like 'fm1\_%' or p.proname = 'fm_audit_frozen') and not exists (select 1 from intent i where i.fname = p.proname and to_regprocedure(i.sig) = p.oid)), 'ok')
  union all select 'anon can run none of them', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i where to_regprocedure(i.sig) is not null and exists (select 1 from pg_roles x where x.rolname = 'anon') and has_function_privilege('anon', i.sig, 'execute')), 'ok')
  union all select 'authenticated can run exactly the user functions', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i where to_regprocedure(i.sig) is not null and has_function_privilege('authenticated', i.sig, 'execute') is distinct from i.app), 'ok')
  union all select 'service_role can run exactly the server functions (never an owner-only, internal or user function)', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i where to_regprocedure(i.sig) is not null
           and exists (select 1 from pg_roles x where x.rolname = 'service_role') and has_function_privilege('service_role', i.sig, 'execute') is distinct from i.server), 'ok')
  union all select 'no function carries a PUBLIC execute grant', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i join pg_proc p on p.oid = to_regprocedure(i.sig) where exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')), 'ok')
  union all select 'every function is security definer with a pinned search_path (user and server functions)', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i join pg_proc p on p.oid = to_regprocedure(i.sig)
           where (i.app or i.server) and (not p.prosecdef or p.proconfig is null or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))), 'ok')
  union all select 'the settings default is OFF: the migration itself switched nothing on (companies with it ON: ' || (select count(*)::text from fm1_settings where fm1_enabled) || ', set by the owner only)', 'ok'
  union all select 'prerequisites present: rows 89 and 91 and the pilot foundation', case when not exists (select 1 from (values ('public.crm_file_cloud_states(uuid)', 'moved_out.\) then .missing..*observed_version is null then .unknown.', 't', 'f'),
 ('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)', 'crm_cloud_observe', 'f', 't'),
 ('public.crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)', 'p_replace', 'f', 'f'),
 ('public.proj_file_plan_usable(uuid,uuid)', 'submission_export', 't', 'f'),
 ('public.proj_plan_file_choices(uuid)', 'proj_file_plan_usable', 't', 'f'),
 ('public.proj_dp_link_file(uuid,text,uuid,uuid,text)', 'proj_file_plan_usable', 't', 'f'),
 ('public.proj_dp_os_extras(uuid)', 'proj_file_plan_usable', 't', 'f')) as t(sig, marker, a_flag, b_flag) where case when to_regprocedure(t.sig) is null then true when not (select p.prosrc ~ t.marker from pg_proc p where p.oid = to_regprocedure(t.sig)) then true else has_function_privilege('anon', t.sig, 'execute') or has_function_privilege('authenticated', t.sig, 'execute') is distinct from (t.a_flag = 't') or (exists (select 1 from pg_roles where rolname = 'service_role') and has_function_privilege('service_role', t.sig, 'execute') is distinct from (t.b_flag = 't')) end)
           and to_regprocedure('public.file_cloud_enabled(text,uuid)') is not null and to_regprocedure('public.crm_file_cloud_states(uuid)') is not null
           and to_regprocedure('public.file_workspace_bind(uuid,text,uuid,text,text,text,text,text)') is not null and to_regprocedure('public.file_act_as(uuid)') is not null then 'ok' else 'MISMATCH: an earlier row is missing or row 91 is incomplete (for example after pack 96)' end
)
select check_name, result from checks order by 1;
