-- Batch 2, row 99. Commercial approvals: exactly one recorded outcome when two reviewers decide the same pending request (SALES-01 / SALES-07 / SALES-13).
--
-- Before: crm_decide_approval read the request without a lock, checked "pending", then updated with no state guard. Two valid founders deciding
-- opposite ways at once both passed the check; both calls succeeded and the later write replaced the earlier decision (actor, reason and
-- timeline event disagreeing). The estimate path (crm_quote_decide_approval) calls the same function but validated the reviewed version before
-- any lock.
-- Now: the request row is locked once the caller is known to be a founder of the company; the first decision wins; a repeat of the SAME decision by
-- the SAME person (a lost response, a double click) is a quiet no-op; anyone else is told what is already recorded, by whom and when, and nothing
-- is overwritten or logged a second time. Nothing about who may decide, the per-company policy, the version binding or the issued document changes.
-- A request blocked by another request names it (reference, revision, who asked) and carries its id in the error hint so the page can link it only
-- when the reader may open it.
-- Additive: create or replace of existing functions (ACLs unchanged).

-- A person's display name for a message (internal helper, not callable by app roles).
create or replace function crm_person_name(p_user_id uuid)
returns text
language sql stable security definer
set search_path = public
as $$
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) from profiles p where p.id = p_user_id;
$$;
revoke all on function crm_person_name(uuid) from public, anon, authenticated;

