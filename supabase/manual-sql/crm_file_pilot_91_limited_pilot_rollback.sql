-- ROLLBACK of migration 20270124000700 (microsoft limited pilot) ONLY (CHANGES THE DATABASE; the owner runs it only to undo the limited pilot). One transaction.
-- It REFUSES to run while (a) the Microsoft company switch is ON for any company, (b) any enrolment, audit or recovery record exists, or (c) an owner-approved working or Protected root is
-- recorded, so nothing is lost silently: switch off, export those rows and clear the approvals first (the read-only preservation pack lists the counts).
-- It restores the fourteen functions to the exact bodies installed by migrations ...0500 and ...0600 (so the company-wide switch behaves as it did before), drops only the objects 0700 added
-- (including the two additive columns it put on the settings table), and touches no workspace, submission, evidence, checklist or file row. The earlier rollback
-- (crm_file_pilot_90_rollback.sql) is a separate, later step.
begin;
do $$ begin
  if exists (select 1 from file_integration_settings where microsoft_enabled) then
    raise exception 'The Microsoft company switch is ON for at least one company. Switch it off first; this script does not do that.';
  end if;
  if exists (select 1 from file_pilot_participants) or exists (select 1 from file_pilot_scopes) or exists (select 1 from file_pilot_audit) or exists (select 1 from crm_file_orphan_objects) then
    raise exception 'Pilot enrolment, audit or recovery records exist. Export and review them first; this script does not delete them.';
  end if;
  if exists (select 1 from file_integration_settings where working_root_ref is not null or protected_root_ref is not null) then
    raise exception 'Owner-approved working or Protected roots are recorded. Export and clear them first; this script does not delete them.';
  end if;
end $$;

create or replace function file_folder_authority(p_kind text, p_scope uuid, p_task uuid default null)
returns text
language plpgsql stable security definer
set search_path = public
as $$
declare v_company uuid; t proj_tasks;
begin
  if auth.uid() is null then return null; end if;
  v_company := file_scope_company(p_kind, p_scope);
  if v_company is null or not file_integration_enabled(v_company) then return null; end if;
  if file_scope_can(p_kind, p_scope, true) then return 'provision'; end if;
  if p_kind = 'project' and p_task is not null then
    select * into t from proj_tasks where id = p_task and project_id = p_scope;
    if found and proj_task_actor_role(t) is not null then return 'task'; end if;
  end if;
  if file_scope_can(p_kind, p_scope, false) then return 'read'; end if;
  return null;
end;
$$;

create or replace function file_workspace_bind(p_actor uuid, p_kind text, p_scope uuid, p_tenant text, p_site text, p_drive text, p_root_item text, p_path_key text)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_company uuid := file_scope_company(p_kind, p_scope); w file_workspaces; v_id uuid;
begin
  perform file_act_as(p_actor);
  if v_company is null or not file_scope_can(p_kind, p_scope, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not file_integration_enabled(v_company) then raise exception 'The Microsoft file integration is switched off' using errcode = '23514'; end if;
  if not exists (select 1 from file_integration_settings s where s.company_id = v_company and s.tenant_ref = p_tenant and s.site_ref = p_site and s.library_ref = p_drive) then
    raise exception 'That site and library are not the configured ones' using errcode = '23514';
  end if;
  if p_path_key is distinct from file_canonical_path(p_kind, p_scope) then raise exception 'That folder is not the one for this record' using errcode = '23514'; end if;
  if p_root_item is null or length(btrim(p_root_item)) = 0 or length(p_root_item) > 200 then raise exception 'A folder identity is required' using errcode = '22023'; end if;
  insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by)
  values (v_company, p_kind, p_scope, p_tenant, p_site, p_drive, p_root_item, p_path_key, p_actor)
  on conflict (scope_kind, scope_id) do nothing returning id into v_id;
  if v_id is not null then return v_id; end if;
  select * into w from file_workspaces where scope_kind = p_kind and scope_id = p_scope;
  if w.tenant_ref = p_tenant and w.site_ref = p_site and w.drive_ref = p_drive and w.root_item_id = p_root_item then return w.id; end if;
  raise exception 'This % already has a workspace in another location' , p_kind using errcode = '23505';
end;
$$;

