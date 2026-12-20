-- ROLLBACK for migrations 20270124000600, ...0500, ...0400 and ...0300 (CHANGES THE DATABASE; the owner runs it only to undo the pilot). One transaction. It REFUSES to run while any
-- selection, clearance, workspace or protected-copy record exists, so no evidence is lost silently. Nothing outside the pilot's own objects is touched.
begin;
do $$ begin
  if exists (select 1 from crm_handover_inputs) or exists (select 1 from crm_file_clearances) or exists (select 1 from file_workspaces)
     or exists (select 1 from proj_output_pilot_submissions) or exists (select 1 from proj_pilot_submission_claims) or exists (select 1 from crm_file_requests) or exists (select 1 from crm_file_cloud_items) or exists (select 1 from crm_file_cloud_claims) then
    raise exception 'Pilot records exist. Export and review them first; this script does not delete evidence.';
  end if;
end $$;
drop function if exists crm_file_request_save(uuid, text, text, text, text, uuid, uuid), crm_file_request_save(uuid, bigint, text, text, uuid), crm_file_request_set_owner(uuid, uuid), crm_file_request_add(uuid, text, text, uuid), crm_file_request_remove(uuid), crm_file_request_remove(uuid, bigint), crm_file_attach_cloud(uuid, uuid, uuid, text, text, uuid, text, bigint, uuid), crm_file_cloud_claim(uuid, uuid, uuid, text, text), crm_file_cloud_note_path(uuid, uuid, text, text, uuid, text), crm_file_cloud_release(uuid, uuid, text, text, uuid), crm_file_cloud_states(uuid);
drop table if exists crm_file_cloud_claims, crm_file_cloud_items, crm_file_requests;
drop function if exists crm_file_request_label_key(text);
drop trigger if exists proj_pilot_approval_guard on proj_task_output_versions;
drop function if exists proj_pilot_approval_guard(), proj_pilot_evidence_state(uuid), proj_protected_copy_get(uuid), proj_protected_copy_mark(uuid, text),
  proj_protected_copy_attest(uuid, text, text, text, text, text, bigint), proj_pilot_submission_begin(uuid, uuid, uuid), proj_pilot_submit_task_output(uuid, uuid, integer, text, text, integer, uuid, text), proj_pilot_submission_claim(uuid, text, uuid, text, text, text, text), proj_pilot_submission_release(uuid, text), proj_pilot_submit_check(uuid, uuid), proj_pilot_decide_approved(uuid, uuid, text, text, text), file_item_refs_list(uuid), file_item_ref_record(uuid, uuid, text, text, uuid, text, text, text, text, bigint, text), file_workspace_get(text, uuid), file_workspace_bind(uuid, text, uuid, text, text, text, text, text), file_canonical_path(text, uuid), file_act_as(uuid), file_folder_authority(text, uuid, uuid),
  file_scope_can(text, uuid, boolean), file_scope_company(text, uuid), file_integration_enabled(uuid), file_integration_switch(uuid);
drop table if exists proj_pilot_submission_claims, proj_output_approval_checks, proj_output_protected_copies, proj_output_pilot_submissions, file_item_refs, file_workspaces, file_integration_settings;
drop table if exists crm_handover_inputs, crm_file_clearances;
drop function if exists proj_project_handover_id(uuid), proj_sales_inputs_awaiting_review(), proj_handover_review_input(uuid, text), crm_handover_select_input(uuid, uuid, boolean, text, uuid), crm_handover_withdraw_input(uuid), proj_handover_inputs(uuid, boolean), proj_handover_input_access(uuid, boolean),
  proj_handover_receive_input(uuid, text), crm_handover_input_viewer(uuid, boolean), crm_handover_input_is_pm(uuid), crm_file_clear_for_project(uuid, boolean), crm_file_clearance_revoke(uuid),
  crm_input_still_cleared(uuid, uuid), crm_handover_offerable_files(uuid), crm_handover_input_successor(uuid), crm_handover_chain_tip(uuid), crm_file_is_handover_eligible(uuid), crm_file_is_commercial_original(uuid), crm_handover_can_act(uuid), crm_handover_can_read(uuid);
drop trigger if exists proj_files_reference_guard on proj_files;
drop trigger if exists proj_file_ref_lock_guard on proj_completions;
drop trigger if exists proj_file_ref_lock_guard on proj_task_output_versions;
drop trigger if exists proj_file_ref_lock_guard on proj_trk_file_links;
drop trigger if exists proj_file_ref_lock_guard on proj_trk_inputs;
drop trigger if exists proj_file_ref_lock_guard on proj_trk_input_events;
drop trigger if exists proj_file_ref_lock_guard on proj_dp_items;
drop function if exists proj_files_reference_guard(), proj_file_ref_lock_guard(), proj_file_references(uuid);
commit;
