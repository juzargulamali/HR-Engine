-- Row 118 (Round B, decisions 13-19, 21): review, Finance clearance, splits, conversion, budget exceptions, direct reimbursement and the
-- one-payment rules. Additive and idempotent. Install order: after 20270126002900.
--
-- Changes existing behaviour: payroll_export_lines refuses (or, for the generator, skips) a claim that is not owed; the settlement claim list and
-- the reimbursements report leave out or mark such claims; claim_payroll_positions names them; only Finance reopens a settled project account.

alter table public.expense_allocations add column if not exists project_currency text;
alter table public.expense_allocations add column if not exists project_rate numeric(18,8);
alter table public.expense_allocations add column if not exists project_amount numeric(14,3);
alter table public.expense_allocations add column if not exists project_rate_source text;

create table if not exists public.expense_payments (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references reimbursement_claims(id),
  paid_on date not null,
  amount numeric(14,3) not null check (amount > 0),
  currency text not null,
  payee_employee_id uuid not null references employees(id),
  evidence_path text not null,                                 -- proof of the payment, kept apart from proof of the purchase
  evidence_sha256 text,
  reference text not null check (length(btrim(reference)) between 3 and 200),
  note text,
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default now(),
  reversed_at timestamptz,
  reversed_by uuid,
  reversal_reason text,
  constraint expense_payments_reversal check ((reversed_at is null) = (reversal_reason is null))
);
create unique index if not exists uq_expense_payments_live on public.expense_payments (claim_id) where reversed_at is null;
alter table public.expense_payments enable row level security;
revoke all on table public.expense_payments from anon, authenticated, public;

-- Evidence that arrives after an expense was cleared (it may already be paid or on payroll): it opens a review and changes nothing by itself.
create table if not exists public.expense_evidence (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references expense_items(claim_id),
  file_path text not null,
  file_sha256 text,
  note text not null check (length(btrim(note)) between 3 and 500),
  added_by uuid not null references auth.users(id),
  added_at timestamptz not null default now(),
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  resolution text
);
create index if not exists idx_expense_evidence_claim on public.expense_evidence (claim_id);
alter table public.expense_evidence enable row level security;
revoke all on table public.expense_evidence from anon, authenticated, public;

-- ------------------------------------------------------------------------------------------------ what is owed
create or replace function public.claim_not_owed_reason(p_claim uuid) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when exists (select 1 from public.expense_payments p where p.claim_id = p_claim and p.reversed_at is null) then 'paid_directly'
    else coalesce(
      (select i.paid_by from public.expense_items i where i.claim_id = p_claim and i.paid_by <> 'employee'),   -- company_card, company_bill or advance
      (select 'outside_employment' from public.expense_items i where i.claim_id = p_claim and public.expense_date_problem(i.employee_id, i.expense_date, true) is not null))
  end;
$$;

-- One entitlement, one payment: nothing that is paid already, paid by the company, or not yet cleared can reach a payroll run.
create or replace function public.expense_payroll_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_reason text;
begin
  if new.source_reference_type is distinct from 'reimbursement_claim' then return new; end if;
  perform 1 from public.reimbursement_claims c where c.id = new.source_reference_id for update;
  v_reason := public.claim_not_owed_reason(new.source_reference_id);
  if v_reason is null and exists (select 1 from public.expense_items i where i.claim_id = new.source_reference_id and i.stage <> 'cleared') then v_reason := 'not_cleared'; end if;
  if v_reason is null then return new; end if;
  if new.is_manual then
    raise exception '%', case when v_reason = 'paid_directly' then 'This expense was already reimbursed directly, so it cannot be put on payroll.'
      when v_reason = 'not_cleared' then 'This expense has not been cleared by Finance.'
      when v_reason = 'outside_employment' then 'The date of this cost is outside the person''s employment. Finance reopens and returns it.' else 'This cost was not paid with the employee''s own money, so nothing is owed to the employee.' end using errcode = '23514';
  end if;
  return null;   -- the run generator passes over it
end;
$$;
drop trigger if exists expense_payroll_guard on public.payroll_export_lines;
create trigger expense_payroll_guard before insert on public.payroll_export_lines for each row execute function public.expense_payroll_guard();

-- A claim line already on a run that has not been sent is checked again before the run moves on: the employment records may have been corrected since.
create or replace function public.expense_run_date_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_run uuid; v_n integer;
begin
  if tg_table_name = 'payroll_export_runs' then
    if not ((new.status::text in ('submitted', 'pending_approval', 'approved') and old.status is distinct from new.status) or (new.sent_at is not null and old.sent_at is null)) then return new; end if;
    v_run := new.id;
  else
    if exists (select 1 from public.payroll_export_runs r where r.id = new.run_id and r.sent_at is not null) then return new; end if;
    v_run := new.run_id;
  end if;
  select count(*) into v_n from public.payroll_export_lines l join public.expense_items i on i.claim_id = l.source_reference_id
   where l.run_id = v_run and l.source_reference_type = 'reimbursement_claim' and public.expense_date_problem(i.employee_id, i.expense_date, true) is not null;
  if v_n > 0 then
    raise exception 'This run carries % dated outside the person''s employment. Prepare the run again (a draft: Re-check for new lines; otherwise return it first) and it is left off. Nothing was changed.',
      case when v_n = 1 then '1 expense' else v_n || ' expenses' end using errcode = '23514', hint = 'expense_outside_employment';
  end if;
  return new;
end;
$$;
drop trigger if exists expense_run_date_guard on public.payroll_export_runs;
create trigger expense_run_date_guard before update of status, sent_at on public.payroll_export_runs for each row execute function public.expense_run_date_guard();
drop trigger if exists expense_file_date_guard on public.payroll_run_exports;
create trigger expense_file_date_guard before insert on public.payroll_run_exports for each row execute function public.expense_run_date_guard();

-- A file that proves something about an expense: one the signed-in person uploaded to their own folder, and not the purchase receipt again.
create or replace function public._exp_own_file(p_claim uuid, p_path text, p_sha text, p_missing text) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_self uuid;
begin
  if coalesce(p_path, '') = '' then raise exception '%', p_missing using errcode = '22023'; end if;
  select id into v_self from public.employees where user_id = auth.uid() and deleted_at is null limit 1;
  if v_self is null or p_path not like '%/' || v_self::text || '/receipts/%' then raise exception 'That file is not one you uploaded.' using errcode = '42501'; end if;
  if exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = p_claim and l.receipt_file_path = p_path)
     or (p_sha is not null and exists (select 1 from public.expense_items i where i.claim_id = p_claim and i.receipt_sha256 = p_sha)) then
    raise exception 'That is the purchase receipt. Attach the separate proof.' using errcode = '23514';
  end if;
end;
$$;

