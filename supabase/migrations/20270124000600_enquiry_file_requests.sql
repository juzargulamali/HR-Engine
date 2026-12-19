-- Sales enquiry: the checklist of documents the team has asked the client for (ADDITIVE; touches no existing row; the existing file upload is unchanged).
--
-- One row per requested document: what it is, where it stands (awaiting the client / received / needs a revision / not needed), who chases it, and the next action.
-- A received request points at the file that is ALREADY on the enquiry, so nobody uploads the same document twice.
-- READ: every active Sales member of the company (crm_has_access), as for the enquiry. WRITE: the current owner or a founder only (crm_handover_can_act, migration ...0400).
-- ROLLBACK: drop the three functions, then the table.

create table if not exists crm_file_requests (
  id             uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references crm_opportunities(id) on delete cascade,
  company_id     uuid not null references companies(id),
  label          text not null check (length(btrim(label)) between 1 and 120),
  kind           text not null default 'other' check (kind in ('client_brief', 'purchase_order', 'technical_drawing', 'site_photos', 'other')),
  state          text not null default 'awaiting_client' check (state in ('awaiting_client', 'received', 'needs_revision', 'not_needed')),
  owner_id       uuid references auth.users(id),
  next_action    text check (next_action is null or length(next_action) <= 300),
  file_id        uuid references crm_files(id),
  updated_by     uuid not null references auth.users(id),
  updated_at     timestamptz not null default now(),
  unique (opportunity_id, label),
  constraint crm_file_requests_received_has_file check (state <> 'received' or file_id is not null)
);
alter table crm_file_requests enable row level security;
revoke all on table crm_file_requests from public, anon, authenticated;
grant select on table crm_file_requests to authenticated;
drop policy if exists crm_file_requests_select on crm_file_requests;
create policy crm_file_requests_select on crm_file_requests for select using (crm_has_access(company_id));

create or replace function crm_file_request_save(p_opportunity_id uuid, p_label text, p_kind text, p_state text, p_next_action text default null, p_file_id uuid default null, p_owner uuid default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare o crm_opportunities; v_id uuid; v_owner uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into o from crm_opportunities where id = p_opportunity_id;
  if not found or not crm_handover_can_act(p_opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  if p_file_id is not null and not exists (select 1 from crm_files f where f.id = p_file_id and f.opportunity_id = o.id and f.deleted_at is null) then
    raise exception 'That file is not on this enquiry' using errcode = '23514';
  end if;
  v_owner := coalesce(p_owner, o.owner_id);
  if v_owner is not null and not exists (select 1 from crm_company_grants g where g.user_id = v_owner and g.company_id = o.company_id and g.revoked_at is null) then
    raise exception 'The person who chases this must be on the Sales team of this company' using errcode = '23514';
  end if;
  insert into crm_file_requests (opportunity_id, company_id, label, kind, state, owner_id, next_action, file_id, updated_by)
  values (o.id, o.company_id, btrim(p_label), p_kind, p_state, v_owner, nullif(btrim(p_next_action), ''), p_file_id, auth.uid())
  on conflict (opportunity_id, label) do update
    set kind = excluded.kind, state = excluded.state, owner_id = excluded.owner_id, next_action = excluded.next_action, file_id = excluded.file_id, updated_by = excluded.updated_by, updated_at = now()
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function crm_file_request_remove(p_request_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare r crm_file_requests;
begin
  select * into r from crm_file_requests where id = p_request_id;
  if not found then return; end if;
  if not crm_handover_can_act(r.opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  delete from crm_file_requests where id = r.id;
end;
$$;
revoke all on function crm_file_request_save(uuid, text, text, text, text, uuid, uuid), crm_file_request_remove(uuid) from public, anon;
grant execute on function crm_file_request_save(uuid, text, text, text, text, uuid, uuid), crm_file_request_remove(uuid) to authenticated;
