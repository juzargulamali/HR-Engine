-- OWNER-RUN. CHANGES THE DATABASE. GUARDED ROLLBACK of migration 20270126000100 (Microsoft file management). Read this whole header first.
--
-- ORDER AND LIMITS (Round 5c): row 91 (20270126000300) is always installed together with row 89 (pack 51 does both in one transaction on a clean database); this pack refuses while row 91 is installed, so run pack 96 first.
-- PACK 96 DOES NOT RESTORE the stricter service_role grants that row 91 section 4 removed (and a committed row 89 alone is insufficient for that reason). PACK 43'S AUDIT BLOCKS THIS PACK PERMANENTLY, EVEN AFTER PACK 44. Any rollback trial
-- of this pack (refusal, clean rollback, reinstall) is DISPOSABLE-ONLY: never rehearse it on a shared or hosted database.
-- WHAT IT DOES: restores the exact function bodies that were installed before (extracted from migrations 20270107000100 .. 20270124000700, last definition of each), drops everything that migration added
-- (tables file_cloud_audit and proj_output_copy_attempts, the new columns, constraints, triggers, indexes and functions) and puts back the old file-kind check and the old NOT NULL rules. It does NOT touch the restricted pilot:
-- the Microsoft switch, approved roots, enrolled people and records, workspaces, the pilot audit and every Supabase file stay exactly as they are.
-- IT REFUSES (changes nothing, with a message naming the reason) while any of this exists, because dropping it would destroy evidence or make an existing row unreadable: a Microsoft file reference (cloud kind),
-- a Sales clearance of a Microsoft file, a metadata-evidence row (submission, claim, protected copy, approval check), a copy attempt, a recorded Protected verification, a file_cloud_audit row, or a company with cloud_files_enabled ON.
-- To get to a state where it can run: turn cloud files OFF (pack 47) or use the emergency switch-off (pack 48); then it still refuses while evidence rows exist. THAT IS DELIBERATE: with Microsoft files in use, the way back is
-- FORWARD RECOVERY (keep the migration, switch Microsoft file management off, fix forward with a new migration), not removal. After this pack has run on a clean install, the way to bring the feature back is to apply
-- 20270126000100 again (it is idempotent), after which the verify pack (41) must be all ok.
-- WHY IT REFUSES AFTER PACK 43: recording a Protected verification (pack 43) writes a permanent, append-only file_cloud_audit row, and so does every cloud switch and every clearing (pack 44, 47). This pack refuses while ANY such
-- row exists, so it cannot run after pack 43 even once the verification is cleared (pack 44) and cloud files are OFF. Never delete audit rows to get past this: that destroys evidence. The recovery is FORWARD: pack 48
-- (emergency switch-off) or 47 stops all use, every record stays, and a fix is a new migration. This pack is for a CLEAN install only (nothing switched, verified or recorded yet).
-- DEPENDENCY: the follow-up migration 20270126000300 (row 91) depends on this one. If it is installed this pack REFUSES until pack 96 (the follow-up rollback) has run; the refusals below are unchanged.
-- ORDER OF USE: nothing is changed unless the guard passes; the guard and every change below run in ONE transaction. Run the whole file in one go.
begin;
do $$
declare v_n bigint; v_msg text := '';
begin
  if to_regclass('public.file_cloud_audit') is null then raise exception 'REFUSED: migration 20270126000100 is not installed, so there is nothing to roll back. Nothing changed.'; end if;
  if to_regprocedure('public.proj_file_plan_usable(uuid,uuid)') is not null or to_regprocedure('public.proj_plan_file_choices(uuid)') is not null or to_regprocedure('public.crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)') is not null then v_msg := v_msg || ' The follow-up migration 20270126000300 (install-order row 91) is installed (or only partly present: one of its three own functions exists) and depends on this migration: run pack 96 (its guarded rollback) first.'; end if;
  -- COMBINED INTEGRATION (local candidate): row 92 (FM1 job folders and FM2 file accountability) depends on this migration. Any fm1_ / fm2_ table or function, whole or partial, blocks this pack: run fm1_90 first (clean install only), otherwise forward recovery.
  select (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname ~ '^fm[12]_') + (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^fm[12]_') into v_n;
  if v_n > 0 then v_msg := v_msg || ' The row 92 migration 20270126000400 (job folders and file accountability) is installed or only partly present (' || v_n || ' fm1_/fm2_ objects) and depends on this migration: run fm1_90_rollback.sql first (clean installs only; it refuses after first use, then use forward recovery).'; end if;
  select count(*) into v_n from public.proj_files where kind = 'cloud'; if v_n > 0 then v_msg := v_msg || ' Project cloud file references exist (' || v_n || ').'; end if;
  select count(*) into v_n from public.crm_files where kind = 'cloud'; if v_n > 0 then v_msg := v_msg || ' Sales cloud file references exist (' || v_n || ').'; end if;
  select count(*) into v_n from public.crm_file_clearances where cloud_item_id is not null; if v_n > 0 then v_msg := v_msg || ' Sales clearances of Microsoft files exist (' || v_n || ').'; end if;
  select count(*) into v_n from public.proj_output_pilot_submissions where evidence_kind = 'metadata'; if v_n > 0 then v_msg := v_msg || ' Metadata submissions exist (' || v_n || ').'; end if;
  select count(*) into v_n from public.proj_pilot_submission_claims where evidence_kind = 'metadata'; if v_n > 0 then v_msg := v_msg || ' Metadata claims exist (' || v_n || ').'; end if;
  select count(*) into v_n from public.proj_output_protected_copies where evidence_kind = 'metadata'; if v_n > 0 then v_msg := v_msg || ' Metadata protected copies exist (' || v_n || ').'; end if;
  select count(*) into v_n from public.proj_output_approval_checks where evidence_kind = 'metadata'; if v_n > 0 then v_msg := v_msg || ' Metadata approval checks exist (' || v_n || ').'; end if;
  select count(*) into v_n from public.proj_output_copy_attempts; if v_n > 0 then v_msg := v_msg || ' Copy attempts exist (' || v_n || ').'; end if;
  select count(*) into v_n from public.file_integration_settings where protected_verified_at is not null; if v_n > 0 then v_msg := v_msg || ' A Protected verification is recorded (clear it with pack 44).'; end if;
  select count(*) into v_n from public.file_cloud_audit; if v_n > 0 then v_msg := v_msg || ' Cloud audit rows exist (' || v_n || ').'; end if;
  select count(*) into v_n from public.file_integration_settings where cloud_files_enabled; if v_n > 0 then v_msg := v_msg || ' Cloud files are switched ON (pack 47 or 48 first).'; end if;
  if v_msg <> '' then raise exception 'REFUSED: rolling back would destroy or strand data:%  Use forward recovery instead (see the header). Nothing changed.', v_msg; end if;
end $$;

-- ---- 1. triggers (they reference the new functions and columns) ----
drop trigger if exists file_cloud_audit_frozen on public.file_cloud_audit;
drop trigger if exists file_settings_verification_guard on public.file_integration_settings;
drop trigger if exists file_settings_cloud_audit on public.file_integration_settings;
drop trigger if exists cloud_file_row_guard on public.proj_files;
drop trigger if exists cloud_file_row_guard on public.crm_files;
drop trigger if exists crm_cloud_not_commercial_guard on public.crm_proposals;
drop trigger if exists crm_cloud_not_commercial_guard on public.crm_quotation_lines;
drop trigger if exists proj_output_cloud_guard on public.proj_task_output_versions;

-- ---- 2. old function bodies (exact text of the last installed definition; signatures, owners and grants are unchanged) ----
-- proj_file_usable: from 20270106000100_proj_phase2_deliverables_site.sql
create or replace function proj_file_usable(p_file_id uuid, p_project_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from proj_files f where f.id = p_file_id and f.project_id = p_project_id and f.deleted_at is null
                   and ((not f.restricted and proj_can_view_details(f.project_id)) or (f.restricted and proj_can_manage(f.project_id))));
$$;

-- crm_file_request_save: from 20270124000600_enquiry_file_requests.sql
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
  -- A purchase order is a commercial original. A file that was added as the client brief (the only purpose a project hand-over accepts) can never also be held as the purchase order:
  -- the row's kind and the file's own classification must agree, however the file reached the enquiry (upload, existing file, a Microsoft revision reused for another row).
  if r.kind = 'purchase_order' and p_file_id is not null and exists (select 1 from crm_files f where f.id = p_file_id and f.purpose = 'brief') then
    raise exception 'This file was added as a client brief or technical document, so it cannot also be the purchase order. Add the purchase order as its own file' using errcode = '23514';
  end if;
  update crm_file_requests set state = p_state, next_action = nullif(btrim(p_next_action), ''), file_id = p_file_id, updated_by = auth.uid(), updated_at = now(), revision = revision + 1 where id = r.id;
  return r.id;
end;
$$;

-- crm_file_is_handover_eligible: from 20270124000400_handover_inputs.sql
create or replace function crm_file_is_handover_eligible(p_file_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from crm_files f where f.id = p_file_id and f.kind = 'file' and f.deleted_at is null and f.purpose = 'brief'
                   and f.mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp'))
     and not crm_file_is_commercial_original(p_file_id);
$$;

-- crm_input_still_cleared: from 20270124000400_handover_inputs.sql
create or replace function crm_input_still_cleared(p_file_id uuid, p_clearance_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from crm_file_clearances c join crm_files f on f.id = c.file_id
    where c.id = p_clearance_id and c.file_id = p_file_id and c.revoked_at is null
      and f.deleted_at is null and f.kind = 'file' and f.storage_path = c.storage_path and f.size_bytes = c.size_bytes and f.mime_type = c.mime_type
      and crm_file_is_handover_eligible(f.id));
$$;

-- crm_file_clear_for_project: from 20270124000400_handover_inputs.sql
create or replace function crm_file_clear_for_project(p_file_id uuid, p_audience_confirmed boolean)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare f crm_files; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into f from crm_files where id = p_file_id and deleted_at is null for share;
  if not found then raise exception 'File not found' using errcode = 'P0002'; end if;
  if not crm_handover_can_act(f.opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can clear a file for the project' using errcode = '42501'; end if;
  if not coalesce(p_audience_confirmed, false) then raise exception 'Confirm that everyone assigned to the project may see this file' using errcode = '23514'; end if;
  if f.kind <> 'file' then raise exception 'Only an uploaded file can be handed over, not a link' using errcode = '23514'; end if;
  if not crm_file_is_handover_eligible(f.id) then
    raise exception 'Only a file classified as the client brief or a technical document, never a priced, proposal-linked or authorising original and never an unclassified file, can be handed over. Upload a separately prepared technical copy and classify it as a brief' using errcode = '23514';
  end if;
  select id into v_id from crm_file_clearances where file_id = f.id and revoked_at is null;
  if v_id is not null then return v_id; end if;
  insert into crm_file_clearances (file_id, opportunity_id, company_id, storage_path, size_bytes, mime_type, cleared_by, audience_confirmed)
  values (f.id, f.opportunity_id, f.company_id, f.storage_path, f.size_bytes, f.mime_type, auth.uid(), true) returning id into v_id;
  return v_id;
end;
$$;

-- crm_handover_select_input: from 20270124000400_handover_inputs.sql
create or replace function crm_handover_select_input(p_handover_id uuid, p_file_id uuid, p_audience_confirmed boolean, p_language text default 'both', p_replaces uuid default null)
returns uuid
language plpgsql security definer
set search_path = public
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
  if f.kind <> 'file' then raise exception 'Only an uploaded file can be handed over, not a link' using errcode = '23514'; end if;
  select id into v_clear from crm_file_clearances where file_id = f.id and revoked_at is null;
  if v_clear is null or not crm_input_still_cleared(f.id, v_clear) then
    raise exception 'This file has not been cleared for the project. Clear a separately prepared technical copy first' using errcode = '23514';
  end if;
  select id into v_id from crm_handover_inputs where handover_id = h.id and file_id = f.id and withdrawn_at is null;
  if v_id is not null then return v_id; end if;                       -- repeated click or retry: the same choice
  v_after := h.status = 'accepted';
  if p_replaces is not null then p_replaces := crm_handover_chain_tip(p_replaces); end if;   -- a stale target joins the end of its chain: never a second current version
  insert into crm_handover_inputs (handover_id, opportunity_id, company_id, file_id, clearance_id, selected_by, audience_confirmed, language, supersedes_input_id, after_acceptance)
  values (h.id, h.crm_opportunity_id, h.company_id, f.id, v_clear, auth.uid(), true, p_language, p_replaces, v_after) returning id into v_id;
  return v_id;
end;
$$;

-- proj_handover_inputs: from 20270124000400_handover_inputs.sql
create or replace function proj_handover_inputs(p_handover_id uuid, p_as_project boolean default false)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare role_ text := crm_handover_input_viewer(p_handover_id, p_as_project);
begin
  if role_ is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'file_id', i.file_id,
      -- what the project audience may know about a record that is no longer available: nothing about the file (no name, label, type or size)
      'label', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then coalesce(f.label, f.original_name) else null end,
      'name', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.original_name else null end,
      'mime_type', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.mime_type else null end,
      'size_bytes', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.size_bytes else null end,
      'language', i.language, 'selected_at', i.selected_at, 'received_at', i.received_at, 'replaces', i.supersedes_input_id,
      -- replaced only by a replacement that is valid NOW: reviewed (or part of the handover), not withdrawn and still cleared. Otherwise the accepted file stays current.
      'replaced_by', crm_handover_input_successor(i.id),
      'review_state', case when i.after_acceptance and i.reviewed_at is null then 'awaiting_review' when i.after_acceptance then 'reviewed' else 'with_handover' end,
      'reviewed_at', i.reviewed_at,
      'state', case when i.withdrawn_at is not null then 'withdrawn' when not crm_input_still_cleared(i.file_id, i.clearance_id) then 'unavailable' else 'available' end)
      order by i.selected_at, i.id)
    from crm_handover_inputs i join crm_files f on f.id = i.file_id
    where i.handover_id = p_handover_id and (i.withdrawn_at is null or role_ = 'sales')
      and (role_ <> 'member' or not i.after_acceptance or i.reviewed_at is not null)      -- a project member sees a later change only once the PM has reviewed it
  ), '[]'::jsonb);
