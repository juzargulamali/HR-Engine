-- Microsoft limited pilot (ADDITIVE and idempotent; touches no existing row; NOTHING IS ENROLLED BY DEFAULT, so applying this file changes no behaviour that is switched off today).
--
-- WHAT THIS ADDS
--  1. Who and what takes part. The Microsoft switch (file_integration_settings.microsoft_enabled, ...0500) is company-wide. A limited pilot needs TWO more explicit, owner-controlled facts
--     before ANY Microsoft function works: (a) the signed-in ACTIVE account is listed in file_pilot_participants for that company, and (b) the enquiry or project is listed in
--     file_pilot_scopes. No matching row means OFF. Neither table grants any Sales, project, task, reviewer or tenant right: every ordinary permission still applies on top.
--     There is no implicit exception for a founder, an administrator, a former employee, another company or ordinary staff.
--  2. Both tables are owner-provisioned only (no policy, no grant to the app roles): the app can neither enrol nor remove anyone. Every change is written to an append-only audit table.
--  3. The enrolment is read by the ONE decision point of each Microsoft route (the database functions below): authority, bind, item record, submit, claim, attach, protected-copy
--     attestation and the approval guard. A route the app forgot to check is still refused here.
--  4. file_workspace_bind_check: the answers file_workspace_bind needs (pilot, configured site and library, canonical path) as a read-only function the server calls BEFORE it creates any
--     cloud folder.
--  5. crm_file_orphan_objects: a durable record of uploaded bytes that no file row refers to (an abandoned or superseded attach), so they are removed only after confirming that no file row
--     refers to them, and are never forgotten when the process stops half-way.
--
-- ROLLBACK (guarded, see supabase/manual-sql/crm_file_pilot_90_rollback.sql): re-create the six functions from ...0500/...0600, drop the new functions, then the tables.

-- OWNER-APPROVED cloud identities. The two folder identities the app is configured with (the working root and the Protected root) must equal what the owner recorded here, set by the owner
-- as database owner; empty means "not approved", so nothing is prepared, read or written. Additive columns on the settings table of ...0500 (no client privilege on that table).
alter table file_integration_settings add column if not exists working_root_ref text;
alter table file_integration_settings add column if not exists protected_root_ref text;

create table if not exists file_pilot_participants (
  company_id uuid not null references companies(id),
  user_id    uuid not null references auth.users(id),
  added_at   timestamptz not null default now(),
  removed_at timestamptz,
  note       text check (note is null or length(note) <= 200),
  primary key (company_id, user_id)
);
create table if not exists file_pilot_scopes (
  scope_kind text not null check (scope_kind in ('enquiry', 'project')),
  scope_id   uuid not null,
  company_id uuid not null references companies(id),
  added_at   timestamptz not null default now(),
  removed_at timestamptz,
  note       text check (note is null or length(note) <= 200),
  primary key (scope_kind, scope_id)
);
create table if not exists file_pilot_audit (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  db_user    text not null default current_user,
  change     text not null check (change in ('enrolled', 'removed', 're-enrolled', 'deleted')),
  subject    text not null check (subject in ('person', 'record')),
  company_id uuid not null,
  user_id    uuid,
  scope_kind text,
  scope_id   uuid
);
alter table file_pilot_participants enable row level security;
alter table file_pilot_scopes enable row level security;
alter table file_pilot_audit enable row level security;
revoke all on table file_pilot_participants, file_pilot_scopes, file_pilot_audit from public, anon, authenticated;     -- owner-provisioned only; no policy

