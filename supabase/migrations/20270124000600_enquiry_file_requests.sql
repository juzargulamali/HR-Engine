-- Sales enquiry: the checklist of documents the team has asked the client for (ADDITIVE; touches no existing row; the existing file upload is unchanged).
--
-- One row per requested document: what it is, where it stands (awaiting the client / received / needs a revision / not needed), who chases it, and the next action.
-- A received request points at the file that is ALREADY on the enquiry, so nobody uploads the same document twice.
-- READ: every active Sales member of the company (crm_has_access), as for the enquiry. WRITE: the current owner or a founder only (crm_handover_can_act, migration ...0400).
-- ROW IDENTITY AND FRESHNESS (checklist integrity): every change after Add names the row by its id and, for anything that changes what the row SAYS (state, file, next action) or deletes it, the
-- revision the person was looking at. The database compares it under a row lock, so a stale screen can never overwrite a newer change, recreate a removed row or overwrite its replacement
-- (a replacement is a different id). Changing only WHO chases a document does not touch those fields, so it needs no revision and never loses a file attached meanwhile.
-- NAMES: one document name per enquiry, compared without case or surrounding/repeated spaces, enforced by a unique index (so two simultaneous Adds cannot both succeed). The same name is valid on other enquiries.
-- REFUSAL CODES: a stale, replaced or removed refusal is raised as 23514 (as the Sales write rules do), NEVER as SQLSTATE 40001. PostgREST retries a transaction that fails with 40001 and, when the check
-- fails every time, never answers (observed against the local data API: no reply in 10 seconds), so a stale screen would hang instead of showing the message.
-- ROLLBACK: drop the functions, then the table (crm_file_pilot_90_rollback.sql).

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
  revision       bigint not null default 1,
  constraint crm_file_requests_received_has_file check (state <> 'received' or file_id is not null)
);
-- A database that already holds the earlier draft of this table (local rehearsals only; the hosted database has never had it) gets the same shape: the revision column, no case-sensitive key.
alter table crm_file_requests add column if not exists revision bigint not null default 1;
alter table crm_file_requests drop constraint if exists crm_file_requests_opportunity_id_label_key;
create or replace function crm_file_request_label_key(p_label text) returns text
language sql immutable parallel safe
as $$ select lower(regexp_replace(btrim(p_label), '\s+', ' ', 'g')) $$;
-- If a database already held names that differ only by case or spacing, this index creation FAILS and says which; nothing is merged or deleted silently.
create unique index if not exists crm_file_requests_name_uq on crm_file_requests (opportunity_id, crm_file_request_label_key(label));
alter table crm_file_requests enable row level security;
revoke all on table crm_file_requests from public, anon, authenticated;
grant select on table crm_file_requests to authenticated;
drop policy if exists crm_file_requests_select on crm_file_requests;
create policy crm_file_requests_select on crm_file_requests for select using (crm_has_access(company_id));

-- The earlier drafts named a row by its label and overwrote it (an upsert). That cannot tell a stale screen from a current one, so those signatures are removed (nothing hosted ever had them).
drop function if exists crm_file_request_save(uuid, text, text, text, text, uuid, uuid);
drop function if exists crm_file_request_remove(uuid);

