-- Batch 2, row 101 (additive; replaces functions only, no table or data change).
--   INVOPS-01: a warehouse operator can no longer mark a unit missing or retire it by naming their own warehouse when the unit belongs to another one.
--   INVOPS-04 / NEW-V4: inv_transfer_receive no longer treats a missing, null or empty line list as "receive everything". Everything is asked for explicitly with {"all": true};
--     a partial arrival lists what arrived, and the rest stays in transit on the same transfer until it is received (once).
-- Rollback / forward recovery: re-apply the previous definitions from 20261201000300_inv_stock_functions.sql and 20270126001200_equipment_single_demand.sql; nothing is stored differently.

create or replace function inv_adjust_stock(p_company_id uuid, p_location_id uuid, p_key text, p_action text, p_lines jsonb, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  l inv_locations; h jsonb; v_mid uuid; e jsonb; u inv_units; i inv_items; t record; v_seen uuid[] := '{}'; v_reason text; v_kind text;
  v_qty numeric; v_cond text; v_bin uuid; v_dest uuid; v_net numeric; v_free numeric; v_out jsonb := '[]'::jsonb; v_rental uuid; v_res text; v_was text;
begin
  perform inv_ctx(p_company_id);
  l := inv_loc(p_company_id, p_location_id);
  perform inv_lines_array(p_lines);
  if p_action is null or p_action not in ('missing', 'found', 'retire') then raise exception 'The action is missing, found or retire' using errcode = '22023'; end if;
  v_reason := inv_nonblank(p_reason, 'Say why (a reason is needed for every adjustment)');
  v_kind := 'adjust_' || case p_action when 'retire' then 'retire' else p_action end;
  h := inv_begin_movement(p_company_id, v_kind, p_key, jsonb_build_object('location', p_location_id, 'action', p_action, 'lines', p_lines, 'reason', v_reason),
         jsonb_build_object('from_location_id', l.id, 'reason', v_reason, 'note', v_reason));
  if (h->>'replay')::boolean then return h->'result'; end if;
  v_mid := (h->>'movement_id')::uuid;
  perform inv_lock_lines(p_lines);
  for e in select x from jsonb_array_elements(p_lines) x loop
    v_bin := nullif(e->>'bin_id', '')::uuid;
    perform inv_check_bin(v_bin, l.id);
    if nullif(e->>'unit_id', '') is not null then
      u := inv_unit_lock((e->>'unit_id')::uuid);
      if u.id = any (v_seen) then raise exception '% is listed twice', u.code using errcode = '22023'; end if;
      v_seen := v_seen || u.id;
      if u.company_id <> p_company_id then raise exception '% belongs to another company', u.code using errcode = '23514'; end if;
      -- Scope (INVOPS-01): marking a unit missing or retiring it is done by the warehouse it belongs to. Naming your own warehouse is no way to act on another one's unit.
      if p_action in ('missing', 'retire') and u.location_id is null and not inv_is_founder(p_company_id) then
        raise exception '% has no warehouse recorded, so only a founder can mark it missing or retire it', u.code using errcode = '42501';
      end if;
      if p_action in ('missing', 'retire') and u.location_id is not null and u.location_id <> l.id then
        raise exception '% belongs to another warehouse (%). Only staff at that warehouse, or a founder choosing it, can mark it missing or retire it', u.code,
          coalesce((select x.name from inv_locations x where x.id = u.location_id), 'another location') using errcode = '42501';
      end if;
      if u.lifecycle = 'draft' then raise exception '% has not been confirmed yet. Count it first', u.code using errcode = '23514'; end if;
      if u.custody_kind = 'kit' then raise exception '% is packed in a kit. Unpack it first', u.code using errcode = '23514'; end if;
      v_was := u.custody_kind;
      if p_action = 'missing' then
        if u.lifecycle <> 'active' then raise exception '% is already %', u.code, u.lifecycle using errcode = '23514'; end if;
        update inv_units set lifecycle = 'missing', version = version + 1 where id = u.id;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, v_was, 'adjustment', p_from_loc => case when v_was = 'warehouse' then u.location_id end,
                       p_from_bin => u.bin_id, p_from_emp => u.employee_id, p_from_proj => u.project_id, p_cond_from => u.condition, p_note => v_reason);
        if v_was = 'employee' then perform inv_mirror_legacy(u.id); end if;
      elsif p_action = 'found' then
        if u.lifecycle <> 'missing' then raise exception '% is not recorded as missing', u.code using errcode = '23514'; end if;
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), 'needs_inspection'));
        perform inv_unit_move(u.id, 'warehouse', l.id, v_bin, p_condition => v_cond);
        update inv_units set lifecycle = 'active' where id = u.id;
        -- Found at a warehouse other than the one the unit belonged to (its location while it was out or missing): counted once where it is, and the home it had is kept
        -- until a deliberate transfer, exactly as for a project return received elsewhere. The warehouse the person acts for was already checked by inv_loc above.
        if u.location_id is not null and u.location_id <> l.id then
          update inv_units set home_location_id = coalesce(home_location_id, u.location_id) where id = u.id;
        end if;
        -- A unit found back in the warehouse that was out on a project is back: close its reservation once (never twice), so custody, the reservation and the project's
        -- outstanding count agree, and the request can finish.
        if v_was = 'project' and u.project_id is not null then
          perform inv_reservation_return(u.project_id, u.item_id, u.id, 1);
          perform inv_refresh_project_requests(u.project_id);
        end if;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, 'adjustment', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_cond_from => u.condition, p_cond_to => v_cond, p_note => v_reason);
        if v_was = 'employee' then perform inv_mirror_legacy(u.id); end if;
        v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'condition', v_cond, 'available', v_cond in ('good', 'fair'));
        continue;
      else
        if u.lifecycle = 'retired' then raise exception '% is already retired', u.code using errcode = '23514'; end if;
        if u.lifecycle = 'active' and v_was not in ('warehouse', 'repair') then
          raise exception '% is % . Bring it back before retiring it', u.code, inv_custody_words(v_was) using errcode = '23514';
        end if;
        if exists (select 1 from inv_units k where k.in_kit_id = u.id) or exists (select 1 from inv_balances b where b.kit_unit_id = u.id and b.qty > 0) then
          raise exception '% still has items packed in it. Unpack the kit first', u.code using errcode = '23514';
        end if;
        v_res := inv_unit_reserved_by(u.id, now(), null);
        if v_res is not null then raise exception '% is reserved for %. Release that reservation first', u.code, v_res using errcode = '23514'; end if;
        update inv_units set lifecycle = 'retired', retired_at = now(), version = version + 1 where id = u.id;
        perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, case when u.lifecycle = 'missing' then 'adjustment' else v_was end, 'adjustment',
                       p_from_loc => case when v_was = 'warehouse' then u.location_id end, p_from_bin => u.bin_id, p_cond_from => u.condition, p_note => v_reason);
      end if;
      v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'lifecycle', case p_action when 'missing' then 'missing' else 'retired' end);
    else
      i := inv_get_item(nullif(e->>'item_id', '')::uuid);
      if i.company_id <> p_company_id then raise exception '% belongs to another company', i.name using errcode = '23514'; end if;
      if i.tracking not in ('quantity', 'consumable') then raise exception '% is adjusted unit by unit', i.name using errcode = '23514'; end if;
      v_qty := inv_check_qty(i.id, (e->>'qty')::numeric);
      v_rental := nullif(e->>'rental_id', '')::uuid;
      if p_action = 'found' then
        select coalesce(sum(case m.kind when 'adjust_missing' then ln.qty when 'adjust_found' then -ln.qty else 0 end), 0) into v_net
          from inv_movement_lines ln join inv_movements m on m.id = ln.movement_id
         where ln.item_id = i.id and m.company_id = p_company_id and m.kind in ('adjust_missing', 'adjust_found');
        if v_qty > v_net then raise exception 'Only % of % has been recorded as missing, so no more than that can be found', trim_scale(v_net), i.name using errcode = '23514'; end if;
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), 'needs_inspection'), true);
        v_dest := inv_bal_ensure(i.company_id, i.id, 'warehouse', v_cond, l.id, v_bin);
        perform inv_bal_change(v_dest, v_qty);
        perform inv_ml(v_mid, p_company_id, i.id, null, v_qty, 'adjustment', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_to_bal => v_dest, p_cond_to => v_cond, p_note => v_reason);
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty, 'condition', v_cond, 'available', v_cond = 'good');
      else
        v_cond := nullif(e->>'condition', '');
        if v_cond is not null then perform inv_valid_condition(v_cond, true); end if;
        if p_action = 'retire' and coalesce(v_cond, 'good') = 'good' then
          v_free := inv_qty_free(i.id, l.id, now(), null, null, v_rental is not null);
          if v_qty > v_free and v_cond = 'good' then
            raise exception 'Only % of % is not promised to upcoming requests, so no more than that can be written off', trim_scale(v_free), i.name using errcode = '23514';
          end if;
        end if;
        for t in select * from inv_take_qty(i.id, v_qty, 'warehouse', l.id, v_bin, p_condition => v_cond, p_rental => v_rental,
                                             p_rentals => case when v_rental is null then 'owned' else 'only' end, p_where => 'on the shelf here') loop
          perform inv_bal_change(t.balance_id, -t.taken);
          perform inv_ml(v_mid, p_company_id, i.id, null, t.taken, 'warehouse', 'adjustment', p_from_loc => l.id, p_from_bin => t.bin_id, p_from_bal => t.balance_id,
                         p_cond_from => t.condition, p_note => v_reason);
        end loop;
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty);
      end if;
    end if;
  end loop;
  return inv_finish_movement(p_company_id, p_key, jsonb_build_object('action', p_action, 'lines', v_out));
