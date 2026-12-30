-- Row 119 (Round B, decisions 9, 17, 20 and the shared screen requirements): scoped readers, bulk-entry staging and receipt access.
-- Additive and idempotent. Install order: after 20270126003000.

create or replace function public.expense_can_view(p_claim uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and public.pay_session_active() and exists (
    select 1 from public.expense_items i join public.employees e on e.id = i.employee_id
     where i.claim_id = p_claim and (
          e.user_id = auth.uid() or i.recorded_by = auth.uid()
       or (i.submitted_at is not null and (
              public.expense_finance_acts(auth.uid(), p_claim)
           or exists (select 1 from public.expense_operational(p_claim) o where o.user_id = auth.uid())
           or exists (select 1 from public.expense_allocations a where a.claim_id = p_claim and a.reviewed_by = auth.uid())
           or (i.founder_required and public.pbx_has_capability(i.company_id, 'executive_approver'))))));
$$;

-- The whole receipt is shown to the claimant, the person who entered it and Finance; to a reviewer only when the cost is not split between managers.
create or replace function public.expense_can_view_receipt(p_claim uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.expense_can_view(p_claim) and exists (
    select 1 from public.expense_items i join public.employees e on e.id = i.employee_id
     where i.claim_id = p_claim and (e.user_id = auth.uid() or i.recorded_by = auth.uid() or public.expense_finance_acts(auth.uid(), p_claim)
        or (select count(*) from public.expense_allocations a where a.claim_id = p_claim) = 1));
$$;

create or replace function public.expense_receipt_path(p_claim uuid) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select l.receipt_file_path from public.reimbursement_claim_lines l where l.claim_id = p_claim and public.expense_can_view_receipt(p_claim) order by l.line_no limit 1;
$$;

-- Who sees the whole expense: the claimant, whoever entered it, anyone acting as Finance for it and the authorised approver of an exception.
-- Everybody else (a checker of one part) sees their own part only: in lists, on the page, in the history and in downloads.
create or replace function public.expense_sees_all(p_claim uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.expense_items i join public.employees e on e.id = i.employee_id where i.claim_id = p_claim and (
       e.user_id = auth.uid() or i.recorded_by = auth.uid() or public.expense_finance_acts(auth.uid(), p_claim)
    or (i.founder_required and public.pbx_has_capability(i.company_id, 'executive_approver'))));
$$;

-- A proof of payment or later evidence, for those who see the whole expense.
create or replace function public.expense_proof_path(p_id uuid) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select x.path from (select id, claim_id, evidence_path as path from public.expense_payments union all select id, claim_id, file_path from public.expense_evidence) x
   where x.id = p_id and public.pay_session_active() and public.expense_sees_all(x.claim_id) and public.expense_can_view(x.claim_id);
$$;

-- A file that stands behind an expense, a payment or a review is not replaced or removed by the person who uploaded it.
create or replace function public.expense_object_kept(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.reimbursement_claim_lines l join public.expense_items i on i.claim_id = l.claim_id where l.receipt_file_path = p_name and i.submitted_at is not null)
      or exists (select 1 from public.expense_payments p where p.evidence_path = p_name)
      or exists (select 1 from public.expense_evidence v where v.file_path = p_name);
$$;

-- Whether an upload of the signed-in person is linked to nothing at all, so it can be discarded after a save that did not happen.
create or replace function public.expense_upload_unlinked(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.employees e where e.user_id = auth.uid() and e.deleted_at is null and p_name like '%/' || e.id::text || '/receipts/%')
     and not exists (select 1 from public.reimbursement_claim_lines l where l.receipt_file_path = p_name)
     and not exists (select 1 from public.expense_payments p where p.evidence_path = p_name)
     and not exists (select 1 from public.expense_evidence v where v.file_path = p_name);
$$;

create or replace function public.expense_may_read_object(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.reimbursement_claim_lines l join public.expense_items i on i.claim_id = l.claim_id where l.receipt_file_path = p_name and public.expense_can_view_receipt(l.claim_id))
      or exists (select 1 from (select claim_id, evidence_path as path from public.expense_payments union all select claim_id, file_path from public.expense_evidence) x
                  where x.path = p_name and public.expense_can_view(x.claim_id) and public.expense_sees_all(x.claim_id));
$$;
drop policy if exists receipts_select_expense on storage.objects;
create policy receipts_select_expense on storage.objects for select to authenticated using (bucket_id = 'receipts' and public.expense_may_read_object(name));
drop policy if exists receipts_keep_proof_delete on storage.objects;
create policy receipts_keep_proof_delete on storage.objects as restrictive for delete to authenticated using (bucket_id <> 'receipts' or not public.expense_object_kept(name));
drop policy if exists receipts_keep_proof_update on storage.objects;
create policy receipts_keep_proof_update on storage.objects as restrictive for update to authenticated using (bucket_id <> 'receipts' or not public.expense_object_kept(name));

-- Who holds the current step, by name and role, and what is missing when nobody does.
create or replace function public.expense_step(p_claim uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; v_people text[]; v_next text; v_blocker text; v_all boolean := false;
begin
  select * into i from public.expense_items where claim_id = p_claim;
  select * into e from public.employees where id = i.employee_id;
  case i.stage
    when 'draft' then v_next := 'Send it for review.';
    when 'returned' then v_next := 'Fix what was asked and send it again.';
    when 'waiting_confirmation' then
      v_people := array[e.first_name || ' ' || e.last_name || ' (who paid)']; v_next := 'The person who paid confirms the details.';
      if e.user_id is null then v_blocker := 'This person cannot sign in: whoever entered it records how they confirmed.'; end if;
    when 'held_job' then
      select array_agg(public.pbx_name(u) || ' (Finance)') into v_people from (select distinct r.user_id u from public.user_roles r where r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = i.company_id) and public.expense_person_ok(r.user_id)) x;
      v_next := 'Finance identifies the job and sends it to its project manager.';
    when 'waiting_review' then
      -- one entry per group of alternatives ("X or Y"); more than one entry means every one of them is still needed
      select array_agg(who order by who) into v_people from (
        select distinct string_agg(distinct public.pbx_name(o.user_id) || ' (' || o.basis || ')', ' or ') as who
          from public.expense_operational(p_claim) o join public.expense_allocations a on a.claim_id = p_claim and a.seq = o.seq
         where o.needed and o.user_id is not null and a.reviewed_version is distinct from i.version group by o.seq) g;
      v_next := 'Next, they check what it was for.';
      v_all := coalesce(cardinality(v_people), 0) > 1;
      select case when o.basis = 'project manager' then 'The project has no project manager with an active account. Operations assigns one, or HR or Finance names a cover.'
                  else 'No reporting manager with an active account is recorded. HR records one, or names a cover.' end into v_blocker
        from public.expense_operational(p_claim) o join public.expense_allocations a on a.claim_id = p_claim and a.seq = o.seq
       where o.needed and a.reviewed_version is distinct from i.version group by o.seq, o.basis having count(o.user_id) = 0 limit 1;
    when 'waiting_finance' then
      select array_agg(public.pbx_name(u) || case when exists (select 1 from public.user_roles r where r.user_id = u and r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = i.company_id)) then ' (Finance)' else ' (Finance cover)' end) into v_people from public.expense_clearers(p_claim) u;
      v_next := 'Finance checks and clears it.';
      if v_people is null then v_blocker := 'Nobody acting as Finance is independent of this expense. HR or Finance authorises the global CEO or CTO as Finance cover, or a System Administrator gives the Finance role to another person.'; end if;
    when 'waiting_founder' then
      select array_agg(public.pbx_name(u) || ' (authorised approver)') into v_people from public.expense_founder_deciders(p_claim) u;
      v_next := 'This is outside the approved budget: an authorised approver decides the exception. It stays pending until then.';
      if v_people is null then v_blocker := 'No independent authorised approver is set up for this company.'; end if;
    when 'cleared' then
      v_next := case public.claim_not_owed_reason(p_claim)
        when 'paid_directly' then 'Reimbursed directly.'
        when 'company_card' then 'Paid by company card: nothing is owed to the claimant.'
        when 'company_bill' then 'Billed to the company: nothing is owed to the claimant. Paying the supplier is not tracked here.'
        when 'advance' then 'Paid from a cash advance: nothing is owed to the claimant.'
        else coalesce((select format('On the %s/%s payroll run%s.', r.period_month, r.period_year, case when r.sent_at is null then ', not sent yet' else ', marked as sent' end)
                         from public.payroll_export_lines l join public.payroll_export_runs r on r.id = l.run_id
                        where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim limit 1), 'Waiting for a payroll run to pick it up.') end;
    else v_next := null;
  end case;
  return jsonb_build_object('people', coalesce(to_jsonb(v_people), '[]'::jsonb), 'next', v_next, 'blocker', v_blocker, 'all', v_all, 'since', i.stage_since, 'submitted_at', i.submitted_at);
end;
$$;

create or replace function public._exp_row(i public.expense_items) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; v_share numeric; v_job text; v_parts int; v_all boolean := public.expense_sees_all(i.claim_id);
begin
  select count(*) into v_parts from public.expense_allocations a where a.claim_id = i.claim_id;
  select jsonb_build_object('claim_id', i.claim_id, 'stage', i.stage, 'version', i.version, 'kind', i.kind,
    'claimant', (select e.first_name || ' ' || e.last_name from public.employees e where e.id = i.employee_id),
    'job', case when v_parts > 1 then 'Split across jobs' when i.kind = 'internal' then 'Internal company' else coalesce((select p.reference || ' · ' || p.name from public.proj_projects p where p.id = i.project_id), 'Unlisted job: ' || i.job_reference) end,
    'purpose', i.purpose, 'category', i.category, 'expense_date', i.expense_date,
    'currency', i.orig_currency, 'amount', i.orig_amount,
    'payable_currency', c.currency, 'payable_amount', c.total_amount, 'paid_by', i.paid_by,
    'not_owed', public.claim_not_owed_reason(i.claim_id),
    'late_days', case when i.days_after_expense > 15 then i.days_after_expense end,
    'batch_id', i.batch_id, 'step', public.expense_step(i.claim_id))
    into v from public.reimbursement_claims c where c.id = i.claim_id;
  if v_parts > 1 and not v_all then
    select sum(a.amount), string_agg(distinct coalesce((select p.reference || ' · ' || p.name from public.proj_projects p where p.id = a.project_id), 'Company overhead'), ', ')
      into v_share, v_job from public.expense_allocations a
     where a.claim_id = i.claim_id and (a.reviewed_by = auth.uid() or a.seq in (select o.seq from public.expense_operational(i.claim_id) o where o.user_id = auth.uid()));
    v := (v - 'amount' - 'payable_amount') || jsonb_build_object('job', coalesce(v_job, 'Split across jobs'), 'amount', v_share, 'share', true);
  end if;
  return v;
end;
$$;

-- The signed-in person's own history: what they claim or entered.
create or replace function public.expense_list() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._exp_require_session();
  return coalesce((select jsonb_agg(public._exp_row(i) || jsonb_build_object('mine', e.user_id = auth.uid()) order by i.created_at desc)
    from public.expense_items i join public.employees e on e.id = i.employee_id where e.user_id = auth.uid() or i.recorded_by = auth.uid()), '[]'::jsonb);
end;
$$;

-- What waits for the signed-in person now. Eligibility is read at this moment, so reassigned or revoked work leaves the list by itself.
create or replace function public.expense_my_queue() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._exp_require_session();
  return coalesce((
    select jsonb_agg(public._exp_row(i) || jsonb_build_object('action', q.action) order by i.stage_since)
      from public.expense_items i join public.employees e on e.id = i.employee_id
      cross join lateral (select case
          when i.stage = 'waiting_confirmation' and e.user_id = auth.uid() then 'Confirm'
          when i.stage = 'returned' and (e.user_id = auth.uid() or i.recorded_by = auth.uid()) then 'Fix'
          when i.stage = 'waiting_review' and e.user_id is distinct from auth.uid() and exists (select 1 from public.expense_operational(i.claim_id) o
                 join public.expense_allocations a on a.claim_id = i.claim_id and a.seq = o.seq where o.needed and o.user_id = auth.uid() and a.reviewed_version is distinct from i.version) then 'Review'
          when i.stage = 'held_job' and e.user_id is distinct from auth.uid() and public.expense_finance_acts(auth.uid(), i.claim_id) then 'Identify the job'
          when i.stage = 'waiting_finance' and auth.uid() in (select public.expense_clearers(i.claim_id)) then 'Clear'
          when i.stage = 'waiting_founder' and auth.uid() in (select public.expense_founder_deciders(i.claim_id)) then 'Decide exception'
          when i.stage = 'cleared' and e.user_id is distinct from auth.uid() and i.recorded_by <> auth.uid() and public.expense_finance_acts(auth.uid(), i.claim_id)
               and exists (select 1 from public.expense_evidence v where v.claim_id = i.claim_id and v.resolved_at is null) then 'Review new evidence'
        end as action) q
     where i.stage in ('waiting_confirmation', 'returned', 'waiting_review', 'held_job', 'waiting_finance', 'waiting_founder', 'cleared') and q.action is not null), '[]'::jsonb);
end;
$$;

-- One expense, with only what the reader may see. A manager of one part of a split sees that part, not the others.
create or replace function public.expense_view(p_claim uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; v_full boolean; v_fin boolean; v_review int[]; v_out jsonb;
begin
  perform public._exp_require_session();
  if not public.expense_can_view(p_claim) then return null; end if;
  select * into i from public.expense_items where claim_id = p_claim;
  select * into e from public.employees where id = i.employee_id;
  v_fin := public.expense_finance_acts(auth.uid(), p_claim);
  v_full := public.expense_sees_all(p_claim);
  select array_agg(distinct o.seq) into v_review from public.expense_operational(p_claim) o where o.needed and o.user_id = auth.uid();
  v_out := public._exp_row(i);
  return v_out || jsonb_build_object(
    'company_currency', (select default_currency from public.companies where id = i.company_id),
    'founder_done', i.founder_by is not null,
    'recorded_by', case when i.recorded_by is distinct from e.user_id then public.pbx_name(i.recorded_by) end,
    'incurred_by', (select x.first_name || ' ' || x.last_name from public.employees x where x.id = i.incurred_by),
    'project_id', i.project_id, 'job_reference', i.job_reference,
    'missing_receipt_reason', i.missing_receipt_reason, 'receipt_exception_note', case when v_full then i.receipt_exception_note end,
    'linked_claim_id', case when v_full then i.linked_claim_id end,
    'linked_from', case when v_full then (select x.claim_id from public.expense_items x where x.linked_claim_id = p_claim and x.stage not in ('rejected', 'withdrawn') limit 1) end,
    'finance_cover', case when v_full and i.finance_cover_user is not null then jsonb_build_object('name', public.pbx_name(i.finance_cover_user), 'until', i.finance_cover_until,
         'current', public.expense_finance_acts(i.finance_cover_user, p_claim)) end,
    'evidence', case when v_full then coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'note', v.note, 'added_by', public.pbx_name(v.added_by), 'added_at', v.added_at, 'resolved_at', v.resolved_at, 'resolution', v.resolution) order by v.added_at)
         from public.expense_evidence v where v.claim_id = p_claim), '[]'::jsonb) else '[]'::jsonb end,
    'has_receipt', exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = p_claim and l.receipt_file_path is not null),
    'can_view_receipt', public.expense_can_view_receipt(p_claim),
    'original_required', i.original_required, 'original_received_at', i.original_received_at,
    'fx', case when i.fx_rate is not null and v_full then jsonb_build_object('rate', i.fx_rate, 'source', i.fx_source, 'date', i.fx_date) end,
    'duplicate_reason', case when v_full then i.duplicate_reason end,
    'duplicates', case when v_full then (select count(*) from public.expense_possible_duplicates(p_claim)) else 0 end,
    'confirmed_note', case when v_full then i.confirmed_note end,
    'allocations', coalesce((select jsonb_agg(jsonb_build_object('seq', a.seq, 'project_id', a.project_id,
         'job', coalesce((select p.reference || ' · ' || p.name from public.proj_projects p where p.id = a.project_id), 'Company overhead'),
         'amount', a.amount, 'project_currency', a.project_currency, 'project_amount', a.project_amount, 'covers', a.covers, 'allocated_by', public.pbx_name(a.allocated_by),
         'verified_by', case when a.reviewed_version = i.version then public.pbx_name(a.reviewed_by) end,
         'budget', case when v_fin then public.expense_budget_state(p_claim, a.seq) end) order by a.seq)
       from public.expense_allocations a where a.claim_id = p_claim and (v_full or a.seq = any(v_review) or a.reviewed_by = auth.uid())), '[]'::jsonb),
    -- A checker of one part gets no whole-claim figures, payment references or notes about other parts: claim-wide entries carry no note for them.
    'events', coalesce((select jsonb_agg(jsonb_build_object('at', v.at, 'who', public.pbx_name(v.actor), 'action', v.action,
         'note', case when v_full or v.allocation_seq = any(v_review) then v.note end, 'version', v.version) order by v.id)
       from public.expense_events v where v.claim_id = p_claim and (v_full or v.allocation_seq is null or v.allocation_seq = any(v_review))
        and (v_full or v.action not in ('split', 'converted', 'reimbursed directly', 'payment record reversed', 'new evidence added for review', 'new evidence reviewed', 'new evidence for a rejected expense', 'sent again with new evidence'))), '[]'::jsonb),
    'payments', case when v_full then coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'paid_on', p.paid_on, 'amount', p.amount, 'currency', p.currency, 'reference', p.reference, 'payee', (select x.first_name || ' ' || x.last_name from public.employees x where x.id = p.payee_employee_id),
         'reversed_at', p.reversed_at, 'reversal_reason', p.reversal_reason) order by p.recorded_at) from public.expense_payments p where p.claim_id = p_claim), '[]'::jsonb) else '[]'::jsonb end,
    'payroll', case when v_full then (select jsonb_build_object('run_id', r.id, 'month', r.period_month, 'year', r.period_year, 'status', r.status, 'sent_at', r.sent_at)
         from public.payroll_export_lines l join public.payroll_export_runs r on r.id = l.run_id where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim) end,
    'can', jsonb_build_object(
      'edit', i.stage in ('draft', 'returned') and (e.user_id = auth.uid() or i.recorded_by = auth.uid()),
      'withdraw', i.stage not in ('cleared', 'rejected', 'withdrawn') and (e.user_id = auth.uid() or i.recorded_by = auth.uid()),
      'confirm', i.stage = 'waiting_confirmation' and e.user_id = auth.uid(),
      'confirm_offline', i.stage = 'waiting_confirmation' and e.user_id is null and (i.recorded_by = auth.uid() or v_fin),
      'review', i.stage = 'waiting_review' and e.user_id is distinct from auth.uid() and exists (select 1 from public.expense_allocations a where a.claim_id = p_claim and a.seq = any(v_review) and a.reviewed_version is distinct from i.version),
      'clear', i.stage = 'waiting_finance' and auth.uid() in (select public.expense_clearers(p_claim)),
      'founder', i.stage = 'waiting_founder' and public.pbx_has_capability(i.company_id, 'executive_approver') and e.user_id is distinct from auth.uid() and i.recorded_by <> auth.uid(),
      'route_job', i.stage = 'held_job' and v_fin and e.user_id is distinct from auth.uid(),
      'split', v_fin and e.user_id is distinct from auth.uid() and i.stage in ('held_job', 'waiting_review', 'waiting_finance'),
      'cover', (public.expense_is_finance(auth.uid(), i.company_id) or public.has_role('hr_admin', i.company_id)) and e.user_id is distinct from auth.uid() and i.stage in ('held_job', 'waiting_review', 'waiting_finance'),
      'add_evidence', i.stage = 'cleared' and (e.user_id = auth.uid() or i.recorded_by = auth.uid()),
      'resolve_evidence', v_fin and e.user_id is distinct from auth.uid() and i.recorded_by <> auth.uid() and exists (select 1 from public.expense_evidence v where v.claim_id = p_claim and v.resolved_at is null),
      'send_again', i.stage = 'rejected' and (e.user_id = auth.uid() or i.recorded_by = auth.uid())
              and not exists (select 1 from public.expense_items x where x.linked_claim_id = p_claim and x.stage not in ('rejected', 'withdrawn')),
      'pay', i.stage = 'cleared' and public.expense_is_finance(auth.uid(), i.company_id) and e.user_id is distinct from auth.uid() and public.claim_not_owed_reason(p_claim) is null
              and not exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim),
      'reverse_payment', public.expense_is_finance(auth.uid(), i.company_id) and e.user_id is distinct from auth.uid(),
      'reopen', i.stage = 'cleared' and v_fin and e.user_id is distinct from auth.uid() and i.recorded_by <> auth.uid() and public.claim_not_owed_reason(p_claim) is distinct from 'paid_directly'
              and not exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim),
      'original', (v_fin or public.has_role('hr_admin', i.company_id)) and e.user_id is distinct from auth.uid() and i.original_received_at is null));
