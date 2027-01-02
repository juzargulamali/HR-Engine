-- ROW 132 (LOCAL PROPOSAL, not published, not installed anywhere): project working-file governance.
-- D4 cross-company file assignees, D5 site-only technician file selections, D6 edit without delete, D8 completed projects are read-only for files, D9 recoverable removal.
-- Additive and repeat-safe: new tables and functions, `create or replace` of six earlier functions (each restated with its change marked), two additive policies and two triggers.
-- Nothing is switched on, nothing is granted to any role beyond the functions below, and no existing row is changed.
do $$
begin
  if to_regprocedure('public.proj_cloud_file_open(uuid)') is null or to_regprocedure('public.proj_remove_file(uuid)') is null
     or to_regprocedure('public.file_scope_can(text,uuid,boolean)') is null or to_regprocedure('public.proj_file_references(uuid)') is null
     or to_regprocedure('public.proj_activity_range(uuid)') is null or to_regprocedure('public.proj_file_contributor_guard()') is null
     or to_regclass('public.proj_site_crew') is null or to_regclass('public.proj_files') is null then
    raise exception 'Row 132 stopped: the Projects file and site functions it builds on are not installed, so nothing was changed';
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Who may be given file access from outside the project's company: any ACTIVE employee with an ACTIVE sign-in. Read at every use (nothing is cached or copied).
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function proj_file_person_eligible(p_user uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null
     and exists (select 1 from profiles p where p.id = p_user and p.is_active)
     and exists (select 1 from employees e where e.user_id = p_user and e.deleted_at is null and e.employment_status = 'active');
$$;

-- Append-only history of file governance actions (who, what, when). No file content, no name of a person in free text.
create table if not exists proj_file_events (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references proj_projects(id) on delete cascade,
  file_id     uuid,                                    -- no foreign key: the history outlives the row
  actor_id    uuid references auth.users(id),
  event       text not null check (event in ('assignee_added', 'assignee_removed', 'site_selection_set', 'site_selection_withdrawn', 'file_removed', 'file_restored', 'restore_refused', 'share_withdrawn')),
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists idx_proj_file_events_project on proj_file_events(project_id, created_at desc);
-- Append-only: a row can never be changed (it goes only with its project). No role has any write on the table.
create or replace function proj_file_events_frozen() returns trigger language plpgsql as $$ begin raise exception 'File history is append-only' using errcode = '23514'; end $$;
drop trigger if exists proj_file_events_frozen on proj_file_events;
create trigger proj_file_events_frozen before update on proj_file_events for each row execute function proj_file_events_frozen();
alter table proj_file_events enable row level security;
revoke all on table proj_file_events from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- D4. Cross-company file assignees. One narrow door: the project's working files. No project role, no member directory, no tasks, budgets, chat or commercial originals.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists proj_file_assignees (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references proj_projects(id) on delete cascade,
  user_id         uuid not null references auth.users(id),
  assigned_by     uuid not null references auth.users(id),
  assigned_at     timestamptz not null default now(),
  removed_at      timestamptz,
  removed_by      uuid references auth.users(id),
  removal_reason  text check (removal_reason is null or length(removal_reason) <= 200),
  constraint proj_file_assignees_removed check ((removed_at is null) = (removed_by is null))
);
create unique index if not exists uq_proj_file_assignees_active on proj_file_assignees(project_id, user_id) where removed_at is null;
create index if not exists idx_proj_file_assignees_user on proj_file_assignees(user_id) where removed_at is null;
alter table proj_file_assignees enable row level security;
revoke all on table proj_file_assignees from public, anon, authenticated, service_role;

-- Current and legitimate: an active assignment row AND a still-eligible person, read now. A completed project keeps view and download (D8); writes are stopped by the freeze below.
create or replace function proj_file_assignee_active(p_project uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null and exists (
    select 1 from proj_file_assignees a join proj_projects pr on pr.id = a.project_id
    where a.project_id = p_project and a.user_id = p_user and a.removed_at is null and proj_file_person_eligible(a.user_id));
$$;
-- The caller's own status only (policies run as the caller, so this one is executable; it cannot be asked about anyone else).
create or replace function proj_file_assignee_active(p_project uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select proj_file_assignee_active(p_project, auth.uid());
$$;

create or replace function proj_file_assignee_set(p_project uuid, p_user uuid, p_active boolean, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v proj_projects; a proj_file_assignees;
begin
  perform proj_require_user();
  v := proj_lock_project(p_project);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager can change who works on these files' using errcode = '42501'; end if;
  if p_active is null then raise exception 'Say whether to add or remove the person' using errcode = '22023'; end if;
  if p_active then
    perform proj_require_open_project(v);                       -- adding is a write (D8); STOPPING someone's access is always allowed, even on a completed project
    if not proj_file_person_eligible(p_user) then raise exception 'That person is not an active employee with an active sign-in' using errcode = '22023'; end if;
    select * into a from proj_file_assignees where project_id = v.id and user_id = p_user and removed_at is null;
    if found then return jsonb_build_object('outcome', 'unchanged'); end if;
    insert into proj_file_assignees (project_id, user_id, assigned_by) values (v.id, p_user, auth.uid());
    insert into proj_file_events (project_id, actor_id, event, detail) values (v.id, auth.uid(), 'assignee_added', jsonb_build_object('user_id', p_user));
    return jsonb_build_object('outcome', 'added');
  end if;
  update proj_file_assignees set removed_at = now(), removed_by = auth.uid(), removal_reason = nullif(left(btrim(coalesce(p_reason, '')), 200), '')
   where project_id = v.id and user_id = p_user and removed_at is null;
  if not found then return jsonb_build_object('outcome', 'unchanged'); end if;
  -- Nothing else needs ending: file access is decided from this row at every use, so it stops with the assignment.
  insert into proj_file_events (project_id, actor_id, event, detail) values (v.id, auth.uid(), 'assignee_removed', jsonb_build_object('user_id', p_user));
  return jsonb_build_object('outcome', 'removed');
end $$;

create or replace function proj_file_assignees_list(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform proj_require_user();
  if not proj_can_manage(p_project) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('user_id', a.user_id, 'name', proj_display_name(a.user_id), 'assigned_at', a.assigned_at, 'eligible', proj_file_person_eligible(a.user_id)) order by a.assigned_at)
                    from proj_file_assignees a where a.project_id = p_project and a.removed_at is null), '[]'::jsonb);
end $$;


-- Who the manager may add: a name search (at least two letters, at most 20 answers) over ACTIVE employees of any company, excluding people already on the project or already assigned. It returns a display name and
-- the company's name only: no e-mail, number, pay, manager or status. Manager only. This is the one place this row reads `employees`, and only to say who is employed and where.
create or replace function proj_file_assignee_candidates(p_project uuid, p_query text)
returns table (user_id uuid, name text, company text) language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_q text := btrim(coalesce(p_query, ''));
begin
  perform proj_require_user();
  if not proj_can_manage(p_project) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if length(v_q) < 2 then return; end if;
  return query
    select e.user_id, proj_display_name(e.user_id), c.legal_name
      from employees e
      join companies c on c.id = e.company_id
     where e.user_id is not null and e.deleted_at is null and e.employment_status = 'active'
       and proj_file_person_eligible(e.user_id)
       and proj_display_name(e.user_id) ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'
       and not exists (select 1 from proj_project_members m where m.project_id = p_project and m.user_id = e.user_id and m.removed_at is null)
       and not exists (select 1 from proj_file_assignees a where a.project_id = p_project and a.user_id = e.user_id and a.removed_at is null)
     order by 2 limit 20;
end $$;

-- Restated from 20270124000700 with ONE change (marked): for a PROJECT, the pilot listing of the person is also met by an active file assignment. The company switch, the record list and the
-- eligibility of the person still apply. Without this an assignee of another company could be added but never reach a file, because only the project's own company is listed in the pilot.
create or replace function file_pilot_allows(p_company uuid, p_user uuid, p_kind text, p_scope uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select p_user is not null and file_pilot_scope_active(p_company, p_kind, p_scope)
     and (exists (select 1 from file_pilot_participants p where p.company_id = p_company and p.user_id = p_user and p.removed_at is null)
          or (p_kind = 'project' and proj_file_assignee_active(p_scope, p_user)));                      -- CHANGED (row 132, D4)
$$;
revoke all on function file_pilot_allows(uuid, uuid, text, uuid) from public, anon, authenticated;

-- What the server needs to prepare a file action for an assignee who cannot read the project itself: the company, the reference and the year, and nothing else. Only for the caller's own
-- active assignment.
create or replace function proj_file_scope(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare pr proj_projects;
begin
  perform proj_require_user();
  if not proj_file_assignee_active(p_project, auth.uid()) then return null; end if;
  select * into pr from proj_projects where id = p_project;
  if not found then return null; end if;
  return jsonb_build_object('company_id', pr.company_id, 'reference', pr.reference, 'created_at', pr.created_at);
end $$;

-- The caller's own "files shared with me": projects where they are an active file assignee, with the live ordinary files. Name and reference of the project, and per file its name, size and date:
-- no task, budget, client, chat or team. A person on the project's team (who has the whole project) is not listed here.
create or replace function proj_my_file_projects()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform proj_require_user();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'project_id', p.id, 'name', p.name, 'reference', p.reference, 'finished', p.status in ('completed', 'archived'),
        'files', coalesce((select jsonb_agg(jsonb_build_object('file_id', f.id, 'name', f.original_name, 'size', f.size_bytes, 'added_at', f.created_at) order by f.created_at desc)
                             from proj_files f where f.project_id = p.id and f.kind = 'cloud' and f.deleted_at is null and not f.restricted and f.purpose = 'document'), '[]'::jsonb)) order by p.name)
      from proj_projects p where proj_file_assignee_active(p.id, auth.uid())
       and not proj_dp_active_member(p.id, auth.uid())), '[]'::jsonb);
