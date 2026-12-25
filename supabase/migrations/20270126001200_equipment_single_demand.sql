-- Batch 2, row 100. One equipment requirement stays one (PROJ-01 / PROJ-05 / INVOPS-02/03 groundwork).
--
-- 1. proj_dp_release: a plan hardware line that came from an accepted-handover technology (plan row source_key 'tech:<name>') and names the same stock item as an
--    imported request line of that technology is LINKED to that line instead of adding a second one (six stay six; a quantity revised in the plan follows to the
--    request line while it is still a draft). Anything not provable that way stays a separate requirement, so a second independent six gives twelve.
--    A retired stock item now names the exact plan line and releases nothing.
-- 2. inv_import_handover_internal: a late import (Inventory switched on after the Tracker was released) skips the imported lines the plan already released.
-- 3. proj_dp_declare_same: the explicit, single-line way for the Project Manager to say "this plan line and that request line are the same requirement" when the
--    relationship cannot be inferred. Nothing is merged or removed unless the Project Manager asks, and never once the warehouse has the request.
-- Additive: create or replace of existing functions (ACLs unchanged) plus one new function.

create or replace function proj_dp_release(p_project_id uuid, p_item_ids uuid[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v proj_projects; it proj_dp_items; ln proj_dp_lines;
  v_tasks integer := 0; v_equipment integer := 0; v_already integer := 0; v_external integer := 0; v_deps integer := 0; v_skipped jsonb := '[]'::jsonb;
  v_task uuid; v_request uuid; v_req_line uuid; v_assignee uuid; v_due date; v_title text; v_route text; v_want uuid[]; v_have uuid[];
  v_shared uuid; v_shared_qty numeric; v_linked integer := 0; v_iname text; v_istatus text; v_cands integer; v_siblings integer; v_ambiguous jsonb := '[]'::jsonb;
begin
  v := proj_lock_project(p_project_id);
  perform proj_require_open_project(v);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager, a temporary project leader or a founder can release the plan' using errcode = '42501'; end if;

  for it in select * from proj_dp_items i where i.project_id = v.id and i.removed_at is null and (p_item_ids is null or i.id = any (p_item_ids)) order by i.sort_order, i.item_key loop
    for ln in select * from proj_dp_lines l where l.item_id = it.id and l.removed_at is null order by l.sort_order, l.line_key for update loop
      if ln.released_at is not null then v_already := v_already + 1; continue; end if;
      v_due := coalesce(ln.needed_by, it.needed_by);
      if ln.section = 'hardware' then
        v_route := coalesce(ln.supply_route, 'inventory');
        if v_route <> 'inventory' then
          -- Bought, rented or supplied by the client: followed in the plan, never a Warehouse request.
          v_external := v_external + 1; continue;
        end if;
        if ln.inv_item_id is null then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'Choose the stock item for this hardware line first'); continue;
        end if;
        if to_regclass('public.inv_requests') is null then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'Inventory is not installed here'); continue;
        end if;
        -- The same requirement may already be requested from the accepted handover. That is provable only through the plan row that was brought in FROM that technology
        -- (source_key 'tech:<name>'), the same stock item, and an imported request line of that technology that no plan line owns yet. A matching item, label, quantity or date
        -- alone never proves it: such a line stays a separate requirement (see proj_dp_declare_same for the explicit choice).
        v_shared := null;
        if it.source_key like 'tech:%' then
          -- ONE-TO-ONE only: exactly one imported request line of that technology and stock item that no plan line owns, AND exactly one plan line of that technology and
          -- stock item (released or not: a sibling already released as its own requirement still makes the pair ambiguous). Two of either is ambiguous: nothing is linked, nothing is discarded, the plan line is released as its own requirement (the safe default)
          -- and it is reported so the Project Manager can say "Same requirement" for the pair that really is one.
          execute $q$select count(*) from inv_request_lines l join inv_requests q on q.id = l.request_id
                      where q.project_id = $1 and q.source = 'sales_handover' and q.status <> 'cancelled' and l.status = 'open' and l.item_id = $2
                        and l.technology_snapshot is not null and lower(btrim(l.technology_snapshot->>'name')) = $3
                        and not exists (select 1 from proj_dp_lines x where x.request_line_id = l.id)$q$ into v_cands using v.id, ln.inv_item_id, substr(it.source_key, 6);
          select count(*) into v_siblings from proj_dp_lines x join proj_dp_items xi on xi.id = x.item_id
           where x.project_id = v.id and x.removed_at is null and x.section = 'hardware' and coalesce(x.supply_route, 'inventory') = 'inventory'
             and x.inv_item_id = ln.inv_item_id and xi.removed_at is null and xi.source_key = it.source_key;
          if v_cands = 1 and v_siblings = 1 then
            execute $q$select l.id, l.qty from inv_request_lines l join inv_requests q on q.id = l.request_id
                        where q.project_id = $1 and q.source = 'sales_handover' and q.status <> 'cancelled' and l.status = 'open' and l.item_id = $2
                          and l.technology_snapshot is not null and lower(btrim(l.technology_snapshot->>'name')) = $3
                          and not exists (select 1 from proj_dp_lines x where x.request_line_id = l.id)
                        order by l.sort_order, l.id limit 1 for update of l$q$
              into v_shared, v_shared_qty using v.id, ln.inv_item_id, substr(it.source_key, 6);
          elsif v_cands >= 1 then
            v_ambiguous := v_ambiguous || jsonb_build_object('line', ln.line_key, 'line_id', ln.id, 'reason', 'More than one line could be the same requirement, so nothing was linked. Both are kept. If two of them are one requirement, choose Same requirement on the plan line.');
          end if;
        end if;
        if v_shared is not null then
          if ln.qty is not null and ln.qty <> v_shared_qty then
            if proj_dp_line_booked(v_shared) then
              v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', format('This is already requested from the accepted handover, and the warehouse has it at %s. Change the quantity on the Equipment tab, or make the plan match', v_shared_qty::text));
              continue;
            end if;
            execute 'select inv_update_request_line($1, $2)' using v_shared, ln.qty;
          end if;
          update proj_dp_lines set request_line_id = v_shared, released_at = now(), updated_at = now() where id = ln.id;
          v_linked := v_linked + 1;
          continue;
        end if;
        execute 'select name, status from inv_items where id = $1' into v_iname, v_istatus using ln.inv_item_id;
        if v_istatus = 'retired' then
          -- Nothing is released (this whole call is one transaction); the saved plan is untouched.
          raise exception 'Line % (%): the stock item "%" is retired, so nothing was released. Choose another stock item for that line, then release again.', ln.line_key, left(ln.description, 60), v_iname
            using errcode = '23514', detail = ln.line_key;
        end if;
        if v_request is null then
          execute 'select id from inv_requests where project_id = $1 and status = ''draft'' order by (source = ''sales_handover'') desc, created_at desc limit 1' into v_request using v.id;
          if v_request is null then
            execute 'select inv_create_request(''project'', $1, null, $2)' into v_request using v.id, 'Delivery plan';
          end if;
        end if;
        execute 'select inv_add_request_line($1, $2, $3, $4)' into v_req_line using v_request, ln.inv_item_id, coalesce(ln.qty, 1), left(it.item_key || ' ' || it.title || ': ' || ln.description, 500);
        update proj_dp_lines set request_line_id = v_req_line, released_at = now(), updated_at = now() where id = ln.id;
        v_equipment := v_equipment + 1;
      else
        v_assignee := coalesce(ln.assignee_id, it.owner_id);
        if v_assignee is null then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'Name who does this line, or give the deliverable an accountable owner'); continue;
        end if;
        if not proj_dp_active_member(v.id, v_assignee) then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'The person named is no longer on the project'); continue;
        end if;
        if ln.start_date is not null and v_due is not null and v_due < ln.start_date then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'The due date is before the start date'); continue;
        end if;
        if ln.milestone_id is not null and not exists (select 1 from proj_milestones m where m.id = ln.milestone_id and m.project_id = v.id and m.status <> 'cancelled') then
          v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'The milestone chosen is no longer in use'); continue;
        end if;
        v_title := left(it.title || ': ' || ln.description, 200);
        v_task := proj_create_task(v.id, jsonb_build_object(
          'title', v_title, 'assignee_id', v_assignee, 'due_date', v_due, 'start_date', ln.start_date, 'milestone_id', ln.milestone_id,
          'description', left(concat_ws(E'\n', 'Project Plan ' || it.item_key || ' / ' || ln.line_key || ' (' || proj_dp_section_label(ln.section) || ')',
                                         nullif('Zone: ' || it.zone, 'Zone: '), nullif('Specifications: ' || coalesce(it.specs, ''), 'Specifications: '), ln.notes), 4000)));
        update proj_dp_lines set task_id = v_task, released_at = now(), updated_at = now() where id = ln.id;
        v_tasks := v_tasks + 1;
      end if;
    end loop;
    if it.released_at is null and exists (select 1 from proj_dp_lines l where l.item_id = it.id and l.released_at is not null) then
      update proj_dp_items set released_at = now(), released_by = auth.uid(), updated_at = now() where id = it.id;
    end if;
  end loop;

  -- Dependencies between lines become task dependencies as soon as BOTH tasks exist. This looks at EVERY released line of the project, not only the activations selected for this
  -- release: a prerequisite released after its dependent task (in another activation) is connected by the release that created its task. Dependencies added directly to a task are kept.
  for ln in select l.* from proj_dp_lines l where l.project_id = v.id and l.removed_at is null and l.task_id is not null and cardinality(l.depends_on) > 0
                order by l.sort_order, l.line_key loop
    select coalesce(array_agg(x.task_id), '{}'::uuid[]) into v_want from proj_dp_lines x where x.id = any (ln.depends_on) and x.removed_at is null and x.task_id is not null;
    if cardinality(v_want) = 0 then continue; end if;
    v_have := coalesce((select array_agg(d.depends_on_task_id) from proj_task_dependencies d where d.task_id = ln.task_id), '{}'::uuid[]);
    if v_want <@ v_have then continue; end if;
    begin
      perform proj_set_task_dependencies(ln.task_id, v_want || v_have);
      v_deps := v_deps + 1;
    exception when others then
      v_skipped := v_skipped || jsonb_build_object('line', ln.line_key, 'reason', 'Dependency not applied: ' || sqlerrm);
    end;
  end loop;

  if v_tasks + v_equipment + v_linked + v_deps > 0 then perform proj_dp_touch(v.id); end if;
  return jsonb_build_object('tasks', v_tasks, 'equipment', v_equipment, 'linked', v_linked, 'already', v_already, 'external', v_external, 'dependencies', v_deps, 'skipped', v_skipped, 'ambiguous', v_ambiguous, 'request_id', v_request);