end;
$$;

-- Employee costs on one project for Finance: pending, cleared and already counted in the final expenses, each cost once.
create or replace function public.expense_project_costs(p_project uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_company uuid;
begin
  perform public._exp_require_session();
  select company_id into v_company from public.proj_projects where id = p_project;
  if v_company is null or not (public.pbx_can_view_company(v_company) or public.expense_is_finance(auth.uid(), v_company)) then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('claim_id', i.claim_id, 'claimant', x.first_name || ' ' || x.last_name, 'purpose', i.purpose, 'date', i.expense_date,
      'currency', coalesce(a.project_currency, i.orig_currency), 'amount', coalesce(a.project_amount, a.amount),
      'counted', f.counted,
      'state', case when f.counted >= (select sum(coalesce(y.project_amount, y.amount)) from public.expense_allocations y where y.claim_id = i.claim_id and y.project_id = p_project) then 'in_final_expenses'
                    when i.stage = 'cleared' then 'cleared' else 'pending' end,
      'budget', public.expense_budget_state(i.claim_id, a.seq)) order by i.expense_date, i.claim_id)
    from public.expense_allocations a join public.expense_items i on i.claim_id = a.claim_id join public.employees x on x.id = i.employee_id
    cross join lateral (select coalesce(sum(r.actual_amount), 0) as counted from public.pbx_actual_rows r join public.pbx_actual_submissions s on s.id = r.submission_id
                          join public.pbx_budgets b on b.id = s.budget_id where r.claim_id = i.claim_id and b.project_id = p_project and s.status = 'approved') f
   where a.project_id = p_project and i.stage not in ('draft', 'rejected', 'withdrawn')), '[]'::jsonb);
