-- Row 103 (LOCAL PROPOSAL, not published, not installed, no hosted evidence): PR #149 O1. A review flag must be tied to the version of the job folder that was actually checked.
--
-- THE FAULT (proved locally, both orderings): fm1_container_flag(actor, container, reason) only asks "is the folder ready now?". Two callers can run one move; the loser may have read the folder (or the transition) before the
-- winner completed the verified move. Its stale observation ("not where it was recorded") is then written AFTER the winner's apply made the container ready again, and a valid moved_verified folder is held for review with a false
-- "moved outside the OS" message. A re-read before the write cannot be the only protection: the write is a separate call.
--
-- THE CORRECTION: a distinct, service-only function. The caller passes the exact recorded version it checked (the generation that belongs to its own record, the item, the recorded parent and the recorded path). Under the
-- container's row lock, and before ANY write, the function validates the actor, the company switch, the reason, that every version part is present, that the folder is ready, and that it is still that exact version. It then
-- answers `flagged`, `stale` or `not_ready`; a stale or not-ready answer writes nothing (no flag, no audit row). Comparing the item, parent and path as well as the generation also protects the manager review
-- (fm1_container_reconcile), which changes the recorded parent, path or name WITHOUT advancing the move generation.
--
-- The three READ answers that start an observation now also carry the generation of the same locked read (an added key; nothing else in them changes): fm1_container_begin, fm1_link_json (project link) and
-- fm1_transition_get (the generation the move was planned against; only for a person who may act, like the other recorded ids). fm1_container_flag(uuid,uuid,text) is left exactly as row 92 made it, for builds that still call it.
--
-- ADDITIVE AND REPEAT-SAFE: create or replace of four functions; no table, column, policy, trigger or row is touched. Re-running changes nothing. Privileges: the new function is server (service_role) only; the three replaced
-- functions keep the grants they have. ORDER: install this BEFORE the application build that calls the new function. A build that still calls the old flag keeps the old (unguarded) behaviour until it is retired: see the
-- rollout notes in docs/launch-refinement-install-order.md row 103 (pause or drain old writers before relying on the guard).

do $$
begin
  if to_regprocedure('public.fm1_container_flag(uuid,uuid,text)') is null or to_regprocedure('public.fm1_container_begin(uuid,uuid,integer,text)') is null
     or to_regprocedure('public.fm1_link_json(fm1_job_containers)') is null or to_regprocedure('public.fm1_transition_get(uuid)') is null
     or to_regprocedure('public.fm1_actor_can(fm1_job_containers,boolean)') is null or to_regprocedure('public.fm1_company_on(uuid)') is null
     or to_regprocedure('public.fm1_audit_write(uuid,uuid,uuid,text,uuid,jsonb,jsonb,text)') is null then
    raise exception 'Row 103 stopped: row 92 (the job folder functions) is not installed, so nothing was changed';
  end if;
end $$;

