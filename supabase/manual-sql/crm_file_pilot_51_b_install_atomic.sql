-- OWNER-RUN. CHANGES THE DATABASE. GENERATED FILE: do not edit; regenerate with  node scripts/build-b-install-atomic.mjs  (the check  node scripts/build-b-install-atomic.mjs --check  and a test fail when this file drifts).
-- Installs Session B's Microsoft file management (install-order row 89 then row 91) on a CLEAN database in ONE TRANSACTION: if the guard, any statement or the final verification fails, NOTHING is installed (the transaction
-- aborts before COMMIT). There is no committed state in which row 89 is installed without row 91's server-role privilege correction.
--   embedded unchanged: supabase/migrations/20270126000100_microsoft_file_management.sql  (114193 bytes, sha256 94b45a76c56df91b9c90d6f5d3f3f73e3ba8157b8771bad3e17c2aacbdb8b251)
--   embedded unchanged: supabase/migrations/20270126000300_microsoft_file_management_followup.sql  (26244 bytes, sha256 2009fd90194167bbd1062f331f4c0fc45e897b38ed97a23ef9406cc303b584f3)
--   checks embedded verbatim: supabase/manual-sql/crm_file_pilot_41_cloud_files_verify_readonly.sql  (17167 bytes, sha256 f506aacfd0691c901cc79b5bb2daccf66f0ad73840eb1e88a9a6c024b3f234d0)
-- WHEN TO USE IT. Only on a CLEAN BASELINE: pack 50 says CLASSIFICATION CLEAN with "row 89 base absent" and the follow-up absent (and pack 40 has been read). The guard below IS pack 50's classification (the same text, embedded unchanged) and REFUSES
-- (changing nothing) unless it says CLEAN with both absent: a STOP, a stale history record, a partial or existing row 89, an unrecognised or missing earlier definition: then STOP and send pack 50's output to the reviewer (forward reconciliation, never this file). A committed row 89 ALONE is NOT enough: always install row 91 with it (this file does both). Pack 96 will not restore the stricter
-- server-role grants this file leaves in place, and pack 43's audit permanently blocks pack 95 even after pack 44.
-- WHAT IT DOES NOT DO. It does not install Session C's migration (separate path, row 90), writes NO migration-history row (the Supabase history table is never touched; if your route needs a history row that is a separate owner decision),
-- switches nothing ON, enrols nobody. Where a tooling route (the Supabase CLI applying the two files one by one) cannot give the same guarantee it is HELD for this package: use this file for the manual owner route.
-- HOW: paste the whole file into the SQL editor and run it ONCE. The last statement runs only AFTER the commit succeeded and returns the row  'B install: committed'. An error at any point means nothing was installed (the transaction
-- never reached COMMIT); copy the message to the reviewer.
begin;

-- ===== GUARD: pack 50's classification (shared, embedded unchanged); installs only on a CLEAN database with row 89 and the follow-up both absent =====
do $guard$
declare v_code text; v_base text; v_b text; v_agree text; v_hist text; v_have int; v_total int; v_why text;
begin
  with