end;
$$;

-- proj_handover_input_access: from 20270124000400_handover_inputs.sql
create or replace function proj_handover_input_access(p_input_id uuid, p_as_project boolean default false)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare i crm_handover_inputs; f crm_files; role_ text;
begin
  select * into i from crm_handover_inputs where id = p_input_id;
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
  role_ := crm_handover_input_viewer(i.handover_id, p_as_project);
  if role_ is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  if i.withdrawn_at is not null then raise exception 'This input was withdrawn' using errcode = '23514'; end if;
  if role_ = 'member' and i.after_acceptance and i.reviewed_at is null then raise exception 'This change is waiting for the project manager to review it' using errcode = '42501'; end if;
  select * into f from crm_files where id = i.file_id;
  if f.storage_path is null or not crm_input_still_cleared(i.file_id, i.clearance_id) then raise exception 'This file is no longer available to the project' using errcode = '23514'; end if;
  return jsonb_build_object('storage_path', f.storage_path, 'name', f.original_name);
end;
$$;

-- proj_pilot_submission_claim: from 20270124000500_file_integration_foundation.sql
create or replace function proj_pilot_submission_claim(p_task uuid, p_client_key text, p_workspace uuid, p_sha256 text, p_item text, p_version text, p_language text)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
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
  if c.source_sha256 <> p_sha256 or c.source_item_id <> p_item or c.source_version_id <> p_version or c.language <> p_language then return jsonb_build_object('state', 'mismatch'); end if;
  if c.state = 'done' then return jsonb_build_object('state', 'done', 'version_id', c.version_id); end if;
  if n = 1 then return jsonb_build_object('state', 'claimed'); end if;                -- inserted by THIS call
  if c.claimed_at < now() - interval '5 minutes' then
    update proj_pilot_submission_claims set claimed_by = auth.uid(), claimed_at = now() where task_id = p_task and client_key = p_client_key;
    return jsonb_build_object('state', 'claimed');                                          -- an abandoned claim is taken over
  end if;
  return jsonb_build_object('state', 'busy');