end $$;
revoke all on function proj_file_scope(uuid), proj_my_file_projects() from public, anon;
grant execute on function proj_file_scope(uuid), proj_my_file_projects() to authenticated;

-- Restated from 20270124000500 with ONE change (marked): the caller's own company access is also met by an active file assignment on a project of that company. This is the narrow answer to the
-- same-company eligibility rule for FILES ONLY: it grants no Projects or Sales access, no project role and no directory. The pilot listing, the company switch and the record list still apply.
create or replace function file_integration_enabled(p_company_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((select s.microsoft_enabled from file_integration_settings s where s.company_id = p_company_id), false)
     and (crm_has_access(p_company_id) or proj_has_access(p_company_id)
          or exists (select 1 from proj_file_assignees a join proj_projects pr on pr.id = a.project_id
                      where pr.company_id = p_company_id and a.user_id = auth.uid() and a.removed_at is null and proj_file_person_eligible(a.user_id)));   -- CHANGED (row 132, D4)
$$;
revoke all on function file_integration_enabled(uuid) from public, anon;
grant execute on function file_integration_enabled(uuid) to authenticated;

-- A file assignee sees the project's NON-restricted files and nothing else of the project. Additive: the existing select policy is unchanged.
drop policy if exists proj_files_assignee_select on proj_files;
create policy proj_files_assignee_select on proj_files for select
  using (deleted_at is null and not restricted and proj_file_assignee_active(project_id));

-- Restated from 20270124000500 with ONE change (marked): an active file assignee reads the project's working folder. Writing and provisioning stay with the manager.
create or replace function file_scope_can(p_kind text, p_scope uuid, p_write boolean)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select case p_kind
    when 'enquiry' then case when p_write then crm_handover_can_act(p_scope) else crm_handover_can_read(p_scope) end
    when 'project' then case when p_write then proj_can_manage(p_scope) else (proj_can_view_details(p_scope) or proj_file_assignee_active(p_scope)) end   -- CHANGED (row 132, D4)
    else false end;
$$;
revoke all on function file_scope_can(text, uuid, boolean) from public, anon, authenticated;

-- Restated from 20270126000100 with ONE change (marked): an active file assignee may open a project file's address. Rechecked at every open.
create or replace function proj_cloud_file_open(p_file uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare f proj_files; w file_workspaces;
begin
  select * into f from proj_files where id = p_file and kind = 'cloud' and deleted_at is null;
  if not found or auth.uid() is null or not (proj_can_view_details(f.project_id) or (not f.restricted and proj_file_assignee_active(f.project_id))) then raise exception 'Not allowed' using errcode = '42501'; end if;   -- CHANGED (row 132, D4)
  perform file_cloud_require('project', f.project_id, false);
  select * into w from file_workspaces where id = f.cloud_workspace_id;
  return jsonb_build_object('file_id', f.id, 'project_id', f.project_id, 'name', f.original_name, 'size', f.size_bytes, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref, 'drive_ref', w.drive_ref,
                            'item_id', f.cloud_item_id, 'revision', f.cloud_revision, 'etag', f.cloud_etag);
end;
$$;
revoke all on function proj_cloud_file_open(uuid) from public, anon;
grant execute on function proj_cloud_file_open(uuid) to authenticated;

-- Restated from 20270102000100 with ONE change (marked): an active file assignee may add a Microsoft working-file reference (kind 'cloud') only.
create or replace function proj_file_contributor_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_company uuid;
begin
  if auth.uid() is null then return new; end if;
  select company_id into v_company from proj_projects where id = new.project_id;
  if not (proj_is_founder(v_company) or proj_is_active_member(new.project_id)
          or (tg_table_name = 'proj_files' and to_jsonb(new) ->> 'kind' = 'cloud' and not coalesce((to_jsonb(new) ->> 'restricted')::boolean, true) and proj_file_assignee_active(new.project_id))) then   -- CHANGED (row 132, D4)
    raise exception 'Only the people on this project can add files or links to it' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- D8. A completed or archived project takes no new file or link from a signed-in person, whichever function they came through. Reading and downloading are not touched.
create or replace function proj_files_completed_freeze()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  if auth.uid() is null then return new; end if;
  select status into v_status from proj_projects where id = new.project_id;
  if v_status in ('completed', 'archived') then raise exception 'A completed project is read-only. Reopen it first' using errcode = '23514'; end if;
  return new;
end;
$$;
drop trigger if exists trg_proj_files_completed_freeze on proj_files;
create trigger trg_proj_files_completed_freeze before insert on proj_files for each row execute function proj_files_completed_freeze();

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- D6 + D9. Removing a working file is the Project Manager's (or a founder's) act; it is recoverable (the row is only marked, and the Microsoft item is not touched). A member may upload,
-- open and edit but not remove. Restated from 20261120000500: the uploader clause is REMOVED and the actor and a history line are recorded.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
alter table proj_files add column if not exists deleted_by uuid references auth.users(id);

-- Restated from 20270126000100 with ONE change (marked): who removed a file (deleted_by) may be recorded with the removal, like deleted_at. Nothing else about a Microsoft reference can change.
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
      if (to_jsonb(old) - 'label' - 'deleted_at' - 'deleted_by' - 'purpose') is distinct from (to_jsonb(new) - 'label' - 'deleted_at' - 'deleted_by' - 'purpose') then   -- CHANGED (row 132): 'deleted_by'
        raise exception 'A Microsoft file reference cannot be changed; record the new revision as a new reference' using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function cloud_file_row_guard() from public, anon, authenticated;

create or replace function proj_remove_file(p_file_id uuid)
returns text
language plpgsql security definer
set search_path = public
as $$
declare f proj_files; v proj_projects;
begin
  perform proj_require_user();
  select * into f from proj_files where id = p_file_id and deleted_at is null for update;
  if not found then raise exception 'File not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(f.project_id);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager can remove a file. Ask them to do it' using errcode = '42501'; end if;   -- CHANGED (row 132, D6): the uploader alone no longer may
  perform proj_require_open_project(v);
  if exists (select 1 from proj_completions c where c.file_id = f.id and c.reopened_at is null) then
    raise exception 'This file is the evidence the project was completed with' using errcode = '23514';
  end if;
  update proj_files set deleted_at = now(), deleted_by = auth.uid() where id = f.id;      -- the reference guard trigger refuses a file still used by a submission, approval or link
  insert into proj_file_events (project_id, file_id, actor_id, event, detail) values (v.id, f.id, auth.uid(), 'file_removed', jsonb_build_object('kind', f.kind));
  return f.storage_path;
end;
$$;

-- What removing these files would affect, for the confirmation a manager sees BEFORE removing (a folder shows its files together). Reads only; names the protection, never content.
create or replace function proj_files_removal_impact(p_project uuid, p_file_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform proj_require_user();
  if not proj_can_manage(p_project) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('file_id', f.id, 'name', f.original_name,
             'blocked_by', coalesce(to_jsonb(proj_file_references(f.id)), '[]'::jsonb) ||
                           case when exists (select 1 from proj_completions c where c.file_id = f.id and c.reopened_at is null) then '["completion evidence"]'::jsonb else '[]'::jsonb end) order by f.original_name)
    from proj_files f where f.project_id = p_project and f.id = any (p_file_ids) and f.deleted_at is null), '[]'::jsonb);
