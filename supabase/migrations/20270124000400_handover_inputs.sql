-- Sales to Projects: the inputs Sales chooses to hand over (ADDITIVE; touches no existing row).
--
-- A commercial original (priced PO, quotation, proposal, closure evidence) never reaches the project through this path. Sales uploads a SEPARATELY PREPARED clean
-- technical document (a drawing, a client brief, a spec) as an ordinary enquiry file, then chooses it for the handover and CONFIRMS ITS AUDIENCE (the whole assigned
-- team can see it). Files already on an enquiry stay private to the enquiry's owner and the two designated authorities (migration 20270124000200) until someone
-- authorised makes this explicit choice, one file at a time. Nothing is selected by default and nothing is reclassified in bulk.
--
-- WHO MAY CHOOSE: the current owner of the enquiry or a designated commercial authority (crm_can_view_commercial). Nobody else, however privileged otherwise.
-- WHO RECEIVES: the project manager named on the handover (preview, receipt, clarification), and after the PM accepts, every active member of the project.
-- A changed drawing is a NEW file, so it needs a NEW choice; the old choice stays as it was. Receipt by the PM and acceptance of the handover are separate facts.
-- File bytes are not copied: access is issued per request after the check below, so withdrawing a choice or removing the file stops new access at once
-- (an already issued 60-second link and a downloaded copy cannot be recalled).
--
-- ROLLBACK: drop the five functions, then the table (deleting only these selection records).

create table if not exists crm_handover_inputs (
  id                 uuid primary key default gen_random_uuid(),
  handover_id        uuid not null references proj_handovers(id),
  opportunity_id     uuid not null references crm_opportunities(id),
  company_id         uuid not null references companies(id),
  file_id            uuid not null references crm_files(id),
  selected_by        uuid not null references auth.users(id),
  selected_at        timestamptz not null default now(),
  audience_confirmed boolean not null check (audience_confirmed),
  withdrawn_at       timestamptz,
  withdrawn_by       uuid references auth.users(id),
  received_at        timestamptz,
  received_by        uuid references auth.users(id),
  received_note      text check (received_note is null or length(received_note) <= 1000)
);
create unique index if not exists uq_crm_handover_inputs_active on crm_handover_inputs(handover_id, file_id) where withdrawn_at is null;
create index if not exists idx_crm_handover_inputs_handover on crm_handover_inputs(handover_id);

alter table crm_handover_inputs enable row level security;
revoke all on table crm_handover_inputs from public, anon, authenticated;
grant select on table crm_handover_inputs to authenticated;
drop policy if exists crm_handover_inputs_select on crm_handover_inputs;
create policy crm_handover_inputs_select on crm_handover_inputs for select using (crm_can_view_commercial(opportunity_id));

-- Who may see / open the chosen inputs of a handover, and in which role.
create or replace function crm_handover_input_viewer(p_handover_id uuid)
returns text
language plpgsql stable security definer
set search_path = public
as $$
declare h proj_handovers;
begin
  if auth.uid() is null then return null; end if;
  select * into h from proj_handovers where id = p_handover_id;
  if not found then return null; end if;
  if crm_can_view_commercial(h.crm_opportunity_id) then return 'sales'; end if;
  if h.pm_user_id = auth.uid() and h.status in ('pm_assigned', 'clarification_requested', 'accepted', 'submitted') and proj_has_access(h.company_id) then return 'pm'; end if;
  if h.status = 'accepted' and h.project_id is not null and proj_is_active_member(h.project_id) then return 'member'; end if;
  return null;
end;
$$;
revoke all on function crm_handover_input_viewer(uuid) from public, anon;
grant execute on function crm_handover_input_viewer(uuid) to authenticated;

