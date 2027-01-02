-- ROW 133 (LOCAL PROPOSAL, not published, not installed anywhere): D5 read-only file selections for site-only technicians, D7 the external-share ledger (disabled by default).
-- Additive and repeat-safe. Depends on row 132 (proj_file_person_eligible, proj_file_events, deleted_by). Nothing is switched on; nothing runs on a schedule: every expiry is decided when the file is asked for.
do $$
begin
  if to_regprocedure('public.proj_file_person_eligible(uuid)') is null or to_regclass('public.proj_file_events') is null
     or to_regprocedure('public.proj_site_technician_eligible(uuid,uuid)') is null or to_regclass('public.proj_sales_links') is null then
    raise exception 'Row 133 stopped: row 132 (project file governance) is not installed, so nothing was changed';
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- D5. A site-only technician sees only the files the Project Manager picked for THAT assignment, read-only, until the assignment ends. Everything is decided at the moment of the request.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists proj_site_file_grants (
  id            uuid primary key default gen_random_uuid(),
  crew_id       uuid not null references proj_site_crew(id) on delete cascade,
  project_id    uuid not null references proj_projects(id) on delete cascade,
  file_id       uuid not null references proj_files(id),
  expires_at    timestamptz not null,
  granted_by    uuid not null references auth.users(id),
  granted_at    timestamptz not null default now(),
  withdrawn_at  timestamptz,
  withdrawn_by  uuid references auth.users(id),
  constraint proj_site_file_grants_withdrawn check ((withdrawn_at is null) = (withdrawn_by is null))
);
create unique index if not exists uq_proj_site_file_grants_active on proj_site_file_grants(crew_id, file_id) where withdrawn_at is null;
create index if not exists idx_proj_site_file_grants_file on proj_site_file_grants(file_id) where withdrawn_at is null;
alter table proj_site_file_grants enable row level security;
revoke all on table proj_site_file_grants from public, anon, authenticated, service_role;

-- Whether this grant counts right now. Asked at every read and every Open: the assignment has started and not ended (its own schedule, no grace), the expiry has not passed and it is not withdrawn.
create or replace function proj_site_file_grant_live(p_grant_id uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from proj_site_file_grants g
    join proj_site_crew c on c.id = g.crew_id
    join proj_plan_items i on i.id = c.plan_item_id and i.plan = 'site'
    join proj_projects p on p.id = g.project_id
    join proj_files f on f.id = g.file_id
    where g.id = p_grant_id and c.user_id = p_user
      and g.withdrawn_at is null and g.expires_at > now()
      and i.status not in ('done', 'cancelled')
      -- the assignment window is the authoritative schedule in the SITE's own time zone: closed before its start, open at the start, closed at its end; a window that cannot be worked out never opens
      and proj_activity_range(i.id) is not null and lower(proj_activity_range(i.id)) <= now() and upper(proj_activity_range(i.id)) > now()
      and p.status not in ('completed', 'archived')
      and f.deleted_at is null and not f.restricted and f.kind = 'cloud'
      and exists (select 1 from profiles pr where pr.id = p_user and pr.is_active)
      and (proj_site_technician_eligible(p.company_id, p_user) or proj_file_person_eligible(p_user)));
$$;

