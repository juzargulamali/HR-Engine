-- WRITES. OWNER-RUN ROLLBACK of 20270120000400_proj_tracker_entry_languages_inputs_media.sql. Safe to run twice. Deploy the app from before this release FIRST (it calls these functions).
-- It STOPS while any grouping, language tag, input, input event or file link exists: export those first (select * from each proj_trk_ table) and delete them on purpose.
-- It then restores the previous body of proj_dp_seed_scope (migration 20270104000100), drops the new functions and the six tables. Activations, requirements, tasks, files,
-- output versions and equipment are never touched; a stored file stays stored.
begin;
do $$
begin
  if to_regclass('public.proj_trk_scope_links') is not null then
    if exists (select 1 from proj_trk_scope_links) then raise exception 'STOP: grouped technologies exist. Export and delete them first.'; end if;
  end if;
  if to_regclass('public.proj_trk_line_ext') is not null then
    if exists (select 1 from proj_trk_line_ext) then raise exception 'STOP: language tags or verifications exist. Export and delete them first.'; end if;
  end if;
  if to_regclass('public.proj_trk_item_langs') is not null then
    if exists (select 1 from proj_trk_item_langs) then raise exception 'STOP: not-applicable languages exist. Export and delete them first.'; end if;
  end if;
  if to_regclass('public.proj_trk_inputs') is not null then
    if exists (select 1 from proj_trk_inputs) then raise exception 'STOP: inputs exist. Export and delete them first.'; end if;
  end if;
  if to_regclass('public.proj_trk_input_events') is not null then
    if exists (select 1 from proj_trk_input_events) then raise exception 'STOP: input history exists. Export and delete it first.'; end if;
  end if;
  if to_regclass('public.proj_trk_file_links') is not null then
    if exists (select 1 from proj_trk_file_links) then raise exception 'STOP: file links exist. Export and delete them first (the files themselves stay).'; end if;
  end if;
end $$;

drop function if exists proj_dp_os_extras(uuid);
drop function if exists proj_dp_unlink_file(uuid);
drop function if exists proj_dp_link_file(uuid, text, uuid, uuid, text);
drop function if exists proj_dp_remove_input(uuid);
drop function if exists proj_dp_add_input_feedback(uuid, text, uuid, text);
drop function if exists proj_dp_decide_input(uuid, text, text, integer);
drop function if exists proj_dp_receive_input(uuid, uuid, text, integer, text);
drop function if exists proj_dp_save_input(uuid, uuid, jsonb, integer, text);
drop function if exists proj_dp_verify_line(uuid, boolean, text);
drop function if exists proj_dp_set_item_language(uuid, text, boolean);
drop function if exists proj_dp_set_line_language(uuid, text, text);
drop function if exists proj_dp_confirm_scope_links(uuid, jsonb, integer);
drop function if exists proj_dp_line_editable(uuid);
drop function if exists proj_dp_can_edit_any(uuid);
drop table if exists proj_trk_input_events;
drop table if exists proj_trk_inputs;
drop table if exists proj_trk_file_links;
drop table if exists proj_trk_item_langs;
drop table if exists proj_trk_line_ext;
drop table if exists proj_trk_scope_links;

-- The previous body of proj_dp_seed_scope (20270104000100).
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
    if exists (select 1 from proj_dp_items i where i.project_id = v.id and (i.source_key = v_key or (i.removed_at is null and lower(btrim(i.zone)) = '' and lower(btrim(i.title)) = lower(v_name)))) then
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
revoke all on function proj_dp_seed_scope(uuid) from public, anon, authenticated;
grant execute on function proj_dp_seed_scope(uuid) to authenticated;
commit;
