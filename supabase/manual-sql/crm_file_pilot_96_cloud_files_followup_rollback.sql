-- OWNER-RUN. CHANGES THE DATABASE. GUARDED ROLLBACK of migration 20270126000300 (Microsoft file management follow-up, install-order row 91). Read this whole header first.
-- DISPOSABLE-ONLY NOTE: the repository's deliberate failure and rollback trials of this pack (refusals, a clean rollback, a reinstall) were run on disposable local databases only; never rehearse them on a shared database. The rollback does NOT put back the service_role execute grants that row 91 removed (stricter, deliberate).
--
-- WHAT IT DOES: restores the exact function bodies that were installed before row 91 (crm_file_cloud_states from 20270124000600, proj_dp_link_file and proj_dp_os_extras from 20270120000400, crm_cloud_file_record from
-- 20270126000100: signatures, owners and grants are unchanged) and drops what row 91 added (proj_file_plan_usable, proj_plan_file_choices, crm_cloud_observe). It changes no row: observations that row 91 recorded in
-- file_item_refs and every file reference, plan link and audit row stay as they are. Row 89 (and the restricted pilot) are untouched.
-- IT REFUSES (changes nothing) in each of these cases, all checked in ONE transaction that first LOCKS the settings table and the plan-links table:
--   (a) cloud files (pack 47) are switched ON for ANY company, even when no plan attachment exists: the restored plan functions would be live under an active switch, and the owner must switch OFF first (pack 47 OFF or pack 48);
--   (b) ANY delivery-plan attachment of a Microsoft file exists, including attachments the person running this cannot see (all rows are counted, not only the visible ones), because the restored plan reader would silently stop listing it.
-- Keep the migration and switch Microsoft file management off instead (pack 47 or 48): that is the safe way back (forward recovery). Nothing is ever deleted to get past a refusal: not a link, not evidence, not an audit row.
-- CONCURRENCY: the lock is taken before the checks and held until the end, so a pack 47 ON (which row-locks the same settings table first) or a new plan attachment that is in flight is waited for and then SEEN by the checks;
-- nothing can switch cloud files ON, and pack 47 cannot pass its follow-up check, between the checks and the rollback. If another owner session holds the lock longer than 20 seconds this pack stops with a timeout and changes nothing.
-- AFTER IT RAN: pack 47 ON refuses (the follow-up is no longer installed). To bring the plan route back, apply migration 20270126000300 again (it is idempotent), run pack 41 (all ok), then switch on with pack 47.
-- ORDER OF USE (combined candidate): row 92 first (fm1_90_rollback.sql, clean installs only), THEN this pack; this pack refuses while any row 92 object exists. If pack 95 (the row 89 rollback) is ever to run, run THIS pack first. Pack 95 refuses while row 91 is installed, and after pack 43 it refuses for good (permanent audit); that is unchanged. Run the whole file in one go.
begin;
set local lock_timeout = '20s';
set local row_security = off;       -- count every row, never only the rows this role may see (it stops with an error instead of silently filtering)
lock table public.file_integration_settings in exclusive mode;
lock table public.proj_trk_file_links in share mode;
do $$
declare v_n bigint;
begin
  -- COMBINED INTEGRATION (local candidate): row 92 (FM1 job folders and FM2 file accountability) reads this migration's plan functions and its own preflights and verifiers expect them. Any fm1_ / fm2_ table or function, whole or partial, blocks this pack.
  select (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname ~ '^fm[12]_') + (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^fm[12]_') into v_n;
  if v_n > 0 then raise exception 'REFUSED: the row 92 migration 20270126000400 (job folders and file accountability) is installed or only partly present (% fm1_/fm2_ objects). Roll row 92 back FIRST with fm1_90_rollback.sql (clean installs only; it refuses after first use, then use forward recovery and keep this migration). Nothing changed.', v_n; end if;
  if to_regprocedure('public.proj_file_plan_usable(uuid,uuid)') is null then raise exception 'REFUSED: migration 20270126000300 is not installed, so there is nothing to roll back. Nothing changed.'; end if;
  select count(*) into v_n from public.file_integration_settings where cloud_files_enabled;
  if v_n > 0 then raise exception 'REFUSED: Microsoft cloud files are switched ON for % company(ies). Switch them OFF first (pack 47 OFF, or the emergency pack 48), then run this again. Nothing changed.', v_n; end if;
  select count(*) into v_n from public.proj_trk_file_links l join public.proj_files f on f.id = l.file_id where f.kind = 'cloud';
  if v_n > 0 then raise exception 'REFUSED: % delivery-plan attachment(s) of Microsoft files exist (all projects counted, including ones you cannot see); rolling back would hide them from the plan. Use forward recovery instead (switch Microsoft file management off and keep the migration). Nothing changed.', v_n; end if;
end $$;

-- ---- 1. old function bodies ----
-- crm_file_cloud_states: from 20270124000600_enquiry_file_requests.sql
create or replace function crm_file_cloud_states(p_opportunity uuid)
returns table (file_id uuid, state text, observed_at timestamptz)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not crm_handover_can_read(p_opportunity) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return query
    select c.file_id,
           case when r.id is null or r.state <> 'matched' then 'missing' when r.observed_version is distinct from c.version_id then 'changed' else 'current' end,
           r.observed_at
    from crm_file_cloud_items c join crm_files f on f.id = c.file_id and f.deleted_at is null and f.opportunity_id = p_opportunity
    left join file_item_refs r on r.workspace_id = c.workspace_id and r.drive_item_id = c.drive_item_id;
end;
$$;
revoke all on function crm_file_cloud_states(uuid) from public, anon;
grant execute on function crm_file_cloud_states(uuid) to authenticated;

-- proj_dp_link_file: from 20270120000400_proj_tracker_entry_languages_inputs_media.sql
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

-- proj_dp_os_extras: from 20270120000400_proj_tracker_entry_languages_inputs_media.sql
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

-- crm_cloud_file_record: from 20270126000100_microsoft_file_management.sql
create or replace function crm_cloud_file_record(p_actor uuid, p_workspace uuid, p_item text, p_revision text, p_etag text, p_name text, p_size bigint, p_mime text, p_purpose text default 'other', p_origin text default 'selected', p_label text default null)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; o crm_opportunities; v_id uuid;
begin
  perform file_act_as(p_actor);
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'enquiry';
  if not found then raise exception 'That folder does not belong to an enquiry' using errcode = '23514'; end if;
  perform file_cloud_require('enquiry', w.scope_id, false);
  select * into o from crm_opportunities where id = w.scope_id;
  if not found or not crm_handover_can_read(o.id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if o.stage = 'lost' then raise exception 'A lost opportunity can no longer be updated' using errcode = '23514'; end if;
  if p_purpose not in ('brief', 'other') then raise exception 'Purchase orders, proposals, quotations and authorising e-mails stay in the normal Sales store, never in Microsoft' using errcode = '23514'; end if;
  if p_origin not in ('uploaded', 'selected') then raise exception 'Unknown origin' using errcode = '22023'; end if;
  if not cloud_file_name_valid(p_name) then raise exception 'That file name or type is not allowed. Ask the owner to add this type if it is needed' using errcode = '22023'; end if;
  if p_item is null or length(p_item) not between 1 and 200 or p_revision is null or length(p_revision) not between 1 and 200 or p_etag is null or length(p_etag) not between 1 and 200 then
    raise exception 'The file could not be recorded' using errcode = '22023';
  end if;
  if p_size is not null and p_size < 0 then raise exception 'The file size is not valid' using errcode = '22023'; end if;
  select id into v_id from crm_files where kind = 'cloud' and cloud_workspace_id = w.id and cloud_item_id = p_item and cloud_revision = p_revision and deleted_at is null;
  if v_id is not null then return v_id; end if;
  insert into crm_files (opportunity_id, company_id, kind, label, original_name, mime_type, size_bytes, purpose, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin)
  values (o.id, o.company_id, 'cloud', nullif(left(btrim(coalesce(p_label, '')), 200), ''), p_name, nullif(btrim(coalesce(p_mime, '')), ''), p_size, p_purpose, p_actor, w.id, p_item, p_revision, p_etag, p_origin)
  on conflict (cloud_workspace_id, cloud_item_id, cloud_revision) where kind = 'cloud' and deleted_at is null do nothing returning id into v_id;
  if v_id is null then select id into v_id from crm_files where kind = 'cloud' and cloud_workspace_id = w.id and cloud_item_id = p_item and cloud_revision = p_revision and deleted_at is null; else
    perform crm_log_event(o.id, o.company_id, 'file', null, 'file: ' || coalesce(nullif(left(btrim(coalesce(p_label, '')), 200), ''), p_name));
  end if;
  return v_id;
end;
$$;

-- ---- 2. what row 91 added ----
drop function if exists public.proj_plan_file_choices(uuid);
drop function if exists public.proj_file_plan_usable(uuid, uuid);
drop function if exists public.crm_cloud_observe(uuid, text, text, text, text, bigint, uuid, boolean);

commit;
select 'rolled back: migration 20270126000300 is removed; run pack 41 only after installing it again' as result;