end;
$$;

create or replace function inv_import_handover_internal(p_project_id uuid, p_actor uuid)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  pr proj_projects;
  h proj_handovers;
  v_existing uuid;
  v_req inv_requests;
  v_enabled boolean;
  v_plan jsonb := '{}'::jsonb;
  w record;
  e jsonb;
  v_tid uuid;
  v_qty numeric;
  v_unmatched text[] := '{}';
  v_matched integer := 0;
  v_note text;
  v_detail text;
  v_lines jsonb;
  v_merged integer := 0;
  v_lid uuid;
  v_item uuid;
  v_ambig integer := 0;
begin
  select * into pr from proj_projects where id = p_project_id;
  if not found then raise exception 'Project not found' using errcode = 'P0002'; end if;
  perform 1 from proj_projects where id = p_project_id for update;                 -- the same project lock the Tracker release takes: import and release never interleave
  if pr.kind <> 'client' or pr.crm_opportunity_id is null then
    raise exception 'Only a project that came from a Sales handover has a handover to import' using errcode = '23514';
  end if;
  select id into v_existing from inv_requests where project_id = pr.id and source = 'sales_handover' and source_ref = pr.crm_opportunity_id;
  if found then return v_existing; end if;
  select * into h from proj_handovers where id = pr.handover_id;
  if not found then
    insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
    values (pr.company_id, pr.id, pr.crm_opportunity_id, 'nothing_to_import', 'The project has no handover record');
    return null;
  end if;
  select is_enabled into v_enabled from inv_company_settings where company_id = pr.company_id;
  if v_enabled is not true then
    insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
    values (pr.company_id, pr.id, pr.crm_opportunity_id, 'nothing_to_import', 'Inventory is not set up or is switched off for this company. The project manager can import the equipment later');
    return null;
  end if;
  if jsonb_array_length(h.technologies) = 0 then
    insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
    values (pr.company_id, pr.id, pr.crm_opportunity_id, 'nothing_to_import', 'The handover lists no technologies');
    return null;
  end if;

  if h.install_start is not null then v_plan := v_plan || jsonb_build_object('install_start', h.install_start::text); end if;
  if h.event_start is not null then v_plan := v_plan || jsonb_build_object('show_start', h.event_start::text); end if;
  if h.event_end is not null then v_plan := v_plan || jsonb_build_object('show_end', (h.event_end + 1)::text); end if;
  select * into w from inv_plan_window(v_plan, h.site_timezone);
  insert into inv_requests (company_id, code, kind, project_id, requested_by, status, title, timezone, plan, needed_from, needed_until,
                            expected_return_at, source, source_ref)
  values (pr.company_id, inv_next_code(pr.company_id, 'request'), 'project', pr.id, coalesce(p_actor, auth.uid(), pr.pm_user_id), 'draft',
          'Equipment from the Sales handover', h.site_timezone, w.o_plan, w.o_from, w.o_until, w.o_return, 'sales_handover', pr.crm_opportunity_id)
  on conflict (project_id, source_ref) where source = 'sales_handover' do nothing
  returning * into v_req;
  if v_req.id is null then
    select id into v_existing from inv_requests where project_id = pr.id and source = 'sales_handover' and source_ref = pr.crm_opportunity_id;
    return v_existing;
  end if;

  for e in select * from jsonb_array_elements(h.technologies) loop
    v_qty := coalesce(nullif(e->>'qty', '')::numeric, 1);
    select t.id into v_tid from inv_technologies t
     where t.company_id = pr.company_id and t.status = 'complete' and lower(btrim(t.name)) = lower(btrim(e->>'name'))
       and exists (select 1 from inv_technology_components c where c.technology_id = t.id and not c.is_optional)
     limit 1;
    if v_tid is null then
      v_unmatched := v_unmatched || format('%s x%s', btrim(e->>'name'), v_qty::bigint);
    else
      v_lines := inv_expand_into_request(v_req, v_tid, v_qty, '{}'::jsonb);
      v_matched := v_matched + 1;
      -- Reverse order: the Tracker was released first (Inventory was switched on later). An imported line the plan already released for the same technology and item
      -- is the same requirement: it is not added a second time. Only lines created by THIS call are removed, and none has been reserved yet.
      for v_lid in select (x)::uuid from jsonb_array_elements_text(v_lines->'line_ids') x loop
        select l.item_id into v_item from inv_request_lines l where l.id = v_lid;
        -- One-to-one only: one imported line of that stock item in this technology, and exactly one released plan line of that technology and item. Anything else is kept
        -- (never discarded) and counted, so the Project Manager can use Same requirement for the pair that is really one.
        if (select count(*) from jsonb_array_elements_text(v_lines->'line_ids') y join inv_request_lines yl on yl.id = (y)::uuid where yl.item_id = v_item) = 1
           and (select count(distinct d.id) from proj_dp_lines d
                  join proj_dp_items i on i.id = d.item_id and i.project_id = pr.id and i.removed_at is null and i.source_key = 'tech:' || lower(btrim(e->>'name'))
                  join inv_request_lines dl on dl.id = d.request_line_id and dl.status = 'open'
                 where d.project_id = pr.id and d.removed_at is null and d.request_line_id is not null and d.inv_item_id = v_item and d.request_line_id <> v_lid) = 1 then
          delete from inv_request_lines where id = v_lid;
          v_merged := v_merged + 1;
        elsif exists (select 1 from proj_dp_lines d join proj_dp_items i on i.id = d.item_id and i.project_id = pr.id and i.removed_at is null and i.source_key = 'tech:' || lower(btrim(e->>'name'))
                       where d.project_id = pr.id and d.removed_at is null and d.request_line_id is not null and d.inv_item_id = v_item and d.request_line_id <> v_lid) then
          v_ambig := v_ambig + 1;
        end if;
      end loop;
    end if;
  end loop;

  v_note := 'Imported from the Sales handover (' || h.crm_reference || '). Dates are whole days taken from the handover: confirm the real dispatch and return times.';
  if cardinality(v_unmatched) > 0 then
    v_note := v_note || ' No complete technology template for: ' || array_to_string(v_unmatched, ', ') || '. Add those items by hand, or ask the warehouse to check them.';
  end if;
  update inv_requests set note = v_note where id = v_req.id;
  v_detail := format('%s technolog%s expanded into request %s', v_matched, case when v_matched = 1 then 'y' else 'ies' end, v_req.code);
  if v_merged > 0 then v_detail := v_detail || format('. %s line%s already released from the Tracker plan, so not added again', v_merged, case when v_merged = 1 then '' else 's' end); end if;
  if v_ambig > 0 then v_detail := v_detail || format('. %s line%s could match more than one Tracker line, so %s kept: use Same requirement on the plan line if they are one', v_ambig, case when v_ambig = 1 then '' else 's' end, case when v_ambig = 1 then 'it was' else 'they were' end); end if;
  if cardinality(v_unmatched) > 0 then v_detail := v_detail || '. Not matched (no complete template): ' || array_to_string(v_unmatched, ', '); end if;
  insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
  values (pr.company_id, pr.id, pr.crm_opportunity_id, 'imported', v_detail);
  return v_req.id;
