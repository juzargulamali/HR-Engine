-- Sales to Projects: the inputs Sales chooses to hand over (ADDITIVE; touches no existing row).
--
-- READ is not ACTION. Every active Sales member of the company (crm_has_access) can see an enquiry, its commercial material and the list of chosen inputs, as before.
-- CHOOSING, WITHDRAWING and CLEARING are actions: only the current owner of the enquiry or a founder of the company (the same rule as crm_require_owner_or_founder).
-- A peer, a former owner and a Sales member with no capability can read; none of them can clear, choose or withdraw.
--
-- A commercial original (priced PO, quotation, proposal, closure evidence) never reaches the project. A file reaches the project only when it has been SEPARATELY CLEARED:
-- the owner (or a founder) clears one exact stored file (path + size + type, recorded at clearance) and confirms the audience (everyone assigned to the project can see it).
-- A file that is linked to a proposal or a quotation, or tagged as a PO, proposal or authorising e-mail, can never be cleared, however it is labelled (brief / other).
-- A file that is not cleared stays inside Sales. The clearance is rechecked every time the file is opened, listed or chosen; deleting, re-tagging or linking the file to a
-- proposal afterwards stops access at once (an already issued 60-second link and a downloaded copy cannot be recalled).
-- Nothing is selected by default and nothing is reclassified in bulk. A changed drawing is a NEW file, so it needs NEW clearance and a NEW choice; the old choice stays.
--
-- WHO RECEIVES: the project manager named on the handover (preview, receipt, clarification), and after the PM accepts, every active member of the project.
-- Receipt by the PM and acceptance of the handover are separate facts. File bytes are not copied: access is issued per request after the checks below.
--
-- ROLLBACK: drop the functions, then the two tables (deleting only these clearance and selection records).

-- READ check: an active Sales member of the opportunity's company. ACTION check: the current owner or a founder of that company.
create or replace function crm_handover_can_read(p_opportunity_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from crm_opportunities o where o.id = p_opportunity_id and crm_has_access(o.company_id));
$$;
create or replace function crm_handover_can_act(p_opportunity_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from crm_opportunities o where o.id = p_opportunity_id and crm_has_access(o.company_id)
                 and (o.owner_id = auth.uid() or crm_is_founder(o.company_id)));
$$;
revoke all on function crm_handover_can_read(uuid), crm_handover_can_act(uuid) from public, anon;
grant execute on function crm_handover_can_read(uuid), crm_handover_can_act(uuid) to authenticated;