end;
$$;

-- proj_pilot_submit_task_output: from 20270124000500_file_integration_foundation.sql
create or replace function proj_pilot_submit_task_output(p_task uuid, p_file uuid, p_item_count integer, p_note text, p_client_key text, p_expected_current integer, p_workspace uuid, p_sha256 text)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare w file_workspaces; r jsonb; v_id uuid; c proj_pilot_submission_claims;
begin
  w := proj_pilot_submit_check(p_task, p_workspace);
  select * into c from proj_pilot_submission_claims where task_id = p_task and client_key = p_client_key for update;
  if not found or c.source_sha256 is distinct from p_sha256 then raise exception 'This submission was not started here' using errcode = '23514'; end if;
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

-- proj_pilot_decide_approved: from 20270124000500_file_integration_foundation.sql
create or replace function proj_pilot_decide_approved(p_actor uuid, p_version uuid, p_protected_version text, p_sha256 text, p_note text)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare c proj_output_protected_copies; r jsonb; v proj_task_output_versions;
begin
  perform file_act_as(p_actor);
  select * into v from proj_task_output_versions where id = p_version for update;
  if not found then raise exception 'Version not found' using errcode = 'P0002'; end if;
  select * into c from proj_output_protected_copies where version_id = p_version for share;
  if not found or c.state <> 'verified' then raise exception 'The protected copy is not verified' using errcode = '23514'; end if;
  if c.protected_version_id <> p_protected_version or c.sha256 <> lower(p_sha256) then raise exception 'The fresh check does not match the recorded copy' using errcode = '23514'; end if;
  insert into proj_output_approval_checks (version_id, checked_by, protected_version_id, sha256) values (p_version, p_actor, p_protected_version, lower(p_sha256));
  r := proj_decide_task_output(p_version, 'approved', p_note);
  delete from proj_output_approval_checks where version_id = p_version and consumed_at is null;
  return r;
