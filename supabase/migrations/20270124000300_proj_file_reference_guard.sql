-- Projects evidence protection: a file that is still referenced can no longer be removed (ADDITIVE; no historical backfill).
--
-- THE GAP (confirmed in source at b5fb2d10): proj_remove_file refused removal only for the file that is an ACTIVE completion's evidence. A file used as a
-- task output version (file or snapshot), a Tracker link, a received client input, an input event or a plan item picture could be soft-deleted and its stored
-- object then deleted by the action, leaving an approved version pointing at nothing.
--
-- THE FIX lives on the table, so every path is covered (the RPC, any direct call, any later function) and it runs BEFORE the action deletes the bytes (the
-- action only removes the object after the RPC returns):
--   1. proj_files_reference_guard: a BEFORE UPDATE trigger that refuses to set deleted_at while any reference exists.
--   2. proj_file_ref_lock_guard: on every referencing table, a BEFORE INSERT/UPDATE trigger that takes a SHARE lock on the file row and refuses a file that is
--      already removed. The remove path holds the row FOR UPDATE, so a concurrent "attach" and "remove" serialise: one of them loses, never both.
-- Removing ONE association (an unlink) deletes only the link row and is not affected; other uses of the file stay. A file with no reference still removes.
-- Existing decisions are untouched: rows that already point at a removed file stay as they are (they are not backfilled and not rewritten).
--
-- ROLLBACK: drop the two trigger families and the three functions (nothing else depends on them).

create or replace function proj_file_references(p_file_id uuid)
returns text[]
language sql stable security definer
set search_path = public
as $$
  select array_remove(array[
    case when exists (select 1 from proj_completions c where c.file_id = p_file_id and c.reopened_at is null) then 'completion evidence' end,
    case when exists (select 1 from proj_task_output_versions v where v.file_id = p_file_id or v.snapshot_file_id = p_file_id) then 'a task output version' end,
    case when exists (select 1 from proj_trk_file_links l where l.file_id = p_file_id) then 'a Tracker attachment' end,
    case when exists (select 1 from proj_trk_inputs i where i.received_file_id = p_file_id) then 'a received client input' end,
    case when exists (select 1 from proj_trk_input_events e where e.file_id = p_file_id) then 'a client input record' end,
    case when exists (select 1 from proj_dp_items d where d.image_file_id = p_file_id) then 'a plan item picture' end
  ], null);
$$;
revoke all on function proj_file_references(uuid) from public, anon, authenticated;

create or replace function proj_files_reference_guard()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare refs text[];
begin
  if old.deleted_at is null and new.deleted_at is not null then
    refs := proj_file_references(old.id);
    if coalesce(array_length(refs, 1), 0) > 0 then
      raise exception 'This file is still used as %. Remove that first.', array_to_string(refs, ', ') using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists proj_files_reference_guard on proj_files;
create trigger proj_files_reference_guard before update of deleted_at on proj_files for each row execute function proj_files_reference_guard();

create or replace function proj_file_ref_lock_guard()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare col text; fid uuid; gone timestamptz; found_row boolean;
begin
  foreach col in array tg_argv loop
    fid := nullif(to_jsonb(new) ->> col, '')::uuid;
    if fid is null then continue; end if;
    if tg_op = 'UPDATE' and nullif(to_jsonb(old) ->> col, '')::uuid is not distinct from fid then continue; end if;
    select f.deleted_at, true into gone, found_row from proj_files f where f.id = fid for share;
    if not coalesce(found_row, false) or gone is not null then
      raise exception 'That file has been removed' using errcode = '23514';
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists proj_file_ref_lock_guard on proj_completions;
create trigger proj_file_ref_lock_guard before insert or update of file_id on proj_completions for each row execute function proj_file_ref_lock_guard('file_id');
drop trigger if exists proj_file_ref_lock_guard on proj_task_output_versions;
create trigger proj_file_ref_lock_guard before insert or update of file_id, snapshot_file_id on proj_task_output_versions for each row execute function proj_file_ref_lock_guard('file_id', 'snapshot_file_id');
drop trigger if exists proj_file_ref_lock_guard on proj_trk_file_links;
create trigger proj_file_ref_lock_guard before insert or update of file_id on proj_trk_file_links for each row execute function proj_file_ref_lock_guard('file_id');
drop trigger if exists proj_file_ref_lock_guard on proj_trk_inputs;
create trigger proj_file_ref_lock_guard before insert or update of received_file_id on proj_trk_inputs for each row execute function proj_file_ref_lock_guard('received_file_id');
drop trigger if exists proj_file_ref_lock_guard on proj_trk_input_events;
create trigger proj_file_ref_lock_guard before insert or update of file_id on proj_trk_input_events for each row execute function proj_file_ref_lock_guard('file_id');
drop trigger if exists proj_file_ref_lock_guard on proj_dp_items;
create trigger proj_file_ref_lock_guard before insert or update of image_file_id on proj_dp_items for each row execute function proj_file_ref_lock_guard('image_file_id');

-- Trigger functions are never callable through the API.
revoke all on function proj_files_reference_guard(), proj_file_ref_lock_guard() from public, anon, authenticated;