end;
$$;

-- The refusals use SQLSTATE 55000, NOT 40001: PostgREST retries a 40001 transaction and a check that fails every time never answers (the app then shows a timeout instead of the reason).
-- p_expect is what the Project Manager REVIEWED when they confirmed: {"plan_version", "plan_qty", "link", "request_qty", "own_qty"}. Everything is compared again under the
-- locks; if the plan draft, the current link, the target or either quantity changed since, NOTHING changes and the person is told to refresh (a stale six must never
-- overwrite another editor's eight, nor cancel a line the person did not see). An exact repeat of a link already made is harmless and is answered before the comparison.
create or replace function proj_dp_declare_same(p_line_id uuid, p_request_line_id uuid, p_expect jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  ln proj_dp_lines; v proj_projects; t record; v_own record; v_removed boolean := false; v_own_qty numeric; v_final numeric;
begin
  select * into ln from proj_dp_lines where id = p_line_id;
  if not found then raise exception 'Plan line not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(ln.project_id);
  perform proj_require_open_project(v);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager, a temporary project leader or a founder can say two equipment lines are the same requirement' using errcode = '42501'; end if;
  select * into ln from proj_dp_lines where id = p_line_id for update;
  if ln.removed_at is not null or ln.section <> 'hardware' or ln.inv_item_id is null then
    raise exception 'Only a hardware plan line with a stock item chosen can be matched to a request line' using errcode = '23514';
  end if;
  if ln.request_line_id is not distinct from p_request_line_id then return jsonb_build_object('linked', true, 'changed', false, 'qty', (select qty from inv_request_lines where id = p_request_line_id)); end if;
  if p_expect is null or jsonb_typeof(p_expect) <> 'object' then
    raise exception 'Review the two lines again before confirming: nothing was changed' using errcode = '55000';
  end if;
  -- Lock order matches the ordinary Equipment edit and the warehouse submission (the REQUEST first, then its lines): both requests (the target's and the one holding this plan line's own
  -- request line), in id order so two confirmations never wait on each other, then the target line, then the OLD linked line, before any quantity is compared or anything is cancelled.
  -- Without these a quantity saved, or a submission made, between the review and this commit could be read as the old value and the newer line cancelled anyway.
  perform 1 from inv_requests q where q.id in (select request_id from inv_request_lines where id in (p_request_line_id, ln.request_line_id)) order by q.id for update;
  execute 'select l.id, l.item_id, l.qty, l.status as lstatus, r.project_id, r.status as rstatus from inv_request_lines l join inv_requests r on r.id = l.request_id where l.id = $1 for update of l' into t using p_request_line_id;
  if t.id is null or t.project_id is distinct from v.id then raise exception 'That request line is not on this project' using errcode = '22023'; end if;
  if ln.request_line_id is not null then execute 'select qty from inv_request_lines where id = $1 for update' into v_own_qty using ln.request_line_id; end if;
  if (p_expect->>'plan_version')::int is distinct from ln.version
     or nullif(p_expect->>'plan_qty', '')::numeric is distinct from ln.qty
     or nullif(p_expect->>'link', '')::uuid is distinct from ln.request_line_id
     or nullif(p_expect->>'request_qty', '')::numeric is distinct from t.qty
     or nullif(p_expect->>'own_qty', '')::numeric is distinct from v_own_qty then
    raise exception 'The plan or the request changed after you opened this. Nothing was changed: refresh the page and review the two lines again' using errcode = '55000';
  end if;
  if t.item_id <> ln.inv_item_id then raise exception 'The two lines are for different stock items, so they cannot be the same requirement' using errcode = '22023'; end if;
  if t.lstatus <> 'open' then raise exception 'That request line is %, so it cannot stand for this plan line', t.lstatus using errcode = '23514'; end if;
  if exists (select 1 from proj_dp_lines x where x.request_line_id = p_request_line_id and x.id <> ln.id) then
    raise exception 'That request line already belongs to another plan line' using errcode = '23514';
  end if;
  if ln.qty is not null and ln.qty <> t.qty then
    if proj_dp_line_booked(p_request_line_id) then raise exception 'That request is already with the warehouse at %. Change the quantity on the Equipment tab, or make the plan match', t.qty::text using errcode = '23514'; end if;
  end if;
  if ln.request_line_id is not null then
    -- The plan line already made its own request line: it is cancelled (kept as history), never deleted, and only while the warehouse has not taken the request.
    if proj_dp_line_booked(ln.request_line_id) then raise exception 'This plan line is already with the warehouse as its own request line, so it cannot be merged. Cancel the duplicate on the Equipment tab' using errcode = '23514'; end if;
    execute 'update inv_request_lines set status = ''cancelled'', version = version + 1 where id = $1' using ln.request_line_id;
    execute 'select inv_refresh_request_status(request_id) from inv_request_lines where id = $1' using ln.request_line_id;
    v_removed := true;
  end if;
  update proj_dp_lines set request_line_id = null where id = ln.id;
  if ln.qty is not null and ln.qty <> t.qty then execute 'select inv_update_request_line($1, $2)' using p_request_line_id, ln.qty; end if;
  update proj_dp_lines set request_line_id = p_request_line_id, released_at = coalesce(released_at, now()), version = version + 1, updated_at = now() where id = ln.id;
  perform proj_dp_touch(v.id);
  v_final := coalesce(ln.qty, t.qty);
  return jsonb_build_object('linked', true, 'changed', true, 'duplicate_cancelled', v_removed, 'qty', v_final);
end;
$$;
revoke all on function proj_dp_declare_same(uuid, uuid, jsonb) from public, anon;
grant execute on function proj_dp_declare_same(uuid, uuid, jsonb) to authenticated;

-- 4. inv_refresh_request_status (PROJ-04): a request whose lines were all cancelled no longer stays 'in progress' for ever, and 'closed' now also needs what cancelled lines
--    sent to be back. A line with equipment still out keeps the request open for the return; unsent demand that is still needed keeps it in progress.
create or replace function inv_refresh_request_status(p_request_id uuid)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  r inv_requests;
  v_lines integer; v_unfilled integer; v_done numeric; v_back numeric; v_new text; v_all_out numeric := 0; v_all_back numeric := 0;
begin
  select * into r from inv_requests where id = p_request_id for update;
  if r.id is null then return null; end if;
  if r.status not in ('submitted', 'in_progress', 'fulfilled') then return r.status; end if;
  select count(*) into v_lines from inv_request_lines where request_id = r.id and status <> 'cancelled';
  -- Everything ever sent on this request, cancelled lines included: a cancelled line can still have equipment out, and that must be returned before the request is finished.
  if r.kind = 'project' then
    select coalesce(sum(res.dispatched_qty), 0), coalesce(sum(res.returned_qty), 0) into v_all_out, v_all_back
      from inv_reservations res join inv_request_lines l on l.id = res.request_line_id
     where l.request_id = r.id and res.status in ('active', 'completed');
  end if;
  if v_lines = 0 then
    if r.kind <> 'project' then return r.status; end if;
    -- Every line was cancelled: the request settles instead of waiting forever. Nothing sent = cancelled; all sent equipment back = closed; otherwise it stays open for the return.
    v_new := case when v_all_out - v_all_back > 0 then 'in_progress' when v_all_out > 0 then 'closed' else 'cancelled' end;
    if v_new is distinct from r.status then
      update inv_requests set status = v_new, updated_at = now(),
             cancelled_at = case when v_new = 'cancelled' then now() else cancelled_at end,
             cancel_reason = case when v_new = 'cancelled' then coalesce(cancel_reason, 'Every line was cancelled') else cancel_reason end
       where id = r.id;
    end if;
    return v_new;
  end if;
  if r.kind = 'project' then
    select count(*) filter (where coalesce(x.disp, 0) < l.qty), coalesce(sum(x.disp), 0), coalesce(sum(x.ret), 0)
      into v_unfilled, v_done, v_back
      from inv_request_lines l
      left join lateral (select sum(res.dispatched_qty) disp, sum(res.returned_qty) ret from inv_reservations res
                          where res.request_line_id = l.id and res.status in ('active', 'completed')) x on true
     where l.request_id = r.id and l.status <> 'cancelled';
    v_new := case when v_done > 0 and v_unfilled = 0 and v_back = v_done and v_all_out = v_all_back then 'closed'
                  when v_unfilled = 0 then 'fulfilled'
                  when v_done > 0 or v_all_out > v_all_back then 'in_progress'
                  else r.status end;
  else
    select count(*) filter (where coalesce(x.issued, 0) < l.qty), coalesce(sum(x.issued), 0)
      into v_unfilled, v_done
      from inv_request_lines l
      left join lateral (select sum(ml.qty) issued from inv_movement_lines ml join inv_movements m on m.id = ml.movement_id
                          where m.request_id = r.id and m.kind = 'issue_employee' and ml.item_id = inv_effective_item(l)) x on true
     where l.request_id = r.id and l.status <> 'cancelled';
    v_new := case when v_unfilled = 0 then 'fulfilled' when v_done > 0 then 'in_progress' else r.status end;
  end if;
  if v_new is distinct from r.status then
    update inv_requests set status = v_new, updated_at = now() where id = r.id;
  end if;
  return v_new;
end;
$$;

-- 5. INVOPS-02/03: a unit that was out on a project and is marked missing, then FOUND in the warehouse, closes its reservation exactly once (before: custody said warehouse while the
--    reservation still said dispatched, so the project count stayed up and the unit could not be returned); a missing unit that is RETURNED becomes active again (before: it sat in the
--    warehouse still marked missing).
create or replace function inv_reservation_return(p_project_id uuid, p_item_id uuid, p_unit_id uuid, p_qty numeric)
returns numeric
language plpgsql
as $$
declare r record; v_left numeric := p_qty; v_take numeric;
begin
  for r in
    select res.* from inv_reservations res join inv_request_lines l on l.id = res.request_line_id join inv_requests q on q.id = l.request_id
     where q.project_id = p_project_id and res.item_id = p_item_id and res.status = 'active' and res.dispatched_qty > res.returned_qty
       and ((p_unit_id is not null and res.unit_id = p_unit_id) or (p_unit_id is null and res.unit_id is null))
     order by res.made_at, res.id for update of res
  loop
    exit when v_left <= 0;
    v_take := least(r.dispatched_qty - r.returned_qty, v_left);
    update inv_reservations set returned_qty = returned_qty + v_take,
           status = case when returned_qty + v_take = qty then 'completed' else status end
     where id = r.id;
    v_left := v_left - v_take;
  end loop;
  -- A unit recorded as missing that comes back through a return is no longer missing.
  if p_unit_id is not null and v_left < p_qty then
    update inv_units set lifecycle = 'active', version = version + 1 where id = p_unit_id and lifecycle = 'missing';
  end if;
  return p_qty - v_left;
end;
$$;
create or replace function inv_adjust_stock(p_company_id uuid, p_location_id uuid, p_key text, p_action text, p_lines jsonb, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  l inv_locations; h jsonb; v_mid uuid; e jsonb; u inv_units; i inv_items; t record; v_seen uuid[] := '{}'; v_reason text; v_kind text;
  v_qty numeric; v_cond text; v_bin uuid; v_dest uuid; v_net numeric; v_free numeric; v_out jsonb := '[]'::jsonb; v_rental uuid; v_res text; v_was text;
begin
  perform inv_ctx(p_company_id);
  l := inv_loc(p_company_id, p_location_id);
  perform inv_lines_array(p_lines);
  if p_action is null or p_action not in ('missing', 'found', 'retire') then raise exception 'The action is missing, found or retire' using errcode = '22023'; end if;
  v_reason := inv_nonblank(p_reason, 'Say why (a reason is needed for every adjustment)');
  v_kind := 'adjust_' || case p_action when 'retire' then 'retire' else p_action end;
  h := inv_begin_movement(p_company_id, v_kind, p_key, jsonb_build_object('location', p_location_id, 'action', p_action, 'lines', p_lines, 'reason', v_reason),
         jsonb_build_object('from_location_id', l.id, 'reason', v_reason, 'note', v_reason));
  if (h->>'replay')::boolean then return h->'result'; end if;
  v_mid := (h->>'movement_id')::uuid;
  perform inv_lock_lines(p_lines);
  for e in select x from jsonb_array_elements(p_lines) x loop
    v_bin := nullif(e->>'bin_id', '')::uuid;
    perform inv_check_bin(v_bin, l.id);
    if nullif(e->>'unit_id', '') is not null then
      u := inv_unit_lock((e->>'unit_id')::uuid);
      if u.id = any (v_seen) then raise exception '% is listed twice', u.code using errcode = '22023'; end if;
      v_seen := v_seen || u.id;
      if u.company_id <> p_company_id then raise exception '% belongs to another company', u.code using errcode = '23514'; end if;
      if u.lifecycle = 'draft' then raise exception '% has not been confirmed yet. Count it first', u.code using errcode = '23514'; end if;
      if u.custody_kind = 'kit' then raise exception '% is packed in a kit. Unpack it first', u.code using errcode = '23514'; end if;
      v_was := u.custody_kind;
      if p_action = 'missing' then
        if u.lifecycle <> 'active' then raise exception '% is already %', u.code, u.lifecycle using errcode = '23514'; end if;
        update inv_units set lifecycle = 'missing', version = version + 1 where id = u.id;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, v_was, 'adjustment', p_from_loc => case when v_was = 'warehouse' then u.location_id end,
                       p_from_bin => u.bin_id, p_from_emp => u.employee_id, p_from_proj => u.project_id, p_cond_from => u.condition, p_note => v_reason);
        if v_was = 'employee' then perform inv_mirror_legacy(u.id); end if;
      elsif p_action = 'found' then
        if u.lifecycle <> 'missing' then raise exception '% is not recorded as missing', u.code using errcode = '23514'; end if;
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), 'needs_inspection'));
        perform inv_unit_move(u.id, 'warehouse', l.id, v_bin, p_condition => v_cond);
        update inv_units set lifecycle = 'active' where id = u.id;
        -- A unit found back in the warehouse that was out on a project is back: close its reservation once (never twice), so custody, the reservation and the project's
        -- outstanding count agree, and the request can finish.
        if v_was = 'project' and u.project_id is not null then
          perform inv_reservation_return(u.project_id, u.item_id, u.id, 1);
          perform inv_refresh_project_requests(u.project_id);
        end if;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, 'adjustment', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_cond_from => u.condition, p_cond_to => v_cond, p_note => v_reason);
        if v_was = 'employee' then perform inv_mirror_legacy(u.id); end if;
        v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'condition', v_cond, 'available', v_cond in ('good', 'fair'));
        continue;
      else
        if u.lifecycle = 'retired' then raise exception '% is already retired', u.code using errcode = '23514'; end if;
        if u.lifecycle = 'active' and v_was not in ('warehouse', 'repair') then
          raise exception '% is % . Bring it back before retiring it', u.code, inv_custody_words(v_was) using errcode = '23514';
        end if;
        if exists (select 1 from inv_units k where k.in_kit_id = u.id) or exists (select 1 from inv_balances b where b.kit_unit_id = u.id and b.qty > 0) then
          raise exception '% still has items packed in it. Unpack the kit first', u.code using errcode = '23514';
        end if;
        v_res := inv_unit_reserved_by(u.id, now(), null);
        if v_res is not null then raise exception '% is reserved for %. Release that reservation first', u.code, v_res using errcode = '23514'; end if;
        update inv_units set lifecycle = 'retired', retired_at = now(), version = version + 1 where id = u.id;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, case when u.lifecycle = 'missing' then 'adjustment' else v_was end, 'adjustment',
                       p_from_loc => case when v_was = 'warehouse' then u.location_id end, p_from_bin => u.bin_id, p_cond_from => u.condition, p_note => v_reason);
      end if;
      v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'lifecycle', case p_action when 'missing' then 'missing' else 'retired' end);
    else
      i := inv_get_item(nullif(e->>'item_id', '')::uuid);
      if i.company_id <> p_company_id then raise exception '% belongs to another company', i.name using errcode = '23514'; end if;
      if i.tracking not in ('quantity', 'consumable') then raise exception '% is adjusted unit by unit', i.name using errcode = '23514'; end if;
      v_qty := inv_check_qty(i.id, (e->>'qty')::numeric);
      v_rental := nullif(e->>'rental_id', '')::uuid;
      if p_action = 'found' then
        select coalesce(sum(case m.kind when 'adjust_missing' then ln.qty when 'adjust_found' then -ln.qty else 0 end), 0) into v_net
          from inv_movement_lines ln join inv_movements m on m.id = ln.movement_id
         where ln.item_id = i.id and m.company_id = p_company_id and m.kind in ('adjust_missing', 'adjust_found');
        if v_qty > v_net then raise exception 'Only % of % has been recorded as missing, so no more than that can be found', trim_scale(v_net), i.name using errcode = '23514'; end if;
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), 'needs_inspection'), true);
        v_dest := inv_bal_ensure(i.company_id, i.id, 'warehouse', v_cond, l.id, v_bin);
        perform inv_bal_change(v_dest, v_qty);
        perform inv_ml(v_mid, p_company_id, i.id, null, v_qty, 'adjustment', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_to_bal => v_dest, p_cond_to => v_cond, p_note => v_reason);
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty, 'condition', v_cond, 'available', v_cond = 'good');
      else
        v_cond := nullif(e->>'condition', '');
        if v_cond is not null then perform inv_valid_condition(v_cond, true); end if;
        if p_action = 'retire' and coalesce(v_cond, 'good') = 'good' then
          v_free := inv_qty_free(i.id, l.id, now(), null, null, v_rental is not null);
          if v_qty > v_free and v_cond = 'good' then
            raise exception 'Only % of % is not promised to upcoming requests, so no more than that can be written off', trim_scale(v_free), i.name using errcode = '23514';
          end if;
        end if;
        for t in select * from inv_take_qty(i.id, v_qty, 'warehouse', l.id, v_bin, p_condition => v_cond, p_rental => v_rental,
                                             p_rentals => case when v_rental is null then 'owned' else 'only' end, p_where => 'on the shelf here') loop
          perform inv_bal_change(t.balance_id, -t.taken);
          perform inv_ml(v_mid, p_company_id, i.id, null, t.taken, 'warehouse', 'adjustment', p_from_loc => l.id, p_from_bin => t.bin_id, p_from_bal => t.balance_id,
                         p_cond_from => t.condition, p_note => v_reason);
        end loop;
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty);
      end if;
    end if;
  end loop;
  return inv_finish_movement(p_company_id, p_key, jsonb_build_object('action', p_action, 'lines', v_out));