create or replace function file_pilot_audit_row() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare j jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end); v_change text; v_person boolean := tg_table_name = 'file_pilot_participants';
begin
  -- WHO or WHAT is enrolled is its identity: it cannot be edited in place (that would change an enrolment without an audit row, or hide it inside a removal). Remove the row and enrol the new one.
  if tg_op = 'UPDATE' and (to_jsonb(old) - 'note' - 'removed_at' - 'added_at') is distinct from (to_jsonb(new) - 'note' - 'removed_at' - 'added_at') then
    raise exception 'An enrolment cannot be re-pointed; remove it and enrol the new person or record' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then v_change := 'enrolled';
  elsif tg_op = 'DELETE' then v_change := 'deleted';
  elsif old.removed_at is null and new.removed_at is not null then v_change := 'removed';
  elsif old.removed_at is not null and new.removed_at is null then v_change := 're-enrolled';
  else return new; end if;                                                                -- a note edit is not an enrolment change
  insert into file_pilot_audit (change, subject, company_id, user_id, scope_kind, scope_id)
  values (v_change, case when v_person then 'person' else 'record' end, (j->>'company_id')::uuid,
          case when v_person then (j->>'user_id')::uuid end, case when v_person then null else j->>'scope_kind' end, case when v_person then null else (j->>'scope_id')::uuid end);
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
create or replace function file_pilot_audit_frozen() returns trigger language plpgsql as $$ begin raise exception 'The pilot audit is append-only' using errcode = '23514'; end; $$;
create or replace function file_pilot_scope_company_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if file_scope_company(new.scope_kind, new.scope_id) is distinct from new.company_id then raise exception 'That record does not belong to that company' using errcode = '23514'; end if;
  return new;
end;
$$;
drop trigger if exists file_pilot_participants_audit on file_pilot_participants;
create trigger file_pilot_participants_audit after insert or update or delete on file_pilot_participants for each row execute function file_pilot_audit_row();
drop trigger if exists file_pilot_scopes_audit on file_pilot_scopes;
create trigger file_pilot_scopes_audit after insert or update or delete on file_pilot_scopes for each row execute function file_pilot_audit_row();
drop trigger if exists file_pilot_scopes_company on file_pilot_scopes;
create trigger file_pilot_scopes_company before insert or update of scope_kind, scope_id, company_id on file_pilot_scopes for each row execute function file_pilot_scope_company_guard();
drop trigger if exists file_pilot_audit_frozen on file_pilot_audit;
create trigger file_pilot_audit_frozen before update or delete on file_pilot_audit for each row execute function file_pilot_audit_frozen();
revoke all on function file_pilot_audit_row(), file_pilot_audit_frozen(), file_pilot_scope_company_guard() from public, anon, authenticated;