-- 1. the generation of the same locked read, added to the three answers that start an observation (an added key only)
create or replace function fm1_container_begin(p_actor uuid, p_opportunity uuid, p_year integer, p_name text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare o crm_opportunities; s file_integration_settings; c fm1_job_containers; v_display text; v_id uuid; v_branch text;
begin
  perform file_act_as(p_actor);
  select * into o from crm_opportunities where id = p_opportunity;
  if not found or not crm_handover_can_act(p_opportunity) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_company_on(o.company_id) then raise exception 'Job folders are not switched on for this company' using errcode = '23514'; end if;
  if not file_cloud_enabled('enquiry', p_opportunity) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  select * into s from file_integration_settings where company_id = o.company_id;
  if not found or s.tenant_ref is null or s.site_ref is null or s.library_ref is null or s.working_root_ref is null or s.protected_root_ref is null or s.working_root_ref = s.protected_root_ref then
    raise exception 'The configured Microsoft site, library or folders are not the ones the owner approved' using errcode = '23514';
  end if;
  if p_year is distinct from extract(year from o.created_at at time zone 'UTC')::integer then raise exception 'That is not the year of this enquiry' using errcode = '22023'; end if;
  if not fm1_safe_name_ok(p_name) then raise exception 'That is not a safe folder name' using errcode = '22023'; end if;
  v_display := o.reference || ' - ' || p_name;
  insert into fm1_job_containers (company_id, opportunity_id, tenant_ref, site_ref, drive_ref, created_year, display_name, intended_path, created_by)
  values (o.company_id, p_opportunity, s.tenant_ref, s.site_ref, s.library_ref, p_year, v_display, fm1_branch_name('enquiries') || '/' || p_year || '/' || v_display, p_actor)
  on conflict (opportunity_id) do nothing returning id into v_id;
  select * into c from fm1_job_containers where opportunity_id = p_opportunity for update;
  if v_id is not null then perform fm1_audit_write(c.company_id, c.id, null, 'container_begun', p_actor, null, jsonb_build_object('path', c.intended_path), null); end if;
  select b.item_id into v_branch from fm1_branches b where b.company_id = c.company_id and b.kind = 'enquiries';
  return jsonb_build_object('id', c.id, 'state', c.state, 'item_id', c.item_id, 'intended_parent', fm1_branch_name('enquiries') || '/' || c.created_year, 'intended_name', c.display_name,
                            'recorded_path', c.recorded_path, 'recorded_parent_item_id', c.recorded_parent_item_id, 'generation', c.generation, 'project_id', c.project_id,
                            'branch_item_id', v_branch, 'attempts_due', c.state = 'pending' and (c.next_attempt_after is null or c.next_attempt_after <= now()), 'created', v_id is not null);
end;
$$;
create or replace function fm1_link_json(c fm1_job_containers) returns jsonb language sql stable
as $$ select jsonb_build_object('container_id', c.id, 'state', c.state, 'item_id', c.item_id, 'parent_item_id', c.recorded_parent_item_id, 'path', c.recorded_path, 'generation', c.generation, 'project_workspace_id', c.project_workspace_id); $$;

create or replace function fm1_transition_get(p_transition uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare t fm1_transitions; c fm1_job_containers; v_checks jsonb; v_need jsonb; v_risks jsonb := '[]'::jsonb; k text; v_act boolean; v_sales text; v_proj text;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into t from fm1_transitions where id = p_transition;
  if not found then return null; end if;
  select * into c from fm1_job_containers where id = t.container_id;
  if not fm1_actor_can(c, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_pilot_ok(c) then return null; end if;
  v_act := fm1_actor_can(c, true);
  v_checks := fm1_transition_checks(c, t.kind);
  v_need := '["access_boundary"]'::jsonb;
  if t.kind in ('to_completed', 'return_to_in_progress', 'return_to_enquiries') then v_need := v_need || '["active_editing", "linked_media"]'::jsonb; end if;
  if t.kind = 'to_completed' and v_checks->>'documents' = 'unchecked' then v_need := v_need || '["documents"]'::jsonb; end if;
  for k in select jsonb_array_elements_text(v_checks->'blocking') loop v_risks := v_risks || jsonb_build_object('code', k, 'text', fm1_risk_text(k)); end loop;
  for k in select jsonb_array_elements_text(v_checks->'warnings') loop v_risks := v_risks || jsonb_build_object('code', k, 'text', fm1_risk_text(k)); end loop;
  select w.root_item_id into v_sales from file_workspaces w where w.id = c.sales_workspace_id;
  select w.root_item_id into v_proj from file_workspaces w where w.id = c.project_workspace_id;
  return jsonb_build_object('id', t.id, 'container_id', t.container_id, 'kind', t.kind, 'state', t.state, 'attempts', t.attempts, 'last_error_kind', t.last_error_kind,
    'from_parent_item_id', case when v_act then t.from_parent_item_id end, 'from_name', t.from_name, 'from_path', t.from_path,
    'to_parent_item_id', case when v_act then t.to_parent_item_id end, 'generation', case when v_act then t.generation end, 'to_name', t.to_name, 'to_path_intended', t.to_path_intended, 'to_branch_kind', t.to_branch_kind, 'to_year', t.to_year,
    'requires', v_need, 'confirmed', t.confirmation is not null, 'perm_fp_before', case when v_act then t.perm_fp_before end, 'risks', v_risks,
    'container_item_id', case when v_act then c.item_id end, 'container_parent_item_id', case when v_act then c.recorded_parent_item_id end,
    'sales_item_id', case when v_act then v_sales end, 'project_item_id', case when v_act then v_proj end);
end;
$$;

-- 2. the guarded flag (service role only)
-- The guarded flag. Required inputs only: nothing defaults, nothing is guessed. Every check happens before the first write.
create or replace function fm1_container_flag_observed(p_actor uuid, p_container uuid, p_reason text, p_expected_generation integer, p_expected_item_id text, p_expected_parent_item_id text, p_expected_path text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers;
begin
  perform file_act_as(p_actor);
  select * into c from fm1_job_containers where id = p_container for update;
  if not found or not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_company_on(c.company_id) then raise exception 'Job folders are not switched on for this company' using errcode = '23514'; end if;
  if p_reason is null or p_reason not in ('renamed', 'displaced', 'missing', 'permissions') then raise exception 'Unknown reason' using errcode = '22023'; end if;
  if p_expected_generation is null or p_expected_generation < 0 or p_expected_item_id is null or length(btrim(p_expected_item_id)) = 0
     or p_expected_parent_item_id is null or length(btrim(p_expected_parent_item_id)) = 0 or p_expected_path is null or length(btrim(p_expected_path)) = 0 then
    raise exception 'The recorded version that was checked is required' using errcode = '22023';
  end if;
  if c.state <> 'ready' then return jsonb_build_object('outcome', 'not_ready', 'state', c.state, 'generation', c.generation); end if;
  if c.generation <> p_expected_generation or c.item_id is distinct from p_expected_item_id or c.recorded_parent_item_id is distinct from p_expected_parent_item_id or c.recorded_path is distinct from p_expected_path then
    return jsonb_build_object('outcome', 'stale', 'state', c.state, 'generation', c.generation);
  end if;
  update fm1_job_containers set state = 'needs_review', updated_at = now() where id = c.id;
  perform fm1_audit_write(c.company_id, c.id, null, 'container_flagged', p_actor, jsonb_build_object('state', 'ready', 'generation', c.generation), jsonb_build_object('state', 'needs_review', 'reason', p_reason), null);
  return jsonb_build_object('outcome', 'flagged', 'state', 'needs_review', 'generation', c.generation);
end;
$$;

do $$
begin
  revoke all on function fm1_container_flag_observed(uuid, uuid, text, integer, text, text, text) from public, anon, authenticated;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function fm1_container_flag_observed(uuid, uuid, text, integer, text, text, text) from service_role;
    grant execute on function fm1_container_flag_observed(uuid, uuid, text, integer, text, text, text) to service_role;
  end if;
end $$;
