-- File workspace foundation for the Microsoft pilot (ADDITIVE; touches no existing row). THE SWITCH IS OFF BY DEFAULT: with no settings row, or microsoft_enabled = false,
-- every function below refuses to record anything and the app makes no Microsoft call. File-reference and handover protections (migrations ...0300, ...0400) do not
-- depend on this switch.
--
-- What is stored is IDENTITY, never trust: for each enquiry or project one workspace binds a tenant, site, drive and root item to the company and the enquiry / project;
-- each observed cloud item is bound to that workspace, and to a task and language when it is a working or export file. A filename, URL, path or client-supplied item id is
-- never an identity: the server writes these rows after it has verified the item under the workspace root (apps/web/src/lib/m365). A submitted export is bound to an OS
-- output version together with an independently calculated SHA-256 of the protected copy, and that binding is write-once.
--
-- Tokens, temporary download URLs and upload sessions are never stored here.
-- ROLLBACK: drop trigger proj_pilot_approval_guard and the functions, then proj_output_protected_copies, proj_output_pilot_submissions, file_item_refs, file_workspaces, file_integration_settings (in that order).

create table if not exists file_integration_settings (
  company_id        uuid primary key references companies(id),
  microsoft_enabled boolean not null default false,
  tenant_ref        text,
  site_ref          text,
  library_ref       text,
  updated_by        uuid references auth.users(id),
  updated_at        timestamptz not null default now(),
  constraint file_integration_configured check (not microsoft_enabled or (tenant_ref is not null and site_ref is not null and library_ref is not null))
);
alter table file_integration_settings enable row level security;
revoke all on table file_integration_settings from public, anon, authenticated;     -- owner-provisioned only; no policy