create or replace function proj_site_file_select(p_crew uuid, p_file_ids uuid[], p_expires_at timestamptz default null, p_baseline uuid[] default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c proj_site_crew; v proj_projects; i proj_plan_items; v_end timestamptz; v_exp timestamptz; v_adding boolean; v_ids uuid[]; v_bad text; v_added integer := 0; v_withdrawn integer := 0;
begin
  perform proj_require_user();
  select * into c from proj_site_crew where id = p_crew;
  if not found then raise exception 'Assignment not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(c.project_id);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager can choose the files for a site assignment' using errcode = '42501'; end if;
  select * into i from proj_plan_items where id = c.plan_item_id;
  v_ids := coalesce((select array_agg(distinct x) from unnest(coalesce(p_file_ids, '{}'::uuid[])) x), '{}'::uuid[]);
  -- D8: choosing MORE files is a write and needs an open project; narrowing the choice (withdrawing access) is always allowed.
  if v.status in ('completed', 'archived') and exists (select 1 from unnest(v_ids) x where not exists (select 1 from proj_site_file_grants g where g.crew_id = c.id and g.file_id = x and g.withdrawn_at is null)) then
    raise exception 'A completed project is read-only. Reopen it first' using errcode = '23514';
  end if;
  if coalesce(array_length(v_ids, 1), 0) > 20 then raise exception 'Choose at most 20 files for one assignment' using errcode = '22023'; end if;
  if proj_dp_active_member(v.id, c.user_id) then raise exception 'This person is on the project team and already has the project''s files' using errcode = '22023'; end if;
  -- an expiry is needed only when files are ADDED (on an open project). Withdrawing or narrowing never needs one and never changes what remains, so it can never extend it.
  v_adding := exists (select 1 from unnest(v_ids) x where not exists (select 1 from proj_site_file_grants g where g.crew_id = c.id and g.file_id = x and g.withdrawn_at is null));
  if v.status not in ('completed', 'archived') then
    v_end := case when proj_activity_range(i.id) is null then null else upper(proj_activity_range(i.id)) end;
    v_exp := coalesce(least(p_expires_at, v_end), v_end, p_expires_at);
    if v_adding then
      if v_exp is null then raise exception 'Choose when access ends: this assignment has no end time' using errcode = '22023'; end if;
      -- selections may be prepared in advance: the limit is 30 days after the later of now and the start of the assignment
      if v_exp <= now() or v_exp > greatest(now(), coalesce(lower(proj_activity_range(i.id)), now())) + interval '30 days' then raise exception 'Access must end within 30 days of the assignment start' using errcode = '22023'; end if;
    end if;
  end if;
  -- only ordinary working files: live, not restricted, a Microsoft file, and not held by a submission, approval, evidence or link
  select string_agg(f.original_name, ', ') into v_bad from unnest(v_ids) x
    left join proj_files f on f.id = x
    where f.id is null or f.project_id <> v.id or f.deleted_at is not null or f.restricted or f.kind <> 'cloud' or f.purpose <> 'document' or coalesce(array_length(proj_file_references(f.id), 1), 0) > 0
          or exists (select 1 from proj_completions cc where cc.file_id = f.id and cc.reopened_at is null);
  if v_bad is not null or exists (select 1 from unnest(v_ids) x where not exists (select 1 from proj_files f where f.id = x and f.project_id = v.id)) then
    raise exception 'Only ordinary working files from this project can be chosen' using errcode = '22023';
  end if;
  -- a screen opened before access was withdrawn cannot silently bring it back: a file the screen showed as chosen that has no current selection now is refused (reload and choose again)
  if p_baseline is not null and exists (select 1 from unnest(v_ids) x where x = any (p_baseline) and not exists (select 1 from proj_site_file_grants g where g.crew_id = c.id and g.file_id = x and g.withdrawn_at is null)) then
    raise exception 'The files chosen for this person changed since this screen was opened. Reload and choose again' using errcode = '22023';
  end if;
  update proj_site_file_grants set withdrawn_at = now(), withdrawn_by = auth.uid()
   where crew_id = c.id and withdrawn_at is null and not (file_id = any (v_ids));
  get diagnostics v_withdrawn = row_count;
  -- RETAINED selections keep their own deadline: saving never rewrites it to the assignment end and never extends or revives it (an expired one stays expired). Only a SHORTER limit applies: an explicit earlier
  -- end, or an assignment that now ends sooner. New selections (below) take the earlier of the explicit end and the assignment end.
  if v.status not in ('completed', 'archived') and (p_expires_at is not null or v_end is not null) then
    update proj_site_file_grants set expires_at = least(expires_at, coalesce(p_expires_at, expires_at), coalesce(v_end, expires_at))
     where crew_id = c.id and withdrawn_at is null and file_id = any (v_ids) and expires_at > least(expires_at, coalesce(p_expires_at, expires_at), coalesce(v_end, expires_at));
  end if;
  insert into proj_site_file_grants (crew_id, project_id, file_id, expires_at, granted_by)
    select c.id, v.id, x, v_exp, auth.uid() from unnest(v_ids) x
    where v_exp is not null and not exists (select 1 from proj_site_file_grants g where g.crew_id = c.id and g.file_id = x and g.withdrawn_at is null);
  get diagnostics v_added = row_count;
  if v_added > 0 or v_withdrawn > 0 then
    insert into proj_file_events (project_id, actor_id, event, detail) values (v.id, auth.uid(), 'site_selection_set', jsonb_build_object('crew_id', c.id, 'added', v_added, 'withdrawn', v_withdrawn));
  end if;
  return jsonb_build_object('added', v_added, 'withdrawn', v_withdrawn, 'expires_at', v_exp);
end $$;

create or replace function proj_site_file_selection(p_crew uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c proj_site_crew;
begin
  perform proj_require_user();
  select * into c from proj_site_crew where id = p_crew;
  if not found or not proj_can_manage(c.project_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('file_id', g.file_id, 'name', f.original_name, 'expires_at', g.expires_at) order by f.original_name)
                    from proj_site_file_grants g join proj_files f on f.id = g.file_id where g.crew_id = c.id and g.withdrawn_at is null), '[]'::jsonb);
