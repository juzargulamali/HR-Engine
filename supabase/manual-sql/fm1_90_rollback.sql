-- OWNER-RUN. CHANGES THE DATABASE. GUARDED ROLLBACK of migration 20270126000400 (row 92: FM1 job folders AND FM2 file accountability; they are ONE migration and cannot be rolled back separately). Read this header first.
-- ORDER: row 92 is rolled back FIRST if rows 89, 91 or Session C's row 90 are also to be rolled back (they do not depend on it, but it depends on them); never roll back an earlier row while row 92 is installed.
-- IT REFUSES (changes nothing, with a message naming the reason) as soon as ANY of this exists: a row in any fm1_ or fm2_ table (settings, branches, containers, transitions, activation folders, items, transfer attempts, file checks,
-- approved audiences, access evidence, and the audit tables, which a single switch already writes to). THAT IS DELIBERATE. After the first container, move, item, transfer, evidence or audit row the way back is FORWARD RECOVERY:
-- run fm1_48 and fm2_48 (switch off), keep every table, fix with a NEW migration. Nothing is ever deleted to make this pack pass (audit rows are append-only evidence). This pack exists only for a CLEAN install: installed, verified, never switched on.
-- CONCURRENCY: the FIRST statement takes an ACCESS EXCLUSIVE lock on every row 92 table, BEFORE anything is counted, and the lock is held until the commit. A session that writes while this runs waits and then finds the tables gone
-- (or, if this pack refused, finds them unchanged); nothing can be inserted between the empty check and the drops. If another session holds a lock this pack waits for it (set a lock_timeout of your own if you prefer to give up).
-- WHAT IT DOES on a clean install: drops ONLY the objects row 92 created, by EXACT signature and WITHOUT CASCADE (the 89 fm1_/fm2_ functions, plus the one guarded review-flag function of row 103 if that local proposal was installed (row 103 changed no table; its three added answer fields vanish with the row 92 functions they were added to), the audit-freeze function and triggers, and the 13 tables). If anything outside row 92 depends on
-- one of them the drop fails and the whole transaction rolls back unchanged (a plain dependency refusal, never a silent cascade). An unrelated object that merely shares the fm1_/fm2_ prefix is left alone and reported. It touches no
-- function, table, row or grant of rows 82 to 91 (it cannot: row 92 restates none of them), no workspace, no file, no Microsoft item.
begin;
lock table public.fm1_settings, public.fm2_settings, public.fm1_branches, public.fm1_job_containers, public.fm1_transitions, public.fm1_activation_folders, public.fm1_audit, public.fm2_items, public.fm2_audit, public.fm1_transfer_attempts, public.fm2_file_checks, public.fm1_boundary_audiences, public.fm1_access_evidence in access exclusive mode;
do $$
declare v_n bigint; v_msg text := ''; t text;
begin
  if to_regclass('public.fm1_job_containers') is null then raise exception 'REFUSED: migration 20270126000400 is not installed, so there is nothing to roll back. Nothing changed.'; end if;
  foreach t in array array['fm1_settings', 'fm2_settings', 'fm1_branches', 'fm1_job_containers', 'fm1_transitions', 'fm1_activation_folders', 'fm1_audit', 'fm2_items', 'fm2_audit', 'fm1_transfer_attempts', 'fm2_file_checks', 'fm1_boundary_audiences', 'fm1_access_evidence'] loop
    if to_regclass('public.' || t) is null then raise exception 'REFUSED: % is missing, so this is not a complete row 92 install; investigate before rolling back. Nothing changed.', t; end if;
    execute format('select count(*) from public.%I', t) into v_n;
    if v_n > 0 then v_msg := v_msg || ' ' || t || ' holds ' || v_n || ' row(s).'; end if;
  end loop;
  if v_msg <> '' then raise exception 'REFUSED: rolling back would destroy records or evidence:%  Use forward recovery instead (fm1_48 and fm2_48 switch everything off and keep every record; fix with a new migration). Nothing changed.', v_msg; end if;