create or replace function file_integration_enabled(p_company_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((select s.microsoft_enabled from file_integration_settings s where s.company_id = p_company_id), false)
     and (crm_has_access(p_company_id) or proj_has_access(p_company_id));
$$;
-- The raw company switch, with no caller check (used inside a decision's own trigger, where the caller has already been authorised).
create or replace function file_integration_switch(p_company_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((select s.microsoft_enabled from file_integration_settings s where s.company_id = p_company_id), false);
$$;
revoke all on function file_integration_switch(uuid) from public, anon, authenticated;
revoke all on function file_integration_enabled(uuid) from public, anon;
grant execute on function file_integration_enabled(uuid) to authenticated;

create table if not exists file_workspaces (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references companies(id),
  scope_kind    text not null check (scope_kind in ('enquiry', 'project')),
  scope_id      uuid not null,
  tenant_ref    text not null,
  site_ref      text not null,
  drive_ref     text not null,
  root_item_id  text not null,
  path_key      text not null check (length(path_key) between 1 and 300),
  state         text not null default 'ready' check (state in ('ready', 'failed')),
  bound_by      uuid not null references auth.users(id),
  bound_at      timestamptz not null default now(),
  unique (scope_kind, scope_id),
  unique (drive_ref, root_item_id)          -- one cloud folder is the root of ONE workspace
);
alter table file_workspaces enable row level security;
revoke all on table file_workspaces from public, anon, authenticated;

create table if not exists file_item_refs (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references file_workspaces(id),
  drive_item_id   text not null,
  purpose         text not null check (purpose in ('enquiry_file', 'project_input', 'working_file', 'submission_export')),
  task_id         uuid references proj_tasks(id),
  language        text check (language is null or language in ('en', 'ar')),
  observed_name   text not null,
  observed_etag   text,
  observed_version text,
  observed_size   bigint check (observed_size is null or observed_size >= 0),
  observed_at     timestamptz not null default now(),
  state           text not null default 'matched' check (state in ('matched', 'unmatched', 'moved_out', 'missing')),
  recorded_by     uuid not null references auth.users(id),
  unique (workspace_id, drive_item_id)
);
alter table file_item_refs enable row level security;
revoke all on table file_item_refs from public, anon, authenticated;

-- A pilot submission is an output version whose evidence is a protected copy in the cloud workspace. It is begun ONLY by the trusted server (service role); an ordinary
-- signed-in user cannot create, change or attest one. While it exists, the version cannot be approved until a verified protected copy is bound to it.
create table if not exists proj_output_pilot_submissions (
  version_id    uuid primary key references proj_task_output_versions(id),
  workspace_id  uuid not null references file_workspaces(id),
  requested_by  uuid not null references auth.users(id),
  requested_at  timestamptz not null default now(),
  source_sha256 text check (source_sha256 is null or source_sha256 ~ '^[0-9a-f]{64}$'),
  source_item_id text,
  source_version_id text,
  language text check (language is null or language in ('en', 'ar'))
);
alter table proj_output_pilot_submissions enable row level security;
revoke all on table proj_output_pilot_submissions from public, anon, authenticated;

create table if not exists proj_output_protected_copies (
  id                   uuid primary key default gen_random_uuid(),
  version_id           uuid not null unique references proj_output_pilot_submissions(version_id),
  workspace_id         uuid not null references file_workspaces(id),
  source_item_id       text not null,
  source_version_id    text not null,
  protected_item_id    text not null,
  protected_version_id text not null,
  sha256               text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes           bigint not null check (size_bytes >= 0),
  state                text not null default 'verified' check (state in ('verified', 'changed', 'withdrawn')),
  state_at             timestamptz not null default now(),
  verified_at          timestamptz not null default now(),
  recorded_by          uuid not null references auth.users(id)
);
alter table proj_output_protected_copies enable row level security;
revoke all on table proj_output_protected_copies from public, anon, authenticated;

-- Who may see / write a workspace of this scope. An enquiry workspace holds commercial originals: every active Sales member of the company may READ it (as the enquiry itself); managing it
-- (binding, recording items) is an ACTION for the current owner or a founder, never granted by read access. A project workspace is for the project team: anyone who can see the project's details reads it; managing it takes project management.
create or replace function file_scope_company(p_kind text, p_scope uuid)
returns uuid
language sql stable security definer
set search_path = public
as $$
  select case p_kind when 'enquiry' then (select o.company_id from crm_opportunities o where o.id = p_scope)
                     when 'project' then (select p.company_id from proj_projects p where p.id = p_scope) end;
$$;
revoke all on function file_scope_company(text, uuid) from public, anon, authenticated;

create or replace function file_scope_can(p_kind text, p_scope uuid, p_write boolean)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select case p_kind
    when 'enquiry' then case when p_write then crm_handover_can_act(p_scope) else crm_handover_can_read(p_scope) end
    when 'project' then case when p_write then proj_can_manage(p_scope) else proj_can_view_details(p_scope) end
    else false end;
$$;
revoke all on function file_scope_can(text, uuid, boolean) from public, anon, authenticated;

-- What may THIS caller do with the working folder of a scope, decided in the database BEFORE the server touches the cloud:
--   'provision' = may create the workspace and its folders (the enquiry's Sales owner or a founder; the project's manager),
--   'task'      = may open and fill the folders of ONE task (its assignee, its team head, or the manager), and nothing else,
--   'read'      = may read the workspace record,
--   null        = nothing, or the integration is switched off for the company. A failed or empty answer is never "allowed".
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

-- SERVER-ONLY helpers. The trusted server (service role) acts FOR a verified person: it passes the person it authenticated, and the database makes every business decision about
-- that person here. The signed-in client can call none of these, so it can never bind a folder, name a root item, or record an observation of its own accord.
create or replace function file_act_as(p_actor uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', p_actor::text, 'role', 'authenticated')::text, true);   -- this transaction only
end;
$$;
revoke all on function file_act_as(uuid) from public, anon, authenticated;

-- The one folder path a scope may have, decided from the business record itself (never from the caller): Sales/<year>/<enquiry reference> or Projects/<year>/<project reference>.
create or replace function file_canonical_path(p_kind text, p_scope uuid)
returns text
language sql stable security definer
set search_path = public
as $$
  select case p_kind
    when 'enquiry' then (select 'Sales/' || to_char(o.created_at at time zone 'UTC', 'YYYY') || '/' || o.reference from crm_opportunities o where o.id = p_scope)
    when 'project' then (select 'Projects/' || to_char(p.created_at at time zone 'UTC', 'YYYY') || '/' || p.reference from proj_projects p where p.id = p_scope) end;
$$;
revoke all on function file_canonical_path(text, uuid) from public, anon, authenticated;

-- Idempotent: the same binding returns the same workspace; a different binding for the same scope is refused (never silently rebound). SERVICE ROLE ONLY: the actor must be allowed to
-- manage this scope, the site and library must be the configured ones, and the folder path must be the canonical path of THIS record.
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

-- Record an item the server has verified under the workspace root (an OBSERVATION: identity and name only, never content). SERVICE ROLE ONLY, for a named actor. Upsert by (workspace,
-- item id): the same item seen again (Explorer sync and web) is ONE entry. Who may record: anyone who may READ the scope may record what the cloud shows for the enquiry or the
-- project inputs (a Sales peer pressing Check now needs no write right); an item of ONE task needs that task's own assignee, team head or the manager. Nothing here changes a business record.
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

-- What the OS has recorded for a workspace (identity only: no URL, no token). Readable by whoever may read the workspace's scope.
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

-- Server-only (service role): the trusted server has itself read the source revision, copied it, read the protected copy back and calculated its SHA-256. An ordinary
-- client cannot call these, so it cannot attest evidence for itself. The caller identity is passed in and checked here against the task.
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

-- The server marks evidence 'changed' (a re-read no longer matches) or 'withdrawn'. A state never returns to 'verified'.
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

-- A fresh server check, bound to ONE decision: the trusted server re-reads the source and the protected copy at the moment a reviewer decides, and only then records this row for
-- that reviewer and that exact copy. It is single use and short lived. A signed-in user cannot write it (service role only), so approval cannot be reached by calling the decision
-- function directly, and it cannot be reached while the integration is off or unreachable, because no fresh check can then be made.
create table if not exists proj_output_approval_checks (
  id                   uuid primary key default gen_random_uuid(),
  version_id           uuid not null references proj_output_pilot_submissions(version_id),
  checked_by           uuid not null references auth.users(id),
  protected_version_id text not null,
  sha256               text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  checked_at           timestamptz not null default now(),
  consumed_at          timestamptz
);
alter table proj_output_approval_checks enable row level security;
revoke all on table proj_output_approval_checks from public, anon, authenticated;

-- ONE transaction for an approval of a pilot submission. The trusted server has JUST re-read the protected copy and passes what it saw (version and digest). In this single call the
-- database acts for the verified reviewer, confirms the evidence is still verified and equal to what was seen and the switch is on, records the check, runs the ordinary decision
-- function (which re-checks authority and that this is the current version) and lets the approval guard consume the check. A refusal or an interruption rolls ALL of it back, so no usable
-- check can outlive a decision; a later attempt must be verified again. Service role only.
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

-- One submission, one claim. Before any byte is stored the caller CLAIMS the submission's stable identity together with the SHA-256 of the exact source revision it read. A second
-- simultaneous request finds the claim ('busy') and does nothing; a retry after a lost answer finds it 'done' with the version; a retry whose bytes differ from the first read is
-- 'mismatch'. A claim abandoned for 5 minutes can be taken over. Nothing is stored for anyone who does not hold the claim.
create table if not exists proj_pilot_submission_claims (
  task_id       uuid not null references proj_tasks(id),
  client_key    text not null,
  workspace_id  uuid not null references file_workspaces(id),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  source_item_id text not null,
  source_version_id text not null,
  language      text not null check (language in ('en', 'ar')),
  state         text not null default 'open' check (state in ('open', 'done')),
  version_id    uuid references proj_task_output_versions(id),
  claimed_by    uuid not null references auth.users(id),
  claimed_at    timestamptz not null default now(),
  primary key (task_id, client_key)
);
alter table proj_pilot_submission_claims enable row level security;
revoke all on table proj_pilot_submission_claims from public, anon, authenticated;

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
revoke all on function proj_pilot_submit_check(uuid, uuid) from public, anon, authenticated;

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

create or replace function proj_pilot_submission_release(p_task uuid, p_client_key text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  delete from proj_pilot_submission_claims where task_id = p_task and client_key = p_client_key and state = 'open' and claimed_by = auth.uid();
end;
$$;

-- ONE transaction: the output version, the mandatory pending evidence marker (with the source digest) and the end of the claim. A failure, a timeout or a lost answer can never
-- leave a pilot version that looks like an ordinary approvable one. The same client key returns the same version (no duplicate, no stray review file after a retry). The caller must
-- hold the open claim with the same digest, be the task's assignee or the project manager, and the workspace must be the project's own.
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

-- Approval is refused while a pilot submission has no verified, unchanged, unwithdrawn protected copy AND no fresh server check for this reviewer and this exact copy.
-- Versions that are not pilot submissions are untouched. The copy row is locked, so a concurrent change of the evidence and a decision are serialised.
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
drop trigger if exists proj_pilot_approval_guard on proj_task_output_versions;
create trigger proj_pilot_approval_guard before update of status on proj_task_output_versions for each row execute function proj_pilot_approval_guard();

-- What a reviewer sees about the evidence of a version: 'none' (not a pilot submission), 'pending', 'verified', 'changed' or 'withdrawn'. There is no fallback to a "latest" file.
create or replace function proj_pilot_evidence_state(p_version uuid)
returns text
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v proj_task_output_versions;
begin
  select * into v from proj_task_output_versions where id = p_version;
  if not found or auth.uid() is null or not proj_can_view_details(v.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not exists (select 1 from proj_output_pilot_submissions s where s.version_id = v.id) then return 'none'; end if;
  return coalesce((select c.state from proj_output_protected_copies c where c.version_id = v.id), 'pending');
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

revoke all on function file_folder_authority(text, uuid, uuid), file_workspace_get(text, uuid),
  file_item_refs_list(uuid), proj_protected_copy_get(uuid), proj_pilot_evidence_state(uuid) from public, anon;
grant execute on function file_folder_authority(text, uuid, uuid), file_workspace_get(text, uuid),
  file_item_refs_list(uuid), proj_protected_copy_get(uuid), proj_pilot_evidence_state(uuid) to authenticated;

revoke all on function proj_pilot_submission_begin(uuid, uuid, uuid), proj_protected_copy_attest(uuid, text, text, text, text, text, bigint), proj_protected_copy_mark(uuid, text), proj_pilot_decide_approved(uuid, uuid, text, text, text), proj_pilot_approval_guard() from public, anon, authenticated;
revoke all on function proj_pilot_submit_task_output(uuid, uuid, integer, text, text, integer, uuid, text), proj_pilot_submission_claim(uuid, text, uuid, text, text, text, text), proj_pilot_submission_release(uuid, text) from public, anon;
grant execute on function proj_pilot_submit_task_output(uuid, uuid, integer, text, text, integer, uuid, text), proj_pilot_submission_claim(uuid, text, uuid, text, text, text, text), proj_pilot_submission_release(uuid, text) to authenticated;
revoke all on function file_workspace_bind(uuid, text, uuid, text, text, text, text, text), file_item_ref_record(uuid, uuid, text, text, uuid, text, text, text, text, bigint, text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function proj_pilot_submission_begin(uuid, uuid, uuid), proj_protected_copy_attest(uuid, text, text, text, text, text, bigint), proj_protected_copy_mark(uuid, text), proj_pilot_decide_approved(uuid, uuid, text, text, text), file_workspace_bind(uuid, text, uuid, text, text, text, text, text), file_item_ref_record(uuid, uuid, text, text, uuid, text, text, text, text, bigint, text) to service_role;
  end if;
end $$;