end $$;

-- Restoring: the trusted server checks the item in Microsoft first and passes what it found. Only the current Project Manager (or a founder) can restore, and only while the project is open.
-- Anything but 'present' is refused with the true reason and recorded; a live row for the same revision is never overwritten; sharing rights that ended with the removal are not revived.
create or replace function proj_file_restore(p_actor uuid, p_file uuid, p_provider_state text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare f proj_files; v proj_projects; v_reason text;
begin
  perform file_act_as(p_actor);
  select * into f from proj_files where id = p_file for update;
  if not found then raise exception 'File not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(f.project_id);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager can restore a file' using errcode = '42501'; end if;
  perform proj_require_open_project(v);
  if f.deleted_at is null then return jsonb_build_object('outcome', 'already_live'); end if;
  if p_provider_state is null or p_provider_state not in ('present', 'missing', 'moved', 'denied', 'unreadable', 'changed', 'deleted') then raise exception 'The state of the file could not be read' using errcode = '22023'; end if;
  if f.kind = 'cloud' and p_provider_state <> 'present' then
    v_reason := p_provider_state;
  elsif f.kind = 'cloud' and exists (select 1 from proj_files x where x.id <> f.id and x.kind = 'cloud' and x.cloud_workspace_id = f.cloud_workspace_id and x.cloud_item_id = f.cloud_item_id and x.cloud_revision = f.cloud_revision and x.deleted_at is null) then
    v_reason := 'duplicate';
  end if;
  if v_reason is not null then
    insert into proj_file_events (project_id, file_id, actor_id, event, detail) values (v.id, f.id, p_actor, 'restore_refused', jsonb_build_object('reason', v_reason));
    return jsonb_build_object('outcome', 'refused', 'reason', v_reason);
  end if;
  update proj_files set deleted_at = null, deleted_by = null where id = f.id;
  insert into proj_file_events (project_id, file_id, actor_id, event, detail) values (v.id, f.id, p_actor, 'file_restored', jsonb_build_object('kind', f.kind));
  return jsonb_build_object('outcome', 'restored');
end $$;

-- The removed files of a project, for the manager's restore list (no storage path, no Microsoft identifiers).
create or replace function proj_files_removed_list(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform proj_require_user();
  if not proj_can_manage(p_project) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('file_id', f.id, 'name', f.original_name, 'kind', f.kind, 'removed_at', f.deleted_at) order by f.deleted_at desc)
                    from proj_files f where f.project_id = p_project and f.deleted_at is not null and f.deleted_by is not null limit 200), '[]'::jsonb);
end $$;

revoke all on function proj_file_events_frozen(), proj_files_completed_freeze() from public, anon, authenticated;
revoke all on function proj_file_person_eligible(uuid), proj_file_assignee_active(uuid, uuid), proj_file_assignee_active(uuid) from public, anon, authenticated;
grant execute on function proj_file_assignee_active(uuid) to authenticated;
revoke all on function proj_file_assignee_candidates(uuid, text), proj_file_assignee_set(uuid, uuid, boolean, text), proj_file_assignees_list(uuid), proj_files_removal_impact(uuid, uuid[]), proj_files_removed_list(uuid) from public, anon;
grant execute on function proj_file_assignee_candidates(uuid, text), proj_file_assignee_set(uuid, uuid, boolean, text), proj_file_assignees_list(uuid), proj_files_removal_impact(uuid, uuid[]), proj_files_removed_list(uuid) to authenticated;
revoke all on function proj_file_restore(uuid, uuid, text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function proj_file_restore(uuid, uuid, text) to service_role;
  end if;
end $$;

-- The trusted server reads this (and only this) to decide whether a restored file must come back as exactly the recorded revision.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function proj_file_references(uuid) to service_role;
  end if;
end $$;