end;
$$;

-- Who will receive it, shown before sending. Names and roles only.
create or replace function public.expense_route_preview(p_kind text, p_project uuid default null, p_employee uuid default null) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare e public.employees%rowtype; v_mgr uuid; v_leads text; v_self uuid;
begin
  perform public._exp_require_session();
  select * into e from public.employees where id = coalesce(p_employee, public.current_employee_id()) and deleted_at is null;
  if e.id is null or not (e.user_id is not distinct from auth.uid() or public.expense_is_finance(auth.uid(), e.company_id)
       or (p_project is not null and auth.uid() in (select public.expense_project_leads(p_project)))) then return null; end if;
  v_self := e.user_id;
  if v_self is not null and public.is_c_level(v_self, e.company_id) then return 'Finance'; end if;
  if p_kind = 'project' and p_project is null then return 'Finance, to identify the job'; end if;
  v_mgr := public.resolve_approver('direct_manager', e.id);
  if p_kind = 'project' and not (v_self is not null and public.expense_is_finance(v_self, e.company_id)) then
    if v_self in (select public.expense_project_leads(p_project)) then return 'Finance'; end if;
    select string_agg(public.pbx_name(u), ' or ') into v_leads from public.expense_project_leads(p_project) u;
    return coalesce(v_leads || ' (project manager), then Finance', 'held: this project has no project manager with an active account');
  end if;
  if v_mgr is null or v_mgr is not distinct from v_self or not public.expense_person_ok(v_mgr) then return 'held: no reporting manager is recorded (HR can fix this)'; end if;
  return public.pbx_name(v_mgr) || ' (reporting manager), then Finance';