end;
$$;

create or replace function inv_transfer_receive(p_company_id uuid, p_transfer_id uuid, p_key text, p_lines jsonb default null, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  tr inv_transfers; lt inv_locations; lf inv_locations; h jsonb; v_mid uuid; e jsonb; u inv_units; i inv_items; t record; r record;
  v_lines jsonb; v_seen uuid[] := '{}'; v_cond text; v_bin uuid; v_qty numeric; v_rental uuid; v_dest uuid; v_out jsonb := '[]'::jsonb; v_left integer;
  v_status text; v_sigs text[] := '{}'; v_sig text;
begin
  perform inv_ctx(p_company_id);
  select * into tr from inv_transfers where id = p_transfer_id;
  if tr.id is null then raise exception 'Transfer not found' using errcode = 'P0002'; end if;
  lt := inv_loc(p_company_id, tr.to_location_id);
  select * into lf from inv_locations where id = tr.from_location_id;
  h := inv_begin_movement(p_company_id, 'transfer_receive', p_key,
         jsonb_build_object('transfer', p_transfer_id, 'lines', p_lines, 'note', p_note),
         jsonb_build_object('transfer_id', tr.id, 'from_location_id', tr.from_location_id, 'to_location_id', lt.id, 'note', p_note));
  if (h->>'replay')::boolean then return h->'result'; end if;
  v_mid := (h->>'movement_id')::uuid;
  select * into tr from inv_transfers where id = p_transfer_id for update;
  if tr.status <> 'in_transit' then raise exception 'Transfer % is already %', tr.code, tr.status using errcode = '23514'; end if;
  -- NEW-V4: receiving everything has to be asked for. A missing, null or empty list is never "everything": it is refused, so a blank form or a half-built call cannot
  -- close a transfer. "Everything" is the explicit {"all": true}; a partial arrival is the list of what arrived.
  if p_lines is null or p_lines = '[]'::jsonb or p_lines = 'null'::jsonb then
    raise exception 'Say what arrived: list the items and quantities received, or choose to receive everything that is still in transit' using errcode = '22023';
  end if;
  if jsonb_typeof(p_lines) = 'object' then
    if p_lines is distinct from '{"all": true}'::jsonb then raise exception 'To receive everything, send exactly {"all": true}; otherwise list what arrived' using errcode = '22023'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('unit_id', x.id)), '[]'::jsonb) into v_lines from inv_units x
     where x.transfer_id = tr.id and x.custody_kind = 'transit' and x.lifecycle = 'active';
    select v_lines || coalesce(jsonb_agg(jsonb_build_object('item_id', b.item_id, 'qty', b.qty, 'from_condition', b.condition, 'condition', b.condition, 'rental_id', b.rental_id)), '[]'::jsonb) into v_lines
      from inv_balances b where b.transfer_id = tr.id and b.holder_kind = 'transit' and b.qty > 0;
  else
    v_lines := p_lines;
  end if;
  perform inv_lines_array(v_lines);
  perform inv_lock_lines(v_lines);
  for e in select x from jsonb_array_elements(v_lines) x loop
    v_bin := nullif(e->>'bin_id', '')::uuid;
    perform inv_check_bin(v_bin, lt.id);
    if nullif(e->>'unit_id', '') is not null then
      u := inv_unit_lock((e->>'unit_id')::uuid);
      if u.id = any (v_seen) then raise exception '% is listed twice', u.code using errcode = '22023'; end if;
      v_seen := v_seen || u.id;
      if u.custody_kind <> 'transit' or u.transfer_id is distinct from tr.id then
        raise exception '% is not part of transfer % (it is %)', u.code, tr.code, inv_custody_words(u.custody_kind) using errcode = '23514';
      end if;
      v_cond := inv_valid_condition(coalesce(e->>'condition', u.condition));
      perform inv_unit_move(u.id, 'warehouse', lt.id, v_bin, p_condition => v_cond);
      update inv_units set home_location_id = null where id = u.id;   -- a deliberate transfer makes the receiving warehouse the home
      perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, 'transit', 'warehouse', p_from_loc => tr.from_location_id, p_to_loc => lt.id, p_to_bin => v_bin,
                     p_cond_from => u.condition, p_cond_to => v_cond, p_note => e->>'note');
      v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'condition', v_cond, 'available', v_cond in ('good', 'fair'));
    else
      i := inv_get_item(nullif(e->>'item_id', '')::uuid);
      v_qty := inv_check_qty(i.id, (e->>'qty')::numeric);
      v_rental := nullif(e->>'rental_id', '')::uuid;
      -- A counted line repeated EXACTLY (same item, quantity, condition before and after, shelf, rental and note) is a double entry, not a second batch: refused, so a double click or
      -- a pasted row cannot receive twice what was meant once, even when enough is in transit for both. A different quantity, condition, shelf or rental is a real, separate line.
      v_sig := concat_ws('|', i.id::text, trim_scale(v_qty)::text, coalesce(nullif(e->>'from_condition', ''), '-'), coalesce(nullif(e->>'condition', ''), '-'), coalesce(v_bin::text, '-'), coalesce(v_rental::text, '-'), coalesce(btrim(e->>'note'), ''));
      if v_sig = any (v_sigs) then
        raise exception '% is listed twice with the same quantity and condition. Nothing was received: list it once, or change the condition, shelf or quantity if these are different batches', i.name using errcode = '22023';
      end if;
      v_sigs := v_sigs || v_sig;
      for t in select * from inv_take_qty(i.id, v_qty, 'transit', p_transfer => tr.id, p_condition => nullif(e->>'from_condition', ''), p_rental => v_rental,
                                           p_rentals => case when v_rental is null then 'any' else 'only' end, p_where => 'in transit on ' || tr.code) loop
        v_cond := inv_valid_condition(coalesce(nullif(e->>'condition', ''), t.condition), true);
        v_dest := inv_bal_ensure(i.company_id, i.id, 'warehouse', v_cond, lt.id, v_bin, p_rental => t.rental_id);
        perform inv_bal_change(t.balance_id, -t.taken);
        perform inv_bal_change(v_dest, t.taken);
        perform inv_ml(v_mid, p_company_id, i.id, null, t.taken, 'transit', 'warehouse', p_from_loc => tr.from_location_id, p_to_loc => lt.id, p_to_bin => v_bin,
                       p_from_bal => t.balance_id, p_to_bal => v_dest, p_cond_from => t.condition, p_cond_to => v_cond, p_note => e->>'note');
        v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', t.taken, 'condition', v_cond, 'available', v_cond = 'good');
      end loop;
    end if;
  end loop;
  select (select count(*) from inv_units x where x.transfer_id = tr.id and x.custody_kind = 'transit' and x.lifecycle = 'active')
       + (select count(*) from inv_balances b where b.transfer_id = tr.id and b.holder_kind = 'transit' and b.qty > 0) into v_left;
  if v_left = 0 then
    update inv_transfers set status = 'received', received_by = auth.uid(), received_at = now() where id = tr.id;
    v_status := 'received';
  else
    v_status := 'in_transit';
  end if;
  return inv_finish_movement(p_company_id, p_key, jsonb_build_object('transfer_id', tr.id, 'transfer_code', tr.code, 'status', v_status, 'still_on_the_way', v_left, 'lines', v_out));
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. A project return received at another warehouse (owner decision): counted once where it physically is, home unchanged until a deliberate transfer.
--    inv_units.location_id stays the physical warehouse (every count and availability read uses it), so the unit is counted in exactly one place.
--    home_location_id is null when the unit is at its home. It is set only by receiving a project return at a different warehouse, and it is cleared when the unit is
--    back at home or when a transfer is received (a deliberate transfer makes the receiving warehouse the new home). Counted (non-serialised) stock has no per-item home:
--    it is simply counted on the shelf where it was received until it is transferred.
-- -----------------------------------------------------------------------------
alter table inv_units add column if not exists home_location_id uuid references inv_locations(id);

