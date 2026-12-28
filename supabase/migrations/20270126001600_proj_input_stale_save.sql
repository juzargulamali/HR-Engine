-- R3 correction PROJ-14 (row 104). A stale edit of a client input must be refused once, not retried for ever.
--
-- The three client-input writes used proj_check_version, which raises SQLSTATE 40001. PostgREST treats 40001 as a transient serialization failure and runs the
-- transaction again; a version check can never pass on a retry, so the request did not answer (the app showed a timeout) while the database kept working.
-- These three now raise 55000 (the same choice as 20270126001200) from their own small check. The comparison still happens AFTER the input row is locked.
-- Receive and Decide also take the project lock before the input lock, as Save does: in the old order a Save racing either of them deadlocked (40P01).
-- Nothing else changes: same signatures, same owners, same grants, same permissions. proj_check_version and its other callers are untouched, and a genuine
-- serialization failure or deadlock from the database itself is still reported with its own code.
-- Additive and repeatable. Safe in either order with the web build: an older build shows the database sentence as written.

create or replace function proj_dp_check_input_version(p_current integer, p_expected integer)
returns void language plpgsql immutable set search_path = public as $$
begin
  if p_expected is not null and p_expected <> p_current then
    raise exception 'This input was changed by someone else. Reload and try again' using errcode = '55000';
  end if;
end;
$$;
revoke all on function proj_dp_check_input_version(integer, integer) from public, anon, authenticated;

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
  perform proj_dp_check_input_version(x.version, p_expected_version);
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

create or replace function proj_dp_receive_input(p_input_id uuid, p_file_id uuid default null, p_note text default null, p_expected_version integer default null, p_client_key text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x proj_trk_inputs; v proj_projects; v_no integer; v_ex proj_trk_input_events; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform proj_require_user();
  -- project first, then the input: the order Save uses, so the two can never wait on each other
  perform proj_lock_project(i.project_id) from proj_trk_inputs i where i.id = p_input_id and i.removed_at is null;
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
  perform proj_dp_check_input_version(x.version, p_expected_version);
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

create or replace function proj_dp_decide_input(p_input_id uuid, p_decision text, p_note text default null, p_expected_version integer default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x proj_trk_inputs; v proj_projects; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform proj_require_user();
  if p_decision not in ('accepted', 'rejected', 'clarification', 'requested', 'not_needed') then raise exception 'Choose accept, reject, ask a question, reopen or not needed' using errcode = '22023'; end if;
  -- project first, then the input: the order Save uses, so the two can never wait on each other
  perform proj_lock_project(i.project_id) from proj_trk_inputs i where i.id = p_input_id and i.removed_at is null;
  select * into x from proj_trk_inputs where id = p_input_id and removed_at is null for update;
  if not found then raise exception 'Input not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(x.project_id);
  perform proj_require_member_or_founder(v);
  perform proj_require_open_project(v);
  if not proj_dp_can_edit_any(v.id) then raise exception 'Only the Project Manager or a section lead can decide an input' using errcode = '42501'; end if;
  perform proj_dp_check_input_version(x.version, p_expected_version);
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