end;
$$;

-- Why this row cannot be entered for that person on that job and date, or null. The same rule saving applies.
create or replace function public.expense_row_problem(p_employee uuid, p_project uuid, p_on date) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._exp_require_session();
  return public.expense_job_problem(auth.uid(), coalesce(p_employee, public.current_employee_id()), p_project, p_on);
end;
$$;

-- Who can be named as cover, for HR or Finance of the company.
create or replace function public.expense_cover_candidates(p_claim uuid) returns table (user_id uuid, name text) language plpgsql stable security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items x where x.claim_id = p_claim;
  if i.claim_id is null or not (public.has_role('hr_admin', i.company_id) or public.expense_is_finance(auth.uid(), i.company_id)) then return; end if;
  if i.stage in ('waiting_finance', 'held_job') then
    return query select p.id, coalesce(p.full_name, 'Unnamed') from public.profiles p
      where exists (select 1 from public.user_roles r where r.user_id = p.id and r.role in ('ceo', 'cto') and r.company_id is null and r.country_code is null and r.revoked_at is null)
        and public.expense_person_ok(p.id) and p.id <> auth.uid() and p.id not in (select public.expense_participants(p_claim)) order by 2;
    return;
  end if;
  return query select e.user_id, e.first_name || ' ' || e.last_name from public.employees e
    where e.company_id = i.company_id and e.user_id is not null and public.expense_person_ok(e.user_id) and e.id <> i.employee_id and e.user_id <> i.recorded_by order by 2;
