-- Batch 2, rows 98 to 101: FORWARD RECOVERY. Re-installs the behaviour of the functions as they were at the merged baseline (f935d3e4). It changes functions and one policy only.
-- It does NOT delete anything the new behaviour recorded (decisions, withdrawals, requests, lines, movements, client keys, history): the added columns, indexes and functions stay and are harmless.
-- Run it only if the owner decides to withdraw the new behaviour; run b2_20_verify_readonly.sql afterwards (the rows that are expected to change are named there).
-- Order for a full withdrawal: deploy the web build that goes with the old behaviour first (or accept that 'Receive everything' sends {"all": true}: the compatible transfer-receipt variant below accepts both forms),
-- then run this file. Nothing here touches stock quantities, custody, reservations or approvals already recorded.
begin;

-- proj_lock_handover: definition from 20261120000200_proj_projects_handover_functions.sql
create or replace function proj_lock_handover(p_handover_id uuid)
returns proj_handovers
language plpgsql security definer
set search_path = public
as $$
declare h proj_handovers;
begin
  perform proj_require_user();
  select * into h from proj_handovers where id = p_handover_id for update;
  if not found or not (
    proj_is_founder(h.company_id) or proj_has_capability(h.company_id, 'assign_pm')
    or ((h.prepared_by = auth.uid() or h.sales_owner_id = auth.uid()) and crm_has_access(h.company_id))
    or h.pm_user_id = auth.uid()
  ) then
    raise exception 'Handover not found' using errcode = 'P0002';
  end if;
  return h;
end;
$$;

