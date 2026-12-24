-- Microsoft folder lifecycle (FM1) and file accountability (FM2). Migration row 92. ADDITIVE and IDEMPOTENT: new fm1_/fm2_ objects only. It restates NO function of rows 82-91 (file_canonical_path,
-- file_workspace_bind*, crm_mark_won, proj_accept_handover, proj_complete_project, crm_file_request_*, proj_file_usable and the approval functions are untouched), edits no existing row, constraint or
-- policy, and is independent of row 90 (approval decision identity): it applies with or without it. Needs rows 82-86, 89 and 91 (install after owner pack 51).
--
-- WHAT IT ADDS
--   FM1  one continuous JOB FOLDER per enquiry: a stable container (a plain folder, never a workspace root) with the existing Sales and project workspaces as its two distinct children, durable
--        idempotent move records between Enquiries / Projects in Progress / Completed Projects, an access-boundary attestation, activation folder records. Identity is the Microsoft item id; names and
--        paths are recorded evidence. file_workspaces keeps unique(scope), unique(drive, root) and its two scope kinds. Existing workspaces are never migrated, renamed or backfilled.
--   FM2  an accountability overlay (fm2_items) on the existing Sales checklist and Tracker inputs: owner, due date, stage, next action, workflow status, observed file health kept apart from status,
--        exceptions derived at read time with crm_today_dubai(), exception requests with no self-bypass, an append-only audit, a reviewer notice, a completion gate, a delivery view, a minimal
--        marketing hand-off.
--   Both are OFF until the owner switches them on per company (fm1_settings, fm2_settings; no row = off). With them off every new function answers "off" or refuses plainly and no existing path changes.
--
-- PRIVILEGES (hosted Supabase default-grants EXECUTE on new functions and ALL on new tables to anon, authenticated and service_role). Every table: RLS on, no policy, all privileges revoked from
-- public, anon, authenticated AND service_role (every read and write goes through a security definer function below). Every function: revoked from public, anon, authenticated and service_role first,
-- then granted to exactly one of: authenticated (user functions, called with the person's own session) or service_role (server functions, called with a verified p_actor). Owner-only and internal
-- functions have NO grant at all. The final block normalises every fm1_/fm2_ function against the lists in this file, so a drift cannot survive.
--
-- ROLLBACK: supabase/manual-sql/fm1_90_rollback.sql and fm2_90_rollback.sql REFUSE once any fm1_/fm2_ row exists or any switch is on; forward recovery = switch off (fm*_48), keep the tables.

-- =====================================================================================================================================================================
-- 1. TABLES
-- =====================================================================================================================================================================
create table if not exists fm1_settings (
  company_id           uuid primary key references companies(id),
  fm1_enabled          boolean not null default false,
  moves_enabled        boolean not null default false,
  boundary_attested_by text,
  boundary_attested_at timestamptz,
  boundary_tenant      text,
  boundary_site        text,
  boundary_library     text,
  boundary_working_root text,
  boundary_note        text check (boundary_note is null or length(boundary_note) <= 300),
  updated_at           timestamptz not null default now(),
  constraint fm1_settings_moves_need_fm1 check (not moves_enabled or fm1_enabled),
  constraint fm1_settings_boundary_shape check (coalesce(
    (boundary_attested_at is null and boundary_attested_by is null and boundary_tenant is null and boundary_site is null and boundary_library is null and boundary_working_root is null)
    or (boundary_attested_at is not null and boundary_attested_by is not null and length(btrim(boundary_attested_by)) between 1 and 120
        and boundary_tenant is not null and boundary_site is not null and boundary_library is not null and boundary_working_root is not null), false))
);
create table if not exists fm2_settings (
  company_id   uuid primary key references companies(id),
  fm2_enabled  boolean not null default false,
  updated_at   timestamptz not null default now()
);

create table if not exists fm1_branches (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references companies(id),
  kind         text not null check (kind in ('enquiries', 'in_progress', 'completed')),
  item_id      text not null check (length(btrim(item_id)) between 1 and 200),
  name         text not null check (length(name) between 1 and 80),
  tenant_ref   text not null,
  site_ref     text not null,
  drive_ref    text not null,
  working_root_item_id text not null,
  verified_at  timestamptz not null default now(),
  unique (company_id, kind),
  unique (drive_ref, item_id)
);

create table if not exists fm1_job_containers (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references companies(id),
  opportunity_id      uuid not null references crm_opportunities(id),
  project_id          uuid references proj_projects(id),
  tenant_ref          text not null,
  site_ref            text not null,
  drive_ref           text not null,
  item_id             text check (item_id is null or length(btrim(item_id)) between 1 and 200),
  recorded_parent_item_id text,
  recorded_path       text check (recorded_path is null or length(recorded_path) between 1 and 300),
  created_year        integer not null check (created_year between 2000 and 2200),
  display_name        text not null check (length(display_name) between 1 and 160),
  intended_path       text not null check (length(intended_path) between 1 and 300),
  state               text not null default 'pending' check (state in ('pending', 'ready', 'moving', 'needs_review', 'retired')),
  location            text not null default 'enquiries' check (location in ('enquiries', 'in_progress', 'completed')),
  generation          integer not null default 0 check (generation >= 0),
  sales_workspace_id  uuid references file_workspaces(id),
  project_workspace_id uuid references file_workspaces(id),
  attempts            integer not null default 0 check (attempts >= 0),
  last_attempt_at     timestamptz,
  next_attempt_after  timestamptz,
  last_error_kind     text check (last_error_kind is null or last_error_kind in ('timeout', 'throttled', 'unavailable', 'forbidden', 'conflict', 'not_found', 'ambiguous', 'config')),
  created_by          uuid not null references auth.users(id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (opportunity_id),
  unique (project_id),
  constraint fm1_container_placed check (state in ('pending', 'retired') or item_id is not null or state = 'needs_review')
);
create unique index if not exists fm1_container_item_uq on fm1_job_containers (drive_ref, item_id) where item_id is not null;

create table if not exists fm1_transitions (
  id                 uuid primary key default gen_random_uuid(),
  container_id       uuid not null references fm1_job_containers(id),
  company_id         uuid not null references companies(id),
  seq                integer not null check (seq >= 1),
  kind               text not null check (kind in ('to_in_progress', 'to_completed', 'return_to_in_progress', 'return_to_enquiries')),
  generation         integer not null check (generation >= 0),
  state              text not null default 'planned' check (state in ('planned', 'confirmed', 'moving', 'moved_verified', 'needs_review', 'cancelled')),
  from_parent_item_id text,
  from_name          text,
  from_path          text,
  to_branch_kind     text not null check (to_branch_kind in ('enquiries', 'in_progress', 'completed')),
  to_parent_item_id  text,
  to_name            text not null,
  to_path_intended   text not null check (length(to_path_intended) between 1 and 300),
  to_year            integer,
  preflight          jsonb not null default '[]'::jsonb,
  perm_fp_before     text check (perm_fp_before is null or perm_fp_before ~ '^[0-9a-f]{64}$'),
  perm_fp_after      text check (perm_fp_after is null or perm_fp_after ~ '^[0-9a-f]{64}$'),
  confirmation       jsonb,
  attempts           integer not null default 0,
  last_error_kind    text check (last_error_kind is null or last_error_kind in ('timeout', 'throttled', 'unavailable', 'forbidden', 'conflict', 'not_found', 'displaced', 'renamed', 'permissions', 'config')),
  observed           jsonb,
  access_before      jsonb,
  access_after       jsonb,
  requested_by       uuid not null references auth.users(id),
  requested_at       timestamptz not null default now(),
  state_at           timestamptz not null default now(),
  finished_at        timestamptz,
  unique (container_id, seq),
  unique (container_id, kind, generation)
);
create unique index if not exists fm1_transitions_one_open on fm1_transitions (container_id) where state in ('planned', 'confirmed', 'moving', 'needs_review');

create table if not exists fm1_activation_folders (
  item_id           uuid primary key,
  container_id      uuid not null references fm1_job_containers(id),
  project_id        uuid not null references proj_projects(id),
  folder_item_id    text not null check (length(btrim(folder_item_id)) between 1 and 200),
  name_at_creation  text not null check (length(name_at_creation) between 1 and 160),
  state             text not null default 'ready' check (state in ('ready', 'needs_review', 'kept_not_in_plan')),
  children          jsonb not null default '[]'::jsonb,
  created_by        uuid not null references auth.users(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists fm1_audit (
  id            bigint generated always as identity primary key,
  at            timestamptz not null default now(),
  db_user       text not null default current_user,
  company_id    uuid not null,
  container_id  uuid,
  transition_id uuid,
  event         text not null check (event in ('container_begun', 'container_confirmed', 'attempt_failed', 'workspace_bound', 'project_linked', 'branch_recorded',
                  'transition_planned', 'transition_confirmed', 'transition_begun', 'transition_finished', 'transition_reconciled', 'transition_cancelled',
                  'container_reconciled', 'container_flagged', 'activation_recorded', 'settings_changed', 'boundary_attested', 'boundary_cleared',
                  'transfer_started', 'transfer_finished', 'transfer_cancelled', 'access_evidence_recorded', 'boundary_audience_set')),
  actor         uuid,
  old_value     jsonb,
  new_value     jsonb,
  reason        text check (reason is null or length(reason) <= 300)
);

create table if not exists fm2_items (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references companies(id),
  scope_kind         text not null check (scope_kind in ('enquiry', 'project')),
  scope_id           uuid not null,
  source_kind        text not null default 'template' check (source_kind in ('crm_request', 'trk_input', 'template')),
  source_id          uuid,
  template_key       text check (template_key is null or length(template_key) <= 120),
  activation_item_id uuid,
  language           text check (language is null or language in ('en', 'ar')),
  category           text not null check (category in ('brief', 'stand_design', 'reference_image', 'reference_video', 'boq', 'brand_asset', 'editable_source', 'technical_file',
                       'approval', 'final_export', 'install_evidence', 'completion_evidence', 'marketing_review', 'other')),
  label              text not null check (length(btrim(label)) between 1 and 160),
  stage              text not null default 'collect' check (stage in ('collect', 'design', 'review', 'delivery', 'completion')),
  next_action        text check (next_action is null or length(next_action) <= 300),
  external           boolean not null default false,
  owner_id           uuid references auth.users(id),
  due_date           date,
  due_milestone_id   uuid references proj_milestones(id),
  due_offset_days    integer check (due_offset_days is null or due_offset_days between -365 and 365),
  outcome            text not null default 'open' check (outcome in ('open', 'not_applicable', 'missing_confirmed')),
  outcome_reason     text check (outcome_reason is null or length(outcome_reason) <= 300),
  outcome_by         uuid references auth.users(id),
  outcome_at         timestamptz,
  exc_kind           text not null default 'none' check (exc_kind in ('none', 'not_applicable', 'missing_accepted', 'deadline_extended')),
  exc_state          text not null default 'none' check (exc_state in ('none', 'requested', 'approved', 'declined')),
  exc_reason         text check (exc_reason is null or length(exc_reason) <= 300),
  exc_due            date,
  exc_requested_by   uuid references auth.users(id),
  exc_requested_at   timestamptz,
  exc_decided_by     uuid references auth.users(id),
  exc_decided_at     timestamptz,
  exc_decision_reason text check (exc_decision_reason is null or length(exc_decision_reason) <= 300),
  proj_file_id       uuid references proj_files(id),
  revision           bigint not null default 1,
  created_by         uuid not null references auth.users(id),
  created_at         timestamptz not null default now(),
  updated_by         uuid references auth.users(id),
  updated_at         timestamptz not null default now(),
  constraint fm2_items_source check (source_kind = 'template' or source_id is not null),
  constraint fm2_items_outcome_reason check (outcome = 'open' or (outcome_reason is not null and length(btrim(outcome_reason)) >= 3)),
  constraint fm2_items_exc_shape check ((exc_state = 'none') = (exc_kind = 'none')),
  constraint fm2_items_exc_requested check (exc_state = 'none' or (exc_requested_by is not null and exc_reason is not null and length(btrim(exc_reason)) >= 3)),
  constraint fm2_items_exc_extension check (exc_kind <> 'deadline_extended' or exc_due is not null)
);
create unique index if not exists fm2_items_key_uq on fm2_items (scope_kind, scope_id, coalesce(activation_item_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(language, ''), category, lower(btrim(label)));
create index if not exists fm2_items_scope_ix on fm2_items (scope_kind, scope_id);
create index if not exists fm2_items_owner_ix on fm2_items (owner_id) where owner_id is not null;

create table if not exists fm2_audit (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  db_user     text not null default current_user,
  item_id     uuid not null,
  company_id  uuid not null,
  scope_kind  text not null,
  scope_id    uuid not null,
  actor       uuid,
  event       text not null check (event in ('created', 'assigned', 'reassigned', 'due_changed', 'stage_changed', 'status_changed', 'file_attached', 'file_replaced',
                'exception_requested', 'exception_decided', 'outcome_set', 'owner_unavailable_routed', 'next_action_changed', 'file_checked')),
  old_value   jsonb,
  new_value   jsonb,
  reason      text check (reason is null or length(reason) <= 300)
);

-- QA2: ACCESS EVIDENCE. For each exact folder a move or a direct shortcut depends on (the source parent, the destination parent, the job folder, its Sales and project children) the SERVER records what it read of that
-- folder's effective audience: a fingerprint only (never a principal, e-mail or address), whether the read was COMPLETE, and whether the folder inherits its permissions and from which folder. Append-only evidence
-- with a capture time; it expires after 15 minutes (fm1_evidence_ttl). The database decides adequacy; it never reads Microsoft and never grants anything.
create table if not exists fm1_boundary_audiences (
  company_id  uuid not null references companies(id),
  scope_role  text not null check (scope_role in ('container', 'sales_root', 'project_root')),
  audience_fp text not null check (audience_fp ~ '^[0-9a-f]{64}$'),
  note        text check (note is null or length(note) <= 300),
  set_at      timestamptz not null default now(),
  primary key (company_id, scope_role)
);
create table if not exists fm1_access_evidence (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references companies(id),
  container_id  uuid not null references fm1_job_containers(id),
  scope_role    text not null check (scope_role in ('source_parent', 'destination_parent', 'container', 'sales_root', 'project_root')),
  drive_ref     text not null,
  item_id       text not null check (length(btrim(item_id)) between 1 and 200),
  captured_at   timestamptz not null default now(),
  complete      boolean not null,
  inherits      boolean not null default false,
  inherits_from text check (inherits_from is null or length(inherits_from) between 1 and 200),
  audience_fp   text check (audience_fp is null or audience_fp ~ '^[0-9a-f]{64}$'),
  recorded_by   uuid not null references auth.users(id),
  constraint fm1_evidence_complete_has_fp check (not complete or audience_fp is not null),
  constraint fm1_evidence_inherits_has_source check (not inherits or inherits_from is not null)
);
create index if not exists fm1_access_evidence_ix on fm1_access_evidence (container_id, scope_role, item_id, captured_at desc);

-- QA2: metadata-only record of a started DIRECT transfer (the browser sends bytes straight to Microsoft, so no claim exists in the database until the file is registered). Scope, kind, an opaque short
-- reference, the person, when it started, when its upload session expires and its state. NEVER an upload address, token or file content: the reference is length- and character-limited.
create table if not exists fm1_transfer_attempts (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id),
  scope_kind  text not null check (scope_kind in ('enquiry', 'project')),
  scope_id    uuid not null,
  item_kind   text not null check (item_kind in ('sales_request', 'sales_file', 'task_file', 'task_output', 'project_file', 'project_input')),
  item_ref    text check (item_ref is null or item_ref ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  actor_id    uuid not null references auth.users(id),
  start_key   text not null check (start_key ~ '^[A-Za-z0-9_.:-]{1,80}$'),
  started_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  state       text not null default 'started' check (state in ('started', 'finished', 'cancelled')),
  state_at    timestamptz not null default now(),
  -- QA3: false until the SERVER reports the upload session's own expiry (fm1_transfer_track) or the caller named one at start. While false, `expires_at` is only the early reservation (a display placeholder): the transfer
  -- keeps counting as open work until it is finished, cancelled or its authoritative expiry has passed. A default timer alone never ends a transfer.
  expiry_known boolean not null default false,
  unique (scope_kind, scope_id, actor_id, start_key)
);
alter table fm1_transfer_attempts add column if not exists expiry_known boolean not null default false;
create index if not exists fm1_transfer_open_ix on fm1_transfer_attempts (scope_kind, scope_id) where state = 'started';

-- QA2: the result of the last explicit file check that could NOT read the file (denied or failed). A verified read is an observation (file_item_refs), not a row here.
create table if not exists fm2_file_checks (
  item_id     uuid primary key references fm2_items(id),
  result      text not null check (result in ('denied', 'failed_read')),
  checked_at  timestamptz not null default now(),
  checked_by  uuid not null references auth.users(id)
);

do $$
declare t text;
begin
  foreach t in array array['fm1_settings', 'fm2_settings', 'fm1_branches', 'fm1_job_containers', 'fm1_transitions', 'fm1_activation_folders', 'fm1_audit', 'fm2_items', 'fm2_audit', 'fm1_transfer_attempts', 'fm2_file_checks', 'fm1_boundary_audiences', 'fm1_access_evidence'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from public, anon, authenticated', t);
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('revoke all on table %I from service_role', t); end if;
  end loop;
end $$;
-- the identity sequences of the two audit tables are not reachable either
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on sequence fm1_audit_id_seq, fm2_audit_id_seq from service_role;
  end if;
  revoke all on sequence fm1_audit_id_seq, fm2_audit_id_seq from public, anon, authenticated;
end $$;

create or replace function fm_audit_frozen() returns trigger language plpgsql as $$ begin raise exception 'The folder and file accountability audit is append-only' using errcode = '23514'; end; $$;
drop trigger if exists fm1_audit_frozen on fm1_audit;
create trigger fm1_audit_frozen before update or delete on fm1_audit for each row execute function fm_audit_frozen();
drop trigger if exists fm1_evidence_frozen on fm1_access_evidence;
create trigger fm1_evidence_frozen before update or delete on fm1_access_evidence for each row execute function fm_audit_frozen();
drop trigger if exists fm2_audit_frozen on fm2_audit;
create trigger fm2_audit_frozen before update or delete on fm2_audit for each row execute function fm_audit_frozen();

-- =====================================================================================================================================================================
-- 2. INTERNAL HELPERS (no grant to anyone; called only from the functions below)
-- =====================================================================================================================================================================
create or replace function fm1_audit_write(p_company uuid, p_container uuid, p_transition uuid, p_event text, p_actor uuid, p_old jsonb, p_new jsonb, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$ begin insert into fm1_audit (company_id, container_id, transition_id, event, actor, old_value, new_value, reason) values (p_company, p_container, p_transition, p_event, p_actor, p_old, p_new, left(p_reason, 300)); end; $$;

create or replace function fm2_audit_write(p_item fm2_items, p_event text, p_actor uuid, p_old jsonb, p_new jsonb, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$ begin insert into fm2_audit (item_id, company_id, scope_kind, scope_id, actor, event, old_value, new_value, reason) values (p_item.id, p_item.company_id, p_item.scope_kind, p_item.scope_id, p_actor, p_event, p_old, p_new, left(p_reason, 300)); end; $$;

create or replace function fm1_company_on(p_company uuid) returns boolean language sql stable security definer set search_path = public
as $$ select coalesce((select s.fm1_enabled from fm1_settings s where s.company_id = p_company), false); $$;
create or replace function fm1_moves_on(p_company uuid) returns boolean language sql stable security definer set search_path = public
as $$ select coalesce((select s.fm1_enabled and s.moves_enabled from fm1_settings s where s.company_id = p_company), false); $$;
create or replace function fm2_company_on(p_company uuid) returns boolean language sql stable security definer set search_path = public
as $$ select coalesce((select s.fm2_enabled from fm2_settings s where s.company_id = p_company), false); $$;

-- The owner's access-boundary attestation is valid only while it still names the approved tenant, site, library and working root, and for 90 days.
create or replace function fm1_boundary_valid(p_company uuid) returns boolean language sql stable security definer set search_path = public
as $$
  select coalesce((select s.boundary_attested_at is not null and s.boundary_attested_at > now() - interval '90 days'
                          and exists (select 1 from file_integration_settings f where f.company_id = s.company_id
                                       and f.tenant_ref = s.boundary_tenant and f.site_ref = s.boundary_site and f.library_ref = s.boundary_library and f.working_root_ref = s.boundary_working_root)
                     from fm1_settings s where s.company_id = p_company), false);
$$;

-- The configured site and library equal what the owner approved for the company (working and Protected roots must both be approved and differ), as file_integration_config_ok demands.
create or replace function fm1_config_ok(p_company uuid, p_tenant text, p_site text, p_drive text) returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from file_integration_settings s where s.company_id = p_company and s.tenant_ref is not null and s.tenant_ref = p_tenant and s.site_ref is not null and s.site_ref = p_site
                    and s.library_ref is not null and s.library_ref = p_drive and s.working_root_ref is not null and s.protected_root_ref is not null and s.working_root_ref <> s.protected_root_ref);
$$;

create or replace function fm1_branch_name(p_kind text) returns text language sql immutable
as $$ select case p_kind when 'enquiries' then 'Enquiries' when 'in_progress' then 'Projects in Progress' when 'completed' then 'Completed Projects' end; $$;

create or replace function fm1_safe_name_ok(p_name text) returns boolean language sql immutable
as $$ select p_name is not null and length(p_name) between 1 and 100 and p_name = btrim(p_name) and p_name !~ '[/\\:*?"<>|#%]' and p_name !~ '\.$' and p_name !~ '[[:cntrl:]]'; $$;

create or replace function fm1_actor_can(c fm1_job_containers, p_write boolean) returns boolean language sql stable security definer set search_path = public
as $$
  select case when p_write then crm_handover_can_act(c.opportunity_id) or (c.project_id is not null and proj_can_manage(c.project_id))
              else crm_handover_can_read(c.opportunity_id) or (c.project_id is not null and proj_can_view_details(c.project_id)) end;
$$;

-- QA2: the pilot boundary for a job container, for the SIGNED-IN person: the company switch for FM1 AND (a listed person AND a listed record) for the enquiry or the project the person may read. Paths, move
-- records and folder ids are served and acted on only inside it. It is not general scope authority: access to the record alone never shows or moves a job folder.
create or replace function fm1_pilot_ok(c fm1_job_containers) returns boolean language sql stable security definer set search_path = public
as $$
  select fm1_company_on(c.company_id)
     and ((crm_handover_can_read(c.opportunity_id) and coalesce(file_pilot_enabled('enquiry', c.opportunity_id), false))
          or (c.project_id is not null and proj_can_view_details(c.project_id) and coalesce(file_pilot_enabled('project', c.project_id), false)));
$$;
create or replace function fm1_require_pilot(c fm1_job_containers) returns void language plpgsql stable security definer set search_path = public, pg_temp
as $$ begin if not fm1_pilot_ok(c) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if; end; $$;

create or replace function fm1_open_work(c fm1_job_containers) returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'claims', (select count(*) from crm_file_cloud_claims x where x.workspace_id = c.sales_workspace_id and x.file_id is null),
    'submission_claims', (select count(*) from proj_pilot_submission_claims x where x.workspace_id = c.project_workspace_id and x.state = 'open'),
    'copy_attempts', (select count(*) from proj_output_copy_attempts x where x.workspace_id = c.project_workspace_id and x.state = 'started'),
    'submissions_uncopied', (select count(*) from proj_output_pilot_submissions s join proj_task_output_versions v on v.id = s.version_id and v.status = 'awaiting'
                              where s.workspace_id = c.project_workspace_id and not exists (select 1 from proj_output_protected_copies pc where pc.version_id = s.version_id)),
    -- QA2: a direct transfer that has STARTED and not finished (recorded by fm1_transfer_start before the browser sends a byte, so it exists before any claim does). Started and not yet expired = open work.
    'transfers', (select count(*) from fm1_transfer_attempts x where x.state = 'started' and (not x.expiry_known or x.expires_at > now())
                    and ((x.scope_kind = 'enquiry' and x.scope_id = c.opportunity_id) or (x.scope_kind = 'project' and c.project_id is not null and x.scope_id = c.project_id))),
    -- an expired, never-closed transfer: its upload session is dead (QA3: only when its AUTHORITATIVE expiry is known and has passed; an unresolved expiry keeps counting above), so it no longer blocks, but it is shown (and warned about) until someone finishes or cancels it
    'transfers_expired', (select count(*) from fm1_transfer_attempts x where x.state = 'started' and x.expiry_known and x.expires_at <= now()
                    and ((x.scope_kind = 'enquiry' and x.scope_id = c.opportunity_id) or (x.scope_kind = 'project' and c.project_id is not null and x.scope_id = c.project_id))));
$$;
create or replace function fm1_open_work_total(c fm1_job_containers) returns integer language sql stable security definer set search_path = public
as $$ select coalesce((select sum(v::integer) from jsonb_each_text(fm1_open_work(c)) e(k, v) where k <> 'transfers_expired'), 0)::integer; $$;

-- Preconditions of a move kind, read from the real business records. blocking = the move is refused; warnings = shown, not refusing.
create or replace function fm1_transition_checks(c fm1_job_containers, p_kind text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_block text[] := '{}'; v_warn text[] := '{}'; v_docs text := 'unchecked'; v_open integer := fm1_open_work_total(c); p proj_projects; v_won boolean; v_gate jsonb;
begin
  if p_kind not in ('to_in_progress', 'to_completed', 'return_to_in_progress', 'return_to_enquiries') then raise exception 'Unknown move' using errcode = '22023'; end if;
  if (p_kind = 'to_in_progress' and c.location <> 'enquiries') or (p_kind = 'to_completed' and c.location <> 'in_progress')
     or (p_kind = 'return_to_in_progress' and c.location <> 'completed') or (p_kind = 'return_to_enquiries' and c.location <> 'in_progress') then
    v_block := array_append(v_block, 'wrong_location');
  end if;
  if c.project_id is not null then select * into p from proj_projects where id = c.project_id; end if;
  v_won := exists (select 1 from crm_closures x where x.opportunity_id = c.opportunity_id and x.outcome = 'won' and x.reopened_at is null);
  if p_kind = 'to_in_progress' then
    if not v_won then v_block := array_append(v_block, 'win_not_confirmed'); end if;
    if c.project_id is null then v_warn := array_append(v_warn, 'project_not_accepted'); end if;
    if v_open > 0 then v_warn := array_append(v_warn, 'open_file_work'); end if;
  elsif p_kind = 'to_completed' then
    if c.project_id is null or p.status is distinct from 'completed' then v_block := array_append(v_block, 'project_not_completed'); end if;
    if v_open > 0 then v_block := array_append(v_block, 'open_file_work'); end if;
  elsif p_kind = 'return_to_in_progress' then
    if c.project_id is null or p.status = 'completed' then v_block := array_append(v_block, 'project_still_completed'); end if;
    if v_open > 0 then v_block := array_append(v_block, 'open_file_work'); end if;
  else
    if c.project_id is not null then v_block := array_append(v_block, 'project_exists'); end if;
    if v_won then v_block := array_append(v_block, 'win_confirmed'); end if;
    if v_open > 0 then v_block := array_append(v_block, 'open_file_work'); end if;
  end if;
  if p_kind in ('to_completed', 'return_to_in_progress', 'return_to_enquiries') and c.project_id is not null and fm2_company_on(c.company_id) and p_kind = 'to_completed' then
    v_gate := fm2_completion_gate(c.project_id); v_docs := coalesce(v_gate->>'state', 'unchecked');
    if v_docs = 'blocked' then v_block := array_append(v_block, 'documents_unresolved'); end if;
  end if;
  if coalesce((fm1_open_work(c)->>'transfers_expired')::integer, 0) > 0 then v_warn := array_append(v_warn, 'transfer_expired'); end if;
  return jsonb_build_object('blocking', to_jsonb(v_block), 'warnings', to_jsonb(v_warn), 'documents', v_docs, 'open_work', fm1_open_work(c));
end;
$$;

create or replace function fm1_evidence_ttl() returns interval language sql immutable as $$ select interval '15 minutes'; $$;

-- The folders a move depends on, by role, from the records: source parent (where it is now), destination parent (the proven year folder or branch), the job folder, and each bound child root.
create or replace function fm1_access_roles(c fm1_job_containers, p_dest text, p_include_source boolean) returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'source_parent', case when p_include_source then c.recorded_parent_item_id end,
    'destination_parent', p_dest, 'container', c.item_id,
    'sales_root', (select w.root_item_id from file_workspaces w where w.id = c.sales_workspace_id),
    'project_root', (select w.root_item_id from file_workspaces w where w.id = c.project_workspace_id)));
$$;

-- The adequacy rule. p_roles = {role: exact folder id}. For each role the LATEST evidence of exactly that folder must exist (and, when p_since is given, have been captured at or after it), be younger than the
-- time to live, and be complete. The job folder and its children must show the owner-approved audience (fm1_boundary_audiences); an inheriting job folder is safe only when the source and destination parents have
-- the same audience, and that audience is the approved one; an inheriting child must inherit from the job folder itself. p_before = the snapshot taken at move start: after the move the audience must be the same.
-- Returns [{role, code}]; empty = adequate. Codes: no_evidence, expired, incomplete, approved_audience_missing, audience_not_approved, audience_would_change, unsafe_inheritance, audience_drift.
create or replace function fm1_access_gaps(c fm1_job_containers, p_roles jsonb, p_since timestamptz, p_before jsonb) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare r record; e fm1_access_evidence; v_gaps jsonb := '[]'::jsonb; v_fp jsonb := '{}'::jsonb; v_inh jsonb := '{}'::jsonb; v_from jsonb := '{}'::jsonb; v_ok jsonb := '{}'::jsonb; v_appr text;
begin
  for r in select key as role, value #>> '{}' as item from jsonb_each(p_roles) loop
    select * into e from fm1_access_evidence x where x.container_id = c.id and x.scope_role = r.role and x.item_id = r.item order by x.captured_at desc, x.id limit 1;
    if not found or (p_since is not null and e.captured_at < p_since) then v_gaps := v_gaps || jsonb_build_object('role', r.role, 'code', 'no_evidence'); continue; end if;
    if e.captured_at < now() - fm1_evidence_ttl() then v_gaps := v_gaps || jsonb_build_object('role', r.role, 'code', 'expired'); continue; end if;
    if not e.complete then v_gaps := v_gaps || jsonb_build_object('role', r.role, 'code', 'incomplete'); continue; end if;
    v_ok := v_ok || jsonb_build_object(r.role, true); v_fp := v_fp || jsonb_build_object(r.role, e.audience_fp);
    v_inh := v_inh || jsonb_build_object(r.role, e.inherits); v_from := v_from || jsonb_build_object(r.role, e.inherits_from);
    if r.role in ('container', 'sales_root', 'project_root') then
      select a.audience_fp into v_appr from fm1_boundary_audiences a where a.company_id = c.company_id and a.scope_role = r.role;
      if v_appr is null then v_gaps := v_gaps || jsonb_build_object('role', r.role, 'code', 'approved_audience_missing');
      elsif v_appr <> e.audience_fp then v_gaps := v_gaps || jsonb_build_object('role', r.role, 'code', 'audience_not_approved');
      elsif p_before is not null and p_before ? r.role and p_before->>r.role is distinct from e.audience_fp then v_gaps := v_gaps || jsonb_build_object('role', r.role, 'code', 'audience_drift'); end if;
      if r.role in ('sales_root', 'project_root') and e.inherits and e.inherits_from is distinct from c.item_id then v_gaps := v_gaps || jsonb_build_object('role', r.role, 'code', 'unsafe_inheritance'); end if;
    end if;
  end loop;
  if coalesce((v_ok->>'container')::boolean, false) and coalesce((v_inh->>'container')::boolean, false) and (v_ok ? 'source_parent') and (v_ok ? 'destination_parent') then
    if v_fp->>'source_parent' is distinct from v_fp->>'destination_parent' then v_gaps := v_gaps || jsonb_build_object('role', 'container', 'code', 'audience_would_change'); end if;
  end if;
  return v_gaps;
end;
$$;
-- The audience fingerprints of the adequate evidence, by role (the snapshot taken at move start and compared after).
create or replace function fm1_access_snapshot(c fm1_job_containers, p_roles jsonb) returns jsonb language sql stable security definer set search_path = public
as $$
  select coalesce(jsonb_object_agg(r.role, (select x.audience_fp from fm1_access_evidence x where x.container_id = c.id and x.scope_role = r.role and x.item_id = r.item order by x.captured_at desc, x.id limit 1)), '{}'::jsonb)
    from (select key as role, value #>> '{}' as item from jsonb_each(p_roles)) r;
$$;
create or replace function fm1_gap_text(p_gaps jsonb) returns text language sql immutable
as $$ select string_agg((g->>'role') || ': ' || (g->>'code'), ', ') from jsonb_array_elements(p_gaps) g; $$;

-- Shared tail of a verified move (used by finish and reconcile): the container and its child workspaces change together, in the caller's one transaction.
create or replace function fm1_transition_apply(c fm1_job_containers, t fm1_transitions, p_actor uuid, p_observed jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update fm1_job_containers set recorded_parent_item_id = t.to_parent_item_id, recorded_path = t.to_path_intended, location = t.to_branch_kind, generation = c.generation + 1,
         state = 'ready', last_error_kind = null, updated_at = now() where id = c.id;
  if c.sales_workspace_id is not null then update file_workspaces set path_key = t.to_path_intended || '/Sales' where id = c.sales_workspace_id; end if;
  if c.project_workspace_id is not null then update file_workspaces set path_key = t.to_path_intended || '/Project' where id = c.project_workspace_id; end if;
  update fm1_transitions set state = 'moved_verified', observed = p_observed, finished_at = now(), state_at = now(), last_error_kind = null where id = t.id;
  perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_finished', p_actor, jsonb_build_object('path', c.recorded_path, 'location', c.location, 'generation', c.generation),
                          jsonb_build_object('path', t.to_path_intended, 'location', t.to_branch_kind, 'generation', c.generation + 1), null);
  return jsonb_build_object('state', 'moved_verified', 'transition_id', t.id, 'container_id', c.id, 'path', t.to_path_intended, 'location', t.to_branch_kind, 'generation', c.generation + 1);
end;
$$;

-- =====================================================================================================================================================================
-- 3. FM1 FUNCTIONS: SERVER (service_role, verified p_actor)
-- =====================================================================================================================================================================
-- The approved branch folders (Enquiries, Projects in Progress, Completed Projects) are recorded once, as direct children of the owner-approved working root. A different item for a kind is refused.
create or replace function fm1_branch_record(p_actor uuid, p_company uuid, p_kind text, p_item text, p_name text, p_parent text, p_drive text)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare s file_integration_settings; b fm1_branches; v_id uuid;
begin
  perform file_act_as(p_actor);
  if p_company is null or not (crm_has_access(p_company) or proj_has_access(p_company)) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_company_on(p_company) then raise exception 'Job folders are not switched on for this company' using errcode = '23514'; end if;
  select * into s from file_integration_settings where company_id = p_company;
  if not found or s.working_root_ref is null or s.library_ref is distinct from p_drive then raise exception 'The configured Microsoft site, library or folders are not the ones the owner approved' using errcode = '23514'; end if;
  if p_kind not in ('enquiries', 'in_progress', 'completed') or p_name is distinct from fm1_branch_name(p_kind) then raise exception 'That is not an approved job folder branch' using errcode = '22023'; end if;
  if p_item is null or length(btrim(p_item)) = 0 or length(p_item) > 200 or p_item = s.working_root_ref or p_item = s.protected_root_ref then raise exception 'A folder identity is required' using errcode = '22023'; end if;
  if p_parent is distinct from s.working_root_ref then raise exception 'A job folder branch must sit directly under the approved working root' using errcode = '23514'; end if;
  if exists (select 1 from file_workspaces w where w.drive_ref = p_drive and w.root_item_id = p_item) then raise exception 'That folder is already the root of a workspace' using errcode = '23505'; end if;
  insert into fm1_branches (company_id, kind, item_id, name, tenant_ref, site_ref, drive_ref, working_root_item_id) values (p_company, p_kind, p_item, p_name, s.tenant_ref, s.site_ref, p_drive, s.working_root_ref)
  on conflict (company_id, kind) do nothing returning id into v_id;
  if v_id is not null then perform fm1_audit_write(p_company, null, null, 'branch_recorded', p_actor, null, jsonb_build_object('kind', p_kind), null); return v_id; end if;
  select * into b from fm1_branches where company_id = p_company and kind = p_kind;
  if b.item_id = p_item and b.drive_ref = p_drive then return b.id; end if;
  raise exception 'This company already has a different % folder recorded' , p_name using errcode = '23505';
end;
$$;

-- Write-ahead intent for a new enquiry's job folder. Eligibility (company switch, pilot, cloud, configuration) is decided here; nothing is written for an ineligible enquiry (the error says why).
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
                            'recorded_path', c.recorded_path, 'recorded_parent_item_id', c.recorded_parent_item_id, 'project_id', c.project_id,
                            'branch_item_id', v_branch, 'attempts_due', c.state = 'pending' and (c.next_attempt_after is null or c.next_attempt_after <= now()), 'created', v_id is not null);
end;
$$;

create or replace function fm1_container_confirm(p_actor uuid, p_container uuid, p_item text, p_parent_item text, p_path text, p_tenant text, p_site text, p_drive text)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; s file_integration_settings;
begin
  perform file_act_as(p_actor);
  select * into c from fm1_job_containers where id = p_container for update;
  if not found or not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_company_on(c.company_id) then raise exception 'Job folders are not switched on for this company' using errcode = '23514'; end if;
  if not file_cloud_enabled('enquiry', c.opportunity_id) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  if not fm1_config_ok(c.company_id, p_tenant, p_site, p_drive) or p_drive is distinct from c.drive_ref or p_tenant is distinct from c.tenant_ref or p_site is distinct from c.site_ref then
    raise exception 'The configured Microsoft site, library or folders are not the ones the owner approved' using errcode = '23514';
  end if;
  if p_item is null or length(btrim(p_item)) = 0 or length(p_item) > 200 or p_parent_item is null or length(btrim(p_parent_item)) = 0 then raise exception 'A folder identity is required' using errcode = '22023'; end if;
  if c.item_id is not null then
    if c.item_id = p_item then return c.id; end if;
    raise exception 'This enquiry already has a job folder' using errcode = '23505';
  end if;
  if c.state not in ('pending', 'needs_review') then raise exception 'This job folder cannot be confirmed in its present state' using errcode = '23514'; end if;
  if p_path is distinct from c.intended_path then raise exception 'That folder is not the one for this record' using errcode = '23514'; end if;
  select * into s from file_integration_settings where company_id = c.company_id;
  if p_item in (s.working_root_ref, s.protected_root_ref) or exists (select 1 from fm1_branches b where b.drive_ref = p_drive and b.item_id = p_item)
     or exists (select 1 from file_workspaces w where w.drive_ref = p_drive and w.root_item_id = p_item) then
    raise exception 'That folder cannot be a job folder' using errcode = '23514';
  end if;
  update fm1_job_containers set item_id = p_item, recorded_parent_item_id = p_parent_item, recorded_path = p_path, state = 'ready', last_error_kind = null, next_attempt_after = null, updated_at = now() where id = c.id;
  perform fm1_audit_write(c.company_id, c.id, null, 'container_confirmed', p_actor, null, jsonb_build_object('path', p_path), null);
  return c.id;
end;
$$;

create or replace function fm1_container_mark_attempt(p_actor uuid, p_container uuid, p_error text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; n integer;
begin
  perform file_act_as(p_actor);
  select * into c from fm1_job_containers where id = p_container for update;
  if not found or not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_error is null or p_error not in ('timeout', 'throttled', 'unavailable', 'forbidden', 'conflict', 'not_found', 'ambiguous', 'config') then raise exception 'Unknown failure kind' using errcode = '22023'; end if;
  if c.state not in ('pending', 'needs_review') or c.item_id is not null then return; end if;   -- a confirmed container is not made pending again by a stale retry
  n := c.attempts + 1;
  update fm1_job_containers set attempts = n, last_attempt_at = now(), last_error_kind = p_error, updated_at = now(),
         next_attempt_after = now() + (case when n <= 1 then interval '1 minute' when n = 2 then interval '5 minutes' else interval '15 minutes' end),
         state = case when p_error = 'ambiguous' then 'needs_review' else c.state end where id = c.id;
  perform fm1_audit_write(c.company_id, c.id, null, 'attempt_failed', p_actor, null, jsonb_build_object('kind', p_error, 'attempts', n), null);
end;
$$;

-- Binds the Sales child (C/Sales) or the project child (C/Project) of a ready container as the existing workspace of that scope. The legacy canonical-path functions are not used and not changed.
create or replace function fm1_workspace_bind(p_actor uuid, p_container uuid, p_scope_kind text, p_root_item text, p_path_key text)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; s file_integration_settings; v_scope uuid; v_expect text; w file_workspaces; v_id uuid;
begin
  perform file_act_as(p_actor);
  select * into c from fm1_job_containers where id = p_container for update;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_scope_kind not in ('enquiry', 'project') then raise exception 'Unknown scope' using errcode = '22023'; end if;
  v_scope := case p_scope_kind when 'enquiry' then c.opportunity_id else c.project_id end;
  if v_scope is null then raise exception 'This job has no project yet' using errcode = '23514'; end if;
  if not file_scope_can(p_scope_kind, v_scope, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_company_on(c.company_id) then raise exception 'Job folders are not switched on for this company' using errcode = '23514'; end if;
  if not file_pilot_enabled(p_scope_kind, v_scope) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  select * into s from file_integration_settings where company_id = c.company_id;
  if not file_integration_config_ok(p_scope_kind, v_scope, c.tenant_ref, c.site_ref, c.drive_ref, s.working_root_ref, s.protected_root_ref) then
    raise exception 'The configured Microsoft site, library or folders are not the ones the owner approved' using errcode = '23514';
  end if;
  if c.state <> 'ready' or c.item_id is null or c.recorded_path is null then raise exception 'The job folder is not ready' using errcode = '23514'; end if;
  v_expect := c.recorded_path || case p_scope_kind when 'enquiry' then '/Sales' else '/Project' end;
  if p_path_key is distinct from v_expect then raise exception 'That folder is not the one for this record' using errcode = '23514'; end if;
  if p_root_item is null or length(btrim(p_root_item)) = 0 or length(p_root_item) > 200 or p_root_item = c.item_id then raise exception 'A folder identity is required' using errcode = '22023'; end if;
  select * into w from file_workspaces where scope_kind = p_scope_kind and scope_id = v_scope;
  if found then
    if w.drive_ref = c.drive_ref and w.root_item_id = p_root_item and w.tenant_ref = c.tenant_ref and w.site_ref = c.site_ref then
      update fm1_job_containers set sales_workspace_id = case when p_scope_kind = 'enquiry' then w.id else sales_workspace_id end,
             project_workspace_id = case when p_scope_kind = 'project' then w.id else project_workspace_id end, updated_at = now()
       where id = c.id and (case when p_scope_kind = 'enquiry' then sales_workspace_id else project_workspace_id end) is distinct from w.id;
      return w.id;
    end if;
    raise exception 'This % already has a workspace in another location', p_scope_kind using errcode = '23505';
  end if;
  begin
    insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by)
    values (c.company_id, p_scope_kind, v_scope, c.tenant_ref, c.site_ref, c.drive_ref, p_root_item, p_path_key, p_actor) returning id into v_id;
  exception when unique_violation then
    raise exception 'That folder is already the root of another workspace' using errcode = '23505';
  end;
  update fm1_job_containers set sales_workspace_id = case when p_scope_kind = 'enquiry' then v_id else sales_workspace_id end,
         project_workspace_id = case when p_scope_kind = 'project' then v_id else project_workspace_id end, updated_at = now() where id = c.id;
  perform fm1_audit_write(c.company_id, c.id, null, 'workspace_bound', p_actor, null, jsonb_build_object('scope', p_scope_kind), null);
  return v_id;
end;
$$;

-- PM acceptance: the actual project joins the same job container. A project that has no container (a legacy enquiry) answers null and stays on the legacy route.
create or replace function fm1_link_json(c fm1_job_containers) returns jsonb language sql stable
as $$ select jsonb_build_object('container_id', c.id, 'state', c.state, 'item_id', c.item_id, 'parent_item_id', c.recorded_parent_item_id, 'path', c.recorded_path, 'project_workspace_id', c.project_workspace_id); $$;

create or replace function fm1_container_link_project(p_actor uuid, p_project uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare p proj_projects; c fm1_job_containers;
begin
  perform file_act_as(p_actor);
  select * into p from proj_projects where id = p_project;
  if not found or not proj_can_manage(p_project) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p.crm_opportunity_id is null then return null; end if;
  select * into c from fm1_job_containers where opportunity_id = p.crm_opportunity_id for update;
  if not found then return null; end if;
  if c.company_id is distinct from p.company_id then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_company_on(c.company_id) then raise exception 'Job folders are not switched on for this company' using errcode = '23514'; end if;
  if c.project_id is not null then
    if c.project_id = p_project then return fm1_link_json(c); end if;
    raise exception 'This job folder already belongs to another project' using errcode = '23505';
  end if;
  update fm1_job_containers set project_id = p_project, updated_at = now() where id = c.id;
  perform fm1_audit_write(c.company_id, c.id, null, 'project_linked', p_actor, null, jsonb_build_object('project_id', p_project), null);
  select * into c from fm1_job_containers where id = c.id;
  return fm1_link_json(c);
end;
$$;

create or replace function fm1_transition_plan(p_actor uuid, p_container uuid, p_kind text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; t fm1_transitions; v_checks jsonb; v_branch text; v_to_branch text; v_year integer; v_path text; p proj_projects; v_seq integer;
begin
  perform file_act_as(p_actor);
  select * into c from fm1_job_containers where id = p_container for update;
  if not found or not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm1_require_pilot(c);
  if not fm1_moves_on(c.company_id) then raise exception 'Moving job folders is not switched on for this company' using errcode = '23514'; end if;
  if not fm1_boundary_valid(c.company_id) then raise exception 'Direct folder access has not been confirmed by the owner for this site, so job folders cannot be moved' using errcode = '23514'; end if;
  if p_kind not in ('to_in_progress', 'to_completed', 'return_to_in_progress', 'return_to_enquiries') then raise exception 'Unknown move' using errcode = '22023'; end if;
  if c.state <> 'ready' and not exists (select 1 from fm1_transitions x where x.container_id = c.id and x.kind = p_kind and x.state in ('planned', 'confirmed', 'moving', 'needs_review')) then
    raise exception 'The job folder is not ready to move' using errcode = '23514';
  end if;
  select * into t from fm1_transitions where container_id = c.id and state in ('planned', 'confirmed', 'moving', 'needs_review');
  if found then
    if t.kind <> p_kind then raise exception 'Another move of this job folder is still open' using errcode = '23514'; end if;
    return jsonb_build_object('id', t.id, 'kind', t.kind, 'state', t.state, 'seq', t.seq, 'generation', t.generation, 'to_branch_kind', t.to_branch_kind, 'to_name', t.to_name, 'to_path_intended', t.to_path_intended,
      'to_year', t.to_year, 'from_path', t.from_path, 'checks', fm1_transition_checks(c, p_kind), 'existing', true);
  end if;
  v_checks := fm1_transition_checks(c, p_kind);
  if (v_checks->'blocking') ? 'wrong_location' then raise exception 'That move does not fit where the job folder is now' using errcode = '23514'; end if;
  v_to_branch := case p_kind when 'to_in_progress' then 'in_progress' when 'to_completed' then 'completed' when 'return_to_in_progress' then 'in_progress' else 'enquiries' end;
  if v_to_branch = 'completed' then
    select * into p from proj_projects where id = c.project_id;
    v_year := extract(year from fm2_local_day(c.company_id, coalesce(p.completed_at, now())))::integer;           -- the company's own calendar year (Dubai by default), not a fixed Dubai year
    v_path := fm1_branch_name('completed') || '/' || v_year || '/' || c.display_name;
  elsif v_to_branch = 'enquiries' then
    v_year := c.created_year; v_path := fm1_branch_name('enquiries') || '/' || c.created_year || '/' || c.display_name;
  else
    v_path := fm1_branch_name('in_progress') || '/' || c.display_name;
  end if;
  select b.item_id into v_branch from fm1_branches b where b.company_id = c.company_id and b.kind = v_to_branch;
  select coalesce(max(seq), 0) + 1 into v_seq from fm1_transitions where container_id = c.id;
  select * into t from fm1_transitions where container_id = c.id and kind = p_kind and generation = c.generation;   -- a cancelled earlier plan of this kind and generation is reopened, never duplicated
  if found then
    update fm1_transitions set state = 'planned', from_parent_item_id = c.recorded_parent_item_id, from_name = c.display_name, from_path = c.recorded_path, to_branch_kind = v_to_branch, to_parent_item_id = case when v_to_branch in ('completed', 'enquiries') then null else v_branch end,
           to_name = c.display_name, to_path_intended = v_path, to_year = v_year, preflight = jsonb_build_array(jsonb_build_object('check', 'plan', 'result', 'planned', 'at', now())), confirmation = null, attempts = 0,
           last_error_kind = null, observed = null, finished_at = null, requested_by = p_actor, requested_at = now(), state_at = now() where id = t.id returning * into t;
  else
    insert into fm1_transitions (container_id, company_id, seq, kind, generation, from_parent_item_id, from_name, from_path, to_branch_kind, to_parent_item_id, to_name, to_path_intended, to_year, preflight, requested_by)
    values (c.id, c.company_id, v_seq, p_kind, c.generation, c.recorded_parent_item_id, c.display_name, c.recorded_path, v_to_branch, case when v_to_branch in ('completed', 'enquiries') then null else v_branch end,
            c.display_name, v_path, v_year, jsonb_build_array(jsonb_build_object('check', 'plan', 'result', 'planned', 'at', now())), p_actor) returning * into t;
  end if;
  perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_planned', p_actor, jsonb_build_object('path', c.recorded_path, 'location', c.location), jsonb_build_object('kind', p_kind, 'path', v_path), null);
  return jsonb_build_object('id', t.id, 'kind', t.kind, 'state', t.state, 'seq', t.seq, 'generation', t.generation, 'to_branch_kind', t.to_branch_kind, 'to_name', t.to_name, 'to_path_intended', t.to_path_intended,
    'to_year', t.to_year, 'from_path', t.from_path, 'branch_ready', v_branch is not null or v_to_branch = 'completed', 'checks', v_checks, 'existing', false);
end;
$$;

-- Recorded human attestation (the app cannot detect active editing, linked media or the direct-access audience). Required keys are true booleans.
create or replace function fm1_transition_confirm(p_actor uuid, p_transition uuid, p_confirmation jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare t fm1_transitions; c fm1_job_containers; v_checks jsonb; v_need text[]; v_gate jsonb; v_snapdoc jsonb;
        v_keys text[] := array['required', 'open', 'missing', 'changed', 'unchecked', 'denied', 'failed_read', 'exceptions_pending', 'unchecked_items'];
begin
  perform file_act_as(p_actor);
  select * into t from fm1_transitions where id = p_transition for update;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into c from fm1_job_containers where id = t.container_id for update;
  if not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm1_require_pilot(c);
  -- QA3: an already confirmed move is the same move, EXCEPT that a confirmation which no longer covers the documentation evidence (clear then unchecked, or the unchecked files moved on) is confirmed again here, with a fresh
  -- snapshot: this is the reachable re-confirmation path (the same dialog). Nothing else about a confirmed move is changed, and the folder is never touched.
  if t.state = 'confirmed' then
    if t.kind = 'to_completed' and c.project_id is not null then
      v_checks := fm1_transition_checks(c, t.kind);
      if v_checks->>'documents' = 'unchecked' then
        v_gate := fm2_completion_gate(c.project_id); v_snapdoc := t.confirmation->'documents_snapshot';
        if coalesce(t.confirmation->>'documents', 'false') <> 'true' or v_snapdoc is null or jsonb_typeof(v_snapdoc) <> 'object'
           or (select jsonb_object_agg(k, v_snapdoc->k) from unnest(v_keys) k) is distinct from (select jsonb_object_agg(k, v_gate->k) from unnest(v_keys) k)
           or v_snapdoc->>'evidence_fp' is distinct from fm2_gate_evidence_fp(c.project_id) then
          null;                                                                          -- stale: fall through and require the confirmation again
        else return jsonb_build_object('id', t.id, 'state', t.state);
        end if;
      else return jsonb_build_object('id', t.id, 'state', t.state);
      end if;
    else return jsonb_build_object('id', t.id, 'state', t.state);
    end if;
  elsif t.state <> 'planned' then raise exception 'This move cannot be confirmed in its present state' using errcode = '23514';
  end if;
  if p_confirmation is null or jsonb_typeof(p_confirmation) <> 'object' then raise exception 'A confirmation is required' using errcode = '22023'; end if;
  if v_checks is null then v_checks := fm1_transition_checks(c, t.kind); end if;
  v_need := array['access_boundary'];
  if t.kind in ('to_completed', 'return_to_in_progress', 'return_to_enquiries') then v_need := v_need || array['active_editing', 'linked_media']; end if;
  if t.kind = 'to_completed' and v_checks->>'documents' = 'unchecked' then v_need := v_need || array['documents']; end if;
  if exists (select 1 from unnest(v_need) k where coalesce(p_confirmation->k, 'false'::jsonb) is distinct from 'true'::jsonb) then
    raise exception 'Every required check must be confirmed by a person before the move' using errcode = '23514';
  end if;
  update fm1_transitions set state = 'confirmed', state_at = now(), confirmation = jsonb_build_object('by', p_actor, 'at', now(), 'active_editing', coalesce(p_confirmation->'active_editing', 'false'::jsonb), 'linked_media', coalesce(p_confirmation->'linked_media', 'false'::jsonb),
         'access_boundary', coalesce(p_confirmation->'access_boundary', 'false'::jsonb), 'documents', coalesce(p_confirmation->'documents', 'false'::jsonb), 'note', left(coalesce(p_confirmation->>'note', ''), 300),
         'documents_snapshot', case when t.kind = 'to_completed' and c.project_id is not null then fm2_completion_gate(c.project_id) || jsonb_build_object('evidence_fp', fm2_gate_evidence_fp(c.project_id)) end),
         preflight = preflight || jsonb_build_array(jsonb_build_object('check', 'confirmation', 'result', 'recorded', 'at', now())) where id = t.id;
  perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_confirmed', p_actor, null, jsonb_build_object('kind', t.kind), null);
  return jsonb_build_object('id', t.id, 'state', 'confirmed');
end;
$$;

-- Starts (or resumes) the move. Re-checks every gate; writes the OLD location evidence (already on the record) and the permission fingerprint taken before the move. A second call while moving is the same move.
create or replace function fm1_transition_begin(p_actor uuid, p_transition uuid, p_to_parent_item text default null, p_perm_fp_before text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare t fm1_transitions; c fm1_job_containers; v_checks jsonb; v_parent text; v_roles jsonb; v_gaps jsonb; v_snap jsonb; v_gate jsonb; v_snapdoc jsonb;
        v_keys text[] := array['required', 'open', 'missing', 'changed', 'unchecked', 'denied', 'failed_read', 'exceptions_pending', 'unchecked_items'];
begin
  perform file_act_as(p_actor);
  select * into t from fm1_transitions where id = p_transition for update;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into c from fm1_job_containers where id = t.container_id for update;
  if not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm1_require_pilot(c);
  -- QA3: ONLY the caller that moves the transition from confirmed to moving takes ownership of the attempt (`took_ownership` true) and may send the move. Any later caller while the attempt is open is a follower: it gets
  -- `resumed` true and `took_ownership` false, and must reconcile by item id and never send. `attempt_age_seconds` says how long the attempt has been open (the reconcile function keeps a young attempt untouched).
  if t.state = 'moving' then
    return jsonb_build_object('id', t.id, 'state', 'moving', 'item_id', c.item_id, 'from_parent_item_id', t.from_parent_item_id, 'from_name', t.from_name, 'to_parent_item_id', t.to_parent_item_id, 'to_name', t.to_name, 'attempts', t.attempts, 'resumed', true,
                              'took_ownership', false, 'attempt_age_seconds', greatest(0, extract(epoch from now() - t.state_at))::integer);
  end if;
  if t.state <> 'confirmed' then raise exception 'The move must be confirmed by a person first' using errcode = '23514'; end if;
  if not fm1_moves_on(c.company_id) then raise exception 'Moving job folders is not switched on for this company' using errcode = '23514'; end if;
  if not fm1_boundary_valid(c.company_id) then raise exception 'Direct folder access has not been confirmed by the owner for this site, so job folders cannot be moved' using errcode = '23514'; end if;
  if c.state <> 'ready' or c.item_id is null then raise exception 'The job folder is not ready to move' using errcode = '23514'; end if;
  v_checks := fm1_transition_checks(c, t.kind);
  if jsonb_array_length(v_checks->'blocking') > 0 then raise exception 'The move is blocked: %', (select string_agg(x, ', ') from jsonb_array_elements_text(v_checks->'blocking') x) using errcode = '23514'; end if;
  -- QA3: the documentation requirement is judged on the CURRENT evidence, under this lock. A new blocking item stopped above. If the documents still need a person's confirmation (state unchecked), that confirmation
  -- must exist AND cover what the gate shows now (same counts and the same unchecked files as the snapshot taken when the person confirmed); a clear-then-unchecked change, or evidence that moved, is refused with a
  -- plain sentence and the move dialog confirms again (fm1_transition_confirm records a fresh snapshot). A gate that is now clear needs nothing more.
  if t.kind = 'to_completed' and c.project_id is not null and v_checks->>'documents' = 'unchecked' then
    v_gate := fm2_completion_gate(c.project_id); v_snapdoc := t.confirmation->'documents_snapshot';
    if coalesce(t.confirmation->>'documents', 'false') <> 'true' or v_snapdoc is null or jsonb_typeof(v_snapdoc) <> 'object'
       or (select jsonb_object_agg(k, v_snapdoc->k) from unnest(v_keys) k) is distinct from (select jsonb_object_agg(k, v_gate->k) from unnest(v_keys) k)
           or v_snapdoc->>'evidence_fp' is distinct from fm2_gate_evidence_fp(c.project_id) then
      raise exception 'The documentation check changed after this move was confirmed, so it needs re-confirmation' using errcode = '23514';
    end if;
  end if;
  if p_perm_fp_before is null or p_perm_fp_before !~ '^[0-9a-f]{64}$' then raise exception 'The permissions could not be read, so the move is refused' using errcode = '23514'; end if;
  -- Projects in Progress: the approved branch folder itself (recorded by the server before this call, so it may not have existed when the move was planned). Completed Projects and Enquiries: the year folder
  -- inside the approved branch, which the server proves from the cloud (parent chain included) and passes here.
  v_parent := case when t.to_branch_kind = 'in_progress' then coalesce(t.to_parent_item_id, (select b.item_id from fm1_branches b where b.company_id = c.company_id and b.kind = 'in_progress'))
                   else coalesce(p_to_parent_item, t.to_parent_item_id) end;
  if v_parent is null or length(btrim(v_parent)) = 0 or length(v_parent) > 200 then raise exception 'The destination folder is not prepared' using errcode = '23514'; end if;
  if t.to_branch_kind = 'in_progress' and p_to_parent_item is not null and p_to_parent_item is distinct from v_parent then raise exception 'That is not the approved destination' using errcode = '23514'; end if;
  -- QA2: ADEQUATE, CURRENT access evidence for the exact source, destination and affected folders, re-checked here under the container lock (an earlier plan or confirmation proves nothing)
  v_roles := fm1_access_roles(c, v_parent, true);
  v_gaps := fm1_access_gaps(c, v_roles, null, null);
  if jsonb_array_length(v_gaps) > 0 then raise exception 'Current access to the folders could not be established, so the move is refused (%)', fm1_gap_text(v_gaps) using errcode = '23514'; end if;
  v_snap := fm1_access_snapshot(c, v_roles);
  update fm1_transitions set state = 'moving', state_at = now(), attempts = attempts + 1, to_parent_item_id = v_parent, perm_fp_before = p_perm_fp_before, access_before = v_snap, last_error_kind = null,
         preflight = preflight || jsonb_build_array(jsonb_build_object('check', 'begin', 'result', 'moving', 'at', now())) where id = t.id returning * into t;
  update fm1_job_containers set state = 'moving', updated_at = now() where id = c.id;
  perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_begun', p_actor, jsonb_build_object('parent', t.from_parent_item_id, 'path', t.from_path), jsonb_build_object('parent', v_parent, 'path', t.to_path_intended), null);
  return jsonb_build_object('id', t.id, 'state', 'moving', 'item_id', c.item_id, 'from_parent_item_id', t.from_parent_item_id, 'from_name', t.from_name, 'to_parent_item_id', v_parent, 'to_name', t.to_name, 'attempts', t.attempts, 'resumed', false, 'took_ownership', true);
end;
$$;

-- p_observed: {item_id, parent_item_id, name, chain_ok, perm_readable, perm_fp_after}. A mismatch is recorded as needs_review (never raised away) so the evidence commits.
create or replace function fm1_transition_finish(p_actor uuid, p_transition uuid, p_observed jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare t fm1_transitions; c fm1_job_containers; v_reason text; v_fp text; v_roles jsonb; v_gaps jsonb;
begin
  perform file_act_as(p_actor);
  select * into t from fm1_transitions where id = p_transition for update;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into c from fm1_job_containers where id = t.container_id for update;
  if not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm1_require_pilot(c);
  if t.state = 'moved_verified' then return jsonb_build_object('state', 'moved_verified', 'transition_id', t.id, 'container_id', c.id, 'path', c.recorded_path, 'location', c.location, 'generation', c.generation, 'replay', true); end if;
  if t.state <> 'moving' then raise exception 'This move is not in progress' using errcode = '23514'; end if;
  if p_observed is null or jsonb_typeof(p_observed) <> 'object' then raise exception 'The result of the move must be observed' using errcode = '22023'; end if;
  v_fp := p_observed->>'perm_fp_after';
  v_reason := case
    when p_observed->>'item_id' is distinct from c.item_id then 'displaced'
    when p_observed->>'parent_item_id' is distinct from t.to_parent_item_id then 'displaced'
    when p_observed->>'name' is distinct from t.to_name then 'renamed'
    when coalesce(p_observed->'chain_ok', 'false'::jsonb) is distinct from 'true'::jsonb then 'displaced'
    when coalesce(p_observed->'perm_readable', 'false'::jsonb) is distinct from 'true'::jsonb or v_fp is null or v_fp !~ '^[0-9a-f]{64}$' then 'permissions'
    when t.perm_fp_before is distinct from v_fp then 'permissions' end;
  -- QA2: the access picture is re-read AFTER the move (evidence captured since the move began): the audience of the job folder and its children must still be the approved one and unchanged; anything else, or
  -- anything that could not be read completely, holds the move for review. Nothing is granted or repaired here.
  v_roles := fm1_access_roles(c, t.to_parent_item_id, false);
  v_gaps := fm1_access_gaps(c, v_roles, t.state_at, t.access_before);
  if v_reason is null and jsonb_array_length(v_gaps) > 0 then v_reason := 'permissions'; end if;
  if jsonb_array_length(v_gaps) > 0 then p_observed := p_observed || jsonb_build_object('access_gaps', v_gaps); end if;
  if v_reason is not null then
    update fm1_transitions set access_after = fm1_access_snapshot(c, v_roles) where id = t.id;
    update fm1_transitions set state = 'needs_review', state_at = now(), observed = p_observed, last_error_kind = v_reason, perm_fp_after = case when v_fp ~ '^[0-9a-f]{64}$' then v_fp end where id = t.id;
    update fm1_job_containers set state = 'needs_review', last_error_kind = null, updated_at = now() where id = c.id;
    perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_reconciled', p_actor, null, jsonb_build_object('result', 'needs_review', 'reason', v_reason), null);
    return jsonb_build_object('state', 'needs_review', 'reason', v_reason, 'transition_id', t.id, 'container_id', c.id);
  end if;
  update fm1_transitions set perm_fp_after = v_fp, access_after = fm1_access_snapshot(c, v_roles) where id = t.id;
  return fm1_transition_apply(c, t, p_actor, p_observed);
end;
$$;

-- After a timeout, rate limit or partial success: p_observed = {found, error_kind, item_id, parent_item_id, name, chain_ok, perm_readable, perm_fp_after}.
-- Already at the destination => finish (no second move). Still at the old place => back to confirmed so exactly one more move is allowed. Transient error => stays moving. Anything else => needs_review.
create or replace function fm1_transition_reconcile(p_actor uuid, p_transition uuid, p_observed jsonb, p_owner boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare t fm1_transitions; c fm1_job_containers; v_kind text; v_res jsonb;
begin
  perform file_act_as(p_actor);
  select * into t from fm1_transitions where id = p_transition for update;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into c from fm1_job_containers where id = t.container_id for update;
  if not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm1_require_pilot(c);
  if t.state = 'moved_verified' then return jsonb_build_object('state', 'moved_verified', 'transition_id', t.id, 'container_id', c.id, 'path', c.recorded_path, 'location', c.location, 'generation', c.generation, 'replay', true); end if;
  if t.state not in ('moving', 'confirmed') then raise exception 'This move is not in progress' using errcode = '23514'; end if;
  if p_observed is null or jsonb_typeof(p_observed) <> 'object' then raise exception 'The result of the move must be observed' using errcode = '22023'; end if;
  v_kind := p_observed->>'error_kind';
  if v_kind is not null and coalesce(p_observed->'found', 'false'::jsonb) is distinct from 'true'::jsonb then
    if v_kind in ('timeout', 'throttled', 'unavailable') then
      update fm1_transitions set last_error_kind = v_kind, state_at = now() where id = t.id;
      return jsonb_build_object('state', t.state, 'reason', v_kind, 'guidance', 'retry', 'transition_id', t.id);
    end if;
    v_kind := case when v_kind in ('forbidden', 'not_found') then v_kind else 'unavailable' end;
    update fm1_transitions set state = 'needs_review', state_at = now(), last_error_kind = v_kind, observed = p_observed where id = t.id;
    update fm1_job_containers set state = 'needs_review', updated_at = now() where id = c.id;
    perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_reconciled', p_actor, null, jsonb_build_object('result', 'needs_review', 'reason', v_kind), null);
    return jsonb_build_object('state', 'needs_review', 'reason', v_kind, 'transition_id', t.id);
  end if;
  if coalesce(p_observed->'found', 'false'::jsonb) is distinct from 'true'::jsonb or p_observed->>'item_id' is distinct from c.item_id then
    update fm1_transitions set state = 'needs_review', state_at = now(), last_error_kind = 'not_found', observed = p_observed where id = t.id;
    update fm1_job_containers set state = 'needs_review', updated_at = now() where id = c.id;
    perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_reconciled', p_actor, null, jsonb_build_object('result', 'needs_review', 'reason', 'not_found'), null);
    return jsonb_build_object('state', 'needs_review', 'reason', 'not_found', 'transition_id', t.id);
  end if;
  if p_observed->>'parent_item_id' is not distinct from t.to_parent_item_id and t.to_parent_item_id is not null then
    update fm1_transitions set state = 'moving' where id = t.id and state = 'confirmed';   -- finish expects an in-progress move
    return fm1_transition_finish(p_actor, p_transition, p_observed);
  end if;
  if p_observed->>'parent_item_id' is not distinct from t.from_parent_item_id and p_observed->>'name' is not distinct from t.from_name and t.state = 'confirmed' then
    return jsonb_build_object('state', 'confirmed', 'reason', 'still_at_origin', 'guidance', 'retry_allowed', 'transition_id', t.id);      -- already reconciled back to the old place (or never begun): one guarded move is still allowed, nothing to record again
  end if;
  if p_observed->>'parent_item_id' is not distinct from t.from_parent_item_id and p_observed->>'name' is not distinct from t.from_name and t.state = 'moving' then
    -- QA3: a folder still at its old place proves nothing about an attempt that is OPEN: the caller that took ownership may be sending right now. Only that caller (p_owner, after its own send ended) or anyone once
    -- the attempt has been open for two minutes may put the move back to confirmed. A younger open attempt is left exactly as it is (nothing is resent, nothing is reset).
    if not coalesce(p_owner, false) and t.state_at > now() - interval '2 minutes' then
      return jsonb_build_object('state', 'moving', 'reason', 'attempt_active', 'guidance', 'wait', 'transition_id', t.id);
    end if;
    update fm1_transitions set state = 'confirmed', state_at = now(), observed = p_observed, last_error_kind = null,
           preflight = preflight || jsonb_build_array(jsonb_build_object('check', 'reconcile', 'result', 'still_at_origin', 'at', now())) where id = t.id;
    update fm1_job_containers set state = 'ready', updated_at = now() where id = c.id;
    perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_reconciled', p_actor, null, jsonb_build_object('result', 'still_at_origin'), null);
    return jsonb_build_object('state', 'confirmed', 'reason', 'still_at_origin', 'guidance', 'retry_allowed', 'transition_id', t.id);
  end if;
  v_kind := case when p_observed->>'name' is distinct from t.from_name and p_observed->>'name' is distinct from t.to_name then 'renamed' else 'displaced' end;
  update fm1_transitions set state = 'needs_review', state_at = now(), last_error_kind = v_kind, observed = p_observed where id = t.id;
  update fm1_job_containers set state = 'needs_review', updated_at = now() where id = c.id;
  perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_reconciled', p_actor, null, jsonb_build_object('result', 'needs_review', 'reason', v_kind), null);
  return jsonb_build_object('state', 'needs_review', 'reason', v_kind, 'transition_id', t.id);
end;
$$;

create or replace function fm1_transition_cancel(p_actor uuid, p_transition uuid, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare t fm1_transitions; c fm1_job_containers;
begin
  perform file_act_as(p_actor);
  select * into t from fm1_transitions where id = p_transition for update;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into c from fm1_job_containers where id = t.container_id;
  if not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if t.state = 'cancelled' then return; end if;
  if t.state not in ('planned', 'confirmed') then raise exception 'A move that has started cannot be cancelled; reconcile it instead' using errcode = '23514'; end if;
  update fm1_transitions set state = 'cancelled', state_at = now() where id = t.id;
  perform fm1_audit_write(c.company_id, c.id, t.id, 'transition_cancelled', p_actor, null, null, p_reason);
end;
$$;

-- A founder/manager accepts the REAL state of a container that is needs_review (externally renamed or displaced, or ambiguous at creation), under an approved branch and with a recorded confirmation.
-- p_observed = {item_id, parent_item_id, name, chain_ok, branch_kind, path}; p_confirmation = {reviewed: true, note}. Records the old and the new evidence. Never grants access.
create or replace function fm1_container_reconcile(p_actor uuid, p_container uuid, p_observed jsonb, p_confirmation jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; t fm1_transitions; v_branch fm1_branches; v_path text; v_kind text; s file_integration_settings;
begin
  perform file_act_as(p_actor);
  select * into c from fm1_job_containers where id = p_container for update;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not (crm_is_founder(c.company_id) or (c.project_id is not null and proj_can_manage(c.project_id))) then raise exception 'Only a founder or the project manager can review a job folder' using errcode = '42501'; end if;
  if not fm1_company_on(c.company_id) then raise exception 'Job folders are not switched on for this company' using errcode = '23514'; end if;
  if c.state <> 'needs_review' then raise exception 'This job folder does not need review' using errcode = '23514'; end if;
  if p_confirmation is null or coalesce(p_confirmation->'reviewed', 'false'::jsonb) is distinct from 'true'::jsonb then raise exception 'A person must confirm the review' using errcode = '23514'; end if;
  if p_observed is null or jsonb_typeof(p_observed) <> 'object' or coalesce(p_observed->'chain_ok', 'false'::jsonb) is distinct from 'true'::jsonb then raise exception 'The folder could not be proven to sit under an approved branch' using errcode = '23514'; end if;
  v_kind := p_observed->>'branch_kind'; v_path := p_observed->>'path';
  select * into v_branch from fm1_branches where company_id = c.company_id and kind = v_kind;
  if not found or v_path is null or length(v_path) > 300 or v_path not like fm1_branch_name(v_kind) || '/%' or p_observed->>'item_id' is null or p_observed->>'parent_item_id' is null then
    raise exception 'The folder is not under an approved branch' using errcode = '23514';
  end if;
  select * into s from file_integration_settings where company_id = c.company_id;
  if c.item_id is not null and p_observed->>'item_id' is distinct from c.item_id then raise exception 'That is a different folder from the recorded job folder' using errcode = '23514'; end if;
  if c.item_id is null and (p_observed->>'item_id' in (s.working_root_ref, s.protected_root_ref) or exists (select 1 from file_workspaces w where w.drive_ref = c.drive_ref and w.root_item_id = p_observed->>'item_id')
                                                         or exists (select 1 from fm1_branches b where b.drive_ref = c.drive_ref and b.item_id = p_observed->>'item_id')) then
    raise exception 'That folder cannot be a job folder' using errcode = '23514';
  end if;
  select * into t from fm1_transitions where container_id = c.id and state in ('planned', 'confirmed', 'moving', 'needs_review');
  if found then update fm1_transitions set state = 'cancelled', state_at = now(), observed = p_observed where id = t.id; end if;
  update fm1_job_containers set item_id = coalesce(item_id, p_observed->>'item_id'), recorded_parent_item_id = p_observed->>'parent_item_id', recorded_path = v_path, location = v_kind,
         display_name = coalesce(nullif(regexp_replace(v_path, '^.*/', ''), ''), display_name), state = 'ready', last_error_kind = null, next_attempt_after = null, updated_at = now() where id = c.id;
  if c.sales_workspace_id is not null then update file_workspaces set path_key = v_path || '/Sales' where id = c.sales_workspace_id; end if;
  if c.project_workspace_id is not null then update file_workspaces set path_key = v_path || '/Project' where id = c.project_workspace_id; end if;
  perform fm1_audit_write(c.company_id, c.id, t.id, 'container_reconciled', p_actor, jsonb_build_object('path', c.recorded_path, 'parent', c.recorded_parent_item_id, 'location', c.location),
                          jsonb_build_object('path', v_path, 'parent', p_observed->>'parent_item_id', 'location', v_kind), left(coalesce(p_confirmation->>'note', ''), 300));
  return jsonb_build_object('container_id', c.id, 'state', 'ready', 'path', v_path, 'location', v_kind);
end;
$$;

create or replace function fm1_activation_folder_record(p_actor uuid, p_container uuid, p_item uuid, p_folder_item text, p_name text, p_children jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; a fm1_activation_folders;
begin
  perform file_act_as(p_actor);
  select * into c from fm1_job_containers where id = p_container for update;
  if not found or c.project_id is null or not proj_can_manage(c.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_company_on(c.company_id) then raise exception 'Job folders are not switched on for this company' using errcode = '23514'; end if;
  if c.state <> 'ready' or c.project_workspace_id is null then raise exception 'The job folder is not ready' using errcode = '23514'; end if;
  if not exists (select 1 from proj_dp_items i where i.id = p_item and i.project_id = c.project_id and i.removed_at is null and i.released_at is not null) then
    raise exception 'Only a confirmed activation of this project has folders' using errcode = '23514';
  end if;
  if p_folder_item is null or length(btrim(p_folder_item)) = 0 or length(p_folder_item) > 200 or p_name is null or length(btrim(p_name)) = 0 or length(p_name) > 160 then raise exception 'A folder identity and name are required' using errcode = '22023'; end if;
  if p_children is null or jsonb_typeof(p_children) <> 'array' or jsonb_array_length(p_children) > 40 then raise exception 'Invalid folder list' using errcode = '22023'; end if;
  select * into a from fm1_activation_folders where item_id = p_item for update;
  if found then
    if a.folder_item_id <> p_folder_item then
      update fm1_activation_folders set state = 'needs_review', updated_at = now() where item_id = p_item;
      return jsonb_build_object('item_id', p_item, 'state', 'needs_review', 'reason', 'different_folder');
    end if;
    update fm1_activation_folders set children = (select coalesce(jsonb_agg(distinct e), '[]'::jsonb) from jsonb_array_elements(a.children || p_children) e), updated_at = now() where item_id = p_item returning * into a;
    return jsonb_build_object('item_id', p_item, 'state', a.state, 'folder_item_id', a.folder_item_id, 'children', a.children);
  end if;
  insert into fm1_activation_folders (item_id, container_id, project_id, folder_item_id, name_at_creation, children, created_by) values (p_item, c.id, c.project_id, p_folder_item, p_name, p_children, p_actor) returning * into a;
  perform fm1_audit_write(c.company_id, c.id, null, 'activation_recorded', p_actor, null, jsonb_build_object('item_id', p_item), null);
  return jsonb_build_object('item_id', p_item, 'state', a.state, 'folder_item_id', a.folder_item_id, 'children', a.children);
end;
$$;

-- QA2: TRANSFER EVIDENCE (service_role, verified p_actor). The server calls fm1_transfer_start BEFORE it asks Microsoft for an upload address (task uploads, Sales and project starts alike), fm1_transfer_finish after
-- the file is registered (or its upload proved abandoned and the folder checked), fm1_transfer_cancel when the person cancels. Only metadata is stored: never the address, a token or any bytes.
--  * FM1 off for the company -> {tracked:false, id:null}: nothing is written and the upload proceeds exactly as before.
--  * the same (scope, person, key) again (a lost reply) -> the same transfer with reused:true.
--  * refused while the job folder is being moved (a start cannot slip in beside a move; the container row lock serialises it with fm1_transition_begin, which counts transfers again).
create or replace function fm1_transfer_start(p_actor uuid, p_scope_kind text, p_scope uuid, p_item_kind text, p_item_ref text, p_key text, p_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_company uuid; c fm1_job_containers; a fm1_transfer_attempts; v_exp timestamptz; v_opp uuid; v_id uuid;
begin
  perform file_act_as(p_actor);
  if p_scope_kind is null or p_scope_kind not in ('enquiry', 'project') then raise exception 'Unknown scope' using errcode = '22023'; end if;
  v_company := file_scope_company(p_scope_kind, p_scope);
  if v_company is null or not file_scope_can(p_scope_kind, p_scope, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_company_on(v_company) then return jsonb_build_object('tracked', false, 'id', null, 'reason', 'off'); end if;
  if p_item_kind is null or p_item_kind not in ('sales_request', 'sales_file', 'task_file', 'task_output', 'project_file', 'project_input') then raise exception 'Unknown transfer kind' using errcode = '22023'; end if;
  if p_item_ref is not null and p_item_ref !~ '^[A-Za-z0-9_.:-]{1,64}$' then raise exception 'The transfer reference must be a short plain identifier (never an address)' using errcode = '22023'; end if;
  if p_key is null or p_key !~ '^[A-Za-z0-9_.:-]{1,80}$' then raise exception 'The transfer key must be a short plain identifier' using errcode = '22023'; end if;
  if not file_pilot_enabled(p_scope_kind, p_scope) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
  if p_scope_kind = 'project' then select crm_opportunity_id into v_opp from proj_projects where id = p_scope; end if;
  select * into c from fm1_job_containers where (p_scope_kind = 'enquiry' and opportunity_id = p_scope) or (p_scope_kind = 'project' and (project_id = p_scope or (v_opp is not null and opportunity_id = v_opp))) for update;
  select * into a from fm1_transfer_attempts where scope_kind = p_scope_kind and scope_id = p_scope and actor_id = p_actor and start_key = p_key;
  if found then return jsonb_build_object('tracked', true, 'id', a.id, 'state', a.state, 'expires_at', a.expires_at, 'expiry_known', a.expiry_known, 'reused', true); end if;
  if c.id is not null and (c.state = 'moving' or exists (select 1 from fm1_transitions x where x.container_id = c.id and x.state = 'moving')) then
    raise exception 'This job folder is being moved. Start the upload again when the move has finished' using errcode = '23514';
  end if;
  v_exp := coalesce(p_expires_at, now() + interval '6 hours');
  if v_exp <= now() then raise exception 'The transfer expiry must be in the future' using errcode = '22023'; end if;
  v_exp := least(v_exp, now() + interval '7 days');
  insert into fm1_transfer_attempts (company_id, scope_kind, scope_id, item_kind, item_ref, actor_id, start_key, expires_at, expiry_known) values (v_company, p_scope_kind, p_scope, p_item_kind, p_item_ref, p_actor, p_key, v_exp, p_expires_at is not null)
  on conflict (scope_kind, scope_id, actor_id, start_key) do nothing returning * into a;
  if a.id is null then select * into a from fm1_transfer_attempts where scope_kind = p_scope_kind and scope_id = p_scope and actor_id = p_actor and start_key = p_key; return jsonb_build_object('tracked', true, 'id', a.id, 'state', a.state, 'expires_at', a.expires_at, 'expiry_known', a.expiry_known, 'reused', true); end if;
  perform fm1_audit_write(v_company, c.id, null, 'transfer_started', p_actor, null, jsonb_build_object('scope', p_scope_kind, 'kind', p_item_kind, 'transfer_id', a.id), null);
  return jsonb_build_object('tracked', true, 'id', a.id, 'state', a.state, 'expires_at', a.expires_at, 'expiry_known', a.expiry_known, 'reused', false);
end;
$$;

-- QA3: the SERVER reports the upload session's own expiry once Microsoft has issued the session (the transfer is reserved BEFORE the session exists, with no expiry). p_expires_at null = the session gave none: the transfer stays
-- UNRESOLVED and keeps counting until it is finished or cancelled. The default reservation timer is never read as "the session died". Only the actor who started it (or someone who may manage the record) can report;
-- a closed transfer is never reopened. The upload address itself is never passed or stored. Service role only; idempotent.
create or replace function fm1_transfer_track(p_actor uuid, p_transfer uuid, p_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare a fm1_transfer_attempts;
begin
  perform file_act_as(p_actor);
  select * into a from fm1_transfer_attempts where id = p_transfer for update;
  if not found or not ((a.actor_id = p_actor and file_scope_can(a.scope_kind, a.scope_id, false)) or file_scope_can(a.scope_kind, a.scope_id, true)) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if a.state <> 'started' or p_expires_at is null then return jsonb_build_object('id', a.id, 'state', a.state, 'expires_at', a.expires_at, 'expiry_known', a.expiry_known); end if;
  update fm1_transfer_attempts set expires_at = least(p_expires_at, now() + interval '30 days'), expiry_known = true where id = a.id returning * into a;
  return jsonb_build_object('id', a.id, 'state', a.state, 'expires_at', a.expires_at, 'expiry_known', a.expiry_known);
end;
$$;

create or replace function fm1_transfer_close(p_actor uuid, p_transfer uuid, p_to text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare a fm1_transfer_attempts; c fm1_job_containers; v_opp uuid;
begin
  perform file_act_as(p_actor);
  select * into a from fm1_transfer_attempts where id = p_transfer for update;
  if not found or not (a.actor_id = p_actor and file_scope_can(a.scope_kind, a.scope_id, false)) and not file_scope_can(a.scope_kind, a.scope_id, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if a.state = 'finished' then return jsonb_build_object('id', a.id, 'state', 'finished'); end if;                     -- finished stays finished (a later cancel or a replay changes nothing)
  if a.state = p_to then return jsonb_build_object('id', a.id, 'state', a.state); end if;
  update fm1_transfer_attempts set state = p_to, state_at = now() where id = a.id;
  if a.scope_kind = 'project' then select crm_opportunity_id into v_opp from proj_projects where id = a.scope_id; end if;
  select * into c from fm1_job_containers where (a.scope_kind = 'enquiry' and opportunity_id = a.scope_id) or (a.scope_kind = 'project' and (project_id = a.scope_id or (v_opp is not null and opportunity_id = v_opp)));
  perform fm1_audit_write(a.company_id, c.id, null, case p_to when 'finished' then 'transfer_finished' else 'transfer_cancelled' end, p_actor, jsonb_build_object('state', a.state), jsonb_build_object('state', p_to, 'transfer_id', a.id), p_reason);
  return jsonb_build_object('id', a.id, 'state', p_to);
end;
$$;
create or replace function fm1_transfer_finish(p_actor uuid, p_transfer uuid) returns jsonb language sql security definer set search_path = public, pg_temp
as $$ select fm1_transfer_close(p_actor, p_transfer, 'finished', null); $$;
create or replace function fm1_transfer_cancel(p_actor uuid, p_transfer uuid, p_reason text) returns jsonb language sql security definer set search_path = public, pg_temp
as $$ select fm1_transfer_close(p_actor, p_transfer, 'cancelled', p_reason); $$;

-- QA2: records what the server READ of the effective audience of exact folders (service_role, verified p_actor). p_items: [{role, item_id, complete, inherits, inherits_from, audience_fp}], at most 10.
-- Append-only. A folder that is complete but whose audience differs from the owner-approved one (job folder and children) or from its own previous reading is DRIFT: a ready job folder is then held for review
-- (needs_review, audited) and the evidence is kept. While a move is running the move's own finish decides. Returns {recorded, drift:[{role}], flagged}. Never grants or changes any permission.
create or replace function fm1_access_evidence_record(p_actor uuid, p_container uuid, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; e jsonb; v_role text; v_item text; v_fp text; v_complete boolean; v_inh boolean; v_from text; prev fm1_access_evidence; v_appr text; v_n integer := 0; v_drift jsonb := '[]'::jsonb; v_flag boolean := false;
begin
  perform file_act_as(p_actor);
  select * into c from fm1_job_containers where id = p_container for update;
  if not found or not fm1_actor_can(c, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm1_require_pilot(c);
  if p_items is null or jsonb_typeof(p_items) <> 'array' then raise exception 'Invalid evidence list' using errcode = '22023'; end if;
  if jsonb_array_length(p_items) > 10 then raise exception 'Record at most 10 folders at a time' using errcode = '22023'; end if;
  for e in select * from jsonb_array_elements(p_items) loop
    v_role := e->>'role'; v_item := e->>'item_id'; v_fp := nullif(e->>'audience_fp', ''); v_complete := coalesce((e->>'complete')::boolean, false); v_inh := coalesce((e->>'inherits')::boolean, false); v_from := nullif(e->>'inherits_from', '');
    if v_role is null or v_role not in ('source_parent', 'destination_parent', 'container', 'sales_root', 'project_root') then raise exception 'Unknown folder role' using errcode = '22023'; end if;
    if v_item is null or length(btrim(v_item)) = 0 or length(v_item) > 200 then raise exception 'A folder identity is required' using errcode = '22023'; end if;
    if (v_complete and v_fp is null) or (v_fp is not null and v_fp !~ '^[0-9a-f]{64}$') then raise exception 'A complete reading needs an audience fingerprint (64 hexadecimal characters)' using errcode = '22023'; end if;
    if v_inh and v_from is null then raise exception 'An inheriting folder must name the folder it inherits from' using errcode = '22023'; end if;
    select * into prev from fm1_access_evidence x where x.container_id = c.id and x.scope_role = v_role and x.item_id = v_item order by x.captured_at desc, x.id limit 1;
    insert into fm1_access_evidence (company_id, container_id, scope_role, drive_ref, item_id, complete, inherits, inherits_from, audience_fp, recorded_by)
    values (c.company_id, c.id, v_role, c.drive_ref, v_item, v_complete, v_inh, v_from, case when v_complete then v_fp end, p_actor);
    v_n := v_n + 1;
    if v_complete then
      select a.audience_fp into v_appr from fm1_boundary_audiences a where a.company_id = c.company_id and a.scope_role = v_role;
      if (v_appr is not null and v_appr <> v_fp) or (prev.id is not null and prev.complete and (prev.audience_fp is distinct from v_fp or prev.inherits is distinct from v_inh)) then
        v_drift := v_drift || jsonb_build_object('role', v_role);
        if v_role in ('container', 'sales_root', 'project_root') and c.state = 'ready' then v_flag := true; end if;
      end if;
    end if;
  end loop;
  perform fm1_audit_write(c.company_id, c.id, null, 'access_evidence_recorded', p_actor, null, jsonb_build_object('folders', v_n, 'drift', v_drift), null);
  if v_flag then
    update fm1_job_containers set state = 'needs_review', updated_at = now() where id = c.id;
    perform fm1_audit_write(c.company_id, c.id, null, 'container_flagged', p_actor, jsonb_build_object('state', 'ready'), jsonb_build_object('state', 'needs_review', 'reason', 'permissions'), null);
  end if;
  return jsonb_build_object('recorded', v_n, 'drift', v_drift, 'flagged', v_flag);
end;
$$;

-- =====================================================================================================================================================================
-- 4. FM1 FUNCTIONS: USER (authenticated, the person's own session)
-- =====================================================================================================================================================================
create or replace function fm1_flags() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_on boolean := false; v_moves boolean := false; v_bound boolean := false; r record;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  for r in select s.company_id from fm1_settings s where s.fm1_enabled and (crm_has_access(s.company_id) or proj_has_access(s.company_id)) and file_integration_enabled(s.company_id)
                and exists (select 1 from file_pilot_participants p where p.company_id = s.company_id and p.user_id = auth.uid() and p.removed_at is null) loop
    v_on := true; v_moves := v_moves or fm1_moves_on(r.company_id); v_bound := v_bound or fm1_boundary_valid(r.company_id);
  end loop;
  return jsonb_build_object('fm1', v_on, 'moves', v_moves, 'boundary_valid', v_bound);
end;
$$;

create or replace function fm1_container_view(p_kind text, p_scope uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; v_opp uuid; t fm1_transitions; v_risks jsonb := '[]'::jsonb; v_win boolean; v_open integer; v_dest text; v_sales boolean; v_proj boolean; v_checks jsonb; v_kind text; v_trans jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if p_kind = 'enquiry' then
    if not crm_handover_can_read(p_scope) then raise exception 'Not allowed' using errcode = '42501'; end if;
    select * into c from fm1_job_containers where opportunity_id = p_scope;
  elsif p_kind = 'project' then
    if not proj_can_view_details(p_scope) then raise exception 'Not allowed' using errcode = '42501'; end if;
    select crm_opportunity_id into v_opp from proj_projects where id = p_scope;
    select * into c from fm1_job_containers where project_id = p_scope or (v_opp is not null and opportunity_id = v_opp);
  else raise exception 'Unknown scope' using errcode = '22023'; end if;
  if not found then return null; end if;
  if not (fm1_company_on(c.company_id) and coalesce(file_pilot_enabled(p_kind, p_scope), false)) then return null; end if;     -- QA2: no path or folder fact outside the pilot boundary
  v_sales := crm_handover_can_read(c.opportunity_id); v_proj := c.project_id is not null and proj_can_view_details(c.project_id);
  v_win := exists (select 1 from crm_closures x where x.opportunity_id = c.opportunity_id and x.outcome = 'won' and x.reopened_at is null);
  v_open := fm1_open_work_total(c);
  v_kind := case when c.location = 'enquiries' and v_win then 'to_in_progress' when c.location = 'in_progress' and exists (select 1 from proj_projects pp where pp.id = c.project_id and pp.status = 'completed') then 'to_completed'
                 when c.location = 'completed' and exists (select 1 from proj_projects pp where pp.id = c.project_id and pp.status <> 'completed') then 'return_to_in_progress' end;
  if v_kind is not null then v_checks := fm1_transition_checks(c, v_kind); end if;
  if c.location = 'enquiries' and not v_win then v_risks := v_risks || jsonb_build_object('code', 'win_not_confirmed', 'text', 'The win has not been confirmed yet'); end if;
  if v_kind = 'to_in_progress' and c.project_id is null then v_risks := v_risks || jsonb_build_object('code', 'project_not_accepted', 'text', 'The project manager has not accepted the handover yet'); end if;
  if v_open > 0 then v_risks := v_risks || jsonb_build_object('code', 'open_file_work', 'text', 'Uploads, copies or submissions are still being completed'); end if;
  if v_checks is not null and (v_checks->>'documents') = 'blocked' then v_risks := v_risks || jsonb_build_object('code', 'documents_unresolved', 'text', 'Required documents are still open'); end if;
  if not fm1_boundary_valid(c.company_id) then v_risks := v_risks || jsonb_build_object('code', 'boundary_not_attested', 'text', 'Direct folder access has not been confirmed for this site'); end if;
  if not fm1_moves_on(c.company_id) then v_risks := v_risks || jsonb_build_object('code', 'moves_off', 'text', 'Moving job folders is not switched on'); end if;
  select * into t from fm1_transitions where container_id = c.id and state in ('planned', 'confirmed', 'moving', 'needs_review');
  if found then
    v_trans := jsonb_build_object('id', t.id, 'kind', t.kind, 'state', t.state, 'attempts', t.attempts, 'last_error_kind', t.last_error_kind, 'from_path', t.from_path, 'to_path_intended', t.to_path_intended,
                                  'preflight', t.preflight, 'confirmed', t.confirmation is not null);
  end if;
  return jsonb_build_object('id', c.id, 'state', c.state, 'location', c.location, 'generation', c.generation, 'item_id_present', c.item_id is not null, 'path', c.recorded_path,
    'intended_path', c.intended_path, 'win_confirmed', v_win, 'project_id', c.project_id, 'attempts', c.attempts, 'next_attempt_after', c.next_attempt_after, 'last_error_kind', c.last_error_kind,
    'sales_workspace_id', case when v_sales then c.sales_workspace_id end, 'project_workspace_id', case when v_proj then c.project_workspace_id end,
    'boundary_valid', fm1_boundary_valid(c.company_id), 'moves_enabled', fm1_moves_on(c.company_id), 'fm1_enabled', fm1_company_on(c.company_id), 'planned_kind', v_kind,
    'destination', case v_kind when 'to_in_progress' then fm1_branch_name('in_progress') when 'to_completed' then fm1_branch_name('completed') when 'return_to_in_progress' then fm1_branch_name('in_progress') end,
    'can_plan', fm1_actor_can(c, true), 'open_transition', v_trans, 'risks', v_risks);
end;
$$;

-- 'legacy' for a workspace that is not a job folder's child; otherwise the container's state. The caller must be allowed to read the workspace's record.
create or replace function fm1_container_state(p_workspace uuid) returns text language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare w file_workspaces; c fm1_job_containers;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into w from file_workspaces where id = p_workspace;
  if not found or not file_scope_can(w.scope_kind, w.scope_id, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into c from fm1_job_containers where sales_workspace_id = p_workspace or project_workspace_id = p_workspace;
  if not found or not fm1_pilot_ok(c) then return 'legacy'; end if;
  return case c.state when 'ready' then 'ready' when 'moving' then 'moving' else 'needs_review' end;
end;
$$;

-- Container by id for the move actions (same document as the scope view, plus the opportunity and, only for a person who may confirm, the opaque Microsoft ids).
create or replace function fm1_container_get(p_container uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; v jsonb; v_confirm boolean;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into c from fm1_job_containers where id = p_container;
  if not found or not fm1_actor_can(c, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if crm_handover_can_read(c.opportunity_id) and coalesce(file_pilot_enabled('enquiry', c.opportunity_id), false) then v := fm1_container_view('enquiry', c.opportunity_id);
  elsif c.project_id is not null and proj_can_view_details(c.project_id) then v := fm1_container_view('project', c.project_id); end if;
  if v is null then return null; end if;
  v_confirm := crm_is_founder(c.company_id) or (c.project_id is not null and proj_can_manage(c.project_id));
  return v || jsonb_build_object('opportunity_id', c.opportunity_id, 'item_id', case when v_confirm then c.item_id end, 'parent_item_id', case when v_confirm then c.recorded_parent_item_id end);
end;
$$;

-- One transition by id for the move actions. Microsoft ids are returned only to a person who may act on the container.
-- The plain sentence for a blocking or warning code of fm1_transition_checks (the same wording the folder view uses). Internal helper: no grant.
create or replace function fm1_risk_text(p_code text) returns text language sql immutable
as $$
  select case p_code
    when 'wrong_location' then 'The job folder is not where this move starts from'
    when 'win_not_confirmed' then 'The win has not been confirmed yet'
    when 'project_not_accepted' then 'The project manager has not accepted the handover yet'
    when 'open_file_work' then 'Uploads, copies or submissions are still being completed'
    when 'project_not_completed' then 'The project has not been completed in Projects yet'
    when 'project_still_completed' then 'The project is still completed: reopen it first'
    when 'project_exists' then 'A project already exists for this enquiry'
    when 'win_confirmed' then 'The win is confirmed, so the job folder does not go back to Enquiries'
    when 'documents_unresolved' then 'Required documents are still open'
    when 'transfer_expired' then 'An upload was started and never finished or cancelled (its time ran out). Check the folder, then finish or cancel it'
    else replace(p_code, '_', ' ') end;
$$;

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
    'to_parent_item_id', case when v_act then t.to_parent_item_id end, 'to_name', t.to_name, 'to_path_intended', t.to_path_intended, 'to_branch_kind', t.to_branch_kind, 'to_year', t.to_year,
    'requires', v_need, 'confirmed', t.confirmation is not null, 'perm_fp_before', case when v_act then t.perm_fp_before end, 'risks', v_risks,
    'container_item_id', case when v_act then c.item_id end, 'container_parent_item_id', case when v_act then c.recorded_parent_item_id end,
    'sales_item_id', case when v_act then v_sales end, 'project_item_id', case when v_act then v_proj end);
end;
$$;

-- A READY container that a server read found renamed, displaced or missing is held for review. Never heals anything by itself.
create or replace function fm1_container_flag(p_actor uuid, p_container uuid, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers;
begin
  perform file_act_as(p_actor);
  select * into c from fm1_job_containers where id = p_container for update;
  if not found or not fm1_actor_can(c, true) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_company_on(c.company_id) then raise exception 'Job folders are not switched on for this company' using errcode = '23514'; end if;
  if p_reason is null or p_reason not in ('renamed', 'displaced', 'missing', 'permissions') then raise exception 'Unknown reason' using errcode = '22023'; end if;
  if c.state <> 'ready' then return; end if;
  update fm1_job_containers set state = 'needs_review', updated_at = now() where id = c.id;
  perform fm1_audit_write(c.company_id, c.id, null, 'container_flagged', p_actor, jsonb_build_object('state', 'ready'), jsonb_build_object('state', 'needs_review', 'reason', p_reason), null);
end;
$$;

create or replace function fm1_open_file_work(p_container uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers;
begin
  select * into c from fm1_job_containers where id = p_container;
  if not found or auth.uid() is null or not fm1_actor_can(c, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_pilot_ok(c) then return null; end if;
  return fm1_open_work(c) || jsonb_build_object('total', fm1_open_work_total(c));
end;
$$;

create or replace function fm1_activation_folders_list(p_container uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers;
begin
  select * into c from fm1_job_containers where id = p_container;
  if not found or auth.uid() is null or c.project_id is null or not proj_can_view_details(c.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm1_pilot_ok(c) then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('item_id', a.item_id, 'folder_item_id', a.folder_item_id, 'name', a.name_at_creation, 'state', a.state, 'children', a.children) order by a.created_at)
                     from fm1_activation_folders a where a.container_id = c.id), '[]'::jsonb);
end;
$$;

-- QA2: may a DIRECT folder shortcut be returned for this job right now? Needs the owner's attestation, a ready job folder, and current complete approved evidence for the job folder and for the folder being opened
-- (p_kind: 'container' | 'enquiry' = the Sales child | 'project' = the project child). The server records the evidence first (fm1_access_evidence_record), asks this, and returns a direct address only when
-- allowed; the authorised in-app route is always available. null outside the pilot boundary. Never grants anything.
create or replace function fm1_direct_open_check(p_container uuid, p_kind text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; v_roles jsonb; v_gaps jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into c from fm1_job_containers where id = p_container;
  if not found or not fm1_actor_can(c, false) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('container', 'enquiry', 'project') then raise exception 'Unknown folder' using errcode = '22023'; end if;
  if not fm1_pilot_ok(c) then return null; end if;
  if not fm1_boundary_valid(c.company_id) then v_gaps := v_gaps || jsonb_build_object('role', 'boundary', 'code', 'statement_missing'); end if;
  if c.state <> 'ready' or c.item_id is null then v_gaps := v_gaps || jsonb_build_object('role', 'container', 'code', 'not_ready'); end if;
  v_roles := jsonb_build_object('container', c.item_id);
  if p_kind = 'enquiry' then v_roles := v_roles || coalesce(jsonb_build_object('sales_root', (select w.root_item_id from file_workspaces w where w.id = c.sales_workspace_id)), '{}'::jsonb);
  elsif p_kind = 'project' then v_roles := v_roles || coalesce(jsonb_build_object('project_root', (select w.root_item_id from file_workspaces w where w.id = c.project_workspace_id)), '{}'::jsonb); end if;
  if c.item_id is not null then v_gaps := v_gaps || fm1_access_gaps(c, jsonb_strip_nulls(v_roles), null, null); end if;
  return jsonb_build_object('allowed', jsonb_array_length(v_gaps) = 0, 'gaps', v_gaps);
end;
$$;

-- OWNER-ONLY (run from the owner packs as the database owner; no application role holds EXECUTE)
create or replace function fm1_settings_set(p_company uuid, p_fm1 boolean, p_moves boolean) returns void language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if p_fm1 is null or p_moves is null or (p_moves and not p_fm1) then raise exception 'Moves need job folders to be on' using errcode = '22023'; end if;
  insert into fm1_settings (company_id, fm1_enabled, moves_enabled) values (p_company, p_fm1, p_moves)
  on conflict (company_id) do update set fm1_enabled = excluded.fm1_enabled, moves_enabled = excluded.moves_enabled, updated_at = now();
  perform fm1_audit_write(p_company, null, null, 'settings_changed', null, null, jsonb_build_object('fm1', p_fm1, 'moves', p_moves), null);
end;
$$;
create or replace function fm1_boundary_attest(p_company uuid, p_by text, p_note text) returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare s file_integration_settings;
begin
  select * into s from file_integration_settings where company_id = p_company;
  if not found or s.tenant_ref is null or s.site_ref is null or s.library_ref is null or s.working_root_ref is null then raise exception 'The Microsoft site, library and working root must be approved first' using errcode = '23514'; end if;
  if p_by is null or length(btrim(p_by)) = 0 then raise exception 'Name the person attesting' using errcode = '22023'; end if;
  insert into fm1_settings (company_id) values (p_company) on conflict (company_id) do nothing;
  update fm1_settings set boundary_attested_by = left(btrim(p_by), 120), boundary_attested_at = now(), boundary_tenant = s.tenant_ref, boundary_site = s.site_ref, boundary_library = s.library_ref,
         boundary_working_root = s.working_root_ref, boundary_note = left(p_note, 300), updated_at = now() where company_id = p_company;
  perform fm1_audit_write(p_company, null, null, 'boundary_attested', null, null, jsonb_build_object('by', left(btrim(p_by), 120)), null);
end;
$$;
create or replace function fm1_boundary_clear(p_company uuid) returns void language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update fm1_settings set boundary_attested_by = null, boundary_attested_at = null, boundary_tenant = null, boundary_site = null, boundary_library = null, boundary_working_root = null, boundary_note = null, updated_at = now() where company_id = p_company;
  perform fm1_audit_write(p_company, null, null, 'boundary_cleared', null, null, null, null);
end;
$$;
create or replace function fm1_boundary_audience_set(p_company uuid, p_role text, p_fp text, p_note text) returns void language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if p_role is null or p_role not in ('container', 'sales_root', 'project_root') then raise exception 'Unknown folder role' using errcode = '22023'; end if;
  if p_fp is null or p_fp !~ '^[0-9a-f]{64}$' then raise exception 'The approved audience needs a fingerprint (64 hexadecimal characters)' using errcode = '22023'; end if;
  insert into fm1_boundary_audiences (company_id, scope_role, audience_fp, note) values (p_company, p_role, p_fp, left(p_note, 300))
  on conflict (company_id, scope_role) do update set audience_fp = excluded.audience_fp, note = excluded.note, set_at = now();
  perform fm1_audit_write(p_company, null, null, 'boundary_audience_set', null, null, jsonb_build_object('role', p_role), null);
end;
$$;
create or replace function fm2_settings_set(p_company uuid, p_fm2 boolean) returns void language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if p_fm2 is null then raise exception 'Invalid setting' using errcode = '22023'; end if;
  insert into fm2_settings (company_id, fm2_enabled) values (p_company, p_fm2) on conflict (company_id) do update set fm2_enabled = excluded.fm2_enabled, updated_at = now();
  perform fm1_audit_write(p_company, null, null, 'settings_changed', null, null, jsonb_build_object('fm2', p_fm2), null);
end;
$$;

-- =====================================================================================================================================================================
-- 5. FM2 INTERNAL HELPERS (no grant to anyone)
-- =====================================================================================================================================================================
create or replace function fm2_can_manage(p_kind text, p_scope uuid) returns boolean language sql stable security definer set search_path = public
as $$ select case p_kind when 'enquiry' then crm_handover_can_act(p_scope) when 'project' then proj_can_manage(p_scope) else false end; $$;
create or replace function fm2_can_read(p_kind text, p_scope uuid) returns boolean language sql stable security definer set search_path = public
as $$ select case p_kind when 'enquiry' then crm_handover_can_read(p_scope) when 'project' then proj_can_view_details(p_scope) else false end; $$;

-- QA2: the point-of-use rule for every FM2 read and write: the company switch AND the person's own effective access to the record AND the pilot boundary (listed person, listed record, company integration
-- switch). A failed or empty answer is never "on". fm2_require_scope raises with the plain sentence; fm2_scope_on answers true/false for lists.
create or replace function fm2_scope_on(p_company uuid, p_kind text, p_scope uuid) returns boolean language sql stable security definer set search_path = public
as $$ select p_company is not null and fm2_company_on(p_company) and fm2_can_read(p_kind, p_scope) and coalesce(file_pilot_enabled(p_kind, p_scope), false); $$;
create or replace function fm2_require_scope(p_company uuid, p_kind text, p_scope uuid) returns void language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if not fm2_company_on(p_company) then raise exception 'File accountability is not switched on for this company' using errcode = '23514'; end if;
  if not coalesce(file_pilot_enabled(p_kind, p_scope), false) then raise exception 'The Microsoft file integration is switched off for this person or this record' using errcode = '23514'; end if;
end;
$$;

-- The route to the permitted folder for an item, from ids only (no path, no Microsoft call): the job container and the child workspace of the item's own scope, for a person inside the pilot boundary who may read that scope.
create or replace function fm2_item_folder(i fm2_items) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; v_opp uuid;
begin
  if not fm1_company_on(i.company_id) or not fm2_can_read(i.scope_kind, i.scope_id) or not coalesce(file_pilot_enabled(i.scope_kind, i.scope_id), false) then return null; end if;
  if i.scope_kind = 'project' then select crm_opportunity_id into v_opp from proj_projects where id = i.scope_id; end if;
  select * into c from fm1_job_containers where (i.scope_kind = 'enquiry' and opportunity_id = i.scope_id) or (i.scope_kind = 'project' and (project_id = i.scope_id or (v_opp is not null and opportunity_id = v_opp)));
  if not found then return null; end if;
  if (case i.scope_kind when 'enquiry' then c.sales_workspace_id else c.project_workspace_id end) is null then return null; end if;
  return jsonb_build_object('container_id', c.id, 'workspace_id', case i.scope_kind when 'enquiry' then c.sales_workspace_id else c.project_workspace_id end, 'state', case c.state when 'ready' then 'ready' when 'moving' then 'moving' else 'needs_review' end);
end;
$$;

-- Is this person a valid owner / actor RIGHT NOW? (active profile and a live grant; for a project also an active member of that project.)
create or replace function fm2_user_eligible(p_kind text, p_scope uuid, p_user uuid) returns boolean language sql stable security definer set search_path = public
as $$
  select p_user is not null and case p_kind
    when 'enquiry' then exists (select 1 from crm_opportunities o join crm_company_grants g on g.company_id = o.company_id and g.user_id = p_user and g.revoked_at is null
                                  join profiles pr on pr.id = p_user and pr.is_active where o.id = p_scope)
    when 'project' then exists (select 1 from proj_projects pj where pj.id = p_scope and proj_user_eligible(pj.company_id, p_user, pj.id)
                                  and exists (select 1 from proj_project_members m where m.project_id = pj.id and m.user_id = p_user and m.removed_at is null))
    else false end;
$$;

-- A project file an item may point at: same project, not removed, not a restricted file unless the viewer manages the project. A cloud file is fine (its row guard already ties it to this project's workspace).
create or replace function fm2_project_file_ok(p_file uuid, p_project uuid) returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from proj_files f where f.id = p_file and f.project_id = p_project and f.deleted_at is null
                   and ((not f.restricted and proj_can_view_details(f.project_id)) or (f.restricted and proj_can_manage(f.project_id))));
$$;

-- (An earlier local draft of this unpublished row had these signatures; dropping them keeps a re-run on a rehearsal database clean. Nothing hosted ever had them.)
drop function if exists fm2_file_health(text, uuid, uuid);
drop function if exists fm2_item_json(fm2_items, date);

-- Observed health of the file an item points at, from the LAST OBSERVATION only (never a cloud call). health: current | changed | missing | unknown | not_cloud | denied | failed_read (null = no file).
-- QA2: an ABSENT observation (no reference row, or no observed revision) is `unknown` (unchecked), never `missing`; `missing` needs a recorded missing / moved-out observation. A last explicit check that was denied
-- or could not read (fm2_file_checks), newer than the last observation, is shown as `denied` / `failed_read`; a newer successful observation supersedes it.
create or replace function fm2_file_health(p_kind text, p_file uuid, p_scope uuid, p_item uuid default null) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_kind text; v_ws uuid; v_item text; v_rev text; v_created timestamptz; r file_item_refs; v_cloud boolean; v_h text; v_at timestamptz; c crm_file_cloud_items; k fm2_file_checks;
begin
  if p_file is null then return jsonb_build_object('health', null, 'observed_at', null); end if;
  if p_kind = 'enquiry' then
    select f.kind, f.cloud_workspace_id, f.cloud_item_id, f.cloud_revision, f.created_at into v_kind, v_ws, v_item, v_rev, v_created from crm_files f where f.id = p_file and f.opportunity_id = p_scope and f.deleted_at is null;
  else
    select f.kind, f.cloud_workspace_id, f.cloud_item_id, f.cloud_revision, f.created_at into v_kind, v_ws, v_item, v_rev, v_created from proj_files f where f.id = p_file and f.project_id = p_scope and f.deleted_at is null;
  end if;
  if v_kind is null then return jsonb_build_object('health', 'missing', 'observed_at', null); end if;
  v_cloud := coalesce(file_cloud_enabled(p_kind, p_scope), false);
  if v_kind = 'cloud' then
    select * into r from file_item_refs x where x.workspace_id = v_ws and x.drive_item_id = v_item;
    v_h := case when not v_cloud or r.id is null then 'unknown' when r.state in ('missing', 'moved_out') then 'missing' when r.observed_version is null then 'unknown' when r.state <> 'matched' then 'unknown'
                when r.observed_version = v_rev then 'current' when r.observed_at < v_created then 'unknown' else 'changed' end;
    v_at := case when v_cloud then r.observed_at end;
  elsif p_kind = 'enquiry' and exists (select 1 from crm_file_cloud_items ci where ci.file_id = p_file) then
    select * into c from crm_file_cloud_items ci where ci.file_id = p_file;
    select * into r from file_item_refs x where x.workspace_id = c.workspace_id and x.drive_item_id = c.drive_item_id;
    v_h := case when not v_cloud or r.id is null then 'unknown' when r.state in ('missing', 'moved_out') then 'missing' when r.observed_version is null or r.state <> 'matched' then 'unknown'
                when r.observed_version is distinct from c.version_id then 'changed' else 'current' end;
    v_at := case when v_cloud then r.observed_at end;
  else
    v_h := 'not_cloud';
  end if;
  -- QA3: a failed or refused check speaks only for what it could not see: an item whose last observation says it is MISSING or CHANGED keeps that evidence (a failed read never turns a known problem into "could not be checked").
  if p_item is not null and v_h in ('unknown', 'current', 'denied', 'failed_read') then
    select * into k from fm2_file_checks x where x.item_id = p_item;
    if found and (v_at is null or k.checked_at >= v_at) then v_h := k.result; v_at := k.checked_at; end if;
  end if;
  return jsonb_build_object('health', v_h, 'observed_at', v_at);
end;
$$;

-- The calendar day of a company: the zone Sales already keeps per company (crm_company_settings.follow_up_time_zone, defaulted from the company's country: AE Dubai, SA Riyadh, PL Warsaw, anything else Dubai), never a
-- fixed Dubai day. p_at is explicit so the boundary can be proved at any instant; callers pass now().
create or replace function fm2_company_zone(p_company uuid) returns text language sql stable security definer set search_path = public
as $$
  select case when crm_valid_time_zone(z.name) then z.name else 'Asia/Dubai' end
    from (select coalesce((select s.follow_up_time_zone from crm_company_settings s where s.company_id = p_company), crm_default_time_zone((select c.country_code from companies c where c.id = p_company)), 'Asia/Dubai') as name) z;
$$;
create or replace function fm2_local_day(p_company uuid, p_at timestamptz) returns date language sql stable security definer set search_path = public
as $$ select (p_at at time zone fm2_company_zone(p_company))::date; $$;

-- What approving an exception does, in plain words, shown BEFORE the decision (carried on the item as exc_effect and available from fm2_exception_explain).
create or replace function fm2_exception_effect(p_kind text, p_due date default null) returns text language sql immutable
as $$
  select case p_kind
    when 'missing_accepted' then 'Approving this records that the file is accepted as missing. The item stays Missing and still blocks completion until the file is received or the item is marked not applicable. It is not a waiver: the owner policy on accepting missing documents is still pending.'
    when 'not_applicable' then 'Approving this marks the item not applicable, with the reason given. It then no longer counts toward completion.'
    when 'deadline_extended' then 'Approving this moves the due date' || case when p_due is not null then ' to ' || to_char(p_due, 'DD Mon YYYY') else '' end || '. The item still has to be received.' end;
$$;
create or replace function fm2_exception_explain(p_kind text) returns text language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if p_kind is null or p_kind not in ('not_applicable', 'missing_accepted', 'deadline_extended') then raise exception 'That kind of exception is not supported' using errcode = '22023'; end if;
  return fm2_exception_effect(p_kind);
end;
$$;

create or replace function fm2_effective_owner(i fm2_items) returns uuid language sql stable security definer set search_path = public
as $$
  select coalesce(i.owner_id, case i.source_kind when 'crm_request' then (select r.owner_id from crm_file_requests r where r.id = i.source_id)
                                                 when 'trk_input' then (select n.follow_up_owner_id from proj_trk_inputs n where n.id = i.source_id) end);
$$;

-- The one derivation of an item for the signed-in viewer: effective owner, due, status, observed file health (separate), exceptions at read time with the company-local date, and the controls the viewer may use.
-- QA3: `activation` names the delivery-plan item of a project requirement (key, zone, title) so two requirements with the same label can be told apart on the one page load; only a person who may read the project's details gets it (the same rule as the delivery plan's own read policy).
create or replace function fm2_item_json(i fm2_items, p_at timestamptz) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare r crm_file_requests; n proj_trk_inputs; m proj_milestones; v_uid uuid := auth.uid(); v_owner uuid; v_due date; v_due_src text; v_next text; v_status text; v_file uuid; v_received boolean := false; v_awaiting boolean := false;
        v_na boolean := false; v_hh jsonb; v_health text; v_exc text[] := '{}'; v_manage boolean; v_read_file boolean := true; v_owner_ok boolean; v_ms_bad boolean := false; v_unres boolean; v_allowed text[] := '{}';
        v_is_owner boolean; v_decider boolean; v_open boolean; v_na_reason text; p_today date;
begin
  p_today := fm2_local_day(i.company_id, p_at);
  v_manage := fm2_can_manage(i.scope_kind, i.scope_id);
  if i.source_kind = 'crm_request' then
    select * into r from crm_file_requests where id = i.source_id;
    if found then v_owner := r.owner_id; v_file := r.file_id; v_received := r.state = 'received' and r.file_id is not null; v_awaiting := r.state in ('awaiting_client', 'needs_revision'); v_na := r.state = 'not_needed'; v_next := r.next_action; end if;
  elsif i.source_kind = 'trk_input' then
    select * into n from proj_trk_inputs where id = i.source_id and removed_at is null;
    if found then v_owner := n.follow_up_owner_id; v_due := n.deadline; if v_due is not null then v_due_src := 'source'; end if; v_file := n.received_file_id;
                  v_received := n.status in ('received', 'accepted') and n.received_file_id is not null; v_awaiting := n.responsible_kind = 'client' and n.status in ('requested', 'clarification', 'rejected'); v_na := n.status = 'not_needed'; end if;
  end if;
  if i.proj_file_id is not null and exists (select 1 from proj_files f where f.id = i.proj_file_id and f.deleted_at is null) then v_file := i.proj_file_id; v_received := true; end if;
  if i.external and not v_received then v_awaiting := true; end if;
  v_owner := coalesce(i.owner_id, v_owner);
  if i.due_date is not null then v_due := i.due_date; v_due_src := 'own';
  elsif v_due is null and i.due_milestone_id is not null then
    select * into m from proj_milestones where id = i.due_milestone_id and project_id = i.scope_id;
    if found and m.due_date is not null and m.status not in ('cancelled', 'deferred') then v_due := m.due_date + coalesce(i.due_offset_days, 0); v_due_src := 'milestone'; else v_ms_bad := true; end if;
  end if;
  v_next := coalesce(i.next_action, v_next);
  v_status := case when i.outcome = 'not_applicable' or v_na then 'not_applicable' when v_received then 'received' when i.outcome = 'missing_confirmed' then 'missing' when v_awaiting then 'awaiting_client' else 'pending' end;
  if v_file is not null and i.scope_kind = 'project' then v_read_file := fm2_project_file_ok(v_file, i.scope_id); end if;
  if v_file is not null and v_read_file then v_hh := fm2_file_health(i.scope_kind, v_file, i.scope_id, i.id); v_health := v_hh->>'health'; end if;
  v_unres := v_status in ('pending', 'awaiting_client', 'missing');
  v_owner_ok := v_owner is not null and fm2_user_eligible(i.scope_kind, i.scope_id, v_owner);
  v_open := i.outcome = 'open';
  if v_unres and v_due is not null and v_due < p_today then v_exc := array_append(v_exc, 'overdue'); end if;
  if v_unres and v_owner is null then v_exc := array_append(v_exc, 'no_owner'); end if;
  if v_unres and v_owner is not null and not v_owner_ok then v_exc := array_append(v_exc, 'owner_unavailable'); end if;
  if v_unres and v_due is null and not v_ms_bad then v_exc := array_append(v_exc, 'no_due_date'); end if;
  if v_unres and v_due is null and v_ms_bad then v_exc := array_append(v_exc, 'due_unavailable'); end if;
  if v_status = 'received' and v_health = 'missing' then v_exc := array_append(v_exc, 'file_unavailable'); end if;
  if v_status = 'received' and v_health = 'changed' then v_exc := array_append(v_exc, 'file_changed'); end if;
  if i.exc_state = 'requested' then v_exc := array_append(v_exc, 'exception_pending_review'); end if;
  v_is_owner := v_owner is not null and v_owner = v_uid and v_owner_ok;
  v_decider := i.exc_state = 'requested' and v_manage and v_uid is distinct from i.exc_requested_by and v_uid is distinct from v_owner;
  if v_status <> 'not_applicable' and (v_manage or v_is_owner) and (i.scope_kind = 'project' or v_manage) then v_allowed := array_append(v_allowed, 'attach'); end if;
  if v_manage then v_allowed := array_append(array_append(v_allowed, 'assign'), 'set_due'); end if;
  if v_decider then v_allowed := array_append(v_allowed, 'decide_exception'); end if;
  if v_file is not null and v_read_file then v_allowed := array_append(v_allowed, 'recheck'); end if;
  if v_manage and not v_is_owner and v_owner is distinct from v_uid then v_allowed := array_append(v_allowed, 'mark_outcome'); end if;
  if (v_manage or v_is_owner) and i.exc_state <> 'requested' and v_status <> 'not_applicable' then v_allowed := array_append(v_allowed, 'request_exception'); end if;
  return jsonb_build_object('id', i.id, 'scope', i.scope_kind, 'scope_id', i.scope_id, 'category', i.category, 'label', i.label, 'language', i.language, 'activation_item_id', i.activation_item_id,
    'activation', case when i.activation_item_id is null or i.scope_kind <> 'project' or not fm2_can_read(i.scope_kind, i.scope_id) then null
                       else (select jsonb_build_object('key', a.item_key, 'zone', a.zone, 'title', a.title) from proj_dp_items a where a.id = i.activation_item_id and a.project_id = i.scope_id) end,
    'template_key', i.template_key,
    'source_kind', i.source_kind, 'stage', i.stage, 'owner_id', v_owner, 'owner_name', case when v_owner is null then null else proj_display_name(v_owner) end, 'due', v_due, 'due_source', v_due_src, 'next_action', v_next,
    'status', v_status, 'health', v_health, 'health_observed_at', case when v_hh is null then null else v_hh->>'observed_at' end, 'file_id', case when v_read_file then v_file end, 'file_hidden', v_file is not null and not v_read_file,
    'exceptions', to_jsonb(v_exc), 'allowed', to_jsonb(v_allowed), 'next_action_allowed', case when v_allowed = '{}' then null else v_allowed[1] end, 'revision', i.revision,
    'reason', coalesce(i.outcome_reason, i.exc_reason), 'outcome', i.outcome, 'exc_kind', i.exc_kind, 'exc_state', i.exc_state, 'exc_due', i.exc_due, 'can_decide', v_decider, 'can_manage', v_manage, 'external', i.external, 'today', p_today,
    'exc_effect', case when i.exc_state in ('requested', 'approved') then fm2_exception_effect(i.exc_kind, i.exc_due) end, 'folder', fm2_item_folder(i));
end;
$$;

-- =====================================================================================================================================================================
-- 6. FM2 FUNCTIONS: USER (authenticated)
-- =====================================================================================================================================================================
create or replace function fm2_flags() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_on boolean := false; r record;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  for r in select s.company_id from fm2_settings s where s.fm2_enabled and (crm_has_access(s.company_id) or proj_has_access(s.company_id)) and file_integration_enabled(s.company_id)
                and exists (select 1 from file_pilot_participants p where p.company_id = s.company_id and p.user_id = auth.uid() and p.removed_at is null) loop v_on := true; end loop;
  return jsonb_build_object('fm2', v_on);
end;
$$;

-- Inserts the items that are missing (never updates or deletes), so evidence and manual adjustments survive a template change. p_items: [{template_key, category, label, stage, language, activation_item_id,
-- source_kind, source_id, due_milestone_id, due_offset_days, next_action, external, owner_id, due_date}]. Returns how many were inserted.
create or replace function fm2_item_seed(p_scope_kind text, p_scope uuid, p_items jsonb) returns integer language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_company uuid; e jsonb; i fm2_items; v_n integer := 0; v_src text; v_sid uuid; v_owner uuid; v_act uuid; v_ms uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  v_company := file_scope_company(p_scope_kind, p_scope);
  if v_company is null or not fm2_can_manage(p_scope_kind, p_scope) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm2_require_scope(v_company, p_scope_kind, p_scope);
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then raise exception 'Invalid item list' using errcode = '22023'; end if;
  for e in select * from jsonb_array_elements(p_items) loop
    v_src := coalesce(e->>'source_kind', 'template'); v_sid := nullif(e->>'source_id', '')::uuid; v_owner := nullif(e->>'owner_id', '')::uuid; v_act := nullif(e->>'activation_item_id', '')::uuid; v_ms := nullif(e->>'due_milestone_id', '')::uuid;
    if v_src = 'crm_request' and (p_scope_kind <> 'enquiry' or not exists (select 1 from crm_file_requests r where r.id = v_sid and r.opportunity_id = p_scope)) then raise exception 'That checklist row is not on this enquiry' using errcode = '23514'; end if;
    if v_src = 'trk_input' and (p_scope_kind <> 'project' or not exists (select 1 from proj_trk_inputs x where x.id = v_sid and x.project_id = p_scope)) then raise exception 'That input is not on this project' using errcode = '23514'; end if;
    if v_act is not null and (p_scope_kind <> 'project' or not exists (select 1 from proj_dp_items a where a.id = v_act and a.project_id = p_scope)) then raise exception 'That activation is not on this project' using errcode = '23514'; end if;
    if v_ms is not null and (p_scope_kind <> 'project' or not exists (select 1 from proj_milestones x where x.id = v_ms and x.project_id = p_scope)) then raise exception 'That milestone is not on this project' using errcode = '23514'; end if;
    if v_owner is not null and not fm2_user_eligible(p_scope_kind, p_scope, v_owner) then raise exception 'That person cannot be responsible for this item' using errcode = '23514'; end if;
    insert into fm2_items (company_id, scope_kind, scope_id, source_kind, source_id, template_key, activation_item_id, language, category, label, stage, next_action, external, owner_id, due_date, due_milestone_id, due_offset_days, created_by)
    values (v_company, p_scope_kind, p_scope, v_src, v_sid, left(e->>'template_key', 120), v_act, nullif(e->>'language', ''), e->>'category', left(btrim(e->>'label'), 160), coalesce(e->>'stage', 'collect'), nullif(left(e->>'next_action', 300), ''),
            coalesce((e->>'external')::boolean, false), v_owner, nullif(e->>'due_date', '')::date, v_ms, nullif(e->>'due_offset_days', '')::integer, auth.uid())
    on conflict do nothing returning * into i;
    if found then v_n := v_n + 1; perform fm2_audit_write(i, 'created', auth.uid(), null, jsonb_build_object('category', i.category, 'stage', i.stage, 'language', i.language), null); end if;
  end loop;
  return v_n;
end;
$$;

-- QA2: the ATOMIC Sales seed. One call does what the server used to do in two steps (add the missing checklist rows with crm_file_request_add, then fm2_item_seed): the switch, the pilot boundary and the person are
-- checked FIRST, before anything is written, and the checklist rows and the accountability items are written in this one statement, so a disabled, unlisted or half-failed call leaves no stray row.
-- p_items: [{template_key, category, label, stage, next_action, external, crm_kind}]. A checklist row that already exists (same name, ignoring case and spaces) is kept exactly as it is. Returns {items_added, rows_added}.
create or replace function fm2_enquiry_seed(p_opportunity uuid, p_items jsonb) returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare o crm_opportunities; e jsonb; v_label text; v_req uuid; v_items integer := 0; v_rows integer := 0; i fm2_items;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into o from crm_opportunities where id = p_opportunity;
  if not found or not fm2_can_manage('enquiry', p_opportunity) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm2_require_scope(o.company_id, 'enquiry', p_opportunity);
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then raise exception 'Invalid item list' using errcode = '22023'; end if;
  for e in select * from jsonb_array_elements(p_items) loop
    v_label := left(btrim(e->>'label'), 160); v_req := null;
    if nullif(e->>'crm_kind', '') is not null then
      select r.id into v_req from crm_file_requests r where r.opportunity_id = p_opportunity and crm_file_request_label_key(r.label) = crm_file_request_label_key(v_label);
      if v_req is null then v_req := crm_file_request_add(p_opportunity, v_label, e->>'crm_kind', null); v_rows := v_rows + 1; end if;
    end if;
    insert into fm2_items (company_id, scope_kind, scope_id, source_kind, source_id, template_key, category, label, stage, next_action, external, created_by)
    values (o.company_id, 'enquiry', p_opportunity, case when v_req is null then 'template' else 'crm_request' end, v_req, left(e->>'template_key', 120), e->>'category', v_label, coalesce(e->>'stage', 'collect'),
            nullif(left(e->>'next_action', 300), ''), coalesce((e->>'external')::boolean, false), auth.uid())
    on conflict do nothing returning * into i;
    if found then v_items := v_items + 1; perform fm2_audit_write(i, 'created', auth.uid(), null, jsonb_build_object('category', i.category, 'stage', i.stage, 'language', i.language), null); end if;
  end loop;
  return jsonb_build_object('items_added', v_items, 'rows_added', v_rows);
end;
$$;

-- QA2: PAGED, STABLE, SCOPED. Order: open before closed, then due date (none last), category, label, language, id (the id makes it total, so a page boundary never repeats or skips an item). p_limit is bounded at 100.
-- has_more / next_offset say whether another page exists. Off shape (flags.fm2 false) unless the company switch, the person's access AND the pilot boundary all hold. Each item carries its own company day (today).
create or replace function fm2_items_list(p_scope_kind text, p_scope uuid, p_limit integer default 50, p_offset integer default 0) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_company uuid; v_items jsonb; v_total integer; v_counts jsonb; v_lim integer := least(greatest(coalesce(p_limit, 50), 1), 100); v_off integer := greatest(coalesce(p_offset, 0), 0);
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  v_company := file_scope_company(p_scope_kind, p_scope);
  if v_company is null or not fm2_can_read(p_scope_kind, p_scope) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm2_scope_on(v_company, p_scope_kind, p_scope) then
    return jsonb_build_object('items', '[]'::jsonb, 'total', 0, 'counts', '{}'::jsonb, 'can_manage', fm2_can_manage(p_scope_kind, p_scope), 'flags', jsonb_build_object('fm2', false), 'has_more', false, 'next_offset', null);
  end if;
  with rows as materialized (select fm2_item_json(i, now()) j, i.category, i.label, i.language, i.id from fm2_items i where i.scope_kind = p_scope_kind and i.scope_id = p_scope),
       ord as (select j, row_number() over (order by (j->>'status' in ('received', 'not_applicable')), j->>'due' nulls last, category, label, language nulls first, id) rn from rows)
  select (select coalesce(jsonb_agg(j order by rn), '[]'::jsonb) from ord where rn > v_off and rn <= v_off + v_lim), (select count(*) from ord)::integer,
         (select coalesce(jsonb_object_agg(code, cnt), '{}'::jsonb) from (select e as code, count(*) cnt from ord, jsonb_array_elements_text(j->'exceptions') e group by e) x)
    into v_items, v_total, v_counts;
  return jsonb_build_object('items', v_items, 'total', v_total, 'counts', v_counts, 'can_manage', fm2_can_manage(p_scope_kind, p_scope), 'flags', jsonb_build_object('fm2', true), 'today', fm2_local_day(v_company, now()),
                            'has_more', v_off + v_lim < v_total, 'next_offset', case when v_off + v_lim < v_total then v_off + v_lim end);
end;
$$;

-- Items that are mine (effective owner) or, for a manager, routed to me because the owner is missing or unavailable or a decision is waiting. The scope filter (kind, and for one project or enquiry its id) is applied BEFORE
-- the counts and the paging, so Sales items can neither crowd out nor change a project's list and counts. Paged and ordered stably. Only records inside the pilot boundary contribute.
drop function if exists fm2_my_items(integer, integer, text);
create or replace function fm2_my_items(p_limit integer default 20, p_offset integer default 0, p_scope_kind text default null, p_scope uuid default null) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_uid uuid := auth.uid(); v_items jsonb; v_total integer; v_counts jsonb; v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 100); v_off integer := greatest(coalesce(p_offset, 0), 0);
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if p_scope_kind is not null and p_scope_kind not in ('enquiry', 'project') then raise exception 'Unknown scope' using errcode = '22023'; end if;
  if p_scope is not null and p_scope_kind is null then raise exception 'A scope id needs its scope kind' using errcode = '22023'; end if;
  with cand as (select i.* from fm2_items i where i.outcome = 'open' and (p_scope_kind is null or i.scope_kind = p_scope_kind) and (p_scope is null or i.scope_id = p_scope) and fm2_scope_on(i.company_id, i.scope_kind, i.scope_id)),
       rows as materialized (select fm2_item_json(c, now()) j from cand c),
       mine as (select j from rows where j->>'status' not in ('received', 'not_applicable') and ((j->>'owner_id')::uuid = v_uid and (j->>'can_manage')::boolean is not null
                  or ((j->>'can_manage')::boolean and (j->'exceptions') ?| array['no_owner', 'owner_unavailable', 'exception_pending_review']))
                  or ((j->>'owner_id')::uuid = v_uid and j->>'status' = 'received' and (j->'exceptions') ?| array['file_unavailable', 'file_changed'])),
       ord as (select j, row_number() over (order by (jsonb_array_length(j->'exceptions') = 0), j->>'due' nulls last, j->>'label', j->>'id') rn from mine)
  select (select coalesce(jsonb_agg(j order by rn), '[]'::jsonb) from ord where rn > v_off and rn <= v_off + v_lim), (select count(*) from ord)::integer,
         (select coalesce(jsonb_object_agg(code, cnt), '{}'::jsonb) from (select e as code, count(*) cnt from ord, jsonb_array_elements_text(j->'exceptions') e group by e) x)
    into v_items, v_total, v_counts;
  return jsonb_build_object('items', v_items, 'total', v_total, 'counts', v_counts, 'flags', fm2_flags(), 'has_more', v_off + v_lim < v_total, 'next_offset', case when v_off + v_lim < v_total then v_off + v_lim end);
end;
$$;

create or replace function fm2_item_assign(p_item uuid, p_owner uuid, p_due date, p_stage text, p_next_action text, p_expected_revision bigint) returns bigint language plpgsql security definer set search_path = public, pg_temp
as $$
declare i fm2_items; v_uid uuid := auth.uid(); v_old_owner uuid; v_old_due date; v_changed boolean := false; v_old_ok boolean; v_new_next text;
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into i from fm2_items where id = p_item for update;
  if not found or not fm2_can_read(i.scope_kind, i.scope_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm2_can_manage(i.scope_kind, i.scope_id) then raise exception 'Only the owner of the enquiry, a founder or the project manager can assign this' using errcode = '42501'; end if;
  perform fm2_require_scope(i.company_id, i.scope_kind, i.scope_id);
  if i.revision is distinct from p_expected_revision then raise exception 'This item was changed by someone else. The latest version is shown; check it and try again.' using errcode = '23514'; end if;
  v_old_owner := fm2_effective_owner(i); v_old_due := (fm2_item_json(i, now())->>'due')::date;
  if p_stage is not null and p_stage not in ('collect', 'design', 'review', 'delivery', 'completion') then raise exception 'Unknown stage' using errcode = '22023'; end if;
  if p_owner is not null and p_owner is distinct from v_old_owner then
    if not fm2_user_eligible(i.scope_kind, i.scope_id, p_owner) then raise exception 'That person cannot be responsible for this item (they must be active with access to this record)' using errcode = '23514'; end if;
    v_old_ok := v_old_owner is not null and fm2_user_eligible(i.scope_kind, i.scope_id, v_old_owner);
    if i.source_kind = 'crm_request' then perform crm_file_request_set_owner(i.source_id, p_owner); else update fm2_items set owner_id = p_owner where id = i.id; end if;
    perform fm2_audit_write(i, case when v_old_owner is null then 'assigned' else 'reassigned' end, v_uid, jsonb_build_object('owner_id', v_old_owner), jsonb_build_object('owner_id', p_owner), null);
    if v_old_owner is not null and not v_old_ok then perform fm2_audit_write(i, 'owner_unavailable_routed', v_uid, jsonb_build_object('owner_id', v_old_owner), jsonb_build_object('owner_id', p_owner), 'previous owner was not available'); end if;
    v_changed := true;
  end if;
  if p_due is not null and p_due is distinct from v_old_due then
    update fm2_items set due_date = p_due where id = i.id;
    perform fm2_audit_write(i, 'due_changed', v_uid, jsonb_build_object('due', v_old_due), jsonb_build_object('due', p_due), null); v_changed := true;
  end if;
  if p_stage is not null and p_stage is distinct from i.stage then
    update fm2_items set stage = p_stage where id = i.id;
    perform fm2_audit_write(i, 'stage_changed', v_uid, jsonb_build_object('stage', i.stage), jsonb_build_object('stage', p_stage), null); v_changed := true;
  end if;
  if p_next_action is not null then
    v_new_next := nullif(left(btrim(p_next_action), 300), '');
    if v_new_next is distinct from i.next_action then
      update fm2_items set next_action = v_new_next where id = i.id;
      perform fm2_audit_write(i, 'next_action_changed', v_uid, jsonb_build_object('next_action', i.next_action), jsonb_build_object('next_action', v_new_next), null); v_changed := true;
    end if;
  end if;
  if not v_changed then return i.revision; end if;
  update fm2_items set revision = revision + 1, updated_by = v_uid, updated_at = now() where id = i.id returning revision into p_expected_revision;
  return p_expected_revision;
end;
$$;

-- Workflow outcome. 'open' re-opens. Marking not applicable or missing is a MANAGER decision and never by the person responsible for the item (no self-bypass): that person asks for an exception.
create or replace function fm2_item_set_status(p_item uuid, p_outcome text, p_reason text, p_expected_revision bigint) returns bigint language plpgsql security definer set search_path = public, pg_temp
as $$
declare i fm2_items; v_uid uuid := auth.uid(); v_owner uuid; v_rev bigint;
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into i from fm2_items where id = p_item for update;
  if not found or not fm2_can_read(i.scope_kind, i.scope_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_outcome not in ('open', 'not_applicable', 'missing_confirmed') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  perform fm2_require_scope(i.company_id, i.scope_kind, i.scope_id);
  v_owner := fm2_effective_owner(i);
  if i.outcome = p_outcome and (p_outcome = 'open' or i.outcome_reason is not distinct from left(btrim(p_reason), 300)) then return i.revision; end if;   -- a repeated or lost-reply call
  if i.revision is distinct from p_expected_revision then raise exception 'This item was changed by someone else. The latest version is shown; check it and try again.' using errcode = '23514'; end if;
  if p_outcome = 'open' then
    if not (fm2_can_manage(i.scope_kind, i.scope_id) or (v_owner = v_uid and fm2_user_eligible(i.scope_kind, i.scope_id, v_uid))) then raise exception 'Not allowed' using errcode = '42501'; end if;
    update fm2_items set outcome = 'open', outcome_reason = null, outcome_by = null, outcome_at = null, revision = revision + 1, updated_by = v_uid, updated_at = now() where id = i.id returning revision into v_rev;
  else
    if not fm2_can_manage(i.scope_kind, i.scope_id) then raise exception 'Only the owner of the enquiry, a founder or the project manager can decide this' using errcode = '42501'; end if;
    if v_owner is not distinct from v_uid then raise exception 'The person responsible for an item cannot waive it themselves. Ask for an exception that someone else decides.' using errcode = '42501'; end if;
    if p_reason is null or length(btrim(p_reason)) < 3 then raise exception 'A reason is required' using errcode = '22023'; end if;
    update fm2_items set outcome = p_outcome, outcome_reason = left(btrim(p_reason), 300), outcome_by = v_uid, outcome_at = now(), revision = revision + 1, updated_by = v_uid, updated_at = now() where id = i.id returning revision into v_rev;
  end if;
  perform fm2_audit_write(i, case when p_outcome = 'open' then 'status_changed' else 'outcome_set' end, v_uid, jsonb_build_object('outcome', i.outcome), jsonb_build_object('outcome', p_outcome), p_reason);
  return v_rev;
end;
$$;

create or replace function fm2_item_attach_file(p_item uuid, p_file uuid, p_expected_revision bigint) returns bigint language plpgsql security definer set search_path = public, pg_temp
as $$
declare i fm2_items; v_uid uuid := auth.uid(); v_owner uuid; r crm_file_requests; v_rev bigint; v_old uuid;
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into i from fm2_items where id = p_item for update;
  if not found or not fm2_can_read(i.scope_kind, i.scope_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm2_require_scope(i.company_id, i.scope_kind, i.scope_id);
  v_owner := fm2_effective_owner(i);
  if not (fm2_can_manage(i.scope_kind, i.scope_id) or (v_owner = v_uid and fm2_user_eligible(i.scope_kind, i.scope_id, v_uid))) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if i.outcome = 'not_applicable' then raise exception 'This item has been marked not applicable' using errcode = '23514'; end if;
  if i.scope_kind = 'project' then
    if p_file is null or not fm2_project_file_ok(p_file, i.scope_id) then raise exception 'That file cannot be used here' using errcode = '23514'; end if;
    if i.proj_file_id = p_file then return i.revision; end if;
    if i.revision is distinct from p_expected_revision then raise exception 'This item was changed by someone else. The latest version is shown; check it and try again.' using errcode = '23514'; end if;
    v_old := i.proj_file_id;
    update fm2_items set proj_file_id = p_file, revision = revision + 1, updated_by = v_uid, updated_at = now() where id = i.id returning revision into v_rev;
  else
    if i.source_kind <> 'crm_request' then raise exception 'A Sales file needs its checklist row' using errcode = '23514'; end if;
    select * into r from crm_file_requests where id = i.source_id for update;
    if not found then raise exception 'This document was removed from the list by someone else. The latest list is shown.' using errcode = '23514'; end if;
    if r.file_id is not distinct from p_file then return i.revision; end if;
    if i.revision is distinct from p_expected_revision then raise exception 'This item was changed by someone else. The latest version is shown; check it and try again.' using errcode = '23514'; end if;
    v_old := r.file_id;
    perform crm_file_request_save(r.id, r.revision, 'received', r.next_action, p_file);
    update fm2_items set revision = revision + 1, updated_by = v_uid, updated_at = now() where id = i.id returning revision into v_rev;
  end if;
  perform fm2_audit_write(i, case when v_old is null then 'file_attached' else 'file_replaced' end, v_uid, jsonb_build_object('file_id', v_old), jsonb_build_object('file_id', p_file), null);
  return v_rev;
end;
$$;

create or replace function fm2_exception_request(p_item uuid, p_kind text, p_reason text, p_expected_revision bigint, p_due date default null) returns bigint language plpgsql security definer set search_path = public, pg_temp
as $$
declare i fm2_items; v_uid uuid := auth.uid(); v_owner uuid; v_rev bigint;
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into i from fm2_items where id = p_item for update;
  if not found or not fm2_can_read(i.scope_kind, i.scope_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm2_require_scope(i.company_id, i.scope_kind, i.scope_id);
  if p_kind not in ('not_applicable', 'missing_accepted', 'deadline_extended') then raise exception 'That kind of exception is not supported' using errcode = '22023'; end if;
  v_owner := fm2_effective_owner(i);
  if not (fm2_can_manage(i.scope_kind, i.scope_id) or (v_owner = v_uid and fm2_user_eligible(i.scope_kind, i.scope_id, v_uid))) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if i.exc_state = 'requested' then
    if i.exc_kind = p_kind then return i.revision; end if;     -- the same request again (a lost reply) is the same request
    raise exception 'An exception for this item is already waiting for a decision' using errcode = '23514';
  end if;
  if i.revision is distinct from p_expected_revision then raise exception 'This item was changed by someone else. The latest version is shown; check it and try again.' using errcode = '23514'; end if;
  if p_reason is null or length(btrim(p_reason)) < 3 then raise exception 'A reason is required' using errcode = '22023'; end if;
  if p_kind = 'deadline_extended' and (p_due is null or p_due < fm2_local_day(i.company_id, now())) then raise exception 'A new due date that is not in the past is required' using errcode = '22023'; end if;
  update fm2_items set exc_kind = p_kind, exc_state = 'requested', exc_reason = left(btrim(p_reason), 300), exc_due = case when p_kind = 'deadline_extended' then p_due end, exc_requested_by = v_uid, exc_requested_at = now(),
         exc_decided_by = null, exc_decided_at = null, exc_decision_reason = null, revision = revision + 1, updated_by = v_uid, updated_at = now() where id = i.id returning revision into v_rev;
  perform fm2_audit_write(i, 'exception_requested', v_uid, jsonb_build_object('exc_state', i.exc_state), jsonb_build_object('kind', p_kind, 'due', p_due), p_reason);
  return v_rev;
end;
$$;

-- Decided by an authorised manager who is NOT the requester and NOT the item's owner. When no such person exists the request simply stays requested (pending review); nothing approves itself.
create or replace function fm2_exception_decide(p_item uuid, p_approve boolean, p_reason text) returns bigint language plpgsql security definer set search_path = public, pg_temp
as $$
declare i fm2_items; v_uid uuid := auth.uid(); v_owner uuid; v_rev bigint; v_new text;
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into i from fm2_items where id = p_item for update;
  if not found or not fm2_can_read(i.scope_kind, i.scope_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm2_require_scope(i.company_id, i.scope_kind, i.scope_id);                  -- QA2: nothing is decided or audited while the switch is off or outside the pilot boundary
  if p_approve is null then raise exception 'Choose approve or decline' using errcode = '22023'; end if;
  v_new := case when p_approve then 'approved' else 'declined' end;
  if i.exc_state in ('approved', 'declined') then
    if i.exc_state = v_new then return i.revision; end if;
    raise exception 'This exception has already been decided' using errcode = '23514';
  end if;
  if i.exc_state <> 'requested' then raise exception 'There is no exception waiting for a decision' using errcode = '23514'; end if;
  v_owner := fm2_effective_owner(i);
  if not fm2_can_manage(i.scope_kind, i.scope_id) then raise exception 'Only the owner of the enquiry, a founder or the project manager can decide this' using errcode = '42501'; end if;
  if v_uid = i.exc_requested_by or v_uid is not distinct from v_owner then raise exception 'You cannot decide an exception you asked for or that is for your own item. It stays pending review for someone else.' using errcode = '42501'; end if;
  if not p_approve and (p_reason is null or length(btrim(p_reason)) < 3) then raise exception 'A reason is required to decline' using errcode = '22023'; end if;
  update fm2_items set exc_state = v_new, exc_decided_by = v_uid, exc_decided_at = now(), exc_decision_reason = nullif(left(btrim(p_reason), 300), ''),
         outcome = case when p_approve and exc_kind = 'not_applicable' then 'not_applicable' when p_approve and exc_kind = 'missing_accepted' then 'missing_confirmed' else outcome end,
         outcome_reason = case when p_approve and exc_kind in ('not_applicable', 'missing_accepted') then exc_reason else outcome_reason end,
         outcome_by = case when p_approve and exc_kind in ('not_applicable', 'missing_accepted') then v_uid else outcome_by end,
         outcome_at = case when p_approve and exc_kind in ('not_applicable', 'missing_accepted') then now() else outcome_at end,
         due_date = case when p_approve and exc_kind = 'deadline_extended' then exc_due else due_date end,
         revision = revision + 1, updated_by = v_uid, updated_at = now() where id = i.id returning revision into v_rev;
  perform fm2_audit_write(i, 'exception_decided', v_uid, jsonb_build_object('kind', i.exc_kind, 'state', i.exc_state), jsonb_build_object('state', v_new), p_reason);
  if p_approve and i.exc_kind in ('not_applicable', 'missing_accepted') then perform fm2_audit_write(i, 'outcome_set', v_uid, jsonb_build_object('outcome', i.outcome), jsonb_build_object('outcome', case i.exc_kind when 'not_applicable' then 'not_applicable' else 'missing_confirmed' end), i.exc_reason); end if;
  if p_approve and i.exc_kind = 'deadline_extended' then perform fm2_audit_write(i, 'due_changed', v_uid, jsonb_build_object('due', i.due_date), jsonb_build_object('due', i.exc_due), i.exc_reason); end if;
  return v_rev;
end;
$$;

-- Reviewer notice: does Working hold a newer OBSERVED revision of what was submitted? Read-only; the submitted snapshot and its decision are never touched.
create or replace function fm2_review_revision_notice(p_version uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v proj_task_output_versions; s proj_output_pilot_submissions; r file_item_refs;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into v from proj_task_output_versions where id = p_version;
  if not found or not proj_can_view_details(v.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  -- QA2: off unless the company switch, the person's access and the pilot boundary all hold; and only a Protected (Microsoft pilot) submission ever has a notice
  if not fm2_scope_on(proj_project_company(v.project_id), 'project', v.project_id) then return jsonb_build_object('off', true); end if;
  select * into s from proj_output_pilot_submissions where version_id = p_version;
  if not found then return jsonb_build_object('off', true, 'reason', 'not_protected'); end if;
  if s.source_item_id is null or s.source_version_id is null then return jsonb_build_object('state', 'unavailable', 'submitted_revision', null, 'observed_revision', null, 'observed_at', null); end if;
  select * into r from file_item_refs where workspace_id = s.workspace_id and drive_item_id = s.source_item_id;
  if not found or r.observed_version is null then return jsonb_build_object('state', 'unknown', 'submitted_revision', s.source_version_id, 'observed_revision', null, 'observed_at', null); end if;
  if r.state <> 'matched' then return jsonb_build_object('state', 'unavailable', 'submitted_revision', s.source_version_id, 'observed_revision', r.observed_version, 'observed_at', r.observed_at, 'observed_state', r.state); end if;
  if r.observed_version = s.source_version_id then return jsonb_build_object('state', 'same', 'submitted_revision', s.source_version_id, 'observed_revision', r.observed_version, 'observed_at', r.observed_at); end if;
  if r.observed_at < s.requested_at then return jsonb_build_object('state', 'unknown', 'submitted_revision', s.source_version_id, 'observed_revision', r.observed_version, 'observed_at', r.observed_at); end if;
  return jsonb_build_object('state', 'newer_observed', 'submitted_revision', s.source_version_id, 'observed_revision', r.observed_version, 'observed_at', r.observed_at);
end;
$$;

-- ONE call per project page (no request per version): the notices of the awaiting Protected submissions of a project, newest first, at most 50. [] outside the pilot boundary or while FM2 is off.
create or replace function fm2_review_revision_notices(p_project uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if not proj_can_view_details(p_project) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not fm2_scope_on(proj_project_company(p_project), 'project', p_project) then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('version_id', x.vid, 'notice', fm2_review_revision_notice(x.vid)) order by x.requested_at desc)
                     from (select s.version_id vid, s.requested_at from proj_output_pilot_submissions s join proj_task_output_versions v on v.id = s.version_id
                            where v.project_id = p_project and v.status = 'awaiting' order by s.requested_at desc limit 50) x), '[]'::jsonb);
end;
$$;

-- The documentation decision (QA2). REQUIRED evidence = editable sources, approvals, final exports, installation and completion evidence (whatever their stage: sources sit in design, approvals in review) plus anything
-- in the delivery or completion stage, EXCEPT Marketing review items (a review task is never proof of delivered documentation). Everything else is optional work: counted as optional_open, never blocking.
--   blocked   = something required is open, genuinely Missing (including an approved missing_accepted, which is still missing), changed since it was received, or has an exception waiting for a decision;
--   unchecked = nothing is blocked but the evidence could not be verified: no required item at all, a received Microsoft file with no observation (unknown), or the last check was denied or could not read;
--               a person confirms the documents (the move requires that recorded confirmation and keeps this very answer with it);
--   clear     = required items exist, each is received with a current observation (or a non-Microsoft file) or is not applicable.
-- missing / changed / unchecked / denied / failed_read are separate counts, never folded into one another. The approved version and the human master sign-off are never touched.
create or replace function fm2_completion_gate(p_project uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_company uuid; v_by jsonb; v_req integer; v_block integer; v_open integer; v_missing integer; v_changed integer; v_unk integer; v_den integer; v_fail integer; v_pend integer; v_opt integer; v_unk_ids jsonb; v_state text; v_reason text;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if not proj_can_view_details(p_project) then raise exception 'Not allowed' using errcode = '42501'; end if;
  v_company := proj_project_company(p_project);
  if not fm2_scope_on(v_company, 'project', p_project) then return jsonb_build_object('state', 'unchecked', 'reason', 'off', 'unresolved', null); end if;
  with rows as materialized (
         select fm2_item_json(i, now()) j, i.id,
                (i.category <> 'marketing_review' and (i.category in ('editable_source', 'approval', 'final_export', 'install_evidence', 'completion_evidence') or i.stage in ('delivery', 'completion'))) as req
           from fm2_items i where i.scope_kind = 'project' and i.scope_id = p_project),
       cls as (select id, req, j->>'category' cat, j->>'status' st, j->>'health' h, (j->'exceptions') ? 'exception_pending_review' pend from rows),
       k as (select id, req, cat, pend,
                    (req and st in ('pending', 'awaiting_client')) is_open,
                    (req and (st = 'missing' or (st = 'received' and h = 'missing'))) is_missing,
                    (req and st = 'received' and h = 'changed') is_changed,
                    (req and st = 'received' and h = 'denied') is_denied,
                    (req and st = 'received' and h = 'failed_read') is_failed,
                    (req and st = 'received' and (h = 'unknown' or h is null)) is_unknown,
                    (not req and st in ('pending', 'awaiting_client', 'missing')) is_opt
               from cls)
  select count(*) filter (where req)::integer, count(*) filter (where req and (is_open or is_missing or is_changed or pend))::integer, count(*) filter (where is_open)::integer, count(*) filter (where is_missing)::integer,
         count(*) filter (where is_changed)::integer, count(*) filter (where is_unknown)::integer, count(*) filter (where is_denied)::integer, count(*) filter (where is_failed)::integer,
         count(*) filter (where req and pend)::integer, count(*) filter (where is_opt)::integer,
         coalesce((select jsonb_agg(x.id) from (select id from k where is_unknown or is_denied or is_failed order by id limit 20) x), '[]'::jsonb),
         coalesce((select jsonb_object_agg(cat, c) from (select cat, count(*) c from k where req and (is_open or is_missing or is_changed or pend) group by cat) y), '{}'::jsonb)
    into v_req, v_block, v_open, v_missing, v_changed, v_unk, v_den, v_fail, v_pend, v_opt, v_unk_ids, v_by from k;
  v_state := case when v_block > 0 then 'blocked' when v_req = 0 then 'unchecked' when v_unk + v_den + v_fail > 0 then 'unchecked' else 'clear' end;
  v_reason := case when v_state = 'unchecked' and v_req = 0 then 'no_requirements' when v_state = 'unchecked' then 'unverified_files' end;
  return jsonb_build_object('state', v_state, 'reason', v_reason, 'unresolved', v_block, 'by_category', v_by, 'required', v_req, 'open', v_open, 'missing', v_missing, 'changed', v_changed,
                            'unchecked', v_unk, 'denied', v_den, 'failed_read', v_fail, 'exceptions_pending', v_pend, 'optional_open', v_opt, 'unchecked_items', v_unk_ids);
end;
$$;

-- QA4: ONE stable, server-only fingerprint of ALL the material unchecked documentation evidence of a project (not the 20 shown): for every REQUIRED item that is received but not verified (unknown, denied or failed read)
-- the requirement, the identity and revision of the file attached to it, and the check condition. The shown list stays bounded; this is never returned to a person. Replacing the attached file on the same requirement, or
-- swapping the 21st unchecked requirement while the totals stay equal, changes it. Evidence that is verified, optional or not applicable does not take part (an immaterial change asks for nothing).
create or replace function fm2_gate_evidence_fp(p_project uuid) returns text language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_fp text;
begin
  select coalesce(md5(string_agg(x.id::text || '|' || x.fileref || '|' || x.h, ';' order by x.id)), md5('')) into v_fp
    from (select i.id, coalesce(h.h, 'unknown') h,
                 coalesce((select case when i.proj_file_id is not null and exists (select 1 from proj_files f where f.id = i.proj_file_id and f.deleted_at is null) then i.proj_file_id::text
                                       when i.source_kind = 'crm_request' then (select r.file_id::text from crm_file_requests r where r.id = i.source_id)
                                       when i.source_kind = 'trk_input' then (select n.received_file_id::text from proj_trk_inputs n where n.id = i.source_id and n.removed_at is null) end), '')
                 || '#' || coalesce((select f.cloud_item_id || '@' || coalesce(f.cloud_revision, '') from proj_files f where f.id = coalesce(i.proj_file_id,
                                       (select n.received_file_id from proj_trk_inputs n where i.source_kind = 'trk_input' and n.id = i.source_id and n.removed_at is null))), '') fileref
            from fm2_items i
            cross join lateral (select fm2_item_json(i, now()) j) jj
            cross join lateral (select jj.j->>'health' h, jj.j->>'status' st) h
           where i.scope_kind = 'project' and i.scope_id = p_project and i.category <> 'marketing_review'
             and (i.category in ('editable_source', 'approval', 'final_export', 'install_evidence', 'completion_evidence') or i.stage in ('delivery', 'completion'))
             and h.st = 'received' and (h.h is null or h.h in ('unknown', 'denied', 'failed_read'))) x;
  return v_fp;
end;
$$;

-- Records that an explicit check of an item's file could not read it (denied) or failed (failed_read). Service role only; a verified read is an observation, not a row here. Never changes the item or its revision.
create or replace function fm2_file_check_record(p_actor uuid, p_item uuid, p_result text) returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare i fm2_items;
begin
  perform file_act_as(p_actor);
  if p_result is null or p_result not in ('denied', 'failed_read') then raise exception 'Only a denied or failed check is recorded as a result' using errcode = '22023'; end if;
  select * into i from fm2_items where id = p_item;
  if not found or not fm2_can_read(i.scope_kind, i.scope_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm2_require_scope(i.company_id, i.scope_kind, i.scope_id);
  insert into fm2_file_checks (item_id, result, checked_by) values (i.id, p_result, p_actor)
  on conflict (item_id) do update set result = excluded.result, checked_at = now(), checked_by = excluded.checked_by;
  perform fm2_audit_write(i, 'file_checked', p_actor, null, jsonb_build_object('result', p_result), null);
end;
$$;

-- QA3: the same record for a whole scope in ONE statement (a scope may hold far more than one page of items, and a failed check never looks at any of them). Applies to every item of the scope that is RECEIVED with a file and
-- whose current health is unknown, current, denied or failed_read AND that was not observed since p_since (null = the whole scope): an item the check DID observe is left alone, and a known missing or changed file keeps its
-- evidence. A later verified observation supersedes the record exactly as for one item. Returns how many items it covers. Service role only; the person must be able to read the scope and FM2 must be on for it.
create or replace function fm2_file_check_record_scope(p_actor uuid, p_scope_kind text, p_scope uuid, p_result text, p_since timestamptz default null) returns integer language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_company uuid; v_n integer;
begin
  perform file_act_as(p_actor);
  if p_result is null or p_result not in ('denied', 'failed_read') then raise exception 'Only a denied or failed check is recorded as a result' using errcode = '22023'; end if;
  if p_scope_kind is null or p_scope_kind not in ('enquiry', 'project') then raise exception 'Unknown scope' using errcode = '22023'; end if;
  if not fm2_can_read(p_scope_kind, p_scope) then raise exception 'Not allowed' using errcode = '42501'; end if;
  v_company := file_scope_company(p_scope_kind, p_scope);
  perform fm2_require_scope(v_company, p_scope_kind, p_scope);
  with js as materialized (select i.id, fm2_item_json(i, now()) j from fm2_items i where i.scope_kind = p_scope_kind and i.scope_id = p_scope),
       hit as (select id from js where j->>'status' = 'received' and j->>'health' in ('unknown', 'current', 'denied', 'failed_read')
                  and (p_since is null or (j->>'health_observed_at') is null or (j->>'health_observed_at')::timestamptz < p_since)),
       up as (insert into fm2_file_checks (item_id, result, checked_by) select id, p_result, p_actor from hit
              on conflict (item_id) do update set result = excluded.result, checked_at = now(), checked_by = excluded.checked_by returning item_id)
  select count(*)::integer into v_n from up;
  return v_n;
end;
$$;

-- Delivery, documentation and readiness to move: three separate facts.
create or replace function fm2_delivery_view(p_project uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare c fm1_job_containers; v_checks jsonb; v_ready jsonb; v_doc jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if not proj_can_view_details(p_project) then raise exception 'Not allowed' using errcode = '42501'; end if;
  v_doc := fm2_completion_gate(p_project);
  select * into c from fm1_job_containers where project_id = p_project;
  if not found or not fm1_company_on(c.company_id) then v_ready := jsonb_build_object('state', 'unchecked', 'reason', 'no_job_folder');
  else
    v_checks := fm1_transition_checks(c, 'to_completed');
    v_ready := jsonb_build_object('state', case when jsonb_array_length(v_checks->'blocking') > 0 then 'blocked' when v_checks->>'documents' = 'unchecked' then 'unchecked' else 'ready' end, 'blocking', v_checks->'blocking', 'documents', v_checks->>'documents');
  end if;
  return jsonb_build_object('delivery', (select jsonb_build_object('deliverables', count(*) filter (where d.status not in ('cancelled', 'deferred')), 'accepted', count(*) filter (where d.status = 'accepted'),
                                                                   'open', count(*) filter (where d.status in ('open', 'in_progress', 'ready_for_review'))) from proj_deliverables d where d.project_id = p_project),
                            'documentation', v_doc, 'readiness', v_ready);
end;
$$;

-- Minimal marketing hand-off: the PM names an eligible member and explicitly selects cleared project files. No new role, no notification.
create or replace function fm2_marketing_handoff_open(p_project uuid, p_files uuid[], p_owner uuid) returns integer language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_company uuid; f proj_files; i fm2_items; v_n integer := 0; v_file uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  v_company := proj_project_company(p_project);
  if v_company is null or not proj_can_manage(p_project) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform fm2_require_scope(v_company, 'project', p_project);
  if p_files is null or coalesce(array_length(p_files, 1), 0) = 0 or array_length(p_files, 1) > 20 then raise exception 'Select between 1 and 20 files' using errcode = '22023'; end if;
  if p_owner is null or not fm2_user_eligible('project', p_project, p_owner) then raise exception 'The person must be an active member of this project' using errcode = '23514'; end if;
  foreach v_file in array p_files loop
    select * into f from proj_files where id = v_file and project_id = p_project and deleted_at is null;
    if not found or f.restricted or not fm2_project_file_ok(v_file, p_project) then raise exception 'Only cleared project files can be handed over' using errcode = '23514'; end if;
    insert into fm2_items (company_id, scope_kind, scope_id, source_kind, template_key, category, label, stage, owner_id, proj_file_id, created_by)
    values (v_company, 'project', p_project, 'template', 'marketing_review:' || v_file, 'marketing_review', left('Marketing review: ' || coalesce(nullif(btrim(f.label), ''), f.original_name, 'file') || ' (' || left(v_file::text, 8) || ')', 160), 'delivery', p_owner, v_file, auth.uid())
    on conflict do nothing returning * into i;
    if found then v_n := v_n + 1; perform fm2_audit_write(i, 'created', auth.uid(), null, jsonb_build_object('category', 'marketing_review', 'owner_id', p_owner, 'file_id', v_file), null); end if;
  end loop;
  return v_n;
end;
$$;

-- =====================================================================================================================================================================
-- 7. PRIVILEGES (hosted-default rehearsal rule of row 91). Server functions -> service_role only; user functions -> authenticated only; owner-only and internal -> nobody.
-- =====================================================================================================================================================================
do $$
declare f record; v_has_sr boolean := exists (select 1 from pg_roles where rolname = 'service_role'); v_me oid := (select oid from pg_roles where rolname = current_user); v_oid oid; v_sig text; v_known oid[] := '{}';
        -- QA2: EXACT signatures (schema, name and argument types), not a name prefix. A function that merely shares the prefix, an extra overload, or something owned by another role stops the install instead of being granted or revoked.
        v_server text[] := array[
                    'public.fm1_access_evidence_record(uuid,uuid,jsonb)', 'public.fm1_activation_folder_record(uuid,uuid,uuid,text,text,jsonb)', 'public.fm1_branch_record(uuid,uuid,text,text,text,text,text)',
                    'public.fm1_container_begin(uuid,uuid,integer,text)', 'public.fm1_container_confirm(uuid,uuid,text,text,text,text,text,text)', 'public.fm1_container_flag(uuid,uuid,text)',
                    'public.fm1_container_link_project(uuid,uuid)', 'public.fm1_container_mark_attempt(uuid,uuid,text)', 'public.fm1_container_reconcile(uuid,uuid,jsonb,jsonb)', 'public.fm1_transfer_cancel(uuid,uuid,text)',
                    'public.fm1_transfer_finish(uuid,uuid)', 'public.fm1_transfer_track(uuid,uuid,timestamp with time zone)', 'public.fm1_transfer_start(uuid,text,uuid,text,text,text,timestamp with time zone)', 'public.fm1_transition_begin(uuid,uuid,text,text)',
                    'public.fm1_transition_cancel(uuid,uuid,text)', 'public.fm1_transition_confirm(uuid,uuid,jsonb)', 'public.fm1_transition_finish(uuid,uuid,jsonb)', 'public.fm1_transition_plan(uuid,uuid,text)',
                    'public.fm1_transition_reconcile(uuid,uuid,jsonb,boolean)', 'public.fm1_workspace_bind(uuid,uuid,text,text,text)', 'public.fm2_file_check_record(uuid,uuid,text)', 'public.fm2_file_check_record_scope(uuid,text,uuid,text,timestamp with time zone)'];
        v_user text[] := array[
                    'public.fm1_activation_folders_list(uuid)', 'public.fm1_container_get(uuid)', 'public.fm1_container_state(uuid)', 'public.fm1_container_view(text,uuid)', 'public.fm1_direct_open_check(uuid,text)',
                    'public.fm1_flags()', 'public.fm1_open_file_work(uuid)', 'public.fm1_transition_get(uuid)', 'public.fm2_completion_gate(uuid)', 'public.fm2_delivery_view(uuid)', 'public.fm2_enquiry_seed(uuid,jsonb)',
                    'public.fm2_exception_decide(uuid,boolean,text)', 'public.fm2_exception_explain(text)', 'public.fm2_exception_request(uuid,text,text,bigint,date)', 'public.fm2_flags()',
                    'public.fm2_item_assign(uuid,uuid,date,text,text,bigint)', 'public.fm2_item_attach_file(uuid,uuid,bigint)', 'public.fm2_item_seed(text,uuid,jsonb)', 'public.fm2_item_set_status(uuid,text,text,bigint)',
                    'public.fm2_items_list(text,uuid,integer,integer)', 'public.fm2_marketing_handoff_open(uuid,uuid[],uuid)', 'public.fm2_my_items(integer,integer,text,uuid)', 'public.fm2_review_revision_notice(uuid)',
                    'public.fm2_review_revision_notices(uuid)'];
        v_owner text[] := array[
                    'public.fm1_access_gaps(fm1_job_containers,jsonb,timestamp with time zone,jsonb)', 'public.fm1_access_roles(fm1_job_containers,text,boolean)', 'public.fm1_access_snapshot(fm1_job_containers,jsonb)',
                    'public.fm1_actor_can(fm1_job_containers,boolean)', 'public.fm1_audit_write(uuid,uuid,uuid,text,uuid,jsonb,jsonb,text)', 'public.fm1_boundary_attest(uuid,text,text)',
                    'public.fm1_boundary_audience_set(uuid,text,text,text)', 'public.fm1_boundary_clear(uuid)', 'public.fm1_boundary_valid(uuid)', 'public.fm1_branch_name(text)', 'public.fm1_company_on(uuid)',
                    'public.fm1_config_ok(uuid,text,text,text)', 'public.fm1_evidence_ttl()', 'public.fm1_gap_text(jsonb)', 'public.fm1_link_json(fm1_job_containers)', 'public.fm1_moves_on(uuid)',
                    'public.fm1_open_work(fm1_job_containers)', 'public.fm1_open_work_total(fm1_job_containers)', 'public.fm1_pilot_ok(fm1_job_containers)', 'public.fm1_require_pilot(fm1_job_containers)',
                    'public.fm1_risk_text(text)', 'public.fm1_safe_name_ok(text)', 'public.fm1_settings_set(uuid,boolean,boolean)', 'public.fm1_transfer_close(uuid,uuid,text,text)',
                    'public.fm1_transition_apply(fm1_job_containers,fm1_transitions,uuid,jsonb)', 'public.fm1_transition_checks(fm1_job_containers,text)', 'public.fm2_audit_write(fm2_items,text,uuid,jsonb,jsonb,text)',
                    'public.fm2_can_manage(text,uuid)', 'public.fm2_can_read(text,uuid)', 'public.fm2_company_on(uuid)', 'public.fm2_company_zone(uuid)', 'public.fm2_effective_owner(fm2_items)',
                    'public.fm2_exception_effect(text,date)', 'public.fm2_file_health(text,uuid,uuid,uuid)', 'public.fm2_gate_evidence_fp(uuid)', 'public.fm2_item_folder(fm2_items)', 'public.fm2_item_json(fm2_items,timestamp with time zone)',
                    'public.fm2_local_day(uuid,timestamp with time zone)', 'public.fm2_project_file_ok(uuid,uuid)', 'public.fm2_require_scope(uuid,text,uuid)', 'public.fm2_scope_on(uuid,text,uuid)',
                    'public.fm2_settings_set(uuid,boolean)', 'public.fm2_user_eligible(text,uuid,uuid)', 'public.fm_audit_frozen()'];
        v_tables text[] := array['fm1_settings', 'fm2_settings', 'fm1_branches', 'fm1_job_containers', 'fm1_transitions', 'fm1_activation_folders', 'fm1_audit', 'fm2_items', 'fm2_audit', 'fm1_transfer_attempts', 'fm2_file_checks', 'fm1_boundary_audiences', 'fm1_access_evidence'];
begin
  foreach v_sig in array v_server || v_user || v_owner loop
    v_oid := to_regprocedure(v_sig)::oid;
    if v_oid is null then raise exception 'Row 92 stopped: the expected function % does not exist', v_sig; end if;
    if (select p.proowner from pg_proc p where p.oid = v_oid) <> v_me then raise exception 'Row 92 stopped: % is not owned by the installing role', v_sig; end if;
    v_known := v_known || v_oid;
  end loop;
  for f in select p.oid, p.oid::regprocedure::text sig from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'fm1\_%' or p.proname like 'fm2\_%' or p.proname = 'fm_audit_frozen') and not (p.oid = any (v_known)) loop
    raise exception 'Row 92 stopped: an unexpected function % uses the fm1_/fm2_ name prefix (an extra overload or a foreign object); nothing was changed', f.sig;
  end loop;
  for f in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f') and (c.relname like 'fm1\_%' or c.relname like 'fm2\_%') and not (c.relname = any (v_tables)) loop
    raise exception 'Row 92 stopped: an unexpected relation % uses the fm1_/fm2_ name prefix', f.relname;
  end loop;
  -- nothing foreign may depend on these functions (a view, a policy, a default, or another schema's trigger): dropping or regranting them would break it; only the triggers of this row's own tables are expected
  for f in select p.oid::regprocedure::text sig from pg_depend d join pg_proc p on p.oid = d.refobjid and d.refclassid = 'pg_proc'::regclass
            where p.oid = any (v_known) and d.deptype = 'n' and d.classid <> 'pg_trigger'::regclass loop
    raise exception 'Row 92 stopped: another object depends on %', f.sig;
  end loop;
  foreach v_sig in array v_server || v_user || v_owner loop
    execute format('revoke all on function %s from public, anon, authenticated', to_regprocedure(v_sig));
    if v_has_sr then execute format('revoke all on function %s from service_role', to_regprocedure(v_sig)); end if;
  end loop;
  foreach v_sig in array v_user loop execute format('grant execute on function %s to authenticated', to_regprocedure(v_sig)); end loop;
  if v_has_sr then foreach v_sig in array v_server loop execute format('grant execute on function %s to service_role', to_regprocedure(v_sig)); end loop; end if;
end $$;
