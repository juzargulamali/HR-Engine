-- Row 131.
-- Q9: the CEO or CTO who actually manages a Finance employee may confirm the purpose and clear that person's own straightforward expense
-- in one decision, stored as the two checks, bound to that exact version.
-- Q10: such a claim is paid through payroll by default. For a direct payment it is reserved first (so payroll and settlement pass over it),
-- the claimant records the proof, and the same approver confirms before anything counts as paid.
-- Additive. No data is rewritten. Every other claim keeps its two separate checks.

create table if not exists public.expense_founder_clearances (
  id          uuid primary key default gen_random_uuid(),
  claim_id    uuid not null references public.expense_items(claim_id),
  version     int not null,
  snapshot    text not null,
  founder_id  uuid not null references auth.users(id),
  note        text,
  at          timestamptz not null default now()
);
create index if not exists idx_expense_founder_clearances_claim on public.expense_founder_clearances (claim_id, at desc);
alter table public.expense_founder_clearances enable row level security;
revoke all on table public.expense_founder_clearances from public, anon, authenticated;

create table if not exists public.expense_direct_reservations (
  id            uuid primary key default gen_random_uuid(),
  claim_id      uuid not null references public.expense_items(claim_id),
  clearance_id  uuid not null references public.expense_founder_clearances(id),
  amount        numeric(14,3) not null,
  currency      text not null,
  status        text not null default 'reserved' check (status in ('reserved', 'proof_recorded', 'confirmed', 'released')),
  reserved_by   uuid not null references auth.users(id),
  reserved_at   timestamptz not null default now(),
  paid_on       date,
  reference     text,
  evidence_path text,
  evidence_sha256 text,
  proof_at      timestamptz,
  closed_by     uuid references auth.users(id),
  closed_at     timestamptz,
  close_note    text,
  payment_id    uuid references public.expense_payments(id)
);
create unique index if not exists uq_expense_direct_live on public.expense_direct_reservations (claim_id) where status in ('reserved', 'proof_recorded');
alter table public.expense_direct_reservations enable row level security;
revoke all on table public.expense_direct_reservations from public, anon, authenticated;
alter table public.expense_direct_reservations add column if not exists proof_id uuid;
alter table public.expense_direct_reservations add column if not exists doubt_note text;
alter table public.expense_direct_reservations add column if not exists doubt_at timestamptz;

-- Every proof ever recorded, one row per revision. The reservation points at the current one; earlier ones are kept.
create table if not exists public.expense_direct_proofs (
  id                uuid primary key default gen_random_uuid(),
  reservation_id    uuid not null references public.expense_direct_reservations(id),
  claim_id          uuid not null references public.expense_items(claim_id),
  paid_on           date not null,
  amount            numeric(14,3) not null,
  currency          text not null,
  payee_employee_id uuid not null references public.employees(id),
  reference         text not null,
  evidence_path     text not null,
  evidence_sha256   text,
  recorded_by       uuid not null references auth.users(id),
  recorded_at       timestamptz not null default now()
);
create index if not exists idx_expense_direct_proofs_claim on public.expense_direct_proofs (claim_id);
alter table public.expense_direct_proofs enable row level security;
revoke all on table public.expense_direct_proofs from public, anon, authenticated;

-- A bank reversal of a direct payment: reported, checked by a different Finance person, then one repayment route. The payment and its
-- history stay; the claim is held (paid by nothing) until a route is chosen.
create table if not exists public.expense_payment_reversals (
  id              uuid primary key default gen_random_uuid(),
  claim_id        uuid not null references public.expense_items(claim_id),
  payment_id      uuid not null references public.expense_payments(id),
  amount          numeric(14,3) not null check (amount > 0),
  currency        text not null,
  reversed_on     date not null,
  reason          text not null,
  evidence_path   text not null,
  evidence_sha256 text,
  prepared_by     uuid not null references auth.users(id),
  prepared_at     timestamptz not null default now(),
  status          text not null default 'reported' check (status in ('reported', 'held_for_review', 'confirmed', 'rejected')),
  decided_by      uuid references auth.users(id),
  decided_at      timestamptz,
  decision_note   text,
  route           text check (route in ('payroll', 'direct')),
  routed_by       uuid references auth.users(id),
  routed_at       timestamptz
);
create unique index if not exists uq_expense_reversal_open on public.expense_payment_reversals (payment_id)
  where status in ('reported', 'held_for_review') or (status = 'confirmed' and route is null);
create index if not exists idx_expense_reversals_claim on public.expense_payment_reversals (claim_id);
alter table public.expense_payment_reversals enable row level security;
revoke all on table public.expense_payment_reversals from public, anon, authenticated;

-- Everything the approval depends on. Any material change, even at the same amount, gives a different value.
create or replace function public.expense_claim_snapshot(p_claim uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select md5(jsonb_build_object(
    'claim', (select jsonb_build_array(c.employee_id, c.total_amount, c.currency) from public.reimbursement_claims c where c.id = p_claim),
    'item', (select jsonb_build_array(i.company_id, i.employee_id, i.recorded_by, i.incurred_by, i.paid_by, i.expense_date, i.category, i.purpose, i.kind, i.project_id,
                                      i.job_reference, i.orig_amount, i.orig_currency, i.fx_rate, i.fx_source, i.fx_date, i.receipt_sha256, i.missing_receipt_reason,
                                      i.original_required, i.original_received_at, i.linked_claim_id) from public.expense_items i where i.claim_id = p_claim),
    'lines', (select jsonb_agg(to_jsonb(l) - 'created_at' order by l.id) from public.reimbursement_claim_lines l where l.claim_id = p_claim),
    'parts', (select jsonb_agg(jsonb_build_array(a.seq, a.project_id, a.amount, a.covers) order by a.seq) from public.expense_allocations a where a.claim_id = p_claim),
    'evidence', (select jsonb_agg(jsonb_build_array(v.file_path, v.file_sha256) order by v.added_at, v.id) from public.expense_evidence v where v.claim_id = p_claim)
  )::text)
$$;
revoke all on function public.expense_claim_snapshot(uuid) from public, anon, authenticated;

-- Why this claim is not one the manager may clear alone (null = it is). The same rule feeds the screen and the decision.
create or replace function public.expense_founder_clear_block(p_claim uuid, p_user uuid) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; v_payable text; v_state text;
begin
  select * into i from public.expense_items where claim_id = p_claim;
  select * into e from public.employees where id = i.employee_id;
  if i.claim_id is null or e.user_id is null or not public.expense_is_finance(e.user_id, i.company_id) then return 'not_finance_claim'; end if;
  if p_user is null or p_user = e.user_id or not public._lc_founder(p_user)
     or not exists (select 1 from public.employees m where m.id = e.manager_id and m.user_id = p_user) then return 'not_their_manager'; end if;
  if i.stage not in ('waiting_review', 'waiting_finance') then return 'not_waiting'; end if;
  if i.recorded_by <> e.user_id or i.incurred_by <> i.employee_id then return 'entered_for_someone_else'; end if;
  if i.paid_by <> 'employee' then return 'not_own_money'; end if;
  -- whoever prepared the allocation, converted the amount or named the job (also as Finance cover) does not clear it
  if exists (select 1 from public.expense_allocations a where a.claim_id = p_claim and a.allocated_by = p_user)
     or exists (select 1 from public.expense_events v where v.claim_id = p_claim and v.actor = p_user and v.action in ('split', 'converted', 'project amount recorded', 'job identified')) then
    return 'prepared_by_them';
  end if;
  if i.founder_required then return 'needs_exception'; end if;
  if (select count(*) from public.expense_allocations a where a.claim_id = p_claim) <> 1 then return 'split'; end if;
  select default_currency into v_payable from public.companies where id = i.company_id;
  if i.orig_currency <> v_payable then return 'conversion'; end if;
  if not exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = p_claim)
     or exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = p_claim and l.receipt_file_path is null) then return 'evidence_incomplete'; end if;
  if i.original_required and i.original_received_at is null then return 'original_not_received'; end if;
  if coalesce(i.days_after_expense, 0) > 15 then return 'sent_late'; end if;
  if exists (select 1 from public.expense_possible_duplicates(p_claim)) or public.expense_actual_matches(p_claim) then return 'possible_duplicate'; end if;
  if exists (select 1 from public.expense_evidence v where v.claim_id = p_claim and v.resolved_at is null) then return 'new_evidence'; end if;
  select public.expense_budget_state(p_claim, a.seq) into v_state from public.expense_allocations a where a.claim_id = p_claim;
  if v_state not in ('overhead', 'within') then return 'budget'; end if;
  -- a project or department check that belongs to someone else still has to be made by them first
  if exists (select 1 from public.expense_operational(p_claim) o join public.expense_allocations a on a.claim_id = p_claim and a.seq = o.seq
              where o.needed and o.user_id is distinct from p_user and a.reviewed_version is distinct from i.version) then return 'other_check_first'; end if;
  if public.expense_date_problem(i.employee_id, i.expense_date, true) is not null then return 'date'; end if;
  if exists (select 1 from public.expense_payments p where p.claim_id = p_claim and p.reversed_at is null)
     or exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim) then return 'already_paid'; end if;
  return null;
end $$;
revoke all on function public.expense_founder_clear_block(uuid, uuid) from public, anon, authenticated;