create or replace function crm_handover_select_input(p_handover_id uuid, p_file_id uuid, p_audience_confirmed boolean)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare h proj_handovers; f crm_files; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into h from proj_handovers where id = p_handover_id for update;
  if not found then raise exception 'Handover not found' using errcode = 'P0002'; end if;
  if not crm_can_view_commercial(h.crm_opportunity_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if h.status not in ('draft', 'clarification_requested') then raise exception 'Inputs can be chosen while the handover is a draft or waiting for clarification' using errcode = '23514'; end if;
  if not coalesce(p_audience_confirmed, false) then
    raise exception 'Confirm that everyone assigned to the project may see this file' using errcode = '23514';
  end if;
  select * into f from crm_files where id = p_file_id and opportunity_id = h.crm_opportunity_id and deleted_at is null for share;
  if not found then raise exception 'File not found on this enquiry' using errcode = 'P0002'; end if;
  if f.kind <> 'file' then raise exception 'Only an uploaded file can be handed over, not a link' using errcode = '23514'; end if;
  if f.purpose in ('purchase_order', 'proposal', 'authorised_email') then
    raise exception 'A priced or authorising document stays on the enquiry. Upload a separately prepared technical copy instead' using errcode = '23514';
  end if;
  if f.mime_type not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp') then
    raise exception 'Only a PDF or a picture can be handed over' using errcode = '23514';
  end if;
  select id into v_id from crm_handover_inputs where handover_id = h.id and file_id = f.id and withdrawn_at is null;
  if v_id is not null then return v_id; end if;                       -- repeated click or retry: the same choice
  insert into crm_handover_inputs (handover_id, opportunity_id, company_id, file_id, selected_by, audience_confirmed)
  values (h.id, h.crm_opportunity_id, h.company_id, f.id, auth.uid(), true) returning id into v_id;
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
  if not crm_can_view_commercial(i.opportunity_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if i.withdrawn_at is null then update crm_handover_inputs set withdrawn_at = now(), withdrawn_by = auth.uid() where id = i.id; end if;
end;
$$;

-- The chosen inputs, as the caller is allowed to see them. File identity only: no storage path, no uploader, nothing commercial.
create or replace function proj_handover_inputs(p_handover_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare role_ text := crm_handover_input_viewer(p_handover_id);
begin
  if role_ is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'file_id', i.file_id, 'label', coalesce(f.label, f.original_name), 'name', f.original_name, 'mime_type', f.mime_type, 'size_bytes', f.size_bytes,
      'selected_at', i.selected_at, 'received_at', i.received_at,
      'state', case when i.withdrawn_at is not null then 'withdrawn' when f.deleted_at is not null then 'unavailable' else 'available' end)
      order by i.selected_at, i.id)
    from crm_handover_inputs i join crm_files f on f.id = i.file_id
    where i.handover_id = p_handover_id and (i.withdrawn_at is null or role_ = 'sales')
  ), '[]'::jsonb);
end;
$$;

-- The one door to the bytes: returns the storage path only for a live, chosen, unwithdrawn input the caller may see. The action signs a short link from it.
create or replace function proj_handover_input_access(p_input_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare i crm_handover_inputs; f crm_files; role_ text;
begin
  select * into i from crm_handover_inputs where id = p_input_id;
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
  role_ := crm_handover_input_viewer(i.handover_id);
  if role_ is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  if i.withdrawn_at is not null then raise exception 'This input was withdrawn' using errcode = '23514'; end if;
  select * into f from crm_files where id = i.file_id;
  if f.deleted_at is not null or f.storage_path is null then raise exception 'This file is no longer available' using errcode = '23514'; end if;
  return jsonb_build_object('storage_path', f.storage_path, 'name', f.original_name);
end;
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
  if h.pm_user_id is distinct from auth.uid() or not proj_has_access(h.company_id) then raise exception 'Only the project manager on this handover can record receipt' using errcode = '42501'; end if;
  if crm_handover_input_viewer(i.handover_id) is distinct from 'pm' then raise exception 'Only the project manager on this handover can record receipt' using errcode = '42501'; end if;
  if i.withdrawn_at is not null then raise exception 'This input was withdrawn' using errcode = '23514'; end if;
  if i.received_at is null then update crm_handover_inputs set received_at = now(), received_by = auth.uid(), received_note = nullif(btrim(p_note), '') where id = i.id; end if;
end;
$$;

revoke all on function crm_handover_select_input(uuid, uuid, boolean), crm_handover_withdraw_input(uuid), proj_handover_inputs(uuid), proj_handover_input_access(uuid), proj_handover_receive_input(uuid, text) from public, anon;
grant execute on function crm_handover_select_input(uuid, uuid, boolean), crm_handover_withdraw_input(uuid), proj_handover_inputs(uuid), proj_handover_input_access(uuid), proj_handover_receive_input(uuid, text) to authenticated;
