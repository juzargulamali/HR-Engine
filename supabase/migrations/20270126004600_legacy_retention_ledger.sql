-- ROW 134 (LOCAL PROPOSAL, not published, not installed anywhere): D10 the retention ledger for the old storage originals. Two recorded dates (verified reference transition, accepted global write cutover),
-- and ONE report. The clock starts at the LATER of the two; the earliest review is 30 full days later. The report only says whether a review may be held. There is no delete, purge, schedule or
-- bucket change here or anywhere in this row: eligibility is never a decision. Additive and repeat-safe. Owner-only (service role) like the other storage controls.
do $$
begin
  if to_regprocedure('public.file_act_as(uuid)') is null then
    raise exception 'Row 134 stopped: the file integration foundation is not installed, so nothing was changed';
  end if;
end $$;

create table if not exists file_legacy_retention (
  id                     uuid primary key default gen_random_uuid(),
  manifest_hash          text not null check (manifest_hash ~ '^[0-9a-f]{16,128}$'),
  transition_verified_at timestamptz,
  transition_recorded_by uuid references auth.users(id),
  cutover_accepted_at    timestamptz,
  cutover_recorded_by    uuid references auth.users(id),
  created_at             timestamptz not null default now(),
  unique (manifest_hash)
);
alter table file_legacy_retention enable row level security;
revoke all on table file_legacy_retention from public, anon, authenticated, service_role;
grant select, insert, update on table file_legacy_retention to service_role;   -- only the owner's tooling, through the functions below; no policy = no ordinary access

-- The dates only ever move forward once set (a correction is a new manifest), so the clock cannot be shortened by editing a date.
create or replace function file_legacy_retention_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'The retention record cannot be deleted.'; end if;
  if tg_op = 'UPDATE' then
    if new.manifest_hash is distinct from old.manifest_hash then raise exception 'The manifest of a retention record cannot change.'; end if;
    if old.transition_verified_at is not null and new.transition_verified_at is distinct from old.transition_verified_at then raise exception 'The verified transition date is already recorded.'; end if;
    if old.cutover_accepted_at is not null and new.cutover_accepted_at is distinct from old.cutover_accepted_at then raise exception 'The cutover date is already recorded.'; end if;
  end if;
  return new;
end $$;
drop trigger if exists file_legacy_retention_guard on file_legacy_retention;
create trigger file_legacy_retention_guard before update or delete on file_legacy_retention for each row execute function file_legacy_retention_guard();

create or replace function file_legacy_retention_record(p_actor uuid, p_manifest text, p_what text, p_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r file_legacy_retention%rowtype;
begin
  perform file_act_as(p_actor);
  if p_what not in ('transition_verified','cutover_accepted') then raise exception 'Unknown retention fact.'; end if;
  if p_at is null or p_at > now() + interval '5 minutes' then raise exception 'The date cannot be in the future.'; end if;
  insert into file_legacy_retention (manifest_hash) values (p_manifest) on conflict (manifest_hash) do nothing;
  select * into r from file_legacy_retention where manifest_hash = p_manifest for update;
  if p_what = 'transition_verified' then
    if r.transition_verified_at is null then update file_legacy_retention set transition_verified_at = p_at, transition_recorded_by = p_actor where id = r.id; end if;
  else
    if r.cutover_accepted_at is null then update file_legacy_retention set cutover_accepted_at = p_at, cutover_recorded_by = p_actor where id = r.id; end if;
  end if;
  return file_legacy_retention_report(p_actor, p_manifest, jsonb_build_object('changed',0,'unresolved',0,'failed',0,'recovery',0,'holds',0,'copiedNotTransitioned',0));
end $$;

-- The report. `p_findings` is what the verification phase found (counts only); any non-zero count, a missing date, or fewer than 30 full days blocks eligibility. It never changes anything.
create or replace function file_legacy_retention_report(p_actor uuid, p_manifest text, p_findings jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r file_legacy_retention%rowtype; s timestamptz; reasons text[] := '{}'; k text;
begin
  perform file_act_as(p_actor);
  select * into r from file_legacy_retention where manifest_hash = p_manifest;
  if not found then
    return jsonb_build_object('eligible_for_owner_review', false, 'retention_start', null, 'earliest_review', null, 'reasons', jsonb_build_array('reference_transition_not_verified','write_cutover_not_accepted'), 'action', 'none', 'deletes', 0);
  end if;
  if r.transition_verified_at is null then reasons := array_append(reasons, 'reference_transition_not_verified'); end if;
  if r.cutover_accepted_at is null then reasons := array_append(reasons, 'write_cutover_not_accepted'); end if;
  if r.transition_verified_at is not null and r.cutover_accepted_at is not null then
    s := greatest(r.transition_verified_at, r.cutover_accepted_at);
    if now() < s + interval '30 days' then reasons := array_append(reasons, 'thirty_days_not_complete'); end if;
  end if;
  foreach k in array array['changed','unresolved','failed','recovery','holds','copiedNotTransitioned'] loop
    if coalesce((p_findings ->> k)::int, 0) <> 0 then reasons := array_append(reasons, case k when 'changed' then 'changed_items' when 'unresolved' then 'unresolved_items' when 'failed' then 'failed_items' when 'recovery' then 'recovery_in_progress' when 'holds' then 'held_items' else 'copied_not_transitioned' end); end if;
  end loop;
  return jsonb_build_object('eligible_for_owner_review', cardinality(reasons) = 0, 'retention_start', s, 'earliest_review', s + interval '30 days', 'reasons', to_jsonb(reasons), 'action', 'none', 'deletes', 0);
end $$;
revoke all on function file_legacy_retention_record(uuid,text,text,timestamptz), file_legacy_retention_report(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function file_legacy_retention_record(uuid,text,text,timestamptz), file_legacy_retention_report(uuid,text,jsonb) to service_role;