create or replace function inv_units_home_sync() returns trigger language plpgsql as $$
begin
  if new.home_location_id is not null and new.custody_kind = 'warehouse' and new.location_id = new.home_location_id then new.home_location_id := null; end if;
  return new;
end;
$$;
drop trigger if exists inv_units_home_sync on inv_units;
create trigger inv_units_home_sync before update on inv_units for each row execute function inv_units_home_sync();
revoke all on function inv_units_home_sync() from public, anon, authenticated;

create or replace function inv_return_from_project(p_company_id uuid, p_location_id uuid, p_project_id uuid, p_key text, p_lines jsonb, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  l inv_locations; pr proj_projects; h jsonb; v_mid uuid; e jsonb; u inv_units; i inv_items; t record;
  v_seen uuid[] := '{}'; v_cond text; v_bin uuid; v_qty numeric; v_rental uuid; v_dest uuid; v_out jsonb := '[]'::jsonb; v_have numeric; v_note jsonb; v_was uuid;
begin
  perform inv_ctx(p_company_id);
  l := inv_loc(p_company_id, p_location_id);
  perform inv_lines_array(p_lines);
  pr := inv_get_project(p_project_id, false);
  h := inv_begin_movement(p_company_id, 'return_project', p_key,
         jsonb_build_object('location', p_location_id, 'project', p_project_id, 'lines', p_lines, 'note', p_note),
         jsonb_build_object('project_id', pr.id, 'to_location_id', l.id, 'note', p_note));
  if (h->>'replay')::boolean then return h->'result'; end if;
  v_mid := (h->>'movement_id')::uuid;
  perform inv_lock_lines(p_lines);
  for e in select x from jsonb_array_elements(p_lines) x loop
    v_bin := nullif(e->>'bin_id', '')::uuid;
    perform inv_check_bin(v_bin, l.id);
    if nullif(e->>'unit_id', '') is not null then
      u := inv_unit_lock((e->>'unit_id')::uuid);
      if u.id = any (v_seen) then raise exception '% is listed twice', u.code using errcode = '22023'; end if;
      v_seen := v_seen || u.id;
      i := inv_get_item(u.item_id);
      perform inv_check_sharing(i.company_id, l.company_id);
      if u.custody_kind <> 'project' or u.project_id is distinct from pr.id then
        raise exception '% was not dispatched to project % (it is %), so it cannot be returned from there', u.code, pr.reference, inv_custody_words(u.custody_kind) using errcode = '23514';
      end if;
      v_cond := inv_valid_condition(e->>'condition');
      v_was := u.location_id;
      perform inv_unit_move(u.id, 'warehouse', l.id, v_bin, p_condition => v_cond);
      -- Received at a warehouse other than the unit's own: it is physically here and counted here, once. Its home stays where it was until someone makes a deliberate transfer.
      if v_was is not null and v_was <> l.id then
        update inv_units set home_location_id = coalesce(home_location_id, v_was) where id = u.id;
      end if;
      perform inv_reservation_return(pr.id, u.item_id, u.id, 1);
      perform inv_ml(v_mid, p_company_id, u.item_id, u.id, 1, 'project', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_from_proj => pr.id,
                     p_cond_from => u.condition, p_cond_to => v_cond, p_note => e->>'note');
      v_out := v_out || jsonb_build_object('item_id', u.item_id, 'unit_id', u.id, 'code', u.code, 'condition', v_cond, 'available', v_cond in ('good', 'fair'));
    else
      i := inv_get_item(nullif(e->>'item_id', '')::uuid);
      perform inv_check_sharing(i.company_id, l.company_id);
      v_qty := inv_check_qty(i.id, (e->>'qty')::numeric);
      v_cond := inv_valid_condition(e->>'condition', true);
      v_rental := nullif(e->>'rental_id', '')::uuid;
      select coalesce(sum(b.qty), 0) into v_have from inv_balances b where b.item_id = i.id and b.holder_kind = 'project' and b.project_id = pr.id;
      if v_have = 0 then raise exception '% was never dispatched to project %, so it cannot be returned from there', i.name, pr.reference using errcode = '23514'; end if;
      for t in select * from inv_take_qty(i.id, v_qty, 'project', p_project => pr.id, p_rental => v_rental,
                                           p_rentals => case when v_rental is null then 'any' else 'only' end, p_where => 'on project ' || pr.reference) loop
        v_dest := inv_bal_ensure(i.company_id, i.id, 'warehouse', v_cond, l.id, v_bin, p_rental => t.rental_id);
        perform inv_bal_change(t.balance_id, -t.taken);
        perform inv_bal_change(v_dest, t.taken);
        perform inv_ml(v_mid, p_company_id, i.id, null, t.taken, 'project', 'warehouse', p_to_loc => l.id, p_to_bin => v_bin, p_from_proj => pr.id,
                       p_from_bal => t.balance_id, p_to_bal => v_dest, p_cond_from => t.condition, p_cond_to => v_cond, p_note => e->>'note');
      end loop;
      perform inv_reservation_return(pr.id, i.id, null, v_qty);
      v_out := v_out || jsonb_build_object('item_id', i.id, 'qty', v_qty, 'condition', v_cond, 'available', v_cond = 'good');
    end if;
  end loop;
  perform inv_refresh_project_requests(pr.id);
  -- Return checklist (launch package 3): inside this same transaction, only for a company that switched it on. A note failure refuses the whole return.
  if inv_project_notes_enabled(p_company_id) then v_note := inv_make_project_note(v_mid); end if;
  return inv_finish_movement(p_company_id, p_key, jsonb_build_object('project_id', pr.id, 'lines', v_out)
           || case when v_note is null then '{}'::jsonb else jsonb_build_object('note_id', v_note->'note_id', 'note_no', v_note->'note_no') end);
end;
$$;
revoke all on function inv_return_from_project(uuid, uuid, uuid, text, jsonb, text) from public, anon;
grant execute on function inv_return_from_project(uuid, uuid, uuid, text, jsonb, text) to authenticated;