-- proj_withdraw_handover: definition from 20261120000200_proj_projects_handover_functions.sql
create or replace function proj_withdraw_handover(p_handover_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare h proj_handovers;
begin
  h := proj_lock_handover(p_handover_id);
  if not ((h.prepared_by = auth.uid() or h.sales_owner_id = auth.uid()) and crm_has_access(h.company_id)) and not proj_is_founder(h.company_id) then
    raise exception 'Only Sales or a founder can withdraw a handover' using errcode = '42501';
  end if;
  if h.status = 'withdrawn' then return; end if;
  if h.status = 'accepted' then
    raise exception 'An accepted handover cannot be withdrawn' using errcode = '23514';
  end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Give a reason for withdrawing' using errcode = '22023'; end if;
  update proj_handovers set status = 'withdrawn', notes = btrim(concat_ws(E'\n', notes, 'Withdrawn: ' || btrim(p_reason))), version = version + 1 where id = h.id;
end;
$$;

-- crm_decide_approval: definition from 20261115000300_crm_proposals_files_reminders.sql
create or replace function crm_decide_approval(p_approval_id uuid, p_state text, p_instruction text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare a crm_approvals; v_policy text;
begin
  perform crm_require_user();
  select * into a from crm_approvals where id = p_approval_id;
  if not found or not crm_has_access(a.company_id) then
    raise exception 'Approval request not found' using errcode = 'P0002';
  end if;
  if not crm_is_founder(a.company_id) then
    raise exception 'Only a founder can decide a commercial approval' using errcode = '42501';
  end if;
  select approval_policy into v_policy from crm_company_settings where company_id = a.company_id;
  if coalesce(v_policy, 'not_configured') <> 'required' then
    raise exception 'Commercial approval rules are not configured for this company. Nothing can be approved yet.'
      using errcode = '23514';
  end if;
  if a.state <> 'pending' then raise exception 'This request has already been decided' using errcode = '23514'; end if;
  if p_state not in ('approved', 'changes_requested') then
    raise exception 'Decision must be approved or changes_requested' using errcode = '22023';
  end if;
  if p_state = 'changes_requested' and length(btrim(coalesce(p_instruction, ''))) = 0 then
    raise exception 'Say what needs to change' using errcode = '22023';
  end if;
  update crm_approvals set state = p_state, decided_by = auth.uid(), decided_at = now(),
         instruction = nullif(btrim(p_instruction), '')
   where id = a.id;
  perform crm_log_event(a.opportunity_id, a.company_id, 'approval', 'pending', p_state, nullif(btrim(p_instruction), ''));
end;
$$;

-- crm_quote_decide_approval: definition from 20261220000100_crm_estimates_quotations.sql
create or replace function crm_quote_decide_approval(p_approval uuid, p_state text, p_instruction text, p_seen_hash text) returns void
language plpgsql security definer
set search_path = public
as $$
declare a crm_approvals; v_hash text;
begin
  perform crm_require_user();
  select * into a from crm_approvals where id = p_approval;
  if not found or not crm_has_access(a.company_id) then raise exception 'Approval request not found' using errcode = 'P0002'; end if;
  if a.quote_content_hash is null or a.proposal_id is null then raise exception 'This approval is not tied to a quotation version' using errcode = '23514'; end if;
  if p_state = 'approved' then
    v_hash := crm_quote_content_hash(a.proposal_id);
    if p_seen_hash is distinct from v_hash or a.quote_content_hash is distinct from v_hash then
      raise exception 'This quotation changed after you opened it. Review the latest version; a fresh approval request is needed' using errcode = '23514';
    end if;
  end if;
  perform set_config('enginious.quote_decide', '1', true);
  perform crm_decide_approval(p_approval, p_state, p_instruction);
  perform set_config('enginious.quote_decide', '', true);
end;
$$;

-- crm_request_approval: definition from 20261115000300_crm_proposals_files_reminders.sql
create or replace function crm_request_approval(p_opportunity_id uuid, p_proposal_id uuid default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare v crm_opportunities; v_policy text; v_id uuid;
begin
  v := crm_lock_opportunity(p_opportunity_id);
  perform crm_require_owner_or_founder(v);
  select approval_policy into v_policy from crm_company_settings where company_id = v.company_id;
  if coalesce(v_policy, 'not_configured') = 'not_configured' then
    raise exception 'Commercial approval rules are not configured for this company. Nothing can be approved yet.'
      using errcode = '23514';
  elsif v_policy = 'not_required' then
    raise exception 'The founders decided commercial approval is not required for this company' using errcode = '23514';
  end if;
  if exists (select 1 from crm_approvals where opportunity_id = v.id and state = 'pending') then
    raise exception 'An approval request is already waiting for a decision' using errcode = '23514';
  end if;
  if p_proposal_id is not null and not exists (select 1 from crm_proposals where id = p_proposal_id and opportunity_id = v.id) then
    raise exception 'That proposal does not belong to this opportunity' using errcode = '22023';
  end if;
  insert into crm_approvals (opportunity_id, company_id, proposal_id, requested_by)
  values (v.id, v.company_id, p_proposal_id, auth.uid()) returning id into v_id;
  perform crm_log_event(v.id, v.company_id, 'approval', null, 'requested');
  return v_id;
end;
$$;

-- proj_dp_release: definition from 20270104000100_proj_project_plan_r1.sql
create or replace function proj_dp_release(p_project_id uuid, p_item_ids uuid[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v proj_projects; it proj_dp_items; ln proj_dp_lines;
  v_tasks integer := 0; v_equipment integer := 0; v_already integer := 0; v_external integer := 0; v_deps integer := 0; v_skipped jsonb := '[]'::jsonb;
  v_task uuid; v_request uuid; v_req_line uuid; v_assignee uuid; v_due date; v_title text; v_route text; v_want uuid[]; v_have uuid[];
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

  if v_tasks + v_equipment + v_deps > 0 then perform proj_dp_touch(v.id); end if;
  return jsonb_build_object('tasks', v_tasks, 'equipment', v_equipment, 'already', v_already, 'external', v_external, 'dependencies', v_deps, 'skipped', v_skipped, 'request_id', v_request);
end;
$$;

-- inv_import_handover_internal: definition from 20261201000400_inv_planning_functions.sql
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
begin
  select * into pr from proj_projects where id = p_project_id;
  if not found then raise exception 'Project not found' using errcode = 'P0002'; end if;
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
      perform inv_expand_into_request(v_req, v_tid, v_qty, '{}'::jsonb);
      v_matched := v_matched + 1;
    end if;
  end loop;

  v_note := 'Imported from the Sales handover (' || h.crm_reference || '). Dates are whole days taken from the handover: confirm the real dispatch and return times.';
  if cardinality(v_unmatched) > 0 then
    v_note := v_note || ' No complete technology template for: ' || array_to_string(v_unmatched, ', ') || '. Add those items by hand, or ask the warehouse to check them.';
  end if;
  update inv_requests set note = v_note where id = v_req.id;
  v_detail := format('%s technolog%s expanded into request %s', v_matched, case when v_matched = 1 then 'y' else 'ies' end, v_req.code);
  if cardinality(v_unmatched) > 0 then v_detail := v_detail || '. Not matched (no complete template): ' || array_to_string(v_unmatched, ', '); end if;
  insert into inv_import_log (company_id, project_id, source_ref, outcome, detail)
  values (pr.company_id, pr.id, pr.crm_opportunity_id, 'imported', v_detail);
  return v_req.id;
end;
$$;

-- inv_refresh_request_status: definition from 20261201000300_inv_stock_functions.sql
create or replace function inv_refresh_request_status(p_request_id uuid)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  r inv_requests;
  v_lines integer; v_unfilled integer; v_done numeric; v_back numeric; v_new text;
begin
  select * into r from inv_requests where id = p_request_id for update;
  if r.id is null then return null; end if;
  if r.status not in ('submitted', 'in_progress', 'fulfilled') then return r.status; end if;
  select count(*) into v_lines from inv_request_lines where request_id = r.id and status <> 'cancelled';
  if v_lines = 0 then return r.status; end if;
  if r.kind = 'project' then
    select count(*) filter (where coalesce(x.disp, 0) < l.qty), coalesce(sum(x.disp), 0), coalesce(sum(x.ret), 0)
      into v_unfilled, v_done, v_back
      from inv_request_lines l
      left join lateral (select sum(res.dispatched_qty) disp, sum(res.returned_qty) ret from inv_reservations res
                          where res.request_line_id = l.id and res.status in ('active', 'completed')) x on true
     where l.request_id = r.id and l.status <> 'cancelled';
    v_new := case when v_done > 0 and v_unfilled = 0 and v_back = v_done then 'closed'
                  when v_unfilled = 0 then 'fulfilled'
                  when v_done > 0 then 'in_progress'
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

-- inv_reservation_return: definition from 20261201000300_inv_stock_functions.sql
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
  return p_qty - v_left;
end;
$$;

-- inv_adjust_stock: definition from 20261201000300_inv_stock_functions.sql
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

-- inv_reserve: definition from 20261201000400_inv_planning_functions.sql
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

-- inv_proj_after_status: definition from 20261201000400_inv_planning_functions.sql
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

-- policy proj_handovers_select: definition from 20261120000100_proj_core_tables.sql
drop policy if exists proj_handovers_select on proj_handovers;
create policy proj_handovers_select on proj_handovers for select
  using (
    proj_is_founder(company_id)
    or proj_has_capability(company_id, 'assign_pm')
    or ((prepared_by = auth.uid() or sales_owner_id = auth.uid()) and crm_has_access(company_id))
    or (pm_user_id = auth.uid() and status in ('pm_assigned', 'clarification_requested', 'accepted'))
    or (project_id is not null and proj_can_view_details(project_id))
  );

-- inv_transfer_receive: the baseline definition, with ONE deliberate difference: a blank, empty or null list is REFUSED (it never means everything). Receiving everything must be asked for with {"all": true}
-- (or a reviewed list). A web build that sent a blank list for 'everything' gets the plain refusal below instead of moving stock by accident.
create or replace function inv_transfer_receive(p_company_id uuid, p_transfer_id uuid, p_key text, p_lines jsonb default null, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  tr inv_transfers; lt inv_locations; lf inv_locations; h jsonb; v_mid uuid; e jsonb; u inv_units; i inv_items; t record; r record;
  v_lines jsonb; v_seen uuid[] := '{}'; v_cond text; v_bin uuid; v_qty numeric; v_rental uuid; v_dest uuid; v_out jsonb := '[]'::jsonb; v_left integer;
  v_status text;
begin
  perform inv_ctx(p_company_id);
  select * into tr from inv_transfers where id = p_transfer_id;
  if tr.id is null then raise exception 'Transfer not found' using errcode = 'P0002'; end if;
  lt := inv_loc(p_company_id, tr.to_location_id);
  select * into lf from inv_locations where id = tr.from_location_id;
  h := inv_begin_movement(p_company_id, 'transfer_receive', p_key,
         jsonb_build_object('transfer', p_transfer_id, 'lines', p_lines, 'note', p_note),
         jsonb_build_object('transfer_id', tr.id, 'from_location_id', tr.from_location_id, 'to_location_id', lt.id, 'note', p_note));
  if (h->>'replay')::boolean then return h->'result'; end if;
  v_mid := (h->>'movement_id')::uuid;
  select * into tr from inv_transfers where id = p_transfer_id for update;
  if tr.status <> 'in_transit' then raise exception 'Transfer % is already %', tr.code, tr.status using errcode = '23514'; end if;
  if p_lines is null or jsonb_typeof(p_lines) not in ('array', 'object') or p_lines = '[]'::jsonb or p_lines = '{}'::jsonb then
    raise exception 'Say what arrived: list the items received, or choose that everything arrived' using errcode = '22023';
  end if;
  if p_lines = '{"all": true}'::jsonb then
    select coalesce(jsonb_agg(jsonb_build_object('unit_id', x.id)), '[]'::jsonb) into v_lines from inv_units x
     where x.transfer_id = tr.id and x.custody_kind = 'transit' and x.lifecycle = 'active';
    select v_lines || coalesce(jsonb_agg(jsonb_build_object('item_id', b.item_id, 'qty', b.qty, 'from_condition', b.condition, 'condition', b.condition, 'rental_id', b.rental_id)), '[]'::jsonb) into v_lines
      from inv_balances b where b.transfer_id = tr.id and b.holder_kind = 'transit' and b.qty > 0;
  else
    v_lines := p_lines;
  end if;
  perform inv_lines_array(v_lines);
  perform inv_lock_lines(v_lines);
  for e in select x from jsonb_array_elements(v_lines) x loop
    v_bin := nullif(e->>'bin_id', '')::uuid;
    perform inv_check_bin(v_bin, lt.id);
    if nullif(e->>'unit_id', '') is not null then
      u := inv_unit_lock((e->>'unit_id')::uuid);
      if u.id = any (v_seen) then raise exception '% is listed twice', u.code using errcode = '22023'; end if;
      v_seen := v_seen || u.id;
      if u.custody_kind <> 'transit' or u.transfer_id is distinct from tr.id then
        raise exception '% is not part of transfer % (it is %)', u.code, tr.code, inv_custody_words(u.custody_kind) using errcode = '23514';
      end if;
      v_cond := inv_valid_condition(coalesce(e->>'condition', u.condition));
      perform inv_unit_move(u.id, 'warehouse', lt.id, v_bin, p_condition => v_cond);
      perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, 'transit', 'warehouse', p_from_loc => tr.from_location_id, p_to_loc => lt.id, p_to_bin => v_bin,
                     p_cond_from => u.condition, p_cond_to => v_cond, p_note => e->>'note');
      v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'condition', v_cond, 'available', v_cond in ('good', 'fair'));
    else
      i := inv_get_item(nullif(e->>'item_id', '')::uuid);
      v_qty := inv_check_qty(i.id, (e->>'qty')::numeric);
      v_rental := nullif(e->>'rental_id', '')::uuid;
      for t in select * from inv_take_qty(i.id, v_qty, 'transit', p_transfer => tr.id, p_condition => nullif(e->>'from_condition', ''), p_rental => v_rental,
                                           p_rentals => case when v_rental is null then 'any' else 'only' end, p_where => 'in transit on ' || tr.code) loop
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), t.condition), true);
        v_dest := inv_bal_ensure(i.company_id, i.id, 'warehouse', v_cond, lt.id, v_bin, p_rental => t.rental_id);
        perform inv_bal_change(t.balance_id, -t.taken);
        perform inv_bal_change(v_dest, t.taken);
        perform inv_ml(v_mid, p_company_id, i.id, null, t.taken, 'transit', 'warehouse', p_from_loc => tr.from_location_id, p_to_loc => lt.id, p_to_bin => v_bin,
                       p_from_bal => t.balance_id, p_to_bal => v_dest, p_cond_from => t.condition, p_cond_to => v_cond, p_note => e->>'note');
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', t.taken, 'condition', v_cond, 'available', v_cond = 'good');
      end loop;
    end if;
  end loop;
  select (select count(*) from inv_units x where x.transfer_id = tr.id and x.custody_kind = 'transit' and x.lifecycle = 'active')
       + (select count(*) from inv_balances b where b.transfer_id = tr.id and b.holder_kind = 'transit' and b.qty > 0) into v_left;
  if v_left = 0 then
    update inv_transfers set status = 'received', received_by = auth.uid(), received_at = now() where id = tr.id;
    v_status := 'received';
  else
    v_status := 'in_transit';
  end if;
  return inv_finish_movement(p_company_id, p_key, jsonb_build_object('transfer_id', tr.id, 'transfer_code', tr.code, 'status', v_status, 'still_on_the_way', v_left, 'lines', v_out));
end;
$$;

-- Keep the NEW write paths closed while the old behaviour is in place. They are not removed (their columns, history and recorded results stay), but nobody can call them until the owner re-installs rows 98 to 101.
revoke all on function inv_create_request_once(text, text, uuid, uuid, text, jsonb, text, text, uuid, text) from public, anon, authenticated;
revoke all on function inv_add_request_line_once(text, uuid, uuid, numeric, text, integer) from public, anon, authenticated;
revoke all on function proj_dp_declare_same(uuid, uuid, jsonb) from public, anon, authenticated;

-- DELIBERATELY NOT WITHDRAWN: the founder protection of row 98 (the fixed global CEO and CTO posts, the guards on user_roles, profiles, employees and auth.users, the scoped-appointment policy, revoke_role_grant and the
-- one-effective-grant rule). It only blocks changes that would weaken a permanent post. If the owner must change a post, use b2_r98_101_95_founder_owner_recovery.sql, which is owner-only and recorded.
-- Also NOT withdrawn: the country CEO/CTO rule (only a founder appoints, changes or ends one; a System Administrator cannot), the Sales-founder cover that ends at acceptance, the owner-approved final-instalment balancing
-- (crm_quote_build_content; issued quotation versions keep their frozen amounts) and the client_actor column on keyed request lines (data, kept). None of these can lock out an owner: owner recovery is the SQL file 95.
-- A project return already received at another warehouse keeps its recorded home (inv_units.home_location_id); the baseline function simply no longer sets it.
commit;