create or replace function public.expense_founder_clear(p_claim uuid, p_version int, p_note text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; v_block text; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform public._exp_require_session();
  perform 1 from public.reimbursement_claims where id = p_claim for update;
  select * into i from public.expense_items where claim_id = p_claim for update;
  if i.claim_id is null then raise exception 'This expense is not waiting for you.' using errcode = '42501'; end if;
  if i.stage = 'cleared' and exists (select 1 from public.expense_founder_clearances f where f.claim_id = p_claim and f.version = p_version and f.founder_id = auth.uid()) then return 'cleared'; end if;
  v_block := public.expense_founder_clear_block(p_claim, auth.uid());
  if v_block in ('not_finance_claim', 'not_their_manager') then raise exception 'This expense is not waiting for you.' using errcode = '42501'; end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and decide again.' using errcode = 'P0001'; end if;
  if v_block is not null then raise exception 'This expense needs the usual separate checks. Nothing was saved.' using errcode = '23514', hint = v_block; end if;
  perform public._exp_open();
  update public.expense_allocations set reviewed_by = auth.uid(), reviewed_at = now(), reviewed_version = i.version where claim_id = p_claim and reviewed_version is distinct from i.version;
  perform public._exp_log(p_claim, 'purpose verified', v_note);
  update public.expense_items set stage = 'cleared', stage_since = now() where claim_id = p_claim;
  update public.reimbursement_claims set status = 'approved', decided_at = now() where id = p_claim;
  perform public._exp_log(p_claim, 'cleared by the reporting manager', v_note);
  insert into public.expense_founder_clearances (claim_id, version, snapshot, founder_id, note)
    values (p_claim, i.version, public.expense_claim_snapshot(p_claim), auth.uid(), v_note);
  perform public._exp_notify(array[(select user_id from public.employees where id = i.employee_id)], p_claim, 'Your expense was approved.');
  return 'cleared';
end $$;
revoke all on function public.expense_founder_clear(uuid, int, text) from public, anon;
grant execute on function public.expense_founder_clear(uuid, int, text) to authenticated;

-- The clearance still holding for a claim: same version, same figures, same evidence.
create or replace function public._expense_live_clearance(p_claim uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select f.id from public.expense_founder_clearances f join public.expense_items i on i.claim_id = f.claim_id
   where f.claim_id = p_claim and i.stage = 'cleared' and f.version = i.version and f.snapshot = public.expense_claim_snapshot(p_claim)
   order by f.at desc limit 1
$$;
revoke all on function public._expense_live_clearance(uuid) from public, anon, authenticated;

create or replace function public._expense_reserved(p_claim uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.expense_direct_reservations r where r.claim_id = p_claim and r.status in ('reserved', 'proof_recorded'))
$$;
revoke all on function public._expense_reserved(uuid) from public, anon, authenticated;

-- Held for direct payment, or held because a bank reversal is not settled: nothing else may pay it.
create or replace function public._expense_reversal_open(p_claim uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.expense_payment_reversals v where v.claim_id = p_claim and (v.status in ('reported', 'held_for_review') or (v.status = 'confirmed' and v.route is null)))
$$;
revoke all on function public._expense_reversal_open(uuid) from public, anon, authenticated;
create or replace function public._expense_held(p_claim uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$ select public._expense_reserved(p_claim) or public._expense_reversal_open(p_claim) $$;
revoke all on function public._expense_held(uuid) from public, anon, authenticated;

-- Is the stored proof still there? (private bucket, or the confirmed Microsoft copy)
create or replace function public._expense_proof_present(p_path text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_path is not null and (exists (select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = p_path)
      or exists (select 1 from public.file_private_refs f where f.family = 'hr_receipt' and f.state = 'confirmed' and f.record_id::text = substring(p_path from '/receipts/([0-9a-f-]{36})-')))
$$;
revoke all on function public._expense_proof_present(text) from public, anon, authenticated;

-- The claimant must still be Finance of the company to act on their own direct payment.
create or replace function public._expense_claimant_finance(p_claim uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select public.expense_is_finance(e.user_id, i.company_id) from public.expense_items i join public.employees e on e.id = i.employee_id where i.claim_id = p_claim), false)
$$;
revoke all on function public._expense_claimant_finance(uuid) from public, anon, authenticated;

-- Finance people of the company other than the claimant: the named independent route.
create or replace function public._expense_independent_finance(p_claim uuid, p_not uuid default null) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct r.user_id from public.expense_items i join public.employees e on e.id = i.employee_id
    join public.user_roles r on r.role = 'finance' and r.revoked_at is null
   where i.claim_id = p_claim and r.user_id is distinct from e.user_id and r.user_id is distinct from p_not and public.expense_is_finance(r.user_id, i.company_id)
$$;
revoke all on function public._expense_independent_finance(uuid, uuid) from public, anon, authenticated;

-- The route Finance chose after the last confirmed bank reversal. It holds until the claim is settled. A direct repayment that
-- independent Finance found unpaid (its reservation, made with the choice, was released) goes back to payroll; the choice itself stays as recorded.
create or replace function public._expense_route(p_claim uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when v.route = 'direct' and exists (select 1 from public.expense_direct_reservations r where r.claim_id = v.claim_id and r.reserved_at = v.routed_at and r.status = 'released')
              then 'payroll' else v.route end
    from public.expense_payment_reversals v where v.claim_id = p_claim and v.status = 'confirmed' and v.route is not null order by v.routed_at desc limit 1
$$;
revoke all on function public._expense_route(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Final settlement and reimbursements: one payable obligation for each claim, ordinary or reversed, old or new.
-- A version that was approved lists the claims inside its payable figure (approved_not_on_run). While it is approved it owes them. Reopening it
-- is not evidence of anything, so they are held until Finance says whether each was paid. Everything is read from the saved versions and from
-- these append-only answers, so older approved and reopened versions are covered without rewriting anything.
create table if not exists public.final_settlement_claim_answers (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity,
  statement_id  uuid not null references public.final_settlement_statements(id),
  claim_id      uuid not null references public.reimbursement_claims(id),
  answer        text not null check (answer in ('paid', 'unpaid', 'unsure')),
  note          text,
  amount        numeric(14,3) not null,
  currency      text not null,
  decided_by    uuid not null references auth.users(id),
  decided_at    timestamptz not null default now()
);
create index if not exists idx_fs_claim_answers_claim on public.final_settlement_claim_answers (claim_id, seq desc);
alter table public.final_settlement_claim_answers enable row level security;
revoke all on table public.final_settlement_claim_answers from public, anon, authenticated;

create or replace function public._fs_answers_guard() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'A payment answer is never changed or deleted: record a new one.';
end $$;
revoke all on function public._fs_answers_guard() from public, anon, authenticated;
drop trigger if exists fs_claim_answers_guard on public.final_settlement_claim_answers;
create trigger fs_claim_answers_guard before update or delete on public.final_settlement_claim_answers for each row execute function public._fs_answers_guard();
drop trigger if exists audit_final_settlement_claim_answers on public.final_settlement_claim_answers;
create trigger audit_final_settlement_claim_answers after insert on public.final_settlement_claim_answers for each row execute function public.write_audit_log();

-- A mistaken yes or no is corrected without changing it. Finance raises the correction with a reason and what was checked, which holds the claim;
-- a different, independent Finance person checks it. A verified correction appends new answers that take effect from then on.
create table if not exists public.final_settlement_claim_corrections (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity,
  claim_id      uuid not null references public.reimbursement_claims(id),
  statement_id  uuid not null references public.final_settlement_statements(id),
  answer_id     uuid not null references public.final_settlement_claim_answers(id),
  prior_answer  text not null check (prior_answer in ('paid', 'unpaid')),
  proposed      text not null check (proposed in ('paid', 'unpaid') and proposed <> prior_answer),
  amount        numeric(14,3) not null,
  currency      text not null,
  reason        text not null,
  evidence      text not null,
  raised_by     uuid not null references auth.users(id),
  raised_at     timestamptz not null default now()
);
create table if not exists public.final_settlement_correction_reviews (
  id             uuid primary key default gen_random_uuid(),
  seq            bigint generated always as identity,
  correction_id  uuid not null references public.final_settlement_claim_corrections(id),
  outcome        text not null check (outcome in ('verified', 'rejected', 'unsure')),
  note           text not null,
  reconciliation text,
  decided_by     uuid not null references auth.users(id),
  decided_at     timestamptz not null default now()
);
alter table public.final_settlement_claim_answers add column if not exists correction_id uuid references public.final_settlement_claim_corrections(id);
create index if not exists idx_fs_claim_corrections_claim on public.final_settlement_claim_corrections (claim_id, seq desc);
create index if not exists idx_fs_correction_reviews on public.final_settlement_correction_reviews (correction_id, seq desc);
alter table public.final_settlement_claim_corrections enable row level security;
alter table public.final_settlement_correction_reviews enable row level security;
revoke all on table public.final_settlement_claim_corrections, public.final_settlement_correction_reviews from public, anon, authenticated;
drop trigger if exists fs_claim_corrections_guard on public.final_settlement_claim_corrections;
create trigger fs_claim_corrections_guard before update or delete on public.final_settlement_claim_corrections for each row execute function public._fs_answers_guard();
drop trigger if exists fs_correction_reviews_guard on public.final_settlement_correction_reviews;
create trigger fs_correction_reviews_guard before update or delete on public.final_settlement_correction_reviews for each row execute function public._fs_answers_guard();
drop trigger if exists audit_final_settlement_claim_corrections on public.final_settlement_claim_corrections;
create trigger audit_final_settlement_claim_corrections after insert on public.final_settlement_claim_corrections for each row execute function public.write_audit_log();
drop trigger if exists audit_final_settlement_correction_reviews on public.final_settlement_correction_reviews;
create trigger audit_final_settlement_correction_reviews after insert on public.final_settlement_correction_reviews for each row execute function public.write_audit_log();

-- The versions that were approved with this claim inside their payable figure.
create or replace function public._fs_listings(p_claim uuid) returns setof public.final_settlement_statements
language sql stable security definer set search_path = public, pg_temp as $$
  select s.* from public.reimbursement_claims c join public.final_settlement_statements s on s.employee_id = c.employee_id
   where c.id = p_claim and s.approved_at is not null and s.figures -> 'claims' -> 'approved_not_on_run' @> jsonb_build_array(jsonb_build_object('id', p_claim))
$$;
revoke all on function public._fs_listings(uuid) from public, anon, authenticated;

create or replace function public._fs_answer(p_statement uuid, p_claim uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select a.answer from public.final_settlement_claim_answers a where a.statement_id = p_statement and a.claim_id = p_claim order by a.seq desc limit 1
$$;
revoke all on function public._fs_answer(uuid, uuid) from public, anon, authenticated;

-- The correction still waiting to be verified or rejected (an unsure review leaves it waiting).
create or replace function public._fs_pending_correction(p_claim uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select c.id from public.final_settlement_claim_corrections c where c.claim_id = p_claim
     and not exists (select 1 from public.final_settlement_correction_reviews r where r.correction_id = c.id and r.outcome in ('verified', 'rejected'))
   order by c.seq desc limit 1
$$;
revoke all on function public._fs_pending_correction(uuid) from public, anon, authenticated;

-- The yes or no in force: the latest one, whether given first or through a verified correction.
create or replace function public._fs_effective(p_claim uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id from public.final_settlement_claim_answers a where a.claim_id = p_claim and a.answer in ('paid', 'unpaid') order by a.seq desc limit 1
$$;
revoke all on function public._fs_effective(uuid) from public, anon, authenticated;

create or replace function public._claim_settlement_state(p_claim uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when public._fs_pending_correction(p_claim) is not null then 'settlement_unconfirmed'
    when (select a.answer from public.final_settlement_claim_answers a where a.id = public._fs_effective(p_claim)) = 'paid' then 'settlement_paid'
    when exists (select 1 from public._fs_listings(p_claim) l where l.status = 'reopened' and public._fs_answer(l.id, p_claim) is distinct from 'unpaid') then 'settlement_unconfirmed'
    when exists (select 1 from public._fs_listings(p_claim) l where l.status = 'approved') then 'in_final_settlement'
  end
$$;
revoke all on function public._claim_settlement_state(uuid) from public, anon, authenticated;

-- The settlement's own lock, taken by everything that could pay a leaver's claim, so an approval or answer in progress is finished first.
create or replace function public._fs_lock(p_claim uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_employee uuid;
begin
  select e.id into v_employee from public.reimbursement_claims c join public.employees e on e.id = c.employee_id
   where c.id = p_claim and (e.employment_status = 'terminated' or exists (select 1 from public.final_settlement_statements s where s.employee_id = e.id));
  if v_employee is not null then perform pg_advisory_xact_lock(hashtext('final_settlement:' || v_employee::text)); end if;
end $$;
revoke all on function public._fs_lock(uuid) from public, anon, authenticated;

create or replace function public._fs_state_message(p_state text) returns text language sql immutable set search_path = public, pg_temp as $$
  select case p_state
    when 'in_final_settlement' then 'This reimbursement is included in an approved final settlement, so it is not paid another way. Nothing was changed.'
    when 'settlement_paid' then 'Finance confirmed this reimbursement was paid with the final settlement. Nothing was changed.'
    else 'Finance needs to confirm whether this reimbursement was paid with the final settlement. Nothing was changed.' end
$$;
revoke all on function public._fs_state_message(text) from public, anon, authenticated;

-- Marks, in what a new settlement version is worked out from, the claims it must not add. The approved version of this employment period keeps
-- its own claims unmarked, so approving it does not make it out of date. The key is added only where it applies: other fingerprints are unchanged.
create or replace function public._fss_mark_claims(p_employee uuid, p_claims jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c jsonb; v_out jsonb := '[]'::jsonb; v_state text; v_hold text;
begin
  for c in select * from jsonb_array_elements(coalesce(p_claims, '[]'::jsonb)) loop
    v_hold := null;
    if c ->> 'status' = 'approved' and jsonb_typeof(c -> 'run') is distinct from 'object' then
      v_state := public._claim_settlement_state((c ->> 'id')::uuid);
      v_hold := case v_state when 'settlement_paid' then 'paid' when 'settlement_unconfirmed' then 'unconfirmed'
        when 'in_final_settlement' then case when not exists (select 1 from public._fs_listings((c ->> 'id')::uuid) l
          where l.status = 'approved' and l.period_start = public.fss_period_start(p_employee)) then 'other_settlement' end end;
    end if;
    v_out := v_out || jsonb_build_array(case when v_hold is null then c else c || jsonb_build_object('hold', v_hold) end);
  end loop;
  return v_out;
end $$;
revoke all on function public._fss_mark_claims(uuid, jsonb) from public, anon, authenticated;

create or replace function public.expense_direct_reserve(p_claim uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.reimbursement_claims%rowtype; e public.employees%rowtype; v_clear uuid; v_id uuid;
begin
  perform public._exp_require_session();
  select * into c from public.reimbursement_claims where id = p_claim for update;
  select * into e from public.employees where id = c.employee_id;
  if c.id is null or e.user_id is distinct from auth.uid() then raise exception 'Only the person who is owed can start this.' using errcode = '42501'; end if;
  select id into v_id from public.expense_direct_reservations where claim_id = p_claim and status in ('reserved', 'proof_recorded');
  if v_id is not null then return v_id; end if;
  if not public._expense_claimant_finance(p_claim) then raise exception 'Your Finance access has changed, so this is paid through payroll.' using errcode = '42501', hint = 'claimant_not_finance'; end if;
  if public._expense_reversal_open(p_claim) then raise exception 'A bank reversal is being checked. Nothing is paid until it is settled.' using errcode = '23514', hint = 'reversal_open'; end if;
  if public._expense_route(p_claim) = 'payroll' then raise exception 'Finance chose payroll after the bank reversal, so this is paid through payroll.' using errcode = '23514', hint = 'route_payroll'; end if;
  v_clear := public._expense_live_clearance(p_claim);
  if v_clear is null then raise exception 'Direct payment is available only while the manager''s approval of this exact expense holds. It is paid through payroll.' using errcode = '23514', hint = 'no_live_clearance'; end if;
  if exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim) then
    raise exception 'This expense is already on a payroll run, so it is not paid a second time.' using errcode = '23514', hint = 'already_on_payroll';
  end if;
  if public.claim_not_owed_reason(p_claim) is not null then raise exception 'Nothing is owed on this expense.' using errcode = '23514'; end if;
  insert into public.expense_direct_reservations (claim_id, clearance_id, amount, currency, reserved_by) values (p_claim, v_clear, c.total_amount, c.currency, auth.uid()) returning id into v_id;
  perform public._exp_log(p_claim, 'reserved for direct payment');
  return v_id;
end $$;
revoke all on function public.expense_direct_reserve(uuid) from public, anon;
grant execute on function public.expense_direct_reserve(uuid) to authenticated;

-- p_replaces is the proof the person had on screen (null for the first one), so a stale tab cannot overwrite a newer proof.
create or replace function public.expense_direct_proof(p_claim uuid, p_paid_on date, p_reference text, p_evidence_path text, p_evidence_sha256 text, p_replaces uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; c public.reimbursement_claims%rowtype; e public.employees%rowtype; v_founder uuid; v_id uuid; v_reviewer boolean := false;
begin
  perform public._exp_require_session();
  select * into c from public.reimbursement_claims where id = p_claim for update;
  select * into e from public.employees where id = c.employee_id;
  -- an independent Finance person of the company may attach bank evidence only while reconciling is open to them
  v_reviewer := c.id is not null and e.user_id is distinct from auth.uid() and public.expense_is_finance(auth.uid(), e.company_id)
    and exists (select 1 from public.expense_direct_reservations x where x.claim_id = p_claim and public._expense_reconcile_reason(x.id) is not null);
  if c.id is null or (e.user_id is distinct from auth.uid() and not v_reviewer) then raise exception 'Only the person who is owed records this.' using errcode = '42501'; end if;
  select * into r from public.expense_direct_reservations where claim_id = p_claim and status in ('reserved', 'proof_recorded') for update;
  if r.id is null then raise exception 'Start the direct payment first. Reload the page.' using errcode = '55000'; end if;
  -- the same proof sent again after a lost answer: nothing new is recorded and nobody is told twice
  if r.proof_id is not null and r.evidence_path = p_evidence_path and r.reference = btrim(coalesce(p_reference, '')) and r.paid_on = p_paid_on then return r.proof_id; end if;
  if not v_reviewer and not public._expense_claimant_finance(p_claim) then
    raise exception 'Your Finance access has changed. The payment stays held; independent Finance settles it.' using errcode = '42501', hint = 'claimant_not_finance';
  end if;
  -- independent Finance records what the bank shows against the reserved figures, even if the claim has changed since
  if not v_reviewer and (c.total_amount is distinct from r.amount or c.currency is distinct from r.currency or public._expense_live_clearance(p_claim) is distinct from r.clearance_id) then
    raise exception 'The expense changed after it was reserved. Do not pay it. An independent Finance person must reconcile it.' using errcode = '23514', hint = 'direct_changed';
  end if;
  if r.proof_id is distinct from p_replaces then raise exception 'The proof changed since you opened it. Reload and check it again.' using errcode = 'P0001', hint = 'direct_proof_changed'; end if;
  if p_paid_on is null or p_paid_on > public.leave_local_today((select country_code from public.companies where id = e.company_id)) then raise exception 'Enter the date it was paid; it cannot be in the future.' using errcode = '22023'; end if;
  if coalesce(length(btrim(p_reference)), 0) < 3 then raise exception 'Give the bank or payment reference.' using errcode = '22023'; end if;
  perform public._exp_own_file(p_claim, p_evidence_path, p_evidence_sha256, 'Attach the proof of payment (bank confirmation or signed receipt of cash).');
  if not public._expense_proof_present(p_evidence_path) then raise exception 'The file did not arrive. Attach it again; nothing was recorded.' using errcode = '22023', hint = 'proof_missing'; end if;
  insert into public.expense_direct_proofs (reservation_id, claim_id, paid_on, amount, currency, payee_employee_id, reference, evidence_path, evidence_sha256, recorded_by)
    values (r.id, p_claim, p_paid_on, r.amount, r.currency, c.employee_id, btrim(p_reference), p_evidence_path, p_evidence_sha256, auth.uid()) returning id into v_id;
  update public.expense_direct_reservations set status = 'proof_recorded', proof_id = v_id, paid_on = p_paid_on, reference = btrim(p_reference), evidence_path = p_evidence_path,
         evidence_sha256 = p_evidence_sha256, proof_at = now() where id = r.id;
  perform public._exp_log(p_claim, 'payment proof recorded', btrim(p_reference));
  if public._expense_reconcile_reason(r.id) is null then
    select founder_id into v_founder from public.expense_founder_clearances where id = r.clearance_id;
    perform public._exp_notify(array[v_founder], p_claim, 'A payment proof is waiting for your confirmation.');
  elsif not v_reviewer then
    perform public._exp_notify(array(select public._expense_independent_finance(p_claim)), p_claim, 'Bank evidence for a held payment is waiting for your check.');
  end if;
  return v_id;
end $$;
revoke all on function public.expense_direct_proof(uuid, date, text, text, text, uuid) from public, anon;
grant execute on function public.expense_direct_proof(uuid, date, text, text, text, uuid) to authenticated;

-- May the approver of this reservation still confirm it?
create or replace function public._expense_confirmer_ok(p_claim uuid, p_founder uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public._lc_founder(p_founder) and exists (select 1 from public.expense_items i join public.employees e on e.id = i.employee_id
     join public.employees m on m.id = e.manager_id where i.claim_id = p_claim and m.user_id = p_founder and e.user_id is distinct from p_founder)
$$;
revoke all on function public._expense_confirmer_ok(uuid, uuid) from public, anon, authenticated;

-- Why independent Finance may settle this one (null = it stays with the approver). Nobody is appointed: the route opens.
create or replace function public._expense_reconcile_reason(p_reservation uuid) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; v_founder uuid; v_country text;
begin
  select * into r from public.expense_direct_reservations where id = p_reservation and status in ('reserved', 'proof_recorded');
  if r.id is null then return null; end if;
  select founder_id into v_founder from public.expense_founder_clearances where id = r.clearance_id;
  if not public._expense_confirmer_ok(r.claim_id, v_founder) then return 'approver_unavailable'; end if;
  if public._expense_live_clearance(r.claim_id) is distinct from r.clearance_id then return 'claim_changed'; end if;
  if not public._expense_claimant_finance(r.claim_id) then return 'claimant_authority'; end if;
  if r.doubt_at is not null then return 'unsure'; end if;
  select c.country_code into v_country from public.expense_items i join public.companies c on c.id = i.company_id where i.claim_id = r.claim_id;
  if r.status = 'proof_recorded' and public.hr_working_days_between(v_country, r.proof_at, now()) >= 4 then return 'approver_overdue'; end if;
  return null;
end $$;
revoke all on function public._expense_reconcile_reason(uuid) from public, anon, authenticated;

create or replace function public._expense_direct_close(p_reservation uuid, p_note text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; c public.reimbursement_claims%rowtype; v_id uuid;
begin
  select * into r from public.expense_direct_reservations where id = p_reservation for update;
  select * into c from public.reimbursement_claims where id = r.claim_id for update;
  perform set_config('expense.direct_confirm', r.claim_id::text, true);
  insert into public.expense_payments (claim_id, paid_on, amount, currency, payee_employee_id, reference, note, recorded_by, evidence_path, evidence_sha256)
    values (r.claim_id, r.paid_on, r.amount, r.currency, c.employee_id, r.reference, p_note, auth.uid(), r.evidence_path, r.evidence_sha256) returning id into v_id;
  perform set_config('expense.direct_confirm', '', true);
  update public.expense_direct_reservations set status = 'confirmed', closed_by = auth.uid(), closed_at = now(), close_note = p_note, payment_id = v_id where id = r.id;
  perform public._exp_log(r.claim_id, 'reimbursed directly', r.reference);
  perform public._exp_notify(array[r.reserved_by], r.claim_id, 'Your expense payment was confirmed.');
  return v_id;
end $$;
revoke all on function public._expense_direct_close(uuid, text) from public, anon, authenticated;

create or replace function public.expense_direct_confirm(p_claim uuid, p_proof uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; v_founder uuid;
begin
  perform public._exp_require_session();
  perform 1 from public.reimbursement_claims where id = p_claim for update;
  select * into r from public.expense_direct_reservations where claim_id = p_claim order by (status in ('reserved', 'proof_recorded')) desc, reserved_at desc limit 1 for update;
  select founder_id into v_founder from public.expense_founder_clearances where id = r.clearance_id;
  if r.id is null or v_founder is distinct from auth.uid() or not public._expense_confirmer_ok(p_claim, auth.uid()) then
    raise exception 'This payment is not waiting for you.' using errcode = '42501';
  end if;
  if r.status = 'confirmed' and r.proof_id is not distinct from p_proof then return 'confirmed'; end if;
  if r.status <> 'proof_recorded' then raise exception 'There is no payment proof to confirm. Reload the page.' using errcode = '55000'; end if;
  if p_proof is distinct from r.proof_id then raise exception 'The proof changed after you opened it. Reload and check it again.' using errcode = 'P0001', hint = 'direct_proof_changed'; end if;
  if public._expense_live_clearance(p_claim) is distinct from r.clearance_id then
    raise exception 'The expense changed after you approved it. An independent Finance person must reconcile this payment.' using errcode = '23514', hint = 'direct_changed';
  end if;
  if not public._expense_claimant_finance(p_claim) then
    raise exception 'The claimant''s Finance access has changed. An independent Finance person must reconcile this payment.' using errcode = '23514', hint = 'claimant_not_finance';
  end if;
  if r.doubt_at is not null then raise exception 'The claimant is not sure it was paid. An independent Finance person must reconcile it.' using errcode = '23514', hint = 'direct_unsure'; end if;
  if not public._expense_proof_present(r.evidence_path) then raise exception 'The proof file cannot be found. Ask for it to be attached again; nothing was confirmed.' using errcode = '23514', hint = 'proof_missing'; end if;
  perform public._expense_direct_close(r.id, 'Confirmed by the approving manager');
  return 'confirmed';
end $$;
revoke all on function public.expense_direct_confirm(uuid, uuid) from public, anon;
grant execute on function public.expense_direct_confirm(uuid, uuid) to authenticated;

-- Only "I never sent it", before any proof: payroll takes it again. Anything else stays held for independent Finance.
create or replace function public.expense_direct_release(p_claim uuid, p_reason text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; e public.employees%rowtype;
begin
  perform public._exp_require_session();
  perform 1 from public.reimbursement_claims where id = p_claim for update;
  select * into r from public.expense_direct_reservations where claim_id = p_claim and status in ('reserved', 'proof_recorded') for update;
  select x.* into e from public.employees x join public.expense_items i on i.employee_id = x.id where i.claim_id = p_claim;
  if r.id is null or e.user_id is distinct from auth.uid() then raise exception 'There is nothing of yours to give back. Reload the page.' using errcode = '42501'; end if;
  if r.status <> 'reserved' or r.doubt_at is not null then raise exception 'It may have been paid. It is not returned to payroll; the approver or independent Finance decides.' using errcode = '55000', hint = 'direct_maybe_paid'; end if;
  if exists (select 1 from public.expense_payment_reversals v where v.claim_id = p_claim and v.route = 'direct' and v.routed_at = r.reserved_at) then
    raise exception 'Finance chose a direct repayment after the bank reversal. If nothing was sent, report it so that independent Finance decides.' using errcode = '55000', hint = 'route_direct';
  end if;
  if not public._expense_claimant_finance(p_claim) then raise exception 'Your Finance access has changed. Independent Finance settles it.' using errcode = '42501', hint = 'claimant_not_finance'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Confirm that nothing was sent, and why (at least 10 characters).' using errcode = '22023'; end if;
  update public.expense_direct_reservations set status = 'released', closed_by = auth.uid(), closed_at = now(), close_note = left(btrim(p_reason), 500) where id = r.id;
  perform public._exp_log(p_claim, 'direct payment given back: never sent', p_reason);
  return 'released';
end $$;
revoke all on function public.expense_direct_release(uuid, text) from public, anon;
grant execute on function public.expense_direct_release(uuid, text) to authenticated;

-- A transfer was started, cancelled, returned or is unknown: it stays held and independent Finance is told.
create or replace function public.expense_direct_unsure(p_claim uuid, p_reason text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; e public.employees%rowtype;
begin
  perform public._exp_require_session();
  perform 1 from public.reimbursement_claims where id = p_claim for update;
  select * into r from public.expense_direct_reservations where claim_id = p_claim and status in ('reserved', 'proof_recorded') for update;
  select x.* into e from public.employees x join public.expense_items i on i.employee_id = x.id where i.claim_id = p_claim;
  if r.id is null or e.user_id is distinct from auth.uid() then raise exception 'There is no held payment of yours. Reload the page.' using errcode = '42501'; end if;
  if r.doubt_at is not null then return 'held'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Say what happened to the transfer (at least 10 characters).' using errcode = '22023'; end if;
  update public.expense_direct_reservations set doubt_at = now(), doubt_note = left(btrim(p_reason), 500) where id = r.id;
  perform public._exp_log(p_claim, 'direct payment status unknown', p_reason);
  perform public._exp_notify(array(select public._expense_independent_finance(p_claim)), p_claim, 'A direct payment needs an independent check.');
  return 'held';
end $$;
revoke all on function public.expense_direct_unsure(uuid, text) from public, anon;
grant execute on function public.expense_direct_unsure(uuid, text) to authenticated;

-- An independent Finance person of the company (never the claimant) settles what really happened, against the proof they opened.
create or replace function public.expense_direct_reconcile(p_claim uuid, p_paid boolean, p_reason text, p_proof uuid default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.expense_direct_reservations%rowtype; e public.employees%rowtype; v_company uuid;
begin
  perform public._exp_require_session();
  perform 1 from public.reimbursement_claims where id = p_claim for update;
  select * into r from public.expense_direct_reservations where claim_id = p_claim and status in ('reserved', 'proof_recorded') for update;
  select x.* into e from public.employees x join public.expense_items i on i.employee_id = x.id where i.claim_id = p_claim;
  select company_id into v_company from public.expense_items where claim_id = p_claim;
  if r.id is null and p_paid and exists (select 1 from public.expense_direct_reservations x where x.claim_id = p_claim and x.status = 'confirmed' and x.proof_id = p_proof and x.closed_by = auth.uid()) then
    return 'confirmed';
  end if;
  if r.id is null or e.user_id is not distinct from auth.uid() or not public.expense_is_finance(auth.uid(), v_company) then
    raise exception 'An independent Finance person of this company reconciles it.' using errcode = '42501';
  end if;
  if public._expense_reconcile_reason(r.id) is null then raise exception 'The approving manager can still confirm this, so it stays with them.' using errcode = '55000', hint = 'direct_confirmer_available'; end if;
  if p_proof is distinct from r.proof_id then raise exception 'The proof changed after you opened it. Reload and check it again.' using errcode = 'P0001', hint = 'direct_proof_changed'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Record what you checked (at least 10 characters).' using errcode = '22023'; end if;
  if p_paid is null then raise exception 'Say whether it was paid.' using errcode = '22023'; end if;
  if p_paid then
    if r.status <> 'proof_recorded' then raise exception 'There is no payment proof to record as paid.' using errcode = '55000'; end if;
    if not public._expense_proof_present(r.evidence_path) then raise exception 'The proof file cannot be found, so it is not recorded as paid.' using errcode = '23514', hint = 'proof_missing'; end if;
    perform public._expense_direct_close(r.id, left(btrim(p_reason), 500));
    return 'confirmed';
  end if;
  update public.expense_direct_reservations set status = 'released', closed_by = auth.uid(), closed_at = now(), close_note = left(btrim(p_reason), 500) where id = r.id;
  perform public._exp_log(p_claim, 'direct payment reconciled as not paid', p_reason);
  if public._expense_route(p_claim) = 'payroll' then perform public._exp_log(p_claim, 'repayment returned to payroll'); end if;
  return 'released';
end $$;
revoke all on function public.expense_direct_reconcile(uuid, boolean, text, uuid) from public, anon;
grant execute on function public.expense_direct_reconcile(uuid, boolean, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Bank reversal of a direct payment.
-- ---------------------------------------------------------------------------
create or replace function public.expense_reversal_report(p_payment uuid, p_amount numeric, p_reversed_on date, p_reason text, p_evidence_path text, p_evidence_sha256 text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.expense_payments%rowtype; i public.expense_items%rowtype; v_id uuid;
begin
  perform public._exp_require_session();
  select * into p from public.expense_payments where id = p_payment;
  perform 1 from public.reimbursement_claims where id = p.claim_id for update;
  select * into i from public.expense_items where claim_id = p.claim_id;
  if p.id is null or not public.expense_is_finance(auth.uid(), i.company_id) then raise exception 'Only Finance of this company reports a bank reversal.' using errcode = '42501'; end if;
  if not exists (select 1 from public.expense_direct_reservations r where r.payment_id = p.id) then raise exception 'This payment is not a direct payment of this kind.' using errcode = '23514', hint = 'not_direct'; end if;
  select id into v_id from public.expense_payment_reversals v where v.payment_id = p.id and (v.status in ('reported', 'held_for_review') or (v.status = 'confirmed' and v.route is null));
  if v_id is not null then return v_id; end if;
  if p.reversed_at is not null then raise exception 'This payment is already reversed.' using errcode = '23514'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > p.amount then raise exception 'Enter the amount the bank reversed, up to % %.', p.currency, p.amount using errcode = '22023'; end if;
  if p_reversed_on is null or p_reversed_on < p.paid_on then raise exception 'Enter the date the bank reversed it.' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Say what the bank reported (at least 10 characters).' using errcode = '22023'; end if;
  perform public._exp_own_file(p.claim_id, p_evidence_path, p_evidence_sha256, 'Attach the bank evidence of the reversal.');
  if not public._expense_proof_present(p_evidence_path) then raise exception 'The file did not arrive. Attach it again; nothing was recorded.' using errcode = '22023', hint = 'proof_missing'; end if;
  insert into public.expense_payment_reversals (claim_id, payment_id, amount, currency, reversed_on, reason, evidence_path, evidence_sha256, prepared_by)
    values (p.claim_id, p.id, p_amount, p.currency, p_reversed_on, left(btrim(p_reason), 500), p_evidence_path, p_evidence_sha256, auth.uid()) returning id into v_id;
  perform public._exp_log(p.claim_id, 'bank reversal reported', p_reason);
  perform public._exp_notify(array(select public._expense_independent_finance(p.claim_id, auth.uid())), p.claim_id, 'A bank reversal is waiting for your check.');
  return v_id;
end $$;
revoke all on function public.expense_reversal_report(uuid, numeric, date, text, text, text) from public, anon;
grant execute on function public.expense_reversal_report(uuid, numeric, date, text, text, text) to authenticated;

-- p_outcome: 'confirm' (the whole payment came back), 'reject' (the payment stands) or 'hold' (unclear or only part: manual review).
create or replace function public.expense_reversal_review(p_reversal uuid, p_outcome text, p_note text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.expense_payment_reversals%rowtype; i public.expense_items%rowtype; p public.expense_payments%rowtype; v_claimant uuid;
begin
  perform public._exp_require_session();
  select * into v from public.expense_payment_reversals where id = p_reversal;
  perform 1 from public.reimbursement_claims where id = v.claim_id for update;
  select * into v from public.expense_payment_reversals where id = p_reversal for update;
  select * into i from public.expense_items where claim_id = v.claim_id;
  select user_id into v_claimant from public.employees where id = i.employee_id;
  if v.id is null or not public.expense_is_finance(auth.uid(), i.company_id) or auth.uid() is not distinct from v_claimant or auth.uid() = v.prepared_by then
    raise exception 'A Finance person who is not the claimant and did not report it checks a reversal.' using errcode = '42501';
  end if;
  if p_outcome not in ('confirm', 'reject', 'hold') or p_outcome is null then raise exception 'Choose what the bank evidence shows.' using errcode = '22023'; end if;
  if v.decided_by = auth.uid() and v.status = (case p_outcome when 'confirm' then 'confirmed' when 'reject' then 'rejected' else 'held_for_review' end) then return v.status; end if;
  if v.status not in ('reported', 'held_for_review') then raise exception 'This reversal was already decided. Reload the page.' using errcode = '55000'; end if;
  if char_length(btrim(coalesce(p_note, ''))) < 10 then raise exception 'Record what you checked (at least 10 characters).' using errcode = '22023'; end if;
  select * into p from public.expense_payments where id = v.payment_id for update;
  if p_outcome = 'confirm' then
    if v.amount <> p.amount then raise exception 'Only part was reported as reversed. Keep it held for manual review.' using errcode = '23514', hint = 'partial_reversal'; end if;
    if not public._expense_proof_present(v.evidence_path) then raise exception 'The bank evidence cannot be found. Nothing was confirmed.' using errcode = '23514', hint = 'proof_missing'; end if;
    update public.expense_payment_reversals set status = 'confirmed', decided_by = auth.uid(), decided_at = now(), decision_note = left(btrim(p_note), 500) where id = v.id;
    update public.expense_payments set reversed_at = now(), reversed_by = auth.uid(), reversal_reason = left(v.reason, 300) where id = p.id;
    perform public._exp_log(v.claim_id, 'bank reversal confirmed', p_note);
    return 'confirmed';
  end if;
  update public.expense_payment_reversals set status = case p_outcome when 'reject' then 'rejected' else 'held_for_review' end, decided_by = auth.uid(), decided_at = now(),
         decision_note = left(btrim(p_note), 500) where id = v.id;
  perform public._exp_log(v.claim_id, case p_outcome when 'reject' then 'bank reversal not confirmed' else 'bank reversal held for manual review' end, p_note);
  return case p_outcome when 'reject' then 'rejected' else 'held_for_review' end;
end $$;
revoke all on function public.expense_reversal_review(uuid, text, text) from public, anon;
grant execute on function public.expense_reversal_review(uuid, text, text) to authenticated;

-- After confirmation: choose one way to pay it again. Nothing is paid here, and no second expense is made.
create or replace function public.expense_reversal_repay(p_reversal uuid, p_route text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.expense_payment_reversals%rowtype; i public.expense_items%rowtype; c public.reimbursement_claims%rowtype; v_claimant uuid; v_clear uuid;
begin
  perform public._exp_require_session();
  select * into v from public.expense_payment_reversals where id = p_reversal;
  select * into c from public.reimbursement_claims where id = v.claim_id for update;
  select * into v from public.expense_payment_reversals where id = p_reversal for update;
  select * into i from public.expense_items where claim_id = v.claim_id;
  select user_id into v_claimant from public.employees where id = i.employee_id;
  if v.id is null or not public.expense_is_finance(auth.uid(), i.company_id) or auth.uid() is not distinct from v_claimant then
    raise exception 'A Finance person other than the claimant chooses how it is paid again.' using errcode = '42501';
  end if;
  if p_route is null or p_route not in ('payroll', 'direct') then raise exception 'Choose payroll or a direct payment.' using errcode = '22023'; end if;
  if v.route is not null then
    if v.route = p_route then return v.route; end if;
    raise exception 'A repayment route was already chosen.' using errcode = '55000', hint = 'already_routed';
  end if;
  if v.status <> 'confirmed' then raise exception 'The reversal is not confirmed, so nothing is paid again.' using errcode = '23514'; end if;
  if exists (select 1 from public.expense_payments x where x.claim_id = v.claim_id and x.reversed_at is null)
     or exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = v.claim_id) then
    raise exception 'This expense is already paid or on a payroll run.' using errcode = '23514';
  end if;
  if p_route = 'direct' then
    v_clear := public._expense_live_clearance(v.claim_id);
    if v_clear is null or not public._expense_claimant_finance(v.claim_id) then raise exception 'A direct payment is not available for this expense any more. Choose payroll.' using errcode = '23514', hint = 'no_live_clearance'; end if;
  end if;
  update public.expense_payment_reversals set route = p_route, routed_by = auth.uid(), routed_at = now() where id = v.id;
  if p_route = 'direct' then
    insert into public.expense_direct_reservations (claim_id, clearance_id, amount, currency, reserved_by) values (v.claim_id, v_clear, c.total_amount, c.currency, v_claimant);
  end if;
  perform public._exp_log(v.claim_id, 'repayment route chosen after reversal', p_route);
  perform public._exp_notify(array[v_claimant], v.claim_id, case p_route when 'payroll' then 'Your reversed expense payment will be paid through payroll.' else 'Your reversed expense payment is held for a new direct payment.' end);
  return p_route;
end $$;
revoke all on function public.expense_reversal_repay(uuid, text) from public, anon;
grant execute on function public.expense_reversal_repay(uuid, text) to authenticated;

-- Row 118's record correction stays for payments Finance recorded itself. A confirmed direct payment is only reversed through the report above.
create or replace function public.expense_reverse_payment(p_payment uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.expense_payments%rowtype; e public.employees%rowtype;
begin
  perform public._exp_require_session();
  select * into p from public.expense_payments where id = p_payment for update;
  select * into e from public.employees where id = p.payee_employee_id;
  if p.id is null or not public.expense_is_finance(auth.uid(), e.company_id) or e.user_id is not distinct from auth.uid() then raise exception 'Only another Finance person of this company reverses it.' using errcode = '42501'; end if;
  if p.reversed_at is not null then return; end if;
  if exists (select 1 from public.expense_direct_reservations r where r.payment_id = p.id) then
    raise exception 'This was paid directly and confirmed. Report it as a bank reversal so that it is checked before anything is paid again.' using errcode = '23514', hint = 'use_bank_reversal';
  end if;
  if coalesce(length(btrim(p_reason)), 0) < 3 then raise exception 'Say why the payment record is reversed.' using errcode = '22023'; end if;
  update public.expense_payments set reversed_at = now(), reversed_by = auth.uid(), reversal_reason = left(btrim(p_reason), 300) where id = p_payment;
  perform public._exp_log(p.claim_id, 'payment record reversed', p_reason);
end;
$$;

-- A held expense reaches no payroll run and no other direct payment, and is not reopened underneath the hold. The same guard keeps a claim
-- that a final settlement owes, or may already have paid, from being paid a second way.
create or replace function public.expense_reserved_payment_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_claim uuid; v_state text;
begin
  if tg_table_name = 'expense_items' then
    if public._expense_held(old.claim_id) then raise exception 'This expense is held for a payment that is not settled. Nothing was changed.' using errcode = '23514', hint = 'direct_reserved'; end if;
    v_state := public._claim_settlement_state(old.claim_id);
    if v_state is not null then raise exception '%', public._fs_state_message(v_state) using errcode = '23514', hint = v_state; end if;
    return new;
  end if;
  if tg_table_name = 'payroll_export_lines' then
    if new.source_reference_type is distinct from 'reimbursement_claim' then return new; end if;
    v_claim := new.source_reference_id;
  else
    v_claim := new.claim_id;
  end if;
  -- the claim row is locked first, so a reservation made at the same moment is either seen here or sees this one
  perform 1 from public.reimbursement_claims where id = v_claim for update;
  perform public._fs_lock(v_claim);
  v_state := public._claim_settlement_state(v_claim);
  if tg_table_name = 'payroll_export_lines' then
    if v_state is not null then
      if new.is_manual or tg_op = 'UPDATE' then raise exception '%', public._fs_state_message(v_state) using errcode = '23514', hint = v_state; end if;
      return null;
    end if;
    if not public._expense_held(v_claim) then return new; end if;
    if new.is_manual then raise exception 'This expense is held for a payment that is not settled.' using errcode = '23514', hint = 'direct_reserved'; end if;
    return null;
  end if;
  if v_state is not null then raise exception '%', public._fs_state_message(v_state) using errcode = '23514', hint = v_state; end if;
  if tg_table_name = 'expense_payments' then
    if public._expense_held(v_claim) and coalesce(current_setting('expense.direct_confirm', true), '') <> v_claim::text then
      raise exception 'This expense is held for a payment that is not settled. Nothing was recorded.' using errcode = '23514', hint = 'direct_reserved';
    end if;
    if public._expense_route(v_claim) = 'payroll' then
      raise exception 'Finance chose payroll after the bank reversal, so this is paid through payroll. Nothing was recorded.' using errcode = '23514', hint = 'route_payroll';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.expense_reserved_payment_guard() from public, anon, authenticated;
drop trigger if exists expense_reserved_payment_guard on public.expense_payments;
create trigger expense_reserved_payment_guard before insert on public.expense_payments for each row execute function public.expense_reserved_payment_guard();
drop trigger if exists expense_a_reserved_payroll_guard on public.payroll_export_lines;
create trigger expense_a_reserved_payroll_guard before insert or update of source_reference_id, source_reference_type on public.payroll_export_lines
  for each row execute function public.expense_reserved_payment_guard();
drop trigger if exists expense_direct_reservation_settlement_guard on public.expense_direct_reservations;
create trigger expense_direct_reservation_settlement_guard before insert on public.expense_direct_reservations for each row execute function public.expense_reserved_payment_guard();
drop trigger if exists expense_held_stage_guard on public.expense_items;
create trigger expense_held_stage_guard before update of stage on public.expense_items for each row when (old.stage = 'cleared' and new.stage is distinct from 'cleared')
  execute function public.expense_reserved_payment_guard();

-- A run prepared before this rule may already hold a line for a claim a settlement covers. It is left as it is, and not sent forward until
-- Finance settles it on the person's Compensation tab: nothing is deleted or rewritten.
create or replace function public._fs_run_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.sent_at is null and (new.sent_at is not null or (new.status is distinct from old.status and new.status::text in ('submitted', 'pending_approval', 'approved')))
     and exists (select 1 from public.payroll_export_lines l where l.run_id = new.id and l.source_reference_type = 'reimbursement_claim'
                   and public._claim_settlement_state(l.source_reference_id) is not null) then
    raise exception 'This run has a reimbursement that a final settlement covers or that Finance still has to confirm. Generate the run again to leave it out (a line added by hand is removed first), or Finance records on the person''s Compensation tab that it was not paid. Nothing was changed.' using errcode = '23514', hint = 'settlement_conflict';
  end if;
  return new;
end $$;
revoke all on function public._fs_run_guard() from public, anon, authenticated;
drop trigger if exists fs_settlement_run_guard on public.payroll_export_runs;
create trigger fs_settlement_run_guard before update of status, sent_at on public.payroll_export_runs for each row execute function public._fs_run_guard();

-- The settlement and report readers already leave out anything not owed through payroll; a held claim is reported as held.
create or replace function public.claim_not_owed_reason(p_claim uuid) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when public._expense_reversal_open(p_claim) then 'reversal_held'
    when exists (select 1 from public.expense_payments p where p.claim_id = p_claim and p.reversed_at is null) then 'paid_directly'
    when public._expense_reserved(p_claim) then 'direct_not_confirmed'
    else coalesce(
      (select i.paid_by from public.expense_items i where i.claim_id = p_claim and i.paid_by <> 'employee'),
      (select 'outside_employment' from public.expense_items i where i.claim_id = p_claim and public.expense_date_problem(i.employee_id, i.expense_date, true) is not null))
  end;
$$;

-- Private proofs: the current and earlier payment proofs and the bank evidence of a reversal open only for the people who act on them.
create or replace function public._expense_private_proof(p_claim uuid, p_founder_may boolean) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and public.pay_session_active() and exists (select 1 from public.expense_items i join public.employees e on e.id = i.employee_id
    where i.claim_id = p_claim and (e.user_id = auth.uid() or public.expense_is_finance(auth.uid(), i.company_id)
      or (p_founder_may and exists (select 1 from public.expense_founder_clearances f where f.claim_id = p_claim and f.founder_id = auth.uid()) and public._expense_confirmer_ok(p_claim, auth.uid()))))
$$;
revoke all on function public._expense_private_proof(uuid, boolean) from public, anon, authenticated;

create or replace function public.expense_proof_path(p_id uuid) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select x.path from (select id, claim_id, evidence_path as path from public.expense_payments union all select id, claim_id, file_path from public.expense_evidence) x
   where x.id = p_id and public.pay_session_active() and public.expense_sees_all(x.claim_id) and public.expense_can_view(x.claim_id)
  union all select d.evidence_path from public.expense_direct_proofs d where d.id = p_id and public._expense_private_proof(d.claim_id, true)
  union all select v.evidence_path from public.expense_payment_reversals v where v.id = p_id and public._expense_private_proof(v.claim_id, false)
  union all select p.evidence_path from public.expense_payments p where p.id = p_id and exists (select 1 from public.expense_direct_reservations r where r.payment_id = p.id)
        and public._expense_private_proof(p.claim_id, true) and not (public.expense_sees_all(p.claim_id) and public.expense_can_view(p.claim_id))
$$;

create or replace function public.expense_object_kept(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.reimbursement_claim_lines l join public.expense_items i on i.claim_id = l.claim_id where l.receipt_file_path = p_name and i.submitted_at is not null)
      or exists (select 1 from public.expense_payments p where p.evidence_path = p_name)
      or exists (select 1 from public.expense_evidence v where v.file_path = p_name)
      or exists (select 1 from public.expense_direct_proofs d where d.evidence_path = p_name)
      or exists (select 1 from public.expense_payment_reversals r where r.evidence_path = p_name);
$$;

create or replace function public.expense_may_read_object(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.reimbursement_claim_lines l join public.expense_items i on i.claim_id = l.claim_id where l.receipt_file_path = p_name and public.expense_can_view_receipt(l.claim_id))
      or exists (select 1 from (select claim_id, evidence_path as path from public.expense_payments union all select claim_id, file_path from public.expense_evidence) x
                  where x.path = p_name and public.expense_can_view(x.claim_id) and public.expense_sees_all(x.claim_id))
      or exists (select 1 from public.expense_direct_proofs d where d.evidence_path = p_name and public._expense_private_proof(d.claim_id, true))
      or exists (select 1 from public.expense_payment_reversals r where r.evidence_path = p_name and public._expense_private_proof(r.claim_id, false));
$$;

-- One list for the screens: what this person can do now and what they are waiting for, with the figures of the exact proof.
create or replace function public.expense_direct_list() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._exp_require_session();
  return coalesce((
    with c as (
      select i.claim_id, i.version, i.company_id, i.stage, i.category, i.purpose, i.expense_date, e.user_id as claimant,
             btrim(e.first_name || ' ' || e.last_name) as claimant_name, cl.total_amount, cl.currency,
             public._expense_live_clearance(i.claim_id) as live, r.id as reservation, r.status as held, r.reference, r.paid_on, r.proof_id, r.clearance_id, r.doubt_at, r.reserved_at,
             pay.id as payment_id, pay.reference as paid_reference,
             v.id as reversal_id, v.status as reversal_status, v.amount as reversal_amount, v.reversed_on, v.reason as reversal_reason, v.prepared_by,
             (select f.founder_id from public.expense_founder_clearances f where f.claim_id = i.claim_id order by (f.id = r.clearance_id) desc, f.at desc limit 1) as founder,
             public._expense_reconcile_reason(r.id) as reconcile_reason
        from public.expense_items i
        join public.employees e on e.id = i.employee_id
        join public.reimbursement_claims cl on cl.id = i.claim_id
        left join public.expense_direct_reservations r on r.claim_id = i.claim_id and r.status in ('reserved', 'proof_recorded')
        left join public.expense_payments pay on pay.claim_id = i.claim_id and exists (select 1 from public.expense_direct_reservations d where d.payment_id = pay.id)
             and (pay.reversed_at is null or exists (select 1 from public.expense_payment_reversals q where q.payment_id = pay.id and q.status = 'confirmed' and q.route is null))
        left join public.expense_payment_reversals v on v.payment_id = pay.id and (v.status in ('reported', 'held_for_review') or (v.status = 'confirmed' and v.route is null))
       where (i.stage in ('waiting_review', 'waiting_finance') and public.expense_founder_clear_block(i.claim_id, auth.uid()) is null)
          or (i.stage = 'cleared' and exists (select 1 from public.expense_founder_clearances f where f.claim_id = i.claim_id)
              and not exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = i.claim_id))
    ), x as (
      select c.*, public.expense_is_finance(auth.uid(), c.company_id) as fin, c.claimant = auth.uid() as mine from c
    )
    select jsonb_agg(jsonb_build_object(
        'claim_id', x.claim_id, 'version', x.version, 'company_id', x.company_id, 'claimant_name', x.claimant_name, 'mine', x.mine,
        'category', x.category, 'purpose', x.purpose, 'expense_date', x.expense_date, 'amount', x.total_amount, 'currency', x.currency,
        'receipts', (select count(*) from public.reimbursement_claim_lines l where l.claim_id = x.claim_id and l.receipt_file_path is not null),
        'stage', x.stage, 'held', x.held, 'unsure', x.doubt_at is not null, 'reference', coalesce(x.reference, x.paid_reference), 'paid_on', x.paid_on, 'proof_id', x.proof_id,
        'paid', x.payment_id is not null and x.reversal_id is null, 'payment_id', x.payment_id,
        'approver_name', public.hr_person_name(x.founder),
        'reconcile_reason', x.reconcile_reason,
        'finance_names', case when x.held is not null or x.reversal_id is not null then public._hr_names(array(select public._expense_independent_finance(x.claim_id, case when x.reversal_status <> 'confirmed' then x.prepared_by end))) end,
        'reversal', case when x.reversal_id is not null then jsonb_build_object('id', x.reversal_id, 'status', x.reversal_status, 'amount', x.reversal_amount, 'reversed_on', x.reversed_on,
            'reason', x.reversal_reason, 'prepared_by', public.hr_person_name(x.prepared_by), 'partial', x.reversal_amount < x.total_amount) end,
        'can_clear', x.stage <> 'cleared',
        'can_reserve', x.stage = 'cleared' and x.mine and x.held is null and x.payment_id is null and x.live is not null and public._expense_claimant_finance(x.claim_id)
             and public._expense_route(x.claim_id) is distinct from 'payroll' and public._claim_settlement_state(x.claim_id) is null,
        'can_proof', x.mine and x.held is not null and x.live is not distinct from x.clearance_id and public._expense_claimant_finance(x.claim_id),
        'can_release', x.mine and x.held = 'reserved' and x.doubt_at is null and public._expense_claimant_finance(x.claim_id)
             and not exists (select 1 from public.expense_payment_reversals q where q.claim_id = x.claim_id and q.route = 'direct' and q.routed_at = x.reserved_at),
        'can_unsure', x.mine and x.held is not null and x.doubt_at is null,
        'can_confirm', x.held = 'proof_recorded' and x.founder = auth.uid() and x.doubt_at is null and x.live is not distinct from x.clearance_id
             and public._expense_confirmer_ok(x.claim_id, auth.uid()) and public._expense_claimant_finance(x.claim_id),
        'can_reconcile', x.held is not null and not x.mine and x.fin and x.reconcile_reason is not null,
        'can_evidence', x.held is not null and not x.mine and x.fin and x.reconcile_reason is not null,
        'can_report_reversal', x.payment_id is not null and x.reversal_id is null and x.fin,
        'can_review_reversal', x.reversal_status in ('reported', 'held_for_review') and x.fin and not x.mine and x.prepared_by is distinct from auth.uid(),
        'can_route', x.reversal_status = 'confirmed' and x.fin and not x.mine,
        'can_route_direct', x.live is not null and public._expense_claimant_finance(x.claim_id),
        'settlement', public._claim_settlement_state(x.claim_id)
      ) order by x.claim_id)
      from x
     where (x.stage <> 'cleared' or x.mine or x.founder = auth.uid() or x.fin)
  ), '[]'::jsonb);
end $$;
revoke all on function public.expense_direct_list() from public, anon;
grant execute on function public.expense_direct_list() to authenticated;


-- The claim's own status line says it is held for direct payment, not that payroll will pick it up.
create or replace function public.expense_step(p_claim uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; v_people text[]; v_next text; v_blocker text; v_all boolean := false;
begin
  select * into i from public.expense_items where claim_id = p_claim;
  select * into e from public.employees where id = i.employee_id;
  case i.stage
    when 'draft' then v_next := 'Send it for review.';
    when 'returned' then v_next := 'Fix what was asked and send it again.';
    when 'waiting_confirmation' then
      if public.expense_offline_payer(e.id) then
        select array_agg(public.pbx_name(u) || case when u = i.recorded_by then ' (entered it)' else ' (Finance)' end) into v_people from public.expense_confirmers(p_claim) u;
        v_next := 'They record how the person who paid confirmed the details.';
        if public.expense_stranded(p_claim) then
          v_next := 'The date is outside the person''s employment and neither the person who paid nor whoever entered it can act: Finance resolves it.';
          v_blocker := case when v_people is null then 'No Finance person independent of this expense is available. A System Administrator gives the Finance role for this company to another person.'
                            else 'It cannot be confirmed or corrected, so it is waiting to be resolved.' end;
        else v_blocker := case when v_people is null then 'This person cannot sign in, and nobody who could record their confirmation has an active account. HR or a System Administrator gives the Finance role to somebody.'
                          else 'The person who paid cannot sign in, so their confirmation is recorded for them.' end;
        end if;
      else
        v_people := array[e.first_name || ' ' || e.last_name || ' (who paid)']; v_next := 'The person who paid confirms the details.';
      end if;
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
      v_next := case when public.expense_rate_missing(p_claim) then 'The exchange rate is recorded first; then someone in Finance who did not record it, or a Finance cover, checks and clears it.' else 'Finance checks and clears it.' end;
      if v_people is null then v_blocker := 'Nobody acting as Finance is independent of this expense. HR or Finance authorises the global CEO or CTO as Finance cover, or a System Administrator gives the Finance role to another person.'; end if;
    when 'waiting_founder' then
      select array_agg(public.pbx_name(u) || ' (authorised approver)') into v_people from public.expense_founder_deciders(p_claim) u;
      v_next := 'This is outside the approved budget: an authorised approver decides the exception. It stays pending until then.';
      if v_people is null then v_blocker := 'No independent authorised approver is set up for this company.'; end if;
    when 'cleared' then
      v_next := case coalesce(public._claim_settlement_state(p_claim), public.claim_not_owed_reason(p_claim))
        when 'in_final_settlement' then 'Included in final settlement, so payroll does not add it. Payment is not tracked here.'
        when 'settlement_paid' then 'Finance confirmed it was paid with the final settlement.'
        when 'settlement_unconfirmed' then 'Held: Finance needs to confirm payment. Nothing is paid meanwhile.'
        when 'paid_directly' then 'Reimbursed directly.'
        when 'company_card' then 'Paid by company card: nothing is owed to the claimant.'
        when 'company_bill' then 'Billed to the company: nothing is owed to the claimant. Paying the supplier is not tracked here.'
        when 'advance' then 'Paid from a cash advance: nothing is owed to the claimant.'
        when 'direct_not_confirmed' then 'Held for direct payment: it is paid outside payroll and counts only when the approver confirms it.'
        when 'reversal_held' then 'Held: a bank reversal was reported. Nothing is paid again until Finance has checked it and chosen how.'
        when 'outside_employment' then 'The date is outside the person''s employment: Finance reopens it and returns it. Nothing is paid meanwhile.'
        else coalesce((select format('On the %s/%s payroll run%s.', r.period_month, r.period_year, case when r.sent_at is null then ', not sent yet' else ', marked as sent' end)
                         from public.payroll_export_lines l join public.payroll_export_runs r on r.id = l.run_id
                        where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim limit 1), 'Waiting for a payroll run to pick it up.') end;
    else v_next := null;
  end case;
  return jsonb_build_object('people', coalesce(to_jsonb(v_people), '[]'::jsonb), 'next', v_next, 'blocker', v_blocker, 'all', v_all, 'since', i.stage_since, 'submitted_at', i.submitted_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- Waiting on others: decisions the caller oversees that someone else has to take. A reader only: it opens no action, shows no amount and
-- lists nothing the caller asked for themselves or can decide. Oversight: company HR for people requests, HR, Finance or the CEO/CTO for
-- payroll, HR or Finance for older claims, and Finance or HR for an expense they may already open.
-- ---------------------------------------------------------------------------
-- Completed and next steps of a request, for the approval cards and the oversight list. Names and dates only: no reasons, no amounts.
create or replace function public._approval_chain(p_approval_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'done', (select string_agg(x.line, ' · ' order by x.at, x.line) from (
        select 'Sent ' || to_char(min(b.created_at), 'FMDD Mon') as line, min(b.created_at) as at
          from public.approvals b where b.entity_type = a.entity_type and b.entity_id = a.entity_id
        union all
        select coalesce(public.hr_person_name(b.approver_id), 'A reviewer') || case b.decision::text when 'approved' then ' approved ' else ' rejected ' end || to_char(b.decided_at, 'FMDD Mon'), b.decided_at
          from public.approvals b where b.entity_type = a.entity_type and b.entity_id = a.entity_id and b.decision::text in ('approved', 'rejected') and b.decided_at is not null
      ) x),
    'then', case
      when a.entity_type::text = 'payroll_export_run' then null
      when a.entity_type::text = 'leave_request' and a.reviewer_basis is distinct from 'hr_final' and jsonb_array_length(public.leave_hr_final_reasons(a.entity_id)) > 0
           and not public.leave_sole_hr_decider(a.entity_id, a.approver_id) then 'HR makes the final decision'
      -- self-clock Recovery Leave has its own routes: only the lead's step of one of them is followed by HR's
      when a.entity_type::text = 'recovery_credit' and exists (select 1 from public.recovery_credit_requests q where q.id = a.entity_id and q.applicant_route is not null) then
        case when a.step_order = 1 and exists (select 1 from public.recovery_credit_requests q where q.id = a.entity_id and q.applicant_route = 'employee_lead_then_hr')
             then 'HR Admin decides the credit' else 'This decision completes it' end
      when exists (select 1 from public.approval_workflow_steps s where s.workflow_id = a.workflow_id and s.step_order > a.step_order and s.condition is null) then 'One more approval follows'
      when exists (select 1 from public.approval_workflow_steps s where s.workflow_id = a.workflow_id and s.step_order > a.step_order) then 'Another approval may follow'
      else 'This decision completes it' end)
  from public.approvals a where a.id = p_approval_id
$$;
revoke all on function public._approval_chain(uuid) from public, anon, authenticated;

-- The same for the cards a person is looking at: only steps that are theirs, in a queue of theirs, or in a company they oversee.
create or replace function public.approval_chain(p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  if cardinality(p_ids) > 500 then raise exception 'Too many requests at once.' using errcode = '22023'; end if;
  return coalesce((
    select jsonb_object_agg(a.id, public._approval_chain(a.id))
      from public.approvals a
     where a.id = any(p_ids) and a.decision = 'pending'
       and (a.approver_id = auth.uid()
         or exists (select 1 from public.user_roles r where r.user_id = auth.uid() and r.revoked_at is null and r.role = any(a.queue_roles))
         or (a.entity_type::text = 'leave_request' and a.reviewer_basis = 'hr_final' and exists (select 1 from public.leave_hr_final_holders(a.entity_id) h where h.user_id = auth.uid())))
  ), '{}'::jsonb);
end $$;
revoke all on function public.approval_chain(uuid[]) from public, anon;
grant execute on function public.approval_chain(uuid[]) to authenticated;

create or replace function public.approvals_oversight() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('key', x.key, 'what', x.what, 'who', x.who, 'next', x.next, 'since', x.since, 'done', x.chain ->> 'done', 'then', x.chain ->> 'then') order by x.since, x.key)
    from (
      select 'step:' || a.id as key, t.label || ': ' || t.who_for as what,
             coalesce(
               case when a.reviewer_basis = 'hr_final' then (select string_agg(public.hr_person_name(h.user_id), ' or ') from public.leave_hr_final_holders(a.entity_id) h)
                    when a.approver_id is not null and public.user_is_active(a.approver_id) then public.hr_person_name(a.approver_id)
                    when a.approver_id is null then (select string_agg(distinct public.hr_person_name(r.user_id), ' or ') from public.user_roles r
                                                      where r.role = any(a.queue_roles) and r.revoked_at is null and (r.company_id is null or r.company_id = t.company_id) and public.user_is_active(r.user_id)) end,
               'Nobody yet: HR names a reviewer') as who,
             t.next, a.created_at as since, public._approval_chain(a.id) as chain
        from public.approvals a
        cross join lateral (
          select 'Leave' as label, btrim(e.first_name || ' ' || e.last_name) || ', ' || to_char(q.start_date, 'FMDD Mon') || case when q.end_date > q.start_date then ' to ' || to_char(q.end_date, 'FMDD Mon') else '' end as who_for, e.company_id, 'HR makes the final decision' as next, e.user_id as owner
            from public.leave_requests q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'leave_request' and a.reviewer_basis = 'hr_final' and q.id = a.entity_id and q.deleted_at is null and q.status in ('submitted', 'pending_approval')
             and public.has_role('hr_admin', e.company_id) and not exists (select 1 from public.leave_hr_final_holders(q.id) h where h.user_id = auth.uid())
          union all
          select 'Recovery Leave', btrim(e.first_name || ' ' || e.last_name) || ', worked ' || to_char(q.work_date, 'FMDD Mon'), e.company_id, 'Approve or reject the credit', e.user_id
            from public.recovery_credit_requests q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'recovery_credit' and q.id = a.entity_id and q.status in ('submitted', 'pending_approval') and public.has_role('hr_admin', e.company_id)
          union all
          select 'Timesheet', btrim(e.first_name || ' ' || e.last_name) || ', from ' || to_char(q.period_start, 'FMDD Mon'), e.company_id, 'Approve or reject the timesheet', e.user_id
            from public.timesheets q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'timesheet' and q.id = a.entity_id and q.status in ('submitted', 'pending_approval') and public.has_role('hr_admin', e.company_id)
          union all
          select 'Letter', btrim(e.first_name || ' ' || e.last_name) || ', asked ' || to_char(q.generated_at, 'FMDD Mon'), e.company_id, 'Approve or reject the letter', e.user_id
            from public.generated_letters q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'generated_letter' and q.id = a.entity_id and q.status::text in ('submitted', 'pending_approval') and public.has_role('hr_admin', e.company_id)
          union all
          select 'Expense claim', btrim(e.first_name || ' ' || e.last_name) || coalesce(', sent ' || to_char(q.submitted_at, 'FMDD Mon'), ''), e.company_id, 'Approve or reject the claim', e.user_id
            from public.reimbursement_claims q join public.employees e on e.id = q.employee_id
           where a.entity_type::text = 'reimbursement_claim' and q.id = a.entity_id and q.deleted_at is null and q.status in ('submitted', 'pending_approval')
             and not exists (select 1 from public.expense_items i where i.claim_id = q.id)
             and (public.has_role('hr_admin', e.company_id) or public.has_role('finance', e.company_id))
          union all
          select 'Payroll', to_char(make_date(r.period_year, r.period_month, 1), 'FMMonth YYYY') || ', ' || c.legal_name, c.id, 'Approve or reject the run', null::uuid
            from public.payroll_export_runs r join public.companies c on c.id = r.company_id
           where a.entity_type::text = 'payroll_export_run' and r.id = a.entity_id and r.status::text in ('submitted', 'pending_approval')
             and (public.has_role('hr_admin', c.id) or public.has_role('finance', c.id) or public.payroll_is_founder(c.id))
        ) t
       where a.decision = 'pending' and a.approver_id is distinct from auth.uid() and t.owner is distinct from auth.uid()
         and not (a.approver_id is null and exists (select 1 from public.user_roles r where r.user_id = auth.uid() and r.revoked_at is null and r.role = any(a.queue_roles)
                                                     and (r.company_id is null or r.company_id = t.company_id)))
      union all
      select 'expense-step:' || i.claim_id, 'Expense: ' || btrim(e.first_name || ' ' || e.last_name),
             coalesce((select string_agg(v, ' or ') from jsonb_array_elements_text(s.j -> 'people') v), 'Nobody yet'),
             coalesce(s.j ->> 'blocker', s.j ->> 'next', 'A decision is needed'), i.stage_since, null::jsonb
        from public.expense_items i join public.employees e on e.id = i.employee_id
        cross join lateral (select public.expense_step(i.claim_id) as j) s
       where (i.stage like 'waiting%' or i.stage = 'held_job') and e.user_id is distinct from auth.uid()
         and (public.has_role('finance', i.company_id) or public.has_role('hr_admin', i.company_id)) and public.expense_can_view(i.claim_id)
         and not exists (select 1 from jsonb_array_elements(public.expense_my_queue()) m where m ->> 'claim_id' = i.claim_id::text)
    ) x), '[]'::jsonb);
end;
$$;
revoke all on function public.approvals_oversight() from public, anon;
grant execute on function public.approvals_oversight() to authenticated;

-- A held expense is named as held in the reimbursements report (patched in place like row 119; refused if the text has moved).
do $report$
declare v_oid oid; v_def text; v_pair text[];
begin
  select p.oid into v_oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = '_rpt_rows';
  if v_oid is null then raise exception 'Row 131: the report rows function was not found'; end if;
  v_def := pg_get_functiondef(v_oid);
  if position('reversal_held' in v_def) = 0 then
    foreach v_pair slice 1 in array array[
      array[$a$when q.bucket = 'outside_employment' then 'Held: date outside employment'$a$,
            $b$when q.bucket = 'outside_employment' then 'Held: date outside employment' when q.bucket in ('direct_not_confirmed', 'reversal_held') then 'Held: payment not settled'$b$],
      array[$a$when 'paid_directly' then 'Reimbursed directly, not on payroll'$a$,
            $b$when 'paid_directly' then 'Reimbursed directly, not on payroll' when 'direct_not_confirmed' then 'Held for a direct payment, not on payroll' when 'reversal_held' then 'Held: bank reversal not settled'$b$]
    ] loop
      if position(v_pair[1] in v_def) = 0 then raise exception 'Row 131: the reimbursements report could not be patched at: %', v_pair[1]; end if;
      v_def := replace(v_def, v_pair[1], v_pair[2]);
    end loop;
    execute v_def;
  end if;
end
$report$;

-- ---------------------------------------------------------------------------
-- Independent Finance answers "Have these reimbursements already been paid?" for claims of a reopened settlement. Never the person owed, never
-- the person whose reopening released them. Paid and unpaid are final; unsure keeps the hold and can be finished later.
create or replace function public._fs_finance(p_employee uuid, p_reopeners uuid[]) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct r.user_id from public.employees e join public.user_roles r on r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = e.company_id)
   where e.id = p_employee and r.user_id is distinct from e.user_id and not (r.user_id = any (coalesce(p_reopeners, '{}'))) and public.expense_is_finance(r.user_id, e.company_id)
$$;
revoke all on function public._fs_finance(uuid, uuid[]) from public, anon, authenticated;

-- What stands against releasing a claim as unpaid: a payment already on record, or a claim that no longer matches the version that listed it.
create or replace function public._fs_conflict(p_claim uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when exists (select 1 from public.expense_payments p where p.claim_id = p_claim and p.reversed_at is null)
      or exists (select 1 from public.payroll_export_lines l join public.payroll_export_runs r on r.id = l.run_id
                  where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim and r.sent_at is not null)
      then 'A payment or a sent payroll line is already on record for this claim, so it stays held for reconciliation.'
    when exists (select 1 from public.reimbursement_claims c join public._fs_listings(p_claim) l on true,
                   jsonb_array_elements(l.figures -> 'claims' -> 'approved_not_on_run') x
                  where c.id = p_claim and x ->> 'id' = p_claim::text and ((x ->> 'amount')::numeric is distinct from c.total_amount or x ->> 'currency' is distinct from c.currency))
      then 'The claim no longer matches the amount the settlement listed, so it stays held for reconciliation.'
  end
$$;
revoke all on function public._fs_conflict(uuid) from public, anon, authenticated;

-- The reopened versions whose question on this claim is open: not answered unpaid, or under a correction.
create or replace function public._fs_unresolved(p_claim uuid) returns setof public.final_settlement_statements
language sql stable security definer set search_path = public, pg_temp as $$
  select l.* from public._fs_listings(p_claim) l where l.status = 'reopened' and (public._fs_answer(l.id, p_claim) is distinct from 'unpaid'
     or exists (select 1 from public.final_settlement_claim_corrections c where c.id = public._fs_pending_correction(p_claim) and c.statement_id = l.id))
$$;
revoke all on function public._fs_unresolved(uuid) from public, anon, authenticated;

-- THE rule for who may decide a claim now, used by the answer, the correction check, the page and the task lists: Finance of the company,
-- never the person owed, never whoever reopened a version whose question is still open, and for a correction neither the person who raised it
-- nor the person whose answer is being corrected. A version already settled as unpaid excludes nobody.
create or replace function public._fs_deciders(p_claim uuid) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select f from public.reimbursement_claims c,
         public._fs_finance(c.employee_id, array(select u.reopened_by from public._fs_unresolved(p_claim) u where u.reopened_by is not null)
           || array(select x.raised_by from public.final_settlement_claim_corrections x where x.id = public._fs_pending_correction(p_claim))
           || array(select a.decided_by from public.final_settlement_claim_corrections x join public.final_settlement_claim_answers a on a.id = x.answer_id
                     where x.id = public._fs_pending_correction(p_claim))) f
   where c.id = p_claim
$$;
revoke all on function public._fs_deciders(uuid) from public, anon, authenticated;

-- Records made elsewhere that a verified correction has to respect. "hard" ones are cleared first; the others need the reviewer to write down
-- what was reconciled. Nothing is reversed or deleted here, and a sent payroll line is not proof of payment.
create or replace function public._fs_correction_blockers(p_claim uuid, p_proposed text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('record', x.record, 'step', x.step, 'hard', x.hard) order by x.n), '[]'::jsonb) from (
    select 1 as n, 'Final settlement version ' || l.version_no || ' is approved and includes this claim.' as record,
           'Reopen that version on this Compensation tab, then check the correction.' as step, true as hard
      from public._fs_listings(p_claim) l where p_proposed = 'paid' and l.status = 'approved'
    union all
    select 2, 'A payment record for this claim is dated ' || p.paid_on::text || '.',
           case when p_proposed = 'unpaid' then 'Reverse that record on the claim page (or report a bank reversal) first, or reject the correction.'
                else 'Compare it with the bank: it may be a second payment of the same money. Write down what you found.' end,
           p_proposed = 'unpaid'
      from public.expense_payments p where p.claim_id = p_claim and p.reversed_at is null
    union all
    select 3, 'It is on the ' || to_char(make_date(r.period_year, r.period_month, 1), 'FMMonth YYYY') || ' payroll run' || case when r.sent_at is null then ', not sent.' else ', marked sent. Sent does not prove payment.' end,
           case when p_proposed = 'unpaid' then 'That run line becomes the one way it is paid: check the bank and write down what you found.'
                when r.sent_at is null then 'The run cannot be sent with this line: generate it again, or remove a line added by hand. Write down what you did.'
                else 'Check the bank: if payroll paid it too, recover it outside OS. Write down what you found.' end,
           false
      from public.payroll_export_lines l join public.payroll_export_runs r on r.id = l.run_id where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim
    union all
    select 4, 'It is reserved for direct payment.', 'Check the bank and write down what you found. The claim page shows the reservation.', false
      from public.expense_direct_reservations d where d.claim_id = p_claim and d.status in ('reserved', 'proof_recorded')
    union all
    select 5, 'The claim no longer matches the amount the settlement listed.', 'It stays held: reconcile it outside OS, or reject the correction.', true
      from public.reimbursement_claims c join public._fs_listings(p_claim) l on true, jsonb_array_elements(l.figures -> 'claims' -> 'approved_not_on_run') j
     where p_proposed = 'unpaid' and c.id = p_claim and j ->> 'id' = p_claim::text and ((j ->> 'amount')::numeric is distinct from c.total_amount or j ->> 'currency' is distinct from c.currency)
  ) x
$$;
revoke all on function public._fs_correction_blockers(uuid, text) from public, anon, authenticated;

-- Whether this reader may open the claim itself, and a short description only where they may.
create or replace function public._fs_can_view(p_claim uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select case when exists (select 1 from public.expense_items i where i.claim_id = p_claim) then public.expense_can_view(p_claim) and public.expense_sees_all(p_claim)
    else exists (select 1 from public.reimbursement_claims c join public.employees e on e.id = c.employee_id where c.id = p_claim
                  and (public.has_role('finance', e.company_id) or public.has_role('hr_admin', e.company_id) or public.has_role('ceo', e.company_id) or public.has_role('cto', e.company_id))
                  and public.expense_claim_whole_visible(p_claim)) end
$$;
revoke all on function public._fs_can_view(uuid) from public, anon, authenticated;

create or replace function public._fs_claim_text(p_claim uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when public._fs_can_view(p_claim) then coalesce(
    (select left(coalesce(nullif(btrim(i.purpose), ''), initcap(replace(i.category, '_', ' ')) || ' (no description recorded)'), 80) from public.expense_items i where i.claim_id = p_claim),
    (select left(coalesce(nullif(btrim(l.description), ''), initcap(replace(l.category, '_', ' ')) || ' (no description recorded)'), 80)
            || case when count(*) over () > 1 then ' and ' || (count(*) over () - 1) || ' more line(s)' else '' end
       from public.reimbursement_claim_lines l where l.claim_id = p_claim order by l.line_no limit 1),
    'No description recorded') end
$$;
revoke all on function public._fs_claim_text(uuid) from public, anon, authenticated;

create or replace function public.final_settlement_correction_raise(p_answer_id uuid, p_reason text, p_evidence text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.final_settlement_claim_answers%rowtype; c public.reimbursement_claims%rowtype; e public.employees%rowtype; x public.final_settlement_claim_corrections%rowtype;
  v_reason text := left(btrim(coalesce(p_reason, '')), 500); v_evidence text := left(btrim(coalesce(p_evidence, '')), 500); v_id uuid;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in again.' using errcode = '42501'; end if;
  select * into a from public.final_settlement_claim_answers where id = p_answer_id;
  select * into c from public.reimbursement_claims where id = a.claim_id;
  select * into e from public.employees where id = c.employee_id;
  if a.id is null or e.user_id is not distinct from auth.uid() or not public.has_role('finance', e.company_id, e.country_code) or not public.expense_is_finance(auth.uid(), e.company_id) then
    raise exception 'Only Finance of this company, other than the person owed, corrects an answer.' using errcode = '42501';
  end if;
  -- the claim first, then the settlement: the same order as the payment guard, so competing payment writes are finished or wait
  perform 1 from public.reimbursement_claims where id = c.id for update;
  perform pg_advisory_xact_lock(hashtext('final_settlement:' || e.id::text));
  select * into x from public.final_settlement_claim_corrections where id = public._fs_pending_correction(c.id);
  if x.id is not null then
    if x.answer_id = p_answer_id and x.raised_by = auth.uid() then return x.id; end if;
    raise exception 'A correction of this claim is already waiting to be checked. Reload the page.' using errcode = 'P0001';
  end if;
  if public._fs_effective(c.id) is distinct from p_answer_id then raise exception 'That is no longer the answer in force. Reload the page.' using errcode = 'P0001'; end if;
  if char_length(v_reason) < 10 then raise exception 'Say why the answer is wrong (at least 10 characters).' using errcode = '22023'; end if;
  if char_length(v_evidence) < 10 then raise exception 'Give the reference, or say what you checked (at least 10 characters).' using errcode = '22023'; end if;
  insert into public.final_settlement_claim_corrections (claim_id, statement_id, answer_id, prior_answer, proposed, amount, currency, reason, evidence, raised_by)
    values (c.id, a.statement_id, a.id, a.answer, case a.answer when 'paid' then 'unpaid' else 'paid' end, c.total_amount, c.currency, v_reason, v_evidence, auth.uid()) returning id into v_id;
  -- The expense's own history is read by the claimant and whoever entered it, so it takes the payment status only. Finance's reasons, notes and
  -- references stay in the settlement records, here and in the two functions below.
  perform public._exp_log(c.id, 'final settlement payment: being confirmed');
  return v_id;
end $$;
revoke all on function public.final_settlement_correction_raise(uuid, text, text) from public, anon;
grant execute on function public.final_settlement_correction_raise(uuid, text, text) to authenticated;

create or replace function public.final_settlement_correction_review(p_correction_id uuid, p_outcome text, p_note text, p_reconciliation text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  x public.final_settlement_claim_corrections%rowtype; c public.reimbursement_claims%rowtype; e public.employees%rowtype; r public.final_settlement_correction_reviews%rowtype;
  v_note text := left(btrim(coalesce(p_note, '')), 500); v_rec text := nullif(left(btrim(coalesce(p_reconciliation, '')), 500), ''); v_block jsonb;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in again.' using errcode = '42501'; end if;
  select * into x from public.final_settlement_claim_corrections where id = p_correction_id;
  select * into c from public.reimbursement_claims where id = x.claim_id;
  select * into e from public.employees where id = c.employee_id;
  if x.id is null or e.user_id is not distinct from auth.uid() or not public.has_role('finance', e.company_id, e.country_code) then
    raise exception 'Only Finance of this company, other than the person owed, checks a correction.' using errcode = '42501';
  end if;
  perform 1 from public.reimbursement_claims where id = c.id for update;
  perform pg_advisory_xact_lock(hashtext('final_settlement:' || e.id::text));
  select * into r from public.final_settlement_correction_reviews where correction_id = x.id order by seq desc limit 1;
  if r.outcome in ('verified', 'rejected') then
    if r.outcome = p_outcome and r.decided_by = auth.uid() then return r.outcome; end if;
    raise exception 'This correction was already decided. Reload the page.' using errcode = 'P0001';
  end if;
  if auth.uid() not in (select public._fs_deciders(c.id)) then
    raise exception 'Someone else checks this: not the person who raised it, whose answer it corrects or who reopened the settlement.' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('verified', 'rejected', 'unsure') then raise exception 'Choose verify, reject or keep held.' using errcode = '22023'; end if;
  if char_length(v_note) < 10 then raise exception 'Say what you checked (at least 10 characters).' using errcode = '22023'; end if;
  if r.outcome = 'unsure' and p_outcome = 'unsure' and r.decided_by = auth.uid() and r.note = v_note then return 'unsure'; end if;
  if p_outcome = 'verified' then
    v_block := public._fs_correction_blockers(c.id, x.proposed);
    if exists (select 1 from jsonb_array_elements(v_block) b where (b ->> 'hard')::boolean) then
      raise exception '%', (select (b ->> 'record') || ' ' || (b ->> 'step') from jsonb_array_elements(v_block) b where (b ->> 'hard')::boolean limit 1) using errcode = 'P0001', hint = 'reconcile_first';
    end if;
    if jsonb_array_length(v_block) > 0 and char_length(coalesce(v_rec, '')) < 10 then
      raise exception 'Write down what you reconciled for the records shown (at least 10 characters).' using errcode = '22023', hint = 'reconcile_first';
    end if;
  end if;
  insert into public.final_settlement_correction_reviews (correction_id, outcome, note, reconciliation, decided_by) values (x.id, p_outcome, v_note, v_rec, auth.uid());
  if p_outcome = 'verified' then
    insert into public.final_settlement_claim_answers (statement_id, claim_id, answer, note, amount, currency, decided_by, correction_id)
      select l.id, c.id, x.proposed, v_note, x.amount, x.currency, auth.uid(), x.id from public._fs_listings(c.id) l where l.status = 'reopened' order by l.version_no;
  end if;
  perform public._exp_log(c.id, 'final settlement payment: ' || case p_outcome when 'verified' then x.proposed when 'rejected' then x.prior_answer else 'being confirmed' end);
  return p_outcome;
end $$;
revoke all on function public.final_settlement_correction_review(uuid, text, text, text) from public, anon;
grant execute on function public.final_settlement_correction_review(uuid, text, text, text) to authenticated;

create or replace function public.final_settlement_payment_answer(p_statement_id uuid, p_claim_id uuid, p_answer text, p_note text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.final_settlement_statements%rowtype; c public.reimbursement_claims%rowtype; e public.employees%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), ''); v_mine text;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in again.' using errcode = '42501'; end if;
  select * into s from public.final_settlement_statements where id = p_statement_id;
  select * into c from public.reimbursement_claims where id = p_claim_id;
  select * into e from public.employees where id = s.employee_id;
  if s.id is null or c.id is null or c.employee_id is distinct from s.employee_id or e.user_id is not distinct from auth.uid()
     or not public.has_role('finance', e.company_id, e.country_code) then
    raise exception 'Only Finance of this company, other than the person owed, answers this.' using errcode = '42501';
  end if;
  if not exists (select 1 from public._fs_listings(p_claim_id) l where l.id = p_statement_id) then
    raise exception 'This claim is not part of that settlement. Reload the page.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('final_settlement:' || s.employee_id::text));
  select * into s from public.final_settlement_statements where id = p_statement_id;
  select a.answer into v_mine from public.final_settlement_claim_answers a where a.statement_id = p_statement_id and a.claim_id = p_claim_id and a.decided_by = auth.uid() order by a.seq desc limit 1;
  if v_mine = p_answer and p_answer in ('paid', 'unpaid') and public._fs_answer(p_statement_id, p_claim_id) = p_answer then return p_answer; end if;
  if public._fs_pending_correction(p_claim_id) is not null then raise exception 'A correction of this claim is waiting to be checked. Reload the page.' using errcode = 'P0001'; end if;
  if s.status <> 'reopened' then raise exception 'That settlement version is not reopened, so there is nothing to answer. Reload the page.' using errcode = 'P0001'; end if;
  if public._claim_settlement_state(p_claim_id) is distinct from 'settlement_unconfirmed' or public._fs_answer(p_statement_id, p_claim_id) in ('paid', 'unpaid') then
    raise exception 'This was already answered. Reload the page.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public._fs_unresolved(p_claim_id) l where l.reopened_by = auth.uid()) then raise exception 'You reopened this settlement, so another Finance person confirms the payment.' using errcode = '42501'; end if;
  if auth.uid() not in (select public._fs_deciders(p_claim_id)) then raise exception 'Only Finance of this company, other than the person owed, answers this.' using errcode = '42501'; end if;
  if p_answer is null or p_answer not in ('paid', 'unpaid', 'unsure') then raise exception 'Choose yes, no or unsure.' using errcode = '22023'; end if;
  if p_answer <> 'unsure' and char_length(coalesce(v_note, '')) < 10 then raise exception 'Say what you checked, or give the reference (at least 10 characters).' using errcode = '22023'; end if;
  if p_answer = 'unpaid' and public._fs_conflict(p_claim_id) is not null then raise exception '%', public._fs_conflict(p_claim_id) using errcode = 'P0001', hint = 'reconcile_first'; end if;
  insert into public.final_settlement_claim_answers (statement_id, claim_id, answer, note, amount, currency, decided_by)
    select l.id, c.id, p_answer, left(v_note, 500), c.total_amount, c.currency, auth.uid() from public._fs_unresolved(p_claim_id) l order by l.version_no;
  perform public._exp_log(p_claim_id, 'final settlement payment: ' || case p_answer when 'unsure' then 'being confirmed' else p_answer end);
  return p_answer;
end $$;
revoke all on function public.final_settlement_payment_answer(uuid, uuid, text, text) from public, anon;
grant execute on function public.final_settlement_payment_answer(uuid, uuid, text, text) to authenticated;

-- The open questions and the answers given, for HR, Finance and the executives of the company, never the person owed.
create or replace function public.final_settlement_payment_checks(p_employee_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_viewer jsonb := public.fss_viewer(p_employee_id); e public.employees%rowtype;
begin
  if v_viewer is null or (v_viewer ->> 'is_subject')::boolean then
    raise exception 'This settlement statement was not found, or you are not permitted to open it.' using errcode = '42501';
  end if;
  select * into e from public.employees where id = p_employee_id;
  return jsonb_build_object(
    'open', coalesce((
      select jsonb_agg(jsonb_build_object(
          'claim_id', c.id, 'statement_id', l.id, 'version_no', l.version_no, 'claim_date', c.claim_date, 'amount', c.total_amount, 'currency', c.currency,
          'description', public._fs_claim_text(c.id), 'can_view', public._fs_can_view(c.id),
          'last_answer', a.answer, 'last_note', a.note, 'last_by', public.hr_person_name(a.decided_by), 'last_at', a.decided_at,
          'can_answer', coalesce(auth.uid() in (select public._fs_deciders(c.id)), false) and public.has_role('finance', e.company_id, e.country_code),
          'reopened_by_you', exists (select 1 from public._fs_unresolved(c.id) u where u.reopened_by = auth.uid()),
          'finance_names', public._hr_names(array(select public._fs_deciders(c.id))),
          'unpaid_blocked', public._fs_conflict(c.id)) order by c.claim_date, c.id)
        from public.reimbursement_claims c
        cross join lateral (select x.id, x.version_no from public._fs_unresolved(c.id) x order by x.version_no desc limit 1) l
        left join lateral (select y.answer, y.note, y.decided_by, y.decided_at from public.final_settlement_claim_answers y where y.claim_id = c.id order by y.seq desc limit 1) a on true
       where c.employee_id = p_employee_id and public._claim_settlement_state(c.id) = 'settlement_unconfirmed' and public._fs_pending_correction(c.id) is null), '[]'::jsonb),
    -- every yes or no as it was recorded; the one in force can be corrected
    'answered', coalesce((
      select jsonb_agg(jsonb_build_object('answer_id', a.id, 'claim_id', a.claim_id, 'version_no', s.version_no, 'answer', a.answer, 'note', a.note, 'amount', a.amount, 'currency', a.currency,
          'claim_date', c.claim_date, 'description', public._fs_claim_text(c.id), 'can_view', public._fs_can_view(c.id),
          'by', public.hr_person_name(a.decided_by), 'at', a.decided_at, 'by_correction', a.correction_id is not null, 'in_force', a.id = public._fs_effective(c.id),
          'can_correct', a.id = public._fs_effective(c.id) and public._fs_pending_correction(c.id) is null
             and public.has_role('finance', e.company_id, e.country_code) and public.expense_is_finance(auth.uid(), e.company_id)) order by a.seq)
        from public.final_settlement_claim_answers a join public.final_settlement_statements s on s.id = a.statement_id join public.reimbursement_claims c on c.id = a.claim_id
       where s.employee_id = p_employee_id and a.answer <> 'unsure'), '[]'::jsonb),
    'corrections', coalesce((
      select jsonb_agg(jsonb_build_object('correction_id', x.id, 'claim_id', x.claim_id, 'version_no', s.version_no, 'claim_date', c.claim_date, 'amount', x.amount, 'currency', x.currency,
          'description', public._fs_claim_text(c.id), 'can_view', public._fs_can_view(c.id), 'prior_answer', x.prior_answer, 'proposed', x.proposed, 'reason', x.reason, 'evidence', x.evidence,
          'raised_by', public.hr_person_name(x.raised_by), 'raised_at', x.raised_at, 'answered_by', public.hr_person_name(a.decided_by),
          'status', case when x.id = public._fs_pending_correction(c.id) then 'waiting' else (select r.outcome from public.final_settlement_correction_reviews r where r.correction_id = x.id order by r.seq desc limit 1) end,
          'reviews', coalesce((select jsonb_agg(jsonb_build_object('outcome', r.outcome, 'note', r.note, 'reconciliation', r.reconciliation, 'by', public.hr_person_name(r.decided_by), 'at', r.decided_at) order by r.seq)
                        from public.final_settlement_correction_reviews r where r.correction_id = x.id), '[]'::jsonb),
          'can_review', x.id = public._fs_pending_correction(c.id) and coalesce(auth.uid() in (select public._fs_deciders(c.id)), false) and public.has_role('finance', e.company_id, e.country_code),
          'finance_names', case when x.id = public._fs_pending_correction(c.id) then public._hr_names(array(select public._fs_deciders(c.id))) end,
          'blockers', case when x.id = public._fs_pending_correction(c.id) then public._fs_correction_blockers(c.id, x.proposed) else '[]'::jsonb end) order by x.seq)
        from public.final_settlement_claim_corrections x join public.final_settlement_claim_answers a on a.id = x.answer_id
        join public.final_settlement_statements s on s.id = x.statement_id join public.reimbursement_claims c on c.id = x.claim_id
       where c.employee_id = p_employee_id), '[]'::jsonb));
end $$;
revoke all on function public.final_settlement_payment_checks(uuid) from public, anon;
grant execute on function public.final_settlement_payment_checks(uuid) to authenticated;

-- One task for each person with claims this caller can answer or check now, by the same rule the page and the actions use.
create or replace function public.final_settlement_payment_tasks() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in again.' using errcode = '42501'; end if;
  return coalesce((
    with listed as (
      select distinct c.employee_id, c.id
        from public.final_settlement_statements x
        cross join lateral jsonb_array_elements(x.figures -> 'claims' -> 'approved_not_on_run') j
        join public.reimbursement_claims c on c.id = (j ->> 'id')::uuid
       where x.approved_at is not null
    )
    select jsonb_agg(jsonb_build_object('employee_id', t.employee_id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'claims', t.n) order by e.first_name, e.last_name)
      from (select l.employee_id, count(*) as n from listed l
             where public._claim_settlement_state(l.id) = 'settlement_unconfirmed' and auth.uid() in (select public._fs_deciders(l.id)) group by l.employee_id) t
      join public.employees e on e.id = t.employee_id
     where public.has_role('finance', e.company_id, e.country_code)), '[]'::jsonb);
end $$;
revoke all on function public.final_settlement_payment_tasks() from public, anon;
grant execute on function public.final_settlement_payment_tasks() to authenticated;

-- What a new settlement version is worked out from, and how: a held claim is listed and never added.
create or replace function public.fss_evaluate(p_inputs jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_held jsonb; v_rest jsonb; v jsonb; v_open int; v_unconfirmed int;
begin
  select coalesce(jsonb_agg(c) filter (where c ? 'hold'), '[]'::jsonb), coalesce(jsonb_agg(c) filter (where not c ? 'hold'), '[]'::jsonb)
    into v_held, v_rest from jsonb_array_elements(coalesce(p_inputs -> 'claims', '[]'::jsonb)) c;
  v := public.fss_evaluate_base(jsonb_set(p_inputs, '{claims}', v_rest));
  if jsonb_array_length(v_held) > 0 then
    v := jsonb_set(v, '{claims,held}', v_held);
    select count(*) into v_unconfirmed from jsonb_array_elements(v_held) c where c ->> 'hold' = 'unconfirmed';
    if v_unconfirmed > 0 then
      v := jsonb_set(v, '{unresolved}', (v -> 'unresolved') || jsonb_build_array(jsonb_build_object('code', 'claims_payment_unconfirmed', 'component', 'claims', 'kind', 'finance', 'owner', 'Finance',
        'message', 'Finance needs to confirm payment of ' || v_unconfirmed || ' reimbursement(s) from an earlier version. They are held and not added here.')));
    end if;
  end if;
  select count(*) into v_open from jsonb_array_elements(coalesce(p_inputs -> 'leave' -> 'exit_bookings', '[]'::jsonb)) b where b ->> 'state' <> 'verified';
  if v_open = 0 then return v; end if;
  v := jsonb_set(v, '{leave}', (v -> 'leave') || '{"status": "withheld", "amount": null}'::jsonb);
  v := jsonb_set(v, '{unresolved}', jsonb_build_array(jsonb_build_object('code', 'exit_leave_unreconciled', 'component', 'leave', 'kind', 'blocking', 'owner', 'HR Admin, then Finance',
         'message', v_open || ' Annual Leave booking(s) across or after the last day are not reconciled, so exit leave pay and the total are withheld. A difference of 0 does not cover them. HR records the days actually taken and Finance checks the adjustment.'))
       || (v -> 'unresolved'));
  return v || '{"can_be_final": false, "total": null}'::jsonb;
end;
$$;

do $settlement$
declare v_def text; v_pair text[]; v_oid oid;
begin
  -- the inputs mark the claims a version must not add
  v_def := pg_get_functiondef('public.fss_collect(uuid)'::regprocedure);
  if position('_fss_mark_claims' in v_def) = 0 then
    if position(E'  return v;\nend;' in v_def) = 0 then raise exception 'Row 131: the settlement inputs could not be patched'; end if;
    execute replace(v_def, E'  return v;\nend;', E'  v := jsonb_set(v, ''{claims}'', public._fss_mark_claims(p_employee, v -> ''claims''));\n  return v;\nend;');
  end if;
  -- reopening on save holds that version's claims, so the new version is worked out again with them held
  v_def := pg_get_functiondef('public.final_settlement_save(uuid, text, text)'::regprocedure);
  if position('held by the reopening' in v_def) = 0 then
    if position('  insert into public.final_settlement_statements (' in v_def) = 0 then raise exception 'Row 131: the settlement save could not be patched'; end if;
    execute replace(v_def, '  insert into public.final_settlement_statements (', E'  -- claims held by the reopening above are left out of the new version\n  v_inputs := public.fss_collect(p_employee_id);\n  v_fp := public.fss_fingerprint(v_inputs);\n  v_figures := public.fss_evaluate(v_inputs);\n\n  insert into public.final_settlement_statements (');
  end if;
  foreach v_pair slice 1 in array array[
    array['claim_payroll_positions', $a$coalesce(public.claim_not_owed_reason(c.id), 'not_on_a_run')$a$, $b$coalesce(public._claim_settlement_state(c.id), public.claim_not_owed_reason(c.id), 'not_on_a_run')$b$],
    array['expense_view', $a$public.claim_not_owed_reason(p_claim) is null$a$, $b$public.claim_not_owed_reason(p_claim) is null and public._claim_settlement_state(p_claim) is null$b$],
    array['expense_view', $a$public.claim_not_owed_reason(p_claim) is distinct from 'paid_directly'$a$, $b$public.claim_not_owed_reason(p_claim) is distinct from 'paid_directly' and public._claim_settlement_state(p_claim) is null$b$],
    array['_rpt_rows', $a$when public.claim_not_owed_reason(r.id) is not null then public.claim_not_owed_reason(r.id) else 'outstanding' end as bucket$a$,
          $b$when public._claim_settlement_state(r.id) is not null then public._claim_settlement_state(r.id) when public.claim_not_owed_reason(r.id) is not null then public.claim_not_owed_reason(r.id) else 'outstanding' end as bucket$b$],
    array['_rpt_rows', $a$'date', q.claim_date, 'currency', coalesce(q.share_currency, q.currency::text),$a$, $b$'date', q.claim_date, 'claim_ref', q.id, 'currency', coalesce(q.share_currency, q.currency::text),$b$],
    array['_rpt_columns', $a$'date|Claim date|date','currency|Currency|text','amount|Amount|money|sum','status|Status|text','reconciled|Payroll|text'$a$,
          $b$'date|Claim date|date','claim_ref|Claim reference|text','currency|Currency|text','amount|Amount|money|sum','status|Status|text','reconciled|Payroll|text'$b$],
    array['rpt_report', $a$else r.status || ', not payable' end$a$,
          $b$when 'in_final_settlement' then 'included in final settlement' when 'settlement_paid' then 'paid with the final settlement' when 'settlement_unconfirmed' then 'held, Finance needs to confirm payment' else r.status || ', not payable' end$b$],
    array['_rpt_rows', $a$when 'paid_directly' then 'Reimbursed directly, not on payroll'$a$,
          $b$when 'in_final_settlement' then 'Included in final settlement' when 'settlement_paid' then 'Paid with the final settlement (Finance confirmed)' when 'settlement_unconfirmed' then 'Held: Finance needs to confirm payment' when 'paid_directly' then 'Reimbursed directly, not on payroll'$b$],
    array['_rpt_rows', $a$when q.bucket in ('direct_not_confirmed', 'reversal_held') then 'Held: payment not settled'$a$,
          $b$when q.bucket in ('direct_not_confirmed', 'reversal_held', 'settlement_unconfirmed') then 'Held: payment not settled' when q.bucket = 'in_final_settlement' then 'Included in final settlement' when q.bucket = 'settlement_paid' then 'Paid with the final settlement'$b$]
  ] loop
    select p.oid into v_oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = v_pair[1];
    if v_oid is null then raise exception 'Row 131: % was not found', v_pair[1]; end if;
    v_def := pg_get_functiondef(v_oid);
    if position(v_pair[3] in v_def) = 0 then
      if position(v_pair[2] in v_def) = 0 then raise exception 'Row 131: % could not be patched at: %', v_pair[1], v_pair[2]; end if;
      execute replace(v_def, v_pair[2], v_pair[3]);
    end if;
  end loop;
end
$settlement$;