end $$;
do $$
declare v_sig text; v_list text := ''; v_sigs text[] := array[
    'public.fm1_access_evidence_record(uuid,uuid,jsonb)', 'public.fm1_access_gaps(fm1_job_containers,jsonb,timestamp with time zone,jsonb)', 'public.fm1_access_roles(fm1_job_containers,text,boolean)',
    'public.fm1_access_snapshot(fm1_job_containers,jsonb)', 'public.fm1_activation_folder_record(uuid,uuid,uuid,text,text,jsonb)', 'public.fm1_activation_folders_list(uuid)',
    'public.fm1_actor_can(fm1_job_containers,boolean)', 'public.fm1_audit_write(uuid,uuid,uuid,text,uuid,jsonb,jsonb,text)', 'public.fm1_boundary_attest(uuid,text,text)',
    'public.fm1_boundary_audience_set(uuid,text,text,text)', 'public.fm1_boundary_clear(uuid)', 'public.fm1_boundary_valid(uuid)', 'public.fm1_branch_name(text)',
    'public.fm1_branch_record(uuid,uuid,text,text,text,text,text)', 'public.fm1_company_on(uuid)', 'public.fm1_config_ok(uuid,text,text,text)', 'public.fm1_container_begin(uuid,uuid,integer,text)',
    'public.fm1_container_confirm(uuid,uuid,text,text,text,text,text,text)', 'public.fm1_container_flag(uuid,uuid,text)', 'public.fm1_container_flag_observed(uuid,uuid,text,integer,text,text,text)', 'public.fm1_container_get(uuid)', 'public.fm1_container_link_project(uuid,uuid)',
    'public.fm1_container_mark_attempt(uuid,uuid,text)', 'public.fm1_container_reconcile(uuid,uuid,jsonb,jsonb)', 'public.fm1_container_state(uuid)', 'public.fm1_container_view(text,uuid)',
    'public.fm1_direct_open_check(uuid,text)', 'public.fm1_evidence_ttl()', 'public.fm1_flags()', 'public.fm1_gap_text(jsonb)', 'public.fm1_link_json(fm1_job_containers)', 'public.fm1_moves_on(uuid)',
    'public.fm1_open_file_work(uuid)', 'public.fm1_open_work(fm1_job_containers)', 'public.fm1_open_work_total(fm1_job_containers)', 'public.fm1_pilot_ok(fm1_job_containers)',
    'public.fm1_require_pilot(fm1_job_containers)', 'public.fm1_risk_text(text)', 'public.fm1_safe_name_ok(text)', 'public.fm1_settings_set(uuid,boolean,boolean)', 'public.fm1_transfer_cancel(uuid,uuid,text)',
    'public.fm1_transfer_close(uuid,uuid,text,text)', 'public.fm1_transfer_finish(uuid,uuid)', 'public.fm1_transfer_track(uuid,uuid,timestamp with time zone)', 'public.fm1_transfer_start(uuid,text,uuid,text,text,text,timestamp with time zone)',
    'public.fm1_transition_apply(fm1_job_containers,fm1_transitions,uuid,jsonb)', 'public.fm1_transition_begin(uuid,uuid,text,text)', 'public.fm1_transition_cancel(uuid,uuid,text)',
    'public.fm1_transition_checks(fm1_job_containers,text)', 'public.fm1_transition_confirm(uuid,uuid,jsonb)', 'public.fm1_transition_finish(uuid,uuid,jsonb)', 'public.fm1_transition_get(uuid)',
    'public.fm1_transition_plan(uuid,uuid,text)', 'public.fm1_transition_reconcile(uuid,uuid,jsonb,boolean)', 'public.fm1_workspace_bind(uuid,uuid,text,text,text)',
    'public.fm2_audit_write(fm2_items,text,uuid,jsonb,jsonb,text)', 'public.fm2_can_manage(text,uuid)', 'public.fm2_can_read(text,uuid)', 'public.fm2_company_on(uuid)', 'public.fm2_company_zone(uuid)',
    'public.fm2_completion_gate(uuid)', 'public.fm2_delivery_view(uuid)', 'public.fm2_effective_owner(fm2_items)', 'public.fm2_enquiry_seed(uuid,jsonb)', 'public.fm2_gate_evidence_fp(uuid)', 'public.fm2_exception_decide(uuid,boolean,text)',
    'public.fm2_exception_effect(text,date)', 'public.fm2_exception_explain(text)', 'public.fm2_exception_request(uuid,text,text,bigint,date)', 'public.fm2_file_check_record(uuid,uuid,text)', 'public.fm2_file_check_record_scope(uuid,text,uuid,text,timestamp with time zone)',
    'public.fm2_file_health(text,uuid,uuid,uuid)', 'public.fm2_flags()', 'public.fm2_item_assign(uuid,uuid,date,text,text,bigint)', 'public.fm2_item_attach_file(uuid,uuid,bigint)', 'public.fm2_item_folder(fm2_items)',
    'public.fm2_item_json(fm2_items,timestamp with time zone)', 'public.fm2_item_seed(text,uuid,jsonb)', 'public.fm2_item_set_status(uuid,text,text,bigint)', 'public.fm2_items_list(text,uuid,integer,integer)',
    'public.fm2_local_day(uuid,timestamp with time zone)', 'public.fm2_marketing_handoff_open(uuid,uuid[],uuid)', 'public.fm2_my_items(integer,integer,text,uuid)', 'public.fm2_project_file_ok(uuid,uuid)',
    'public.fm2_require_scope(uuid,text,uuid)', 'public.fm2_review_revision_notice(uuid)', 'public.fm2_review_revision_notices(uuid)', 'public.fm2_scope_on(uuid,text,uuid)', 'public.fm2_settings_set(uuid,boolean)',
    'public.fm2_user_eligible(text,uuid,uuid)'];
begin
  foreach v_sig in array v_sigs loop
    if to_regprocedure(v_sig) is not null then v_list := v_list || case when v_list = '' then '' else ', ' end || to_regprocedure(v_sig)::text; end if;
  end loop;
  if v_list <> '' then execute 'drop function ' || v_list; end if;                 -- no CASCADE: a foreign dependency makes this fail and the transaction roll back
end $$;
drop table public.fm1_access_evidence, public.fm1_boundary_audiences, public.fm2_file_checks, public.fm1_transfer_attempts, public.fm2_audit, public.fm2_items, public.fm2_settings, public.fm1_audit, public.fm1_activation_folders, public.fm1_transitions, public.fm1_job_containers, public.fm1_branches, public.fm1_settings;
drop function if exists public.fm_audit_frozen();
select (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'v', 'm') and (relname like 'fm1\_%' or relname like 'fm2\_%')) as "fm1_/fm2_ tables left (must be 0)",
       (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'fm1\_%' or proname like 'fm2\_%')) as "fm1_/fm2_ functions left (0 unless an unrelated object shares the prefix; it was left alone)";
commit;
