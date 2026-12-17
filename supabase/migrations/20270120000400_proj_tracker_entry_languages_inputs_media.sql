-- Enginious OS 2A + 2B: fast entry in the Tracker, bilingual content, client inputs and private media links. ADDITIVE ONLY.
-- Applied AFTER 20270119000260 (the last HR migration). Nothing here moves, rewrites or deletes an existing row. No existing function body is changed except proj_dp_seed_scope,
-- which gains one condition (a technology the Project Manager already grouped is not brought in a second time).
--
-- What already covers each requirement (verified against the files named; this migration adds only what is genuinely missing):
--   Accepted handover technologies  proj_project_details.technologies; proj_dp_seed_scope; proj_dp_items.source_key ('tech:<name>')          -> MISSING: one activation holding SEVERAL technologies
--   Draft edits, versions, release  proj_dp_save_item / proj_dp_save_line (expected version; a released row becomes a proposal); proj_dp_release  -> nothing added
--   Quick add, import, export       proj_dp_add_lines, proj_dp_apply_import (expected plan rev, whole batch refused)                           -> nothing added
--   Output, review, sequence        proj_set_task_output, proj_submit_task_output, proj_decide_task_output, proj_dp_add_sequence (one task per line)
--                                   -> English and Arabic stay independent by being SEPARATE LINES, each with its own task, output versions and decisions. MISSING: which language a
--                                      line is, an explicit "not applicable" for an unused language, and "verified" (device test) as a fact apart from "approved".
--   Client / agency / internal input  nothing (comments only)                                                                                -> MISSING: proj_trk_inputs and proj_trk_input_events
--   Files, signed upload            proj_files, proj_create_upload_intent, proj_register_uploaded_file, proj_file_usable, proj_dp_items.image_file_id (one image per activation)
--                                   -> MISSING: several authorised links from one stored file to an activation, a requirement or an input, with a role (reference, workshop photo,
--                                      installation evidence). A link stores ONLY ids. No signed URL is ever stored.
--
-- Access (one model): read = proj_can_view_details (members, founders, Operations). Write = the Project Manager (proj_can_manage), or the person a section was delegated to
-- (proj_dp_can_edit_section) for that line; inputs may also be received by their named follow-up owner. A file may be linked only if proj_file_usable says the SAME person may open it,
-- in the SAME project (so a restricted file is never linked or named by someone who cannot open it, and a file of another project cannot be linked). Completed projects are read-only.
-- No foreign key points at proj_dp_items / proj_dp_lines (the earlier Delivery Plan rollback packs must still be able to drop them); the functions check membership instead.
-- ROLLBACK: supabase/manual-sql/proj_tracker_entry_90_rollback.sql (stops while any of the new rows exist; restores the previous proj_dp_seed_scope).

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 1. Handover grouping: several accepted technologies under ONE activation, confirmed once
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists proj_trk_scope_links (
  project_id   uuid not null references proj_projects(id) on delete cascade,
  source_key   text not null check (source_key like 'tech:%' and length(source_key) between 6 and 210),
  tech_name    text not null check (length(btrim(tech_name)) between 1 and 200),
  item_id      uuid not null,
  confirmed_by uuid references auth.users(id),
  confirmed_at timestamptz not null default now(),
  primary key (project_id, source_key)
);
create index if not exists idx_proj_trk_scope_links_item on proj_trk_scope_links(item_id);

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 2. Language and verification of a requirement; an explicit "not applicable" language of an activation
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists proj_trk_line_ext (
  line_id        uuid primary key,
  project_id     uuid not null references proj_projects(id) on delete cascade,
  language       text check (language is null or language in ('en', 'ar')),
  verified_at    timestamptz,
  verified_by    uuid references auth.users(id),
  verified_note  text check (verified_note is null or length(verified_note) <= 1000),
  updated_at     timestamptz not null default now(),
  constraint proj_trk_line_ext_verified check ((verified_at is null) = (verified_by is null))
);
create index if not exists idx_proj_trk_line_ext_project on proj_trk_line_ext(project_id);

create table if not exists proj_trk_item_langs (
  item_id     uuid not null,
  project_id  uuid not null references proj_projects(id) on delete cascade,
  language    text not null check (language in ('en', 'ar')),
  applicable  boolean not null,
  set_by      uuid references auth.users(id),
  set_at      timestamptz not null default now(),
  primary key (item_id, language)
);
create index if not exists idx_proj_trk_item_langs_project on proj_trk_item_langs(project_id);

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 3. Client / agency / internal inputs: one record from request to decision
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists proj_trk_inputs (
  id                   uuid primary key default gen_random_uuid(),
  project_id           uuid not null references proj_projects(id) on delete cascade,
  item_id              uuid,
  line_id              uuid,
  title                text not null check (length(btrim(title)) between 1 and 200),
  destination          text check (destination is null or length(destination) <= 200),
  format               text check (format is null or length(format) <= 200),
  responsible_kind     text not null default 'client' check (responsible_kind in ('client', 'agency', 'internal')),
  responsible_org      text check (responsible_org is null or length(responsible_org) <= 200),
  follow_up_owner_id   uuid references auth.users(id),
  deadline             date,
  status               text not null default 'requested' check (status in ('requested', 'received', 'clarification', 'accepted', 'rejected', 'not_needed')),
  received_version     integer not null default 0 check (received_version >= 0),
  received_file_id     uuid references proj_files(id),
  received_at          timestamptz,
  received_by          uuid references auth.users(id),
  outstanding_question text check (outstanding_question is null or length(outstanding_question) <= 2000),
  decided_by           uuid references auth.users(id),
  decided_at           timestamptz,
  decision_note        text check (decision_note is null or length(decision_note) <= 2000),
  assigned_task_id     uuid references proj_tasks(id),
  version              integer not null default 1,
  client_key           text check (client_key is null or length(client_key) between 8 and 80),
  created_by           uuid references auth.users(id),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  removed_at           timestamptz,
  constraint proj_trk_inputs_received check ((received_version = 0) = (received_at is null))
);
create unique index if not exists uq_proj_trk_inputs_client_key on proj_trk_inputs(project_id, client_key) where client_key is not null;
create unique index if not exists uq_proj_trk_inputs_name on proj_trk_inputs(project_id, coalesce(item_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(title)), lower(btrim(coalesce(destination, '')))) where removed_at is null;
create index if not exists idx_proj_trk_inputs_project on proj_trk_inputs(project_id, status);