-- Is this file one a project may ever see? Never when it is linked to a proposal or quotation, or tagged as a priced / authorising original.
create or replace function crm_file_is_commercial_original(p_file_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((select f.purpose in ('purchase_order', 'proposal', 'authorised_email') from crm_files f where f.id = p_file_id), true)
      or exists (select 1 from crm_proposals pr where pr.file_id = p_file_id)
      or exists (select 1 from crm_quotation_lines ql where ql.image_file_id = p_file_id);
$$;
revoke all on function crm_file_is_commercial_original(uuid) from public, anon, authenticated;

-- THE one eligibility rule for a project hand-over, used to offer, clear, select, open and receive: an uploaded, undeleted PDF or picture that Sales has EXPLICITLY classified
-- as the technical brief (purpose 'brief') and that is not a commercial original. An unclassified ('other') file, an ambiguous BOQ, a quotation image, a proposal, a purchase order
-- or an authorising email is never eligible: it stays inside Sales. A clean technical export is a separate file classified as a brief, with the owner's exact-file audience confirmation.
create or replace function crm_file_is_handover_eligible(p_file_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from crm_files f where f.id = p_file_id and f.kind = 'file' and f.deleted_at is null and f.purpose = 'brief'
                   and f.mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp'))
     and not crm_file_is_commercial_original(p_file_id);
$$;
revoke all on function crm_file_is_handover_eligible(uuid) from public, anon, authenticated;

-- The list OFFERED to the owner is the same rule, not a lookalike filter: only files that crm_file_is_handover_eligible accepts, and only display fields. Readable by whoever may read the enquiry.
create or replace function crm_handover_offerable_files(p_opportunity uuid)
returns table (id uuid, label text, name text, size_bytes bigint, purpose text)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not crm_handover_can_read(p_opportunity) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return query select f.id, coalesce(f.label, f.original_name, 'File'), coalesce(f.original_name, ''), f.size_bytes, f.purpose
               from crm_files f where f.opportunity_id = p_opportunity and crm_file_is_handover_eligible(f.id) order by f.created_at desc;
end;
$$;
revoke all on function crm_handover_offerable_files(uuid) from public, anon;
grant execute on function crm_handover_offerable_files(uuid) to authenticated;

create table if not exists crm_file_clearances (
  id                 uuid primary key default gen_random_uuid(),
  file_id            uuid not null references crm_files(id),
  opportunity_id     uuid not null references crm_opportunities(id),
  company_id         uuid not null references companies(id),
  storage_path       text not null,
  size_bytes         bigint not null,
  mime_type          text not null,
  cleared_by         uuid not null references auth.users(id),
  cleared_at         timestamptz not null default now(),
  audience_confirmed boolean not null check (audience_confirmed),
  revoked_at         timestamptz,
  revoked_by         uuid references auth.users(id)
);
create unique index if not exists uq_crm_file_clearances_active on crm_file_clearances(file_id) where revoked_at is null;
alter table crm_file_clearances enable row level security;
revoke all on table crm_file_clearances from public, anon, authenticated;
grant select on table crm_file_clearances to authenticated;
drop policy if exists crm_file_clearances_select on crm_file_clearances;
create policy crm_file_clearances_select on crm_file_clearances for select using (crm_handover_can_read(opportunity_id));

-- Is the clearance of this input still good right now? (exact stored file, not deleted, not commercial, clearance not revoked)
create or replace function crm_input_still_cleared(p_file_id uuid, p_clearance_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from crm_file_clearances c join crm_files f on f.id = c.file_id
    where c.id = p_clearance_id and c.file_id = p_file_id and c.revoked_at is null
      and f.deleted_at is null and f.kind = 'file' and f.storage_path = c.storage_path and f.size_bytes = c.size_bytes and f.mime_type = c.mime_type
      and crm_file_is_handover_eligible(f.id));
$$;
revoke all on function crm_input_still_cleared(uuid, uuid) from public, anon, authenticated;

create or replace function crm_file_clear_for_project(p_file_id uuid, p_audience_confirmed boolean)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare f crm_files; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into f from crm_files where id = p_file_id and deleted_at is null for share;
  if not found then raise exception 'File not found' using errcode = 'P0002'; end if;
  if not crm_handover_can_act(f.opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can clear a file for the project' using errcode = '42501'; end if;
  if not coalesce(p_audience_confirmed, false) then raise exception 'Confirm that everyone assigned to the project may see this file' using errcode = '23514'; end if;
  if f.kind <> 'file' then raise exception 'Only an uploaded file can be handed over, not a link' using errcode = '23514'; end if;
  if not crm_file_is_handover_eligible(f.id) then
    raise exception 'Only a file classified as the client brief or a technical document, never a priced, proposal-linked or authorising original and never an unclassified file, can be handed over. Upload a separately prepared technical copy and classify it as a brief' using errcode = '23514';
  end if;
  select id into v_id from crm_file_clearances where file_id = f.id and revoked_at is null;
  if v_id is not null then return v_id; end if;
  insert into crm_file_clearances (file_id, opportunity_id, company_id, storage_path, size_bytes, mime_type, cleared_by, audience_confirmed)
  values (f.id, f.opportunity_id, f.company_id, f.storage_path, f.size_bytes, f.mime_type, auth.uid(), true) returning id into v_id;
  return v_id;
end;
$$;

create or replace function crm_file_clearance_revoke(p_file_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare c crm_file_clearances;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into c from crm_file_clearances where file_id = p_file_id and revoked_at is null for update;
  if not found then return; end if;
  if not crm_handover_can_act(c.opportunity_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  update crm_file_clearances set revoked_at = now(), revoked_by = auth.uid() where id = c.id;
end;
$$;
revoke all on function crm_file_clear_for_project(uuid, boolean), crm_file_clearance_revoke(uuid) from public, anon;
grant execute on function crm_file_clear_for_project(uuid, boolean), crm_file_clearance_revoke(uuid) to authenticated;

create table if not exists crm_handover_inputs (
  id                 uuid primary key default gen_random_uuid(),
  handover_id        uuid not null references proj_handovers(id),
  opportunity_id     uuid not null references crm_opportunities(id),
  company_id         uuid not null references companies(id),
  file_id            uuid not null references crm_files(id),
  clearance_id       uuid not null references crm_file_clearances(id),
  language           text not null default 'both' check (language in ('en', 'ar', 'both')),
  supersedes_input_id uuid references crm_handover_inputs(id),
  after_acceptance   boolean not null default false,
  reviewed_at        timestamptz,
  reviewed_by        uuid references auth.users(id),
  review_note        text check (review_note is null or length(review_note) <= 1000),
  selected_by        uuid not null references auth.users(id),
  selected_at        timestamptz not null default now(),
  audience_confirmed boolean not null check (audience_confirmed),
  withdrawn_at       timestamptz,
  withdrawn_by       uuid references auth.users(id),
  received_at        timestamptz,
  received_by        uuid references auth.users(id),
  received_note      text check (received_note is null or length(received_note) <= 1000)
);
-- seq is the order the choices were MADE (assigned inside the handover lock), so chain order never depends on clock timestamps or ids.
alter table crm_handover_inputs add column if not exists seq bigint generated always as identity;
create unique index if not exists uq_crm_handover_inputs_active on crm_handover_inputs(handover_id, file_id) where withdrawn_at is null;
create index if not exists idx_crm_handover_inputs_handover on crm_handover_inputs(handover_id);

alter table crm_handover_inputs enable row level security;
revoke all on table crm_handover_inputs from public, anon, authenticated;
grant select on table crm_handover_inputs to authenticated;
drop policy if exists crm_handover_inputs_select on crm_handover_inputs;
create policy crm_handover_inputs_select on crm_handover_inputs for select using (crm_handover_can_read(opportunity_id));

-- Who may see / open the chosen inputs of a handover, and in which role.
-- Is the caller the NAMED, current project manager of this handover? Decided only from the handover row and the caller's Projects access, never from whether the caller can also read Sales.
create or replace function crm_handover_input_is_pm(p_handover_id uuid)
returns boolean
language plpgsql stable security definer
set search_path = public
as $$
declare h proj_handovers;
begin
  if auth.uid() is null then return false; end if;
  select * into h from proj_handovers where id = p_handover_id;
  if not found then return false; end if;
  return h.pm_user_id = auth.uid() and h.status in ('pm_assigned', 'clarification_requested', 'accepted', 'submitted') and proj_has_access(h.company_id);
end;
$$;
revoke all on function crm_handover_input_is_pm(uuid) from public, anon;
grant execute on function crm_handover_input_is_pm(uuid) to authenticated;

-- Which audience is the caller reading as? 'sales' (the enquiry's Sales screen: everything chosen), 'pm' (the named project manager) or 'member' (an active member of the accepted project).
-- p_as_project = true is the project screens: a person who is also in Sales is then treated as the project audience only (a member sees approved inputs only).
create or replace function crm_handover_input_viewer(p_handover_id uuid, p_as_project boolean default false)
returns text
language plpgsql stable security definer
set search_path = public
as $$
declare h proj_handovers;
begin
  if auth.uid() is null then return null; end if;
  select * into h from proj_handovers where id = p_handover_id;
  if not found then return null; end if;
  if not p_as_project and crm_handover_can_read(h.crm_opportunity_id) then return 'sales'; end if;
  if crm_handover_input_is_pm(p_handover_id) then return 'pm'; end if;
  if h.status = 'accepted' and h.project_id is not null and proj_is_active_member(h.project_id) then return 'member'; end if;
  return null;
end;
$$;
revoke all on function crm_handover_input_viewer(uuid, boolean) from public, anon;
grant execute on function crm_handover_input_viewer(uuid, boolean) to authenticated;

-- ONE current version per replacement chain. A chain is the inputs linked by "replaces". Links are followed through withdrawn or unavailable members, so removing a middle version never
-- strands a later one. The successor of an input is the most recently chosen VALID version after it (not withdrawn, still cleared, reviewed when it came after acceptance); an
-- earlier version reviewed later never competes with a newer one. Internal helpers: not callable by clients.
create or replace function crm_handover_input_successor(p_input uuid)
returns uuid
language sql stable security definer
set search_path = public
as $$
  with recursive chain(id) as (
    select n.id from crm_handover_inputs n where n.supersedes_input_id = p_input
    union
    select n.id from crm_handover_inputs n join chain c on n.supersedes_input_id = c.id
  )
  select n.id from chain c join crm_handover_inputs n on n.id = c.id
  where n.withdrawn_at is null and (not n.after_acceptance or n.reviewed_at is not null) and crm_input_still_cleared(n.file_id, n.clearance_id)
  order by n.seq desc limit 1;
$$;
-- The end of a chain: where a new replacement attaches. A stale choice (the person still pointed at V1 after V2 was sent) joins the END of the chain instead of making a second branch.
create or replace function crm_handover_chain_tip(p_input uuid)
returns uuid
language sql stable security definer
set search_path = public
as $$
  with recursive chain(id) as (
    select n.id from crm_handover_inputs n where n.supersedes_input_id = p_input
    union
    select n.id from crm_handover_inputs n join chain c on n.supersedes_input_id = c.id
  )
  select coalesce((select n.id from chain c join crm_handover_inputs n on n.id = c.id where n.withdrawn_at is null order by n.seq desc limit 1), p_input);
$$;
revoke all on function crm_handover_input_successor(uuid), crm_handover_chain_tip(uuid) from public, anon, authenticated;

create or replace function crm_handover_select_input(p_handover_id uuid, p_file_id uuid, p_audience_confirmed boolean, p_language text default 'both', p_replaces uuid default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare h proj_handovers; f crm_files; v_id uuid; v_clear uuid; v_after boolean;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into h from proj_handovers where id = p_handover_id for update;
  if not found then raise exception 'Handover not found' using errcode = 'P0002'; end if;
  if not crm_handover_can_act(h.crm_opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can choose inputs' using errcode = '42501'; end if;
  if h.status not in ('draft', 'clarification_requested', 'accepted') then raise exception 'Inputs can be chosen while the handover is a draft, waiting for clarification, or accepted (a later file is a change the project manager reviews)' using errcode = '23514'; end if;
  if p_language not in ('en', 'ar', 'both') then raise exception 'Language must be English, Arabic or both' using errcode = '23514'; end if;
  if p_replaces is not null and not exists (select 1 from crm_handover_inputs r where r.id = p_replaces and r.handover_id = h.id) then raise exception 'The file to replace is not on this handover' using errcode = '23514'; end if;
  if p_replaces is not null and exists (select 1 from crm_handover_inputs r where r.id = p_replaces and r.withdrawn_at is not null) then
    raise exception 'The file you chose to replace was withdrawn. Refresh the list and choose the file that is current now' using errcode = '23514';
  end if;
  if p_replaces is not null and not exists (select 1 from crm_handover_inputs r where r.id = p_replaces and r.handover_id = h.id and r.language = p_language) then
    raise exception 'A replacement must be in the same language as the file it replaces, so an English file never takes the place of an Arabic one' using errcode = '23514';
  end if;
  if not coalesce(p_audience_confirmed, false) then
    raise exception 'Confirm that everyone assigned to the project may see this file' using errcode = '23514';
  end if;
  select * into f from crm_files where id = p_file_id and opportunity_id = h.crm_opportunity_id and deleted_at is null for share;
  if not found then raise exception 'File not found on this enquiry' using errcode = 'P0002'; end if;
  if f.kind <> 'file' then raise exception 'Only an uploaded file can be handed over, not a link' using errcode = '23514'; end if;
  select id into v_clear from crm_file_clearances where file_id = f.id and revoked_at is null;
  if v_clear is null or not crm_input_still_cleared(f.id, v_clear) then
    raise exception 'This file has not been cleared for the project. Clear a separately prepared technical copy first' using errcode = '23514';
  end if;
  select id into v_id from crm_handover_inputs where handover_id = h.id and file_id = f.id and withdrawn_at is null;
  if v_id is not null then return v_id; end if;                       -- repeated click or retry: the same choice
  v_after := h.status = 'accepted';
  if p_replaces is not null then p_replaces := crm_handover_chain_tip(p_replaces); end if;   -- a stale target joins the end of its chain: never a second current version
  insert into crm_handover_inputs (handover_id, opportunity_id, company_id, file_id, clearance_id, selected_by, audience_confirmed, language, supersedes_input_id, after_acceptance)
  values (h.id, h.crm_opportunity_id, h.company_id, f.id, v_clear, auth.uid(), true, p_language, p_replaces, v_after) returning id into v_id;
  return v_id;
end;
$$;

create or replace function crm_handover_withdraw_input(p_input_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare i crm_handover_inputs;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into i from crm_handover_inputs where id = p_input_id for update;
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
  if not crm_handover_can_act(i.opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can withdraw an input' using errcode = '42501'; end if;
  if i.withdrawn_at is null then update crm_handover_inputs set withdrawn_at = now(), withdrawn_by = auth.uid() where id = i.id; end if;
end;
$$;

-- The chosen inputs, as the caller is allowed to see them. File identity only: no storage path, no uploader, nothing commercial.
create or replace function proj_handover_inputs(p_handover_id uuid, p_as_project boolean default false)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare role_ text := crm_handover_input_viewer(p_handover_id, p_as_project);
begin
  if role_ is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'file_id', i.file_id,
      -- what the project audience may know about a record that is no longer available: nothing about the file (no name, label, type or size)
      'label', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then coalesce(f.label, f.original_name) else null end,
      'name', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.original_name else null end,
      'mime_type', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.mime_type else null end,
      'size_bytes', case when role_ = 'sales' or (i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)) then f.size_bytes else null end,
      'language', i.language, 'selected_at', i.selected_at, 'received_at', i.received_at, 'replaces', i.supersedes_input_id,
      -- replaced only by a replacement that is valid NOW: reviewed (or part of the handover), not withdrawn and still cleared. Otherwise the accepted file stays current.
      'replaced_by', crm_handover_input_successor(i.id),
      'review_state', case when i.after_acceptance and i.reviewed_at is null then 'awaiting_review' when i.after_acceptance then 'reviewed' else 'with_handover' end,
      'reviewed_at', i.reviewed_at,
      'state', case when i.withdrawn_at is not null then 'withdrawn' when not crm_input_still_cleared(i.file_id, i.clearance_id) then 'unavailable' else 'available' end)
      order by i.selected_at, i.id)
    from crm_handover_inputs i join crm_files f on f.id = i.file_id
    where i.handover_id = p_handover_id and (i.withdrawn_at is null or role_ = 'sales')
      and (role_ <> 'member' or not i.after_acceptance or i.reviewed_at is not null)      -- a project member sees a later change only once the PM has reviewed it
  ), '[]'::jsonb);
end;
$$;

-- The one door to the bytes: returns the storage path only for a live, chosen, unwithdrawn input the caller may see. The action signs a short link from it.
create or replace function proj_handover_input_access(p_input_id uuid, p_as_project boolean default false)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare i crm_handover_inputs; f crm_files; role_ text;
begin
  select * into i from crm_handover_inputs where id = p_input_id;
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
  role_ := crm_handover_input_viewer(i.handover_id, p_as_project);
  if role_ is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  if i.withdrawn_at is not null then raise exception 'This input was withdrawn' using errcode = '23514'; end if;
  if role_ = 'member' and i.after_acceptance and i.reviewed_at is null then raise exception 'This change is waiting for the project manager to review it' using errcode = '42501'; end if;
  select * into f from crm_files where id = i.file_id;
  if f.storage_path is null or not crm_input_still_cleared(i.file_id, i.clearance_id) then raise exception 'This file is no longer available to the project' using errcode = '23514'; end if;
  return jsonb_build_object('storage_path', f.storage_path, 'name', f.original_name);
end;
$$;

-- The handover whose chosen inputs belong to a project: its accepted handover, for an active member of that project. Null when there is none.
create or replace function proj_project_handover_id(p_project_id uuid)
returns uuid
language sql stable security definer
set search_path = public
as $$
  select h.id from proj_handovers h where h.project_id = p_project_id and h.status = 'accepted' and proj_is_active_member(p_project_id) order by h.created_at desc limit 1;
$$;

-- For the Project Manager: how many later Sales files wait for review, per project (My Work and the project pages show it).
create or replace function proj_sales_inputs_awaiting_review()
returns table (project_id uuid, project_name text, awaiting integer)
language sql stable security definer
set search_path = public
as $$
  -- Only for the NAMED PM with active Projects access in that company (the same rule as review), and only reviews the PM can actually act on: not withdrawn, still cleared.
  select h.project_id, p.name, count(*)::integer
  from crm_handover_inputs i join proj_handovers h on h.id = i.handover_id join proj_projects p on p.id = h.project_id
  where auth.uid() is not null and h.status = 'accepted' and h.project_id is not null and crm_handover_input_is_pm(h.id)
    and i.after_acceptance and i.reviewed_at is null and i.withdrawn_at is null and crm_input_still_cleared(i.file_id, i.clearance_id)
  group by h.project_id, p.name;
$$;

-- Receipt by the project manager: a separate fact from accepting the handover. Idempotent.
create or replace function proj_handover_receive_input(p_input_id uuid, p_note text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare i crm_handover_inputs; h proj_handovers;
begin
  select * into i from crm_handover_inputs where id = p_input_id for update;
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
  select * into h from proj_handovers where id = i.handover_id;
  if not crm_handover_input_is_pm(i.handover_id) then raise exception 'Only the project manager on this handover can record receipt' using errcode = '42501'; end if;
  if i.withdrawn_at is not null then raise exception 'This input was withdrawn' using errcode = '23514'; end if;
  if not crm_input_still_cleared(i.file_id, i.clearance_id) then raise exception 'This file is no longer available to the project' using errcode = '23514'; end if;
  if i.received_at is null then update crm_handover_inputs set received_at = now(), received_by = auth.uid(), received_note = nullif(btrim(p_note), '') where id = i.id; end if;
end;
$$;

-- The project manager's deliberate review of a LATER file (a change after acceptance). Until then members do not see it; the file it replaces stays available.
create or replace function proj_handover_review_input(p_input_id uuid, p_note text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare i crm_handover_inputs;
begin
  select * into i from crm_handover_inputs where id = p_input_id for update;
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
  if not crm_handover_input_is_pm(i.handover_id) then raise exception 'Only the project manager on this handover can review a change' using errcode = '42501'; end if;
  if i.withdrawn_at is not null then raise exception 'This input was withdrawn' using errcode = '23514'; end if;
  if not crm_input_still_cleared(i.file_id, i.clearance_id) then raise exception 'This file is no longer available to the project' using errcode = '23514'; end if;
  if not i.after_acceptance then raise exception 'This file came with the handover and needs no review' using errcode = '23514'; end if;
  if i.reviewed_at is null then update crm_handover_inputs set reviewed_at = now(), reviewed_by = auth.uid(), review_note = nullif(btrim(p_note), '') where id = i.id; end if;
end;
$$;

revoke all on function crm_handover_select_input(uuid, uuid, boolean, text, uuid), crm_handover_withdraw_input(uuid), proj_handover_inputs(uuid, boolean), proj_handover_input_access(uuid, boolean), proj_handover_receive_input(uuid, text), proj_handover_review_input(uuid, text), proj_project_handover_id(uuid), proj_sales_inputs_awaiting_review() from public, anon;
grant execute on function crm_handover_select_input(uuid, uuid, boolean, text, uuid), crm_handover_withdraw_input(uuid), proj_handover_inputs(uuid, boolean), proj_handover_input_access(uuid, boolean), proj_handover_receive_input(uuid, text), proj_handover_review_input(uuid, text), proj_project_handover_id(uuid), proj_sales_inputs_awaiting_review() to authenticated;