create or replace function file_item_ref_record(p_actor uuid, p_workspace uuid, p_item text, p_purpose text, p_task uuid, p_language text, p_name text, p_etag text, p_version text, p_size bigint, p_state text)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare w file_workspaces; v_id uuid; t proj_tasks;
begin
  select * into w from file_workspaces where id = p_workspace;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform file_act_as(p_actor);
  if not file_integration_enabled(w.company_id) then raise exception 'The Microsoft file integration is switched off' using errcode = '23514'; end if;
  if p_state is not null and p_state not in ('matched', 'missing', 'moved_out') then raise exception 'Unknown state' using errcode = '22023'; end if;
  if (w.scope_kind = 'enquiry' and p_purpose <> 'enquiry_file') or (w.scope_kind = 'project' and p_purpose not in ('project_input', 'working_file', 'submission_export')) then
    raise exception 'That kind of item does not belong in this workspace' using errcode = '23514';
  end if;
  if p_task is null then
    if p_language is not null then raise exception 'A language belongs to a task' using errcode = '23514'; end if;
    if p_purpose in ('working_file', 'submission_export') then raise exception 'A working file belongs to a task' using errcode = '23514'; end if;
    if not file_scope_can(w.scope_kind, w.scope_id, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  else
    if w.scope_kind <> 'project' then raise exception 'That task is not on this project' using errcode = '23514'; end if;
    select * into t from proj_tasks where id = p_task and project_id = w.scope_id;
    if not found then raise exception 'That task is not on this project' using errcode = '23514'; end if;
    if p_language is null or p_language not in ('en', 'ar') then raise exception 'A task folder has one language' using errcode = '23514'; end if;
    if not (file_scope_can('project', w.scope_id, true) or proj_task_actor_role(t) is not null) then raise exception 'Not allowed' using errcode = '42501'; end if;
  end if;
  insert into file_item_refs (workspace_id, drive_item_id, purpose, task_id, language, observed_name, observed_etag, observed_version, observed_size, state, recorded_by)
  values (w.id, p_item, p_purpose, p_task, p_language, p_name, p_etag, p_version, p_size, coalesce(p_state, 'matched'), p_actor)
  on conflict (workspace_id, drive_item_id) do update
    set observed_name = excluded.observed_name, observed_etag = excluded.observed_etag, observed_version = excluded.observed_version, observed_size = excluded.observed_size,
        observed_at = now(), state = excluded.state, recorded_by = excluded.recorded_by,
        task_id = coalesce(file_item_refs.task_id, excluded.task_id), language = coalesce(file_item_refs.language, excluded.language)
    where (file_item_refs.task_id is not distinct from excluded.task_id or file_item_refs.task_id is null)     -- an item of another task or language is never overwritten (it was moved: it is not re-bound)
      and (file_item_refs.language is not distinct from excluded.language or file_item_refs.language is null)
  returning id into v_id;
  if v_id is null then raise exception 'That item belongs to another task or language' using errcode = '23505'; end if;
  return v_id;
end;
$$;

create or replace function proj_pilot_submit_check(p_task uuid, p_workspace uuid)
returns file_workspaces
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare t proj_tasks; w file_workspaces;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into t from proj_tasks where id = p_task;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'project' and scope_id = t.project_id;
  if not found then raise exception 'That workspace does not belong to this project' using errcode = '23514'; end if;
  if not file_integration_enabled(w.company_id) then raise exception 'The Microsoft file integration is switched off' using errcode = '23514'; end if;
  if not (t.assignee_id = auth.uid() or exists (select 1 from proj_projects p where p.id = t.project_id and p.pm_user_id = auth.uid())) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return w;
end;
$$;

create or replace function proj_pilot_submission_begin(p_version uuid, p_workspace uuid, p_actor uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v proj_task_output_versions; t proj_tasks; w file_workspaces; ok boolean;
begin
  select * into v from proj_task_output_versions where id = p_version;
  if not found then raise exception 'Version not found' using errcode = 'P0002'; end if;
  select * into t from proj_tasks where id = v.task_id;
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'project' and scope_id = v.project_id;
  if not found then raise exception 'That workspace does not belong to this project' using errcode = '23514'; end if;
  select (t.assignee_id = p_actor or exists (select 1 from proj_projects p where p.id = v.project_id and p.pm_user_id = p_actor)) into ok;
  if not coalesce(ok, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if v.status <> 'awaiting' then raise exception 'This version has already been decided' using errcode = '23514'; end if;
  insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by) values (v.id, w.id, p_actor) on conflict (version_id) do nothing;
end;
$$;

create or replace function proj_protected_copy_attest(p_version uuid, p_source_item text, p_source_version text, p_protected_item text, p_protected_version text, p_sha256 text, p_size bigint)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare s proj_output_pilot_submissions; c proj_output_protected_copies; v proj_task_output_versions; f proj_files; v_id uuid;
begin
  select * into s from proj_output_pilot_submissions where version_id = p_version for update;
  if not found then raise exception 'No pilot submission for this version' using errcode = 'P0002'; end if;
  select * into v from proj_task_output_versions where id = p_version;
  -- the attested evidence must be the one the submission itself recorded: the same source item and revision, the same digest (calculated by the server from the bytes it stored), the
  -- stored review file's own size, and the task and workspace the version belongs to. A caller's values alone never establish this.
  if s.source_sha256 is null or s.source_item_id is null or s.source_version_id is null then raise exception 'This submission recorded no source digest, so it cannot carry evidence' using errcode = '23514'; end if;
  if lower(p_sha256) is distinct from s.source_sha256 then raise exception 'The evidence digest does not match the submitted file' using errcode = '23514'; end if;
  if p_source_item is distinct from s.source_item_id or p_source_version is distinct from s.source_version_id then raise exception 'The evidence is not for the file and revision that were submitted' using errcode = '23514'; end if;
  select * into f from proj_files where id = v.file_id and project_id = v.project_id and deleted_at is null;
  if not found or f.size_bytes is distinct from p_size then raise exception 'The evidence is not for the stored copy of this submission' using errcode = '23514'; end if;
  if p_protected_item is null or p_protected_item = p_source_item then raise exception 'The protected copy must be a different item from the source' using errcode = '23514'; end if;
  if not exists (select 1 from file_workspaces w where w.id = s.workspace_id and w.scope_kind = 'project' and w.scope_id = v.project_id) then raise exception 'That workspace does not belong to this project' using errcode = '23514'; end if;
  select * into c from proj_output_protected_copies where version_id = p_version;
  if found then
    if c.protected_item_id = p_protected_item and c.protected_version_id = p_protected_version and c.sha256 = lower(p_sha256) and c.source_item_id = p_source_item and c.source_version_id = p_source_version then return c.id; end if;
    raise exception 'This version already has a protected copy' using errcode = '23505';
  end if;
  insert into proj_output_protected_copies (version_id, workspace_id, source_item_id, source_version_id, protected_item_id, protected_version_id, sha256, size_bytes, recorded_by)
  values (p_version, s.workspace_id, p_source_item, p_source_version, p_protected_item, p_protected_version, lower(p_sha256), p_size, s.requested_by) returning id into v_id;
  return v_id;
end;
$$;

create or replace function proj_protected_copy_mark(p_version uuid, p_state text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if p_state not in ('changed', 'withdrawn') then raise exception 'Unknown state' using errcode = '22023'; end if;
  update proj_output_protected_copies set state = p_state, state_at = now() where version_id = p_version and state = 'verified';
end;
$$;

create or replace function proj_pilot_approval_guard()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare c proj_output_protected_copies; k proj_output_approval_checks;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' and exists (select 1 from proj_output_pilot_submissions s where s.version_id = new.id) then
    select * into c from proj_output_protected_copies where version_id = new.id for update;
    if not file_integration_switch((select s2.company_id from file_workspaces s2 where s2.id = (select ps.workspace_id from proj_output_pilot_submissions ps where ps.version_id = new.id))) then
      raise exception 'The Microsoft file integration is switched off, so this submission cannot be approved now' using errcode = '23514';
    end if;
    if not found or c.state <> 'verified' then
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

create or replace function file_workspace_get(p_kind text, p_scope uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare w file_workspaces;
begin
  if auth.uid() is null or not file_scope_can(p_kind, p_scope, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into w from file_workspaces where scope_kind = p_kind and scope_id = p_scope;
  if not found then return null; end if;
  return jsonb_build_object('id', w.id, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref, 'drive_ref', w.drive_ref, 'root_item_id', w.root_item_id, 'path_key', w.path_key, 'state', w.state);
end;
$$;

create or replace function file_item_refs_list(p_workspace uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare w file_workspaces;
begin
  select * into w from file_workspaces where id = p_workspace;
  if not found or auth.uid() is null or not file_scope_can(w.scope_kind, w.scope_id, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('drive_item_id', r.drive_item_id, 'name', r.observed_name, 'purpose', r.purpose, 'task_id', r.task_id, 'language', r.language, 'state', r.state,
                                                    'size', r.observed_size, 'observed_at', r.observed_at) order by r.observed_at, r.id)
                   from file_item_refs r where r.workspace_id = w.id), '[]'::jsonb);
end;
$$;

create or replace function proj_protected_copy_get(p_version uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v proj_task_output_versions; c proj_output_protected_copies; w file_workspaces;
begin
  select * into v from proj_task_output_versions where id = p_version;
  if not found or auth.uid() is null or not proj_can_view_details(v.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into c from proj_output_protected_copies where version_id = v.id;
  if not found then return null; end if;
  select * into w from file_workspaces where id = c.workspace_id;
  return jsonb_build_object('version_id', v.id, 'state', c.state, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref, 'drive_ref', w.drive_ref, 'protected_item_id', c.protected_item_id,
                            'protected_version_id', c.protected_version_id, 'sha256', c.sha256, 'size_bytes', c.size_bytes, 'verified_at', c.verified_at);
end;
$$;

create or replace function crm_file_cloud_claim(p_actor uuid, p_opportunity uuid, p_workspace uuid, p_item text, p_version text)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare o crm_opportunities; w file_workspaces; c crm_file_cloud_claims; n integer; live boolean; v_orphan uuid; v_tok uuid; v_stale text;
begin
  perform file_act_as(p_actor);
  select * into o from crm_opportunities where id = p_opportunity;
  if not found or not crm_handover_can_act(p_opportunity) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'enquiry' and scope_id = o.id;
  if not found then raise exception 'That folder does not belong to this enquiry' using errcode = '23514'; end if;
  if not file_integration_switch(w.company_id) then raise exception 'The Microsoft file integration is switched off' using errcode = '23514'; end if;
  insert into crm_file_cloud_claims (workspace_id, drive_item_id, version_id, claimed_by) values (w.id, p_item, p_version, p_actor) on conflict do nothing;
  get diagnostics n = row_count;
  select * into c from crm_file_cloud_claims where workspace_id = w.id and drive_item_id = p_item and version_id = p_version for update;
  if c.file_id is not null then
    select exists (select 1 from crm_files f where f.id = c.file_id and f.deleted_at is null) into live;
    if live then return jsonb_build_object('state', 'done', 'file_id', c.file_id, 'token', c.token); end if;
    delete from crm_file_cloud_items where file_id = c.file_id;                        -- the earlier copy was removed: this revision may be attached again
    update crm_file_cloud_claims set file_id = null, claimed_by = p_actor, claimed_at = now(), token = gen_random_uuid(), intent_path = null
      where workspace_id = w.id and drive_item_id = p_item and version_id = p_version returning token into v_tok;
    return jsonb_build_object('state', 'claimed', 'token', v_tok);
  end if;
  if n = 1 then return jsonb_build_object('state', 'claimed', 'token', c.token); end if;
  if c.claimed_at < now() - interval '5 minutes' then
    if c.intent_path is not null then
      -- Close the dead attempt's upload first (waits for it if it is registering right now): after this it can never register that path, whoever finishes the attach.
      update crm_upload_intents set status = 'rejected', reject_reason = 'superseded', finished_at = now() where final_path = c.intent_path and status in ('pending', 'validated');
      -- Its registered file (uploaded by the person whose attempt it was, on this enquiry, at the exact path noted under that claim) is reused by whoever completes the attach.
      select f.id into v_orphan from crm_files f where f.storage_path = c.intent_path and f.opportunity_id = o.id and f.kind = 'file' and f.deleted_at is null and f.uploaded_by = c.claimed_by;
      if v_orphan is null and not exists (select 1 from crm_files f where f.storage_path = c.intent_path) then v_stale := c.intent_path; end if;
    end if;
    update crm_file_cloud_claims set claimed_by = p_actor, claimed_at = now(), token = gen_random_uuid(), intent_path = null, file_id = v_orphan
      where workspace_id = w.id and drive_item_id = p_item and version_id = p_version returning token into v_tok;
    if v_orphan is not null then return jsonb_build_object('state', 'done', 'file_id', v_orphan, 'token', v_tok); end if;
    return jsonb_build_object('state', 'claimed', 'token', v_tok, 'stale_path', v_stale);
  end if;
  return jsonb_build_object('state', 'busy');
end;
$$;

create or replace function crm_file_cloud_release(p_actor uuid, p_workspace uuid, p_item text, p_version text, p_token uuid default null)
returns void
language sql security definer
set search_path = public, pg_temp
as $$ delete from crm_file_cloud_claims where workspace_id = p_workspace and drive_item_id = p_item and version_id = p_version and claimed_by = p_actor and file_id is null and p_token is not null and token = p_token; $$;

create or replace function crm_file_attach_cloud(p_actor uuid, p_opportunity uuid, p_workspace uuid, p_item text, p_version text, p_file uuid, p_name text, p_size bigint, p_token uuid default null)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare o crm_opportunities; w file_workspaces; f crm_files; c crm_file_cloud_claims;
begin
  perform file_act_as(p_actor);
  select * into o from crm_opportunities where id = p_opportunity;
  if not found or not crm_handover_can_act(p_opportunity) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'enquiry' and scope_id = o.id;
  if not found then raise exception 'That folder does not belong to this enquiry' using errcode = '23514'; end if;
  if not file_integration_switch(w.company_id) then raise exception 'The Microsoft file integration is switched off' using errcode = '23514'; end if;
  if p_item is null or p_version is null then raise exception 'The file could not be recorded' using errcode = '23514'; end if;
  -- Only the CURRENT claim (its token) may bind. A missing or stale token binds nothing.
  select * into c from crm_file_cloud_claims where workspace_id = w.id and drive_item_id = p_item and version_id = p_version for update;
  if p_token is null or not found or c.token <> p_token then raise exception 'This attach was replaced by a newer one' using errcode = '23514'; end if;
  -- The file is this person's own upload, OR the exact file this claim already holds (registered by the earlier attempt on the same workspace, item and revision, then completed by another authorised person).
  select * into f from crm_files where id = p_file and opportunity_id = o.id and kind = 'file' and deleted_at is null and (uploaded_by = p_actor or c.file_id = p_file);
  if not found then raise exception 'That file is not an upload of this person on this enquiry' using errcode = '23514'; end if;
  insert into crm_file_cloud_items (file_id, workspace_id, drive_item_id, version_id, size_bytes, recorded_by) values (f.id, w.id, p_item, p_version, greatest(coalesce(p_size, 0), 0), f.uploaded_by)
  on conflict (file_id) do nothing;
  update crm_file_cloud_claims set file_id = f.id where workspace_id = w.id and drive_item_id = p_item and version_id = p_version and file_id is null;
  insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, observed_size, state, recorded_by)
  values (w.id, p_item, 'enquiry_file', left(btrim(p_name), 200), p_version, greatest(coalesce(p_size, 0), 0), 'matched', p_actor)
  on conflict (workspace_id, drive_item_id) do update set observed_name = excluded.observed_name, observed_version = excluded.observed_version, observed_size = excluded.observed_size, observed_at = now(), state = 'matched', recorded_by = excluded.recorded_by;
  return f.id;
end;
$$;

drop function if exists file_pilot_enabled(text, uuid), file_pilot_allows(uuid, uuid, text, uuid), file_pilot_scope_active(uuid, text, uuid),
  file_workspace_bind_check(uuid, text, uuid, text, text, text, text, text, text), file_integration_config_ok(text, uuid, text, text, text, text, text),
  proj_protected_copy_mark(uuid, uuid, text, text, text), proj_protected_copy_attest(uuid, uuid, text, text, text, text, text, bigint),
  crm_file_orphan_pending(uuid, uuid), crm_file_orphan_check(uuid, uuid, text), crm_file_orphan_removed(uuid, uuid, text);
drop trigger if exists file_pilot_scopes_company on file_pilot_scopes;
drop trigger if exists file_pilot_scopes_audit on file_pilot_scopes;
drop trigger if exists file_pilot_participants_audit on file_pilot_participants;
drop trigger if exists file_pilot_audit_frozen on file_pilot_audit;
drop function if exists file_pilot_scope_company_guard(), file_pilot_audit_row(), file_pilot_audit_frozen();
drop table if exists crm_file_orphan_objects, file_pilot_scopes, file_pilot_participants, file_pilot_audit;
alter table file_integration_settings drop column if exists working_root_ref, drop column if exists protected_root_ref;
commit;