-- ===== BEGIN SHARED CLASSIFICATION =====
-- Everything from here to END SHARED CLASSIFICATION is ONE decision: node scripts/build-b-install-atomic.mjs embeds it UNCHANGED, character for character, in pack 51 (the all-or-nothing install), which runs it
-- before either migration and refuses unless it says CLEAN with the row 89 base and the follow-up both absent. Edit it only here, then regenerate pack 51 (a drift check and a test fail otherwise).
obj as (
  select * from (values
    ('public.crm_file_cloud_states(uuid)',                                                              'v_cloud',                  '3dd291a723a951752baeb85aeab35225', true,  'adc48f006a2fb920d7a9c78227d87cf8'),
    ('public.crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)',                          'p_replace',                'b9aa1de8072974b0d5e0870616fcc19b', false, null),
    ('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)',          'crm_cloud_observe',        'e1b21bd84c24e3937bae2fab4f892f8f', false, 'db651174c20bbd501ebd57a68d5ab3cb'),
    ('public.proj_file_plan_usable(uuid,uuid)',                                                         'submission_export',        '426d5afaa888d93abddfd1f02cc62000', true,  null),
    ('public.proj_plan_file_choices(uuid)',                                                             'proj_file_plan_usable',    'cef2c8fc022a946d2b82b83fceaf0403', true,  null),
    ('public.proj_dp_link_file(uuid,text,uuid,uuid,text)',                                              'proj_file_plan_usable',    'eb176d1afb8cf2abe094d64ceff73a55', true,  'cd7b017611c3b988df62c77527966acd'),
    ('public.proj_dp_os_extras(uuid)',                                                                  'proj_file_plan_usable',    '21ed26c234a8349f9c409065c5c89d38', true,  '1dbdea9f460eb4f67d9ab507770a7080')
  ) as t(sig, marker, fp, app_can_run, old_fp)
), cls as (
  select o.sig, o.marker,
    case when to_regprocedure(o.sig) is null then 'absent'
         when not (select p.prosrc ~ o.marker from pg_proc p where p.oid = to_regprocedure(o.sig))
           then case when o.old_fp is not null and (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(o.sig)) = o.old_fp then 'old body'
                     else 'UNRECOGNISED old body (marker absent, and the definition is none of the known earlier definitions)' end
         when (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(o.sig)) is distinct from o.fp then 'differing (marker present, definition not identical to this branch)'
         when has_function_privilege('anon', o.sig, 'execute') or has_function_privilege('authenticated', o.sig, 'execute') is distinct from o.app_can_run
           then 'differing (follow-up body, privileges differ)'
         else 'follow-up body' end as state
  from obj o
), itm as (
  -- EVERY object row 89 CREATES (not the ones it restates), derived mechanically: the catalog of a database before row 89 compared with the same database after row 89 (functions, tables, columns added to EXISTING tables,
  -- indexes, triggers, constraints; a test recomputes this diff and fails if this list differs). Objects that exist before row 89 are NOT in it. 'kindchk' = an existing kind check that row 89 widens to allow 'cloud'.
  select t.k, t.a, t.b, case t.k
      when 'fn' then to_regprocedure(t.a) is not null
      when 'tbl' then to_regclass('public.' || t.a) is not null
      when 'col' then exists (select 1 from pg_attribute x where x.attrelid = to_regclass('public.' || t.a) and x.attname = t.b and not x.attisdropped)
      when 'idx' then exists (select 1 from pg_class x where x.relnamespace = 'public'::regnamespace and x.relkind = 'i' and x.relname = t.a)
      when 'trg' then exists (select 1 from pg_trigger x where x.tgrelid = to_regclass('public.' || t.a) and x.tgname = t.b and not x.tgisinternal)
      when 'con' then exists (select 1 from pg_constraint x where x.conrelid = to_regclass('public.' || t.a) and x.conname = t.b)
      when 'kindchk' then exists (select 1 from pg_constraint x where x.conrelid = to_regclass('public.' || t.a) and x.conname = t.b and pg_get_constraintdef(x.oid) like '%cloud%')
    end as present
  from (values
    ('fn', 'public.cloud_file_extension(text)', null),
    ('fn', 'public.cloud_file_extension_allowed(text)', null),
    ('fn', 'public.cloud_file_name_valid(text)', null),
    ('fn', 'public.cloud_file_row_guard()', null),
    ('fn', 'public.cloud_same_content(text,text,text,bigint,text,text,text,bigint)', null),
    ('fn', 'public.crm_cloud_file_open(uuid)', null),
    ('fn', 'public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)', null),
    ('fn', 'public.crm_cloud_not_commercial_guard()', null),
    ('fn', 'public.file_cloud_audit_frozen()', null),
    ('fn', 'public.file_cloud_company_on(uuid)', null),
    ('fn', 'public.file_cloud_enabled(text,uuid)', null),
    ('fn', 'public.file_cloud_protected_ok(text,uuid)', null),
    ('fn', 'public.file_cloud_require(text,uuid,boolean)', null),
    ('fn', 'public.file_protected_verification_clear(uuid)', null),
    ('fn', 'public.file_protected_verification_set(uuid,text,text,text,text,text,text)', null),
    ('fn', 'public.file_protected_verification_state(uuid)', null),
    ('fn', 'public.file_protected_verification_valid(uuid)', null),
    ('fn', 'public.file_settings_cloud_audit()', null),
    ('fn', 'public.file_settings_verification_guard()', null),
    ('fn', 'public.proj_cloud_actor_submission(uuid,uuid)', null),
    ('fn', 'public.proj_cloud_approval_precheck(uuid,uuid,text,text,text,text,text)', null),
    ('fn', 'public.proj_cloud_copy_register(uuid,uuid,integer,text,text,text,text,bigint,text,text,text,text,bigint,text,timestamp with time zone,boolean)', null),
    ('fn', 'public.proj_cloud_file_open(uuid)', null),
    ('fn', 'public.proj_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)', null),
    ('fn', 'public.proj_cloud_submit_check(uuid,uuid)', null),
    ('fn', 'public.proj_copy_attempt_mark(uuid,uuid,integer,text)', null),
    ('fn', 'public.proj_copy_attempt_note_destination(uuid,uuid,integer,text)', null),
    ('fn', 'public.proj_copy_attempt_note_folder(uuid,uuid,integer,text,text)', null),
    ('fn', 'public.proj_copy_attempt_resume(uuid,uuid)', null),
    ('fn', 'public.proj_copy_attempt_start(uuid,uuid,text)', null),
    ('fn', 'public.proj_copy_attempt_state(uuid)', null),
    ('fn', 'public.proj_output_cloud_guard()', null),
    ('fn', 'public.proj_output_versions_summary(uuid[])', null),
    ('fn', 'public.proj_pilot_decide_approved_meta(uuid,uuid,text,text,text,text,bigint,text,boolean)', null),
    ('fn', 'public.proj_pilot_submission_claim_meta(uuid,text,uuid,text,text,text,text,bigint,text)', null),
    ('fn', 'public.proj_pilot_submit_task_output_meta(uuid,uuid,integer,text,text,integer,uuid,boolean)', null),
    ('fn', 'public.proj_task_latest_output(uuid)', null),
    ('tbl', 'file_cloud_audit', null),
    ('tbl', 'proj_output_copy_attempts', null),
    ('col', 'crm_file_clearances', 'cloud_item_id'),
    ('col', 'crm_file_clearances', 'cloud_revision'),
    ('col', 'crm_file_clearances', 'cloud_workspace_id'),
    ('col', 'crm_files', 'cloud_etag'),
    ('col', 'crm_files', 'cloud_item_id'),
    ('col', 'crm_files', 'cloud_origin'),
    ('col', 'crm_files', 'cloud_revision'),
    ('col', 'crm_files', 'cloud_workspace_id'),
    ('col', 'file_integration_settings', 'cloud_files_enabled'),
    ('col', 'file_integration_settings', 'protected_verified_at'),
    ('col', 'file_integration_settings', 'protected_verified_by'),
    ('col', 'file_integration_settings', 'protected_verified_library'),
    ('col', 'file_integration_settings', 'protected_verified_note'),
    ('col', 'file_integration_settings', 'protected_verified_root'),
    ('col', 'file_integration_settings', 'protected_verified_site'),
    ('col', 'file_integration_settings', 'protected_verified_tenant'),
    ('col', 'proj_files', 'cloud_ctag'),
    ('col', 'proj_files', 'cloud_etag'),
    ('col', 'proj_files', 'cloud_item_id'),
    ('col', 'proj_files', 'cloud_origin'),
    ('col', 'proj_files', 'cloud_revision'),
    ('col', 'proj_files', 'cloud_workspace_id'),
    ('col', 'proj_output_approval_checks', 'evidence_kind'),
    ('col', 'proj_output_approval_checks', 'protected_ctag'),
    ('col', 'proj_output_approval_checks', 'protected_etag'),
    ('col', 'proj_output_approval_checks', 'protected_item_id'),
    ('col', 'proj_output_approval_checks', 'protected_size'),
    ('col', 'proj_output_approval_checks', 'visibility_basis_at'),
    ('col', 'proj_output_approval_checks', 'visibility_basis_by'),
    ('col', 'proj_output_approval_checks', 'visibility_incomplete'),
    ('col', 'proj_output_pilot_submissions', 'evidence_kind'),
    ('col', 'proj_output_pilot_submissions', 'source_ctag'),
    ('col', 'proj_output_pilot_submissions', 'source_etag'),
    ('col', 'proj_output_pilot_submissions', 'source_size'),
    ('col', 'proj_output_pilot_submissions', 'visibility_basis_at'),
    ('col', 'proj_output_pilot_submissions', 'visibility_basis_by'),
    ('col', 'proj_output_pilot_submissions', 'visibility_incomplete'),
    ('col', 'proj_output_protected_copies', 'attempt_no'),
    ('col', 'proj_output_protected_copies', 'evidence_kind'),
    ('col', 'proj_output_protected_copies', 'protected_ctag'),
    ('col', 'proj_output_protected_copies', 'protected_etag'),
    ('col', 'proj_output_protected_copies', 'source_ctag'),
    ('col', 'proj_output_protected_copies', 'source_etag'),
    ('col', 'proj_output_protected_copies', 'visibility_basis_at'),
    ('col', 'proj_output_protected_copies', 'visibility_basis_by'),
    ('col', 'proj_output_protected_copies', 'visibility_incomplete'),
    ('col', 'proj_pilot_submission_claims', 'evidence_kind'),
    ('col', 'proj_pilot_submission_claims', 'source_ctag'),
    ('col', 'proj_pilot_submission_claims', 'source_etag'),
    ('col', 'proj_pilot_submission_claims', 'source_size'),
    ('idx', 'uq_crm_files_cloud_live', null),
    ('idx', 'uq_proj_files_cloud_live', null),
    ('idx', 'uq_proj_protected_copy_meta_dest', null),
    ('trg', 'crm_files', 'cloud_file_row_guard'),
    ('trg', 'crm_proposals', 'crm_cloud_not_commercial_guard'),
    ('trg', 'crm_quotation_lines', 'crm_cloud_not_commercial_guard'),
    ('trg', 'file_cloud_audit', 'file_cloud_audit_frozen'),
    ('trg', 'file_integration_settings', 'file_settings_cloud_audit'),
    ('trg', 'file_integration_settings', 'file_settings_verification_guard'),
    ('trg', 'proj_files', 'cloud_file_row_guard'),
    ('trg', 'proj_task_output_versions', 'proj_output_cloud_guard'),
    ('con', 'crm_file_clearances', 'crm_file_clearances_cloud_workspace_id_fkey'),
    ('con', 'crm_file_clearances', 'crm_file_clearances_shape'),
    ('con', 'crm_files', 'crm_files_cloud_shape'),
    ('con', 'crm_files', 'crm_files_cloud_workspace_id_fkey'),
    ('con', 'file_integration_settings', 'file_integration_protected_verification_shape'),
    ('con', 'proj_files', 'proj_files_cloud_shape'),
    ('con', 'proj_files', 'proj_files_cloud_workspace_id_fkey'),
    ('con', 'proj_output_approval_checks', 'proj_output_approval_checks_evidence_kind_check'),
    ('con', 'proj_output_approval_checks', 'proj_output_approval_checks_evidence_shape'),
    ('con', 'proj_output_approval_checks', 'proj_output_approval_checks_visibility_basis'),
    ('con', 'proj_output_pilot_submissions', 'proj_output_pilot_submissions_evidence_kind_check'),
    ('con', 'proj_output_pilot_submissions', 'proj_output_pilot_submissions_evidence_shape'),
    ('con', 'proj_output_pilot_submissions', 'proj_output_pilot_submissions_source_size_check'),
    ('con', 'proj_output_pilot_submissions', 'proj_output_pilot_submissions_visibility_basis'),
    ('con', 'proj_output_protected_copies', 'proj_output_protected_copies_evidence_kind_check'),
    ('con', 'proj_output_protected_copies', 'proj_output_protected_copies_evidence_shape'),
    ('con', 'proj_output_protected_copies', 'proj_output_protected_copies_visibility_basis'),
    ('con', 'proj_pilot_submission_claims', 'proj_pilot_submission_claims_evidence_kind_check'),
    ('con', 'proj_pilot_submission_claims', 'proj_pilot_submission_claims_evidence_shape'),
    ('con', 'proj_pilot_submission_claims', 'proj_pilot_submission_claims_source_size_check'),
    ('kindchk', 'proj_files', 'proj_files_kind_check'),
    ('kindchk', 'crm_files', 'crm_files_kind_check')
  ) as t(k, a, b)
), req as (
  -- REQUIRED PREDECESSORS: functions rows 59 to 86 define and row 89 restates (and the three the follow-up replaces). pre = md5 of the definition (white space collapsed) BEFORE row 89, post = AFTER row 89, fu = the follow-up
  -- definition. The hashes come from this branch's migrations (rows 59, 85, 86 and row 89 itself) and were taken on disposable databases. A different hash is accepted ONLY after an independent source review (compare the owner's
  -- definition with the migration that defines it, then add the hash here and in the test); until then it is UNRECOGNISED and the classification is STOP.
  select * from (values
    ('public.crm_file_clear_for_project(uuid,boolean)', '161cb1d3f37e23fa78d2d330440347eb', '7e2e6d903767c51aaf9ad2349ca0b99b', null),
    ('public.crm_file_is_handover_eligible(uuid)', '49f4759bd0be68272cb0a033089e1b54', 'b7c3a32f80020e6e52444efbf92a7b34', null),
    ('public.crm_file_request_save(uuid,bigint,text,text,uuid)', '2a96e6ddc0b9e74b3e4eba6f40eda0c7', '90d17da44acd539e1918070a3211eeb1', null),
    ('public.crm_handover_select_input(uuid,uuid,boolean,text,uuid)', '9a2c2a145c346e8c99368b49fa2ae184', '6da928073bd47388675a78eeb9547ca6', null),
    ('public.crm_input_still_cleared(uuid,uuid)', '7a652321590471e2cde2a91859629b1c', '7163d16ff3c2d79f0150e75ea317ea45', null),
    ('public.proj_handover_input_access(uuid,boolean)', '5d714b1816bc2e9b0bd9d454efb969f1', '6c162bfebb7447a94aa5e48069d5dca4', null),
    ('public.proj_handover_inputs(uuid,boolean)', '2ca589c18b213604fb28631a2619846d', '6e0df839d206589fa076736fbbb139da', null),
    ('public.proj_pilot_approval_guard()', 'a90c80d27ede4eb554dfacce2d673df3', '486df88719db4e5f675b2d3a4f31eef2', null),
    ('public.proj_pilot_decide_approved(uuid,uuid,text,text,text)', 'c4a0745be4735f0c183493f86b428d0e', '1558b5edb1a3d6276caa96104e4460c8', null),
    ('public.proj_pilot_submission_claim(uuid,text,uuid,text,text,text,text)', 'a0c41a3e0947e38371273a593bd8c2fa', '97d7d331452e7fc2bb30d9b51cb5a878', null),
    ('public.proj_pilot_submit_task_output(uuid,uuid,integer,text,text,integer,uuid,text)', '9d942d2b008e5e573b97e3cc1bc3ecb1', 'e37d2e0f8a61e45c01db99d4d36d9c11', null),
    ('public.proj_protected_copy_get(uuid)', '314b81226294ab3c04f9feb441f1607d', 'c0d6cf19db737d2ba1f2fb75d269612b', null),
    ('public.crm_file_cloud_states(uuid)', 'adc48f006a2fb920d7a9c78227d87cf8', 'adc48f006a2fb920d7a9c78227d87cf8', '3dd291a723a951752baeb85aeab35225'),
    ('public.proj_dp_link_file(uuid,text,uuid,uuid,text)', 'cd7b017611c3b988df62c77527966acd', 'cd7b017611c3b988df62c77527966acd', 'eb176d1afb8cf2abe094d64ceff73a55'),
    ('public.proj_dp_os_extras(uuid)', '1dbdea9f460eb4f67d9ab507770a7080', '1dbdea9f460eb4f67d9ab507770a7080', '21ed26c234a8349f9c409065c5c89d38')
  ) as t(sig, pre_md5, post_md5, fu_md5)
), rq as (
  select r.*, case when to_regprocedure(r.sig) is null then null
                   else (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(r.sig)) end as h
  from req r
), rt as (
  select t as tbl from unnest(array['crm_file_cloud_claims','crm_file_cloud_items','file_workspaces','file_integration_settings','proj_files','crm_files','crm_file_clearances','proj_output_pilot_submissions',
    'proj_output_protected_copies','proj_output_approval_checks','proj_pilot_submission_claims','proj_task_output_versions','crm_proposals','crm_quotation_lines']) t
), hist as (
  select case when not exists (select 1 from pg_namespace where nspname = 'supabase_migrations') then 'missing'
              when not has_schema_privilege('supabase_migrations', 'usage') then 'unreadable'
              when to_regclass('supabase_migrations.schema_migrations') is null then 'missing'
              when not has_table_privilege('supabase_migrations.schema_migrations', 'select') then 'unreadable'
              else 'readable' end as hstate
), histtxt as (
  select case when (select hstate from hist) = 'readable' then coalesce((xpath('//r/text()', query_to_xml(
                'select coalesce(string_agg(version || '':'' || coalesce(name, ''''), '' ; '' order by version), '''') as r from supabase_migrations.schema_migrations where version in (''20270126000100'', ''20270126000200'', ''20270126000300'')',
                false, false, '')))[1]::text, '') end as txt
), c as (
  select
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'approval_decide_internal') as n_internal,
    coalesce((select p.prosrc ~* 'approval_decide_internal' from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')), false) as decide_calls,
    coalesce((select p.prosrc ~* 'approval_decide_internal' from pg_proc p where p.oid = to_regprocedure('public.recovery_route_request(uuid)')), false) as route_calls
), s as (
  select
    (select count(*) from cls where state = 'follow-up body') as n_exact,
    (select count(*) from cls where state like 'differing%') as n_diff,
    (select count(*) from cls where state = 'old body') as n_old,
    (select count(*) from cls where state = 'absent') as n_abs,
    (select count(*) from cls where state like 'UNRECOGNISED%') as n_unrec,
    to_regprocedure('public.proj_file_usable(uuid,uuid)') is not null as usable_exists,
    coalesce((select p.prosrc ~ 'enginious.cloud_output' from pg_proc p where p.oid = to_regprocedure('public.proj_file_usable(uuid,uuid)')), false) as usable_marker,
    coalesce((select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.proj_file_usable(uuid,uuid)')), '') as usable_md5,
    (select count(*) from itm where present) as n_items_present,
    (select count(*) from itm) as n_items,
    (select string_agg(a || coalesce('.' || b, ''), ', ' order by k, a) from (select * from itm where present limit 12) z) as items_present_list,
    (select count(*) from rq where h is null) + (select count(*) from rt where to_regclass('public.' || tbl) is null) as n_pred_missing,
    (select string_agg(x, ', ') from (select regexp_replace(sig, '^public\.|\(.*$', '', 'g') as x from rq where h is null union all select tbl from rt where to_regclass('public.' || tbl) is null) m) as pred_missing_list,
    (select count(*) from rq where h is not null and h not in (pre_md5, coalesce(fu_md5, '-'))) as n_unrec_pre,
    (select count(*) from rq where h is not null and h not in (post_md5, coalesce(fu_md5, '-'))) as n_unrec_post,
    (select count(*) from rq where h is not null and h not in (pre_md5, post_md5, coalesce(fu_md5, '-'))) as n_unrec_either,
    (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
        and p.proname in (select split_part(substr(a, 8), '(', 1) from itm where k = 'fn' union select split_part(substr(sig, 8), '(', 1) from obj)
        and not exists (select 1 from itm i where i.k = 'fn' and to_regprocedure(i.a)::oid = p.oid)
        and not exists (select 1 from obj o where to_regprocedure(o.sig)::oid = p.oid)) as n_stray,
    (select hstate from hist) as hstate,
    (select txt from histtxt) as htxt,
    (select (n_internal = 1)::int + decide_calls::int + route_calls::int from c) as c_parts
), v0 as (
  select s.*,
    case when not usable_exists then 'missing'
         when usable_md5 = '10302cb0d82a284173a92b6b80bb5cc7' then 'post89'
         when usable_md5 = 'cbfcc1cbc19bef407f1930e3b7dfc65b' then 'pre89'
         when usable_marker then 'changed'
         else 'unrecognised' end as usable_state,
    n_items_present + usable_marker::int as base_markers,
    n_items + 1 as base_total
  from s
), v1 as (
  select v0.*,
    case when base_markers = 0 then 'absent' when base_markers = base_total then 'present' else 'incomplete' end as base_state,
    case when c_parts = 3 then 'present' when c_parts = 0 then 'absent' else 'partial' end as c_verdict,
    string_to_array(coalesce(htxt, ''), ' ; ') as harr
  from v0
), v as (
  select v1.*,
    (base_state = 'present') as base_present,
    case base_state when 'absent' then n_unrec_pre when 'present' then n_unrec_post else n_unrec_either end as n_pred_unrec,
    ('20270126000100:microsoft_file_management' = any(harr)) as h_100,
    (select string_agg(regexp_replace(sig, '^public\.|\(.*$', '', 'g'), ', ') from rq where h is not null and h not in (case base_state when 'present' then post_md5 else pre_md5 end, case base_state when 'absent' then pre_md5 else post_md5 end, coalesce(fu_md5, '-'))) as pred_unrec_list,
    case when base_state = 'absent' and (n_exact + n_diff) > 0 then 'ambiguous'
         when n_exact = 7 and n_diff = 0 and n_unrec = 0 then 'complete'
         when n_diff > 0 or n_unrec > 0 then 'ambiguous'
         when n_exact > 0 then 'partial'
         else 'absent' end as b_verdict,
    ('20270126000200:microsoft_file_management_followup' = any(harr)) as h_b200,
    ('20270126000300:microsoft_file_management_followup' = any(harr)) as h_b300,
    ('20270126000200:approval_decision_identity' = any(harr)) as h_c,
    exists (select 1 from unnest(harr) e where e like '20270126000200:%') as h_200,
    exists (select 1 from unnest(harr) e where e like '20270126000300:%') as h_300,
    exists (select 1 from unnest(harr) e where e like '20270126000100:%' and e <> '20270126000100:microsoft_file_management') as h_100_other
  from v1
), v2 as (
  select v.*, (h_b200 or h_b300) as h_b from v
), w as (
  select v2.*, case
      when hstate = 'missing' then 'cannot check (no history table); objects decide'
      when hstate = 'unreadable' then 'cannot check (history table not readable for this role); objects decide'
      when h_100_other then 'MISMATCH: a 20270126000100 history row has a name that is not row 89''s'
      when h_100 and base_state = 'absent' then 'MISMATCH: a 20270126000100 history row names row 89 (microsoft_file_management) but none of row 89''s objects exist: a STALE record, possibly from a prior rollback or another database; it is not evidence that row 89 is installed and not clearance to install'
      when h_200 and not (h_b200 or h_c) then 'MISMATCH: a 20270126000200 history row has a name that is neither package'
      when h_300 and not h_b300 then 'MISMATCH: a 20270126000300 history row has a name that is not the Microsoft follow-up'
      when h_b and b_verdict <> 'complete' then 'MISMATCH: history says the Microsoft follow-up is installed, the objects say ' || b_verdict
      when h_c and c_verdict <> 'present' then 'MISMATCH: history says the approval package is installed, the objects say ' || c_verdict
      when b_verdict <> 'absent' and not h_b then 'NO HISTORY ROW for installed Microsoft follow-up objects (manual install, or the history row was removed)'
      when c_verdict <> 'absent' and h_b200 and not h_c then 'MISMATCH: history names the Microsoft follow-up under 20270126000200 but approval package objects are installed (manual install without its own history row)'
      when c_verdict <> 'absent' and not h_c then 'NO HISTORY ROW for installed approval package objects (manual install, or the history row was removed)'
      when (h_200 or h_300) and b_verdict = 'absent' and c_verdict = 'absent' then 'MISMATCH: a 20270126000200 or 20270126000300 history row exists but neither package''s objects are installed'
      else 'consistent' end as agree
  from v2
), dc as (
  -- THE ONE CLASSIFICATION. ACTION and RECONCILIATION below are two wordings of this code only.
  select w.*, case
      when usable_state in ('changed', 'unrecognised', 'missing') or (base_state = 'present' and usable_state <> 'post89') or (base_state = 'absent' and usable_state <> 'pre89') or n_unrec > 0 or n_pred_unrec > 0 or n_stray > 0 then 'STOP_DEFINITIONS'
      when n_pred_missing > 0 then 'STOP_PREDECESSOR_MISSING'
      when base_state = 'incomplete' then 'STOP_BASE_INCOMPLETE'
      when b_verdict in ('partial', 'ambiguous') then 'STOP_B_PARTIAL_OR_AMBIGUOUS'
      when c_verdict = 'partial' then 'STOP_C_PARTIAL'
      when agree like 'MISMATCH%' then 'STOP_HISTORY_CONFLICT'
      when b_verdict = 'complete' and h_b300 then case when c_verdict = 'present' and hstate <> 'readable' then 'STOP_BOTH_INSTALLED' when h_b200 then 'COMPLETE_RECORDED_OLD200' else 'COMPLETE_RECORDED' end
      when b_verdict = 'complete' and c_verdict = 'present' then 'STOP_BOTH_INSTALLED'
      when b_verdict = 'complete' and h_b200 then 'STOP_B_COMPLETE_OLD200'
      when b_verdict = 'complete' and hstate <> 'readable' then 'STOP_B_COMPLETE_HISTORY_UNKNOWN'
      when b_verdict = 'complete' then 'STOP_B_COMPLETE_NO_HISTORY_ROW'
      else 'CLEAN' end as code
  from w
)
  select code, base_state, b_verdict, agree, hstate, base_markers, base_total,
         coalesce(pred_missing_list, '') || case when n_pred_unrec > 0 then ' unrecognised: ' || coalesce(pred_unrec_list, '') else '' end || case when n_stray > 0 then ' (a function this package creates exists with another signature)' else '' end
    into v_code, v_base, v_b, v_agree, v_hist, v_have, v_total, v_why
  from dc;
  if v_code is distinct from 'CLEAN' or v_base is distinct from 'absent' or v_b is distinct from 'absent' then
    raise exception 'STOP (nothing was changed): pack 50 classification is % (row 89 base % with % of % objects, follow-up %, history %, details: % %). This file installs ONLY on a clean database; run pack 50 and send its output to the reviewer (forward reconciliation, never this file).',
      v_code, v_base, v_have, v_total, v_b, v_hist, case when v_code = 'STOP_HISTORY_CONFLICT' then v_agree else '' end, coalesce(nullif(v_why, ''), 'see pack 50');
  end if;
end
$guard$;

-- ===== BEGIN MIGRATION 20270126000100_microsoft_file_management.sql (114193 bytes, sha256 94b45a76c56df91b9c90d6f5d3f3f73e3ba8157b8771bad3e17c2aacbdb8b251) =====
-- Microsoft file management (ADDITIVE and idempotent; touches no existing row; ALL NEW BEHAVIOUR IS OFF until the owner switches it on, so applying this file changes nothing for the live restricted pilot).
--
-- Needs rows 82 to 86 (migrations ...0300 to ...0700). It is installed BEFORE the new web build: every function the currently deployed web build calls keeps its signature and its behaviour
-- (the restated ones add a condition that can only refuse something that did not exist before this file: a metadata-kind row, a cloud-kind file).
--
-- WHAT THIS ADDS
--  1. Owner switch + Protected verification. file_integration_settings gets cloud_files_enabled (default FALSE) and the owner's Protected verification (who, when, note and the exact tenant, site, library and
--     Protected root verified). file_cloud_enabled(kind, scope) = the existing pilot answer AND cloud_files_enabled. A verification is valid only while set, not older than 90 days and equal to the CURRENT approved
--     tenant, site, library and Protected root; changing any of those clears it (trigger) and a comparison refuses it anyway. Owner-only (no app grant); every change is audited in the append-only
--     file_cloud_audit (file_pilot_audit and its frozen check constraint are untouched).
--  2. A third file kind, 'cloud', on proj_files and crm_files: a REFERENCE to one exact revision of an item in the record's own Microsoft workspace (workspace, item id, revision, eTag, name, size, type).
--     No storage path, no URL: a cloud file never has a Supabase Storage object. Identity is immutable, duplicates (same workspace, item, revision) are one row, the extension allow-list is enforced here
--     too, a Sales cloud file can never be a commercial original (purchase order, proposal, authorising e-mail, quotation image).
--  3. Evidence without a digest, honestly named: proj_output_protected_copies, proj_output_approval_checks, proj_pilot_submission_claims and proj_output_pilot_submissions get evidence_kind ('sha256' keeps
--     every rule it had; 'metadata' = destination item id, revision, eTag, size and the source identity, digest NULL). A missing digest alone never validates: CHECK constraints force one complete shape or the other.
--  4. proj_output_copy_attempts: claim-specific copy attempts (numbered per version). Only the CURRENT, started attempt can register evidence, in one transaction; a superseded, late or abandoned attempt cannot.
--  5. Server-only recorders (proj_cloud_file_record, crm_cloud_file_record) and app-mediated open checks (proj_cloud_file_open, crm_cloud_file_open); metadata claim / submit / copy-evidence / approval functions.
--  6. Sales to Projects: a cloud file is cleared against the EXACT item and revision, rechecked at list, choose and open; a changed revision is another file row and needs its own clearance.
--
--  7. ROUND-2 CORRECTIONS: cloud_same_content (the one content-revision rule: a rename moves the eTag, not the cTag), destination identity enforced at registration from what the database recorded for the current
--     attempt (proj_copy_attempt_note_folder / _note_destination / _resume, proj_cloud_copy_register), proj_cloud_approval_precheck (refuse before any Microsoft read), durable incomplete-visibility columns with their
--     verification basis, proj_task_latest_output and proj_output_versions_summary.
--
-- ROLLBACK (guarded, supabase/manual-sql/crm_file_pilot_95_cloud_files_rollback.sql): refuses while any cloud row, metadata evidence, attempt, verification or cloud audit exists; afterwards the way back is FORWARD recovery.

-- ================================================================================================================================ 1. file name and type rules
-- Last extension, case-insensitive. Unknown refused. Archives are not inspected (the rule makes no claim of scanning).
create or replace function cloud_file_extension(p_name text)
returns text language sql immutable as $$ select lower(substring(p_name from '\.([A-Za-z0-9]+)$')) $$;

create or replace function cloud_file_extension_allowed(p_name text)
returns boolean language sql immutable as $$
  select coalesce(cloud_file_extension(p_name) = any (array[
    'mp4','mov','m4v','avi','mkv','webm','mxf','wmv','r3d','braw',
    'wav','mp3','aif','aiff','flac','m4a','aac',
    'jpg','jpeg','png','webp','gif','tif','tiff','bmp','heic','exr','hdr','dng','svg',
    'psd','psb','ai','indd','eps','xd','aep','aepx','prproj','fig','sketch','otf','ttf','mogrt','aet','prfpset','zpr','ztl',
    'c4d','blend','max','ma','mb','abc','toe','tox','dfx','lottie','vdb','vrscene',
    'unitypackage','unity','prefab','uproject','uasset','umap',
    'obj','fbx','glb','gltf','usd','usda','usdc','usdz','stl','3ds','dae','ply',
    'dwg','dxf','dwf','rvt','ifc','skp','step','stp','iges','igs','sldprt','sldasm','slddrw','3dm',
    'pdf','doc','docx','xls','xlsx','ppt','pptx','pps','ppsx','key','pages','numbers','odp','rtf','txt','csv','md','vsdx',
    'zip','7z','rar','tar','gz']), false)
  and not coalesce(cloud_file_extension(p_name) = any (array[
    'exe','msi','dll','com','scr','apk','app','dmg','pkg','iso','bat','cmd','ps1','sh','vbs','js','jar','py','docm','xlsm','pptm','dotm','xltm','html','htm','hta','lnk','reg']), true);
$$;

-- A safe name: 1 to 255 characters, no control character, no path separator, no leading or trailing space, no trailing dot, something before the last extension, an allowed last extension.
create or replace function cloud_file_name_valid(p_name text)
returns boolean language sql immutable as $$
  select p_name is not null and length(p_name) between 3 and 255 and p_name = btrim(p_name)
     and p_name !~ '[[:cntrl:]/\\]' and p_name !~ '\.$' and p_name ~ '^[^.].*\.[A-Za-z0-9]+$' and cloud_file_extension_allowed(p_name);
$$;
revoke all on function cloud_file_extension(text), cloud_file_extension_allowed(text), cloud_file_name_valid(text) from public, anon;
grant execute on function cloud_file_extension(text), cloud_file_extension_allowed(text), cloud_file_name_valid(text) to authenticated;

-- ================================================================================================================================ 2. owner switch and Protected verification
alter table file_integration_settings add column if not exists cloud_files_enabled boolean not null default false;
alter table file_integration_settings add column if not exists protected_verified_at      timestamptz;
alter table file_integration_settings add column if not exists protected_verified_by      text;
alter table file_integration_settings add column if not exists protected_verified_note    text;
alter table file_integration_settings add column if not exists protected_verified_tenant  text;
alter table file_integration_settings add column if not exists protected_verified_site    text;
alter table file_integration_settings add column if not exists protected_verified_library text;
alter table file_integration_settings add column if not exists protected_verified_root    text;
alter table file_integration_settings drop constraint if exists file_integration_protected_verification_shape;
alter table file_integration_settings add constraint file_integration_protected_verification_shape check (coalesce(
  (protected_verified_at is null and protected_verified_by is null and protected_verified_note is null and protected_verified_tenant is null
     and protected_verified_site is null and protected_verified_library is null and protected_verified_root is null)
  or (protected_verified_at is not null and protected_verified_by is not null and length(btrim(protected_verified_by)) between 1 and 120
     and (protected_verified_note is null or length(protected_verified_note) <= 300)
     and protected_verified_tenant is not null and protected_verified_site is not null and protected_verified_library is not null and protected_verified_root is not null), false));

create table if not exists file_cloud_audit (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  db_user    text not null default current_user,
  company_id uuid not null,
  change     text not null check (change in ('cloud_enabled', 'cloud_disabled', 'verification_recorded', 'verification_cleared', 'verification_invalidated'))
);
alter table file_cloud_audit enable row level security;
revoke all on table file_cloud_audit from public, anon, authenticated;     -- owner only; no policy

create or replace function file_cloud_audit_frozen() returns trigger language plpgsql as $$ begin raise exception 'The cloud audit is append-only' using errcode = '23514'; end; $$;
drop trigger if exists file_cloud_audit_frozen on file_cloud_audit;
create trigger file_cloud_audit_frozen before update or delete on file_cloud_audit for each row execute function file_cloud_audit_frozen();

-- Changing the approved tenant, site, library or Protected root makes an earlier verification void: it is cleared in the same statement.
create or replace function file_settings_verification_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if (old.tenant_ref, old.site_ref, old.library_ref, old.protected_root_ref) is distinct from (new.tenant_ref, new.site_ref, new.library_ref, new.protected_root_ref) then
    new.protected_verified_at := null; new.protected_verified_by := null; new.protected_verified_note := null;
    new.protected_verified_tenant := null; new.protected_verified_site := null; new.protected_verified_library := null; new.protected_verified_root := null;
  end if;
  return new;
end;
$$;
drop trigger if exists file_settings_verification_guard on file_integration_settings;
create trigger file_settings_verification_guard before update on file_integration_settings for each row execute function file_settings_verification_guard();

create or replace function file_settings_cloud_audit() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_old_on boolean := tg_op = 'UPDATE' and old.cloud_files_enabled; v_old_at timestamptz := case when tg_op = 'UPDATE' then old.protected_verified_at end;
begin
  if new.cloud_files_enabled and not v_old_on then insert into file_cloud_audit (company_id, change) values (new.company_id, 'cloud_enabled'); end if;
  if tg_op = 'UPDATE' and old.cloud_files_enabled and not new.cloud_files_enabled then insert into file_cloud_audit (company_id, change) values (new.company_id, 'cloud_disabled'); end if;
  if new.protected_verified_at is not null and new.protected_verified_at is distinct from v_old_at then insert into file_cloud_audit (company_id, change) values (new.company_id, 'verification_recorded'); end if;
  if tg_op = 'UPDATE' and old.protected_verified_at is not null and new.protected_verified_at is null then
    insert into file_cloud_audit (company_id, change)
    values (new.company_id, case when (old.tenant_ref, old.site_ref, old.library_ref, old.protected_root_ref) is distinct from (new.tenant_ref, new.site_ref, new.library_ref, new.protected_root_ref) then 'verification_invalidated' else 'verification_cleared' end);
  end if;
  return new;
end;
$$;
drop trigger if exists file_settings_cloud_audit on file_integration_settings;
create trigger file_settings_cloud_audit after insert or update on file_integration_settings for each row execute function file_settings_cloud_audit();
revoke all on function file_cloud_audit_frozen(), file_settings_verification_guard(), file_settings_cloud_audit() from public, anon, authenticated;

-- 'valid' | 'not_verified' | 'expired' | 'changed' | 'invalid'. The word only (no identifier), so any signed-in person may ask; it grants nothing.
create or replace function file_protected_verification_state(p_company uuid)
returns text language sql stable security definer set search_path = public
as $$
  select case
    when s.company_id is null or s.protected_verified_at is null then 'not_verified'
    when s.protected_verified_at > now() then 'invalid'
    when s.protected_verified_at <= now() - interval '90 days' then 'expired'
    when s.protected_root_ref is null or s.tenant_ref is null or s.site_ref is null or s.library_ref is null
      or s.protected_verified_tenant is distinct from s.tenant_ref or s.protected_verified_site is distinct from s.site_ref
      or s.protected_verified_library is distinct from s.library_ref or s.protected_verified_root is distinct from s.protected_root_ref then 'changed'
    else 'valid' end
  from (select 1) x left join file_integration_settings s on s.company_id = p_company;
$$;
create or replace function file_protected_verification_valid(p_company uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select file_protected_verification_state(p_company) = 'valid'; $$;
-- The raw company-level answer (no caller check): switch ON and cloud_files_enabled.
create or replace function file_cloud_company_on(p_company uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select file_integration_switch(p_company) and coalesce((select s.cloud_files_enabled from file_integration_settings s where s.company_id = p_company), false); $$;
-- The app's question: the existing pilot answer (switch, listed person, listed record, the caller's own company access) AND the owner's cloud switch.
create or replace function file_cloud_enabled(p_kind text, p_scope uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select file_pilot_enabled(p_kind, p_scope) and file_cloud_company_on(file_scope_company(p_kind, p_scope)); $$;
-- Protected submission and approval additionally need a valid owner verification of the Protected folder.
create or replace function file_cloud_protected_ok(p_kind text, p_scope uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select file_cloud_enabled(p_kind, p_scope) and file_protected_verification_valid(file_scope_company(p_kind, p_scope)); $$;
-- Raises the plain refusal that matches what is missing. Needs auth.uid() set (a signed-in caller, or file_act_as).
create or replace function file_cloud_require(p_kind text, p_scope uuid, p_protected boolean default false)
returns void language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if not file_pilot_enabled(p_kind, p_scope) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  if not file_cloud_company_on(file_scope_company(p_kind, p_scope)) then raise exception 'Microsoft file management is not switched on for this company yet' using errcode = '23514'; end if;
  if p_protected and not file_protected_verification_valid(file_scope_company(p_kind, p_scope)) then
    raise exception 'The Protected folder has not been verified by the owner, or the verification has expired or no longer matches. Ask the owner' using errcode = '23514';
  end if;
end;
$$;
revoke all on function file_protected_verification_state(uuid), file_protected_verification_valid(uuid), file_cloud_company_on(uuid), file_cloud_enabled(text, uuid), file_cloud_protected_ok(text, uuid), file_cloud_require(text, uuid, boolean) from public, anon, authenticated;
grant execute on function file_protected_verification_state(uuid), file_cloud_enabled(text, uuid), file_cloud_protected_ok(text, uuid) to authenticated;

-- OWNER-ONLY recorders (no grant to any app role, the service role included): they exist so the owner pack and the tests record a verification through ONE checked path.
create or replace function file_protected_verification_set(p_company uuid, p_tenant text, p_site text, p_library text, p_root text, p_by text, p_note text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare s file_integration_settings;
begin
  select * into s from file_integration_settings where company_id = p_company for update;
  if not found then raise exception 'REFUSED: no settings row for that company' using errcode = '23514'; end if;
  if not s.microsoft_enabled then raise exception 'REFUSED: the Microsoft company switch is OFF' using errcode = '23514'; end if;
  if s.protected_root_ref is null or s.working_root_ref is null then raise exception 'REFUSED: the approved Working and Protected roots are not recorded' using errcode = '23514'; end if;
  if s.tenant_ref is distinct from p_tenant or s.site_ref is distinct from p_site or s.library_ref is distinct from p_library or s.protected_root_ref is distinct from p_root then
    raise exception 'REFUSED: the values entered are not the approved tenant, site, library and Protected root' using errcode = '23514';
  end if;
  if p_by is null or length(btrim(p_by)) not between 1 and 120 then raise exception 'REFUSED: say who verified it (1 to 120 characters)' using errcode = '22023'; end if;
  if p_note is not null and length(p_note) > 300 then raise exception 'REFUSED: the note is longer than 300 characters' using errcode = '22023'; end if;
  update file_integration_settings set protected_verified_at = now(), protected_verified_by = btrim(p_by), protected_verified_note = nullif(btrim(coalesce(p_note, '')), ''),
         protected_verified_tenant = p_tenant, protected_verified_site = p_site, protected_verified_library = p_library, protected_verified_root = p_root
   where company_id = p_company;
end;
$$;
create or replace function file_protected_verification_clear(p_company uuid)
returns void language sql security definer set search_path = public, pg_temp
as $$
  update file_integration_settings set protected_verified_at = null, protected_verified_by = null, protected_verified_note = null, protected_verified_tenant = null,
         protected_verified_site = null, protected_verified_library = null, protected_verified_root = null where company_id = p_company and protected_verified_at is not null;
$$;
revoke all on function file_protected_verification_set(uuid, text, text, text, text, text, text), file_protected_verification_clear(uuid) from public, anon, authenticated;

-- ================================================================================================================================ 3. the 'cloud' file kind
alter table proj_files add column if not exists cloud_workspace_id uuid references file_workspaces(id);
alter table proj_files add column if not exists cloud_item_id      text;
alter table proj_files add column if not exists cloud_revision     text;
alter table proj_files add column if not exists cloud_etag         text;
alter table proj_files add column if not exists cloud_origin       text;
alter table proj_files add column if not exists cloud_ctag         text;      -- the content tag seen when the reference was recorded (eTag may change on a rename; cTag identifies content)
alter table crm_files  add column if not exists cloud_workspace_id uuid references file_workspaces(id);
alter table crm_files  add column if not exists cloud_item_id      text;
alter table crm_files  add column if not exists cloud_revision     text;
alter table crm_files  add column if not exists cloud_etag         text;
alter table crm_files  add column if not exists cloud_origin       text;

alter table proj_files drop constraint if exists proj_files_kind_check;
alter table proj_files add constraint proj_files_kind_check check (kind in ('file', 'link', 'cloud'));
alter table crm_files drop constraint if exists crm_files_kind_check;
alter table crm_files add constraint crm_files_kind_check check (kind in ('file', 'link', 'cloud'));

-- Exact shapes. A non-cloud row has NO cloud column; a cloud row has no storage path and no URL.
alter table proj_files drop constraint if exists proj_files_cloud_shape;
alter table proj_files add constraint proj_files_cloud_shape check (coalesce(
  (kind <> 'cloud' and cloud_workspace_id is null and cloud_item_id is null and cloud_revision is null and cloud_etag is null and cloud_origin is null and cloud_ctag is null)
  or (kind = 'cloud' and storage_path is null and url is null and cloud_workspace_id is not null and (cloud_ctag is null or length(cloud_ctag) between 1 and 200)
      and cloud_item_id is not null and length(cloud_item_id) between 1 and 200 and cloud_revision is not null and length(cloud_revision) between 1 and 200
      and cloud_etag is not null and length(cloud_etag) between 1 and 200 and cloud_origin is not null and cloud_origin in ('uploaded', 'selected')
      and original_name is not null and cloud_file_name_valid(original_name) and (size_bytes is null or size_bytes >= 0) and (mime_type is null or length(mime_type) <= 200)
      and purpose in ('document', 'other') and not restricted), false));
alter table crm_files drop constraint if exists crm_files_cloud_shape;
alter table crm_files add constraint crm_files_cloud_shape check (coalesce(
  (kind <> 'cloud' and cloud_workspace_id is null and cloud_item_id is null and cloud_revision is null and cloud_etag is null and cloud_origin is null)
  or (kind = 'cloud' and storage_path is null and url is null and cloud_workspace_id is not null
      and cloud_item_id is not null and length(cloud_item_id) between 1 and 200 and cloud_revision is not null and length(cloud_revision) between 1 and 200
      and cloud_etag is not null and length(cloud_etag) between 1 and 200 and cloud_origin is not null and cloud_origin in ('uploaded', 'selected')
      and original_name is not null and cloud_file_name_valid(original_name) and (size_bytes is null or size_bytes >= 0) and (mime_type is null or length(mime_type) <= 200)
      and purpose in ('brief', 'other')), false));       -- never purchase_order, proposal or authorised_email

-- One live row per workspace, item and revision: a duplicate click or a retry returns the same row.
create unique index if not exists uq_proj_files_cloud_live on proj_files (cloud_workspace_id, cloud_item_id, cloud_revision) where kind = 'cloud' and deleted_at is null;
create unique index if not exists uq_crm_files_cloud_live on crm_files (cloud_workspace_id, cloud_item_id, cloud_revision) where kind = 'cloud' and deleted_at is null;

-- The workspace must be THIS record's own workspace (and, for Sales, the company's). Identity cannot change afterwards.
create or replace function cloud_file_row_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; j jsonb := to_jsonb(new);
begin
  if tg_op = 'INSERT' then
    if new.kind = 'cloud' then
      select * into w from file_workspaces where id = new.cloud_workspace_id;
      if not found then raise exception 'That Microsoft folder is not known' using errcode = '23514'; end if;
      if tg_table_name = 'proj_files' and not (w.scope_kind = 'project' and w.scope_id = (j->>'project_id')::uuid) then raise exception 'That file is not in this project''s own Microsoft folder' using errcode = '23514'; end if;
      if tg_table_name = 'crm_files' and not (w.scope_kind = 'enquiry' and w.scope_id = (j->>'opportunity_id')::uuid and w.company_id = (j->>'company_id')::uuid) then raise exception 'That file is not in this enquiry''s own Microsoft folder' using errcode = '23514'; end if;
    end if;
  else
    if old.kind = 'cloud' or new.kind = 'cloud' then
      if (to_jsonb(old) - 'label' - 'deleted_at' - 'purpose') is distinct from (to_jsonb(new) - 'label' - 'deleted_at' - 'purpose') then
        raise exception 'A Microsoft file reference cannot be changed; record the new revision as a new reference' using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists cloud_file_row_guard on proj_files;
create trigger cloud_file_row_guard before insert or update on proj_files for each row execute function cloud_file_row_guard();
drop trigger if exists cloud_file_row_guard on crm_files;
create trigger cloud_file_row_guard before insert or update on crm_files for each row execute function cloud_file_row_guard();
revoke all on function cloud_file_row_guard() from public, anon, authenticated;

-- A commercial original is never Microsoft-managed: a cloud file can never be linked to a proposal or a quotation line.
create or replace function crm_cloud_not_commercial_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare fid uuid := nullif(to_jsonb(new) ->> tg_argv[0], '')::uuid;
begin
  if fid is not null and exists (select 1 from crm_files f where f.id = fid and f.kind = 'cloud') then
    raise exception 'A Microsoft file is never a commercial original. Proposals and quotations keep their files in the normal Sales store' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists crm_cloud_not_commercial_guard on crm_proposals;
create trigger crm_cloud_not_commercial_guard before insert or update of file_id on crm_proposals for each row execute function crm_cloud_not_commercial_guard('file_id');
drop trigger if exists crm_cloud_not_commercial_guard on crm_quotation_lines;
create trigger crm_cloud_not_commercial_guard before insert or update of image_file_id on crm_quotation_lines for each row execute function crm_cloud_not_commercial_guard('image_file_id');
revoke all on function crm_cloud_not_commercial_guard() from public, anon, authenticated;

-- A cloud file can be a task output ONLY through proj_pilot_submit_task_output_meta (which sets the transaction-local flag and writes the pending evidence marker in the same transaction); the generic
-- submit, a Tracker link, a plan picture or any other path refuses it, so a cloud reference can never become an approvable version with no evidence.
create or replace function proj_file_usable(p_file_id uuid, p_project_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from proj_files f where f.id = p_file_id and f.project_id = p_project_id and f.deleted_at is null
                   and (f.kind <> 'cloud' or current_setting('enginious.cloud_output', true) = 'on')
                   and ((not f.restricted and proj_can_view_details(f.project_id)) or (f.restricted and proj_can_manage(f.project_id))));
$$;
create or replace function proj_output_cloud_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from proj_files f where f.id in (new.file_id, new.snapshot_file_id) and f.kind = 'cloud') and current_setting('enginious.cloud_output', true) is distinct from 'on' then
    raise exception 'A Microsoft file can only be submitted through the Microsoft submission, which keeps its evidence' using errcode = '23514';
  end if;
  if new.snapshot_file_id is not null and exists (select 1 from proj_files f where f.id = new.snapshot_file_id and f.kind = 'cloud') then
    raise exception 'A Microsoft file has no stored snapshot' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists proj_output_cloud_guard on proj_task_output_versions;
create trigger proj_output_cloud_guard before insert or update of file_id, snapshot_file_id on proj_task_output_versions for each row execute function proj_output_cloud_guard();
revoke all on function proj_output_cloud_guard() from public, anon, authenticated;

-- The reader's file description names the kind (it already does) and says nothing more for a cloud file: no path, no URL.

-- WHAT IDENTIFIES THE SAME CONTENT REVISION (one rule, used by the claim, the submission, the copy evidence and the approval check; the app applies the same rule to what it re-reads from Microsoft).
-- Same item revision id AND same size (when both are known) AND either (a) the same eTag and no cTag disagreement, or (b) the same cTag reported on BOTH sides with the eTag allowed to differ. A rename or another
-- metadata-only change moves the eTag and leaves the cTag, so it is the same content and is not refused again and again; a content change moves the cTag (and the revision id) and is ALWAYS refused. A revision id of the form current:<cTag> carries its cTag. With no cTag
-- on one side the eTag must match exactly (nothing else can tell a rename from an edit). Pure; answers true/false only.
create or replace function cloud_same_content(p_rev_a text, p_etag_a text, p_ctag_a text, p_size_a bigint, p_rev_b text, p_etag_b text, p_ctag_b text, p_size_b bigint)
returns boolean language sql immutable as $$
  select p_rev_a is not null and p_rev_a = p_rev_b
     and (p_size_a is null or p_size_b is null or p_size_a = p_size_b)
     and ((p_etag_a is not null and p_etag_a = p_etag_b and (x.ca is null or x.cb is null or x.ca = x.cb))
          or (x.ca is not null and x.ca = x.cb))
  from (select coalesce(nullif(p_ctag_a, ''), case when p_rev_a like 'current:%' then substr(p_rev_a, 9) end) as ca,
               coalesce(nullif(p_ctag_b, ''), case when p_rev_b like 'current:%' then substr(p_rev_b, 9) end) as cb) x;
$$;
revoke all on function cloud_same_content(text, text, text, bigint, text, text, text, bigint) from public, anon;
grant execute on function cloud_same_content(text, text, text, bigint, text, text, text, bigint) to authenticated;

-- ================================================================================================================================ 4. recording cloud file references (SERVER-ONLY, for a named actor) and opening them
-- The trusted server has itself read the item under the record's workspace root (identity, revision, eTag, name, size) and passes what it saw. No bytes, no address. Duplicate-safe.
create or replace function proj_cloud_file_record(p_actor uuid, p_workspace uuid, p_item text, p_revision text, p_etag text, p_name text, p_size bigint, p_mime text, p_origin text default 'selected', p_label text default null, p_ctag text default null)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; v_id uuid; x proj_files;
begin
  perform file_act_as(p_actor);
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'project';
  if not found then raise exception 'That folder does not belong to a project' using errcode = '23514'; end if;
  perform file_cloud_require('project', w.scope_id, false);
  if not file_scope_can('project', w.scope_id, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_origin not in ('uploaded', 'selected') then raise exception 'Unknown origin' using errcode = '22023'; end if;
  if not cloud_file_name_valid(p_name) then raise exception 'That file name or type is not allowed. Ask the owner to add this type if it is needed' using errcode = '22023'; end if;
  if p_item is null or length(p_item) not between 1 and 200 or p_revision is null or length(p_revision) not between 1 and 200 or p_etag is null or length(p_etag) not between 1 and 200 then
    raise exception 'The file could not be recorded' using errcode = '22023';
  end if;
  if p_size is not null and p_size < 0 then raise exception 'The file size is not valid' using errcode = '22023'; end if;
  if p_ctag is not null and length(p_ctag) not between 1 and 200 then raise exception 'The file could not be recorded' using errcode = '22023'; end if;
  -- The same revision recorded before: the SAME reference is returned when it is the same content (a rename moved only the eTag); another reference is never created for it, and a different content under
  -- the same revision id is refused (a fresh selection of a CHANGED file has another revision id and becomes its own reference, the earlier one and its evidence stay as they are).
  select * into x from proj_files where kind = 'cloud' and cloud_workspace_id = w.id and cloud_item_id = p_item and cloud_revision = p_revision and deleted_at is null;
  if found then
    if not cloud_same_content(x.cloud_revision, x.cloud_etag, x.cloud_ctag, x.size_bytes, p_revision, p_etag, p_ctag, p_size) then raise exception 'That revision was recorded with different content. Select the file again' using errcode = '23514'; end if;
    return x.id;
  end if;
  insert into proj_files (project_id, kind, purpose, label, original_name, mime_type, size_bytes, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_ctag, cloud_origin)
  values (w.scope_id, 'cloud', 'document', nullif(left(btrim(coalesce(p_label, '')), 200), ''), p_name, nullif(btrim(coalesce(p_mime, '')), ''), p_size, p_actor, w.id, p_item, p_revision, p_etag, nullif(p_ctag, ''), p_origin)
  on conflict (cloud_workspace_id, cloud_item_id, cloud_revision) where kind = 'cloud' and deleted_at is null do nothing returning id into v_id;
  if v_id is null then select id into v_id from proj_files where kind = 'cloud' and cloud_workspace_id = w.id and cloud_item_id = p_item and cloud_revision = p_revision and deleted_at is null; end if;
  return v_id;
end;
$$;

create or replace function crm_cloud_file_record(p_actor uuid, p_workspace uuid, p_item text, p_revision text, p_etag text, p_name text, p_size bigint, p_mime text, p_purpose text default 'other', p_origin text default 'selected', p_label text default null)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; o crm_opportunities; v_id uuid;
begin
  perform file_act_as(p_actor);
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'enquiry';
  if not found then raise exception 'That folder does not belong to an enquiry' using errcode = '23514'; end if;
  perform file_cloud_require('enquiry', w.scope_id, false);
  select * into o from crm_opportunities where id = w.scope_id;
  if not found or not crm_handover_can_read(o.id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if o.stage = 'lost' then raise exception 'A lost opportunity can no longer be updated' using errcode = '23514'; end if;
  if p_purpose not in ('brief', 'other') then raise exception 'Purchase orders, proposals, quotations and authorising e-mails stay in the normal Sales store, never in Microsoft' using errcode = '23514'; end if;
  if p_origin not in ('uploaded', 'selected') then raise exception 'Unknown origin' using errcode = '22023'; end if;
  if not cloud_file_name_valid(p_name) then raise exception 'That file name or type is not allowed. Ask the owner to add this type if it is needed' using errcode = '22023'; end if;
  if p_item is null or length(p_item) not between 1 and 200 or p_revision is null or length(p_revision) not between 1 and 200 or p_etag is null or length(p_etag) not between 1 and 200 then
    raise exception 'The file could not be recorded' using errcode = '22023';
  end if;
  if p_size is not null and p_size < 0 then raise exception 'The file size is not valid' using errcode = '22023'; end if;
  select id into v_id from crm_files where kind = 'cloud' and cloud_workspace_id = w.id and cloud_item_id = p_item and cloud_revision = p_revision and deleted_at is null;
  if v_id is not null then return v_id; end if;
  insert into crm_files (opportunity_id, company_id, kind, label, original_name, mime_type, size_bytes, purpose, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin)
  values (o.id, o.company_id, 'cloud', nullif(left(btrim(coalesce(p_label, '')), 200), ''), p_name, nullif(btrim(coalesce(p_mime, '')), ''), p_size, p_purpose, p_actor, w.id, p_item, p_revision, p_etag, p_origin)
  on conflict (cloud_workspace_id, cloud_item_id, cloud_revision) where kind = 'cloud' and deleted_at is null do nothing returning id into v_id;
  if v_id is null then select id into v_id from crm_files where kind = 'cloud' and cloud_workspace_id = w.id and cloud_item_id = p_item and cloud_revision = p_revision and deleted_at is null; else
    perform crm_log_event(o.id, o.company_id, 'file', null, 'file: ' || coalesce(nullif(left(btrim(coalesce(p_label, '')), 200), ''), p_name));
  end if;
  return v_id;
end;
$$;

-- The one door to a cloud file's identity, for the signed-in reader: the app server then asks Microsoft for a temporary address (never stored or logged). Rechecked at EVERY open.
create or replace function proj_cloud_file_open(p_file uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare f proj_files; w file_workspaces;
begin
  select * into f from proj_files where id = p_file and kind = 'cloud' and deleted_at is null;
  if not found or auth.uid() is null or not proj_can_view_details(f.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform file_cloud_require('project', f.project_id, false);
  select * into w from file_workspaces where id = f.cloud_workspace_id;
  return jsonb_build_object('file_id', f.id, 'project_id', f.project_id, 'name', f.original_name, 'size', f.size_bytes, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref, 'drive_ref', w.drive_ref,
                            'item_id', f.cloud_item_id, 'revision', f.cloud_revision, 'etag', f.cloud_etag);
end;
$$;
create or replace function crm_cloud_file_open(p_file uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare f crm_files; w file_workspaces;
begin
  select * into f from crm_files where id = p_file and kind = 'cloud' and deleted_at is null;
  if not found or auth.uid() is null or not crm_handover_can_read(f.opportunity_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform file_cloud_require('enquiry', f.opportunity_id, false);
  select * into w from file_workspaces where id = f.cloud_workspace_id;
  return jsonb_build_object('file_id', f.id, 'opportunity_id', f.opportunity_id, 'name', f.original_name, 'size', f.size_bytes, 'purpose', f.purpose, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref,
                            'drive_ref', w.drive_ref, 'item_id', f.cloud_item_id, 'revision', f.cloud_revision, 'etag', f.cloud_etag);
end;
$$;
revoke all on function proj_cloud_file_record(uuid, uuid, text, text, text, text, bigint, text, text, text, text), crm_cloud_file_record(uuid, uuid, text, text, text, text, bigint, text, text, text, text) from public, anon, authenticated;
revoke all on function proj_cloud_file_open(uuid), crm_cloud_file_open(uuid) from public, anon;
grant execute on function proj_cloud_file_open(uuid), crm_cloud_file_open(uuid) to authenticated;

-- A purchase order is a commercial original: a Microsoft file can never be held as one (restated from ...0600 with ONE added rule, marked).
create or replace function crm_file_request_save(p_request_id uuid, p_expected_revision bigint, p_state text, p_next_action text default null, p_file_id uuid default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare r crm_file_requests;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into r from crm_file_requests where id = p_request_id for update;
  if not found then raise exception 'This document was removed from the list by someone else. The latest list is shown.' using errcode = '23514'; end if;
  if not crm_handover_can_act(r.opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  if r.revision is distinct from p_expected_revision then
    if p_state = 'received' and r.state = 'received' and p_file_id is not null and r.file_id = p_file_id then return r.id; end if;
    raise exception 'This document was changed by someone else. The latest version is shown; check it and try again.' using errcode = '23514';
  end if;
  if p_state not in ('awaiting_client', 'received', 'needs_revision', 'not_needed') then raise exception 'Choose where this document stands' using errcode = '23514'; end if;
  if p_file_id is not null and not exists (select 1 from crm_files f where f.id = p_file_id and f.opportunity_id = r.opportunity_id and f.deleted_at is null) then
    raise exception 'That file is not on this enquiry' using errcode = '23514';
  end if;
  if r.kind = 'purchase_order' and p_file_id is not null and exists (select 1 from crm_files f where f.id = p_file_id and f.purpose = 'brief') then
    raise exception 'This file was added as a client brief or technical document, so it cannot also be the purchase order. Add the purchase order as its own file' using errcode = '23514';
  end if;
  if r.kind = 'purchase_order' and p_file_id is not null and exists (select 1 from crm_files f where f.id = p_file_id and f.kind = 'cloud') then          -- ADDED in ...0100 of 2027-01-26
    raise exception 'A purchase order is a commercial original and stays in the normal Sales store. Microsoft files hold briefs, drawings and photos only' using errcode = '23514';
  end if;
  update crm_file_requests set state = p_state, next_action = nullif(btrim(p_next_action), ''), file_id = p_file_id, updated_by = auth.uid(), updated_at = now(), revision = revision + 1 where id = r.id;
  return r.id;
end;
$$;

-- ================================================================================================================================ 5. Sales to Projects: clearance of an exact cloud item and revision
alter table crm_file_clearances alter column storage_path drop not null;
alter table crm_file_clearances alter column size_bytes drop not null;
alter table crm_file_clearances alter column mime_type drop not null;
alter table crm_file_clearances add column if not exists cloud_workspace_id uuid references file_workspaces(id);
alter table crm_file_clearances add column if not exists cloud_item_id      text;
alter table crm_file_clearances add column if not exists cloud_revision     text;
alter table crm_file_clearances drop constraint if exists crm_file_clearances_shape;
alter table crm_file_clearances add constraint crm_file_clearances_shape check (coalesce(
  (cloud_workspace_id is null and cloud_item_id is null and cloud_revision is null and storage_path is not null and size_bytes is not null and mime_type is not null)
  or (cloud_workspace_id is not null and cloud_item_id is not null and cloud_revision is not null and storage_path is null), false));

create or replace function crm_file_is_handover_eligible(p_file_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from crm_files f where f.id = p_file_id and f.deleted_at is null and f.purpose = 'brief'
                   and ((f.kind = 'file' and f.mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')) or f.kind = 'cloud'))
     and not crm_file_is_commercial_original(p_file_id);
$$;

-- Still good right now? The clearance names the exact stored file (path, size, type) OR the exact cloud item and revision; a cloud file is also unavailable while Microsoft is off for the company.
create or replace function crm_input_still_cleared(p_file_id uuid, p_clearance_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from crm_file_clearances c join crm_files f on f.id = c.file_id
    where c.id = p_clearance_id and c.file_id = p_file_id and c.revoked_at is null and f.deleted_at is null
      and crm_file_is_handover_eligible(f.id)
      and ((f.kind = 'file' and c.cloud_item_id is null and f.storage_path = c.storage_path and f.size_bytes = c.size_bytes and f.mime_type = c.mime_type)
        or (f.kind = 'cloud' and c.cloud_item_id is not null and f.cloud_workspace_id = c.cloud_workspace_id and f.cloud_item_id = c.cloud_item_id and f.cloud_revision = c.cloud_revision
            and file_cloud_company_on(c.company_id))));
$$;

create or replace function crm_file_clear_for_project(p_file_id uuid, p_audience_confirmed boolean)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare f crm_files; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into f from crm_files where id = p_file_id and deleted_at is null for share;
  if not found then raise exception 'File not found' using errcode = 'P0002'; end if;
  if not crm_handover_can_act(f.opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can clear a file for the project' using errcode = '42501'; end if;
  if not coalesce(p_audience_confirmed, false) then raise exception 'Confirm that everyone assigned to the project may see this file' using errcode = '23514'; end if;
  if f.kind not in ('file', 'cloud') then raise exception 'Only an uploaded or Microsoft file can be handed over, not a link' using errcode = '23514'; end if;
  if f.kind = 'cloud' then perform file_cloud_require('enquiry', f.opportunity_id, false); end if;
  if not crm_file_is_handover_eligible(f.id) then
    raise exception 'Only a file classified as the client brief or a technical document, never a priced, proposal-linked or authorising original and never an unclassified file, can be handed over. Upload a separately prepared technical copy and classify it as a brief' using errcode = '23514';
  end if;
  select id into v_id from crm_file_clearances where file_id = f.id and revoked_at is null;
  if v_id is not null then return v_id; end if;
  if f.kind = 'cloud' then
    insert into crm_file_clearances (file_id, opportunity_id, company_id, storage_path, size_bytes, mime_type, cloud_workspace_id, cloud_item_id, cloud_revision, cleared_by, audience_confirmed)
    values (f.id, f.opportunity_id, f.company_id, null, f.size_bytes, f.mime_type, f.cloud_workspace_id, f.cloud_item_id, f.cloud_revision, auth.uid(), true) returning id into v_id;
  else
    insert into crm_file_clearances (file_id, opportunity_id, company_id, storage_path, size_bytes, mime_type, cleared_by, audience_confirmed)
    values (f.id, f.opportunity_id, f.company_id, f.storage_path, f.size_bytes, f.mime_type, auth.uid(), true) returning id into v_id;
  end if;
  return v_id;
end;
$$;

-- restated from ...0400 with ONE changed line (marked): a Microsoft file may be chosen once it is cleared.
create or replace function crm_handover_select_input(p_handover_id uuid, p_file_id uuid, p_audience_confirmed boolean, p_language text default 'both', p_replaces uuid default null)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare h proj_handovers; f crm_files; v_id uuid; v_clear uuid; v_after boolean;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into h from proj_handovers where id = p_handover_id for update;
  if not found then raise exception 'Handover not found' using errcode = 'P0002'; end if;
  if not crm_handover_can_act(h.crm_opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can choose inputs' using errcode = '42501'; end if;
  if h.status not in ('draft', 'clarification_requested', 'accepted') then raise exception 'Inputs can be chosen while the handover is a draft, waiting for clarification, or accepted (a later file is a change the project manager reviews)' using errcode = '23514'; end if;
  if p_language not in ('en', 'ar', 'both') then raise exception 'Language must be English, Arabic or both' using errcode = '23514'; end if;
  if p_replaces is not null and not exists (select 1 from crm_handover_inputs r where r.id = p_replaces and r.handover_id = h.id) then raise exception 'The file to replace is not on this handover' using errcode = '23514'; end if;
  if p_replaces is not null and exists (select 1 from crm_handover_inputs r where r.id = p_replaces and r.withdrawn_at is not null) then
    raise exception 'The file you chose to replace was withdrawn. Refresh the list and choose the file that is current now' using errcode = '23514';
  end if;
  if p_replaces is not null and not exists (select 1 from crm_handover_inputs r where r.id = p_replaces and r.handover_id = h.id and r.language = p_language) then
    raise exception 'A replacement must be in the same language as the file it replaces, so an English file never takes the place of an Arabic one' using errcode = '23514';
  end if;
  if not coalesce(p_audience_confirmed, false) then
    raise exception 'Confirm that everyone assigned to the project may see this file' using errcode = '23514';
  end if;
  select * into f from crm_files where id = p_file_id and opportunity_id = h.crm_opportunity_id and deleted_at is null for share;
  if not found then raise exception 'File not found on this enquiry' using errcode = 'P0002'; end if;
  if f.kind not in ('file', 'cloud') then raise exception 'Only an uploaded or Microsoft file can be handed over, not a link' using errcode = '23514'; end if;      -- CHANGED: cloud allowed
  select id into v_clear from crm_file_clearances where file_id = f.id and revoked_at is null;
  if v_clear is null or not crm_input_still_cleared(f.id, v_clear) then
    raise exception 'This file has not been cleared for the project. Clear a separately prepared technical copy first' using errcode = '23514';
  end if;
  select id into v_id from crm_handover_inputs where handover_id = h.id and file_id = f.id and withdrawn_at is null;
  if v_id is not null then return v_id; end if;
  v_after := h.status = 'accepted';
  if p_replaces is not null then p_replaces := crm_handover_chain_tip(p_replaces); end if;
  insert into crm_handover_inputs (handover_id, opportunity_id, company_id, file_id, clearance_id, selected_by, audience_confirmed, language, supersedes_input_id, after_acceptance)
  values (h.id, h.crm_opportunity_id, h.company_id, f.id, v_clear, auth.uid(), true, p_language, p_replaces, v_after) returning id into v_id;
  return v_id;
end;
$$;

-- restated from ...0400 with added keys only ('kind'); a cloud file's name, type and size appear on the same terms as any other.
create or replace function proj_handover_inputs(p_handover_id uuid, p_as_project boolean default false)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare role_ text := crm_handover_input_viewer(p_handover_id, p_as_project);
begin
  if role_ is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'file_id', i.file_id,
      'label', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then coalesce(f.label, f.original_name) else null end,
      'name', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.original_name else null end,
      'mime_type', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.mime_type else null end,
      'size_bytes', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.size_bytes else null end,
      'kind', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.kind else null end,
      'language', i.language, 'selected_at', i.selected_at, 'received_at', i.received_at, 'replaces', i.supersedes_input_id,
      'replaced_by', crm_handover_input_successor(i.id),
      'review_state', case when i.after_acceptance and i.reviewed_at is null then 'awaiting_review' when i.after_acceptance then 'reviewed' else 'with_handover' end,
      'reviewed_at', i.reviewed_at,
      'state', case when i.withdrawn_at is not null then 'withdrawn' when not crm_input_still_cleared(i.file_id, i.clearance_id) then 'unavailable' else 'available' end)
      order by i.selected_at, i.id)
    from crm_handover_inputs i join crm_files f on f.id = i.file_id
    where i.handover_id = p_handover_id and (i.withdrawn_at is null or role_ = 'sales')
      and (role_ <> 'member' or not i.after_acceptance or i.reviewed_at is not null)
  ), '[]'::jsonb);
end;
$$;

-- The one door to the bytes. A stored file returns its path as before. A cloud file returns its identity (never a link): the app server asks Microsoft for a temporary address after this answer, and the
-- caller must be a listed person of the pilot. Rechecked on every call: the exact item and revision must still be cleared, and Microsoft must still be on.
create or replace function proj_handover_input_access(p_input_id uuid, p_as_project boolean default false)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare i crm_handover_inputs; f crm_files; role_ text; w file_workspaces;
begin
  select * into i from crm_handover_inputs where id = p_input_id;
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
  role_ := crm_handover_input_viewer(i.handover_id, p_as_project);
  if role_ is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  if i.withdrawn_at is not null then raise exception 'This input was withdrawn' using errcode = '23514'; end if;
  if role_ = 'member' and i.after_acceptance and i.reviewed_at is null then raise exception 'This change is waiting for the project manager to review it' using errcode = '42501'; end if;
  select * into f from crm_files where id = i.file_id;
  if f.kind = 'cloud' then
    if not crm_input_still_cleared(i.file_id, i.clearance_id) then raise exception 'This file is no longer available to the project' using errcode = '23514'; end if;
    if not file_pilot_allows(f.company_id, auth.uid(), 'enquiry', f.opportunity_id) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
    select * into w from file_workspaces where id = f.cloud_workspace_id;
    return jsonb_build_object('kind', 'cloud', 'storage_path', null, 'name', f.original_name, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref, 'drive_ref', w.drive_ref,
                              'item_id', f.cloud_item_id, 'revision', f.cloud_revision, 'etag', f.cloud_etag, 'size', f.size_bytes);
  end if;
  if f.storage_path is null or not crm_input_still_cleared(i.file_id, i.clearance_id) then raise exception 'This file is no longer available to the project' using errcode = '23514'; end if;
  return jsonb_build_object('storage_path', f.storage_path, 'name', f.original_name);
end;
$$;

-- ================================================================================================================================ 6. evidence: sha256 or metadata
-- Every old row is 'sha256' (the default). The old digest checks stay; the new CHECK forces one COMPLETE shape per kind, so a missing digest alone never validates.
alter table proj_output_pilot_submissions add column if not exists evidence_kind text not null default 'sha256' check (evidence_kind in ('sha256', 'metadata'));
alter table proj_output_pilot_submissions add column if not exists source_etag text;
alter table proj_output_pilot_submissions add column if not exists source_ctag text;
alter table proj_output_pilot_submissions add column if not exists source_size bigint check (source_size is null or source_size >= 0);
alter table proj_output_pilot_submissions drop constraint if exists proj_output_pilot_submissions_evidence_shape;
alter table proj_output_pilot_submissions add constraint proj_output_pilot_submissions_evidence_shape check (coalesce(
  (evidence_kind = 'sha256' and source_etag is null and source_ctag is null and source_size is null)
  or (evidence_kind = 'metadata' and source_sha256 is null and source_item_id is not null and source_version_id is not null and source_etag is not null and source_size is not null and language is not null), false));

alter table proj_output_protected_copies alter column sha256 drop not null;
alter table proj_output_protected_copies add column if not exists evidence_kind text not null default 'sha256' check (evidence_kind in ('sha256', 'metadata'));
alter table proj_output_protected_copies add column if not exists protected_etag text;
alter table proj_output_protected_copies add column if not exists protected_ctag text;
alter table proj_output_protected_copies add column if not exists source_etag text;
alter table proj_output_protected_copies add column if not exists source_ctag text;
alter table proj_output_protected_copies add column if not exists attempt_no integer;
alter table proj_output_protected_copies drop constraint if exists proj_output_protected_copies_evidence_shape;
alter table proj_output_protected_copies add constraint proj_output_protected_copies_evidence_shape check (coalesce(
  (evidence_kind = 'sha256' and sha256 ~ '^[0-9a-f]{64}$' and protected_etag is null and protected_ctag is null and source_etag is null and source_ctag is null and attempt_no is null)
  or (evidence_kind = 'metadata' and sha256 is null and length(protected_item_id) > 0 and length(protected_version_id) > 0 and protected_etag is not null and length(protected_etag) > 0
      and length(source_item_id) > 0 and length(source_version_id) > 0 and source_etag is not null and length(source_etag) > 0 and attempt_no is not null and attempt_no >= 1), false));
create unique index if not exists uq_proj_protected_copy_meta_dest on proj_output_protected_copies (workspace_id, protected_item_id) where evidence_kind = 'metadata';

alter table proj_output_approval_checks alter column sha256 drop not null;
alter table proj_output_approval_checks add column if not exists evidence_kind text not null default 'sha256' check (evidence_kind in ('sha256', 'metadata'));
alter table proj_output_approval_checks add column if not exists protected_item_id text;
alter table proj_output_approval_checks add column if not exists protected_etag text;
alter table proj_output_approval_checks add column if not exists protected_ctag text;
alter table proj_output_approval_checks add column if not exists protected_size bigint;
alter table proj_output_approval_checks drop constraint if exists proj_output_approval_checks_evidence_shape;
alter table proj_output_approval_checks add constraint proj_output_approval_checks_evidence_shape check (coalesce(
  (evidence_kind = 'sha256' and sha256 ~ '^[0-9a-f]{64}$' and protected_item_id is null and protected_etag is null and protected_ctag is null and protected_size is null)
  or (evidence_kind = 'metadata' and sha256 is null and protected_item_id is not null and length(protected_item_id) > 0 and protected_version_id is not null and length(protected_version_id) > 0
      and protected_etag is not null and length(protected_etag) > 0 and protected_size is not null), false));

alter table proj_pilot_submission_claims alter column source_sha256 drop not null;
alter table proj_pilot_submission_claims add column if not exists evidence_kind text not null default 'sha256' check (evidence_kind in ('sha256', 'metadata'));
alter table proj_pilot_submission_claims add column if not exists source_etag text;
alter table proj_pilot_submission_claims add column if not exists source_ctag text;
alter table proj_pilot_submission_claims add column if not exists source_size bigint check (source_size is null or source_size >= 0);
alter table proj_pilot_submission_claims drop constraint if exists proj_pilot_submission_claims_evidence_shape;
alter table proj_pilot_submission_claims add constraint proj_pilot_submission_claims_evidence_shape check (coalesce(
  (evidence_kind = 'sha256' and source_sha256 ~ '^[0-9a-f]{64}$' and source_etag is null and source_ctag is null and source_size is null)
  or (evidence_kind = 'metadata' and source_sha256 is null and length(source_item_id) > 0 and length(source_version_id) > 0 and source_etag is not null and length(source_etag) > 0 and source_size is not null and source_size >= 1), false));

-- Incomplete visibility, recorded DURABLY with its basis. A successful but inherently incomplete permission listing with no visible conflict may proceed under a valid owner verification; it is never proof.
-- The submission, the registered copy and the approval check each record whether the permission view they relied on was incomplete, and WHICH verification (its date and the person who recorded it) they relied on.
-- The basis is read from the owner's verification by the database itself (never passed by the app). Old rows and every complete view: false and no basis.
alter table proj_output_pilot_submissions  add column if not exists visibility_incomplete boolean not null default false;
alter table proj_output_pilot_submissions  add column if not exists visibility_basis_at   timestamptz;
alter table proj_output_pilot_submissions  add column if not exists visibility_basis_by   text;
alter table proj_output_protected_copies   add column if not exists visibility_incomplete boolean not null default false;
alter table proj_output_protected_copies   add column if not exists visibility_basis_at   timestamptz;
alter table proj_output_protected_copies   add column if not exists visibility_basis_by   text;
alter table proj_output_approval_checks    add column if not exists visibility_incomplete boolean not null default false;
alter table proj_output_approval_checks    add column if not exists visibility_basis_at   timestamptz;
alter table proj_output_approval_checks    add column if not exists visibility_basis_by   text;
alter table proj_output_pilot_submissions drop constraint if exists proj_output_pilot_submissions_visibility_basis;
alter table proj_output_pilot_submissions add constraint proj_output_pilot_submissions_visibility_basis check (visibility_incomplete = (visibility_basis_at is not null and visibility_basis_by is not null) and (visibility_incomplete or (visibility_basis_at is null and visibility_basis_by is null)));
alter table proj_output_protected_copies drop constraint if exists proj_output_protected_copies_visibility_basis;
alter table proj_output_protected_copies add constraint proj_output_protected_copies_visibility_basis check (visibility_incomplete = (visibility_basis_at is not null and visibility_basis_by is not null) and (visibility_incomplete or (visibility_basis_at is null and visibility_basis_by is null)));
alter table proj_output_approval_checks drop constraint if exists proj_output_approval_checks_visibility_basis;
alter table proj_output_approval_checks add constraint proj_output_approval_checks_visibility_basis check (visibility_incomplete = (visibility_basis_at is not null and visibility_basis_by is not null) and (visibility_incomplete or (visibility_basis_at is null and visibility_basis_by is null)));

-- ---- the functions that touch the digest columns, restated so BOTH kinds work. Old argument lists are unchanged. ----

-- Old digest claim: refuses a claim that is not a digest claim (a metadata claim of the same key is a mismatch, never silently shared). Otherwise identical to ...0500.
create or replace function proj_pilot_submission_claim(p_task uuid, p_client_key text, p_workspace uuid, p_sha256 text, p_item text, p_version text, p_language text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; c proj_pilot_submission_claims; n integer;
begin
  w := proj_pilot_submit_check(p_task, p_workspace);
  if p_client_key is null or length(btrim(p_client_key)) < 8 then raise exception 'A stable submission key is required' using errcode = '22023'; end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'The source digest is required' using errcode = '22023'; end if;
  if p_item is null or p_version is null or p_language not in ('en', 'ar') then raise exception 'The source file and language are required' using errcode = '22023'; end if;
  insert into proj_pilot_submission_claims (task_id, client_key, workspace_id, source_sha256, source_item_id, source_version_id, language, claimed_by) values (p_task, p_client_key, w.id, p_sha256, p_item, p_version, p_language, auth.uid()) on conflict do nothing;
  get diagnostics n = row_count;
  select * into c from proj_pilot_submission_claims where task_id = p_task and client_key = p_client_key for update;
  if c.workspace_id <> w.id then raise exception 'That submission belongs to another workspace' using errcode = '23514'; end if;
  if c.evidence_kind <> 'sha256' or c.source_sha256 <> p_sha256 or c.source_item_id <> p_item or c.source_version_id <> p_version or c.language <> p_language then return jsonb_build_object('state', 'mismatch'); end if;
  if c.state = 'done' then return jsonb_build_object('state', 'done', 'version_id', c.version_id); end if;
  if n = 1 then return jsonb_build_object('state', 'claimed'); end if;
  if c.claimed_at < now() - interval '5 minutes' then
    update proj_pilot_submission_claims set claimed_by = auth.uid(), claimed_at = now() where task_id = p_task and client_key = p_client_key;
    return jsonb_build_object('state', 'claimed');
  end if;
  return jsonb_build_object('state', 'busy');
end;
$$;

create or replace function proj_pilot_submit_task_output(p_task uuid, p_file uuid, p_item_count integer, p_note text, p_client_key text, p_expected_current integer, p_workspace uuid, p_sha256 text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; r jsonb; v_id uuid; c proj_pilot_submission_claims;
begin
  w := proj_pilot_submit_check(p_task, p_workspace);
  select * into c from proj_pilot_submission_claims where task_id = p_task and client_key = p_client_key for update;
  if not found or c.evidence_kind <> 'sha256' or c.source_sha256 is distinct from p_sha256 then raise exception 'This submission was not started here' using errcode = '23514'; end if;
  if c.state = 'done' then
    return jsonb_build_object('id', c.version_id, 'existing', true, 'version_no', (select version_no from proj_task_output_versions where id = c.version_id));
  end if;
  if c.claimed_by <> auth.uid() then raise exception 'This submission is being made by someone else' using errcode = '23514'; end if;
  r := proj_submit_task_output(p_task, p_file, null, p_item_count, p_note, false, p_client_key, p_expected_current);
  v_id := (r->>'id')::uuid;
  insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by, source_sha256, source_item_id, source_version_id, language) values (v_id, w.id, auth.uid(), p_sha256, c.source_item_id, c.source_version_id, c.language) on conflict (version_id) do nothing;
  update proj_pilot_submission_claims set state = 'done', version_id = v_id where task_id = p_task and client_key = p_client_key;
  return r;
end;
$$;

-- The old digest approval path (the form the deployed web build calls). A metadata copy is refused here: it has its own function below. Otherwise identical to ...0500.
create or replace function proj_pilot_decide_approved(p_actor uuid, p_version uuid, p_protected_version text, p_sha256 text, p_note text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare c proj_output_protected_copies; r jsonb; v proj_task_output_versions;
begin
  perform file_act_as(p_actor);
  select * into v from proj_task_output_versions where id = p_version for update;
  if not found then raise exception 'Version not found' using errcode = 'P0002'; end if;
  select * into c from proj_output_protected_copies where version_id = p_version for share;
  if not found or c.state <> 'verified' then raise exception 'The protected copy is not verified' using errcode = '23514'; end if;
  if c.evidence_kind <> 'sha256' then raise exception 'This copy was verified by its Microsoft record, not by a digest. Use the metadata check' using errcode = '23514'; end if;
  if c.protected_version_id <> p_protected_version or c.sha256 <> lower(p_sha256) then raise exception 'The fresh check does not match the recorded copy' using errcode = '23514'; end if;
  insert into proj_output_approval_checks (version_id, checked_by, protected_version_id, sha256) values (p_version, p_actor, p_protected_version, lower(p_sha256));
  r := proj_decide_task_output(p_version, 'approved', p_note);
  delete from proj_output_approval_checks where version_id = p_version and consumed_at is null;
  return r;
end;
$$;

-- The approval guard for BOTH kinds. 'sha256': exactly the rule installed by ...0700. 'metadata': additionally Microsoft file management ON for the company, the owner's Protected verification VALID, and the one-time
-- check matching the recorded copy by item, revision, eTag, cTag and size. Anti-self-approval and reviewer eligibility live in proj_decide_task_output and are not touched.
create or replace function proj_pilot_approval_guard()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare c proj_output_protected_copies; k proj_output_approval_checks; w file_workspaces;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' and exists (select 1 from proj_output_pilot_submissions s where s.version_id = new.id) then
    select * into c from proj_output_protected_copies where version_id = new.id for update;
    select * into w from file_workspaces fw where fw.id = (select ps.workspace_id from proj_output_pilot_submissions ps where ps.version_id = new.id);
    if not file_integration_switch(w.company_id) or not file_pilot_allows(w.company_id, auth.uid(), w.scope_kind, w.scope_id) then
      raise exception 'The Microsoft file integration is switched off for this person or this record, so this submission cannot be approved now' using errcode = '23514';
    end if;
    if c.id is null or c.state is distinct from 'verified' then
      raise exception 'The exact submitted file is not verified (%). Approval is blocked until it is', coalesce(c.state, 'pending') using errcode = '23514';
    end if;
    if c.evidence_kind = 'metadata' then
      if not file_cloud_company_on(w.company_id) then raise exception 'Microsoft file management is not switched on for this company, so this submission cannot be approved now' using errcode = '23514'; end if;
      if not file_protected_verification_valid(w.company_id) then raise exception 'The Protected folder has not been verified by the owner, or the verification has expired or no longer matches. Ask the owner' using errcode = '23514'; end if;
      select * into k from proj_output_approval_checks
        where version_id = new.id and checked_by = auth.uid() and consumed_at is null and checked_at > now() - interval '30 seconds' and evidence_kind = 'metadata'
          and protected_item_id = c.protected_item_id and protected_version_id = c.protected_version_id and protected_etag = c.protected_etag and protected_ctag is not distinct from c.protected_ctag and protected_size = c.size_bytes
        order by checked_at desc limit 1 for update;
    else
      select * into k from proj_output_approval_checks
        where version_id = new.id and checked_by = auth.uid() and consumed_at is null and checked_at > now() - interval '30 seconds' and evidence_kind = 'sha256' and sha256 = c.sha256 and protected_version_id = c.protected_version_id
        order by checked_at desc limit 1 for update;
    end if;
    if not found then
      raise exception 'The exact submitted file was not freshly checked. Check it again, then approve' using errcode = '23514';
    end if;
    update proj_output_approval_checks set consumed_at = now() where id = k.id;
    delete from proj_output_approval_checks where version_id = new.id and consumed_at is null;
  end if;
  return new;
end;
$$;

-- What a reviewer sees (restated from ...0700 with added keys only; the digest is null for a metadata copy).
create or replace function proj_protected_copy_get(p_version uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v proj_task_output_versions; c proj_output_protected_copies; w file_workspaces;
begin
  select * into v from proj_task_output_versions where id = p_version;
  if not found or auth.uid() is null or not proj_can_view_details(v.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not file_pilot_enabled('project', v.project_id) then return null; end if;
  select * into c from proj_output_protected_copies where version_id = v.id;
  if not found then return null; end if;
  select * into w from file_workspaces where id = c.workspace_id;
  return jsonb_build_object('version_id', v.id, 'project_id', v.project_id, 'state', c.state, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref, 'drive_ref', w.drive_ref, 'protected_item_id', c.protected_item_id,
                            'protected_version_id', c.protected_version_id, 'sha256', c.sha256, 'size_bytes', c.size_bytes, 'verified_at', c.verified_at,
                            'evidence_kind', c.evidence_kind, 'protected_etag', c.protected_etag, 'protected_ctag', c.protected_ctag,
                            'visibility_incomplete', c.visibility_incomplete, 'visibility_basis_at', c.visibility_basis_at);
end;
$$;

-- ================================================================================================================================ 7. metadata submission: claim, submit, copy attempts, evidence, approval
-- The checks every metadata function needs: signed-in caller, the project's own workspace, Microsoft file management ON, the owner's Protected verification VALID, and the task's assignee or the project manager.
create or replace function proj_cloud_submit_check(p_task uuid, p_workspace uuid)
returns file_workspaces
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare t proj_tasks; w file_workspaces;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into t from proj_tasks where id = p_task;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'project' and scope_id = t.project_id;
  if not found then raise exception 'That workspace does not belong to this project' using errcode = '23514'; end if;
  perform file_cloud_require('project', w.scope_id, true);
  if not (t.assignee_id = auth.uid() or exists (select 1 from proj_projects p where p.id = t.project_id and p.pm_user_id = auth.uid())) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return w;
end;
$$;
revoke all on function proj_cloud_submit_check(uuid, uuid) from public, anon, authenticated;

create or replace function proj_pilot_submission_claim_meta(p_task uuid, p_client_key text, p_workspace uuid, p_item text, p_revision text, p_etag text, p_ctag text, p_size bigint, p_language text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; c proj_pilot_submission_claims; n integer;
begin
  w := proj_cloud_submit_check(p_task, p_workspace);
  if p_client_key is null or length(btrim(p_client_key)) < 8 then raise exception 'A stable submission key is required' using errcode = '22023'; end if;
  if p_item is null or length(btrim(p_item)) = 0 or p_revision is null or length(btrim(p_revision)) = 0 or p_etag is null or length(btrim(p_etag)) = 0 or p_size is null or p_size < 1 or p_language not in ('en', 'ar') then
    raise exception 'The source file, its revision, eTag, size and the language are required' using errcode = '22023';
  end if;
  insert into proj_pilot_submission_claims (task_id, client_key, workspace_id, evidence_kind, source_sha256, source_item_id, source_version_id, source_etag, source_ctag, source_size, language, claimed_by)
  values (p_task, p_client_key, w.id, 'metadata', null, p_item, p_revision, p_etag, nullif(p_ctag, ''), p_size, p_language, auth.uid()) on conflict do nothing;
  get diagnostics n = row_count;
  select * into c from proj_pilot_submission_claims where task_id = p_task and client_key = p_client_key for update;
  if c.workspace_id <> w.id then raise exception 'That submission belongs to another workspace' using errcode = '23514'; end if;
  -- The same content revision (a rename moves only the eTag, see cloud_same_content) is the same claim; any content change is a mismatch. A claim that is not finished takes the freshly seen eTag, so a stale eTag
  -- never forces the same refusal again (a claim is not evidence; a finished claim and every evidence row stay exactly as they were).
  if c.evidence_kind <> 'metadata' or c.source_item_id <> p_item or c.language <> p_language
     or not cloud_same_content(c.source_version_id, c.source_etag, c.source_ctag, c.source_size, p_revision, p_etag, nullif(p_ctag, ''), p_size) then
    return jsonb_build_object('state', 'mismatch');
  end if;
  if c.state = 'done' then return jsonb_build_object('state', 'done', 'version_id', c.version_id); end if;
  if c.source_etag is distinct from p_etag or c.source_ctag is distinct from coalesce(nullif(p_ctag, ''), c.source_ctag) then
    update proj_pilot_submission_claims set source_etag = p_etag, source_ctag = coalesce(nullif(p_ctag, ''), source_ctag) where task_id = p_task and client_key = p_client_key;
  end if;
  if n = 1 then return jsonb_build_object('state', 'claimed'); end if;
  if c.claimed_at < now() - interval '5 minutes' then
    update proj_pilot_submission_claims set claimed_by = auth.uid(), claimed_at = now() where task_id = p_task and client_key = p_client_key;
    return jsonb_build_object('state', 'claimed');
  end if;
  return jsonb_build_object('state', 'busy');
end;
$$;

-- ONE transaction: the output version (its file is the CLOUD reference to the exact source revision, never a stored copy) and the pending metadata evidence marker. Same client key, same version.
create or replace function proj_pilot_submit_task_output_meta(p_task uuid, p_file uuid, p_item_count integer, p_note text, p_client_key text, p_expected_current integer, p_workspace uuid, p_visibility_incomplete boolean default false)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; r jsonb; v_id uuid; c proj_pilot_submission_claims; f proj_files; st file_integration_settings;
begin
  w := proj_cloud_submit_check(p_task, p_workspace);
  select * into c from proj_pilot_submission_claims where task_id = p_task and client_key = p_client_key for update;
  if not found or c.evidence_kind <> 'metadata' then raise exception 'This submission was not started here' using errcode = '23514'; end if;
  if c.state = 'done' then
    return jsonb_build_object('id', c.version_id, 'existing', true, 'version_no', (select version_no from proj_task_output_versions where id = c.version_id));
  end if;
  if c.claimed_by <> auth.uid() then raise exception 'This submission is being made by someone else' using errcode = '23514'; end if;
  select * into f from proj_files where id = p_file and project_id = w.scope_id and kind = 'cloud' and deleted_at is null;
  if not found or f.cloud_workspace_id <> w.id or f.cloud_item_id <> c.source_item_id
     or not cloud_same_content(f.cloud_revision, f.cloud_etag, f.cloud_ctag, f.size_bytes, c.source_version_id, c.source_etag, c.source_ctag, c.source_size) then
    raise exception 'That file is not the exact revision this submission was started with' using errcode = '23514';
  end if;
  select * into st from file_integration_settings where company_id = w.company_id;
  perform set_config('enginious.cloud_output', 'on', true);
  r := proj_submit_task_output(p_task, p_file, null, p_item_count, p_note, false, p_client_key, p_expected_current);
  perform set_config('enginious.cloud_output', 'off', true);
  v_id := (r->>'id')::uuid;
  insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by, evidence_kind, source_sha256, source_item_id, source_version_id, source_etag, source_ctag, source_size, language,
                                             visibility_incomplete, visibility_basis_at, visibility_basis_by)
  values (v_id, w.id, auth.uid(), 'metadata', null, c.source_item_id, c.source_version_id, c.source_etag, c.source_ctag, c.source_size, c.language,
          coalesce(p_visibility_incomplete, false), case when p_visibility_incomplete then st.protected_verified_at end, case when p_visibility_incomplete then st.protected_verified_by end) on conflict (version_id) do nothing;
  update proj_pilot_submission_claims set state = 'done', version_id = v_id where task_id = p_task and client_key = p_client_key;
  return r;
end;
$$;
revoke all on function proj_pilot_submission_claim_meta(uuid, text, uuid, text, text, text, text, bigint, text), proj_pilot_submit_task_output_meta(uuid, uuid, integer, text, text, integer, uuid, boolean) from public, anon;
grant execute on function proj_pilot_submission_claim_meta(uuid, text, uuid, text, text, text, text, bigint, text), proj_pilot_submit_task_output_meta(uuid, uuid, integer, text, text, integer, uuid, boolean) to authenticated;

-- ---- copy attempts ----------------------------------------------------------------------------------------------------------------
-- One row per attempt to copy the source into the Protected folder, numbered per version. Destination names are decided HERE (claim-unique folder, deterministic file name). The source identity at claim time is copied
-- from the submission. Only the CURRENT attempt (highest number) in state 'started' can register evidence; starting a newer attempt supersedes the older one for good (its late copy is left for the Owner, nothing is deleted).
-- state: started | completed | changed (the source moved on: not approvable) | ambiguous (no single exact destination could be established) | superseded | abandoned.
create table if not exists proj_output_copy_attempts (
  version_id         uuid not null references proj_output_pilot_submissions(version_id),
  attempt_no         integer not null check (attempt_no >= 1),
  workspace_id       uuid not null references file_workspaces(id),
  dest_folder_name   text not null check (length(dest_folder_name) between 1 and 120),
  dest_name          text not null,
  dest_folder_item_id text,
  dest_folder_parent_id text,                 -- the project's Protected folder the claim-unique folder was created in (recorded with the folder)
  dest_expected_item_id text,                 -- the destination item the copy's monitor reported (when it did); a later disagreeing result is refused
  source_item_id     text not null,
  source_revision    text not null,
  source_etag        text not null,
  source_ctag        text,
  source_size        bigint not null check (source_size >= 0),
  state              text not null default 'started' check (state in ('started', 'completed', 'changed', 'ambiguous', 'superseded', 'abandoned')),
  started_by         uuid not null references auth.users(id),
  started_at         timestamptz not null default now(),
  state_at           timestamptz not null default now(),
  dest_item_id       text,
  dest_revision      text,
  dest_etag          text,
  dest_ctag          text,
  dest_size          bigint,
  dest_created_at    timestamptz,
  visibility_incomplete boolean not null default false,
  primary key (version_id, attempt_no),
  constraint proj_output_copy_attempts_name check (cloud_file_name_valid(dest_name)),
  constraint proj_output_copy_attempts_completed check ((state = 'completed') = (dest_item_id is not null and dest_revision is not null and dest_etag is not null and dest_size is not null))
);
alter table proj_output_copy_attempts enable row level security;
revoke all on table proj_output_copy_attempts from public, anon, authenticated;     -- owner and trusted server only; no policy

-- The signed-in person, as the server verified them: switch, listed person and record, Microsoft management ON, the owner's Protected verification VALID, the version's own task assignee or project manager, still awaiting.
create or replace function proj_cloud_actor_submission(p_actor uuid, p_version uuid)
returns proj_output_pilot_submissions
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s proj_output_pilot_submissions; v proj_task_output_versions;
begin
  perform file_act_as(p_actor);
  select * into s from proj_output_pilot_submissions where version_id = p_version for update;
  if not found then raise exception 'No pilot submission for this version' using errcode = 'P0002'; end if;
  select * into v from proj_task_output_versions where id = p_version;
  perform file_cloud_require('project', v.project_id, true);
  if not exists (select 1 from proj_tasks tt where tt.id = v.task_id and (tt.assignee_id = p_actor or exists (select 1 from proj_projects pp where pp.id = v.project_id and pp.pm_user_id = p_actor))) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if s.evidence_kind <> 'metadata' then raise exception 'This submission carries a digest, not a Microsoft record' using errcode = '23514'; end if;
  if v.status <> 'awaiting' then raise exception 'This version has already been decided' using errcode = '23514'; end if;
  return s;
end;
$$;

-- Start (or continue) the copy of the submitted source into the Protected folder. SERVICE ROLE ONLY.
--   no attempt yet, or the last one ended ambiguous/abandoned/superseded, or a started one is past the 10-minute grace: a NEW attempt (the older one becomes superseded);
--   a started attempt inside the grace: 'in_progress' (the person presses Check again; nothing new starts);
--   the source changed after the claim: refused (a new version must be submitted); evidence exists: 'done'.
create or replace function proj_copy_attempt_start(p_actor uuid, p_version uuid, p_dest_name text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s proj_output_pilot_submissions; a proj_output_copy_attempts; v_no integer;
begin
  s := proj_cloud_actor_submission(p_actor, p_version);
  if exists (select 1 from proj_output_protected_copies where version_id = p_version) then return jsonb_build_object('state', 'done'); end if;
  if not cloud_file_name_valid(p_dest_name) then raise exception 'That file name or type is not allowed. Ask the owner to add this type if it is needed' using errcode = '22023'; end if;
  select * into a from proj_output_copy_attempts where version_id = p_version order by attempt_no desc limit 1;
  if found then
    if a.state = 'changed' then raise exception 'The source file changed after it was submitted. Submit it again as a new version' using errcode = '23514'; end if;
    if a.state = 'completed' then return jsonb_build_object('state', 'done', 'attempt_no', a.attempt_no); end if;
    if a.state = 'started' then
      if a.started_at > now() - interval '10 minutes' then
        return jsonb_build_object('state', 'in_progress', 'attempt_no', a.attempt_no, 'folder_name', a.dest_folder_name, 'dest_name', a.dest_name, 'folder_item_id', a.dest_folder_item_id,
                                  'seconds_left', greatest(0, ceil(extract(epoch from (a.started_at + interval '10 minutes' - now()))))::integer);
      end if;
      update proj_output_copy_attempts set state = 'superseded', state_at = now() where version_id = p_version and attempt_no = a.attempt_no;
    end if;
    v_no := a.attempt_no + 1;
  else
    v_no := 1;
  end if;
  insert into proj_output_copy_attempts (version_id, attempt_no, workspace_id, dest_folder_name, dest_name, source_item_id, source_revision, source_etag, source_ctag, source_size, started_by)
  values (p_version, v_no, s.workspace_id, 'c-' || replace(p_version::text, '-', '') || '-' || v_no, p_dest_name, s.source_item_id, s.source_version_id, s.source_etag, s.source_ctag, s.source_size, p_actor);
  return jsonb_build_object('state', 'started', 'attempt_no', v_no, 'folder_name', 'c-' || replace(p_version::text, '-', '') || '-' || v_no, 'dest_name', p_dest_name,
                            'source_item_id', s.source_item_id, 'source_revision', s.source_version_id, 'source_etag', s.source_etag, 'source_ctag', s.source_ctag, 'source_size', s.source_size);
end;
$$;

-- The server records the claim-unique folder it created (only the current, started attempt).
create or replace function proj_copy_attempt_note_folder(p_actor uuid, p_version uuid, p_attempt integer, p_folder_item text, p_parent_item text default null)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s proj_output_pilot_submissions; a proj_output_copy_attempts;
begin
  s := proj_cloud_actor_submission(p_actor, p_version);
  if p_folder_item is null or length(btrim(p_folder_item)) = 0 or length(p_folder_item) > 200 then raise exception 'A folder identity is required' using errcode = '22023'; end if;
  select * into a from proj_output_copy_attempts where version_id = p_version and attempt_no = p_attempt for update;
  if not found or a.state <> 'started' or a.attempt_no <> (select max(x.attempt_no) from proj_output_copy_attempts x where x.version_id = p_version) then raise exception 'This copy was replaced by a newer attempt' using errcode = '23514'; end if;
  if a.dest_folder_item_id is not null and a.dest_folder_item_id <> p_folder_item then raise exception 'This attempt already has a different folder' using errcode = '23505'; end if;
  if p_parent_item is not null and (length(btrim(p_parent_item)) = 0 or length(p_parent_item) > 200) then raise exception 'A folder identity is required' using errcode = '22023'; end if;
  if a.dest_folder_parent_id is not null and p_parent_item is not null and a.dest_folder_parent_id <> p_parent_item then raise exception 'This attempt already has a different parent folder' using errcode = '23505'; end if;
  update proj_output_copy_attempts set dest_folder_item_id = p_folder_item, dest_folder_parent_id = coalesce(dest_folder_parent_id, p_parent_item) where version_id = p_version and attempt_no = p_attempt;
end;
$$;

-- The server records the destination item the copy's monitor reported (only the current, started attempt; once: the same id again is fine, a different one is a conflicting result and ends the attempt as ambiguous).
-- Registration later requires the registered destination to be exactly this item.
create or replace function proj_copy_attempt_note_destination(p_actor uuid, p_version uuid, p_attempt integer, p_dest_item text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s proj_output_pilot_submissions; a proj_output_copy_attempts;
begin
  s := proj_cloud_actor_submission(p_actor, p_version);
  if p_dest_item is null or length(btrim(p_dest_item)) = 0 or length(p_dest_item) > 200 then raise exception 'A destination identity is required' using errcode = '22023'; end if;
  select * into a from proj_output_copy_attempts where version_id = p_version and attempt_no = p_attempt for update;
  if not found then raise exception 'No such copy attempt' using errcode = 'P0002'; end if;
  if a.state <> 'started' or a.attempt_no <> (select max(x.attempt_no) from proj_output_copy_attempts x where x.version_id = p_version) then raise exception 'This copy was replaced by a newer attempt' using errcode = '23514'; end if;
  if p_dest_item = s.source_item_id then raise exception 'The destination must be a different item from the source' using errcode = '23514'; end if;
  if a.dest_expected_item_id is not null and a.dest_expected_item_id <> p_dest_item then
    update proj_output_copy_attempts set state = 'ambiguous', state_at = now() where version_id = p_version and attempt_no = p_attempt;
    return;      -- the conflicting result is kept (the attempt is ambiguous); the caller reads the attempt back and reports it
  end if;
  update proj_output_copy_attempts set dest_expected_item_id = p_dest_item where version_id = p_version and attempt_no = p_attempt;
end;
$$;

-- What the server recorded for the CURRENT attempt of a version, for resuming after a reload or a delay (Check again): never taken from the browser. SERVICE ROLE ONLY (acts for the verified person, who must pass the
-- same checks as every metadata step). 'none' before any attempt.
create or replace function proj_copy_attempt_resume(p_actor uuid, p_version uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s proj_output_pilot_submissions; a proj_output_copy_attempts; v_done boolean;
begin
  s := proj_cloud_actor_submission(p_actor, p_version);
  select exists (select 1 from proj_output_protected_copies where version_id = p_version) into v_done;
  select * into a from proj_output_copy_attempts where version_id = p_version order by attempt_no desc limit 1;
  if not found then return jsonb_build_object('state', 'none', 'done', v_done); end if;
  return jsonb_build_object('state', case when v_done then 'done' else a.state end, 'attempt_no', a.attempt_no, 'started_at', a.started_at, 'folder_name', a.dest_folder_name, 'dest_name', a.dest_name,
    'folder_item_id', a.dest_folder_item_id, 'folder_parent_id', a.dest_folder_parent_id, 'expected_dest_item_id', a.dest_expected_item_id,
    'source_item_id', a.source_item_id, 'source_revision', a.source_revision, 'source_etag', a.source_etag, 'source_ctag', a.source_ctag, 'source_size', a.source_size,
    'seconds_left', case when a.state = 'started' then greatest(0, ceil(extract(epoch from (a.started_at + interval '10 minutes' - now()))))::integer end,
    'can_start_new', not v_done and a.state <> 'changed' and a.state <> 'completed' and (a.state <> 'started' or a.started_at <= now() - interval '10 minutes'));
end;
$$;

-- The server's verdict when the copy cannot be accepted: 'changed' (the re-read source no longer equals the claim), 'ambiguous' (zero, several or disagreeing destinations) or 'abandoned' (the person gave up).
-- Only the current, started attempt; the same verdict twice is fine; a superseded attempt's late verdict is refused.
create or replace function proj_copy_attempt_mark(p_actor uuid, p_version uuid, p_attempt integer, p_state text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s proj_output_pilot_submissions; a proj_output_copy_attempts;
begin
  if p_state not in ('changed', 'ambiguous', 'abandoned') then raise exception 'Unknown state' using errcode = '22023'; end if;
  s := proj_cloud_actor_submission(p_actor, p_version);
  select * into a from proj_output_copy_attempts where version_id = p_version and attempt_no = p_attempt for update;
  if not found then raise exception 'No such copy attempt' using errcode = 'P0002'; end if;
  if a.state = p_state then return; end if;
  if a.state <> 'started' or a.attempt_no <> (select max(x.attempt_no) from proj_output_copy_attempts x where x.version_id = p_version) then raise exception 'This copy was replaced by a newer attempt' using errcode = '23514'; end if;
  update proj_output_copy_attempts set state = p_state, state_at = now() where version_id = p_version and attempt_no = p_attempt;
end;
$$;

-- THE evidence registration: ONE transaction. The server has established the exact destination item and re-read the SOURCE after the copy: what it passes must equal what the claim recorded. Metadata evidence =
-- destination item id, revision, eTag (cTag when reported), size, and the source identity; the digest stays NULL (never invented). Only the current, started attempt. Repeating the same registration returns the same row.
create or replace function proj_cloud_copy_register(p_actor uuid, p_version uuid, p_attempt integer, p_source_item text, p_source_revision text, p_source_etag text, p_source_ctag text, p_source_size bigint,
                                                   p_dest_item text, p_dest_revision text, p_dest_etag text, p_dest_ctag text, p_dest_size bigint,
                                                   p_dest_parent text, p_dest_created timestamptz default null, p_visibility_incomplete boolean default false)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s proj_output_pilot_submissions; a proj_output_copy_attempts; c proj_output_protected_copies; v_id uuid; st file_integration_settings;
begin
  s := proj_cloud_actor_submission(p_actor, p_version);
  select * into a from proj_output_copy_attempts where version_id = p_version and attempt_no = p_attempt for update;
  if not found then raise exception 'No such copy attempt' using errcode = 'P0002'; end if;
  select * into c from proj_output_protected_copies where version_id = p_version;
  if found then
    if c.evidence_kind = 'metadata' and c.attempt_no = p_attempt and c.protected_item_id = p_dest_item and c.protected_version_id = p_dest_revision and c.protected_etag = p_dest_etag then return c.id; end if;
    raise exception 'This version already has a protected copy' using errcode = '23505';
  end if;
  if a.state <> 'started' or a.attempt_no <> (select max(x.attempt_no) from proj_output_copy_attempts x where x.version_id = p_version) then raise exception 'This copy was replaced by a newer attempt, so it cannot be recorded' using errcode = '23514'; end if;
  if p_source_item is distinct from s.source_item_id or p_source_size is distinct from s.source_size
     or not cloud_same_content(s.source_version_id, s.source_etag, s.source_ctag, s.source_size, p_source_revision, p_source_etag, nullif(p_source_ctag, ''), p_source_size) then
    raise exception 'The source file is not the revision that was submitted' using errcode = '23514';
  end if;
  if p_dest_item is null or length(btrim(p_dest_item)) = 0 or length(p_dest_item) > 200 or p_dest_revision is null or length(btrim(p_dest_revision)) = 0 or p_dest_etag is null or length(btrim(p_dest_etag)) = 0 or p_dest_size is null then
    raise exception 'The protected copy could not be identified exactly' using errcode = '22023';
  end if;
  if p_dest_item = s.source_item_id then raise exception 'The protected copy must be a different item from the source' using errcode = '23514'; end if;
  -- DESTINATION IDENTITY, from what the database recorded for THIS attempt (never from the browser): the claim-unique folder must have been recorded, the item must sit directly in it (a replaced same-name folder has
  -- another id), must be the item the copy's monitor reported when it reported one, and must have been created after the attempt started (a file already there before cannot be this copy) and not in the future.
  if a.dest_folder_item_id is null then raise exception 'The folder of this copy was not recorded, so the copy cannot be accepted. Submit again' using errcode = '23514'; end if;
  if p_dest_parent is distinct from a.dest_folder_item_id then raise exception 'The protected copy is not in the folder recorded for this attempt' using errcode = '23514'; end if;
  if a.dest_expected_item_id is not null and a.dest_expected_item_id <> p_dest_item then raise exception 'The protected copy is not the item the copy reported' using errcode = '23514'; end if;
  if p_dest_created is not null and (p_dest_created < a.started_at - interval '2 minutes' or p_dest_created > now() + interval '2 minutes') then
    raise exception 'The protected copy was not created during this attempt' using errcode = '23514';
  end if;
  if p_dest_size <> s.source_size then raise exception 'The protected copy is not the same size as the submitted file' using errcode = '23514'; end if;
  select * into st from file_integration_settings where company_id = (select w.company_id from file_workspaces w where w.id = s.workspace_id);
  insert into proj_output_protected_copies (version_id, workspace_id, source_item_id, source_version_id, protected_item_id, protected_version_id, sha256, size_bytes, recorded_by,
                                            evidence_kind, protected_etag, protected_ctag, source_etag, source_ctag, attempt_no, visibility_incomplete, visibility_basis_at, visibility_basis_by)
  values (p_version, s.workspace_id, s.source_item_id, s.source_version_id, p_dest_item, p_dest_revision, null, p_dest_size, s.requested_by,
          'metadata', p_dest_etag, nullif(p_dest_ctag, ''), s.source_etag, s.source_ctag, p_attempt, coalesce(p_visibility_incomplete, false),
          case when p_visibility_incomplete then st.protected_verified_at end, case when p_visibility_incomplete then st.protected_verified_by end) returning id into v_id;
  update proj_output_copy_attempts set state = 'completed', state_at = now(), dest_item_id = p_dest_item, dest_revision = p_dest_revision, dest_etag = p_dest_etag, dest_ctag = nullif(p_dest_ctag, ''), dest_size = p_dest_size,
         dest_created_at = p_dest_created, visibility_incomplete = coalesce(p_visibility_incomplete, false)
   where version_id = p_version and attempt_no = p_attempt;
  return v_id;
end;
$$;

-- What the screen shows about the copy of a version (readable by whoever can see the project's details; names no item). 'can_start_new' is true when pressing "Submit again" would start a new attempt.
create or replace function proj_copy_attempt_state(p_version uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v proj_task_output_versions; a proj_output_copy_attempts; v_done boolean;
begin
  select * into v from proj_task_output_versions where id = p_version;
  if not found or auth.uid() is null or not proj_can_view_details(v.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not file_pilot_enabled('project', v.project_id) then return null; end if;
  select exists (select 1 from proj_output_protected_copies where version_id = p_version) into v_done;
  select * into a from proj_output_copy_attempts where version_id = p_version order by attempt_no desc limit 1;
  if not found then return jsonb_build_object('state', case when v_done then 'done' else 'none' end, 'can_start_new', not v_done); end if;
  return jsonb_build_object('state', case when v_done then 'done' else a.state end, 'attempt_no', a.attempt_no, 'started_at', a.started_at,
    'seconds_left', case when a.state = 'started' then greatest(0, ceil(extract(epoch from (a.started_at + interval '10 minutes' - now()))))::integer end,
    'can_start_new', not v_done and a.state <> 'changed' and a.state <> 'completed' and (a.state <> 'started' or a.started_at <= now() - interval '10 minutes'));
end;
$$;

-- The fresh check and the decision of a METADATA copy, in ONE transaction (the form for evidence_kind 'metadata'). The server has JUST re-read the protected copy by its item id and passes what it saw. The database acts
-- for the verified reviewer, confirms the evidence is still verified and equal to what was seen, records the one-time check and runs the ordinary decision function (anti-self-approval, reviewer eligibility and the
-- current-version rule live there); the guard consumes the check. A refusal rolls everything back. SERVICE ROLE ONLY.
create or replace function proj_pilot_decide_approved_meta(p_actor uuid, p_version uuid, p_protected_item text, p_protected_revision text, p_etag text, p_ctag text, p_size bigint, p_note text, p_visibility_incomplete boolean default false)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare c proj_output_protected_copies; r jsonb; v proj_task_output_versions; st file_integration_settings;
begin
  perform file_act_as(p_actor);
  select * into v from proj_task_output_versions where id = p_version for update;
  if not found then raise exception 'Version not found' using errcode = 'P0002'; end if;
  perform file_cloud_require('project', v.project_id, true);
  select * into c from proj_output_protected_copies where version_id = p_version for share;
  if not found or c.state <> 'verified' then raise exception 'The protected copy is not verified' using errcode = '23514'; end if;
  if c.evidence_kind <> 'metadata' then raise exception 'This copy was verified by a digest. Use the digest check' using errcode = '23514'; end if;
  -- The same ITEM and the same CONTENT revision (cloud_same_content: a rename of the copy moves only the eTag and is accepted; any content change is refused). The one-time check is recorded with the
  -- RECORDED identity, which is what the approval guard compares.
  if c.protected_item_id is distinct from p_protected_item or c.size_bytes is distinct from p_size
     or not cloud_same_content(c.protected_version_id, c.protected_etag, c.protected_ctag, c.size_bytes, p_protected_revision, p_etag, nullif(p_ctag, ''), p_size) then
    raise exception 'The fresh check does not match the recorded copy' using errcode = '23514';
  end if;
  select * into st from file_integration_settings where company_id = file_scope_company('project', v.project_id);
  insert into proj_output_approval_checks (version_id, checked_by, evidence_kind, protected_item_id, protected_version_id, protected_etag, protected_ctag, protected_size, sha256,
                                           visibility_incomplete, visibility_basis_at, visibility_basis_by)
  values (p_version, p_actor, 'metadata', c.protected_item_id, c.protected_version_id, c.protected_etag, c.protected_ctag, c.size_bytes, null,
          coalesce(p_visibility_incomplete, false), case when p_visibility_incomplete then st.protected_verified_at end, case when p_visibility_incomplete then st.protected_verified_by end);
  r := proj_decide_task_output(p_version, 'approved', p_note);
  delete from proj_output_approval_checks where version_id = p_version and consumed_at is null;
  return r;
end;
$$;

-- ---- ORDER OF AUTHORITY BEFORE ANY MICROSOFT ACCESS (SERVICE ROLE ONLY) --------------------------------------------------------------------------------------
-- A cheap read the app calls BEFORE it reads anything from Microsoft for an approval: the same facts the final decision guard checks, so a refused approval never reaches Graph. Returns 'ok' or ONE refusal code:
-- version_not_found, not_a_pilot_submission, pilot_off (switch, listed person or listed record), cloud_off (cloud files OFF for the company), config_mismatch (the app is configured with another tenant, site, library or
-- roots than the owner approved), not_verified, verification_expired, verification_changed, verification_invalid, not_allowed (cannot see the project), own_work (anti-self-approval), not_reviewer, not_awaiting,
-- not_current (a newer version exists), no_evidence (no verified protected copy yet). A digest (sha256) submission is only checked for the pilot gate and the reviewer facts (its old rule needs no cloud switch).
-- It decides nothing and grants nothing: proj_pilot_decide_approved_meta and the approval guard still decide.
create or replace function proj_cloud_approval_precheck(p_actor uuid, p_version uuid, p_tenant text, p_site text, p_drive text, p_working_root text, p_protected_root text)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v proj_task_output_versions; t proj_tasks; ps proj_output_pilot_submissions; w file_workspaces; c proj_output_protected_copies; v_state text; v_role text; v_cur integer;
begin
  perform file_act_as(p_actor);
  select * into v from proj_task_output_versions where id = p_version;
  if not found then return 'version_not_found'; end if;
  select * into ps from proj_output_pilot_submissions where version_id = p_version;
  if not found then return 'not_a_pilot_submission'; end if;
  select * into w from file_workspaces where id = ps.workspace_id;
  if not file_integration_switch(w.company_id) or not file_pilot_allows(w.company_id, p_actor, w.scope_kind, w.scope_id) then return 'pilot_off'; end if;
  if ps.evidence_kind = 'metadata' then
    if not file_cloud_company_on(w.company_id) then return 'cloud_off'; end if;
    if not file_integration_config_ok('project', w.scope_id, p_tenant, p_site, p_drive, p_working_root, p_protected_root) then return 'config_mismatch'; end if;
    v_state := file_protected_verification_state(w.company_id);
    if v_state <> 'valid' then return case v_state when 'not_verified' then 'not_verified' when 'expired' then 'verification_expired' when 'changed' then 'verification_changed' else 'verification_invalid' end; end if;
  end if;
  if not proj_can_view_details(v.project_id) then return 'not_allowed'; end if;
  select * into t from proj_tasks where id = v.task_id;
  if v.submitted_by = p_actor or t.assignee_id = p_actor then return 'own_work'; end if;
  if v.review_route = 'operations' then
    if not proj_is_ops_manager(w.company_id, p_actor) or (v.reviewer_id is not null and v.reviewer_id <> p_actor) then return 'not_reviewer'; end if;
  else
    v_role := proj_task_actor_role(t);
    if v_role is null or v_role not in ('manager', 'head') then return 'not_reviewer'; end if;
  end if;
  if v.status <> 'awaiting' then return 'not_awaiting'; end if;
  select max(x.version_no) into v_cur from proj_task_output_versions x where x.task_id = v.task_id;
  if v.version_no <> v_cur then return 'not_current'; end if;
  select * into c from proj_output_protected_copies where version_id = p_version;
  if not found or c.state <> 'verified' then return 'no_evidence'; end if;
  return 'ok';
end;
$$;

-- ---- TASK-WIDE LATEST VERSION and BATCH SUMMARY (signed-in readers of the project's details) ------------------------------------------------------------------
-- The task's actual latest output version across ALL languages and file kinds. An empty task answers version_count 0 and latest_version_no null (zero); a failure is an error, never zero.
create or replace function proj_task_latest_output(p_task uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare t proj_tasks; v proj_task_output_versions; n integer; v_lang text;
begin
  select * into t from proj_tasks where id = p_task;
  if not found or auth.uid() is null or not proj_can_view_details(t.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select count(*) into n from proj_task_output_versions where task_id = p_task;
  select * into v from proj_task_output_versions where task_id = p_task order by version_no desc limit 1;
  if not found then return jsonb_build_object('version_count', 0, 'latest_version_no', null, 'latest_version_id', null, 'latest_status', null, 'latest_language', null); end if;
  select language into v_lang from proj_output_pilot_submissions where version_id = v.id;
  return jsonb_build_object('version_count', n, 'latest_version_no', v.version_no, 'latest_version_id', v.id, 'latest_status', v.status, 'latest_language', v_lang);
end;
$$;

-- Evidence and copy state for MANY versions in ONE call (at most 100), instead of one call per version and per kind. Every entry names its version; an entry the caller may not read, or that failed, is
-- {"version_id": ..., "error": "unreadable"} so the app shows "could not load", never empty or zero. 'copy' is proj_protected_copy_get, 'attempt' is proj_copy_attempt_state, 'evidence_state' is proj_pilot_evidence_state.
create or replace function proj_output_versions_summary(p_versions uuid[])
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_id uuid; r jsonb := '[]'::jsonb; sub proj_output_pilot_submissions;
begin
  if auth.uid() is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_versions is null then return r; end if;
  if cardinality(p_versions) > 100 then raise exception 'Ask for at most 100 versions at a time' using errcode = '22023'; end if;
  foreach v_id in array p_versions loop
    begin
      select * into sub from proj_output_pilot_submissions where version_id = v_id;
      r := r || jsonb_build_array(jsonb_build_object('version_id', v_id, 'evidence_state', proj_pilot_evidence_state(v_id), 'copy', proj_protected_copy_get(v_id), 'attempt', proj_copy_attempt_state(v_id),
             'evidence_kind', sub.evidence_kind, 'language', sub.language, 'visibility_incomplete', coalesce(sub.visibility_incomplete, false)));
    exception when others then
      r := r || jsonb_build_array(jsonb_build_object('version_id', v_id, 'error', 'unreadable'));
    end;
  end loop;
  return r;
end;
$$;
revoke all on function proj_task_latest_output(uuid), proj_output_versions_summary(uuid[]) from public, anon;
grant execute on function proj_task_latest_output(uuid), proj_output_versions_summary(uuid[]) to authenticated;

revoke all on function proj_cloud_actor_submission(uuid, uuid), proj_copy_attempt_start(uuid, uuid, text), proj_copy_attempt_note_folder(uuid, uuid, integer, text, text), proj_copy_attempt_note_destination(uuid, uuid, integer, text), proj_copy_attempt_resume(uuid, uuid), proj_cloud_approval_precheck(uuid, uuid, text, text, text, text, text), proj_copy_attempt_mark(uuid, uuid, integer, text),
  proj_cloud_copy_register(uuid, uuid, integer, text, text, text, text, bigint, text, text, text, text, bigint, text, timestamptz, boolean), proj_pilot_decide_approved_meta(uuid, uuid, text, text, text, text, bigint, text, boolean) from public, anon, authenticated;
revoke all on function proj_copy_attempt_state(uuid) from public, anon;
grant execute on function proj_copy_attempt_state(uuid) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function proj_cloud_file_record(uuid, uuid, text, text, text, text, bigint, text, text, text, text), crm_cloud_file_record(uuid, uuid, text, text, text, text, bigint, text, text, text, text),
      proj_copy_attempt_start(uuid, uuid, text), proj_copy_attempt_note_folder(uuid, uuid, integer, text, text), proj_copy_attempt_note_destination(uuid, uuid, integer, text), proj_copy_attempt_resume(uuid, uuid), proj_cloud_approval_precheck(uuid, uuid, text, text, text, text, text), proj_copy_attempt_mark(uuid, uuid, integer, text),
      proj_cloud_copy_register(uuid, uuid, integer, text, text, text, text, bigint, text, text, text, text, bigint, text, timestamptz, boolean), proj_pilot_decide_approved_meta(uuid, uuid, text, text, text, text, bigint, text, boolean) to service_role;
  end if;
end $$;
-- ===== END MIGRATION 20270126000100_microsoft_file_management.sql =====

-- ===== BEGIN MIGRATION 20270126000300_microsoft_file_management_followup.sql (26244 bytes, sha256 2009fd90194167bbd1062f331f4c0fc45e897b38ed97a23ef9406cc303b584f3) =====
-- Microsoft file management, follow-up (ADDITIVE, idempotent, forward-only; touches no existing row and edits no earlier migration).
--
-- Needs row 89 (20270126000100_microsoft_file_management.sql). Applying this file changes nothing while the owner's cloud switch is OFF: every new answer for a Microsoft file is gated by the same
-- file_cloud_* helpers as row 89, and every older answer (ordinary files, links, legacy Sales cloud rows) is returned exactly as before.
--
-- Every function restated here KEEPS its signature, return columns and grants, so the previously deployed web build keeps working against this schema (new states are extra values an older screen ignores).
--
-- 1. crm_file_cloud_states(opportunity): ONE row per live file. Legacy attach rows (crm_file_cloud_items) are computed exactly as row 85 did. New Microsoft rows (crm_files.kind = 'cloud') compare the recorded
--    revision (crm_files.cloud_revision) with the last observation of the SAME workspace and item (file_item_refs.observed_version): current, changed, or missing (only when a check recorded the item as gone), and
--    'unknown' when there is no usable observation (never observed, an observation older than the record, unmatched, or Microsoft or the pilot is off). 'unknown' is never evidence of change or deletion.
--    It never calls Microsoft, never returns item ids, names or tags, and refuses a reader who may not read the enquiry.
-- 2. crm_cloud_observe (internal) and crm_cloud_file_record (restated: same signature): recording a Sales Microsoft file now also records what was seen at that revision, so an upload-registered file and an
--    explicitly selected file both have a usable observation; Check now refreshes it later. An existing newer observation is never replaced by an idempotent repeat.
-- 3. The delivery plan route. proj_file_plan_usable(file, project) is the plan's own file rule: it is proj_file_usable plus ONE case, a Microsoft task or working file of this project's own folder, when the
--    caller passes the pilot, company and cloud gates and the file is not a submitted output, a snapshot or a Protected copy item. proj_file_usable itself is unchanged (it still refuses every cloud file outside the
--    Microsoft submission). proj_dp_link_file and proj_dp_os_extras are restated (same signatures and grants) to use it; proj_plan_file_choices is the user-scoped list the picker shows.
--    Opening the exact revision is the existing proj_cloud_file_open (view access + cloud gates, rechecked at every open); no temporary address is stored anywhere.
--
-- 4. Server-role privileges: removes the hosted default EXECUTE grant of service_role from the owner-only and app-only functions that packs 41 and 47 list as not server-callable (see the last section).
--
-- ROLLBACK: supabase/manual-sql/crm_file_pilot_96_cloud_files_followup_rollback.sql (restores the row 85 and row 59 bodies and removes the new functions; it does NOT put the removed service_role grants back, which only makes the privileges stricter).


-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 1. D5b. One result per file, legacy rows exactly as before, new rows from the exact workspace + item observation.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function crm_file_cloud_states(p_opportunity uuid)
returns table (file_id uuid, state text, observed_at timestamptz)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v_cloud boolean;
begin
  if auth.uid() is null or not crm_handover_can_read(p_opportunity) then raise exception 'Not allowed' using errcode = '42501'; end if;
  v_cloud := coalesce(file_cloud_enabled('enquiry', p_opportunity), false);
  return query
    -- legacy attach rows: unchanged from the first definition
    select c.file_id,
           case when r.id is null or r.state <> 'matched' then 'missing' when r.observed_version is distinct from c.version_id then 'changed' else 'current' end,
           r.observed_at
    from crm_file_cloud_items c join crm_files f on f.id = c.file_id and f.deleted_at is null and f.opportunity_id = p_opportunity and f.kind <> 'cloud'
    left join file_item_refs r on r.workspace_id = c.workspace_id and r.drive_item_id = c.drive_item_id
    union all
    -- new Microsoft rows: the recorded revision against the observation of the same workspace and item. Raw item data is never returned.
    select f.id,
           case when not v_cloud or r.id is null then 'unknown'
                when r.state in ('missing', 'moved_out') then 'missing'   -- a deleted file is recorded with no version, so this test comes before the null-version test
                when r.observed_version is null then 'unknown'
                when r.state <> 'matched' then 'unknown'
                when r.observed_version = f.cloud_revision then 'current'
                when r.observed_at < f.created_at then 'unknown'            -- an observation older than the record cannot show a change
                else 'changed' end,
           case when v_cloud then r.observed_at end
    from crm_files f
    join file_workspaces w on w.id = f.cloud_workspace_id and w.scope_kind = 'enquiry' and w.scope_id = p_opportunity
    left join file_item_refs r on r.workspace_id = f.cloud_workspace_id and r.drive_item_id = f.cloud_item_id
    where f.kind = 'cloud' and f.deleted_at is null and f.opportunity_id = p_opportunity;
end;
$$;
revoke all on function crm_file_cloud_states(uuid) from public, anon;
grant execute on function crm_file_cloud_states(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 2. A Sales Microsoft file has an observation at its recorded revision (upload-registered or selected).
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function crm_cloud_observe(p_workspace uuid, p_item text, p_revision text, p_etag text, p_name text, p_size bigint, p_actor uuid, p_replace boolean)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_etag, observed_version, observed_size, state, recorded_by)
  values (p_workspace, p_item, 'enquiry_file', left(btrim(p_name), 200), p_etag, p_revision, greatest(coalesce(p_size, 0), 0), 'matched', p_actor)
  on conflict (workspace_id, drive_item_id) do update
    set observed_name = excluded.observed_name, observed_etag = excluded.observed_etag, observed_version = excluded.observed_version, observed_size = excluded.observed_size,
        observed_at = now(), state = 'matched', recorded_by = excluded.recorded_by
    where file_item_refs.purpose = 'enquiry_file' and (p_replace or file_item_refs.observed_version is null or file_item_refs.state <> 'matched');
end;
$$;
revoke all on function crm_cloud_observe(uuid, text, text, text, text, bigint, uuid, boolean) from public, anon, authenticated;

-- Restated from row 89: ONE added step (the observation above). Same signature, same checks, same grants.
create or replace function crm_cloud_file_record(p_actor uuid, p_workspace uuid, p_item text, p_revision text, p_etag text, p_name text, p_size bigint, p_mime text, p_purpose text default 'other', p_origin text default 'selected', p_label text default null)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; o crm_opportunities; v_id uuid;
begin
  perform file_act_as(p_actor);
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'enquiry';
  if not found then raise exception 'That folder does not belong to an enquiry' using errcode = '23514'; end if;
  perform file_cloud_require('enquiry', w.scope_id, false);
  select * into o from crm_opportunities where id = w.scope_id;
  if not found or not crm_handover_can_read(o.id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if o.stage = 'lost' then raise exception 'A lost opportunity can no longer be updated' using errcode = '23514'; end if;
  if p_purpose not in ('brief', 'other') then raise exception 'Purchase orders, proposals, quotations and authorising e-mails stay in the normal Sales store, never in Microsoft' using errcode = '23514'; end if;
  if p_origin not in ('uploaded', 'selected') then raise exception 'Unknown origin' using errcode = '22023'; end if;
  if not cloud_file_name_valid(p_name) then raise exception 'That file name or type is not allowed. Ask the owner to add this type if it is needed' using errcode = '22023'; end if;
  if p_item is null or length(p_item) not between 1 and 200 or p_revision is null or length(p_revision) not between 1 and 200 or p_etag is null or length(p_etag) not between 1 and 200 then
    raise exception 'The file could not be recorded' using errcode = '22023';
  end if;
  if p_size is not null and p_size < 0 then raise exception 'The file size is not valid' using errcode = '22023'; end if;
  select id into v_id from crm_files where kind = 'cloud' and cloud_workspace_id = w.id and cloud_item_id = p_item and cloud_revision = p_revision and deleted_at is null;
  if v_id is not null then perform crm_cloud_observe(w.id, p_item, p_revision, p_etag, p_name, p_size, p_actor, false); return v_id; end if;
  insert into crm_files (opportunity_id, company_id, kind, label, original_name, mime_type, size_bytes, purpose, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin)
  values (o.id, o.company_id, 'cloud', nullif(left(btrim(coalesce(p_label, '')), 200), ''), p_name, nullif(btrim(coalesce(p_mime, '')), ''), p_size, p_purpose, p_actor, w.id, p_item, p_revision, p_etag, p_origin)
  on conflict (cloud_workspace_id, cloud_item_id, cloud_revision) where kind = 'cloud' and deleted_at is null do nothing returning id into v_id;
  if v_id is null then select id into v_id from crm_files where kind = 'cloud' and cloud_workspace_id = w.id and cloud_item_id = p_item and cloud_revision = p_revision and deleted_at is null; else
    perform crm_log_event(o.id, o.company_id, 'file', null, 'file: ' || coalesce(nullif(left(btrim(coalesce(p_label, '')), 200), ''), p_name));
  end if;
  perform crm_cloud_observe(w.id, p_item, p_revision, p_etag, p_name, p_size, p_actor, true);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 3. The delivery plan route.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- The plan's own file rule. Not a global relaxation: proj_file_usable is untouched and still refuses Microsoft files outside the Microsoft submission.
create or replace function proj_file_plan_usable(p_file_id uuid, p_project_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select proj_file_usable(p_file_id, p_project_id)
      or exists (
        select 1 from proj_files f
        where f.id = p_file_id and f.project_id = p_project_id and f.kind = 'cloud' and f.deleted_at is null and not f.restricted
          and proj_can_view_details(f.project_id)
          and file_cloud_enabled('project', f.project_id)
          and exists (select 1 from file_workspaces w where w.id = f.cloud_workspace_id and w.scope_kind = 'project' and w.scope_id = f.project_id)
          -- never a submitted output (or its snapshot) ...
          and not exists (select 1 from proj_task_output_versions ov where ov.file_id = f.id or ov.snapshot_file_id = f.id)
          -- ... never a Protected copy's item, and never an item the project recorded as a submission export
          and not exists (select 1 from proj_output_protected_copies pc where pc.workspace_id = f.cloud_workspace_id and (pc.protected_item_id = f.cloud_item_id or pc.source_item_id = f.cloud_item_id))
          and not exists (select 1 from file_item_refs r where r.workspace_id = f.cloud_workspace_id and r.drive_item_id = f.cloud_item_id and r.purpose = 'submission_export'));
$$;
revoke all on function proj_file_plan_usable(uuid, uuid) from public, anon;
grant execute on function proj_file_plan_usable(uuid, uuid) to authenticated;

-- What the plan's picker may offer: the project's files the reader may open, with Microsoft files only where the plan rule allows them. One bounded read; no per-file call to Microsoft.
create or replace function proj_plan_file_choices(p_project_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not proj_can_view_details(p_project_id) then raise exception 'Project not found' using errcode = 'P0002'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'name', x.name) order by x.created_at desc)
                   from (select f.id, f.kind, coalesce(nullif(btrim(f.label), ''), f.original_name, f.url, 'File') as name, f.created_at
                         from proj_files f where f.project_id = p_project_id and f.deleted_at is null and proj_file_plan_usable(f.id, p_project_id)
                         order by f.created_at desc limit 200) x), '[]'::jsonb);
end;
$$;
revoke all on function proj_plan_file_choices(uuid) from public, anon;
grant execute on function proj_plan_file_choices(uuid) to authenticated;

-- Restated from row 59 (20270120000400): the file check uses the plan rule, plus the Microsoft gates and role rule above. Everything else is as it was.
create or replace function proj_dp_link_file(p_project_id uuid, p_target_type text, p_target_id uuid, p_file_id uuid, p_role text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v proj_projects; v_ok boolean := false; v_id uuid; v_new boolean;
begin
  perform proj_require_user();
  v := proj_lock_project(p_project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if p_role not in ('reference', 'workshop_photo', 'install_evidence') then raise exception 'Choose reference, workshop photo or installation evidence' using errcode = '22023'; end if;
  if p_target_type = 'item' then
    v_ok := exists (select 1 from proj_dp_items i where i.id = p_target_id and i.project_id = v.id and i.removed_at is null) and proj_dp_can_edit_any(v.id);
  elsif p_target_type = 'line' then
    v_ok := exists (select 1 from proj_dp_lines l where l.id = p_target_id and l.project_id = v.id and l.removed_at is null and proj_dp_can_edit_section(v.id, l.section));
  elsif p_target_type = 'input' then
    v_ok := exists (select 1 from proj_trk_inputs n where n.id = p_target_id and n.project_id = v.id and n.removed_at is null) and proj_dp_can_edit_any(v.id);
  else raise exception 'Choose what the file belongs to' using errcode = '22023';
  end if;
  -- One message for "no such target" and "not yours", so a target of another project is not confirmed to exist.
  if not v_ok then raise exception 'You cannot attach files here' using errcode = '42501'; end if;
  -- R4: a Microsoft file reference is attached under the PLAN'S OWN rule (proj_file_plan_usable); the cloud gates first, so a switched-off pilot gets its plain refusal. Ordinary files and links: exactly as before.
  if exists (select 1 from proj_files cf where cf.id = p_file_id and cf.project_id = v.id and cf.kind = 'cloud' and cf.deleted_at is null) then
    perform file_cloud_require('project', v.id, false);
    if p_role not in ('reference', 'install_evidence') then raise exception 'A Microsoft file can be attached as a reference or as installation evidence, not as a workshop photo' using errcode = '23514'; end if;
  end if;
  if not proj_file_plan_usable(p_file_id, v.id) then raise exception 'That file is not available to you in this project' using errcode = '42501'; end if;
  insert into proj_trk_file_links (project_id, file_id, target_type, target_id, role, linked_by) values (v.id, p_file_id, p_target_type, p_target_id, p_role, auth.uid())
    on conflict (target_type, target_id, file_id, role) do nothing returning id into v_id;
  v_new := v_id is not null;
  if not v_new then select id into v_id from proj_trk_file_links where target_type = p_target_type and target_id = p_target_id and file_id = p_file_id and role = p_role; end if;
  return jsonb_build_object('id', v_id, case when v_new then 'created' else 'existing' end, true);
end;
$$;

-- Restated from row 59: the plan's file links use the plan rule; every other part of the answer is as it was.
create or replace function proj_dp_os_extras(p_project_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v proj_projects; d proj_project_details; v_techs jsonb := '[]'::jsonb; v_out jsonb;
begin
  perform proj_require_user();
  select * into v from proj_projects where id = p_project_id;
  if not found or not proj_can_view_details(p_project_id) then raise exception 'Project not found' using errcode = 'P0002'; end if;
  select * into d from proj_project_details where project_id = p_project_id;
  if found and jsonb_typeof(d.technologies) = 'array' then v_techs := d.technologies; end if;
  select jsonb_build_object(
    'rev', coalesce((select rev from proj_dp_state where project_id = p_project_id), 0),
    'scope', coalesce((select jsonb_agg(jsonb_build_object(
        'name', left(btrim(t->>'name'), 200), 'key', 'tech:' || lower(left(btrim(t->>'name'), 200)), 'qty', t->>'qty',
        'item_id', m.id, 'item_key', m.item_key, 'item_title', m.title,
        'state', case when sl.item_id is not null and m.id is not null then 'confirmed' when m.id is not null then 'matched' else 'unmatched' end) order by ord)
      from jsonb_array_elements(v_techs) with ordinality as e(t, ord)
      left join proj_trk_scope_links sl on sl.project_id = p_project_id and sl.source_key = 'tech:' || lower(left(btrim(t->>'name'), 200))
      left join lateral (select i.id, i.item_key, i.title from proj_dp_items i where i.project_id = p_project_id and i.removed_at is null
                          and (i.id = sl.item_id or i.source_key = 'tech:' || lower(left(btrim(t->>'name'), 200)) or (lower(btrim(i.zone)) = '' and lower(btrim(i.title)) = lower(left(btrim(t->>'name'), 200))))
                          order by (i.id = sl.item_id) desc nulls last limit 1) m on true
      where jsonb_typeof(t) = 'object' and length(btrim(coalesce(t->>'name', ''))) > 0), '[]'::jsonb),
    'item_langs', coalesce((select jsonb_agg(jsonb_build_object('item_id', il.item_id, 'language', il.language, 'applicable', il.applicable, 'set_at', il.set_at, 'set_by_name', case when il.set_by is null then null else proj_display_name(il.set_by) end)) from proj_trk_item_langs il where il.project_id = p_project_id), '[]'::jsonb),
    'line_ext', coalesce((select jsonb_agg(jsonb_build_object('line_id', x.line_id, 'language', x.language, 'verified_at', x.verified_at,
        'verified_by_name', case when x.verified_by is null then null else proj_display_name(x.verified_by) end, 'verified_note', x.verified_note,
        'verified_stale', x.verified_at is not null and exists (select 1 from proj_dp_lines ll join proj_task_output_versions ov on ov.task_id = ll.task_id
                          where ll.id = x.line_id and greatest(ov.attached_at, coalesce(ov.decided_at, ov.attached_at)) > x.verified_at))) from proj_trk_line_ext x where x.project_id = p_project_id), '[]'::jsonb),
    'inputs', coalesce((select jsonb_agg(jsonb_build_object(
        'id', n.id, 'item_id', n.item_id, 'line_id', n.line_id, 'title', n.title, 'destination', n.destination, 'format', n.format, 'responsible_kind', n.responsible_kind,
        'responsible_org', n.responsible_org, 'follow_up_owner_id', n.follow_up_owner_id, 'follow_up_owner_name', case when n.follow_up_owner_id is null then null else proj_display_name(n.follow_up_owner_id) end,
        'deadline', n.deadline, 'status', n.status, 'received_version', n.received_version, 'received_at', n.received_at, 'outstanding_question', n.outstanding_question,
        'decided_at', n.decided_at, 'decision_note', n.decision_note, 'assigned_task_id', n.assigned_task_id, 'version', n.version,
        'received_file_id', case when n.received_file_id is not null and proj_file_usable(n.received_file_id, p_project_id) then n.received_file_id end,
        'received_file_hidden', n.received_file_id is not null and not proj_file_usable(n.received_file_id, p_project_id),
        'events', coalesce((select jsonb_agg(jsonb_build_object('id', ev.id, 'kind', ev.kind, 'body', ev.body, 'version_no', ev.version_no, 'task_id', ev.task_id, 'at', ev.created_at,
            'by_name', case when ev.created_by is null then null else proj_display_name(ev.created_by) end,
            'file_id', case when ev.file_id is not null and proj_file_usable(ev.file_id, p_project_id) then ev.file_id end,
            'file_hidden', ev.file_id is not null and not proj_file_usable(ev.file_id, p_project_id)) order by ev.created_at)
          from (select * from proj_trk_input_events e2 where e2.input_id = n.id order by e2.created_at desc limit 30) ev), '[]'::jsonb)) order by n.created_at)
      from (select * from proj_trk_inputs where project_id = p_project_id and removed_at is null order by created_at limit 500) n), '[]'::jsonb),
    'file_links', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'target_type', k.target_type, 'target_id', k.target_id, 'role', k.role, 'file_id', f.id,
        'label', coalesce(nullif(btrim(f.label), ''), f.original_name, 'Link'), 'mime_type', f.mime_type, 'kind', f.kind, 'size_bytes', f.size_bytes, 'linked_at', k.linked_at,
        'linked_by_name', case when k.linked_by is null then null else proj_display_name(k.linked_by) end))
      from (select * from proj_trk_file_links where project_id = p_project_id order by linked_at desc limit 1000) k
      join proj_files f on f.id = k.file_id and f.deleted_at is null and proj_file_plan_usable(f.id, p_project_id)), '[]'::jsonb)   -- R4: the plan's own rule (ordinary files and links exactly as before)
  ) into v_out;
  return v_out;
end;
$$;

revoke all on function proj_dp_link_file(uuid, text, uuid, uuid, text), proj_dp_os_extras(uuid) from public, anon, authenticated;
grant execute on function proj_dp_link_file(uuid, text, uuid, uuid, text), proj_dp_os_extras(uuid) to authenticated;


-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 4. Server-role privileges (forward correction, found by the local hosted-default-privileges rehearsal). A hosted Supabase project grants EXECUTE on every new function to service_role (and anon and
--    authenticated) by default; earlier migrations revoke from public, anon and authenticated only, so service_role could also run owner-only and app-only functions that were never meant for the server
--    key. This revokes service_role execute from exactly the functions that owner packs 41 and 47 list as NOT server-callable (the SAME list, so the packs and this file cannot disagree). It never touches
--    a function the server must call (the recorders, copy attempts and approval functions keep their explicit service_role grant from row 89), changes no table or row, and is a no-op where the role has
--    no such grant (a plain local database). Idempotent.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
do $$
declare s text;
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    foreach s in array array[
    'cloud_file_extension(text)', 'cloud_file_extension_allowed(text)', 'cloud_file_name_valid(text)',
    'file_protected_verification_state(uuid)', 'file_protected_verification_valid(uuid)', 'file_cloud_company_on(uuid)',
    'file_cloud_enabled(text,uuid)', 'file_cloud_protected_ok(text,uuid)', 'file_cloud_require(text,uuid,boolean)',
    'file_protected_verification_set(uuid,text,text,text,text,text,text)', 'file_protected_verification_clear(uuid)', 'proj_cloud_file_open(uuid)',
    'crm_cloud_file_open(uuid)', 'proj_file_usable(uuid,uuid)', 'crm_file_request_save(uuid,bigint,text,text,uuid)',
    'crm_file_is_handover_eligible(uuid)', 'crm_input_still_cleared(uuid,uuid)', 'crm_file_clear_for_project(uuid,boolean)',
    'crm_handover_select_input(uuid,uuid,boolean,text,uuid)', 'proj_handover_inputs(uuid,boolean)', 'proj_handover_input_access(uuid,boolean)',
    'proj_pilot_submission_claim(uuid,text,uuid,text,text,text,text)', 'proj_pilot_submit_task_output(uuid,uuid,integer,text,text,integer,uuid,text)', 'proj_pilot_approval_guard()',
    'proj_protected_copy_get(uuid)', 'proj_cloud_submit_check(uuid,uuid)', 'proj_pilot_submission_claim_meta(uuid,text,uuid,text,text,text,text,bigint,text)',
    'proj_pilot_submit_task_output_meta(uuid,uuid,integer,text,text,integer,uuid,boolean)', 'proj_cloud_actor_submission(uuid,uuid)', 'cloud_same_content(text,text,text,bigint,text,text,text,bigint)',
    'proj_task_latest_output(uuid)', 'proj_output_versions_summary(uuid[])', 'proj_copy_attempt_state(uuid)',
    'crm_file_cloud_states(uuid)', 'crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)', 'proj_file_plan_usable(uuid,uuid)',
    'proj_plan_file_choices(uuid)', 'proj_dp_link_file(uuid,text,uuid,uuid,text)', 'proj_dp_os_extras(uuid)'
    ] loop
      if to_regprocedure('public.' || s) is not null then execute format('revoke all on function public.%s from service_role', s); end if;
    end loop;
  end if;
end $$;
-- ===== END MIGRATION 20270126000300_microsoft_file_management_followup.sql =====

-- ===== FINAL CHECK inside the same transaction: owner pack 41's checks, verbatim; ANY row that does not start with 'ok' aborts the transaction (nothing is committed) =====
do $check$
declare bad text; n int;
begin
  select count(*), string_agg(check_name || ' => ' || result, E'\n' order by check_name) into n, bad
  from (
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
            when (select count(*) from proj_trk_file_links l join proj_files f on f.id = l.file_id where f.kind = 'cloud' and f.project_id is distinct from l.project_id) = 0 then 'ok (0)' else 'VIOLATION' end
  ) q
  where result not like 'ok%';
  if n > 0 then
    raise exception 'B install ABORTED, nothing is installed: % verification row(s) are not ok:%', n, E'\n' || bad;
  end if;
  -- the effective execute right of the server role is part of pack 41 (it checks anon, authenticated and service_role for every listed function); this makes sure that check really ran
  if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('proj_dp_os_extras','crm_cloud_observe','proj_plan_file_choices')) <> 3 then
    raise exception 'B install ABORTED, nothing is installed: the row 91 functions are not all present.';
  end if;
end
$check$;
commit;
-- Runs only if the COMMIT above succeeded (an error before it ends the script with nothing installed):
select 'B install: committed (guard, row 89, row 91 and every pack 41 check passed in one transaction)' as result;