end;
$$;

-- proj_pilot_approval_guard: from 20270124000700_microsoft_limited_pilot.sql
create or replace function proj_pilot_approval_guard()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare c proj_output_protected_copies; k proj_output_approval_checks; w file_workspaces;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' and exists (select 1 from proj_output_pilot_submissions s where s.version_id = new.id) then
    select * into c from proj_output_protected_copies where version_id = new.id for update;
    select * into w from file_workspaces fw where fw.id = (select ps.workspace_id from proj_output_pilot_submissions ps where ps.version_id = new.id);
    -- A protected submission is never decided as an ordinary one: with the switch off, the record or the deciding person outside the pilot, there is NO approval at all (a rejection is unaffected).
    if not file_integration_switch(w.company_id) or not file_pilot_allows(w.company_id, auth.uid(), w.scope_kind, w.scope_id) then
      raise exception 'The Microsoft file integration is switched off for this person or this record, so this submission cannot be approved now' using errcode = '23514';
    end if;
    if c.id is null or c.state is distinct from 'verified' then
      raise exception 'The exact submitted file is not verified (%). Approval is blocked until it is', coalesce(c.state, 'pending') using errcode = '23514';
    end if;
    select * into k from proj_output_approval_checks
      where version_id = new.id and checked_by = auth.uid() and consumed_at is null and checked_at > now() - interval '30 seconds' and sha256 = c.sha256 and protected_version_id = c.protected_version_id
      order by checked_at desc limit 1 for update;
    if not found then
      raise exception 'The exact submitted file was not freshly checked. Check it again, then approve' using errcode = '23514';
    end if;
    update proj_output_approval_checks set consumed_at = now() where id = k.id;
    delete from proj_output_approval_checks where version_id = new.id and consumed_at is null;      -- no other check for this version stays usable
  end if;
  return new;