create or replace function public.expense_record_payment(p_claim uuid, p_paid_on date, p_amount numeric, p_currency text, p_reference text, p_note text default null,
  p_evidence_path text default null, p_evidence_sha256 text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.reimbursement_claims%rowtype; e public.employees%rowtype; v_id uuid;
begin
  perform public._exp_require_session();
  select * into c from public.reimbursement_claims where id = p_claim for update;
  select * into e from public.employees where id = c.employee_id;
  if c.id is null or not public.expense_is_finance(auth.uid(), e.company_id) then raise exception 'Only Finance of this company records a reimbursement.' using errcode = '42501'; end if;
  if e.user_id is not distinct from auth.uid() then raise exception 'Another Finance person records your own reimbursement.' using errcode = '42501'; end if;
  if c.status <> 'approved' then raise exception 'Only a cleared expense can be reimbursed.' using errcode = '23514'; end if;
  if public.claim_not_owed_reason(p_claim) in ('company_card', 'company_bill', 'advance') then raise exception 'This cost was not paid with the employee''s own money, so nothing is owed to the employee.' using errcode = '23514'; end if;
  select id into v_id from public.expense_payments where claim_id = p_claim and reversed_at is null and paid_on = p_paid_on and amount = p_amount and reference = btrim(p_reference);
  if v_id is not null then return v_id; end if;
  if public.claim_not_owed_reason(p_claim) = 'paid_directly' then raise exception 'A reimbursement is already recorded for this expense.' using errcode = '23505'; end if;
  if exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim) then
    raise exception 'This expense is already on a payroll run, so it is not paid a second time. Reject that run first if it has not been approved.' using errcode = '23514';
  end if;
  if exists (select 1 from public.expense_items i where i.claim_id = p_claim and public.expense_date_problem(i.employee_id, i.expense_date, true) is not null) then
    raise exception 'The date of this cost is outside the person''s employment, so it is not reimbursed. Reopen it and return it so that the date can be corrected. Nothing was recorded.'
      using errcode = '23514', hint = 'expense_outside_employment';
  end if;
  if p_amount is distinct from c.total_amount or upper(p_currency) is distinct from c.currency then raise exception 'The amount owed is % %.', c.currency, c.total_amount using errcode = '22023'; end if;
  if p_paid_on is null or p_paid_on > public.leave_local_today((select country_code from public.companies where id = e.company_id)) then raise exception 'Enter the date it was paid; it cannot be in the future.' using errcode = '22023'; end if;
  if coalesce(length(btrim(p_reference)), 0) < 3 then raise exception 'Give the bank or payment reference.' using errcode = '22023'; end if;
  perform public._exp_own_file(p_claim, p_evidence_path, p_evidence_sha256, 'Attach the proof of payment (bank confirmation or signed receipt of cash).');
  insert into public.expense_payments (claim_id, paid_on, amount, currency, payee_employee_id, reference, note, recorded_by, evidence_path, evidence_sha256)
  values (p_claim, p_paid_on, p_amount, c.currency, e.id, btrim(p_reference), nullif(btrim(coalesce(p_note, '')), ''), auth.uid(), p_evidence_path, p_evidence_sha256) returning id into v_id;
  perform public._exp_log(p_claim, 'reimbursed directly', p_reference);
  perform public._exp_notify(array[e.user_id], p_claim, 'A reimbursement was recorded for your expense.');
  return v_id;
end;
$$;

