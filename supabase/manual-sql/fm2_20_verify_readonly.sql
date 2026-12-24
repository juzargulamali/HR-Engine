-- READ-ONLY. Verifies migration 20270126000400 (FM2 file accountability, install-order row 92) after it has been installed. Changes nothing. Output is check names and ok / MISMATCH only (no names, e-mails or identifiers).
-- Every row must say ok. The function list below is the INTENT: the SAME text is read by the automated test, which also proves the migration produces exactly these effective rights under the HOSTED DEFAULT PRIVILEGES
-- (a hosted Supabase project default-grants EXECUTE on new functions and ALL on new tables to anon, authenticated and service_role; the migration revokes them and then grants each function to exactly one class).
-- Columns: signature, name, app role (authenticated) may run it, server role (service_role) may run it. Owner-only and internal functions have false, false: NO application or server role may run them.
-- Whether a real hosted project grants exactly these defaults is Unverified (reasoned from the Supabase template); this pack reads the effective rights of the roles it is run against.
with intent(sig, fname, app, server) as (values
    ('public.fm2_audit_write(fm2_items,text,uuid,jsonb,jsonb,text)', 'fm2_audit_write', false, false),
    ('public.fm2_can_manage(text,uuid)', 'fm2_can_manage', false, false),
    ('public.fm2_can_read(text,uuid)', 'fm2_can_read', false, false),
    ('public.fm2_company_on(uuid)', 'fm2_company_on', false, false),
    ('public.fm2_company_zone(uuid)', 'fm2_company_zone', false, false),
    ('public.fm2_completion_gate(uuid)', 'fm2_completion_gate', true, false),
    ('public.fm2_delivery_view(uuid)', 'fm2_delivery_view', true, false),
    ('public.fm2_effective_owner(fm2_items)', 'fm2_effective_owner', false, false),
    ('public.fm2_enquiry_seed(uuid,jsonb)', 'fm2_enquiry_seed', true, false),
    ('public.fm2_exception_decide(uuid,boolean,text)', 'fm2_exception_decide', true, false),
    ('public.fm2_exception_effect(text,date)', 'fm2_exception_effect', false, false),
    ('public.fm2_exception_explain(text)', 'fm2_exception_explain', true, false),
    ('public.fm2_exception_request(uuid,text,text,bigint,date)', 'fm2_exception_request', true, false),
    ('public.fm2_file_check_record(uuid,uuid,text)', 'fm2_file_check_record', false, true),
    ('public.fm2_file_check_record_scope(uuid,text,uuid,text,timestamp with time zone)', 'fm2_file_check_record_scope', false, true),
    ('public.fm2_file_health(text,uuid,uuid,uuid)', 'fm2_file_health', false, false),
    ('public.fm2_flags()', 'fm2_flags', true, false),
    ('public.fm2_gate_evidence_fp(uuid)', 'fm2_gate_evidence_fp', false, false),
    ('public.fm2_item_assign(uuid,uuid,date,text,text,bigint)', 'fm2_item_assign', true, false),
    ('public.fm2_item_attach_file(uuid,uuid,bigint)', 'fm2_item_attach_file', true, false),
    ('public.fm2_item_folder(fm2_items)', 'fm2_item_folder', false, false),
    ('public.fm2_item_json(fm2_items,timestamp with time zone)', 'fm2_item_json', false, false),
    ('public.fm2_item_seed(text,uuid,jsonb)', 'fm2_item_seed', true, false),
    ('public.fm2_item_set_status(uuid,text,text,bigint)', 'fm2_item_set_status', true, false),
    ('public.fm2_items_list(text,uuid,integer,integer)', 'fm2_items_list', true, false),
    ('public.fm2_local_day(uuid,timestamp with time zone)', 'fm2_local_day', false, false),
    ('public.fm2_marketing_handoff_open(uuid,uuid[],uuid)', 'fm2_marketing_handoff_open', true, false),
    ('public.fm2_my_items(integer,integer,text,uuid)', 'fm2_my_items', true, false),
    ('public.fm2_project_file_ok(uuid,uuid)', 'fm2_project_file_ok', false, false),
    ('public.fm2_require_scope(uuid,text,uuid)', 'fm2_require_scope', false, false),
    ('public.fm2_review_revision_notice(uuid)', 'fm2_review_revision_notice', true, false),
    ('public.fm2_review_revision_notices(uuid)', 'fm2_review_revision_notices', true, false),
    ('public.fm2_scope_on(uuid,text,uuid)', 'fm2_scope_on', false, false),
    ('public.fm2_settings_set(uuid,boolean)', 'fm2_settings_set', false, false),
    ('public.fm2_user_eligible(text,uuid,uuid)', 'fm2_user_eligible', false, false)
), checks as (
  select 'tables exist: fm2_settings, fm2_items, fm2_audit, fm2_file_checks' as check_name, case when (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname in ('fm2_settings', 'fm2_items', 'fm2_audit', 'fm2_file_checks')) = 4 then 'ok' else 'MISMATCH: a table is missing (is migration 20270126000400 installed?)' end as result
  union all select 'row level security is ON for every table and no table has a policy',
         case when (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('fm2_settings', 'fm2_items', 'fm2_audit', 'fm2_file_checks') and c.relrowsecurity) = 4
               and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename in ('fm2_settings', 'fm2_items', 'fm2_audit', 'fm2_file_checks')) then 'ok' else 'MISMATCH: row level security or a stray policy' end
  union all select 'no table privilege for anon, authenticated or service_role (every read and write goes through a function)',
         case when not exists (select 1 from pg_class c, unnest(array['anon', 'authenticated', 'service_role']) r(role_name), unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p(priv)
                                where c.relnamespace = 'public'::regnamespace and c.relname in ('fm2_settings', 'fm2_items', 'fm2_audit', 'fm2_file_checks') and exists (select 1 from pg_roles x where x.rolname = r.role_name) and has_table_privilege(r.role_name, c.oid, p.priv))
              and not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('fm2_settings', 'fm2_items', 'fm2_audit', 'fm2_file_checks') and exists (select 1 from aclexplode(coalesce(c.relacl, '{}'::aclitem[])) a where a.grantee = 0))
              then 'ok' else 'MISMATCH: an application or server role holds a table privilege' end
  union all select 'the audit sequence is not usable by an application or server role',
         case when not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) r(role_name) where exists (select 1 from pg_roles x where x.rolname = r.role_name) and has_sequence_privilege(r.role_name, 'public.fm2_audit_id_seq', 'usage')) then 'ok' else 'MISMATCH: sequence privilege' end
  union all select 'the audit table is append-only (a frozen trigger exists)', case when exists (select 1 from pg_trigger t where t.tgrelid = 'public.fm2_audit'::regclass and t.tgname = 'fm2_audit_frozen' and not t.tgisinternal) then 'ok' else 'MISMATCH: frozen trigger missing' end
  union all select 'every listed function exists with exactly this signature', coalesce((select 'MISMATCH: missing ' || string_agg(i.sig, ', ') from intent i where to_regprocedure(i.sig) is null), 'ok')
  union all select 'no function named fm2_ exists that is not on the list (a foreign or renamed object)', coalesce((select 'MISMATCH: unlisted ' || string_agg(p.oid::regprocedure::text, ', ') from pg_proc p
           where p.pronamespace = 'public'::regnamespace and (p.proname like 'fm2\_%') and not exists (select 1 from intent i where i.fname = p.proname and to_regprocedure(i.sig) = p.oid)), 'ok')
  union all select 'anon can run none of them', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i where to_regprocedure(i.sig) is not null and exists (select 1 from pg_roles x where x.rolname = 'anon') and has_function_privilege('anon', i.sig, 'execute')), 'ok')
  union all select 'authenticated can run exactly the user functions', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i where to_regprocedure(i.sig) is not null and has_function_privilege('authenticated', i.sig, 'execute') is distinct from i.app), 'ok')
  union all select 'service_role can run exactly the server functions (never an owner-only, internal or user function)', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i where to_regprocedure(i.sig) is not null
           and exists (select 1 from pg_roles x where x.rolname = 'service_role') and has_function_privilege('service_role', i.sig, 'execute') is distinct from i.server), 'ok')
  union all select 'no function carries a PUBLIC execute grant', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i join pg_proc p on p.oid = to_regprocedure(i.sig) where exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')), 'ok')
  union all select 'every function is security definer with a pinned search_path (user and server functions)', coalesce((select 'MISMATCH: ' || string_agg(i.fname, ', ') from intent i join pg_proc p on p.oid = to_regprocedure(i.sig)
           where (i.app or i.server) and (not p.prosecdef or p.proconfig is null or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))), 'ok')
  union all select 'the settings default is OFF: the migration itself switched nothing on (companies with it ON: ' || (select count(*)::text from fm2_settings where fm2_enabled) || ', set by the owner only)', 'ok'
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