create or replace function crm_decide_approval(p_approval_id uuid, p_state text, p_instruction text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare a crm_approvals; v_policy text; v_instruction text := nullif(btrim(p_instruction), '');
begin
  perform crm_require_user();
  select * into a from crm_approvals where id = p_approval_id;
  if not found or not crm_has_access(a.company_id) then
    raise exception 'Approval request not found' using errcode = 'P0002';
  end if;
  if not crm_is_founder(a.company_id) then
    raise exception 'Only a founder can decide a commercial approval' using errcode = '42501';
  end if;
  select approval_policy into v_policy from crm_company_settings where company_id = a.company_id;
  if coalesce(v_policy, 'not_configured') <> 'required' then
    raise exception 'Commercial approval rules are not configured for this company. Nothing can be approved yet.'
      using errcode = '23514';
  end if;
  if p_state not in ('approved', 'changes_requested') then
    raise exception 'Decision must be approved or changes_requested' using errcode = '22023';
  end if;
  -- Serialise with any competing decision, then judge the state that is actually recorded.
  select * into a from crm_approvals where id = p_approval_id for update;
  if a.state <> 'pending' then
    if a.decided_by = auth.uid() and a.state = p_state and coalesce(a.instruction, '') = coalesce(v_instruction, '') then
      return;                                                                    -- the same decision repeated: already recorded, nothing more to do
    end if;
    raise exception 'This request has already been decided: % by % on %. Nothing was changed.',
      case a.state when 'approved' then 'approved' else 'sent back for changes' end,
      coalesce(crm_person_name(a.decided_by), 'another founder'),
      to_char(a.decided_at at time zone 'Asia/Dubai', 'DD Mon YYYY HH24:MI')
      using errcode = '23514';
  end if;
  if p_state = 'changes_requested' and v_instruction is null then
    raise exception 'Say what needs to change' using errcode = '22023';
  end if;
  update crm_approvals set state = p_state, decided_by = auth.uid(), decided_at = now(), instruction = v_instruction
   where id = a.id and state = 'pending';
  perform crm_log_event(a.opportunity_id, a.company_id, 'approval', 'pending', p_state, v_instruction);
end;
$$;

create or replace function crm_quote_decide_approval(p_approval uuid, p_state text, p_instruction text, p_seen_hash text) returns void
language plpgsql security definer
set search_path = public
as $$
declare a crm_approvals; v_hash text;
begin
  perform crm_require_user();
  select * into a from crm_approvals where id = p_approval;
  if not found or not crm_has_access(a.company_id) then raise exception 'Approval request not found' using errcode = 'P0002'; end if;
  if a.quote_content_hash is null or a.proposal_id is null then raise exception 'This approval is not tied to a quotation version' using errcode = '23514'; end if;
  if crm_is_founder(a.company_id) then
    select * into a from crm_approvals where id = p_approval for update;       -- the version is judged against the request as it is now, not as it was when this call began
  end if;
  if p_state = 'approved' and a.state = 'pending' then
    v_hash := crm_quote_content_hash(a.proposal_id);
    if p_seen_hash is distinct from v_hash or a.quote_content_hash is distinct from v_hash then
      raise exception 'This quotation changed after you opened it. Review the latest version; a fresh approval request is needed' using errcode = '23514';
    end if;
  end if;
  perform set_config('enginious.quote_decide', '1', true);
  perform crm_decide_approval(p_approval, p_state, p_instruction);
  perform set_config('enginious.quote_decide', '', true);
end;
$$;

create or replace function crm_request_approval(p_opportunity_id uuid, p_proposal_id uuid default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare v crm_opportunities; v_policy text; v_id uuid; b record;
begin
  v := crm_lock_opportunity(p_opportunity_id);
  perform crm_require_owner_or_founder(v);
  select approval_policy into v_policy from crm_company_settings where company_id = v.company_id;
  if coalesce(v_policy, 'not_configured') = 'not_configured' then
    raise exception 'Commercial approval rules are not configured for this company. Nothing can be approved yet.'
      using errcode = '23514';
  elsif v_policy = 'not_required' then
    raise exception 'The founders decided commercial approval is not required for this company' using errcode = '23514';
  end if;
  select ap.id, ap.proposal_id, ap.requested_by, ap.requested_at, q.reference, q.revision into b
    from crm_approvals ap left join crm_quotations q on q.proposal_id = ap.proposal_id
   where ap.opportunity_id = v.id and ap.state = 'pending' order by ap.requested_at limit 1;
  if found then
    raise exception 'An approval request is already waiting for a decision%',
      case when b.reference is not null then format(': %s revision %s, asked for by %s on %s', b.reference, b.revision,
             coalesce(crm_person_name(b.requested_by), 'a colleague'), to_char(b.requested_at at time zone 'Asia/Dubai', 'DD Mon YYYY'))
           else format(', asked for by %s on %s', coalesce(crm_person_name(b.requested_by), 'a colleague'),
             to_char(b.requested_at at time zone 'Asia/Dubai', 'DD Mon YYYY')) end
      using errcode = '23514', hint = 'blocking_approval=' || b.id || ';proposal=' || coalesce(b.proposal_id::text, '');
  end if;
  if p_proposal_id is not null and not exists (select 1 from crm_proposals where id = p_proposal_id and opportunity_id = v.id) then
    raise exception 'That proposal does not belong to this opportunity' using errcode = '22023';
  end if;
  insert into crm_approvals (opportunity_id, company_id, proposal_id, requested_by)
  values (v.id, v.company_id, p_proposal_id, auth.uid()) returning id into v_id;
  perform crm_log_event(v.id, v.company_id, 'approval', null, 'requested');
  return v_id;
end;
$$;

-- =====================================================================================================================================
-- SALES-08 (owner decision, closeout): balance the final instalment of a new all-percentage schedule. Only the issuing function changes; its access is unchanged
-- (create or replace keeps it). Previously issued estimates are frozen snapshots and are not recomputed.
-- =====================================================================================================================================
create or replace function public.crm_quote_build_content(p_proposal uuid, p_issue_date date, p_assets jsonb default null)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  q crm_quotations; co companies; org crm_organisations; opp crm_opportunities; s record; l record;
  v_minor integer; v_si integer := 0; v_li integer; v_pin jsonb; v_logo jsonb; v_lines jsonb; v_sections jsonb := '[]'::jsonb;
  v_net numeric; v_vat numeric; v_rate numeric; v_kind text; v_label text;
  s_net numeric; s_vat numeric; t_net numeric := 0; t_vat numeric := 0; v_img jsonb; f crm_files; v_ms jsonb; m jsonb; v_amount numeric; v_n int; v_np int; v_sum numeric; v_bal boolean; v_cum numeric := 0; v_i int := 0; v_mask text;
begin
  select * into q from crm_quotations where proposal_id = p_proposal;
  select * into co from companies where id = q.company_id;
  select * into org from crm_organisations where id = q.bill_to_org_id;
  select * into opp from crm_opportunities where id = q.opportunity_id;
  v_minor := crm_quote_minor_units(q.currency);
  for s in select * from crm_quotation_sections where proposal_id = p_proposal order by position, id loop
    v_lines := '[]'::jsonb; s_net := 0; s_vat := 0; v_si := v_si + 1; v_li := 0;
    for l in select * from crm_quotation_lines where section_id = s.id order by position, id loop
      v_li := v_li + 1;
      v_kind := coalesce(l.vat_kind, q.vat_kind); v_label := coalesce(l.vat_label, q.vat_label);
      v_rate := case when v_kind = 'rate' then coalesce(l.vat_rate, q.vat_rate) else null end;
      v_net := round(l.quantity * l.unit_price, v_minor);
      v_vat := round(v_net * coalesce(v_rate, 0) / 100, v_minor);
      s_net := s_net + v_net; s_vat := s_vat + v_vat;
      v_img := null;
      if l.image_file_id is not null then
        select * into f from crm_files where id = l.image_file_id;
        if p_assets is not null then
          v_pin := p_assets->'lines'->(l.id::text);
          v_img := jsonb_build_object('file_id', f.id, 'bucket', 'quotation-assets', 'storage_path', v_pin->>'path', 'sha256', v_pin->>'sha256',
                                      'mime_type', v_pin->>'mime_type', 'original_name', f.original_name, 'size_bytes', f.size_bytes);
        else
          v_img := jsonb_build_object('file_id', f.id, 'bucket', 'crm-files', 'storage_path', f.storage_path, 'sha256', null,
                                      'mime_type', f.mime_type, 'original_name', f.original_name, 'size_bytes', f.size_bytes);
        end if;
      end if;
      v_lines := v_lines || jsonb_build_object(
        'number', v_si || '.' || v_li, 'description', l.description, 'image', v_img, 'unit', l.unit,
        'quantity', trim_scale(l.quantity)::text, 'unit_price', trim_scale(l.unit_price)::text,
        'vat', jsonb_build_object('kind', v_kind, 'label', v_label, 'rate', case when v_rate is null then null else trim_scale(v_rate)::text end),
        'amount_net', to_char(v_net, 'FM999999999999990.00'), 'vat_amount', to_char(v_vat, 'FM999999999999990.00'),
        'amount_gross', to_char(v_net + v_vat, 'FM999999999999990.00'));
    end loop;
    t_net := t_net + s_net; t_vat := t_vat + s_vat;
    v_sections := v_sections || jsonb_build_object('number', v_si::text, 'title', s.title, 'lines', v_lines,
      'subtotal_net', to_char(s_net, 'FM999999999999990.00'), 'subtotal_vat', to_char(s_vat, 'FM999999999999990.00'),
      'subtotal_gross', to_char(s_net + s_vat, 'FM999999999999990.00'));
  end loop;
  if p_assets is not null then
    v_logo := p_assets->'logo';
    if v_logo is not null and jsonb_typeof(v_logo) = 'object' and co.logo_path is not null then
      v_logo := jsonb_build_object('bucket', 'quotation-assets', 'storage_path', v_logo->>'path', 'sha256', v_logo->>'sha256', 'mime_type', v_logo->>'mime_type');
    else v_logo := null; end if;
  elsif co.logo_path is not null then
    v_logo := jsonb_build_object('bucket', 'company-logos', 'storage_path', co.logo_path, 'sha256', null, 'mime_type', null);
  end if;
  v_ms := '[]'::jsonb;
  -- SALES-08 (owner decision, closeout): a NEW schedule made only of percentages that total exactly 100 gives every instalment but the last its percentage of the total including VAT,
  -- rounded half up in the currency's minor units, and gives the LAST instalment the remainder, so the instalments always add up to the total. An earlier instalment is capped at what is
  -- still unpaid, so no instalment is ever negative. Fixed amounts, mixed schedules and schedules that do not total 100 are left exactly as before; an estimate already issued keeps
  -- the amounts frozen in its snapshot (this runs only when an estimate is issued). The amount text carries the currency's own minor units (0, 2 or 3 digits).
  v_mask := 'FM999999999999990' || case when v_minor > 0 then '.' || repeat('0', v_minor) else '' end;
  select count(*), count(*) filter (where x->>'kind' = 'percent'), coalesce(sum((x->>'value')::numeric) filter (where x->>'kind' = 'percent'), 0)
    into v_n, v_np, v_sum from jsonb_array_elements(q.milestones) x;
  v_bal := v_n > 0 and v_np = v_n and v_sum = 100;
  for m in select * from jsonb_array_elements(q.milestones) loop
    v_i := v_i + 1;
    if m->>'kind' = 'percent' then
      v_amount := round((t_net + t_vat) * (m->>'value')::numeric / 100, v_minor);
      if v_bal then
        v_amount := greatest(case when v_i = v_n then (t_net + t_vat) - v_cum else least(v_amount, (t_net + t_vat) - v_cum) end, 0);
        v_cum := v_cum + v_amount;
      end if;
    else
      v_amount := (m->>'value')::numeric;
    end if;
    v_ms := v_ms || jsonb_build_object('label', m->>'label', 'kind', m->>'kind', 'value', m->>'value', 'due', m->>'due', 'amount', to_char(v_amount, v_mask));
  end loop;
  return jsonb_build_object(
    'schema_version', 1,
    'reference', q.reference, 'revision', q.revision, 'issue_date', p_issue_date, 'validity_date', q.validity_date,
    'enquiry', jsonb_build_object('reference', opp.reference, 'title', opp.title),
    'issuer', jsonb_build_object('company_id', co.id, 'legal_name', co.legal_name, 'trn', co.trn, 'address', co.address, 'phone', co.phone,
                                 'email', co.email, 'website', co.website, 'logo', v_logo, 'country_code', co.country_code),
    'bill_to', jsonb_build_object('organisation_id', org.id, 'name', org.name, 'address', org.place, 'country_code', org.country_code,
                                  'vat_trn', org.vat_trn, 'trade_licence_no', org.trade_licence_no),
    'currency', q.currency, 'minor_units', v_minor,
    'vat', jsonb_build_object('kind', q.vat_kind, 'label', q.vat_label, 'rate', case when q.vat_kind = 'rate' then trim_scale(q.vat_rate)::text end),
    'sections', v_sections,
    'totals', jsonb_build_object('net', to_char(t_net, 'FM999999999999990.00'), 'vat', to_char(t_vat, 'FM999999999999990.00'),
                                 'gross', to_char(t_net + t_vat, 'FM999999999999990.00')),
    'milestones', v_ms,
    'exclusions', q.exclusions,
    'terms', jsonb_build_object('label', q.terms_label, 'clauses', q.terms));
end;
$$;
