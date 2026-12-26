-- Microsoft 365 as the only file store: durable references for PRIVATE record files, the approved-library registry and the Microsoft-only mode switch.
-- ADDITIVE and IDEMPOTENT, ONE transaction. Row 102. LOCAL ONLY: not published, not installed on any hosted database. Edits no existing table, row, function or policy.
--
-- WHY SQL IS NEEDED (the existing references cannot carry this): file_workspaces / file_item_refs (20270124000500) are keyed to an enquiry or a project scope; an employee's
-- document, a receipt, a letter, a private commercial original or a pinned quotation asset is none of those, and modelling an employee as a project is refused by design. The
-- Supabase Storage write ban also has to hold against stale endpoints, direct authenticated uploads and service jobs, which only a database rule can do.
--
-- WHAT THIS ADDS
--   file_storage_mode           one row, microsoft_only = false by default (INACTIVE). Flipped only by the owner through file_storage_set_microsoft_only().
--   file_storage_mode_log       append-only record of every change of the switch, with the owner's reason.
--   file_private_libraries      the owner-approved Microsoft tenant / site / library (and root item) per company and per access group (hr, commercial, shared). Owner provisioned.
--   file_private_refs           one confirmed reference per record and slot, pointing at the verified tenant, library, item AND the exact version, with the size and SHA-256 of the
--                               content the server read back. Content-defining columns are write-once; a replacement or renewal supersedes the old row and never edits it.
--   file_private_ref_register / _current / _remove / file_private_library_ok       SERVICE ROLE ONLY functions (the server authorises the person first, from the record).
--   a trigger on storage.objects that REFUSES every insert and update by the application roles (anon, authenticated, service_role) while the mode is on, and every delete by anon and
--   authenticated, plus a restrictive insert/update policy for authenticated. Owner SQL (postgres) is not blocked, so the owner's retirement steps stay possible.
-- WHAT IT DOES NOT DO: no file bytes, no base64, no temporary address is stored. No existing bucket, policy, trigger, table or file is changed. No object is moved or deleted.
-- ROLLBACK / RECOVERY: supabase/manual-sql/m365store_90_rollback.sql (refuses once Microsoft-only writes exist unless acknowledged; forward recovery otherwise).
begin;

do $$ begin
  if to_regclass('public.companies') is null or to_regclass('public.file_integration_settings') is null then
    raise exception 'Install the file integration foundation (20270124000500) first. Nothing was changed.';
  end if;
  if to_regclass('storage.objects') is null then
    raise exception 'The storage schema is missing. Nothing was changed.';
  end if;
end $$;

-- ---------------------------------------------------------------- the mode switch
create table if not exists file_storage_mode (
  singleton      boolean primary key default true check (singleton),
  microsoft_only boolean not null default false,
  changed_at     timestamptz not null default now(),
  changed_by     text
);
insert into file_storage_mode (singleton, microsoft_only) values (true, false) on conflict (singleton) do nothing;
alter table file_storage_mode enable row level security;
revoke all on table file_storage_mode from public, anon, authenticated;

create table if not exists file_storage_mode_log (
  id          bigserial primary key,
  microsoft_only boolean not null,
  reason      text not null check (length(btrim(reason)) >= 10),
  resumed_legacy_after_writes boolean not null default false,
  changed_at  timestamptz not null default now(),
  changed_by  text not null default current_user
);
alter table file_storage_mode_log enable row level security;
revoke all on table file_storage_mode_log from public, anon, authenticated;

-- The answer is NEVER guessed: a missing row raises (a failed read is never "legacy").
create or replace function file_storage_microsoft_only()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v boolean;
begin
  select microsoft_only into v from file_storage_mode where singleton;
  if v is null then raise exception 'The file storage mode could not be read.' using errcode = '55000'; end if;
  return v;
end $$;
-- Executable by every role that can write to storage.objects (the trigger and the policies run as the WRITING role): it returns one boolean, nothing else.
grant execute on function file_storage_microsoft_only() to public;