-- The record is in the pilot: switch on, the record listed (and not removed) for ITS company, whatever the caller.
create or replace function file_pilot_scope_active(p_company uuid, p_kind text, p_scope uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select p_company is not null and file_integration_switch(p_company)
     and file_scope_company(p_kind, p_scope) is not distinct from p_company
     and exists (select 1 from file_pilot_scopes s where s.scope_kind = p_kind and s.scope_id = p_scope and s.company_id = p_company and s.removed_at is null);
$$;
-- The record is in the pilot AND this person is listed for that company (the caller's own company access is checked separately).
create or replace function file_pilot_allows(p_company uuid, p_user uuid, p_kind text, p_scope uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select p_user is not null and file_pilot_scope_active(p_company, p_kind, p_scope)
     and exists (select 1 from file_pilot_participants p where p.company_id = p_company and p.user_id = p_user and p.removed_at is null);
$$;
-- What the app asks: may the SIGNED-IN person use Microsoft for THIS enquiry or project? Company switch AND the person's own company access AND listed person AND listed record. A failed
-- or empty answer is never "on".
create or replace function file_pilot_enabled(p_kind text, p_scope uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select auth.uid() is not null and coalesce(file_scope_company(p_kind, p_scope), null) is not null
     and file_integration_enabled(file_scope_company(p_kind, p_scope))
     and file_pilot_allows(file_scope_company(p_kind, p_scope), auth.uid(), p_kind, p_scope);
$$;
revoke all on function file_pilot_scope_active(uuid, text, uuid), file_pilot_allows(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function file_pilot_enabled(text, uuid) from public, anon;
grant execute on function file_pilot_enabled(text, uuid) to authenticated;

-- Uploaded bytes that no file row refers to. A row is written the moment an attempt is superseded or released while it had noted a storage path; the server removes the object only after
-- crm_file_orphan_check says no file row (live or removed) refers to the path, and the row then moves pending -> removed -> settled (a second removal after a delay covers a late upload by
-- the superseded attempt). A path that turns out to be registered is 'kept' and never touched. Service role only.
create table if not exists crm_file_orphan_objects (
  storage_path   text primary key,
  opportunity_id uuid not null references crm_opportunities(id),
  workspace_id   uuid references file_workspaces(id),
  noted_at       timestamptz not null default now(),
  state          text not null default 'pending' check (state in ('pending', 'removed', 'settled', 'kept')),
  state_at       timestamptz not null default now(),
  recheck_at     timestamptz
);
alter table crm_file_orphan_objects enable row level security;
revoke all on table crm_file_orphan_objects from public, anon, authenticated;

-- Does what the app is CONFIGURED with equal what the owner APPROVED for this record's company? tenant, site, library, working root and Protected root. An approved value that is empty is "not
-- approved" and never matches. Answers true or false only (no identifier is returned), so any signed-in caller can ask it; it grants nothing.
create or replace function file_integration_config_ok(p_kind text, p_scope uuid, p_tenant text, p_site text, p_drive text, p_working_root text, p_protected_root text)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from file_integration_settings s
                  where s.company_id = file_scope_company(p_kind, p_scope)
                    and s.tenant_ref is not null and s.tenant_ref = p_tenant and s.site_ref is not null and s.site_ref = p_site and s.library_ref is not null and s.library_ref = p_drive
                    and s.working_root_ref is not null and s.working_root_ref = p_working_root and s.protected_root_ref is not null and s.protected_root_ref = p_protected_root
                    and s.working_root_ref <> s.protected_root_ref);
$$;
revoke all on function file_integration_config_ok(text, uuid, text, text, text, text, text) from public, anon;
grant execute on function file_integration_config_ok(text, uuid, text, text, text, text, text) to authenticated;

-- ONLY the checks of file_workspace_bind that need no folder: the person may manage the record, the record is in the pilot for this person, the configured site, library, working root and
-- Protected root are the owner-approved ones, and the path is the canonical path of THIS record. The server calls it BEFORE it creates a cloud folder; file_workspace_bind calls it again
-- (with the owner-approved roots) before it writes. Service role only.
create or replace function file_workspace_bind_check(p_actor uuid, p_kind text, p_scope uuid, p_tenant text, p_site text, p_drive text, p_working_root text, p_protected_root text, p_path_key text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_company uuid := file_scope_company(p_kind, p_scope);
begin
  perform file_act_as(p_actor);
  if v_company is null or not file_scope_can(p_kind, p_scope, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not file_pilot_enabled(p_kind, p_scope) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  if not file_integration_config_ok(p_kind, p_scope, p_tenant, p_site, p_drive, p_working_root, p_protected_root) then
    raise exception 'The configured Microsoft site, library or folders are not the ones the owner approved' using errcode = '23514';
  end if;
  if p_path_key is distinct from file_canonical_path(p_kind, p_scope) then raise exception 'That folder is not the one for this record' using errcode = '23514'; end if;
end;
$$;
revoke all on function file_workspace_bind_check(uuid, text, uuid, text, text, text, text, text, text) from public, anon, authenticated;

-- ---- functions re-stated with ONE added condition each (bodies otherwise identical to the installed ones in ...0500 and ...0600; the changed line is marked) ----

create or replace function file_folder_authority(p_kind text, p_scope uuid, p_task uuid default null)
returns text
language plpgsql stable security definer
set search_path = public
as $$
declare v_company uuid; t proj_tasks;
begin
  if auth.uid() is null then return null; end if;
  v_company := file_scope_company(p_kind, p_scope);
  if v_company is null or not file_pilot_enabled(p_kind, p_scope) then return null; end if;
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
  perform file_workspace_bind_check(p_actor, p_kind, p_scope, p_tenant, p_site, p_drive, (select st.working_root_ref from file_integration_settings st where st.company_id = v_company), (select st.protected_root_ref from file_integration_settings st where st.company_id = v_company), p_path_key);      -- the same answers the server asked BEFORE it made any folder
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
  if not file_pilot_enabled(w.scope_kind, w.scope_id) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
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
  if not file_pilot_enabled('project', w.scope_id) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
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
  if not file_pilot_allows(w.company_id, p_actor, 'project', w.scope_id) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  if v.status <> 'awaiting' then raise exception 'This version has already been decided' using errcode = '23514'; end if;
  insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by) values (v.id, w.id, p_actor) on conflict (version_id) do nothing;
end;
$$;

create or replace function proj_protected_copy_attest(p_version uuid, p_source_item text, p_source_version text, p_protected_item text, p_protected_version text, p_sha256 text, p_size bigint)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  raise exception 'Use the form that names the acting person' using errcode = '23514';
end;
$$;

create or replace function proj_protected_copy_attest(p_actor uuid, p_version uuid, p_source_item text, p_source_version text, p_protected_item text, p_protected_version text, p_sha256 text, p_size bigint)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare s proj_output_pilot_submissions; c proj_output_protected_copies; v proj_task_output_versions; f proj_files; v_id uuid;
begin
  select * into s from proj_output_pilot_submissions where version_id = p_version for update;
  if not found then raise exception 'No pilot submission for this version' using errcode = 'P0002'; end if;
  select * into v from proj_task_output_versions where id = p_version;
  perform file_act_as(p_actor);
  -- the CURRENT person, the pilot (switch, person, record) and the project's own task are checked here, at the write
  if v.id is null or not file_pilot_enabled('project', v.project_id) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  if not exists (select 1 from proj_tasks tt where tt.id = v.task_id and (tt.assignee_id = p_actor or exists (select 1 from proj_projects pp where pp.id = v.project_id and pp.pm_user_id = p_actor))) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if v.status <> 'awaiting' then raise exception 'This version has already been decided' using errcode = '23514'; end if;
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
  if not file_pilot_allows(w.company_id, p_actor, 'enquiry', o.id) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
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
      if v_orphan is null and not exists (select 1 from crm_files f where f.storage_path = c.intent_path) then
        v_stale := c.intent_path;
        insert into crm_file_orphan_objects (storage_path, opportunity_id, workspace_id) values (c.intent_path, o.id, w.id) on conflict (storage_path) do nothing;      -- a durable record, so the bytes are not forgotten if this caller stops here
      end if;
    end if;
    update crm_file_cloud_claims set claimed_by = p_actor, claimed_at = now(), token = gen_random_uuid(), intent_path = null, file_id = v_orphan
      where workspace_id = w.id and drive_item_id = p_item and version_id = p_version returning token into v_tok;
    if v_orphan is not null then return jsonb_build_object('state', 'done', 'file_id', v_orphan, 'token', v_tok); end if;
    return jsonb_build_object('state', 'claimed', 'token', v_tok, 'stale_path', v_stale);
  end if;
  return jsonb_build_object('state', 'busy');
end;
$$;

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
  if not file_pilot_allows(w.company_id, p_actor, 'enquiry', o.id) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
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

create or replace function file_workspace_get(p_kind text, p_scope uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare w file_workspaces;
begin
  if auth.uid() is null or not file_scope_can(p_kind, p_scope, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not file_pilot_enabled(p_kind, p_scope) then return null; end if;                    -- Microsoft-only details (tenant, site, library, folder ids) are shown only inside the pilot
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
  if not file_pilot_enabled(w.scope_kind, w.scope_id) then return '[]'::jsonb; end if;      -- file names and item ids from Microsoft are shown only inside the pilot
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
  if not file_pilot_enabled('project', v.project_id) then return null; end if;               -- identifiers of the cloud copy are shown only inside the pilot (the STATUS stays readable: proj_pilot_evidence_state)
  select * into c from proj_output_protected_copies where version_id = v.id;
  if not found then return null; end if;
  select * into w from file_workspaces where id = c.workspace_id;
  return jsonb_build_object('version_id', v.id, 'project_id', v.project_id, 'state', c.state, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref, 'drive_ref', w.drive_ref, 'protected_item_id', c.protected_item_id,
                            'protected_version_id', c.protected_version_id, 'sha256', c.sha256, 'size_bytes', c.size_bytes, 'verified_at', c.verified_at);
end;
$$;

-- Release also records the path the dead attempt had noted, so its bytes are not forgotten (the caller may remove them itself; the record is settled either way).
create or replace function crm_file_cloud_release(p_actor uuid, p_workspace uuid, p_item text, p_version text, p_token uuid default null)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare c crm_file_cloud_claims; w file_workspaces;
begin
  delete from crm_file_cloud_claims where workspace_id = p_workspace and drive_item_id = p_item and version_id = p_version and claimed_by = p_actor and file_id is null and p_token is not null and token = p_token returning * into c;
  if found and c.intent_path is not null then
    select * into w from file_workspaces where id = p_workspace;
    insert into crm_file_orphan_objects (storage_path, opportunity_id, workspace_id) values (c.intent_path, w.scope_id, w.id) on conflict (storage_path) do nothing;
  end if;
end;
$$;

-- The server marks evidence 'changed' (a re-read no longer matches) or 'withdrawn'. A state never returns to 'verified'. It acts for a NAMED person: they must be the current, listed
-- person on a listed record who may see the project, and the item and revision the server observed must be the ones recorded. A failed or revoked caller changes nothing.
create or replace function proj_protected_copy_mark(p_actor uuid, p_version uuid, p_state text, p_protected_item text, p_protected_version text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v proj_task_output_versions; c proj_output_protected_copies;
begin
  if p_state not in ('changed', 'withdrawn') then raise exception 'Unknown state' using errcode = '22023'; end if;
  perform file_act_as(p_actor);
  select * into v from proj_task_output_versions where id = p_version;
  if not found or not proj_can_view_details(v.project_id) or not file_pilot_enabled('project', v.project_id) then raise exception '%', 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  select * into c from proj_output_protected_copies where version_id = p_version for update;
  if not found then return; end if;
  if c.protected_item_id is distinct from p_protected_item or c.protected_version_id is distinct from p_protected_version then raise exception 'The observation is not for the recorded protected copy' using errcode = '23514'; end if;
  update proj_output_protected_copies set state = p_state, state_at = now() where version_id = p_version and state = 'verified';
end;
$$;
-- The installed two-argument form names nobody: refused (the signature and its grants stay as installed, so a rollback restores it).
create or replace function proj_protected_copy_mark(p_version uuid, p_state text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  raise exception 'Use the form that names the acting person' using errcode = '23514';
end;
$$;

-- The unresolved paths of ONE enquiry the person may change (pending, or removed and due for the second look). Service role only. Two overlapping sweeps may be given the same path: that is
-- safe, because every state change below is decided under its own row lock and is idempotent (a second acknowledgement cannot settle a path early).
create or replace function crm_file_orphan_pending(p_actor uuid, p_opportunity uuid)
returns table (storage_path text, state text)
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform file_act_as(p_actor);
  if not crm_handover_can_act(p_opportunity) or not file_pilot_enabled('enquiry', p_opportunity) then raise exception '%', 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  return query select o.storage_path, o.state from crm_file_orphan_objects o
    where o.opportunity_id = p_opportunity and (o.state = 'pending' or (o.state = 'removed' and o.recheck_at <= now())) order by o.noted_at limit 20;
end;
$$;
-- Is this path safe to remove? true ONLY when no file row (live or soft-deleted) refers to it AND no upload intent can still register it. A registered path is 'kept' for good. An intent that
-- is still open (pending or validated and not expired) is locked here, so an in-flight registration finishes first, and the answer is false and the record stays pending (recoverable): the
-- path becomes removable only once the intent is rejected, expired or has registered nothing. An unknown path is false.
create or replace function crm_file_orphan_check(p_actor uuid, p_opportunity uuid, p_path text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare o crm_file_orphan_objects; i crm_upload_intents;
begin
  perform file_act_as(p_actor);
  if not crm_handover_can_act(p_opportunity) or not file_pilot_enabled('enquiry', p_opportunity) then raise exception '%', 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  select * into o from crm_file_orphan_objects where storage_path = p_path and opportunity_id = p_opportunity for update;
  if not found or o.state in ('kept', 'settled') then return false; end if;
  select * into i from crm_upload_intents where final_path = p_path for update;
  if exists (select 1 from crm_files f where f.storage_path = p_path) then
    update crm_file_orphan_objects set state = 'kept', state_at = now() where storage_path = p_path;
    return false;
  end if;
  if i.id is not null and i.status in ('pending', 'validated') and i.expires_at > now() then return false; end if;
  return true;
end;
$$;
-- The server confirms the object is gone. First confirmation (pending) -> 'removed' with a second look due in 10 minutes. A repeat, or a second worker's late acknowledgement, BEFORE that
-- time changes nothing and answers 'removed'. Only when the delay has passed and the path is still unreferenced does the next confirmation settle it. A path that has meanwhile been
-- registered is 'kept'. Decided here, under the row lock, whatever the caller does.
create or replace function crm_file_orphan_removed(p_actor uuid, p_opportunity uuid, p_path text)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
declare o crm_file_orphan_objects;
begin
  perform file_act_as(p_actor);
  if not crm_handover_can_act(p_opportunity) or not file_pilot_enabled('enquiry', p_opportunity) then raise exception '%', 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  select * into o from crm_file_orphan_objects where storage_path = p_path and opportunity_id = p_opportunity for update;
  if not found then return 'unknown'; end if;
  if o.state in ('kept', 'settled') then return o.state; end if;
  if exists (select 1 from crm_files f where f.storage_path = p_path) then
    update crm_file_orphan_objects set state = 'kept', state_at = now() where storage_path = p_path; return 'kept';
  end if;
  if o.state = 'pending' then
    update crm_file_orphan_objects set state = 'removed', state_at = now(), recheck_at = now() + interval '10 minutes' where storage_path = p_path;
    return 'removed';
  end if;
  if o.recheck_at is not null and o.recheck_at > now() then return 'removed'; end if;           -- early or duplicate acknowledgement: nothing changes
  update crm_file_orphan_objects set state = 'settled', state_at = now(), recheck_at = null where storage_path = p_path;
  return 'settled';
end;
$$;
revoke all on function proj_protected_copy_mark(uuid, uuid, text, text, text), proj_protected_copy_attest(uuid, uuid, text, text, text, text, text, bigint) from public, anon, authenticated;
revoke all on function crm_file_orphan_pending(uuid, uuid), crm_file_orphan_check(uuid, uuid, text), crm_file_orphan_removed(uuid, uuid, text), crm_file_cloud_release(uuid, uuid, text, text, uuid) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function crm_file_orphan_pending(uuid, uuid), crm_file_orphan_check(uuid, uuid, text), crm_file_orphan_removed(uuid, uuid, text), file_workspace_bind_check(uuid, text, uuid, text, text, text, text, text, text), proj_protected_copy_mark(uuid, uuid, text, text, text), proj_protected_copy_attest(uuid, uuid, text, text, text, text, text, bigint), crm_file_cloud_release(uuid, uuid, text, text, uuid) to service_role;
  end if;
end $$;