create table if not exists proj_trk_input_events (
  id          uuid primary key default gen_random_uuid(),
  input_id    uuid not null references proj_trk_inputs(id) on delete cascade,
  project_id  uuid not null references proj_projects(id) on delete cascade,
  kind        text not null check (kind in ('requested', 'received', 'question', 'feedback', 'decision', 'assignment')),
  body        text check (body is null or length(body) <= 2000),
  version_no  integer,
  file_id     uuid references proj_files(id),
  task_id     uuid references proj_tasks(id),
  client_key  text check (client_key is null or length(client_key) between 8 and 80),
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now()
);
create unique index if not exists uq_proj_trk_input_events_key on proj_trk_input_events(input_id, client_key) where client_key is not null;
create index if not exists idx_proj_trk_input_events_input on proj_trk_input_events(input_id, created_at);

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 4. One stored file, several authorised links. Ids only.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists proj_trk_file_links (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references proj_projects(id) on delete cascade,
  file_id     uuid not null references proj_files(id),
  target_type text not null check (target_type in ('item', 'line', 'input')),
  target_id   uuid not null,
  role        text not null check (role in ('reference', 'workshop_photo', 'install_evidence')),
  linked_by   uuid references auth.users(id),
  linked_at   timestamptz not null default now(),
  constraint uq_proj_trk_file_link unique (target_type, target_id, file_id, role)
);
create index if not exists idx_proj_trk_file_links_project on proj_trk_file_links(project_id, target_type, target_id);