end;
$$;

-- proj_protected_copy_get: from 20270124000700_microsoft_limited_pilot.sql
create or replace function proj_protected_copy_get(p_version uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v proj_task_output_versions; c proj_output_protected_copies; w file_workspaces;
begin
  select * into v from proj_task_output_versions where id = p_version;
  if not found or auth.uid() is null or not proj_can_view_details(v.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not file_pilot_enabled('project', v.project_id) then return null; end if;               -- identifiers of the cloud copy are shown only inside the pilot (the STATUS stays readable: proj_pilot_evidence_state)
  select * into c from proj_output_protected_copies where version_id = v.id;
  if not found then return null; end if;
  select * into w from file_workspaces where id = c.workspace_id;
  return jsonb_build_object('version_id', v.id, 'project_id', v.project_id, 'state', c.state, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref, 'drive_ref', w.drive_ref, 'protected_item_id', c.protected_item_id,
                            'protected_version_id', c.protected_version_id, 'sha256', c.sha256, 'size_bytes', c.size_bytes, 'verified_at', c.verified_at);
end;
$$;


-- ---- 4. new tables ----
drop table if exists public.proj_output_copy_attempts;
drop table if exists public.file_cloud_audit;

-- ---- 5. constraints, indexes and columns ----
drop index if exists public.uq_proj_files_cloud_live;
drop index if exists public.uq_crm_files_cloud_live;
drop index if exists public.uq_proj_protected_copy_meta_dest;
alter table public.file_integration_settings drop constraint if exists file_integration_protected_verification_shape;
alter table public.proj_files drop constraint if exists proj_files_cloud_shape;
alter table public.crm_files drop constraint if exists crm_files_cloud_shape;
alter table public.crm_file_clearances drop constraint if exists crm_file_clearances_shape;
alter table public.proj_output_pilot_submissions drop constraint if exists proj_output_pilot_submissions_evidence_shape;
alter table public.proj_output_protected_copies drop constraint if exists proj_output_protected_copies_evidence_shape;
alter table public.proj_output_approval_checks drop constraint if exists proj_output_approval_checks_evidence_shape;
alter table public.proj_pilot_submission_claims drop constraint if exists proj_pilot_submission_claims_evidence_shape;
alter table public.proj_files drop constraint if exists proj_files_kind_check;
alter table public.crm_files drop constraint if exists crm_files_kind_check;
alter table public.proj_files add constraint proj_files_kind_check check (kind in ('file', 'link'));
alter table public.crm_files add constraint crm_files_kind_check check (kind in ('file', 'link'));
alter table public.file_integration_settings drop column if exists cloud_files_enabled, drop column if exists protected_verified_at, drop column if exists protected_verified_by, drop column if exists protected_verified_note,
  drop column if exists protected_verified_tenant, drop column if exists protected_verified_site, drop column if exists protected_verified_library, drop column if exists protected_verified_root;
alter table public.proj_files drop column if exists cloud_ctag, drop column if exists cloud_workspace_id, drop column if exists cloud_item_id, drop column if exists cloud_revision, drop column if exists cloud_etag, drop column if exists cloud_origin;
alter table public.crm_files drop column if exists cloud_workspace_id, drop column if exists cloud_item_id, drop column if exists cloud_revision, drop column if exists cloud_etag, drop column if exists cloud_origin;
alter table public.crm_file_clearances drop column if exists cloud_workspace_id, drop column if exists cloud_item_id, drop column if exists cloud_revision;
alter table public.proj_output_pilot_submissions drop column if exists evidence_kind, drop column if exists source_etag, drop column if exists source_ctag, drop column if exists source_size, drop column if exists visibility_incomplete, drop column if exists visibility_basis_at, drop column if exists visibility_basis_by;
alter table public.proj_output_protected_copies drop column if exists evidence_kind, drop column if exists protected_etag, drop column if exists protected_ctag, drop column if exists source_etag, drop column if exists source_ctag, drop column if exists attempt_no, drop column if exists visibility_incomplete, drop column if exists visibility_basis_at, drop column if exists visibility_basis_by;
alter table public.proj_output_approval_checks drop column if exists evidence_kind, drop column if exists protected_item_id, drop column if exists protected_etag, drop column if exists protected_ctag, drop column if exists protected_size, drop column if exists visibility_incomplete, drop column if exists visibility_basis_at, drop column if exists visibility_basis_by;
alter table public.proj_pilot_submission_claims drop column if exists evidence_kind, drop column if exists source_etag, drop column if exists source_ctag, drop column if exists source_size;
alter table public.crm_file_clearances alter column storage_path set not null, alter column size_bytes set not null, alter column mime_type set not null;
alter table public.proj_output_protected_copies alter column sha256 set not null;
alter table public.proj_output_approval_checks alter column sha256 set not null;
alter table public.proj_pilot_submission_claims alter column source_sha256 set not null;


-- ---- 6. new functions (after the objects that used them) ----
drop function if exists public.cloud_file_extension(p_name text);
drop function if exists public.cloud_file_extension_allowed(p_name text);
drop function if exists public.cloud_file_name_valid(p_name text);
drop function if exists public.cloud_file_row_guard();
drop function if exists public.crm_cloud_file_open(p_file uuid);
drop function if exists public.crm_cloud_file_record(p_actor uuid, p_workspace uuid, p_item text, p_revision text, p_etag text, p_name text, p_size bigint, p_mime text, p_purpose text, p_origin text, p_label text);
drop function if exists public.crm_cloud_not_commercial_guard();
drop function if exists public.file_cloud_audit_frozen();
drop function if exists public.file_cloud_company_on(p_company uuid);
drop function if exists public.file_cloud_enabled(p_kind text, p_scope uuid);
drop function if exists public.file_cloud_protected_ok(p_kind text, p_scope uuid);
drop function if exists public.file_cloud_require(p_kind text, p_scope uuid, p_protected boolean);
drop function if exists public.file_protected_verification_clear(p_company uuid);
drop function if exists public.file_protected_verification_set(p_company uuid, p_tenant text, p_site text, p_library text, p_root text, p_by text, p_note text);
drop function if exists public.file_protected_verification_state(p_company uuid);
drop function if exists public.file_protected_verification_valid(p_company uuid);
drop function if exists public.file_settings_cloud_audit();
drop function if exists public.file_settings_verification_guard();
drop function if exists public.cloud_same_content(p_rev_a text, p_etag_a text, p_ctag_a text, p_size_a bigint, p_rev_b text, p_etag_b text, p_ctag_b text, p_size_b bigint);
drop function if exists public.proj_cloud_approval_precheck(p_actor uuid, p_version uuid, p_tenant text, p_site text, p_drive text, p_working_root text, p_protected_root text);
drop function if exists public.proj_copy_attempt_note_destination(p_actor uuid, p_version uuid, p_attempt integer, p_dest_item text);
drop function if exists public.proj_copy_attempt_resume(p_actor uuid, p_version uuid);
drop function if exists public.proj_output_versions_summary(p_versions uuid[]);
drop function if exists public.proj_task_latest_output(p_task uuid);
drop function if exists public.proj_cloud_actor_submission(p_actor uuid, p_version uuid);
drop function if exists public.proj_cloud_copy_register(p_actor uuid, p_version uuid, p_attempt integer, p_source_item text, p_source_revision text, p_source_etag text, p_source_ctag text, p_source_size bigint, p_dest_item text, p_dest_revision text, p_dest_etag text, p_dest_ctag text, p_dest_size bigint, p_dest_parent text, p_dest_created timestamptz, p_visibility_incomplete boolean);
drop function if exists public.proj_cloud_file_open(p_file uuid);
drop function if exists public.proj_cloud_file_record(p_actor uuid, p_workspace uuid, p_item text, p_revision text, p_etag text, p_name text, p_size bigint, p_mime text, p_origin text, p_label text, p_ctag text);
drop function if exists public.proj_cloud_submit_check(p_task uuid, p_workspace uuid);
drop function if exists public.proj_copy_attempt_mark(p_actor uuid, p_version uuid, p_attempt integer, p_state text);
drop function if exists public.proj_copy_attempt_note_folder(p_actor uuid, p_version uuid, p_attempt integer, p_folder_item text, p_parent_item text);
drop function if exists public.proj_copy_attempt_start(p_actor uuid, p_version uuid, p_dest_name text);
drop function if exists public.proj_copy_attempt_state(p_version uuid);
drop function if exists public.proj_output_cloud_guard();
drop function if exists public.proj_pilot_decide_approved_meta(p_actor uuid, p_version uuid, p_protected_item text, p_protected_revision text, p_etag text, p_ctag text, p_size bigint, p_note text, p_visibility_incomplete boolean);
drop function if exists public.proj_pilot_submission_claim_meta(p_task uuid, p_client_key text, p_workspace uuid, p_item text, p_revision text, p_etag text, p_ctag text, p_size bigint, p_language text);
drop function if exists public.proj_pilot_submit_task_output_meta(p_task uuid, p_file uuid, p_item_count integer, p_note text, p_client_key text, p_expected_current integer, p_workspace uuid, p_visibility_incomplete boolean);

select (to_regclass('public.file_cloud_audit') is null) as "cloud files removed", (select count(*) from public.file_pilot_participants) as "people kept", (select count(*) from public.file_pilot_scopes) as "records kept";
commit;