create or replace function public.expense_reverse_payment(p_payment uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.expense_payments%rowtype; e public.employees%rowtype;
begin
  perform public._exp_require_session();
  select * into p from public.expense_payments where id = p_payment for update;
  select * into e from public.employees where id = p.payee_employee_id;
  if p.id is null or not public.expense_is_finance(auth.uid(), e.company_id) or e.user_id is not distinct from auth.uid() then raise exception 'Only another Finance person of this company reverses it.' using errcode = '42501'; end if;
  if p.reversed_at is not null then return; end if;
  if coalesce(length(btrim(p_reason)), 0) < 3 then raise exception 'Say why the payment record is reversed.' using errcode = '22023'; end if;
  update public.expense_payments set reversed_at = now(), reversed_by = auth.uid(), reversal_reason = left(btrim(p_reason), 300) where id = p_payment;
  perform public._exp_log(p.claim_id, 'payment record reversed', p_reason);
end;
$$;

-- ------------------------------------------------------------------------------------------------ a final-expenses line that may be this expense
-- Only a question for Finance: an unlinked line of the same amount by the same person, paid the same way. Nothing is ever linked from it.
create or replace function public.expense_actual_matches(p_claim uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.expense_items i
                   join public.employees e on e.id = i.employee_id
                   join public.expense_allocations x on x.claim_id = i.claim_id
                   join public.pbx_budgets b on b.project_id = x.project_id
                   join public.pbx_actual_rows r on r.budget_id = b.id and r.claim_id is null and r.paid_by_user_id = e.user_id
                        and r.paid_via = case i.paid_by when 'employee' then 'personal' when 'advance' then 'advance' end
                   join public.pbx_actual_submissions s on s.id = r.submission_id and s.status <> 'returned'
                  where i.claim_id = p_claim and r.actual_amount = coalesce(x.project_amount, case when i.orig_currency = b.currency then x.amount end));
$$;
revoke all on function public.expense_actual_matches(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------------------------------------ budget position of an allocation
create or replace function public.expense_budget_state(p_claim uuid, p_seq int) returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a public.expense_allocations%rowtype; i public.expense_items%rowtype; b public.pbx_budgets%rowtype; v_approved numeric; v_used numeric; v_this numeric; v_unrated boolean;
begin
  select * into a from public.expense_allocations where claim_id = p_claim and seq = p_seq;
  select * into i from public.expense_items where claim_id = p_claim;
  if a.project_id is null then return 'overhead'; end if;
  select * into b from public.pbx_budgets where project_id = a.project_id;
  if b.id is null then return 'no_budget'; end if;
  if b.settlement_status = 'closed' then return 'closed'; end if;
  select coalesce(sum(total), 0) into v_approved from public.pbx_budget_versions where budget_id = b.id and status = 'approved';
  if not exists (select 1 from public.pbx_budget_versions where budget_id = b.id and status = 'approved' and kind = 'original') then return 'not_approved'; end if;
  -- All the parts of this expense on this job are one demand on its budget. Amounts are counted only in the budget's own currency.
  select sum(t.part), bool_or(t.part is null) into v_this, v_unrated
    from (select coalesce(x.project_amount, case when i.orig_currency = b.currency then x.amount end) as part
            from public.expense_allocations x where x.claim_id = p_claim and x.project_id = a.project_id) t;
  if v_unrated then return 'needs_project_rate'; end if;
  -- what approved final expenses already hold of this expense is in the total below, so only the rest is added
  v_this := greatest(0, v_this - coalesce((select sum(r.actual_amount) from public.pbx_actual_rows r join public.pbx_actual_submissions s on s.id = r.submission_id
                                            where r.claim_id = p_claim and s.budget_id = b.id and s.status = 'approved'), 0));
  select coalesce((select sum(r.actual_amount) from public.pbx_actual_rows r join public.pbx_actual_submissions s on s.id = r.submission_id
                    where s.budget_id = b.id and s.status = 'approved'), 0)
       + coalesce((select sum(greatest(0, t.part - coalesce((select sum(r.actual_amount) from public.pbx_actual_rows r join public.pbx_actual_submissions s on s.id = r.submission_id
                                                               where r.claim_id = t.claim_id and s.budget_id = b.id and s.status = 'approved'), 0)))
                     from (select x.claim_id, sum(coalesce(x.project_amount, case when o.orig_currency = b.currency then x.amount end)) as part
                             from public.expense_allocations x join public.expense_items o on o.claim_id = x.claim_id
                            where x.project_id = a.project_id and o.stage = 'cleared' and o.claim_id <> p_claim group by x.claim_id) t), 0)
    into v_used;
  return case when v_used + v_this > v_approved then 'over' else 'within' end;
end;
$$;

-- A project Finance may charge this expense to: one of the claimant's company, one the claimant was on that day, or one the person acting is Finance of.
create or replace function public.expense_chargeable(p_claim uuid, p_project uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.proj_projects pr join public.expense_items i on i.claim_id = p_claim join public.employees e on e.id = i.employee_id
                  where pr.id = p_project and pr.status <> 'archived'
                    and (pr.company_id = i.company_id or public.expense_is_finance(auth.uid(), pr.company_id)
                         or (e.user_id is not null and public.expense_may_use_job(e.user_id, pr.id, i.expense_date))));
$$;

-- ------------------------------------------------------------------------------------------------ decisions
create or replace function public._exp_end(p_claim uuid, p_decision text, p_reason text, p_seq int) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; v_stage text := case p_decision when 'return' then 'returned' else 'rejected' end;
begin
  if coalesce(length(btrim(p_reason)), 0) < 3 then raise exception 'Give the reason.' using errcode = '22023'; end if;
  select * into i from public.expense_items where claim_id = p_claim;
  select * into e from public.employees where id = i.employee_id;
  perform public._exp_open();
  if p_decision = 'return' then perform public._exp_bump(p_claim); end if;
  update public.reimbursement_claims set status = case when p_decision = 'return' then 'draft'::request_status else 'rejected'::request_status end,
         decided_at = case when p_decision = 'return' then null else now() end where id = p_claim;
  update public.expense_items set stage = v_stage, stage_since = now() where claim_id = p_claim;
  perform public._exp_log(p_claim, v_stage, p_reason, p_seq);
  perform public._exp_notify(array[e.user_id, i.recorded_by], p_claim, case v_stage when 'returned' then 'An expense was returned to you to fix.' else 'An expense was rejected.' end);
  return v_stage;
end;
$$;

create or replace function public.expense_confirm(p_claim uuid, p_version int, p_accept boolean, p_note text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  select * into e from public.employees where id = i.employee_id;
  if i.claim_id is null or e.user_id is distinct from auth.uid() then raise exception 'Only the person who paid confirms this expense.' using errcode = '42501'; end if;
  if i.stage <> 'waiting_confirmation' then return i.stage; end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  if not p_accept then return public._exp_end(p_claim, 'return', p_note, null); end if;
  update public.expense_items set confirmed_version = version, confirmed_by = auth.uid(), confirmed_note = null where claim_id = p_claim;
  perform public._exp_log(p_claim, 'confirmed by the payer', p_note);
  return public._exp_advance(p_claim);
end;
$$;

-- For someone who cannot confirm themselves (expense_offline_payer): Finance, or whoever entered it, records how the person confirmed this exact version.
-- Their account is left as it is. Whoever records this gives neither the clearance nor the independent exception (expense_participants).
create or replace function public.expense_confirm_offline(p_claim uuid, p_version int, p_how text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  -- read at save, and held until it commits, so restored access or a rehire cannot slip in between
  select * into e from public.employees where id = i.employee_id for share;
  perform 1 from public.profiles where id = e.user_id for share;
  if i.claim_id is null or not (i.recorded_by = auth.uid() or public.expense_is_finance(auth.uid(), i.company_id)) then raise exception 'Not yours to record.' using errcode = '42501'; end if;
  if not public.expense_offline_payer(e.id) then raise exception 'This person can sign in, so they confirm it themselves.' using errcode = '23514'; end if;
  if i.stage <> 'waiting_confirmation' then return i.stage; end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  if coalesce(length(btrim(p_how)), 0) < 10 then raise exception 'Say how and when the person confirmed it.' using errcode = '22023'; end if;
  update public.expense_items set confirmed_version = version, confirmed_by = auth.uid(), confirmed_note = left(btrim(p_how), 500) where claim_id = p_claim;
  perform public._exp_log(p_claim, 'payer confirmation recorded offline', p_how);
  return public._exp_advance(p_claim);
end;
$$;

-- The one way out of a delegated expense that nobody can confirm, correct or withdraw (expense_stranded): independent Finance rejects it with a
-- reason, through the ordinary audited rejection. Everything is read again under lock at the moment of deciding.
create or replace function public.expense_resolve_stranded(p_claim uuid, p_version int, p_reason text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null or not public.expense_is_finance(auth.uid(), i.company_id) or auth.uid() in (select public.expense_participants(p_claim)) then
    raise exception 'Only Finance of this company who had no part in this expense resolves it.' using errcode = '42501';
  end if;
  if i.stage <> 'waiting_confirmation' then return i.stage; end if;   -- already decided: a repeat records nothing
  -- held until this commits, so restored access, a rehire or a corrected date cannot slip in between
  select * into e from public.employees where id = i.employee_id for share;
  perform 1 from public.profiles where id in (e.user_id, i.recorded_by) for share;
  perform 1 from public.employees x where x.user_id = i.recorded_by for share;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  if not public.expense_stranded(p_claim) then
    raise exception 'This expense no longer needs resolving here: someone can confirm or correct it, or the facts changed. Reload the page. Nothing was changed.' using errcode = '23514', hint = 'expense_not_stranded';
  end if;
  return public._exp_end(p_claim, 'reject', p_reason, null);
end;
$$;

create or replace function public.expense_review(p_claim uuid, p_version int, p_decision text, p_reason text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; v_seqs int[]; s int;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null then raise exception 'That expense was not found.' using errcode = 'P0002'; end if;
  -- eligibility is read now: reassignment, an ended acting period, revoked access or a departure all apply
  select array_agg(distinct o.seq) into v_seqs from public.expense_operational(p_claim) o where o.needed and o.user_id = auth.uid();
  if v_seqs is null or exists (select 1 from public.employees e where e.id = i.employee_id and e.user_id = auth.uid()) then
    raise exception 'This expense is not yours to review.' using errcode = '42501';
  end if;
  if i.stage <> 'waiting_review' then
    if p_decision = 'approve' and exists (select 1 from public.expense_allocations a where a.claim_id = p_claim and a.reviewed_by = auth.uid() and a.reviewed_version = p_version) then return i.stage; end if;
    raise exception 'This expense is no longer waiting for your review (it is %).', replace(i.stage, '_', ' ') using errcode = '23514';
  end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  if p_decision in ('return', 'reject') then return public._exp_end(p_claim, p_decision, p_reason, v_seqs[1]); end if;
  if p_decision <> 'approve' then raise exception 'Choose approve, return or reject.' using errcode = '22023'; end if;
  foreach s in array v_seqs loop
    update public.expense_allocations set reviewed_by = auth.uid(), reviewed_at = now(), reviewed_version = i.version where claim_id = p_claim and seq = s and reviewed_version is distinct from i.version;
    if found then perform public._exp_log(p_claim, 'purpose verified', p_reason, s); end if;
  end loop;
  return public._exp_advance(p_claim);
end;
$$;

-- Finance's one decision. p may carry: reason, receipt_exception_note, late_note, budget_note, match_note.
-- No over-budget limit is delegated to Finance anywhere in this system, so a note cannot authorise one: whatever is outside the approved budget
-- (including additions already approved) goes to one independent authorised approver and stays pending until decided.
create or replace function public.expense_finance_decide(p_claim uuid, p_version int, p_decision text, p jsonb default '{}'::jsonb) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; c public.reimbursement_claims%rowtype; a record; v_state text; v_payable text; v_budget_issue boolean := false;
  v_note_receipt text := nullif(btrim(coalesce(p ->> 'receipt_exception_note', '')), '');
  v_late text := nullif(btrim(coalesce(p ->> 'late_note', '')), '');
  v_budget text := nullif(btrim(coalesce(p ->> 'budget_note', '')), '');
  v_match text;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null or auth.uid() not in (select public.expense_clearers(p_claim)) then
    raise exception 'Another Finance person of this company decides this one: not the person who paid, entered or verified it.' using errcode = '42501';
  end if;
  if i.stage = 'cleared' and p_decision = 'approve' then return 'cleared'; end if;
  if i.stage <> 'waiting_finance' then raise exception 'This expense is not waiting for Finance (it is %).', replace(i.stage, '_', ' ') using errcode = '23514'; end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  if p_decision in ('return', 'reject') then return public._exp_end(p_claim, p_decision, p ->> 'reason', null); end if;
  if p_decision <> 'approve' then raise exception 'Choose approve, return or reject.' using errcode = '22023'; end if;
  v_match := coalesce(nullif(btrim(coalesce(p ->> 'match_note', '')), ''), i.match_note);
  if exists (select 1 from public.expense_operational(p_claim) o join public.expense_allocations x on x.claim_id = p_claim and x.seq = o.seq where o.needed and x.reviewed_version is distinct from i.version) then
    perform public._exp_advance(p_claim);   -- the people changed since it reached Finance: it goes back for the missing check
    return 'waiting_review';
  end if;
  select * into c from public.reimbursement_claims where id = p_claim for update;
  select default_currency into v_payable from public.companies where id = i.company_id;
  if i.orig_currency <> v_payable and i.fx_rate is null then raise exception 'Record the conversion to % first.', v_payable using errcode = '23514'; end if;
  if not exists (select 1 from public.reimbursement_claim_lines where claim_id = p_claim and receipt_file_path is not null) and coalesce(v_note_receipt, i.receipt_exception_note) is null then
    raise exception 'There is no receipt. Record why it is accepted, or return it.' using errcode = '23514';
  end if;
  if i.original_required and i.original_received_at is null then raise exception 'The physical original has not been received and checked.' using errcode = '23514'; end if;
  if i.days_after_expense > 15 and coalesce(v_late, i.late_note) is null then raise exception 'It was sent more than 15 days after the expense date. Record your review.' using errcode = '23514'; end if;
  if (select count(*) from public.expense_possible_duplicates(p_claim)) > 0 and v_match is null then
    raise exception 'A similar expense exists. Check it and record why this is a separate cost, or reject it.' using errcode = '23514';
  end if;
  if public.expense_actual_matches(p_claim) and v_match is null then
    raise exception 'The project''s final expenses already show a payment of this amount by this person. Link it there, or record why this is a separate cost.' using errcode = '23514';
  end if;
  -- Two clearances of the same project budget take turns, so the second one sees what the first used.
  perform 1 from public.pbx_budgets b where b.project_id in (select x.project_id from public.expense_allocations x where x.claim_id = p_claim) order by b.id for update;
  for a in select seq from public.expense_allocations where claim_id = p_claim order by seq loop
    v_state := public.expense_budget_state(p_claim, a.seq);
    if v_state = 'closed' then raise exception 'That project account is settled. Finance reopens it, with a reason, before this is cleared.' using errcode = '23514'; end if;
    if v_state = 'needs_project_rate' then raise exception 'Record the rate into the project''s currency first.' using errcode = '23514'; end if;
    if v_state in ('no_budget', 'not_approved', 'over') then v_budget_issue := true; end if;
  end loop;
  if v_budget_issue and i.founder_by is null then
    perform public._exp_open();
    update public.expense_items set stage = 'waiting_founder', stage_since = now(), founder_required = true, budget_exception_note = coalesce(v_budget, budget_exception_note),
        receipt_exception_note = coalesce(v_note_receipt, receipt_exception_note), receipt_exception_by = case when v_note_receipt is null then receipt_exception_by else auth.uid() end,
        late_note = coalesce(v_late, late_note), match_note = v_match where claim_id = p_claim;
    perform public._exp_log(p_claim, 'sent for an authorised exception', v_budget);
    perform public._exp_notify((select array_agg(u) from public.expense_founder_deciders(p_claim) u), p_claim, 'An expense needs an exception decision.');
    return 'waiting_founder';
  end if;
  perform public._exp_open();
  update public.expense_items set stage = 'cleared', stage_since = now(), receipt_exception_note = coalesce(v_note_receipt, receipt_exception_note),
      receipt_exception_by = case when v_note_receipt is null then receipt_exception_by else auth.uid() end, late_note = coalesce(v_late, late_note),
      budget_exception_note = coalesce(v_budget, budget_exception_note), budget_exception_by = case when v_budget_issue then i.founder_by end, match_note = v_match where claim_id = p_claim;
  update public.reimbursement_claims set status = 'approved', decided_at = now() where id = p_claim;
  perform public._exp_log(p_claim, 'cleared by Finance', concat_ws(' · ', v_note_receipt, v_late, v_budget, v_match));
  perform public._exp_notify(array[(select user_id from public.employees where id = i.employee_id), i.recorded_by], p_claim, 'An expense was cleared by Finance.');
  return 'cleared';
end;
$$;

create or replace function public.expense_founder_decide(p_claim uuid, p_version int, p_approve boolean, p_reason text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null or not (auth.uid() in (select public.expense_founder_deciders(p_claim))
                               or (i.stage <> 'waiting_founder' and i.founder_by = auth.uid())) then
    raise exception 'An independent authorised approver of this company decides the exception.' using errcode = '42501';
  end if;
  if i.stage <> 'waiting_founder' then return i.stage; end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  if not p_approve then return public._exp_end(p_claim, 'reject', p_reason, null); end if;
  update public.expense_items set founder_by = auth.uid(), stage = 'waiting_finance', stage_since = now() where claim_id = p_claim;
  perform public._exp_log(p_claim, 'exception authorised', p_reason);
  perform public._exp_notify((select array_agg(u) from public.expense_clearers(p_claim) u), p_claim, 'An expense exception was authorised. Finance can clear it.');
  return 'waiting_finance';
end;
$$;

-- Split one cost across jobs and overhead. p_parts: [{project_id|null, amount, covers}] in the original currency; they must add up to the source.
-- A part whose job and amount are unchanged keeps the check already given to it; the others need a fresh one. Dividing a cost is preparing it.
create or replace function public.expense_split(p_claim uuid, p_version int, p_parts jsonb) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; v_sum numeric; v_n int; v_old jsonb; v_part record; v_hit int; v_used int[] := '{}';
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null or not public.expense_finance_acts(auth.uid(), p_claim)
     or exists (select 1 from public.employees e where e.id in (i.employee_id, i.incurred_by) and e.user_id = auth.uid()) then
    raise exception 'Only another Finance person of this company splits this cost.' using errcode = '42501';
  end if;
  if i.stage not in ('held_job', 'waiting_review', 'waiting_finance') then raise exception 'It can be split only while it is being reviewed.' using errcode = '23514'; end if;
  -- the same split sent again (a lost answer) changes nothing
  if (select jsonb_agg(jsonb_build_array(a.project_id, a.amount::float8, a.covers) order by a.seq) from public.expense_allocations a where a.claim_id = p_claim)
     = (select jsonb_agg(jsonb_build_array(nullif(x ->> 'project_id', '')::uuid, (x ->> 'amount')::numeric(14,3)::float8, nullif(btrim(coalesce(x ->> 'covers', '')), '')) order by o) from jsonb_array_elements(p_parts) with ordinality t(x, o)) then
    return i.stage;
  end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  select count(*), coalesce(sum((x ->> 'amount')::numeric), 0) into v_n, v_sum from jsonb_array_elements(p_parts) x;
  if v_n < 1 or v_n > 20 or v_sum <> i.orig_amount then raise exception 'The parts must add up to exactly % %.', i.orig_currency, i.orig_amount using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_parts) x where (x ->> 'amount')::numeric <= 0 or (x ->> 'amount')::numeric <> round((x ->> 'amount')::numeric, public.pbx_currency_decimals(i.orig_currency))
              or (nullif(x ->> 'project_id', '') is not null and not public.expense_chargeable(p_claim, (x ->> 'project_id')::uuid))) then
    raise exception 'Each part needs an amount above zero and, for a job, one this cost can be charged to.' using errcode = '22023';
  end if;
  if v_n > 1 and exists (select 1 from jsonb_array_elements(p_parts) x where length(btrim(coalesce(x ->> 'covers', ''))) < 3) then
    raise exception 'Say what each part covers: whoever checks a part sees that, not the whole receipt.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(to_jsonb(a) order by a.seq), '[]'::jsonb) into v_old from public.expense_allocations a where a.claim_id = p_claim;
  delete from public.expense_allocations where claim_id = p_claim;
  insert into public.expense_allocations (claim_id, seq, project_id, amount, covers, allocated_by)
  select p_claim, o, nullif(x ->> 'project_id', '')::uuid, (x ->> 'amount')::numeric, left(nullif(btrim(coalesce(x ->> 'covers', '')), ''), 200), auth.uid()
    from jsonb_array_elements(p_parts) with ordinality t(x, o);
  for v_part in select seq, project_id, amount from public.expense_allocations where claim_id = p_claim order by seq loop
    select (x ->> 'seq')::int into v_hit from jsonb_array_elements(v_old) x
     where (x ->> 'project_id')::uuid is not distinct from v_part.project_id and (x ->> 'amount')::numeric = v_part.amount
       and (x ->> 'reviewed_version')::int = i.version and not (x ->> 'seq')::int = any (v_used) limit 1;
    if v_hit is not null then
      v_used := v_used || v_hit;
      update public.expense_allocations a set reviewed_by = (x ->> 'reviewed_by')::uuid, reviewed_at = (x ->> 'reviewed_at')::timestamptz, reviewed_version = i.version
        from jsonb_array_elements(v_old) x where a.claim_id = p_claim and a.seq = v_part.seq and (x ->> 'seq')::int = v_hit;
    end if;
  end loop;
  update public.expense_items set budget_exception_by = null, budget_exception_note = null, founder_by = null, founder_required = false where claim_id = p_claim;
  perform public._exp_log(p_claim, 'split', format('was %s; now %s', (select string_agg(x ->> 'amount', ' + ') from jsonb_array_elements(v_old) x), (select string_agg(x ->> 'amount', ' + ') from jsonb_array_elements(p_parts) x)));
  perform public._exp_bump(p_claim);
  return public._exp_advance(p_claim);
end;
$$;

-- Finance verifies the conversion into the reimbursement currency, and where needed into each project's currency. Recording it is preparing the case.
create or replace function public.expense_convert(p_claim uuid, p_version int, p_rate numeric, p_source text, p_date date, p_seq int default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; a public.expense_allocations%rowtype; v_payable text; v_project text; v_amount numeric;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null or not public.expense_finance_acts(auth.uid(), p_claim)
     or exists (select 1 from public.employees e where e.id in (i.employee_id, i.incurred_by) and e.user_id = auth.uid()) then
    raise exception 'Only another Finance person of this company records the conversion.' using errcode = '42501';
  end if;
  if i.stage not in ('held_job', 'waiting_review', 'waiting_finance') then raise exception 'The conversion is recorded while the expense is being reviewed.' using errcode = '23514'; end if;
  if p_rate is null or p_rate <= 0 or coalesce(length(btrim(p_source)), 0) < 3 or p_date is null then raise exception 'Give the rate, where it comes from and its date.' using errcode = '22023'; end if;
  -- the same conversion sent again changes nothing
  if p_seq is null and i.fx_rate = p_rate and i.fx_date = p_date and i.fx_source = left(btrim(p_source), 200) then return i.stage; end if;
  if p_seq is not null and exists (select 1 from public.expense_allocations x where x.claim_id = p_claim and x.seq = p_seq and x.project_rate = p_rate and x.project_rate_source = left(btrim(p_source) || ', ' || p_date, 200)) then return i.stage; end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  perform public._exp_open();
  if p_seq is null then
    select default_currency into v_payable from public.companies where id = i.company_id;
    if i.orig_currency = v_payable then raise exception 'This cost is already in %.', v_payable using errcode = '23514'; end if;
    v_amount := round(i.orig_amount * p_rate, public.pbx_currency_decimals(v_payable));
    update public.reimbursement_claims set currency = v_payable where id = p_claim;
    update public.reimbursement_claim_lines set amount = v_amount where claim_id = p_claim;
    update public.expense_items set fx_rate = p_rate, fx_source = left(btrim(p_source), 200), fx_date = p_date where claim_id = p_claim;
    perform public._exp_log(p_claim, 'converted', format('%s %s at %s = %s %s (%s, %s)%s', i.orig_currency, i.orig_amount, p_rate, v_payable, v_amount, btrim(p_source), p_date,
      case when i.fx_rate is not null then format('; was rate %s (%s, %s)', i.fx_rate, i.fx_source, i.fx_date) else '' end));
  else
    select * into a from public.expense_allocations where claim_id = p_claim and seq = p_seq;
    select b.currency into v_project from public.pbx_budgets b where b.project_id = a.project_id;
    if v_project is null then raise exception 'That part has no project budget to convert into.' using errcode = '23514'; end if;
    v_amount := round(a.amount * p_rate, public.pbx_currency_decimals(v_project));
    update public.expense_allocations set project_currency = v_project, project_rate = p_rate, project_rate_source = left(btrim(p_source) || ', ' || p_date, 200), project_amount = v_amount
     where claim_id = p_claim and seq = p_seq;
    perform public._exp_log(p_claim, 'project amount recorded', format('%s %s at %s = %s %s%s', i.orig_currency, a.amount, p_rate, v_project, v_amount,
      case when a.project_rate is not null then format('; was rate %s', a.project_rate) else '' end), p_seq);
  end if;
  -- an exception given on the earlier figure is not carried to the new one; purpose checks (made on the original amount) stand
  update public.expense_items set budget_exception_by = null, founder_by = null, founder_required = false where claim_id = p_claim;
  perform public._exp_bump(p_claim);
  return i.stage;
end;
$$;

create or replace function public.expense_route_job(p_claim uuid, p_project uuid, p_reason text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null or not public.expense_finance_acts(auth.uid(), p_claim)
     or exists (select 1 from public.employees e where e.id in (i.employee_id, i.incurred_by) and e.user_id = auth.uid()) then
    raise exception 'Another Finance person of this company routes an unlisted job.' using errcode = '42501';
  end if;
  if i.stage <> 'held_job' then return i.stage; end if;
  if coalesce(length(btrim(p_reason)), 0) < 3 or not public.expense_chargeable(p_claim, p_project) then raise exception 'Choose a project this cost can be charged to and say how you identified it.' using errcode = '22023'; end if;
  update public.expense_items set project_id = p_project where claim_id = p_claim;
  update public.expense_allocations set project_id = p_project, allocated_by = auth.uid() where claim_id = p_claim;
  perform public._exp_log(p_claim, 'job identified', format('%s (given as: %s)', p_reason, i.job_reference));
  perform public._exp_bump(p_claim);
  return public._exp_advance(p_claim);
end;
$$;

-- Cover for one expense, attributable and revocable. While it waits for review: a named checker. While it waits for Finance: the global CEO or CTO,
-- explicitly authorised until a date. Neither ever lets a person decide what they had a hand in.
create or replace function public.expense_set_cover(p_claim uuid, p_user uuid, p_reason text, p_until date default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; v_today date; v_finance boolean;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null or not (public.has_role('hr_admin', i.company_id) or public.expense_is_finance(auth.uid(), i.company_id)) then raise exception 'HR or Finance of this company names a cover.' using errcode = '42501'; end if;
  if i.stage not in ('waiting_review', 'waiting_finance', 'held_job') then raise exception 'A cover is named while the expense is waiting for review or Finance.' using errcode = '23514'; end if;
  if coalesce(length(btrim(p_reason)), 0) < 3 then raise exception 'Say why.' using errcode = '22023'; end if;
  if exists (select 1 from public.employees e where e.id = i.employee_id and e.user_id = auth.uid()) then raise exception 'You cannot arrange cover for your own expense.' using errcode = '42501'; end if;
  v_finance := i.stage in ('waiting_finance', 'held_job');
  if p_user is not null and (not public.expense_person_ok(p_user) or p_user = i.recorded_by or exists (select 1 from public.employees e where e.id = i.employee_id and e.user_id = p_user)) then
    raise exception 'That person cannot cover this expense.' using errcode = '42501';
  end if;
  if v_finance and p_user is not null then
    select public.leave_local_today(c.country_code) into v_today from public.companies c where c.id = i.company_id;
    if p_user = auth.uid() then raise exception 'Somebody else authorises your cover.' using errcode = '42501'; end if;
    if not exists (select 1 from public.user_roles r where r.user_id = p_user and r.role in ('ceo', 'cto') and r.company_id is null and r.country_code is null and r.revoked_at is null) then
      raise exception 'Finance cover is the global CEO or CTO.' using errcode = '42501';
    end if;
    if p_user in (select public.expense_participants(p_claim)) then raise exception 'That person already had a hand in this expense, so cannot clear it.' using errcode = '42501'; end if;
    if p_until is null or p_until < v_today then raise exception 'Say until which date the cover applies.' using errcode = '22023'; end if;
  end if;
  if v_finance then
    update public.expense_items set finance_cover_user = p_user, finance_cover_until = case when p_user is not null then p_until end, finance_cover_by = auth.uid() where claim_id = p_claim;
  else
    update public.expense_items set cover_user_id = p_user where claim_id = p_claim;
  end if;
  perform public._exp_log(p_claim, case when p_user is null then 'cover removed' when v_finance then 'Finance cover authorised: ' || public.pbx_name(p_user) || ' until ' || p_until else 'cover named: ' || public.pbx_name(p_user) end, p_reason);
  perform public._exp_advance(p_claim);
end;
$$;

create or replace function public.expense_record_original(p_claim uuid, p_note text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null or not (public.expense_finance_acts(auth.uid(), p_claim) or public.has_role('hr_admin', i.company_id))
     or exists (select 1 from public.employees e where e.id = i.employee_id and e.user_id = auth.uid()) then
    raise exception 'Someone in Finance or HR other than the claimant records the original.' using errcode = '42501';
  end if;
  update public.expense_items set original_required = true, original_received_by = auth.uid(), original_received_at = now() where claim_id = p_claim and original_received_at is null;
  if found then perform public._exp_log(p_claim, 'physical original received and checked', p_note); end if;
end;
$$;

-- Before any money moved, Finance can take a cleared expense back for a fresh review. The earlier decision stays in the history.
create or replace function public.expense_reopen(p_claim uuid, p_reason text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; c public.reimbursement_claims%rowtype;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  select * into c from public.reimbursement_claims where id = p_claim for update;
  if i.claim_id is null or not public.expense_finance_acts(auth.uid(), p_claim) or auth.uid() = i.recorded_by
     or exists (select 1 from public.employees e where e.id in (i.employee_id, i.incurred_by) and e.user_id = auth.uid()) then
    raise exception 'Only an independent Finance person reopens it.' using errcode = '42501';
  end if;
  if i.stage <> 'cleared' then return i.stage; end if;
  if coalesce(length(btrim(p_reason)), 0) < 3 then raise exception 'Give the reason.' using errcode = '22023'; end if;
  if public.claim_not_owed_reason(p_claim) = 'paid_directly' or exists (select 1 from public.payroll_export_lines where source_reference_type = 'reimbursement_claim' and source_reference_id = p_claim) then
    raise exception 'Money is already committed for this expense. Correct it by a reversal or a new, linked entry.' using errcode = '23514';
  end if;
  perform public._exp_open();
  perform public._exp_log(p_claim, 'reopened by Finance', format('%s (was cleared %s %s on %s)', p_reason, c.currency, c.total_amount, c.decided_at::date));
  update public.reimbursement_claims set status = 'submitted', decided_at = null where id = p_claim;
  update public.expense_items set stage = 'waiting_finance', stage_since = now(), budget_exception_by = null where claim_id = p_claim;
  perform public._exp_bump(p_claim);
  return 'waiting_finance';
end;
$$;

-- ------------------------------------------------------------------------------------------------ evidence that arrives after clearance
create or replace function public.expense_add_evidence(p_claim uuid, p_path text, p_sha256 text, p_note text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; v_id uuid;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null or not (auth.uid() = i.recorded_by or exists (select 1 from public.employees e where e.id = i.employee_id and e.user_id = auth.uid())) then
    raise exception 'That expense was not found.' using errcode = 'P0002';
  end if;
  if i.stage <> 'cleared' then raise exception 'Evidence is added this way after Finance has cleared an expense.' using errcode = '23514'; end if;
  perform public._exp_own_file(p_claim, p_path, p_sha256, 'Attach the new evidence.');
  if coalesce(length(btrim(p_note)), 0) < 3 then raise exception 'Say what the new evidence shows.' using errcode = '22023'; end if;
  select id into v_id from public.expense_evidence where claim_id = p_claim and file_path = p_path;
  if v_id is not null then return v_id; end if;
  insert into public.expense_evidence (claim_id, file_path, file_sha256, note, added_by) values (p_claim, p_path, p_sha256, left(btrim(p_note), 500), auth.uid()) returning id into v_id;
  perform public._exp_log(p_claim, 'new evidence added for review', p_note);
  perform public._exp_notify((select array_agg(u) from (select r.user_id u from public.user_roles r where r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = i.company_id)) x), p_claim, 'New evidence was added to a cleared expense.');
  return v_id;
end;
$$;

create or replace function public.expense_resolve_evidence(p_evidence uuid, p_outcome text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.expense_evidence%rowtype; i public.expense_items%rowtype;
begin
  perform public._exp_require_session();
  select * into v from public.expense_evidence where id = p_evidence for update;
  select * into i from public.expense_items where claim_id = v.claim_id;
  if v.id is null or not public.expense_finance_acts(auth.uid(), v.claim_id) or auth.uid() = i.recorded_by
     or exists (select 1 from public.employees e where e.id = i.employee_id and e.user_id = auth.uid()) then
    raise exception 'Only an independent Finance person answers this.' using errcode = '42501';
  end if;
  if v.resolved_at is not null then return; end if;
  if coalesce(length(btrim(p_outcome)), 0) < 3 then raise exception 'Say what you decided. A correction is made by reversing the payment record or rejecting the unapproved run, then reopening.' using errcode = '22023'; end if;
  update public.expense_evidence set resolved_by = auth.uid(), resolved_at = now(), resolution = left(btrim(p_outcome), 500) where id = p_evidence;
  perform public._exp_log(v.claim_id, 'new evidence reviewed', p_outcome);
  perform public._exp_notify(array[v.added_by], v.claim_id, 'Finance reviewed the new evidence on your expense.');
end;
$$;

-- ------------------------------------------------------------------------------------------------ the project budget shows each cost once
create or replace function public.expense_actual_link_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_project uuid; v_currency text; i public.expense_items%rowtype; v_limit numeric; v_unrated boolean; v_used numeric; v_carried boolean;
begin
  select b.project_id, b.currency into v_project, v_currency from public.pbx_budgets b where b.id = new.budget_id;
  if new.claim_id is not null then select * into i from public.expense_items where claim_id = new.claim_id; end if;
  if i.claim_id is not null then
    select sum(t.part), bool_or(t.part is null) into v_limit, v_unrated
      from (select coalesce(a.project_amount, case when i.orig_currency = v_currency then a.amount end) as part
              from public.expense_allocations a where a.claim_id = new.claim_id and a.project_id = v_project) t;
    if v_unrated is null then raise exception 'That expense is not charged to this project.' using errcode = '23514'; end if;
    if v_unrated then raise exception 'Finance records the rate into the project''s currency before this expense is linked.' using errcode = '23514'; end if;
    -- a link already in the final expenses being corrected is carried over as it was
    v_carried := exists (select 1 from public.pbx_actual_submissions c join public.pbx_actual_rows r on r.submission_id = c.parent_submission_id
                          where c.id = new.submission_id and r.claim_id = new.claim_id);
    if new.paid_via = 'advance' then
      if i.paid_by <> 'advance' then raise exception 'That expense was not paid from the advance.' using errcode = '23514'; end if;
      if not exists (select 1 from public.employees e where e.id = i.employee_id and e.user_id = new.paid_by_user_id) then
        raise exception 'That receipt belongs to another person than the one who paid this line.' using errcode = '23514';
      end if;
      if i.stage in ('draft', 'rejected', 'withdrawn') and not v_carried then raise exception 'That receipt is not sent or cleared, so it cannot be linked.' using errcode = '23514'; end if;
    elsif i.paid_by = 'advance' and not v_carried then
      raise exception 'That expense was paid from the advance: enter it on an advance line and choose its receipt there.' using errcode = '23514';
    end if;
    select coalesce(sum(r.actual_amount), 0) into v_used from public.pbx_actual_rows r join public.pbx_actual_submissions s on s.id = r.submission_id
     where s.budget_id = new.budget_id and r.claim_id = new.claim_id and r.id is distinct from new.id and (s.status <> 'returned' or s.id = new.submission_id);
    if v_used + coalesce(new.actual_amount, 0) > v_limit then
      raise exception 'That expense is already counted in these final expenses, or the line is more than that receipt has left. Use separate lines for separate receipts.' using errcode = '23514';
    end if;
  elsif new.claim_id is null and new.paid_via = 'personal' and exists (
      select 1 from public.expense_items o join public.expense_allocations a on a.claim_id = o.claim_id and a.project_id = v_project
        join public.employees e on e.id = o.employee_id and e.user_id = new.paid_by_user_id
       where o.stage not in ('draft', 'rejected', 'withdrawn') and o.paid_by = 'employee'
         and coalesce(a.project_amount, case when o.orig_currency = v_currency then a.amount end) = new.actual_amount) then
    raise exception 'This personal payment matches an expense already entered for this project. Choose "Already in an employee claim" and link it, so it is paid once.' using errcode = '23514';
  end if;
  return new;
end;
$$;
do $keep$
declare
  def text := pg_get_functiondef('public.pbx_save_actuals_draft(uuid,integer,jsonb,jsonb)'::regprocedure);
  old constant text := E'    else\n      v_claim := null;\n    end if;\n    v_foreign';
  new constant text := E'    elsif v_via is distinct from ''advance'' or coalesce(v_amount, 0) <= 0 then\n      v_claim := null;  -- an advance line may name the receipt entered for it; the link guard checks it\n    end if;\n    v_foreign';
begin
  if position(new in def) > 0 then return; end if;
  if position(old in def) = 0 then raise exception 'The final-expenses save function is not as expected; nothing was changed.'; end if;
  execute replace(def, old, new);
end
$keep$;
alter table public.pbx_actual_rows drop constraint if exists pbx_actual_rows_claim;
alter table public.pbx_actual_rows add constraint pbx_actual_rows_claim check (claim_id is null or paid_via in ('existing_claim', 'advance'));
drop trigger if exists expense_actual_link_guard on public.pbx_actual_rows;
create trigger expense_actual_link_guard before insert or update on public.pbx_actual_rows for each row execute function public.expense_actual_link_guard();

-- Only Finance reopens a settled account (decision 16). Executive review of what follows is unchanged.
create or replace function public.pbx_reopen_settlement(p_budget_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare b pbx_budgets; v_reason text := btrim(coalesce(p_reason, ''));
begin
  b := pbx_lock_budget(p_budget_id);
  if not pbx_is_finance(b.company_id) then
    raise exception 'Only Finance of this company can reopen settlement' using errcode = '42501';
  end if;
  if b.settlement_status <> 'closed' then raise exception 'Settlement is not closed' using errcode = '23514'; end if;
  if length(v_reason) < 3 then raise exception 'Give the reason for reopening settlement' using errcode = '22023'; end if;
  update pbx_budgets set settlement_status = 'open', settlement_closed_at = null, settlement_closed_by = null,
         settlement_note = 'Reopened: ' || left(v_reason, 480), row_version = row_version + 1 where id = b.id;
end;
$$;

-- ------------------------------------------------------------------------------------------------ existing readers
create or replace function public.claim_payroll_positions(p_claim_ids uuid[])
returns table (claim_id uuid, payroll_position text, run_id uuid, period_month int, period_year int, run_status text, sent_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.id,
         case when r.id is not null then case when r.sent_at is not null then 'on_a_sent_run' else 'on_a_run_not_sent' end
              else coalesce(public.claim_not_owed_reason(c.id), 'not_on_a_run') end,
         case when public.has_role('finance'::app_role, e.company_id) or public.has_role('hr_admin'::app_role, e.company_id)
                or public.has_role('ceo'::app_role, e.company_id) or public.has_role('cto'::app_role, e.company_id) then r.id end,
         r.period_month, r.period_year, r.status::text, r.sent_at
  from reimbursement_claims c
  join employees e on e.id = c.employee_id
  left join payroll_export_lines l on l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = c.id
  left join payroll_export_runs r on r.id = l.run_id
  where auth.uid() is not null
    and c.id = any (p_claim_ids)
    and c.status = 'approved'
    and (c.employee_id = public.current_employee_id()
         or public.is_manager_of(c.employee_id)
         or public.has_role('hr_admin'::app_role, e.company_id) or public.has_role('finance'::app_role, e.company_id)
         or public.has_role('ceo'::app_role, e.company_id) or public.has_role('cto'::app_role, e.company_id));
$$;

-- The final settlement's claim list: patched in place, and refused if the text they are patched at has moved.
do $patch$
declare v_oid oid; v_def text; v_new text;
begin
  select p.oid into v_oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosrc like '%(c.status in (''approved'', ''submitted'', ''pending_approval'') or pl.id is not null)%';
  if v_oid is null then raise exception 'Row 118: the settlement claim list was not found'; end if;
  v_def := pg_get_functiondef(v_oid);
  if position('claim_not_owed_reason' in v_def) = 0 then
    v_new := replace(v_def, 'or pl.id is not null);', 'or pl.id is not null) and (pl.id is not null or public.claim_not_owed_reason(c.id) is null);');
    if v_new = v_def then raise exception 'Row 118: the settlement claim list could not be patched'; end if;
    execute v_new;
  end if;

end
$patch$;

revoke all on function public.claim_not_owed_reason(uuid), public.expense_payroll_guard(), public.expense_run_date_guard(), public.expense_budget_state(uuid, int), public._exp_end(uuid, text, text, int), public.expense_actual_link_guard(),
  public.expense_chargeable(uuid, uuid), public._exp_own_file(uuid, text, text, text) from public, anon, authenticated;
do $grants$
declare f text;
begin
  foreach f in array array['expense_record_payment(uuid, date, numeric, text, text, text, text, text)', 'expense_add_evidence(uuid, text, text, text)', 'expense_resolve_evidence(uuid, text)', 'expense_reverse_payment(uuid, text)', 'expense_confirm(uuid, int, boolean, text)',
    'expense_confirm_offline(uuid, int, text)', 'expense_review(uuid, int, text, text)', 'expense_finance_decide(uuid, int, text, jsonb)', 'expense_founder_decide(uuid, int, boolean, text)',
    'expense_split(uuid, int, jsonb)', 'expense_convert(uuid, int, numeric, text, date, int)', 'expense_route_job(uuid, uuid, text)', 'expense_set_cover(uuid, uuid, text, date)',
    'expense_record_original(uuid, text)', 'expense_reopen(uuid, text)', 'expense_resolve_stranded(uuid, int, text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end
$grants$;