-- Read-only to the API: every write goes through the functions below, which decide.
do $$
declare t text;
begin
  foreach t in array array['proj_trk_scope_links', 'proj_trk_line_ext', 'proj_trk_item_langs', 'proj_trk_inputs', 'proj_trk_input_events', 'proj_trk_file_links'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_select', t);
    execute format('revoke all on table %I from anon, authenticated, public', t);
  end loop;
end $$;
-- Files are listed only by the function that hides what the reader may not open, so the links, inputs and events tables have no direct select policy at all.
create policy proj_trk_scope_links_select on proj_trk_scope_links for select using (proj_can_view_details(project_id));
create policy proj_trk_line_ext_select on proj_trk_line_ext for select using (proj_can_view_details(project_id));
create policy proj_trk_item_langs_select on proj_trk_item_langs for select using (proj_can_view_details(project_id));
-- Inputs and their events hold file ids, so they have no direct select policy either: they are read only through proj_dp_os_extras, which hides what the reader may not open.
grant select on table proj_trk_scope_links, proj_trk_line_ext, proj_trk_item_langs to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- May the caller edit anything in this project's plan? The manager, or an active member who holds any section.
create or replace function proj_dp_can_edit_any(p_project_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select proj_can_manage(p_project_id)
      or (proj_is_active_member(p_project_id) and exists (select 1 from proj_dp_delegations d where d.project_id = p_project_id and d.user_id = auth.uid()));
$$;

-- May the caller change this requirement? The manager, or the delegate of its section. Returns the line's project.
create or replace function proj_dp_line_editable(p_line_id uuid, out o_project uuid, out o_item uuid, out o_section text, out o_released boolean, out o_ok boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  select l.project_id, l.item_id, l.section, l.released_at is not null into o_project, o_item, o_section, o_released from proj_dp_lines l where l.id = p_line_id and l.removed_at is null;
  o_ok := o_project is not null and proj_can_view_details(o_project) and proj_dp_can_edit_section(o_project, o_section);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 1b. Confirm the grouping of accepted technologies. p_groups: [{"item_id": uuid | null, "title": "Screen 1", "technologies": ["LED wall", "Media player"]}]
-- Retrying, or reopening the plan, adds nothing: a technology already grouped under the SAME activation is left as it is; one already grouped elsewhere is refused by name.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function proj_dp_confirm_scope_links(p_project_id uuid, p_groups jsonb, p_expected_rev integer default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v proj_projects; d proj_project_details; g jsonb; t jsonb; v_item proj_dp_items; v_title text; v_names text[]; n text; v_key text; v_have uuid; v_techs jsonb; v_match jsonb; v_qty numeric; v_sum numeric; v_all_num boolean;
  v_linked integer := 0; v_existing integer := 0; v_created integer := 0; v_out jsonb := '[]'::jsonb; v_rev integer; v_seen text[] := '{}';
begin
  v := proj_lock_project(p_project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager, a temporary project leader or a founder can confirm how the accepted scope is grouped' using errcode = '42501'; end if;
  select coalesce((select rev from proj_dp_state where project_id = v.id), 0) into v_rev;
  if p_expected_rev is not null and p_expected_rev <> v_rev then raise exception 'The plan changed since you opened it. Reload and check the grouping again' using errcode = '40001'; end if;
  if p_groups is null or jsonb_typeof(p_groups) <> 'array' or jsonb_array_length(p_groups) not between 1 and 50 then raise exception 'Choose at least one technology to group (at most 50 groups at a time)' using errcode = '22023'; end if;
  select * into d from proj_project_details where project_id = v.id;
  v_techs := case when found and jsonb_typeof(d.technologies) = 'array' then d.technologies else '[]'::jsonb end;
  -- Validate every group first, so one refused group refuses the whole batch and nothing is half grouped.
  for g in select * from jsonb_array_elements(p_groups) loop
    if jsonb_typeof(g) <> 'object' or jsonb_typeof(g->'technologies') is distinct from 'array' or jsonb_array_length(g->'technologies') not between 1 and 30 then
      raise exception 'Each group needs 1 to 30 technologies' using errcode = '22023';
    end if;
    if nullif(g->>'item_id', '') is null and length(btrim(coalesce(g->>'title', ''))) not between 1 and 200 then raise exception 'Name the activation the technologies are grouped under' using errcode = '22023'; end if;
    if nullif(g->>'item_id', '') is not null and not exists (select 1 from proj_dp_items i where i.id = (g->>'item_id')::uuid and i.project_id = v.id and i.removed_at is null) then
      raise exception 'That activation was not found in this project' using errcode = 'P0002';
    end if;
    for n in select jsonb_array_elements_text(g->'technologies') loop
      v_key := 'tech:' || lower(left(btrim(n), 200));
      if v_key = any (v_seen) then raise exception '"%" appears in more than one group', left(n, 80) using errcode = '22023'; end if;
      v_seen := v_seen || v_key;
      if not exists (select 1 from jsonb_array_elements(v_techs) x where jsonb_typeof(x) = 'object' and lower(left(btrim(coalesce(x->>'name', '')), 200)) = lower(left(btrim(n), 200))) then
        raise exception '"%" is not in the accepted handover', left(n, 80) using errcode = '22023';
      end if;
      -- A link to an activation that was removed (a draft grouping taken back) is not a live mapping: the technology is free to be grouped again.
      select sl.item_id into v_have from proj_trk_scope_links sl join proj_dp_items li on li.id = sl.item_id and li.removed_at is null where sl.project_id = v.id and sl.source_key = v_key;
      if v_have is not null and nullif(g->>'item_id', '') is not null and v_have <> (g->>'item_id')::uuid then
        raise exception '"%" is already grouped under another activation', left(n, 80) using errcode = '23514';
      end if;
      if v_have is not null and nullif(g->>'item_id', '') is null
         and not exists (select 1 from proj_dp_items i where i.id = v_have and i.removed_at is null and lower(btrim(i.zone)) = '' and lower(btrim(i.title)) = lower(btrim(coalesce(g->>'title', '')))) then
        raise exception '"%" is already grouped under another activation', left(n, 80) using errcode = '23514';
      end if;
      if v_have is null and exists (select 1 from proj_dp_items i where i.project_id = v.id and i.source_key = v_key and i.removed_at is null and (nullif(g->>'item_id', '') is null or i.id <> (g->>'item_id')::uuid)) then
        raise exception '"%" is already an activation of its own. Choose that activation to group it', left(n, 80) using errcode = '23514';
      end if;
    end loop;
  end loop;

  for g in select * from jsonb_array_elements(p_groups) loop
    v_item := null;
    if nullif(g->>'item_id', '') is not null then
      select * into v_item from proj_dp_items i where i.id = (g->>'item_id')::uuid;
    else
      v_title := left(btrim(g->>'title'), 200);
      select * into v_item from proj_dp_items i where i.project_id = v.id and i.removed_at is null and lower(btrim(i.zone)) = '' and lower(btrim(i.title)) = lower(v_title) limit 1;
      if not found then
        -- A new activation holding these technologies. Its quantity is the sum when every technology has one, else empty (the PM sets it).
        select bool_and((x->>'qty') ~ '^[0-9]{1,9}(\.[0-9]{1,3})?$'), sum(case when (x->>'qty') ~ '^[0-9]{1,9}(\.[0-9]{1,3})?$' then (x->>'qty')::numeric end)
          into v_all_num, v_sum
          from jsonb_array_elements(v_techs) x where jsonb_typeof(x) = 'object' and lower(left(btrim(coalesce(x->>'name', '')), 200)) in (select lower(left(btrim(z), 200)) from jsonb_array_elements_text(g->'technologies') z);
        v_qty := case when coalesce(v_all_num, false) and v_sum > 0 then v_sum end;
        insert into proj_dp_items (project_id, item_key, zone, title, qty, sort_order, created_by)
        values (v.id, proj_dp_next_key(v.id, 'item'), '', v_title, v_qty, (select coalesce(max(sort_order), 0) + 10 from proj_dp_items where project_id = v.id), auth.uid())
        returning * into v_item;
        v_created := v_created + 1;
      end if;
    end if;
    for n in select jsonb_array_elements_text(g->'technologies') loop
      v_key := 'tech:' || lower(left(btrim(n), 200));
      select x into v_match from jsonb_array_elements(v_techs) x where jsonb_typeof(x) = 'object' and lower(left(btrim(coalesce(x->>'name', '')), 200)) = lower(left(btrim(n), 200)) limit 1;
      insert into proj_trk_scope_links (project_id, source_key, tech_name, item_id, confirmed_by) values (v.id, v_key, left(btrim(coalesce(v_match->>'name', n)), 200), v_item.id, auth.uid())
        on conflict (project_id, source_key) do update set item_id = excluded.item_id, confirmed_by = excluded.confirmed_by, confirmed_at = now()
          where exists (select 1 from proj_dp_items ri where ri.id = proj_trk_scope_links.item_id and ri.removed_at is not null);
      if found then v_linked := v_linked + 1; else v_existing := v_existing + 1; end if;
    end loop;
    v_out := v_out || jsonb_build_array(jsonb_build_object('item_id', v_item.id, 'key', v_item.item_key, 'title', v_item.title));
  end loop;
  if v_linked > 0 or v_created > 0 then
    perform proj_dp_touch(v.id);
    perform proj_log_change(v.id, 'deliverable', v_item.id, 'accepted scope grouping', null, v_linked || ' technologies grouped', null);
  end if;
  return jsonb_build_object('linked', v_linked, 'existing', v_existing, 'created_items', v_created, 'items', v_out);
end;
$$;

-- The previous body of proj_dp_seed_scope (migration 20270104000100) plus ONE condition: a technology the PM grouped (a confirmed link) is not brought in again as its own activation.
create or replace function proj_dp_seed_scope(p_project_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v proj_projects; d proj_project_details; t jsonb; v_name text; v_key text; v_qty numeric; v_added integer := 0; v_existing integer := 0;
begin
  v := proj_lock_project(p_project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager, a temporary project leader or a founder can bring the accepted scope into the plan' using errcode = '42501'; end if;
  select * into d from proj_project_details where project_id = v.id;
  if not found or jsonb_typeof(d.technologies) <> 'array' then return jsonb_build_object('added', 0, 'existing', 0); end if;
  for t in select * from jsonb_array_elements(d.technologies) loop
    if jsonb_typeof(t) <> 'object' then continue; end if;
    v_name := left(btrim(coalesce(t->>'name', '')), 200);
    if length(v_name) = 0 then continue; end if;
    v_key := 'tech:' || lower(v_name);
    v_qty := case when (t->>'qty') ~ '^[0-9]{1,9}(\.[0-9]{1,3})?$' and (t->>'qty')::numeric > 0 then (t->>'qty')::numeric end;
    if exists (select 1 from proj_dp_items i where i.project_id = v.id and (i.source_key = v_key or (i.removed_at is null and lower(btrim(i.zone)) = '' and lower(btrim(i.title)) = lower(v_name))))
       or exists (select 1 from proj_trk_scope_links sl join proj_dp_items li on li.id = sl.item_id and li.removed_at is null where sl.project_id = v.id and sl.source_key = v_key) then
      v_existing := v_existing + 1; continue;
    end if;
    insert into proj_dp_items (project_id, item_key, zone, title, qty, sort_order, source_key, created_by)
    values (v.id, proj_dp_next_key(v.id, 'item'), '', v_name, v_qty, (select coalesce(max(sort_order), 0) + 10 from proj_dp_items where project_id = v.id), v_key, auth.uid());
    v_added := v_added + 1;
  end loop;
  if v_added > 0 then perform proj_dp_touch(v.id); end if;
  return jsonb_build_object('added', v_added, 'existing', v_existing);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 2b. Language, "not applicable" language, verification
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Tag a requirement English or Arabic (or clear it). A released requirement keeps its tag: the tag is part of what was released.
create or replace function proj_dp_set_line_language(p_line_id uuid, p_language text, p_expected text default '*')
returns jsonb language plpgsql security definer set search_path = public as $$
declare e record; v proj_projects; cur text; v_lang text := nullif(btrim(coalesce(p_language, '')), ''); l proj_dp_lines;
begin
  perform proj_require_user();
  select * into e from proj_dp_line_editable(p_line_id);
  if e.o_project is null then raise exception 'Requirement not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(e.o_project);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not e.o_ok then raise exception 'Only the Project Manager or the person this section was given to can change a requirement' using errcode = '42501'; end if;
  if v_lang is not null and v_lang not in ('en', 'ar') then raise exception 'Choose English or Arabic' using errcode = '22023'; end if;
  select * into l from proj_dp_lines where id = p_line_id;
  select language into cur from proj_trk_line_ext where line_id = p_line_id;
  if cur is not distinct from v_lang then return jsonb_build_object('id', p_line_id, 'unchanged', true); end if;
  -- The caller says which language it saw ('' = none). A different one now means someone else changed it first: refused, nothing written (retry with the same value is the unchanged answer above).
  if p_expected is distinct from '*' and cur is distinct from nullif(btrim(coalesce(p_expected, '')), '') then
    raise exception 'The language of this requirement was changed by someone else. Reload and try again' using errcode = '40001';
  end if;
  -- A released requirement (including tagging it for the first time) is the Project Manager's to label, and approved work is never relabelled: that is a correction, raised on the Tracker.
  if e.o_released and not proj_can_manage(v.id) then raise exception 'This requirement is released. Ask the Project Manager to set its language' using errcode = '42501'; end if;
  if cur is not null and exists (select 1 from proj_task_output_versions ov where ov.task_id = l.task_id and ov.status = 'approved') then
    raise exception 'This requirement has approved work, so its language cannot be changed here. Raise a correction' using errcode = '23514';
  end if;
  if v_lang is not null and exists (select 1 from proj_trk_item_langs il where il.item_id = e.o_item and il.language = v_lang and not il.applicable) then
    raise exception 'That language is marked not applicable for this activation. Mark it applicable first' using errcode = '23514';
  end if;
  insert into proj_trk_line_ext (line_id, project_id, language) values (p_line_id, v.id, v_lang)
    on conflict (line_id) do update set language = excluded.language, updated_at = now();
  perform proj_dp_touch(v.id);
  perform proj_log_change(v.id, 'deliverable', e.o_item, 'language: ' || l.line_key, coalesce(cur, 'none'), coalesce(v_lang, 'none'), null);
  return jsonb_build_object('id', p_line_id, 'language', v_lang);
end;
$$;

-- Say that a language does not apply to an activation (or that it does again). Refused while a requirement in that language still exists: remove or retag it first, so
-- "not applicable" is never a way to hide work.
create or replace function proj_dp_set_item_language(p_item_id uuid, p_language text, p_applicable boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare it proj_dp_items; v proj_projects; cur boolean;
begin
  perform proj_require_user();
  select * into it from proj_dp_items where id = p_item_id and removed_at is null;
  if not found then raise exception 'Activation not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(it.project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not proj_dp_can_edit_section(v.id, 'content') then raise exception 'Only the Project Manager or the person Content was given to can say a language does not apply' using errcode = '42501'; end if;
  if p_language not in ('en', 'ar') or p_applicable is null then raise exception 'Choose English or Arabic, and whether it applies' using errcode = '22023'; end if;
  select applicable into cur from proj_trk_item_langs where item_id = it.id and language = p_language;
  if cur is not distinct from p_applicable then return jsonb_build_object('id', it.id, 'unchanged', true); end if;
  if not p_applicable and exists (select 1 from proj_dp_lines l join proj_trk_line_ext x on x.line_id = l.id where l.item_id = it.id and l.removed_at is null and x.language = p_language) then
    raise exception 'There is still % work on this activation. Remove it or change its language first', case p_language when 'ar' then 'Arabic' else 'English' end using errcode = '23514';
  end if;
  insert into proj_trk_item_langs (item_id, project_id, language, applicable, set_by) values (it.id, v.id, p_language, p_applicable, auth.uid())
    on conflict (item_id, language) do update set applicable = excluded.applicable, set_by = excluded.set_by, set_at = now();
  perform proj_dp_touch(v.id);
  perform proj_log_change(v.id, 'deliverable', it.id, case p_language when 'ar' then 'Arabic' else 'English' end, case when coalesce(cur, true) then 'applies' else 'not applicable' end, case when p_applicable then 'applies' else 'not applicable' end, null);
  return jsonb_build_object('id', it.id, 'language', p_language, 'applicable', p_applicable);
end;
$$;

-- Verification (for example, the device test) is its own fact, by a different step than approval. It needs a released requirement whose task is done; it can be withdrawn.
create or replace function proj_dp_verify_line(p_line_id uuid, p_verified boolean, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e record; v proj_projects; l proj_dp_lines; t proj_tasks; cur timestamptz; v_stale boolean := false; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform proj_require_user();
  select * into e from proj_dp_line_editable(p_line_id);
  if e.o_project is null then raise exception 'Requirement not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(e.o_project);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not e.o_ok then raise exception 'Only the Project Manager or the person this section was given to can record a verification' using errcode = '42501'; end if;
  if p_verified is null then raise exception 'Say whether it is verified' using errcode = '22023'; end if;
  if not p_verified and not proj_can_manage(v.id) then raise exception 'Only the Project Manager can withdraw a verification' using errcode = '42501'; end if;
  select * into l from proj_dp_lines where id = p_line_id;
  select verified_at into cur from proj_trk_line_ext where line_id = p_line_id;
  -- A verification belongs to the version it was made on: a later output version or decision (an Arabic revision, for example) makes it historical and the new version needs its own.
  if cur is not null then
    select exists (select 1 from proj_task_output_versions ov where ov.task_id = l.task_id and greatest(ov.attached_at, coalesce(ov.decided_at, ov.attached_at)) > cur) into v_stale;
  end if;
  if (p_verified and cur is not null and not v_stale) or (not p_verified and cur is null) then return jsonb_build_object('id', p_line_id, 'unchanged', true); end if;
  if p_verified then
    if l.released_at is null or l.task_id is null then raise exception 'Only released work with a task can be verified' using errcode = '23514'; end if;
    select * into t from proj_tasks where id = l.task_id;
    if not found or t.status <> 'done' then raise exception 'Finish and approve the work before verifying it' using errcode = '23514'; end if;
    insert into proj_trk_line_ext (line_id, project_id, verified_at, verified_by, verified_note) values (p_line_id, v.id, now(), auth.uid(), v_note)
      on conflict (line_id) do update set verified_at = now(), verified_by = auth.uid(), verified_note = excluded.verified_note, updated_at = now();
  else
    update proj_trk_line_ext set verified_at = null, verified_by = null, verified_note = v_note, updated_at = now() where line_id = p_line_id;
  end if;
  perform proj_dp_touch(v.id);
  perform proj_log_change(v.id, 'deliverable', e.o_item, 'verified: ' || l.line_key, case when cur is null then 'not verified' when v_stale then 'verified on an earlier version' else 'verified' end, case when p_verified then 'verified' else 'not verified' end, v_note);
  return jsonb_build_object('id', p_line_id, 'verified', p_verified);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 3b. Inputs
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Create or edit. p_fields keys: title, destination, format, responsible_kind, responsible_org, follow_up_owner_id, deadline, item_id, line_id. An edit needs the expected version.
create or replace function proj_dp_save_input(p_project_id uuid, p_input_id uuid, p_fields jsonb, p_expected_version integer default null, p_client_key text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v proj_projects; x proj_trk_inputs; k text; f jsonb := coalesce(p_fields, '{}'::jsonb); v_title text; v_item uuid; v_line uuid; v_owner uuid; v_kind text; v_deadline date; v_id uuid;
begin
  perform proj_require_user();
  v := proj_lock_project(p_project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not proj_dp_can_edit_any(v.id) then raise exception 'Only the Project Manager or someone a section was given to can request or change an input' using errcode = '42501'; end if;
  if jsonb_typeof(f) <> 'object' then raise exception 'The input must be an object' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(f) loop
    if k not in ('title', 'destination', 'format', 'responsible_kind', 'responsible_org', 'follow_up_owner_id', 'deadline', 'item_id', 'line_id') then raise exception 'Unknown input field %', left(k, 40) using errcode = '22023'; end if;
  end loop;
  if p_input_id is null and p_client_key is not null then
    select * into x from proj_trk_inputs where project_id = v.id and client_key = p_client_key;
    if found then return jsonb_build_object('id', x.id, 'existing', true); end if;
  end if;
  v_item := nullif(f->>'item_id', '')::uuid;  v_line := nullif(f->>'line_id', '')::uuid;
  if v_item is not null and not exists (select 1 from proj_dp_items i where i.id = v_item and i.project_id = v.id and i.removed_at is null) then raise exception 'That activation was not found in this project' using errcode = 'P0002'; end if;
  if v_line is not null then
    select l.item_id into v_item from proj_dp_lines l where l.id = v_line and l.project_id = v.id and l.removed_at is null;
    if v_item is null then raise exception 'That requirement was not found in this project' using errcode = 'P0002'; end if;
  end if;
  v_owner := nullif(f->>'follow_up_owner_id', '')::uuid;
  if v_owner is not null and not proj_dp_active_member(v.id, v_owner) then raise exception 'The follow-up owner must be on this project' using errcode = '22023'; end if;
  v_kind := coalesce(nullif(f->>'responsible_kind', ''), case when p_input_id is null then 'client' end);
  if v_kind is not null and v_kind not in ('client', 'agency', 'internal') then raise exception 'Choose client, agency or internal' using errcode = '22023'; end if;
  v_deadline := nullif(f->>'deadline', '')::date;

  if p_input_id is null then
    v_title := left(btrim(coalesce(f->>'title', '')), 200);
    if length(v_title) = 0 then raise exception 'Say what is needed (for example "Arabic logo, vector")' using errcode = '22023'; end if;
    select * into x from proj_trk_inputs i where i.project_id = v.id and i.removed_at is null and coalesce(i.item_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(v_item, '00000000-0000-0000-0000-000000000000'::uuid)
      and lower(btrim(i.title)) = lower(v_title) and lower(btrim(coalesce(i.destination, ''))) = lower(btrim(coalesce(f->>'destination', '')));
    if found then return jsonb_build_object('id', x.id, 'existing', true); end if;
    insert into proj_trk_inputs (project_id, item_id, line_id, title, destination, format, responsible_kind, responsible_org, follow_up_owner_id, deadline, client_key, created_by)
    values (v.id, v_item, v_line, v_title, nullif(left(btrim(coalesce(f->>'destination', '')), 200), ''), nullif(left(btrim(coalesce(f->>'format', '')), 200), ''), v_kind,
            nullif(left(btrim(coalesce(f->>'responsible_org', '')), 200), ''), v_owner, v_deadline, p_client_key, auth.uid())
    returning id into v_id;
    insert into proj_trk_input_events (input_id, project_id, kind, body, created_by) values (v_id, v.id, 'requested', v_title, auth.uid());
    perform proj_dp_touch(v.id);
    return jsonb_build_object('id', v_id, 'created', true);
  end if;

  select * into x from proj_trk_inputs where id = p_input_id and project_id = v.id and removed_at is null for update;
  if not found then raise exception 'Input not found' using errcode = 'P0002'; end if;
  perform proj_check_version(x.version, p_expected_version);
  update proj_trk_inputs set
    title = case when f ? 'title' then coalesce(nullif(left(btrim(f->>'title'), 200), ''), title) else title end,
    destination = case when f ? 'destination' then nullif(left(btrim(coalesce(f->>'destination', '')), 200), '') else destination end,
    format = case when f ? 'format' then nullif(left(btrim(coalesce(f->>'format', '')), 200), '') else format end,
    responsible_kind = coalesce(v_kind, responsible_kind),
    responsible_org = case when f ? 'responsible_org' then nullif(left(btrim(coalesce(f->>'responsible_org', '')), 200), '') else responsible_org end,
    follow_up_owner_id = case when f ? 'follow_up_owner_id' then v_owner else follow_up_owner_id end,
    deadline = case when f ? 'deadline' then v_deadline else deadline end,
    item_id = case when f ? 'item_id' or f ? 'line_id' then v_item else item_id end,
    line_id = case when f ? 'line_id' then v_line else line_id end,
    version = version + 1, updated_at = now()
  where id = x.id;
  perform proj_dp_touch(v.id);
  return jsonb_build_object('id', x.id, 'updated', true);
end;
$$;

-- Record what arrived. Each receipt is a new received version; a retry with the same client key adds none. Whoever may edit the plan, or the named follow-up owner, may do it.
create or replace function proj_dp_receive_input(p_input_id uuid, p_file_id uuid default null, p_note text default null, p_expected_version integer default null, p_client_key text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x proj_trk_inputs; v proj_projects; v_no integer; v_ex proj_trk_input_events; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform proj_require_user();
  select * into x from proj_trk_inputs where id = p_input_id and removed_at is null for update;
  if not found then raise exception 'Input not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(x.project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not (coalesce(proj_dp_can_edit_any(v.id), false) or coalesce(x.follow_up_owner_id = auth.uid(), false)) then raise exception 'Only the Project Manager, a section lead or the follow-up owner can record what was received' using errcode = '42501'; end if;
  if p_client_key is not null then
    select * into v_ex from proj_trk_input_events where input_id = x.id and client_key = p_client_key;
    if found then return jsonb_build_object('id', x.id, 'version_no', v_ex.version_no, 'existing', true); end if;
  end if;
  select * into x from proj_trk_inputs where id = p_input_id for update;
  perform proj_check_version(x.version, p_expected_version);
  if x.status in ('accepted', 'not_needed') then raise exception 'This input is already %. Reopen it before recording another version', replace(x.status, '_', ' ') using errcode = '23514'; end if;
  if p_file_id is null and v_note is null then raise exception 'Attach the file that arrived, or say what was received' using errcode = '22023'; end if;
  if p_file_id is not null and not proj_file_usable(p_file_id, v.id) then raise exception 'That file is not available to you in this project' using errcode = '42501'; end if;
  v_no := x.received_version + 1;
  update proj_trk_inputs set status = 'received', received_version = v_no, received_file_id = p_file_id, received_at = now(), received_by = auth.uid(),
         outstanding_question = null, version = version + 1, updated_at = now() where id = x.id;
  insert into proj_trk_input_events (input_id, project_id, kind, body, version_no, file_id, client_key, created_by) values (x.id, v.id, 'received', v_note, v_no, p_file_id, p_client_key, auth.uid());
  perform proj_dp_touch(v.id);
  return jsonb_build_object('id', x.id, 'version_no', v_no, 'created', true);
end;
$$;

-- Decide the RECEIVED version: accept it, reject it, or ask a question (an outstanding question keeps the input open and names who must answer).
-- Also reopen (p_decision 'requested') an accepted or rejected input, and mark one not needed. Needs the Project Manager or a section lead; never the person who recorded the receipt.
create or replace function proj_dp_decide_input(p_input_id uuid, p_decision text, p_note text default null, p_expected_version integer default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x proj_trk_inputs; v proj_projects; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform proj_require_user();
  if p_decision not in ('accepted', 'rejected', 'clarification', 'requested', 'not_needed') then raise exception 'Choose accept, reject, ask a question, reopen or not needed' using errcode = '22023'; end if;
  select * into x from proj_trk_inputs where id = p_input_id and removed_at is null for update;
  if not found then raise exception 'Input not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(x.project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not proj_dp_can_edit_any(v.id) then raise exception 'Only the Project Manager or a section lead can decide an input' using errcode = '42501'; end if;
  perform proj_check_version(x.version, p_expected_version);
  if x.status = p_decision then return jsonb_build_object('id', x.id, 'unchanged', true); end if;
  if p_decision in ('accepted', 'rejected', 'clarification') and x.status <> 'received' then raise exception 'There is nothing received to decide yet' using errcode = '23514'; end if;
  if p_decision in ('rejected', 'clarification') and v_note is null then raise exception 'Say what is wrong, or what question needs an answer' using errcode = '22023'; end if;
  if p_decision = 'accepted' and x.received_by = auth.uid() and not proj_can_manage(v.id) then raise exception 'Someone other than the person who recorded the receipt decides it' using errcode = '42501'; end if;
  update proj_trk_inputs set status = p_decision, decided_by = case when p_decision in ('accepted', 'rejected', 'not_needed') then auth.uid() end, decided_at = case when p_decision in ('accepted', 'rejected', 'not_needed') then now() end,
         decision_note = case when p_decision in ('accepted', 'rejected', 'not_needed') then v_note end, outstanding_question = case when p_decision = 'clarification' then v_note end,
         version = version + 1, updated_at = now() where id = x.id;
  insert into proj_trk_input_events (input_id, project_id, kind, body, version_no, created_by) values (x.id, v.id, case when p_decision = 'clarification' then 'question' else 'decision' end, coalesce(v_note, p_decision), x.received_version, auth.uid());
  perform proj_dp_touch(v.id);
  return jsonb_build_object('id', x.id, 'status', p_decision);
end;
$$;

-- Dated feedback on an input, optionally with the task it resulted in (an existing task of this project: the assignment itself stays in Work).
create or replace function proj_dp_add_input_feedback(p_input_id uuid, p_body text, p_task_id uuid default null, p_client_key text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x proj_trk_inputs; v proj_projects; v_body text := nullif(btrim(coalesce(p_body, '')), ''); v_ex proj_trk_input_events;
begin
  perform proj_require_user();
  select * into x from proj_trk_inputs where id = p_input_id and removed_at is null for update;
  if not found then raise exception 'Input not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(x.project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not (coalesce(proj_dp_can_edit_any(v.id), false) or coalesce(x.follow_up_owner_id = auth.uid(), false)) then raise exception 'Only the Project Manager, a section lead or the follow-up owner can record feedback' using errcode = '42501'; end if;
  if p_client_key is not null then
    select * into v_ex from proj_trk_input_events where input_id = x.id and client_key = p_client_key;
    if found then return jsonb_build_object('id', v_ex.id, 'existing', true); end if;
  end if;
  if v_body is null and p_task_id is null then raise exception 'Write the feedback, or choose the task it led to' using errcode = '22023'; end if;
  if p_task_id is not null and not exists (select 1 from proj_tasks t where t.id = p_task_id and t.project_id = v.id) then raise exception 'That task is not in this project' using errcode = 'P0002'; end if;
  insert into proj_trk_input_events (input_id, project_id, kind, body, task_id, version_no, client_key, created_by) values (x.id, v.id, case when p_task_id is not null then 'assignment' else 'feedback' end, v_body, p_task_id, x.received_version, p_client_key, auth.uid());
  if p_task_id is not null then update proj_trk_inputs set assigned_task_id = p_task_id, version = version + 1, updated_at = now() where id = x.id; end if;
  perform proj_dp_touch(v.id);
  return jsonb_build_object('id', x.id, 'created', true);
end;
$$;

create or replace function proj_dp_remove_input(p_input_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x proj_trk_inputs; v proj_projects;
begin
  perform proj_require_user();
  select * into x from proj_trk_inputs where id = p_input_id and removed_at is null for update;
  if not found then raise exception 'Input not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(x.project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager can remove an input' using errcode = '42501'; end if;
  if x.received_version > 0 then raise exception 'Something was already received for this input. Mark it not needed instead, so the history stays' using errcode = '23514'; end if;
  update proj_trk_inputs set removed_at = now(), version = version + 1, updated_at = now() where id = x.id;
  perform proj_dp_touch(v.id);
  return jsonb_build_object('id', x.id, 'removed', true);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 4b. Link an existing file to an activation, a requirement or an input. Idempotent. Ids only.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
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
  if not proj_file_usable(p_file_id, v.id) then raise exception 'That file is not available to you in this project' using errcode = '42501'; end if;
  insert into proj_trk_file_links (project_id, file_id, target_type, target_id, role, linked_by) values (v.id, p_file_id, p_target_type, p_target_id, p_role, auth.uid())
    on conflict (target_type, target_id, file_id, role) do nothing returning id into v_id;
  v_new := v_id is not null;
  if not v_new then select id into v_id from proj_trk_file_links where target_type = p_target_type and target_id = p_target_id and file_id = p_file_id and role = p_role; end if;
  return jsonb_build_object('id', v_id, case when v_new then 'created' else 'existing' end, true);
end;
$$;

create or replace function proj_dp_unlink_file(p_link_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare k proj_trk_file_links; v proj_projects; v_ok boolean;
begin
  perform proj_require_user();
  select * into k from proj_trk_file_links where id = p_link_id;
  if not found then raise exception 'You cannot change this file link' using errcode = '42501'; end if;
  v := proj_lock_project(k.project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  v_ok := proj_can_manage(v.id) or (k.linked_by = auth.uid() and proj_dp_can_edit_any(v.id));
  if not v_ok then raise exception 'You cannot change this file link' using errcode = '42501'; end if;
  delete from proj_trk_file_links where id = k.id;   -- only the link: the stored file and its other links stay
  return jsonb_build_object('id', k.id, 'removed', true);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- 5. ONE bounded read for everything this release adds. A file the reader may not open is not listed at all (no name, no type, no count).
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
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
      join proj_files f on f.id = k.file_id and f.deleted_at is null and proj_file_usable(f.id, p_project_id)), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
revoke all on function
  proj_dp_can_edit_any(uuid), proj_dp_line_editable(uuid), proj_dp_confirm_scope_links(uuid, jsonb, integer), proj_dp_seed_scope(uuid), proj_dp_set_line_language(uuid, text, text),
  proj_dp_set_item_language(uuid, text, boolean), proj_dp_verify_line(uuid, boolean, text), proj_dp_save_input(uuid, uuid, jsonb, integer, text),
  proj_dp_receive_input(uuid, uuid, text, integer, text), proj_dp_decide_input(uuid, text, text, integer), proj_dp_add_input_feedback(uuid, text, uuid, text), proj_dp_remove_input(uuid),
  proj_dp_link_file(uuid, text, uuid, uuid, text), proj_dp_unlink_file(uuid), proj_dp_os_extras(uuid)
  from public, anon, authenticated;
grant execute on function
  proj_dp_confirm_scope_links(uuid, jsonb, integer), proj_dp_seed_scope(uuid), proj_dp_set_line_language(uuid, text, text), proj_dp_set_item_language(uuid, text, boolean), proj_dp_verify_line(uuid, boolean, text),
  proj_dp_save_input(uuid, uuid, jsonb, integer, text), proj_dp_receive_input(uuid, uuid, text, integer, text), proj_dp_decide_input(uuid, text, text, integer),
  proj_dp_add_input_feedback(uuid, text, uuid, text), proj_dp_remove_input(uuid), proj_dp_link_file(uuid, text, uuid, uuid, text), proj_dp_unlink_file(uuid), proj_dp_os_extras(uuid)
  to authenticated;