-- OWNER ONLY (run from the SQL editor as the database owner; never granted to an application role).
-- Turning the mode ON is immediate. Turning it OFF after Microsoft-only files exist would silently resume Supabase writes beside them, so it is refused unless the owner passes
-- p_resume_legacy_after_writes = true, which is recorded in the log.
create or replace function file_storage_set_microsoft_only(p_on boolean, p_reason text, p_resume_legacy_after_writes boolean default false)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_writes boolean;
begin
  if p_reason is null or length(btrim(p_reason)) < 10 then raise exception 'A reason of at least 10 characters is required.'; end if;
  select exists (select 1 from file_private_refs where state in ('confirmed', 'superseded')) into v_writes;
  if not p_on and v_writes and not p_resume_legacy_after_writes then
    raise exception 'Microsoft-only files already exist. Turning the mode off would resume Supabase Storage writes beside them. Pass p_resume_legacy_after_writes => true to do that deliberately.';
  end if;
  update file_storage_mode set microsoft_only = p_on, changed_at = now(), changed_by = current_user where singleton;
  insert into file_storage_mode_log (microsoft_only, reason, resumed_legacy_after_writes) values (p_on, btrim(p_reason), (not p_on) and v_writes and p_resume_legacy_after_writes);
  return p_on;
end $$;
revoke all on function file_storage_set_microsoft_only(boolean, text, boolean) from public, anon, authenticated, service_role;

-- EXPLICIT TRANSITION STATE. While the owner is still moving old files, an original with no Microsoft reference may still be READ from the old store (legacy_reads_allowed = true, the default). When the
-- owner has run and reconciled the migration he turns this OFF ("fully migrated"): from then on a missing reference, a changed file or an outage never causes an old-store read. Owner only, logged.
alter table file_storage_mode add column if not exists legacy_reads_allowed boolean not null default true;
create or replace function file_storage_legacy_reads_allowed()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v boolean;
begin
  select legacy_reads_allowed into v from file_storage_mode where singleton;
  if v is null then raise exception 'The file storage mode could not be read.' using errcode = '55000'; end if;
  return v;