end;
$$;

-- Reminders on the established rhythm, on the company's working days: after 2 the people who can act are reminded once; after 4 (or with nobody able to act, or
-- no calendar) HR and Finance of the company are told once. It decides nothing. Callable only by the service role or database owner; NOT scheduled.
create or replace function public.expense_run_reminders(p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; v_age int; v_who uuid[]; v_one uuid; v_reminded int := 0; v_flagged int := 0; v_failed int := 0;
begin
  for r in select i.claim_id, i.company_id, i.stage, i.version, i.stage_since, i.recorded_by, e.user_id, c.country_code
             from public.expense_items i join public.employees e on e.id = i.employee_id join public.companies c on c.id = i.company_id
            where i.stage like 'waiting%' or i.stage = 'held_job' loop
    begin
      v_age := public.hr_working_days_between(r.country_code, r.stage_since, p_now);
      if r.stage = 'waiting_confirmation' then v_who := array[coalesce(r.user_id, r.recorded_by)];
      elsif r.stage = 'waiting_review' then
        v_who := array(select distinct o.user_id from public.expense_operational(r.claim_id) o join public.expense_allocations a on a.claim_id = r.claim_id and a.seq = o.seq
                        where o.needed and o.user_id is not null and a.reviewed_version is distinct from r.version);
      elsif r.stage = 'waiting_founder' then v_who := array(select public.expense_founder_deciders(r.claim_id));
      elsif r.stage = 'waiting_finance' then v_who := array(select public.expense_clearers(r.claim_id));
      else v_who := array(select u from (select x.user_id as u from public.user_roles x where x.role = 'finance' and x.revoked_at is null and (x.company_id is null or x.company_id = r.company_id)
                                          union select y.finance_cover_user from public.expense_items y where y.claim_id = r.claim_id) z
                           where u is not null and u is distinct from r.user_id and public.expense_finance_acts(u, r.claim_id));
      end if;
      if coalesce(v_age, 0) >= 2 then
        foreach v_one in array v_who loop
          if public._hr_remind_once('exp2:' || r.claim_id || ':' || r.stage || ':' || v_one, array[v_one], 'approval_reminder', 'An expense is waiting for you.', jsonb_build_object('claim_id', r.claim_id)) then v_reminded := v_reminded + 1; end if;
        end loop;
      end if;
      if v_age is null or v_age >= 4 or cardinality(v_who) = 0 then
        if public._hr_remind_once('exp4:' || r.claim_id || ':' || r.stage,
             array(select u.user_id from public.user_roles u where u.role in ('finance', 'hr_admin') and u.revoked_at is null and (u.company_id is null or u.company_id = r.company_id) and u.user_id is distinct from r.user_id),
             'approval_overdue', 'An expense decision is overdue and may need authorised cover.', jsonb_build_object('claim_id', r.claim_id)) then v_flagged := v_flagged + 1; end if;
      end if;
    exception when others then v_failed := v_failed + 1; raise warning 'reminder for expense % failed: %', r.claim_id, sqlstate;
    end;
  end loop;
  return jsonb_build_object('step_reminders', v_reminded, 'overdue_flags', v_flagged, 'failed', v_failed);
end;
$$;
revoke all on function public.expense_run_reminders(timestamptz) from public, anon, authenticated;
do $$ begin if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.expense_run_reminders(timestamptz) to service_role; end if; end $$;

-- An older draft is classified when its owner sends it: one expense (and one claim) per line, keeping each line and its receipt.
create or replace function public.expense_classify(p_claim uuid, p_kind text, p_project uuid default null, p_job_reference text default null) returns setof uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.reimbursement_claims%rowtype; e public.employees%rowtype; l record; v_claim uuid; v_first boolean := true;
  v_job text := nullif(btrim(coalesce(p_job_reference, '')), '');
begin
  perform public._exp_require_session();
  select * into c from public.reimbursement_claims where id = p_claim and deleted_at is null for update;
  select * into e from public.employees where id = c.employee_id;
  if c.id is null or e.user_id is distinct from auth.uid() then raise exception 'That claim was not found.' using errcode = 'P0002'; end if;
  if exists (select 1 from public.expense_items where claim_id = p_claim) then return next p_claim; return; end if;
  if c.status <> 'draft' then raise exception 'Only a draft is classified. A claim already sent keeps its original route.' using errcode = '23514'; end if;
  if p_kind not in ('project', 'internal') or (p_kind = 'project' and p_project is null and v_job is null) then raise exception 'Choose Project (and the job) or Internal company.' using errcode = '22023'; end if;
  if p_kind = 'project' and p_project is not null and exists (select 1 from public.reimbursement_claim_lines x where x.claim_id = p_claim and not public.expense_may_use_job(auth.uid(), p_project, x.expense_date)) then
    raise exception 'That job is not one that can be used for every date on this draft. Give its reference instead.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.reimbursement_claim_lines where claim_id = p_claim) then raise exception 'Add an expense before submitting.' using errcode = '23514'; end if;
  perform public._exp_open();
  for l in select * from public.reimbursement_claim_lines where claim_id = p_claim order by line_no loop
    if v_first then v_claim := p_claim; v_first := false;
    else
      insert into public.reimbursement_claims (employee_id, currency, claim_date) values (c.employee_id, c.currency, c.claim_date) returning id into v_claim;
      update public.reimbursement_claim_lines set claim_id = v_claim, line_no = 1 where id = l.id;
    end if;
    insert into public.expense_items (claim_id, company_id, employee_id, kind, project_id, job_reference, recorded_by, incurred_by, expense_date, category, purpose, orig_amount, orig_currency)
    values (v_claim, e.company_id, e.id, p_kind, case when p_kind = 'project' then p_project end, case when p_kind = 'project' and p_project is null then v_job end, auth.uid(), e.id,
            l.expense_date, l.category, l.description, l.amount, c.currency);
    insert into public.expense_allocations (claim_id, seq, project_id, amount) values (v_claim, 1, case when p_kind = 'project' then p_project end, l.amount);
    update public.reimbursement_claims set total_amount = 0 where id = v_claim;   -- recomputed from its line by the total guard
    perform public._exp_log(v_claim, 'classified from an earlier draft', null);
    return next v_claim;
  end loop;
  update public.reimbursement_claims set total_amount = 0 where id = p_claim;
end;
$$;

-- ------------------------------------------------------------------------------------------------ bulk entry: the preview survives a reload
create or replace function public.expense_batch_save(p_batch uuid, p_version int, p_company uuid, p_source text, p_file_name text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare b public.expense_batches%rowtype;
begin
  perform public._exp_require_session();
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 200 or length(p_rows::text) > 400000 then raise exception 'A batch holds up to 200 rows.' using errcode = '22023'; end if;
  if p_batch is null then
    insert into public.expense_batches (created_by, company_id, source, file_name, rows) values (auth.uid(), coalesce(p_company, (select e.company_id from public.employees e where e.user_id = auth.uid() and e.deleted_at is null limit 1)), p_source, left(p_file_name, 200), p_rows) returning * into b;
  else
    select * into b from public.expense_batches where id = p_batch and created_by = auth.uid() for update;
    if b.id is null then raise exception 'That batch was not found.' using errcode = 'P0002'; end if;
    if p_version is distinct from b.version then raise exception 'This batch changed in another window. Reload it and check the preview again.' using errcode = 'P0001'; end if;
    update public.expense_batches set rows = p_rows, version = version + 1, updated_at = now() where id = p_batch returning * into b;
  end if;
  return jsonb_build_object('id', b.id, 'version', b.version);
end;
$$;

create or replace function public.expense_batch_get(p_batch uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', b.id, 'version', b.version, 'company_id', b.company_id, 'source', b.source, 'file_name', b.file_name, 'rows', b.rows,
      'saved', coalesce((select jsonb_agg(jsonb_build_object('claim_id', i.claim_id, 'client_key', i.client_key, 'stage', i.stage, 'version', i.version,
          'has_receipt', exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = i.claim_id and l.receipt_file_path is not null))) from public.expense_items i where i.batch_id = b.id and i.recorded_by = b.created_by), '[]'::jsonb))
    from public.expense_batches b where b.id = p_batch and b.created_by = auth.uid() and public.pay_session_active();
$$;

create or replace function public.expense_batch_list() returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'file_name', b.file_name, 'created_at', b.created_at, 'rows', jsonb_array_length(b.rows)) order by b.updated_at desc), '[]'::jsonb)
    from (select * from public.expense_batches where created_by = auth.uid() order by updated_at desc limit 10) b where public.pay_session_active();