end $$;

-- The technician's own short list: only what is valid right now. No table is opened to them.
create or replace function proj_my_site_files()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform proj_require_user();
  return coalesce((select jsonb_agg(jsonb_build_object('file_id', f.id, 'name', f.original_name, 'activity', i.title, 'project_name', p.name, 'expires_at', least(g.expires_at, coalesce(upper(proj_activity_range(i.id)), g.expires_at))) order by i.title, f.original_name)
                    from proj_site_file_grants g join proj_site_crew c on c.id = g.crew_id join proj_plan_items i on i.id = c.plan_item_id join proj_files f on f.id = g.file_id join proj_projects p on p.id = g.project_id
                    where c.user_id = auth.uid() and proj_site_file_grant_live(g.id, auth.uid())), '[]'::jsonb);
end $$;

-- The one door for a technician to one file's identity (same shape as proj_cloud_file_open), read-only by construction: the server then issues a view-only temporary address.
create or replace function proj_site_file_open(p_file uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare f proj_files; w file_workspaces; v_grant uuid;
begin
  if auth.uid() is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  select g.id into v_grant from proj_site_file_grants g join proj_site_crew c on c.id = g.crew_id
   where g.file_id = p_file and c.user_id = auth.uid() and proj_site_file_grant_live(g.id, auth.uid()) limit 1;
  if v_grant is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into f from proj_files where id = p_file and kind = 'cloud' and deleted_at is null;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  -- The technician has no Projects access of their own, so the caller-based pilot gate is not asked; the owner's company switches and the record's place in the list still are.
  if not file_cloud_company_on((select pr.company_id from proj_projects pr where pr.id = f.project_id))
     or not file_pilot_scope_active((select pr.company_id from proj_projects pr where pr.id = f.project_id), 'project', f.project_id) then
    raise exception 'The Microsoft file integration is switched off for this record' using errcode = '23514';
  end if;
  select * into w from file_workspaces where id = f.cloud_workspace_id;
  return jsonb_build_object('file_id', f.id, 'project_id', f.project_id, 'name', f.original_name, 'size', f.size_bytes, 'tenant_ref', w.tenant_ref, 'site_ref', w.site_ref, 'drive_ref', w.drive_ref,
                            'item_id', f.cloud_item_id, 'revision', f.cloud_revision, 'etag', f.cloud_etag, 'read_only', true);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- D7. External sharing: a ledger and the rules in front of it. Off by default for every company; only the owner pack can turn it on. No function here can switch it on.
-- ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists file_external_sharing_settings (
  company_id         uuid primary key references companies(id),
  enabled            boolean not null default false,
  policy_verified_at timestamptz,            -- set by the owner pack after the site's own policy is confirmed to bind recipients, expire and revoke
  updated_by         uuid references auth.users(id),
  updated_at         timestamptz not null default now(),
  constraint file_external_sharing_verified check (not enabled or policy_verified_at is not null)
);
alter table file_external_sharing_settings enable row level security;
revoke all on table file_external_sharing_settings from public, anon, authenticated, service_role;

create table if not exists proj_file_share_authorised (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references proj_projects(id) on delete cascade,
  user_id       uuid not null references auth.users(id),
  authorised_by uuid not null references auth.users(id),
  authorised_at timestamptz not null default now(),
  removed_at    timestamptz
);
create unique index if not exists uq_proj_file_share_authorised on proj_file_share_authorised(project_id, user_id) where removed_at is null;
alter table proj_file_share_authorised enable row level security;
revoke all on table proj_file_share_authorised from public, anon, authenticated, service_role;

-- Restricted history: recipient details live here only, never in a general log or event.
create table if not exists proj_file_shares (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references proj_projects(id) on delete cascade,
  file_id           uuid not null references proj_files(id),
  revision          text not null,                       -- the reviewed revision the recipient is shown
  recipient         text not null check (recipient = lower(btrim(recipient)) and recipient ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(recipient) <= 200),
  issued_by         uuid not null references auth.users(id),
  issued_at         timestamptz not null default now(),
  expires_at        timestamptz not null check (expires_at > issued_at),
  idempotency_key   text not null check (length(idempotency_key) between 8 and 100),
  status            text not null default 'pending' check (status in ('pending', 'active', 'withdrawn', 'failed')),
  failure_reason    text check (failure_reason is null or length(failure_reason) <= 120),
  provider_ref      text check (provider_ref is null or length(provider_ref) <= 400),      -- opaque provider permission/copy reference; never a reusable address
  revoke_pending    boolean not null default false,
  withdrawn_at      timestamptz,
  withdrawn_by      uuid references auth.users(id),
  withdrawn_reason  text check (withdrawn_reason is null or length(withdrawn_reason) <= 60),
  replaces          uuid references proj_file_shares(id),
  unique (idempotency_key)
);
create index if not exists idx_proj_file_shares_file on proj_file_shares(file_id);
alter table proj_file_shares enable row level security;
revoke all on table proj_file_shares from public, anon, authenticated, service_role;

-- The caller (the trusted server acts as the signed-in person) may share files of this project: its Project Manager, or a Sales employee of the record the Project Manager has explicitly authorised.
create or replace function proj_file_share_allowed(p_project uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and (
    proj_can_manage(p_project)
    or (proj_file_person_eligible(auth.uid()) and exists (select 1 from proj_file_share_authorised a join proj_sales_links l on l.project_id = a.project_id and l.user_id = a.user_id and l.removed_at is null
               where a.project_id = p_project and a.user_id = auth.uid() and a.removed_at is null)));
$$;

create or replace function proj_file_share_authorise(p_project uuid, p_user uuid, p_active boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v proj_projects;
begin
  perform proj_require_user();
  v := proj_lock_project(p_project);
  if not proj_can_manage(v.id) then raise exception 'Only the Project Manager can allow someone to share files' using errcode = '42501'; end if;
  if p_active then
    if not exists (select 1 from proj_sales_links l where l.project_id = v.id and l.user_id = p_user and l.removed_at is null) or not proj_file_person_eligible(p_user) then
      raise exception 'Only a Sales employee linked to this project can be allowed to share its files' using errcode = '22023';
    end if;
    insert into proj_file_share_authorised (project_id, user_id, authorised_by) select v.id, p_user, auth.uid()
      where not exists (select 1 from proj_file_share_authorised a where a.project_id = v.id and a.user_id = p_user and a.removed_at is null);
    return jsonb_build_object('outcome', 'allowed');
  end if;
  update proj_file_share_authorised set removed_at = now() where project_id = v.id and user_id = p_user and removed_at is null;
  return jsonb_build_object('outcome', 'removed');
end $$;

-- 1. Begin: checks everything BEFORE the provider is asked. A repeat with the same key returns the same share (no second invitation). Expiry counts from issue; 7 days unless fewer are asked.
create or replace function proj_file_share_begin(p_actor uuid, p_file uuid, p_recipient text, p_key text, p_days integer default 7)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare f proj_files; v proj_projects; s proj_file_shares; r text := lower(btrim(coalesce(p_recipient, '')));
begin
  perform file_act_as(p_actor);
  select * into s from proj_file_shares where idempotency_key = p_key;
  if found then
    if s.issued_by <> p_actor or s.file_id <> p_file or s.recipient <> r then raise exception 'That request key was used for something else' using errcode = '22023'; end if;
    return jsonb_build_object('share_id', s.id, 'repeat', true, 'status', s.status, 'revision', s.revision, 'expires_at', s.expires_at, 'provider_ref', s.provider_ref);
  end if;
  select * into f from proj_files where id = p_file;
  if not found or f.deleted_at is not null then raise exception 'File not found' using errcode = 'P0002'; end if;
  v := proj_lock_project(f.project_id);
  if not proj_file_share_allowed(v.id) then raise exception 'Only the Project Manager or a Sales employee they have allowed can share files outside the company' using errcode = '42501'; end if;
  if not exists (select 1 from file_external_sharing_settings x where x.company_id = v.company_id and x.enabled and x.policy_verified_at is not null) then
    raise exception 'Sharing files outside the company is not switched on' using errcode = '55000';
  end if;
  perform proj_require_open_project(v);
  if f.kind <> 'cloud' or f.restricted or f.purpose <> 'document' or coalesce(array_length(proj_file_references(f.id), 1), 0) > 0
     or exists (select 1 from proj_completions c where c.file_id = f.id and c.reopened_at is null) then
    raise exception 'This file cannot be shared outside the company' using errcode = '22023';
  end if;
  if r !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(r) > 200 then raise exception 'Enter one valid e-mail address' using errcode = '22023'; end if;
  if p_key is null or length(p_key) not between 8 and 100 then raise exception 'The request could not be identified' using errcode = '22023'; end if;
  if p_days is null or p_days not between 1 and 30 then raise exception 'Choose between 1 and 30 days' using errcode = '22023'; end if;
  -- an equivalent share that is already in place is REUSED, not repeated: same file, same recipient, the same exact revision, view-only, still current and not being withdrawn. Eligibility was just re-checked above.
  -- Nothing is sent again, the end date is not moved and another version is never put behind an old link. An unfinished request of the SAME issuer is resumed (a reload or a lost answer), never borrowed from someone else.
  select * into s from proj_file_shares x
   where x.file_id = f.id and x.recipient = r and x.revision = f.cloud_revision and x.expires_at > now() and not x.revoke_pending
     and (x.status = 'active' or (x.status = 'pending' and x.issued_by = p_actor))
   order by (x.status = 'active') desc, x.issued_at desc limit 1;
  if found then
    return jsonb_build_object('share_id', s.id, 'repeat', true, 'reused', s.status = 'active', 'status', s.status, 'revision', s.revision, 'expires_at', s.expires_at, 'provider_ref', s.provider_ref);
  end if;
  -- only shares that are still current take one of the ten places: an expired one keeps its history entry but no slot (derived at read time, no cleanup job)
  if (select count(*) from proj_file_shares x where x.file_id = f.id and x.status in ('pending', 'active') and x.expires_at > now()) >= 10 then raise exception 'This file already has the most shares allowed' using errcode = '53400'; end if;
  insert into proj_file_shares (project_id, file_id, revision, recipient, issued_by, expires_at, idempotency_key)
  values (v.id, f.id, f.cloud_revision, r, p_actor, now() + make_interval(days => p_days), p_key) returning * into s;
  return jsonb_build_object('share_id', s.id, 'repeat', false, 'status', s.status, 'revision', s.revision, 'expires_at', s.expires_at, 'provider_ref', null);
end $$;

-- 1b. Record the provider reference the moment the link exists, BEFORE anything else is asked of the provider. A lost answer afterwards leaves a pending share that already points at its link: the retry
-- reads that link back and finishes or revokes it, and if the share is never finished the link is on the revoke list (revoke_pending), never untracked. A null reference clears it after a verified revoke.
create or replace function proj_file_share_note_ref(p_actor uuid, p_share uuid, p_ref text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform file_act_as(p_actor);
  update proj_file_shares set provider_ref = left(p_ref, 400), revoke_pending = (p_ref is not null) where id = p_share and issued_by = p_actor and status = 'pending';
end $$;

-- 2. Confirm: success only when the provider proved all three controls. Otherwise the share is marked failed with the honest reason and nothing is shown as shared.
create or replace function proj_file_share_confirm(p_actor uuid, p_share uuid, p_provider_ref text, p_recipient_bound boolean, p_expiry_enforced boolean, p_revocable boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s proj_file_shares;
begin
  perform file_act_as(p_actor);
  select * into s from proj_file_shares where id = p_share for update;
  if not found or s.issued_by <> p_actor then raise exception 'Share not found' using errcode = 'P0002'; end if;
  if s.status = 'active' then return jsonb_build_object('outcome', 'active'); end if;
  if s.status <> 'pending' then return jsonb_build_object('outcome', s.status); end if;
  if coalesce(p_recipient_bound, false) and coalesce(p_expiry_enforced, false) and coalesce(p_revocable, false) and p_provider_ref is not null then
    update proj_file_shares set status = 'active', provider_ref = left(p_provider_ref, 400), revoke_pending = false where id = s.id;
    return jsonb_build_object('outcome', 'active');
  end if;
  update proj_file_shares set status = 'failed', failure_reason = case when not coalesce(p_recipient_bound, false) then 'recipient_not_bound' when not coalesce(p_expiry_enforced, false) then 'expiry_not_enforced'
                                                                       when not coalesce(p_revocable, false) then 'not_revocable' else 'no_provider_reference' end,
         revoke_pending = (p_provider_ref is not null), provider_ref = left(p_provider_ref, 400) where id = s.id;
  return jsonb_build_object('outcome', 'failed');
end $$;

create or replace function proj_file_share_fail(p_actor uuid, p_share uuid, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform file_act_as(p_actor);
  update proj_file_shares set status = 'failed', failure_reason = left(coalesce(p_reason, 'provider_error'), 120) where id = p_share and issued_by = p_actor and status = 'pending';
end $$;

-- Other links to the same person for the same file that still work (active and not past their end): ending one link never says that access ended while another one remains.
create or replace function proj_file_share_others(p_share uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('others_active', count(o.*), 'others_end', max(o.expires_at))
    from proj_file_shares s join proj_file_shares o on o.file_id = s.file_id and o.recipient = s.recipient and o.id <> s.id and o.status = 'active' and o.expires_at > now()
   where s.id = p_share;
$$;

-- 3. Withdraw: the issuer, a manager or the Project Manager may end a share; the server then asks the provider to revoke and calls proj_file_share_revoked.
create or replace function proj_file_share_withdraw(p_actor uuid, p_share uuid, p_reason text default 'withdrawn')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s proj_file_shares;
begin
  perform file_act_as(p_actor);
  select * into s from proj_file_shares where id = p_share for update;
  if not found then raise exception 'Share not found' using errcode = 'P0002'; end if;
  if not (s.issued_by = p_actor or proj_can_manage(s.project_id)) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if s.status in ('withdrawn', 'failed') then return jsonb_build_object('outcome', s.status, 'provider_ref', s.provider_ref, 'revoke_pending', s.revoke_pending) || proj_file_share_others(s.id); end if;
  update proj_file_shares set status = 'withdrawn', withdrawn_at = now(), withdrawn_by = p_actor, withdrawn_reason = left(coalesce(p_reason, 'withdrawn'), 60), revoke_pending = (s.provider_ref is not null) where id = s.id;
  insert into proj_file_events (project_id, file_id, actor_id, event, detail) values (s.project_id, s.file_id, p_actor, 'share_withdrawn', jsonb_build_object('share_id', s.id));
  return jsonb_build_object('outcome', 'withdrawn', 'provider_ref', s.provider_ref, 'revoke_pending', s.provider_ref is not null) || proj_file_share_others(s.id);
end $$;

create or replace function proj_file_share_revoked(p_actor uuid, p_share uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform file_act_as(p_actor);
  update proj_file_shares set revoke_pending = false where id = p_share and status in ('withdrawn', 'failed') and (issued_by = p_actor or proj_can_manage(project_id));
end $$;

-- What a person sees for a file: derived at read time, so an expired share is shown as ended without any scheduled work. No address is ever stored or returned here.
create or replace function proj_file_shares_list(p_file uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare f proj_files;
begin
  perform proj_require_user();
  select * into f from proj_files where id = p_file;
  if not found or not (proj_can_manage(f.project_id) or proj_file_share_allowed(f.project_id)) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('share_id', s.id, 'recipient', s.recipient, 'revision', s.revision, 'issued_at', s.issued_at, 'expires_at', s.expires_at,
                     'state', case when s.status = 'active' and s.expires_at <= now() then 'expired' else s.status end, 'revoke_pending', s.revoke_pending) order by s.issued_at desc)
                    from proj_file_shares s where s.file_id = f.id), '[]'::jsonb);
end $$;

-- A removed file ends its shares (they are never revived by a restore), and so does a change of who may share: the server then revokes each pending one at the provider.
create or replace function proj_files_end_shares()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.deleted_at is null and new.deleted_at is not null then
    update proj_file_shares set status = 'withdrawn', withdrawn_at = now(), withdrawn_reason = 'file_removed', revoke_pending = (provider_ref is not null)
     where file_id = new.id and status in ('pending', 'active');
    update proj_site_file_grants set withdrawn_at = now(), withdrawn_by = coalesce(new.deleted_by, auth.uid(), new.uploaded_by) where file_id = new.id and withdrawn_at is null;
  end if;
  return new;
end $$;
drop trigger if exists trg_proj_files_end_shares on proj_files;
create trigger trg_proj_files_end_shares after update of deleted_at on proj_files for each row execute function proj_files_end_shares();

-- The shares the server still has to revoke at the provider (after a lost answer or a removal): an explicit retry list, not a scheduled job.
create or replace function proj_file_shares_to_revoke(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform file_act_as(p_actor);
  return coalesce((select jsonb_agg(jsonb_build_object('share_id', s.id, 'provider_ref', s.provider_ref))
                    from proj_file_shares s where s.revoke_pending and s.provider_ref is not null and (s.issued_by = p_actor or proj_can_manage(s.project_id))), '[]'::jsonb);
end $$;

revoke all on function proj_site_file_grant_live(uuid, uuid), proj_files_end_shares(), proj_file_share_others(uuid) from public, anon, authenticated;
revoke all on function proj_file_share_allowed(uuid) from public, anon;
grant execute on function proj_file_share_allowed(uuid) to authenticated;
revoke all on function proj_site_file_select(uuid, uuid[], timestamptz, uuid[]), proj_site_file_selection(uuid), proj_my_site_files(), proj_site_file_open(uuid), proj_file_share_authorise(uuid, uuid, boolean), proj_file_shares_list(uuid) from public, anon;
grant execute on function proj_site_file_select(uuid, uuid[], timestamptz, uuid[]), proj_site_file_selection(uuid), proj_my_site_files(), proj_site_file_open(uuid), proj_file_share_authorise(uuid, uuid, boolean), proj_file_shares_list(uuid) to authenticated;
revoke all on function proj_file_share_begin(uuid, uuid, text, text, integer), proj_file_share_confirm(uuid, uuid, text, boolean, boolean, boolean), proj_file_share_fail(uuid, uuid, text),
                       proj_file_share_withdraw(uuid, uuid, text), proj_file_share_revoked(uuid, uuid), proj_file_shares_to_revoke(uuid), proj_file_share_note_ref(uuid, uuid, text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function proj_file_share_begin(uuid, uuid, text, text, integer), proj_file_share_confirm(uuid, uuid, text, boolean, boolean, boolean), proj_file_share_fail(uuid, uuid, text),
                              proj_file_share_withdraw(uuid, uuid, text), proj_file_share_revoked(uuid, uuid), proj_file_shares_to_revoke(uuid), proj_file_share_note_ref(uuid, uuid, text) to service_role;
  end if;
end $$;
revoke all on function proj_files_end_shares() from public, anon, authenticated;