-- ADD is insert-only. A name already on the enquiry (compared without case or extra spaces) is told so and the existing row is never touched. Two screens adding at once are decided by the unique
-- index, not by a check-then-insert: whichever commits second finds the name taken and gets the same friendly message.
create or replace function crm_file_request_add(p_opportunity_id uuid, p_label text, p_kind text, p_owner uuid default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare o crm_opportunities; v_id uuid; v_owner uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into o from crm_opportunities where id = p_opportunity_id;
  if not found or not crm_handover_can_act(p_opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  v_owner := coalesce(p_owner, o.owner_id);
  if v_owner is not null and not exists (select 1 from crm_company_grants g where g.user_id = v_owner and g.company_id = o.company_id and g.revoked_at is null) then
    raise exception 'The person who chases this must be on the Sales team of this company' using errcode = '23514';
  end if;
  insert into crm_file_requests (opportunity_id, company_id, label, kind, state, owner_id, updated_by)
  values (o.id, o.company_id, btrim(p_label), p_kind, 'awaiting_client', v_owner, auth.uid())
  on conflict (opportunity_id, crm_file_request_label_key(label)) do nothing returning id into v_id;
  if v_id is null then raise exception 'This document is already on the list' using errcode = '23505'; end if;
  return v_id;
end;
$$;

-- CHANGE WHAT A ROW SAYS: its state, next action and file (this is also how a file is attached: state 'received' with the file). The row is named by id and the revision the person saw.
--   * the row is gone (removed, possibly recreated under the same name, which is a different id): refused, nothing is created or changed;
--   * the row changed since the person looked (another state change, another file): refused, nothing is overwritten;
--   * the SAME attach repeated (the row is already Received with exactly that file): succeeds without a change, so a retry after a lost reply is safe;
--   * who chases, the kind and the name are never changed here.
-- The row lock makes "compare, then change" one step, so two simultaneous changes cannot both pass.
create or replace function crm_file_request_save(p_request_id uuid, p_expected_revision bigint, p_state text, p_next_action text default null, p_file_id uuid default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare r crm_file_requests;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into r from crm_file_requests where id = p_request_id for update;
  if not found then raise exception 'This document was removed from the list by someone else. The latest list is shown.' using errcode = '23514'; end if;
  if not crm_handover_can_act(r.opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  if r.revision is distinct from p_expected_revision then
    if p_state = 'received' and r.state = 'received' and p_file_id is not null and r.file_id = p_file_id then return r.id; end if;
    raise exception 'This document was changed by someone else. The latest version is shown; check it and try again.' using errcode = '23514';
  end if;
  if p_state not in ('awaiting_client', 'received', 'needs_revision', 'not_needed') then raise exception 'Choose where this document stands' using errcode = '23514'; end if;
  if p_file_id is not null and not exists (select 1 from crm_files f where f.id = p_file_id and f.opportunity_id = r.opportunity_id and f.deleted_at is null) then
    raise exception 'That file is not on this enquiry' using errcode = '23514';
  end if;
  -- A purchase order is a commercial original. A file that was added as the client brief (the only purpose a project hand-over accepts) can never also be held as the purchase order:
  -- the row's kind and the file's own classification must agree, however the file reached the enquiry (upload, existing file, a Microsoft revision reused for another row).
  if r.kind = 'purchase_order' and p_file_id is not null and exists (select 1 from crm_files f where f.id = p_file_id and f.purpose = 'brief') then
    raise exception 'This file was added as a client brief or technical document, so it cannot also be the purchase order. Add the purchase order as its own file' using errcode = '23514';
  end if;
  update crm_file_requests set state = p_state, next_action = nullif(btrim(p_next_action), ''), file_id = p_file_id, updated_by = auth.uid(), updated_at = now(), revision = revision + 1 where id = r.id;
  return r.id;
end;
$$;

-- CHANGE WHO CHASES: only that, by row id, with no revision. It never writes the state, file or next action, so another person's newer change to those survives it. A removed row is refused, never recreated.
create or replace function crm_file_request_set_owner(p_request_id uuid, p_owner uuid)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare r crm_file_requests; o crm_opportunities; v_owner uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into r from crm_file_requests where id = p_request_id for update;
  if not found then raise exception 'This document was removed from the list by someone else. The latest list is shown.' using errcode = '23514'; end if;
  if not crm_handover_can_act(r.opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  select * into o from crm_opportunities where id = r.opportunity_id;
  v_owner := coalesce(p_owner, o.owner_id);
  if v_owner is not null and not exists (select 1 from crm_company_grants g where g.user_id = v_owner and g.company_id = o.company_id and g.revoked_at is null) then
    raise exception 'The person who chases this must be on the Sales team of this company' using errcode = '23514';
  end if;
  update crm_file_requests set owner_id = v_owner, updated_by = auth.uid(), updated_at = now() where id = r.id;
  return r.id;
end;
$$;

-- REMOVE: by id and the revision the person saw. Already removed is not an error (nothing to do). A row that changed since the person looked (for example a file was attached) is NOT removed from a stale screen.
create or replace function crm_file_request_remove(p_request_id uuid, p_expected_revision bigint)
returns void
language plpgsql security definer
set search_path = public
as $$
declare r crm_file_requests;
begin
  select * into r from crm_file_requests where id = p_request_id for update;
  if not found then return; end if;
  if not crm_handover_can_act(r.opportunity_id) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  if r.revision is distinct from p_expected_revision then raise exception 'This document was changed by someone else. The latest version is shown; check it and try again.' using errcode = '23514'; end if;
  delete from crm_file_requests where id = r.id;
end;
$$;
revoke all on function crm_file_request_add(uuid, text, text, uuid), crm_file_request_save(uuid, bigint, text, text, uuid), crm_file_request_set_owner(uuid, uuid), crm_file_request_remove(uuid, bigint) from public, anon;
grant execute on function crm_file_request_add(uuid, text, text, uuid), crm_file_request_save(uuid, bigint, text, text, uuid), crm_file_request_set_owner(uuid, uuid), crm_file_request_remove(uuid, bigint) to authenticated;

-- A brief that was saved in the enquiry's Microsoft folder (through Windows or SharePoint) can be attached to a checklist row BEFORE it has any CRM file row. The trusted server has read
-- the item itself (it is inside this enquiry's own folder, in the configured library), stored the EXACT revision's bytes through the ordinary private file checks and registered it as
-- the person's own upload (no second upload by the person), and now asks the database to record which Microsoft revision that file is. The database decides whether the person may change
-- the checklist (the owner or a founder). A later edit of the Microsoft file never replaces it: the row keeps the revision it was attached with and says "changed" or "missing" after
-- the next observation. SERVICE ROLE ONLY. Needs migration 20270124000500 (workspaces and item records).
create table if not exists crm_file_cloud_items (
  file_id        uuid primary key references crm_files(id),
  workspace_id   uuid not null references file_workspaces(id),
  drive_item_id  text not null,
  version_id     text not null,
  size_bytes     bigint not null check (size_bytes >= 0),
  recorded_by    uuid not null references auth.users(id),
  recorded_at    timestamptz not null default now(),
  unique (workspace_id, drive_item_id, version_id)
);
alter table crm_file_cloud_items enable row level security;
revoke all on table crm_file_cloud_items from public, anon, authenticated;

-- One attach, one claim. Before anything is stored the trusted server CLAIMS (workspace, item, revision) for the person. A second simultaneous attach is 'busy' and stores nothing; a
-- retry after a lost reply finds the finished file ('done') and reuses it; a finished claim whose file was removed can be claimed again. Every claim carries a TOKEN: the server notes the
-- storage path it is about to register under that token, and release, note and bind only act for the current token, so an older attempt that wakes up late cannot touch a newer claim.
-- A claim abandoned for 5 minutes is taken over on the next attempt (no scheduled job): if the dead attempt had already registered its file the takeover returns it as 'done' (bind it and
-- finish), otherwise it returns the dead attempt's unregistered storage path so the server can remove those unreferenced bytes.
create table if not exists crm_file_cloud_claims (
  workspace_id  uuid not null references file_workspaces(id),
  drive_item_id text not null,
  version_id    text not null,
  claimed_by    uuid not null references auth.users(id),
  claimed_at    timestamptz not null default now(),
  file_id       uuid references crm_files(id),
  token         uuid not null default gen_random_uuid(),
  intent_path   text,
  primary key (workspace_id, drive_item_id, version_id)
);
alter table crm_file_cloud_claims enable row level security;
revoke all on table crm_file_cloud_claims from public, anon, authenticated;

create or replace function crm_file_cloud_claim(p_actor uuid, p_opportunity uuid, p_workspace uuid, p_item text, p_version text)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare o crm_opportunities; w file_workspaces; c crm_file_cloud_claims; n integer; live boolean; v_orphan uuid; v_tok uuid; v_stale text;
begin
  perform file_act_as(p_actor);
  select * into o from crm_opportunities where id = p_opportunity;
  if not found or not crm_handover_can_act(p_opportunity) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'enquiry' and scope_id = o.id;
  if not found then raise exception 'That folder does not belong to this enquiry' using errcode = '23514'; end if;
  if not file_integration_switch(w.company_id) then raise exception 'The Microsoft file integration is switched off' using errcode = '23514'; end if;
  insert into crm_file_cloud_claims (workspace_id, drive_item_id, version_id, claimed_by) values (w.id, p_item, p_version, p_actor) on conflict do nothing;
  get diagnostics n = row_count;
  select * into c from crm_file_cloud_claims where workspace_id = w.id and drive_item_id = p_item and version_id = p_version for update;
  if c.file_id is not null then
    select exists (select 1 from crm_files f where f.id = c.file_id and f.deleted_at is null) into live;
    if live then return jsonb_build_object('state', 'done', 'file_id', c.file_id, 'token', c.token); end if;
    delete from crm_file_cloud_items where file_id = c.file_id;                        -- the earlier copy was removed: this revision may be attached again
    update crm_file_cloud_claims set file_id = null, claimed_by = p_actor, claimed_at = now(), token = gen_random_uuid(), intent_path = null
      where workspace_id = w.id and drive_item_id = p_item and version_id = p_version returning token into v_tok;
    return jsonb_build_object('state', 'claimed', 'token', v_tok);
  end if;
  if n = 1 then return jsonb_build_object('state', 'claimed', 'token', c.token); end if;
  if c.claimed_at < now() - interval '5 minutes' then
    if c.intent_path is not null then
      -- Close the dead attempt's upload first (waits for it if it is registering right now): after this it can never register that path, whoever finishes the attach.
      update crm_upload_intents set status = 'rejected', reject_reason = 'superseded', finished_at = now() where final_path = c.intent_path and status in ('pending', 'validated');
      -- Its registered file (uploaded by the person whose attempt it was, on this enquiry, at the exact path noted under that claim) is reused by whoever completes the attach.
      select f.id into v_orphan from crm_files f where f.storage_path = c.intent_path and f.opportunity_id = o.id and f.kind = 'file' and f.deleted_at is null and f.uploaded_by = c.claimed_by;
      if v_orphan is null and not exists (select 1 from crm_files f where f.storage_path = c.intent_path) then v_stale := c.intent_path; end if;
    end if;
    update crm_file_cloud_claims set claimed_by = p_actor, claimed_at = now(), token = gen_random_uuid(), intent_path = null, file_id = v_orphan
      where workspace_id = w.id and drive_item_id = p_item and version_id = p_version returning token into v_tok;
    if v_orphan is not null then return jsonb_build_object('state', 'done', 'file_id', v_orphan, 'token', v_tok); end if;
    return jsonb_build_object('state', 'claimed', 'token', v_tok, 'stale_path', v_stale);
  end if;
  return jsonb_build_object('state', 'busy');
end;
$$;

-- The server records where it is about to register the file, under its token. A superseded attempt is refused.
create or replace function crm_file_cloud_note_path(p_actor uuid, p_workspace uuid, p_item text, p_version text, p_token uuid, p_path text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  update crm_file_cloud_claims set intent_path = p_path
   where workspace_id = p_workspace and drive_item_id = p_item and version_id = p_version and token = p_token and claimed_by = p_actor and file_id is null;
  if not found then raise exception 'This attach was replaced by a newer one' using errcode = '23514'; end if;
end;
$$;

create or replace function crm_file_cloud_release(p_actor uuid, p_workspace uuid, p_item text, p_version text, p_token uuid default null)
returns void
language sql security definer
set search_path = public, pg_temp
as $$ delete from crm_file_cloud_claims where workspace_id = p_workspace and drive_item_id = p_item and version_id = p_version and claimed_by = p_actor and file_id is null and p_token is not null and token = p_token; $$;
revoke all on function crm_file_cloud_claim(uuid, uuid, uuid, text, text), crm_file_cloud_note_path(uuid, uuid, text, text, uuid, text), crm_file_cloud_release(uuid, uuid, text, text, uuid) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function crm_file_cloud_claim(uuid, uuid, uuid, text, text), crm_file_cloud_note_path(uuid, uuid, text, text, uuid, text), crm_file_cloud_release(uuid, uuid, text, text, uuid) to service_role;
  end if;
end $$;

create or replace function crm_file_attach_cloud(p_actor uuid, p_opportunity uuid, p_workspace uuid, p_item text, p_version text, p_file uuid, p_name text, p_size bigint, p_token uuid default null)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare o crm_opportunities; w file_workspaces; f crm_files; c crm_file_cloud_claims;
begin
  perform file_act_as(p_actor);
  select * into o from crm_opportunities where id = p_opportunity;
  if not found or not crm_handover_can_act(p_opportunity) then raise exception 'Only the owner of the enquiry or a founder can change the document checklist' using errcode = '42501'; end if;
  select * into w from file_workspaces where id = p_workspace and scope_kind = 'enquiry' and scope_id = o.id;
  if not found then raise exception 'That folder does not belong to this enquiry' using errcode = '23514'; end if;
  if not file_integration_switch(w.company_id) then raise exception 'The Microsoft file integration is switched off' using errcode = '23514'; end if;
  if p_item is null or p_version is null then raise exception 'The file could not be recorded' using errcode = '23514'; end if;
  -- Only the CURRENT claim (its token) may bind. A missing or stale token binds nothing.
  select * into c from crm_file_cloud_claims where workspace_id = w.id and drive_item_id = p_item and version_id = p_version for update;
  if p_token is null or not found or c.token <> p_token then raise exception 'This attach was replaced by a newer one' using errcode = '23514'; end if;
  -- The file is this person's own upload, OR the exact file this claim already holds (registered by the earlier attempt on the same workspace, item and revision, then completed by another authorised person).
  select * into f from crm_files where id = p_file and opportunity_id = o.id and kind = 'file' and deleted_at is null and (uploaded_by = p_actor or c.file_id = p_file);
  if not found then raise exception 'That file is not an upload of this person on this enquiry' using errcode = '23514'; end if;
  insert into crm_file_cloud_items (file_id, workspace_id, drive_item_id, version_id, size_bytes, recorded_by) values (f.id, w.id, p_item, p_version, greatest(coalesce(p_size, 0), 0), f.uploaded_by)
  on conflict (file_id) do nothing;
  update crm_file_cloud_claims set file_id = f.id where workspace_id = w.id and drive_item_id = p_item and version_id = p_version and file_id is null;
  insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, observed_size, state, recorded_by)
  values (w.id, p_item, 'enquiry_file', left(btrim(p_name), 200), p_version, greatest(coalesce(p_size, 0), 0), 'matched', p_actor)
  on conflict (workspace_id, drive_item_id) do update set observed_name = excluded.observed_name, observed_version = excluded.observed_version, observed_size = excluded.observed_size, observed_at = now(), state = 'matched', recorded_by = excluded.recorded_by;
  return f.id;
end;
$$;
revoke all on function crm_file_attach_cloud(uuid, uuid, uuid, text, text, uuid, text, bigint, uuid) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function crm_file_attach_cloud(uuid, uuid, uuid, text, text, uuid, text, bigint, uuid) to service_role;
  end if;
end $$;

-- What each Microsoft-attached file looks like NOW, from the last observation: current, changed (the Microsoft file has a newer revision than the one attached) or missing. Readable by
-- whoever reads the enquiry. It never calls Microsoft: it reports what Check now or the last file list saw.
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