$$;

-- Existing expenses of a person that a new row could repeat: shown in the preview, never merged by the system.
create or replace function public.expense_matches(p_employee uuid, p_amount numeric, p_currency text, p_date date) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare e public.employees%rowtype;
begin
  perform public._exp_require_session();
  select * into e from public.employees where id = p_employee;
  if e.id is null or not (e.user_id = auth.uid() or public.expense_is_finance(auth.uid(), e.company_id)
      or exists (select 1 from public.proj_projects pr where pr.company_id = e.company_id and auth.uid() in (select public.expense_project_leads(pr.id)))) then
    return '[]'::jsonb;
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('claim_id', c.id, 'date', l.expense_date, 'amount', coalesce(i.orig_amount, l.amount), 'currency', coalesce(i.orig_currency, c.currency), 'status', c.status))
    from public.reimbursement_claims c join public.reimbursement_claim_lines l on l.claim_id = c.id left join public.expense_items i on i.claim_id = c.id
   where c.employee_id = p_employee and c.deleted_at is null and c.status not in ('cancelled', 'rejected') and l.expense_date = p_date
     and coalesce(i.orig_amount, l.amount) = p_amount and coalesce(i.orig_currency, c.currency) = upper(p_currency)), '[]'::jsonb);
end;
$$;