end;
$$;

-- 6. PROJ-04 / INVOPS-03: completing or archiving a project closes the lines still waiting for equipment that was never sent (the unused reservation was already released), so Today
--    stops offering Prepare and Dispatch and the request settles; inv_reserve also refuses a finished project's lines (this protects requests that were already open before this release).
--    Equipment already sent is untouched and stays returnable.
create or replace function inv_reserve(
  p_line_id uuid,
  p_location_id uuid,
  p_unit_ids uuid[] default null,
  p_qty numeric default null,
  p_shortage_action text default null,
  p_rental_reference text default null
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r inv_requests;
  l inv_request_lines;
  loc inv_locations;
  v_item inv_items;
  v_item_id uuid;
  v_req uuid;
  v_unit inv_units;
  v_uid uuid;
  v_ids uuid[];
  v_reason text;
  v_rid uuid;
  v_taken numeric;
  v_remaining numeric;
  v_ask numeric;
  v_free numeric;
  v_now numeric := 0;
  v_short numeric;
  v_still numeric;
  v_made jsonb := '[]'::jsonb;
  v_action text;
  v_ref text;
  v_range tstzrange;
begin
  perform inv_require_user();
  select request_id into v_req from inv_request_lines where id = p_line_id;
  if not found then raise exception 'Request line not found' using errcode = 'P0002'; end if;
  r := inv_lock_request(v_req);
  select * into l from inv_request_lines where id = p_line_id for update;
  select * into loc from inv_locations where id = p_location_id and company_id = r.company_id;
  if not found then raise exception 'Location not found' using errcode = 'P0002'; end if;
  if not inv_can_operate(loc.id) then
    raise exception 'Only warehouse staff who work at this location (or a founder) can reserve from it' using errcode = '42501';
  end if;
  perform inv_require_enabled(r.company_id);
  if r.status not in ('submitted', 'in_progress') then
    raise exception 'Only a submitted request can be reserved. This one is %', r.status using errcode = '23514';
  end if;
  if l.status <> 'open' then raise exception 'This line is %, so nothing can be reserved for it', l.status using errcode = '23514'; end if;
  if r.kind = 'project' and exists (select 1 from proj_projects p where p.id = r.project_id and p.status in ('completed', 'archived')) then
    raise exception 'The project is finished, so nothing more can be reserved for it. Equipment already sent can still be returned' using errcode = '23514';
  end if;
  if r.needed_from is null or r.needed_until is null then
    raise exception 'The request has no planning window. Set its dates first: a reservation covers the whole window' using errcode = '23514';
  end if;
  if r.needed_until <= now() then raise exception 'The request window has already ended' using errcode = '23514'; end if;

  v_item_id := inv_effective_item(l);
  select * into v_item from inv_items where id = v_item_id;
  perform inv_lock_item(v_item_id);                       -- everything below sees and serialises on the stock of this item
  v_range := tstzrange(r.needed_from, r.needed_until);
  select coalesce(sum(qty), 0) into v_taken from inv_reservations where request_line_id = l.id and status in ('active', 'completed');
  v_remaining := l.qty - v_taken;
  if v_remaining <= 0 then raise exception 'This line is already fully reserved' using errcode = '23514'; end if;

  if v_item.tracking in ('individual', 'kit') then
    if p_unit_ids is not null and cardinality(p_unit_ids) > 0 then
      if p_qty is not null then raise exception 'Give either the units or a quantity, not both' using errcode = '22023'; end if;
      select array_agg(distinct u order by u) into v_ids from unnest(p_unit_ids) u;
      if cardinality(v_ids) > v_remaining then
        raise exception 'This line needs only % more', trim_scale(v_remaining) using errcode = '23514';
      end if;
      foreach v_uid in array v_ids loop
        select * into v_unit from inv_units where id = v_uid;
        if not found or v_unit.item_id <> v_item_id or v_unit.company_id <> r.company_id then
          raise exception 'That unit is not a %', v_item.name using errcode = '23514';
        end if;
        v_reason := inv_reserve_block_reason(v_uid, r.needed_from, r.needed_until, loc.id, null);
        if v_reason is not null then raise exception '%', v_reason using errcode = '23514'; end if;
        begin
          insert into inv_reservations (company_id, request_line_id, item_id, unit_id, location_id, qty, reserved_during, made_by)
          values (r.company_id, l.id, v_item_id, v_uid, loc.id, 1, v_range, auth.uid())
          returning id into v_rid;
        exception when exclusion_violation then
          raise exception '% was just reserved for the same dates by someone else', v_unit.code using errcode = '23514';
        end;
        v_made := v_made || jsonb_build_object('reservation_id', v_rid, 'unit_id', v_uid, 'unit_code', v_unit.code, 'qty', 1);
        v_now := v_now + 1;
      end loop;
      v_ask := v_now;
    else
      v_ask := inv_check_qty(v_item_id, coalesce(p_qty, v_remaining));
      if v_ask > v_remaining then raise exception 'This line needs only % more', trim_scale(v_remaining) using errcode = '23514'; end if;
      for v_unit in
        select u.* from inv_units u
         where u.item_id = v_item_id and u.company_id = r.company_id and u.ownership = 'owned'
           and inv_unit_free(u.id, r.needed_from, r.needed_until, loc.id, null)
         order by (u.custody_kind = 'warehouse') desc, u.code
         limit floor(v_ask)::bigint
      loop
        begin
          insert into inv_reservations (company_id, request_line_id, item_id, unit_id, location_id, qty, reserved_during, made_by)
          values (r.company_id, l.id, v_item_id, v_unit.id, loc.id, 1, v_range, auth.uid())
          returning id into v_rid;
        exception when exclusion_violation then
          continue;
        end;
        v_made := v_made || jsonb_build_object('reservation_id', v_rid, 'unit_id', v_unit.id, 'unit_code', v_unit.code, 'qty', 1);
        v_now := v_now + 1;
      end loop;
    end if;
  else
    if p_unit_ids is not null and cardinality(p_unit_ids) > 0 then
      raise exception '% is counted by quantity, so units cannot be chosen', v_item.name using errcode = '22023';
    end if;
    v_ask := inv_check_qty(v_item_id, coalesce(p_qty, v_remaining));
    if v_ask > v_remaining then raise exception 'This line needs only % more', trim_scale(v_remaining) using errcode = '23514'; end if;
    v_free := inv_qty_free(v_item_id, loc.id, r.needed_from, r.needed_until, null, false);
    v_now := trunc(least(v_ask, v_free), v_item.quantity_scale);
    if v_now > 0 then
      insert into inv_reservations (company_id, request_line_id, item_id, location_id, qty, reserved_during, made_by)
      values (r.company_id, l.id, v_item_id, loc.id, v_now, v_range, auth.uid())
      returning id into v_rid;
      v_made := v_made || jsonb_build_object('reservation_id', v_rid, 'qty', v_now);
    end if;
  end if;

  v_short := v_ask - v_now;
  v_still := v_remaining - v_now;
  v_action := l.shortage_action;
  v_ref := l.rental_reference;
  if v_still > 0 and p_shortage_action is not null then
    if p_shortage_action not in ('none', 'need_to_buy', 'need_to_rent') then
      raise exception 'The shortage action must be none, need_to_buy or need_to_rent' using errcode = '22023';
    end if;
    if nullif(btrim(p_rental_reference), '') is not null and p_shortage_action <> 'need_to_rent' then
      raise exception 'A rental reference only belongs to a need to rent' using errcode = '22023';
    end if;
    v_action := p_shortage_action;
    v_ref := case when p_shortage_action = 'need_to_rent' then nullif(btrim(p_rental_reference), '') end;
    update inv_request_lines set shortage_action = v_action, rental_reference = v_ref, version = version + 1 where id = l.id;
  end if;
  if v_now > 0 and r.status = 'submitted' then
    update inv_requests set status = 'in_progress', version = version + 1 where id = r.id;
  end if;
  return jsonb_build_object(
    'line_id', l.id, 'request_id', r.id, 'item_id', v_item_id, 'item_name', v_item.name, 'location_id', loc.id,
    'window', jsonb_build_object('from', r.needed_from, 'until', r.needed_until),
    'line_qty', l.qty, 'requested', v_ask, 'reserved_now', v_now, 'shortage', v_short,
    'reserved_total', v_taken + v_now, 'still_needed', v_still,
    'reservations', v_made,
    'need', case when v_still > 0 and v_action <> 'none'
                 then jsonb_build_object('action', v_action, 'qty', v_still, 'rental_reference', v_ref) end);
end;
$$;
create or replace function inv_proj_after_status()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  q record;
  l record;
  v_reason text := 'Project ' || new.status;
begin
  begin
    for q in select id, status from inv_requests where project_id = new.id and status in ('draft', 'submitted', 'in_progress') order by created_at, id loop
      if q.status in ('draft', 'submitted') then
        perform inv_cancel_request_internal(q.id, v_reason);
      else
        for l in select id from inv_request_lines where request_id = q.id and status = 'open' loop
          perform inv_release_unused(l.id, v_reason);
        end loop;
        -- A line still waiting for equipment that was never sent is not needed any more: it is closed, so it no longer shows Prepare or Dispatch and cannot be reserved again.
        -- A line with equipment out stays as it is, and what was sent remains returnable. The request then settles from what really happened.
        update inv_request_lines ln set status = 'cancelled', version = version + 1
         where ln.request_id = q.id and ln.status = 'open'
           and coalesce((select sum(res.dispatched_qty) from inv_reservations res where res.request_line_id = ln.id and res.status in ('active', 'completed')), 0) < ln.qty;
        perform inv_refresh_request_status(q.id);
      end if;
    end loop;
  exception when others then
    begin
      insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
      values (new.company_id, new.id, new.crm_opportunity_id, 'failed', left('Releasing equipment at project ' || new.status || ' failed: ' || sqlerrm, 500));
    exception when others then
      null;
    end;
  end;
  return null;
end;
$$;

-- 7. PROJ-08 (equipment writes): a double click or a retry after a lost response must not create a second request or a second line (doubled demand). A form makes ONE key when it opens
--    (the same convention as Inventory movements); the *_once functions return the first result for the same key and never create a second row, even when two calls arrive at once.
--    The existing inv_create_request / inv_add_request_line are unchanged (other SQL calls them by position).
alter table inv_requests add column if not exists client_key text check (client_key is null or length(client_key) between 8 and 120);
alter table inv_requests add column if not exists client_fingerprint text;
alter table inv_request_lines add column if not exists client_fingerprint text;
alter table inv_request_lines add column if not exists client_actor uuid;     -- who made the line with that key: another editor's retry must never be told it is theirs
alter table inv_request_lines add column if not exists client_key text check (client_key is null or length(client_key) between 8 and 120);
create unique index if not exists uq_inv_requests_client_key on inv_requests(requested_by, client_key) where client_key is not null;
create unique index if not exists uq_inv_request_lines_client_key on inv_request_lines(request_id, client_key) where client_key is not null;

create or replace function inv_create_request_once(
  p_client_key text, p_kind text, p_project_id uuid default null, p_employee_id uuid default null, p_title text default null, p_plan jsonb default null,
  p_timezone text default null, p_destination text default null, p_pickup_location_id uuid default null, p_note text default null
) returns uuid
language plpgsql security definer
set search_path = public
as $$
declare v_id uuid; v_fp text; v_old text;
begin
  perform inv_require_user();
  if p_client_key is null or length(p_client_key) not between 8 and 120 then raise exception 'A request key is needed so a retry cannot create a second request' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inv_req_once:' || auth.uid()::text || ':' || p_client_key, 0));
  -- What was asked for, as one fingerprint: an identical retry gets the first result once; the same key with a different request is refused, never reported as saved against the old one.
  v_fp := md5(concat_ws('|', p_kind, coalesce(p_project_id::text, ''), coalesce(p_employee_id::text, ''), coalesce(p_title, ''), coalesce(p_plan::text, ''), coalesce(p_timezone, ''), coalesce(p_destination, ''), coalesce(p_pickup_location_id::text, ''), coalesce(p_note, '')));
  select id, client_fingerprint into v_id, v_old from inv_requests where requested_by = auth.uid() and client_key = p_client_key;
  if found then
    if v_old is not null and v_old is distinct from v_fp then
      raise exception 'This is a different request from the one saved with this key, so nothing was changed. Start a new request.' using errcode = '23505';
    end if;
    if not inv_can_see_request(v_id) then raise exception 'You can no longer see this request, so nothing was returned.' using errcode = '42501'; end if;   -- current access, re-checked
    return v_id;
  end if;
  v_id := inv_create_request(p_kind, p_project_id, p_employee_id, p_title, p_plan, p_timezone, p_destination, p_pickup_location_id, p_note);
  update inv_requests set client_key = p_client_key, client_fingerprint = v_fp where id = v_id;
  return v_id;
end;
$$;

create or replace function inv_add_request_line_once(p_client_key text, p_request_id uuid, p_item_id uuid, p_qty numeric, p_note text default null, p_expected_version integer default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare v_id uuid; v_fp text; v_old text; v_actor uuid;
begin
  perform inv_require_user();
  if p_client_key is null or length(p_client_key) not between 8 and 120 then raise exception 'A line key is needed so a retry cannot add the line twice' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inv_line_once:' || p_request_id::text || ':' || p_client_key, 0));
  v_fp := md5(concat_ws('|', p_item_id::text, p_qty::text, coalesce(p_note, '')));
  select l.id, l.client_fingerprint, l.client_actor into v_id, v_old, v_actor from inv_request_lines l where l.request_id = p_request_id and l.client_key = p_client_key;
  if found then
    -- Same key: only people who may edit that request are told so (the same check the add makes), and only when the retry asks for the same line.
    perform inv_require_edit(inv_lock_request(p_request_id));
    if v_actor is distinct from auth.uid() then
      raise exception 'Another person already saved a line with this key, so nothing was added by you. Refresh the request and add your line again if it is still needed.' using errcode = '23505';
    end if;
    if v_old is not null and v_old is distinct from v_fp then
      raise exception 'This is a different item or quantity from the line saved with this key, so nothing was changed. Add it as a new line.' using errcode = '23505';
    end if;
    return v_id;
  end if;
  v_id := inv_add_request_line(p_request_id, p_item_id, p_qty, p_note, p_expected_version);
  update inv_request_lines set client_key = p_client_key, client_fingerprint = v_fp, client_actor = auth.uid() where id = v_id;
  return v_id;
end;
$$;
revoke all on function inv_create_request_once(text, text, uuid, uuid, text, jsonb, text, text, uuid, text) from public, anon;
revoke all on function inv_add_request_line_once(text, uuid, uuid, numeric, text, integer) from public, anon;
grant execute on function inv_create_request_once(text, text, uuid, uuid, text, jsonb, text, text, uuid, text) to authenticated;
grant execute on function inv_add_request_line_once(text, uuid, uuid, numeric, text, integer) to authenticated;