end $$;
revoke all on function file_storage_legacy_reads_allowed() from public, anon, authenticated;
grant execute on function file_storage_legacy_reads_allowed() to service_role;
create or replace function file_storage_set_legacy_reads(p_allowed boolean, p_reason text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_reason is null or length(btrim(p_reason)) < 10 then raise exception 'A reason of at least 10 characters is required.'; end if;
  if not file_storage_microsoft_only() then raise exception 'Legacy reads can only be switched off while Microsoft-only mode is on.'; end if;
  update file_storage_mode set legacy_reads_allowed = p_allowed, changed_at = now(), changed_by = current_user where singleton;
  insert into file_storage_mode_log (microsoft_only, reason) values (true, 'legacy reads ' || case when p_allowed then 'allowed' else 'switched off' end || ': ' || btrim(p_reason));
  return p_allowed;
end $$;
revoke all on function file_storage_set_legacy_reads(boolean, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- approved libraries (owner provisioned)
create table if not exists file_private_libraries (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references companies(id),
  access_group text not null check (access_group in ('hr', 'commercial', 'shared')),
  tenant_ref   text not null check (length(tenant_ref) > 0),
  site_ref     text not null check (length(site_ref) > 0),
  drive_ref    text not null check (length(drive_ref) > 0),
  root_item_id text not null check (length(root_item_id) > 0),
  approved_by  text not null default current_user,
  approved_at  timestamptz not null default now(),
  retired_at   timestamptz,
  unique (company_id, access_group)
);
alter table file_private_libraries enable row level security;
revoke all on table file_private_libraries from public, anon, authenticated;
-- one library can never serve two access groups (HR must not share a library with commercial or shared files)
-- one ACTIVE library per tenant and drive: a differing site label can never let two companies or two access groups share one drive
create unique index if not exists file_private_libraries_drive_once on file_private_libraries (tenant_ref, drive_ref) where retired_at is null;

create or replace function file_private_library_ok(p_company uuid, p_group text, p_tenant text, p_site text, p_drive text, p_root text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from file_private_libraries l where l.company_id = p_company and l.access_group = p_group and l.retired_at is null
                   and l.tenant_ref = p_tenant and l.site_ref = p_site and l.drive_ref = p_drive and l.root_item_id = p_root);
$$;
revoke all on function file_private_library_ok(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function file_private_library_ok(uuid, text, text, text, text, text) to service_role;

-- The approved destination of ONE company and access group, for the server to resolve BEFORE it contacts Microsoft (service role only). Retired or missing = no row.
create or replace function file_private_library_get(p_company uuid, p_group text)
returns table (tenant_ref text, site_ref text, drive_ref text, root_item_id text)
language sql stable security definer set search_path = public, pg_temp as $$
  select l.tenant_ref, l.site_ref, l.drive_ref, l.root_item_id from file_private_libraries l
   where l.company_id = p_company and l.access_group = p_group and l.retired_at is null;
$$;
revoke all on function file_private_library_get(uuid, text) from public, anon, authenticated;
grant execute on function file_private_library_get(uuid, text) to service_role;

-- ---------------------------------------------------------------- durable references
create table if not exists file_private_refs (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references companies(id),
  family         text not null check (family in ('hr_employee_document', 'hr_identity_document', 'hr_insurance_document', 'hr_receipt', 'hr_letter',
                                                 'commercial_original', 'quotation_asset', 'company_logo', 'crm_working_file', 'proj_working_file', 'proj_private_media')),
  access_group   text not null check (access_group in ('hr', 'commercial', 'shared')),
  record_id      uuid not null,                       -- the OS record that owns the file (employee_documents.id, generated_letters.id, crm_files.id, proposal id, company id ...)
  slot           text not null default 'file' check (length(slot) between 1 and 80),
  purpose        text not null check (length(purpose) between 1 and 60),
  tenant_ref     text not null,
  site_ref       text not null,
  drive_ref      text not null,
  item_id        text not null,
  version_id     text not null,                       -- the exact revision verified by the server; a read of this record is bound to it
  size_bytes     bigint not null check (size_bytes > 0),
  sha256         text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  mime_type      text not null,
  opaque_name    text not null check (opaque_name ~ '^[0-9a-f]{32}(\.[a-z0-9]{1,5})?$'),   -- the item name in Microsoft: no person, file or client name
  state          text not null default 'confirmed' check (state in ('confirmed', 'superseded', 'removed')),
  supersedes     uuid references file_private_refs(id),
  submission_key text,                                -- the retry key: the same attempt always finds the same row
  destination    text,                                -- the real business destination this file was made for (an enquiry, a project and its restriction, an employee folder ...); bound at registration
  legacy_source  text,                                -- 'bucket/path' of the Supabase object this row replaces (migration only); one row per source
  created_by     uuid,
  created_at     timestamptz not null default now(),
  state_changed_at timestamptz
);
alter table file_private_refs enable row level security;
revoke all on table file_private_refs from public, anon, authenticated;
create unique index if not exists file_private_refs_one_current on file_private_refs (family, record_id, slot) where state = 'confirmed';
create unique index if not exists file_private_refs_item_version on file_private_refs (drive_ref, item_id, version_id);
create unique index if not exists file_private_refs_submission on file_private_refs (company_id, family, submission_key) where submission_key is not null;
create unique index if not exists file_private_refs_legacy on file_private_refs (legacy_source) where legacy_source is not null;
create index if not exists file_private_refs_record on file_private_refs (family, record_id);

-- The content-defining columns are WRITE-ONCE; only the state may move (confirmed -> superseded | removed, never back), and a row is never deleted by an application role.
create or replace function file_private_refs_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'A file reference is never deleted.' using errcode = '42501'; end if;
  if (new.company_id, new.family, new.access_group, new.record_id, new.slot, new.purpose, new.tenant_ref, new.site_ref, new.drive_ref, new.item_id, new.version_id, new.size_bytes,
      new.sha256, new.mime_type, new.opaque_name, new.supersedes, new.submission_key, new.legacy_source, new.destination, new.created_by, new.created_at)
     is distinct from
     (old.company_id, old.family, old.access_group, old.record_id, old.slot, old.purpose, old.tenant_ref, old.site_ref, old.drive_ref, old.item_id, old.version_id, old.size_bytes,
      old.sha256, old.mime_type, old.opaque_name, old.supersedes, old.submission_key, old.legacy_source, old.destination, old.created_by, old.created_at) then
    raise exception 'A file reference points at one verified item and revision for good. Register a new one instead.' using errcode = '42501';
  end if;
  if new.state is distinct from old.state then
    if old.state <> 'confirmed' then raise exception 'This file reference is no longer current.' using errcode = '42501'; end if;
    new.state_changed_at := now();
  end if;
  return new;
end $$;
drop trigger if exists file_private_refs_guard on file_private_refs;
create trigger file_private_refs_guard before update or delete on file_private_refs for each row execute function file_private_refs_guard();

-- SERVICE ROLE ONLY. The trusted server has already decided, from the record and the signed-in person, that this person may attach this file. The database still checks what it can:
-- the company exists, the library is the OWNER-APPROVED one for that company and access group, the family belongs to that group, and the retry key / the source are never duplicated.
create or replace function file_private_ref_register(
  p_actor uuid, p_company uuid, p_family text, p_record uuid, p_slot text, p_purpose text, p_tenant text, p_site text, p_drive text, p_root text,
  p_item text, p_version text, p_size bigint, p_sha256 text, p_mime text, p_opaque text, p_submission text default null, p_legacy_source text default null, p_replace boolean default false, p_destination text default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_group text; v_existing file_private_refs; v_cur file_private_refs; v_id uuid;
begin
  v_group := case p_family when 'hr_employee_document' then 'hr' when 'hr_identity_document' then 'hr' when 'hr_insurance_document' then 'hr' when 'hr_receipt' then 'hr' when 'hr_letter' then 'hr'
                           when 'commercial_original' then 'commercial' when 'quotation_asset' then 'commercial' when 'company_logo' then 'shared'
                           when 'crm_working_file' then 'shared' when 'proj_working_file' then 'shared' when 'proj_private_media' then 'commercial' end;
  if v_group is null then raise exception 'Unknown file family.' using errcode = '22023'; end if;
  -- positive binding: a reference without the exact business destination it was filed for can never be recorded (and so can never grant access)
  if p_destination is null or length(btrim(p_destination)) = 0 then raise exception 'A file must be recorded with the destination it was filed for.' using errcode = '22023'; end if;
  if not file_private_library_ok(p_company, v_group, p_tenant, p_site, p_drive, p_root) then
    raise exception 'The Microsoft library is not the one the owner approved for this company and kind of file.' using errcode = '42501';
  end if;
  -- the same attempt again (a lost reply): return the same row, but only if it is the same content
  if p_submission is not null then
    select * into v_existing from file_private_refs where company_id = p_company and family = p_family and submission_key = p_submission;
    if found then
      -- an attempt that was replaced or removed after it was saved can never count as a successful retry: only a CONFIRMED reference is returned
      if v_existing.state <> 'confirmed' then raise exception 'This upload was replaced or removed after it was saved, so it was not recorded again.' using errcode = '23505'; end if;
      if v_existing.record_id = p_record and v_existing.slot = p_slot and v_existing.item_id = p_item and v_existing.version_id = p_version and v_existing.sha256 = p_sha256
         and v_existing.purpose = p_purpose and v_existing.destination is not distinct from p_destination then return v_existing.id; end if;
      raise exception 'This attempt was already recorded for a different file.' using errcode = '23505';
    end if;
  end if;
  if p_legacy_source is not null then
    select * into v_existing from file_private_refs where legacy_source = p_legacy_source;
    if found then
      -- the SAME mapping only: company, family, record, slot, purpose, destination, item, revision and bytes must all agree, and the reference must still be the current one
      if v_existing.state = 'confirmed' and v_existing.company_id = p_company and v_existing.family = p_family and v_existing.record_id = p_record and v_existing.slot = p_slot
         and v_existing.purpose = p_purpose and v_existing.destination is not distinct from p_destination and v_existing.drive_ref = p_drive and v_existing.item_id = p_item
         and v_existing.version_id = p_version and v_existing.sha256 = p_sha256 then return v_existing.id; end if;
      raise exception 'This source file was already moved to a different item, place or purpose, or its reference is no longer current.' using errcode = '23505';
    end if;
  end if;
  select * into v_cur from file_private_refs where family = p_family and record_id = p_record and slot = p_slot and state = 'confirmed' for update;
  if found then
    if not p_replace then raise exception 'This record already has a file. Replace it instead.' using errcode = '23505'; end if;
    update file_private_refs set state = 'superseded' where id = v_cur.id;
  end if;
  insert into file_private_refs (company_id, family, access_group, record_id, slot, purpose, tenant_ref, site_ref, drive_ref, item_id, version_id, size_bytes, sha256, mime_type, opaque_name,
                                 supersedes, submission_key, legacy_source, destination, created_by)
  values (p_company, p_family, v_group, p_record, coalesce(nullif(p_slot, ''), 'file'), p_purpose, p_tenant, p_site, p_drive, p_item, p_version, p_size, p_sha256, p_mime, p_opaque,
          v_cur.id, p_submission, p_legacy_source, p_destination, p_actor)
  returning id into v_id;
  return v_id;
end $$;

create or replace function file_private_ref_current(p_family text, p_record uuid, p_slot text default 'file')
returns setof file_private_refs language sql stable security definer set search_path = public, pg_temp as $$
  select * from file_private_refs where family = p_family and record_id = p_record and slot = coalesce(nullif(p_slot, ''), 'file') and state = 'confirmed';
$$;

create or replace function file_private_ref_remove(p_actor uuid, p_ref uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- a pinned quotation picture belongs to an issued document and is never retired by this function
  update file_private_refs set state = 'removed' where id = p_ref and state = 'confirmed' and family <> 'quotation_asset';
  return found;
end $$;

revoke all on function file_private_ref_register(uuid, uuid, text, uuid, text, text, text, text, text, text, text, text, bigint, text, text, text, text, text, boolean, text) from public, anon, authenticated;
revoke all on function file_private_ref_current(text, uuid, text) from public, anon, authenticated;
revoke all on function file_private_ref_remove(uuid, uuid) from public, anon, authenticated;
grant execute on function file_private_ref_register(uuid, uuid, text, uuid, text, text, text, text, text, text, text, text, bigint, text, text, text, text, text, boolean, text) to service_role;
grant execute on function file_private_ref_current(text, uuid, text) to service_role;

-- The durable SOURCE-TO-RECORD mapping the migration writes (legacy_source = 'bucket/path' of the old object, whatever that path looks like): the confirmed reference of an old file.
create or replace function file_private_ref_by_source(p_source text)
returns setof file_private_refs language sql stable security definer set search_path = public, pg_temp as $$
  select * from file_private_refs where legacy_source = p_source and state = 'confirmed';
$$;
revoke all on function file_private_ref_by_source(text) from public, anon, authenticated;
grant execute on function file_private_ref_by_source(text) to service_role;
grant execute on function file_private_ref_remove(uuid, uuid) to service_role;

-- ---------------------------------------------------------------- Sales and Projects private files, company logos and pinned quotation pictures in Microsoft-only mode
-- The OS rows keep their SHAPE: crm_files / proj_files.storage_path stays `<company>/<record>/<submission uuid>-<safe name>` (a logical key: never a location, never an address). In Microsoft-only mode the
-- submission uuid is the record id of a confirmed file_private_refs row (commercial_original for Sales; proj_private_media for restricted and evidence project files). Nothing is stored in
-- storage.objects. Working files (brief, other, project document) keep using the existing enquiry / project Microsoft folders (kind 'cloud'), never these functions.

-- Who may start a private upload for this record (the same rules as the old intent functions, without creating an intent). Returns the record's company.
create or replace function crm_ms_upload_check(p_opportunity uuid, p_purpose text) returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v crm_opportunities;
begin
  perform crm_require_user();
  select * into v from crm_opportunities where id = p_opportunity;
  if not found or not crm_has_access(v.company_id) then raise exception 'Opportunity not found' using errcode = 'P0002'; end if;
  if v.stage = 'lost' then raise exception 'A lost opportunity can no longer be updated' using errcode = '23514'; end if;
  if p_purpose is null or p_purpose not in ('proposal', 'purchase_order', 'authorised_email') then raise exception 'This kind of file is kept in the enquiry''s Microsoft folder, not here' using errcode = '22023'; end if;
  return v.company_id;
end $$;

create or replace function crm_register_microsoft_file(p_submission uuid, p_opportunity uuid, p_original_name text, p_mime text, p_size bigint, p_safe_name text, p_purpose text, p_label text default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v crm_opportunities; r file_private_refs; v_path text; v_id uuid;
begin
  v := crm_lock_opportunity(p_opportunity);
  if not file_storage_microsoft_only() then raise exception 'Microsoft 365 file storage is not switched on' using errcode = '55000'; end if;
  perform crm_ms_upload_check(p_opportunity, p_purpose);
  if length(coalesce(p_original_name, '')) not between 1 and 200 or crm_file_name_blocked(p_original_name) then raise exception 'Executable, script and macro-enabled files cannot be uploaded' using errcode = '22023'; end if;
  if p_mime is null or not (p_mime = any (crm_allowed_mime_types())) then raise exception 'That file type is not allowed' using errcode = '22023'; end if;
  if p_size is null or p_size not between 1 and 20971520 then raise exception 'Files must be between 1 byte and 20 MB' using errcode = '22023'; end if;
  if p_safe_name is null or p_safe_name !~ '^[A-Za-z0-9._-]{1,150}$' then raise exception 'Invalid file name' using errcode = '22023'; end if;
  -- the verified reference made by the server for THIS person, for this company, with exactly this size and type
  select * into r from file_private_refs where company_id = v.company_id and family = 'commercial_original' and record_id = p_submission and slot = 'file' and state = 'confirmed' and created_by = auth.uid();
  if found and (r.purpose <> p_purpose or r.destination is distinct from 'opportunity:' || p_opportunity::text) then r := null; end if;   -- the file was made for another enquiry or purpose
  if not found or r.id is null then raise exception 'The file was not found in Microsoft 365' using errcode = 'P0002'; end if;
  if r.size_bytes <> p_size or r.mime_type <> p_mime then raise exception 'The stored file is not the file that was declared' using errcode = '23514'; end if;
  v_path := v.company_id::text || '/' || v.id::text || '/' || p_submission::text || '-' || p_safe_name;
  select id into v_id from crm_files where storage_path = v_path;
  if found then return v_id; end if;                                     -- a retry after a lost reply: the same file
  insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by)
  values (v.id, v.company_id, 'file', nullif(btrim(p_label), ''), p_original_name, v_path, p_mime, p_size, p_purpose, auth.uid()) returning id into v_id;
  perform crm_log_event(v.id, v.company_id, 'file', null, 'file: ' || coalesce(nullif(btrim(p_label), ''), p_original_name));
  return v_id;
end $$;

create or replace function proj_ms_upload_check(p_project uuid, p_purpose text, p_restricted boolean) returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v proj_projects;
begin
  perform proj_require_user();
  select * into v from proj_projects where id = p_project;
  if not found or not proj_can_view_details(v.id) then raise exception 'Project not found' using errcode = 'P0002'; end if;
  perform proj_require_open_project(v);
  if p_purpose is null or p_purpose not in ('document', 'completion_evidence', 'feedback_evidence', 'other') then raise exception 'Unknown file purpose' using errcode = '22023'; end if;
  if (coalesce(p_restricted, false) or p_purpose = 'completion_evidence') and not proj_can_manage(v.id) then raise exception 'Only the Project Manager can add a restricted file or completion evidence' using errcode = '42501'; end if;
  if not (coalesce(p_restricted, false) or p_purpose in ('completion_evidence', 'feedback_evidence')) then raise exception 'This kind of file is kept in the project''s Microsoft folder, not here' using errcode = '22023'; end if;
  return v.company_id;
end $$;

create or replace function proj_register_microsoft_file(p_submission uuid, p_project uuid, p_original_name text, p_mime text, p_size bigint, p_safe_name text, p_purpose text, p_label text default null, p_restricted boolean default false)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v proj_projects; r file_private_refs; v_path text; v_id uuid;
begin
  v := proj_lock_project(p_project);
  if not file_storage_microsoft_only() then raise exception 'Microsoft 365 file storage is not switched on' using errcode = '55000'; end if;
  perform proj_ms_upload_check(p_project, p_purpose, p_restricted);
  if length(coalesce(p_original_name, '')) not between 1 and 200 or proj_file_name_blocked(p_original_name) then raise exception 'Executable, script and macro-enabled files cannot be uploaded' using errcode = '22023'; end if;
  if p_mime is null or not (p_mime = any (crm_allowed_mime_types())) then raise exception 'That file type is not allowed' using errcode = '22023'; end if;
  if p_size is null or p_size not between 1 and 20971520 then raise exception 'Files must be between 1 byte and 20 MB' using errcode = '22023'; end if;
  if p_safe_name is null or p_safe_name !~ '^[A-Za-z0-9._-]{1,150}$' then raise exception 'Invalid file name' using errcode = '22023'; end if;
  select * into r from file_private_refs where company_id = v.company_id and family = 'proj_private_media' and record_id = p_submission and slot = 'file' and state = 'confirmed' and created_by = auth.uid();
  if found and (r.purpose <> p_purpose or r.destination is distinct from 'project:' || p_project::text || '|restricted=' || (case when coalesce(p_restricted, false) then '1' else '0' end)) then r := null; end if;   -- another project, purpose or restriction
  if not found or r.id is null then raise exception 'The file was not found in Microsoft 365' using errcode = 'P0002'; end if;
  if r.size_bytes <> p_size or r.mime_type <> p_mime then raise exception 'The stored file is not the file that was declared' using errcode = '23514'; end if;
  v_path := v.company_id::text || '/' || v.id::text || '/' || p_submission::text || '-' || p_safe_name;
  select id into v_id from proj_files where storage_path = v_path;
  if found then return v_id; end if;
  insert into proj_files (project_id, kind, purpose, label, original_name, storage_path, mime_type, size_bytes, restricted, uploaded_by)
  values (v.id, 'file', p_purpose, nullif(btrim(p_label), ''), p_original_name, v_path, p_mime, p_size, coalesce(p_restricted, false), auth.uid()) returning id into v_id;
  return v_id;
end $$;

revoke all on function crm_ms_upload_check(uuid, text), crm_register_microsoft_file(uuid, uuid, text, text, bigint, text, text, text),
                       proj_ms_upload_check(uuid, text, boolean), proj_register_microsoft_file(uuid, uuid, text, text, bigint, text, text, text, boolean) from public, anon;
grant execute on function crm_ms_upload_check(uuid, text), crm_register_microsoft_file(uuid, uuid, text, text, bigint, text, text, text),
                          proj_ms_upload_check(uuid, text, boolean), proj_register_microsoft_file(uuid, uuid, text, text, bigint, text, text, text, boolean) to authenticated;

-- A company logo: the logical path format is unchanged (`<company>/<uuid>-logo.<ext>`); the file is accepted when the object exists in the old store (legacy) OR a confirmed company_logo reference
-- with that uuid for that company exists (Microsoft-only mode).
create or replace function crm_set_company_logo(p_company uuid, p_path text) returns void
language plpgsql security definer set search_path = public as $$
declare v_rec uuid;
begin
  perform crm_require_user();
  if not has_role('sys_admin') then raise exception 'Only a System Administrator can change company details' using errcode = '42501'; end if;
  if p_path is not null then
    if p_path !~ ('^' || p_company::text || '/[0-9a-f-]{36}-logo\.(png|jpg|webp)$') then
      raise exception 'Invalid logo path' using errcode = '22023';
    end if;
    v_rec := substring(p_path from '/([0-9a-f-]{36})-logo\.')::uuid;
    if not exists (select 1 from storage.objects where bucket_id = 'company-logos' and name = p_path)
       and not exists (select 1 from file_private_refs where family = 'company_logo' and company_id = p_company and record_id = v_rec and slot = 'file' and state = 'confirmed'
                         and mime_type = case substring(p_path from '\.([a-z]+)$') when 'png' then 'image/png' when 'jpg' then 'image/jpeg' else 'image/webp' end) then
      raise exception 'The logo file was not found' using errcode = 'P0002';
    end if;
  end if;
  update companies set logo_path = p_path where id = p_company;
  if not found then raise exception 'Company not found' using errcode = 'P0002'; end if;
end $$;

-- A pinned picture is content-addressed (`<proposal>/<logo | line-<line id>>-<sha256>.<ext>`). It must exist in the old store (legacy) OR as a confirmed quotation_asset reference whose record id is
-- md5(path) as a uuid, with the same SHA-256, type and company (Microsoft-only mode). The path and hash recorded in the snapshot are unchanged either way.
create or replace function crm_quote_check_asset(p_proposal uuid, a jsonb, p_name text, p_what text) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if a is null or jsonb_typeof(a) <> 'object' then raise exception '% must be pinned to this quotation before it can be issued', p_what using errcode = '23514'; end if;
  if coalesce(a->>'sha256', '') !~ '^[0-9a-f]{64}$' or coalesce(a->>'mime_type', '') not in ('image/png', 'image/jpeg', 'image/webp')
     or coalesce(a->>'path', '') !~ ('^' || p_proposal::text || '/' || p_name || '-' || coalesce(a->>'sha256', '') || '\.(png|jpg|webp)$') then
    raise exception '% was not pinned correctly', p_what using errcode = '22023';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'quotation-assets' and name = a->>'path')
     and not exists (select 1 from file_private_refs f join crm_proposals pr on pr.id = p_proposal and pr.company_id = f.company_id
                      where f.family = 'quotation_asset' and f.record_id = md5(a->>'path')::uuid and f.slot = 'file' and f.state = 'confirmed' and f.sha256 = a->>'sha256' and f.mime_type = a->>'mime_type') then
    raise exception '% was not found in the quotation store', p_what using errcode = 'P0002';
  end if;
end $$;

-- ---------------------------------------------------------------- the Supabase Storage write ban
-- NOT security definer: current_user must be the ROLE THAT IS WRITING (a definer function would always see its owner).
create or replace function file_storage_write_ban() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if not file_storage_microsoft_only() then
    return case tg_op when 'DELETE' then old else new end;
  end if;
  -- application roles only: owner SQL (postgres) is not blocked, so the owner's own retirement and recovery steps stay possible
  -- supabase_storage_admin is the role Storage's own API may use for a signed-upload-URL write: a NEW object is refused for it too, while its updates (last-access bookkeeping on a read) are not,
  -- so legacy reads keep working. Whether the hosted Storage API writes as this role is Unverified (local role only).
  if (current_user in ('anon', 'authenticated', 'service_role') and (tg_op in ('INSERT', 'UPDATE') or current_user in ('anon', 'authenticated')))
     or (current_user = 'supabase_storage_admin' and tg_op = 'INSERT') then
    raise exception 'New files are kept in Microsoft 365. Supabase Storage no longer accepts writes.' using errcode = '42501';
  end if;
  return case tg_op when 'DELETE' then old else new end;
end $$;
drop trigger if exists file_storage_write_ban on storage.objects;
create trigger file_storage_write_ban before insert or update or delete on storage.objects for each row execute function file_storage_write_ban();

drop policy if exists file_storage_microsoft_only_insert on storage.objects;
create policy file_storage_microsoft_only_insert on storage.objects as restrictive for insert to authenticated with check (not public.file_storage_microsoft_only());
drop policy if exists file_storage_microsoft_only_update on storage.objects;
create policy file_storage_microsoft_only_update on storage.objects as restrictive for update to authenticated using (not public.file_storage_microsoft_only()) with check (not public.file_storage_microsoft_only());

commit;