revoke all on function public.expense_can_view(uuid), public.expense_can_view_receipt(uuid), public.expense_step(uuid), public._exp_row(public.expense_items), public.expense_sees_all(uuid) from public, anon, authenticated;
grant execute on function public.expense_can_view(uuid), public.expense_can_view_receipt(uuid) to authenticated;
revoke all on function public.expense_proof_path(uuid), public.expense_object_kept(text), public.expense_upload_unlinked(text), public.expense_row_problem(uuid, uuid, date) from public, anon;
grant execute on function public.expense_proof_path(uuid), public.expense_object_kept(text), public.expense_upload_unlinked(text), public.expense_row_problem(uuid, uuid, date) to authenticated;
revoke all on function public.expense_receipt_path(uuid), public.expense_may_read_object(text), public.expense_list(), public.expense_my_queue(), public.expense_view(uuid),
  public.expense_project_costs(uuid), public.expense_batch_save(uuid, int, uuid, text, text, jsonb), public.expense_batch_get(uuid), public.expense_batch_list(), public.expense_matches(uuid, numeric, text, date),
  public.expense_route_preview(text, uuid, uuid), public.expense_classify(uuid, text, uuid, text), public.expense_cover_candidates(uuid) from public, anon;
grant execute on function public.expense_receipt_path(uuid), public.expense_may_read_object(text), public.expense_list(), public.expense_my_queue(), public.expense_view(uuid),
  public.expense_project_costs(uuid), public.expense_batch_save(uuid, int, uuid, text, text, jsonb), public.expense_batch_get(uuid), public.expense_batch_list(), public.expense_matches(uuid, numeric, text, date),
  public.expense_route_preview(text, uuid, uuid), public.expense_classify(uuid, text, uuid, text), public.expense_cover_candidates(uuid) to authenticated;
