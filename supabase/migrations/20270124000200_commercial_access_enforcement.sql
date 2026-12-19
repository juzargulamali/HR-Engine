-- Commercial privacy, step 2 of 2: enforce the rule in the database (policies, column privileges, triggers, the enquiry list).
-- Read 20270124000100_commercial_authority.sql first. This file REFUSES to run for any company that has Sales grants but no designated commercial
-- authority (the owner provisions the two identities first, with the read-only preflight and the provisioning pack in supabase/manual-sql).
--
-- WHAT CHANGES FOR A PERSON
--   * Value, payment terms, budget note and the purchase-order / authorised-e-mail evidence of an enquiry are readable only by the owner and the two
--     authorities. Everyone else with a Sales grant still sees the enquiry itself (reference, title, stage, owner, dates, technologies, follow-ups):
--     ordinary operational information is untouched.
--   * Files, proposals, estimates (header, sections, lines, snapshots), approvals, closure and payment records follow the same rule. A priced
--     PDF/XLSX is refused because the estimate cannot be read.
--   * The timeline hides value, won, detail-change, approval, proposal and file events from everyone else; stage, owner, hold, lost, availability,
--     contact and handover events stay.
--   * The CRM audit log (full row images, so it holds prices) is readable by the designated authorities only; the delegable view_audit capability no
--     longer opens it.
--   * Adding or changing a file on an enquiry needs the same standing (a colleague can no longer attach a PO to someone else's enquiry).
--   * Nobody can make THEMSELVES the owner of an enquiry unless they are an authority (assign-owner delegates, reopen). Assigning to someone else keeps working.
--
-- HOW (no client code can bypass it): column privileges on crm_opportunities withdraw the six commercial columns from every API role; the only way
-- to read them is the view crm_opportunity_commercial, which applies the row rule. RLS on every commercial table calls crm_can_view_commercial*.
-- SECURITY DEFINER write functions are unchanged and keep working. A column added to crm_opportunities later is NOT readable by clients until
-- crm_apply_commercial_column_privileges() is run again (it fails closed).
--
-- ROLLBACK: supabase/manual-sql/crm_commercial_access_rollback.sql (restores the previous company-wide policies. That WIDENS access again, so it
-- is guarded and must be run deliberately by the owner).

do $$
declare c record;
begin
  for c in
    select distinct g.company_id from crm_company_grants g where g.revoked_at is null
  loop
    if not exists (select 1 from crm_commercial_authorities a
                   join crm_company_grants gg on gg.user_id = a.user_id and gg.company_id = a.company_id and gg.revoked_at is null and 'founder' = any (gg.capabilities)
                   join profiles p on p.id = a.user_id and p.is_active
                   where a.company_id = c.company_id and a.revoked_at is null) then
      raise exception 'Company % has Sales grants but no designated commercial authority. Run the provisioning pack first (supabase/manual-sql/crm_commercial_authority_provision.sql).', c.company_id
        using errcode = '23514';
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------
-- 1. Policies: commercial tables
-- ---------------------------------------------------------------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['crm_files', 'crm_proposals', 'crm_approvals', 'crm_closures', 'crm_zoho_references', 'crm_quotations', 'crm_quotation_snapshots', 'crm_estimate_sends'] loop
    execute format('drop policy if exists %I on %I', t || '_select', t);
    execute format('create policy %I on %I for select using (crm_can_view_commercial(opportunity_id))', t || '_select', t);
  end loop;
  foreach t in array array['crm_quotation_sections', 'crm_quotation_lines'] loop
    execute format('drop policy if exists %I on %I', t || '_select', t);
    execute format('create policy %I on %I for select using (crm_can_view_commercial_proposal(proposal_id))', t || '_select', t);
  end loop;
end $$;

-- Timeline: commercial event kinds follow the rule; the others stay visible to everyone with Sales access to the company.
drop policy if exists crm_opportunity_events_select on crm_opportunity_events;
create policy crm_opportunity_events_select on crm_opportunity_events for select using (
  crm_has_access(company_id)
  and (kind not in ('value_changed', 'won', 'details_changed', 'approval', 'proposal', 'file') or crm_can_view_commercial(opportunity_id))
);

-- Audit log: the row images hold prices, so only designated authorities read it (view_audit is delegable and no longer enough).
drop policy if exists crm_audit_log_select on crm_audit_log;
create policy crm_audit_log_select on crm_audit_log for select using (
  (company_id is not null and crm_is_commercial_authority(company_id))
  or (company_id is null and crm_is_any_founder())
);

-- ---------------------------------------------------------------------------------------------------------------------------------------------------
-- 2. Commercial columns of crm_opportunities: withdrawn from the API roles; read through the view only
-- ---------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function crm_apply_commercial_column_privileges()
returns void
language plpgsql security definer
set search_path = public
as $$
declare cols text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols
  from pg_attribute a
  where a.attrelid = 'public.crm_opportunities'::regclass and a.attnum > 0 and not a.attisdropped
    and a.attname <> all (array['value', 'budget_note', 'payment_terms', 'evidence_type', 'evidence_reference', 'evidence_date']);
  execute 'revoke select on table crm_opportunities from anon, authenticated';
  execute format('grant select (%s) on table crm_opportunities to authenticated', cols);
end;
$$;
revoke all on function crm_apply_commercial_column_privileges() from public, anon, authenticated;

-- The only door to the commercial columns. Owner-run (definer) view, filtered by the row rule for the caller.
create or replace view crm_opportunity_commercial with (security_invoker = false) as
  select o.id, o.company_id, o.owner_id, o.currency, o.value, o.budget_note, o.payment_terms, o.evidence_type, o.evidence_reference, o.evidence_date
  from crm_opportunities o
  where crm_can_view_commercial_row(o.company_id, o.owner_id);
revoke all on crm_opportunity_commercial from public, anon, authenticated;
grant select on crm_opportunity_commercial to authenticated;

select crm_apply_commercial_column_privileges();

-- ---------------------------------------------------------------------------------------------------------------------------------------------------
-- 3. Triggers: who may attach files, who may become owner
-- ---------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function crm_files_commercial_guard()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  -- Service-role maintenance (the clean-up sweep) has no signed-in user and is not a staff action.
  if auth.uid() is not null and not crm_can_view_commercial(new.opportunity_id) then
    raise exception 'Only the enquiry owner, Juzar or Rafi can add or change files on this enquiry' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists crm_files_commercial_guard on crm_files;
create trigger crm_files_commercial_guard before insert or update on crm_files for each row execute function crm_files_commercial_guard();
drop trigger if exists crm_upload_intents_commercial_guard on crm_upload_intents;
create trigger crm_upload_intents_commercial_guard before insert or update on crm_upload_intents for each row execute function crm_files_commercial_guard();

create or replace function crm_owner_change_guard()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if new.owner_id is distinct from old.owner_id and auth.uid() is not null and new.owner_id = auth.uid()
     and not crm_is_commercial_authority(new.company_id) then
    raise exception 'You cannot make yourself the owner of this enquiry. Ask Juzar or Rafi to assign it.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists crm_owner_change_guard on crm_opportunities;
create trigger crm_owner_change_guard before update of owner_id on crm_opportunities for each row execute function crm_owner_change_guard();

-- ---------------------------------------------------------------------------------------------------------------------------------------------------
-- 4. The enquiry list: value now comes through the view; restricted enquiries are counted as restricted, never as "no value"
-- ---------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function crm_enquiry_list(
  p_company uuid default null, p_owner uuid default null, p_stage text default null, p_status text default 'open', p_q text default null,
  p_need text default null, p_ids uuid[] default null, p_sort text default 'due', p_dir text default 'asc', p_owner_order uuid[] default null,
  p_limit integer default 100, p_offset integer default 0, p_per_stage integer default null
) returns jsonb
language sql stable security invoker
set search_path = public
as $$
  with base as (
    select o.id, o.reference, o.title, o.company_id, o.owner_id, o.stage, o.stage_before_hold, o.version, o.currency, oc.value, (oc.id is not null) as commercial_visible, o.source, o.created_at,
           o.install_start, o.event_start, o.event_end, o.first_response_at, o.availability_state, o.availability_covers, o.technologies,
           o.agency_org_id, o.client_org_id, ag.name as agency_name, cl.name as client_name,
           nf.id as next_id, nf.title as next_title, nf.due_at as next_due, nf.assigned_to as next_assigned_to, coalesce(fc.n, 0) as open_follow_ups
    from crm_opportunities o
    left join crm_opportunity_commercial oc on oc.id = o.id
    left join crm_organisations ag on ag.id = o.agency_org_id
    left join crm_organisations cl on cl.id = o.client_org_id
    left join lateral (select f.id, f.title, f.due_at, f.assigned_to from crm_follow_ups f where f.opportunity_id = o.id and f.status = 'open' order by f.due_at, f.id limit 1) nf on true
    left join lateral (select count(*)::integer as n from crm_follow_ups f where f.opportunity_id = o.id and f.status = 'open') fc on true
    where (p_company is null or o.company_id = p_company)
      and (p_owner is null or o.owner_id = p_owner)
      and (p_ids is null or o.id = any(p_ids))
      and case when nullif(p_stage, '') is not null then o.stage = p_stage
               when p_status = 'open' then o.stage not in ('won', 'lost')
               when p_status = 'closed' then o.stage in ('won', 'lost')
               else true end
      -- "contains", any case, as plain text (a % or _ typed by the person is searched for, not treated as a wildcard)
      and (nullif(btrim(coalesce(p_q, '')), '') is null
           or position(lower(btrim(p_q)) in lower(o.reference)) > 0 or position(lower(btrim(p_q)) in lower(o.title)) > 0
           or position(lower(btrim(p_q)) in lower(coalesce(ag.name, ''))) > 0 or position(lower(btrim(p_q)) in lower(coalesce(cl.name, ''))) > 0)
  ), tagged as (
    select b.*,
           (b.stage not in ('won', 'lost') and b.next_due is not null and b.next_due < now()) as is_overdue,
           (b.stage not in ('won', 'lost') and b.next_due is not null and b.next_due >= now()
              and (b.next_due at time zone 'Asia/Dubai')::date = (now() at time zone 'Asia/Dubai')::date) as is_due_today,
           (b.stage not in ('won', 'lost') and b.first_response_at is null) as is_no_first_response,
           (b.stage in ('new', 'qualified', 'proposal_prep', 'proposal_sent', 'estimate_sent', 'quote_sent', 'negotiation') and b.open_follow_ups = 0) as is_no_next_action
    from base b
  ), sel as (
    select t.* from tagged t
    where case p_need when 'overdue' then t.is_overdue when 'due_today' then t.is_due_today when 'no_first_response' then t.is_no_first_response
                      when 'no_next_action' then t.is_no_next_action else true end
  ), keyed as (
    select s.*,
           case p_sort
             when 'enquiry' then lower(s.title)
             when 'party' then lower(case when s.agency_name is not null and s.client_name is not null then s.agency_name || ' for ' || s.client_name else coalesce(s.agency_name, s.client_name) end)
             when 'owner' then lpad(array_position(p_owner_order, s.owner_id)::text, 6, '0')
             when 'stage' then lpad(array_position(array['new', 'qualified', 'proposal_prep', 'proposal_sent', 'estimate_sent', 'quote_sent', 'negotiation', 'on_hold', 'won', 'lost'], s.stage)::text, 2, '0')
             when 'dates' then coalesce(s.install_start, s.event_start)::text
             when 'created' then to_char(s.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
             else to_char(s.next_due at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
           end as sk
    from sel s
  ), ranked as (
    select k.*,
           row_number() over (order by
             case when p_sort = 'value' then (k.value is null)::integer end,
             case when p_sort = 'value' then k.currency end,
             case when p_sort = 'value' and p_dir = 'asc' then k.value end asc,
             case when p_sort = 'value' and p_dir <> 'asc' then k.value end desc,
             case when p_sort <> 'value' and p_dir = 'asc' then k.sk end asc nulls last,
             case when p_sort <> 'value' and p_dir <> 'asc' then k.sk end desc nulls last,
             k.reference, k.id) as rn,
           row_number() over (partition by k.stage order by k.next_due asc nulls last, k.reference, k.id) as rn_stage
    from keyed k
  ), page as (
    select r.* from ranked r
    where case when p_per_stage is not null then r.rn_stage <= greatest(p_per_stage, 0)
               else r.rn > greatest(coalesce(p_offset, 0), 0) and r.rn <= greatest(coalesce(p_offset, 0), 0) + least(greatest(coalesce(p_limit, 100), 1), 500) end
  )
  select jsonb_build_object(
    'total', (select count(*) from crm_opportunities),
    'matched', (select count(*) from sel),
    'needs', (select jsonb_build_object('overdue', count(*) filter (where is_overdue), 'due_today', count(*) filter (where is_due_today),
                                         'no_first_response', count(*) filter (where is_no_first_response), 'no_next_action', count(*) filter (where is_no_next_action)) from tagged),
    'stages', coalesce((select jsonb_agg(jsonb_build_object('stage', g.stage, 'count', g.n, 'unvalued', g.unvalued, 'restricted', g.restricted, 'totals', g.totals) order by g.stage)
                        from (select s.stage, count(*) as n, count(*) filter (where s.commercial_visible and s.value is null) as unvalued, count(*) filter (where not s.commercial_visible) as restricted,
                                     coalesce((select jsonb_object_agg(c.currency, c.total) from (select s2.currency, sum(s2.value) as total from sel s2
                                                where s2.stage = s.stage and s2.value is not null group by s2.currency) c), '{}'::jsonb) as totals
                              from sel s group by s.stage) g), '[]'::jsonb),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
                'id', p.id, 'reference', p.reference, 'title', p.title, 'company_id', p.company_id, 'owner_id', p.owner_id, 'stage', p.stage, 'stage_before_hold', p.stage_before_hold,
                'version', p.version, 'currency', p.currency, 'value', p.value, 'commercial_visible', p.commercial_visible, 'source', p.source, 'created_at', p.created_at, 'install_start', p.install_start,
                'event_start', p.event_start, 'event_end', p.event_end, 'first_response_at', p.first_response_at, 'availability_state', p.availability_state,
                'availability_covers', p.availability_covers, 'technologies', p.technologies, 'agency_org_id', p.agency_org_id, 'client_org_id', p.client_org_id,
                'agency_name', p.agency_name, 'client_name', p.client_name, 'open_follow_ups', p.open_follow_ups,
                'next', case when p.next_id is null then null else jsonb_build_object('id', p.next_id, 'title', p.next_title, 'due_at', p.next_due, 'assigned_to', p.next_assigned_to) end)
              order by case when p_per_stage is not null then p.rn_stage else p.rn end, p.rn) from page p), '[]'::jsonb));
$$;

revoke all on function crm_enquiry_list(uuid, uuid, text, text, text, text, uuid[], text, text, uuid[], integer, integer, integer) from public, anon, authenticated;
grant execute on function crm_enquiry_list(uuid, uuid, text, text, text, text, uuid[], text, text, uuid[], integer, integer, integer) to authenticated;

-- Trigger functions are never callable through the API.
revoke all on function crm_files_commercial_guard(), crm_owner_change_guard() from public, anon, authenticated;
