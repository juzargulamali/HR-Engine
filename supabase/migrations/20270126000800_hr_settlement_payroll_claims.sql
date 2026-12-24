-- HR Batch 1, row 96: settlement, payroll and claims. ONE FILE, ONE TRANSACTION, TWO SELF-CONTAINED PARTS joined by the lead.
--   PART A: final settlement (statement versions, method validations). PART B: payroll runs, reconciliation file, claims position.
--   Neither part depends on the other. Each has its own owner pack (hrb1_r96a_*, hrb1_r96b_*). A failure anywhere rolls back both parts.
--   PAYROLL ROLES (owner decision of 24 December 2026; part B, block B10, with the in-place edits it names): an HR Admin prepares and
--   submits a run, ONE Finance person checks and forwards it, EITHER the CEO or the CTO approves it once, Finance marks it as sent. The
--   notes of the earlier blocks that say "Finance prepares" or "not changed: submit_payroll_run" describe the state before B10; B10 is
--   the authority where they differ.
-- =====================================================================================================================
-- HR Batch 1, row 96, PART A (final settlement). Additive, idempotent, one transaction. Part B (payroll and claims, a separate self-contained section) is joined below by the lead.
--
-- WHAT PART A ADDS (it replaces NO existing function, policy, trigger or table, and rewrites no existing row)
--   1. public.settlement_method_validations: the smallest record of "who validated this calculation": company, country, component ('exit_leave' or
--      'end_of_service_benefit'), whether it applies, the policy version (end-of-service), rule version, regime, pay basis, daily-rate divisor, effective date,
--      worked-example reference, the local payroll reviewer's name, the date, and the HR owner who recorded it (auth.uid()). One 'current' row per company, country
--      and component; a replacement or a withdrawal keeps the old row (status 'withdrawn'). No API grant: read and written only through the functions below.
--   2. public.final_settlement_statements: one row per saved VERSION of a person's final settlement statement. A version keeps its inputs, figures and unresolved items
--      exactly as they were, the employment period it belongs to, and who did each step and when. Rows are never deleted; the snapshot columns never change; the only
--      permitted updates are the forward steps (HR confirmed -> Finance checked -> approved) and reopening. No API grant: read and written only through the functions below.
--   3. Internal helpers (no grants): fss_period_start, fss_viewer, fss_collect (reads the live inputs), fss_evaluate (figures and unresolved items from those inputs),
--      fss_fingerprint, fss_person, fss_version_json, fss_changed_keys.
--   4. RPCs (SECURITY DEFINER, authenticated only; each checks auth.uid(), an active account and the caller's role for the EMPLOYEE'S OWN company and country):
--        final_settlement_view(employee)                       read: live figures, unresolved items, every saved version, what the caller may do
--        final_settlement_save(employee, fingerprint, note)    HR Admin confirms dates and balances and saves a new version
--        final_settlement_finance_check(statement, note)       Finance checks pay components, claims and currency
--        final_settlement_approve(statement)                   a CEO / CTO of that company approves the reviewed version as a LIABILITY (nothing about payment)
--        final_settlement_reopen(statement, reason)            reopens review of a version
--        settlement_method_validation_record(...) / settlement_method_validation_withdraw(id, reason)   HR Admin records or withdraws a validated method
--
-- RULES THE DATABASE ENFORCES
--   * Nobody reads or acts on their own statement. Another company's roles are refused with the same text as a missing record (no probing).
--   * Three different people: the HR preparer, the Finance checker and the approving executive are never the same person, and none is the person concerned.
--   * A material change to any input (dates, pay, leave ledger or confirmation, claims and their payroll runs, loans, the statutory rate in
--     termination_settlement_inputs, the end-of-service policy, a method validation) changes the inputs fingerprint. A version whose fingerprint no longer matches the
--     live inputs is out of date: no step can be taken on it, and saving creates a NEW version and marks the old one reopened. The old version stays readable.
--   * A version with any blocking (withheld / method not validated / missing) item cannot be approved. A missing figure is NULL, never zero; the total is NULL too.
--   * Claims: only an approved claim that is on NO payroll run counts toward the payable figure. A claim on a run (sent or not) is listed with its run and never added.
--   * Leave: the settlement figure uses only ledger entries dated inside the current employment period; it is compared with the entitlement the database's own
--     lbc_entitlement_to_date gives through the last day (UAE, Saudi Arabia) or with Poland's termination reconciliation. Nothing is posted to any ledger by this file
--     or by any function in it. Nothing marks days or money as paid: payment is not tracked in OS.
--   * Writes are retry-safe (a repeat by the same person returns the same version; a concurrent second call waits on a per-employee lock and then does nothing more)
--     and record the real actor (auth.uid()).
--
-- DEPENDS ON: every migration up to 20270126000200. Uses (reads only) has_role, pay_session_active, country_timezone, leave_ledger, leave_balance_confirmations,
--   lbc_entitlement_to_date and lbc_completed_months (20270123000900), poland_termination_leave_reconciliations (20261102000000), termination_settlement_inputs, compensation_details,
--   reimbursement_claims, payroll_export_lines, payroll_export_runs, employee_loans, policy_versions. Needs none of Session B's migrations and nothing from part B.
-- INTEGRATION POINT (worker r93, employment periods): fss_period_start(employee) returns employees.hire_date today. If rehire keeps the original hire date and stores
--   periods elsewhere, replace only that one function so it returns the start of the CURRENT employment period.
-- VERIFY: supabase/manual-sql/hrb1_r96a_20_verify_readonly.sql (preflight: hrb1_r96a_00_preflight_readonly.sql).
-- FORWARD RECOVERY: supabase/manual-sql/hrb1_r96a_90_forward_recovery.sql withdraws the API grants on the seven RPCs (the screen then says it could not load).
--   It deletes nothing: saved versions and validations stay. Re-running this migration restores the grants.

begin;

do $guard$
begin
  if to_regprocedure('public.pay_session_active()') is null
     or to_regprocedure('public.lbc_entitlement_to_date(uuid, date)') is null
     or to_regprocedure('public.lbc_completed_months(date, date)') is null
     or to_regprocedure('public.country_timezone(text)') is null
     or to_regclass('public.leave_balance_confirmations') is null
     or to_regclass('public.poland_termination_leave_reconciliations') is null
     or to_regclass('public.termination_settlement_inputs') is null
     or to_regclass('public.payroll_export_lines') is null then
    raise exception 'Row 96 part A needs the migrations up to 20270126000200 (leave balance confirmation, Poland termination reconciliation, payroll lines). Nothing was changed.';
  end if;
end;
$guard$;

-- 1. Who validated a calculation -------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.settlement_method_validations (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references public.companies(id),
  country_code          text not null references public.countries(code),
  component             text not null check (component in ('exit_leave', 'end_of_service_benefit')),
  applies               boolean not null default true,
  policy_version_id     uuid references public.policy_versions(id),
  rule_version          text not null check (length(btrim(rule_version)) between 1 and 120),
  regime                text not null check (length(btrim(regime)) between 1 and 300),
  pay_basis             text not null check (length(btrim(pay_basis)) between 1 and 300),
  daily_rate_divisor    numeric(8,4) check (daily_rate_divisor is null or daily_rate_divisor > 0),
  effective_from        date not null,
  worked_example_ref    text not null check (length(btrim(worked_example_ref)) between 1 and 300),
  local_reviewer_name   text not null check (length(btrim(local_reviewer_name)) between 1 and 200),
  validated_on          date not null,
  status                text not null default 'current' check (status in ('current', 'withdrawn')),
  recorded_by           uuid not null,
  recorded_at           timestamptz not null default now(),
  withdrawn_by          uuid,
  withdrawn_at          timestamptz,
  withdraw_reason       text,
  check (component <> 'exit_leave' or applies),
  check ((status = 'current' and withdrawn_at is null) or (status = 'withdrawn' and withdrawn_at is not null and withdrawn_by is not null))
);
create unique index if not exists settlement_method_validations_one_current on public.settlement_method_validations (company_id, country_code, component) where status = 'current';
alter table public.settlement_method_validations enable row level security;
revoke all on public.settlement_method_validations from public, anon, authenticated;

create or replace function public.settlement_method_validations_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A recorded method validation is never deleted: withdraw it instead.';
  end if;
  if old.status <> 'current' or new.status <> 'withdrawn'
     or (to_jsonb(new) - array['status', 'withdrawn_by', 'withdrawn_at', 'withdraw_reason']) is distinct from (to_jsonb(old) - array['status', 'withdrawn_by', 'withdrawn_at', 'withdraw_reason']) then
    raise exception 'A recorded method validation cannot be edited: withdraw it and record a new one.';
  end if;
  return new;
end;
$$;
revoke all on function public.settlement_method_validations_guard() from public, anon, authenticated;
drop trigger if exists settlement_method_validations_guard on public.settlement_method_validations;
create trigger settlement_method_validations_guard before update or delete on public.settlement_method_validations
  for each row execute function public.settlement_method_validations_guard();
drop trigger if exists audit_settlement_method_validations on public.settlement_method_validations;
create trigger audit_settlement_method_validations after insert or update on public.settlement_method_validations
  for each row execute function public.write_audit_log();

-- 2. The saved statement, one row per version ----------------------------------------------------------------------------------------------------------------------
create table if not exists public.final_settlement_statements (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references public.employees(id),
  company_id            uuid not null references public.companies(id),
  country_code          text not null,
  version_no            int not null check (version_no >= 1),
  -- The employment period this version belongs to. A later period never reuses an earlier period's version: its inputs fingerprint differs.
  period_start          date not null,
  period_end            date not null,
  employment_period_ref uuid,
  status                text not null check (status in ('hr_confirmed', 'finance_checked', 'approved', 'reopened')),
  inputs                jsonb not null,
  figures               jsonb not null,
  unresolved            jsonb not null,
  inputs_fingerprint    text not null,
  currency              text,
  total_amount          numeric(14,2),
  prepared_by           uuid not null,
  prepared_at           timestamptz not null default now(),
  hr_note               text,
  finance_checked_by    uuid,
  finance_checked_at    timestamptz,
  finance_note          text,
  approved_by           uuid,
  approved_at           timestamptz,
  reopened_by           uuid,
  reopened_at           timestamptz,
  reopen_reason         text,
  unique (employee_id, version_no)
);
create index if not exists final_settlement_statements_employee on public.final_settlement_statements (employee_id, version_no desc);
alter table public.final_settlement_statements enable row level security;
revoke all on public.final_settlement_statements from public, anon, authenticated;

create or replace function public.final_settlement_statements_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_fixed constant text[] := array['status', 'finance_checked_by', 'finance_checked_at', 'finance_note', 'approved_by', 'approved_at', 'reopened_by', 'reopened_at', 'reopen_reason'];
begin
  if tg_op = 'DELETE' then
    raise exception 'A saved settlement statement version is never deleted.';
  end if;
  if (to_jsonb(new) - v_fixed) is distinct from (to_jsonb(old) - v_fixed) then
    raise exception 'A saved settlement statement version keeps its inputs and figures: save a new version instead.';
  end if;
  if old.status = 'hr_confirmed' and new.status = 'finance_checked' then
    if new.finance_checked_by is null or new.finance_checked_at is null or new.finance_checked_by = old.prepared_by
       or new.approved_by is not null or new.reopened_at is not null then
      raise exception 'The Finance check must be recorded by a different person from the HR preparer.';
    end if;
  elsif old.status = 'finance_checked' and new.status = 'approved' then
    if new.approved_by is null or new.approved_at is null or new.approved_by = old.prepared_by or new.approved_by = old.finance_checked_by
       or new.finance_checked_by is distinct from old.finance_checked_by or new.finance_checked_at is distinct from old.finance_checked_at
       or new.finance_note is distinct from old.finance_note or new.reopened_at is not null then
      raise exception 'Approval must be recorded by a person who neither prepared nor checked this version.';
    end if;
  elsif old.status in ('hr_confirmed', 'finance_checked', 'approved') and new.status = 'reopened' then
    if new.reopened_by is null or new.reopened_at is null or new.reopen_reason is null
       or (to_jsonb(new) - array['status', 'reopened_by', 'reopened_at', 'reopen_reason']) is distinct from (to_jsonb(old) - array['status', 'reopened_by', 'reopened_at', 'reopen_reason']) then
      raise exception 'Reopening records who reopened the version, when and why, and changes nothing else.';
    end if;
  else
    raise exception 'A settlement statement version cannot move from % to %.', old.status, new.status;
  end if;
  return new;
end;
$$;
revoke all on function public.final_settlement_statements_guard() from public, anon, authenticated;
drop trigger if exists final_settlement_statements_guard on public.final_settlement_statements;
create trigger final_settlement_statements_guard before update or delete on public.final_settlement_statements
  for each row execute function public.final_settlement_statements_guard();
drop trigger if exists audit_final_settlement_statements on public.final_settlement_statements;
create trigger audit_final_settlement_statements after insert or update on public.final_settlement_statements
  for each row execute function public.write_audit_log();

-- 3. Helpers (no grants: only the SECURITY DEFINER RPCs below call them) ------------------------------------------------------------------------------------------------
-- The start of the CURRENT employment period. Integration point for employment periods (see the header).
create or replace function public.fss_period_start(p_employee uuid)
returns date
language sql
stable
set search_path = public
as $$
  select e.hire_date from public.employees e where e.id = p_employee;
$$;
revoke all on function public.fss_period_start(uuid) from public, anon, authenticated;

-- What the signed-in person may do for this employee's statement. Roles are tested against the employee's OWN company and country. NULL = not found or not permitted.
create or replace function public.fss_viewer(p_employee uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  e public.employees%rowtype;
  v_hr boolean;
  v_fin boolean;
  v_exec boolean;
begin
  if auth.uid() is null or not public.pay_session_active() then return null; end if;
  select * into e from public.employees where id = p_employee;
  if e.id is null then return null; end if;
  v_hr := public.has_role('hr_admin', e.company_id, e.country_code);
  v_fin := public.has_role('finance', e.company_id, e.country_code);
  v_exec := public.has_role('ceo', e.company_id, e.country_code) or public.has_role('cto', e.company_id, e.country_code);
  if not (v_hr or v_fin or v_exec) then return null; end if;
  return jsonb_build_object('is_hr', v_hr, 'is_finance', v_fin, 'is_executive', v_exec, 'is_subject', e.user_id is not null and e.user_id = auth.uid());
end;
$$;
revoke all on function public.fss_viewer(uuid) from public, anon, authenticated;

create or replace function public.fss_person(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when p_user is null then null else coalesce((select nullif(btrim(pr.full_name), '') from public.profiles pr where pr.id = p_user), 'a person whose name is not on record') end;
$$;
revoke all on function public.fss_person(uuid) from public, anon, authenticated;

-- The live inputs, read once. Everything under 'display' is for people (names, dates of entry) and is NOT part of the fingerprint.
create or replace function public.fss_collect(p_employee uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  e public.employees%rowtype;
  v_period_start date;
  v_comp jsonb;
  v_comp_count int;
  v_leave jsonb;
  v_conf public.leave_balance_confirmations%rowtype;
  v_last_change timestamptz;
  v_in_period numeric;
  v_earlier numeric;
  v_earlier_rows int;
  v_rows int;
  v_ent numeric;
  v_credited numeric;
  v_credited_basis text;
  v_credited_reason text;
  v_months int;
  v_step date;
  v_pl_state jsonb;
  v_rate public.termination_settlement_inputs%rowtype;
  v_claims jsonb;
  v_loans jsonb;
  v_policy public.policy_versions%rowtype;
  v_val jsonb;
  v_fresh boolean := false;
  v_closing uuid[] := '{}'::uuid[];
begin
  select * into e from public.employees where id = p_employee;
  if e.id is null then return null; end if;
  v_period_start := public.fss_period_start(e.id);
  -- (round 2, rehire) Entries that CLOSE the earlier employment period's Annual Leave (HR's reconciliation after a rehire, 20270126000500) are dated in this period but
  -- belong to the earlier one: they are counted with the earlier period's days, never as leave taken in this period.
  if to_regprocedure('public._hr_annual_closing_entry_ids(uuid)') is not null then
    execute 'select public._hr_annual_closing_entry_ids($1)' into v_closing using e.id;
  end if;

  select count(*) into v_comp_count from public.compensation_details c where c.employee_id = e.id and c.is_current;
  if v_comp_count = 1 then
    select jsonb_build_object('id', c.id, 'base_salary', c.base_salary, 'currency', c.currency, 'effective_from', c.effective_from)
      into v_comp from public.compensation_details c where c.employee_id = e.id and c.is_current;
  end if;

  -- Annual leave. Only entries dated inside the current employment period feed the figure; earlier entries are reported separately and never counted again.
  select coalesce(sum(l.amount_days) filter (where l.txn_date >= v_period_start and not (l.id = any(v_closing))), 0),
         coalesce(sum(l.amount_days) filter (where l.txn_date < v_period_start or l.id = any(v_closing)), 0),
         count(*) filter (where l.txn_date < v_period_start or l.id = any(v_closing)), count(*), max(l.created_at)
    into v_in_period, v_earlier, v_earlier_rows, v_rows, v_last_change
    from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual';
  select * into v_conf from public.leave_balance_confirmations c where c.employee_id = e.id and c.leave_kind = 'annual' and c.status = 'current';

  if e.termination_date is not null and e.country_code in ('AE', 'SA') then
    v_ent := public.lbc_entitlement_to_date(e.id, e.termination_date);
    v_months := public.lbc_completed_months(e.hire_date, e.termination_date);
    -- The last whole step the posting rule credits: a completed month in the first UAE year, otherwise the last anniversary.
    if e.country_code = 'AE' and v_months < 12 then
      v_step := (e.hire_date + make_interval(months => v_months))::date;
    else
      v_step := (e.hire_date + make_interval(years => v_months / 12))::date;
    end if;
  end if;

  -- Credits already posted for THIS employment period, classified the way the monthly posting classifies them (accrual, carry-over, the Poland termination true-up, and
  -- reversals of those). A confirmation counts only when it belongs to this period; entries dated before the period started are never credits of this period.
  if v_conf.id is not null and v_conf.confirmed_through < v_period_start then
    v_conf := null;
  end if;
  if v_conf.id is not null and not (v_conf.outcome = 'confirmed' and v_conf.entitlement_covered is not null) then
    v_credited_reason := 'the HR balance confirmation on record does not say how much entitlement it covers';
  elsif v_conf.id is null and exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.txn_date >= v_period_start
                  and l.entry_type = 'adjustment' and l.reference_type is distinct from 'termination_settlement') then
    v_credited_reason := 'the leave record holds an opening balance or a manual adjustment that has not been confirmed by HR';
  elsif exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.txn_date >= v_period_start and l.entry_type = 'reversal'
                  and not exists (select 1 from public.leave_ledger o where o.id = l.reversal_of_id)) then
    v_credited_reason := 'the leave record holds a reversal whose original entry cannot be found';
  else
    select coalesce(v_conf.entitlement_covered, 0) + coalesce(sum(l.amount_days), 0) into v_credited
      from public.leave_ledger l
     where l.employee_id = e.id and l.leave_type_code = 'annual' and l.txn_date >= v_period_start
       and (v_conf.id is null or l.created_at > v_conf.boundary_at)
       and (l.entry_type in ('accrual', 'carryover')
            or (l.entry_type = 'adjustment' and l.reference_type = 'termination_settlement')
            or (l.entry_type = 'reversal' and exists (select 1 from public.leave_ledger o where o.id = l.reversal_of_id
                  and (o.entry_type in ('accrual', 'carryover') or (o.entry_type = 'adjustment' and o.reference_type = 'termination_settlement')))));
    v_credited_basis := case when v_conf.id is null then 'ledger' else 'confirmation' end;
  end if;

  v_fresh := v_conf.id is not null and v_conf.outcome = 'confirmed' and e.termination_date is not null and v_conf.confirmed_through >= e.termination_date
             and (v_last_change is null or v_conf.boundary_at >= v_last_change);

  -- (remaining corrections, row 93) the reconciliation of THIS exit only: after a rehire the first exit's record is evidence of the
  -- earlier period and is never read as this exit's. One lookup for every reader: _hr_poland_reconciliation_state.
  v_pl_state := case when e.country_code = 'PL' then public._hr_poland_reconciliation_state(e.id) else null end;
  select * into v_rate from public.termination_settlement_inputs t where t.employee_id = e.id;

  v_leave := jsonb_build_object(
    'balance_days', v_in_period, 'earlier_period_days', v_earlier, 'earlier_period_rows', v_earlier_rows, 'ledger_rows', v_rows, 'last_change_at', v_last_change,
    'confirmation', case when v_conf.id is null then null else jsonb_build_object('id', v_conf.id, 'outcome', v_conf.outcome, 'confirmed_through', v_conf.confirmed_through,
                      'boundary_at', v_conf.boundary_at, 'entitlement_covered', v_conf.entitlement_covered, 'hr_figure', v_conf.hr_figure) end,
    'confirmation_fresh', v_fresh,
    'entitlement_through_exit', v_ent, 'credited_days', v_credited, 'credited_basis', v_credited_basis, 'credited_blocked_reason', v_credited_reason,
    'last_whole_step', v_step,
    'poland', case when e.country_code <> 'PL' then null else v_pl_state end);

  -- Claims that are approved or still waiting for a decision, each with the payroll run it is on (a claim is on at most one run: unique source index).
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'claim_date', c.claim_date, 'amount', c.total_amount, 'currency', c.currency, 'status', c.status,
           'run', case when r.id is null then null else jsonb_build_object('id', r.id, 'period_month', r.period_month, 'period_year', r.period_year, 'status', r.status, 'sent_at', r.sent_at) end)
           order by c.claim_date, c.id), '[]'::jsonb)
    into v_claims
    from public.reimbursement_claims c
    left join public.payroll_export_lines pl on pl.source_reference_type = 'reimbursement_claim' and pl.source_reference_id = c.id
    left join public.payroll_export_runs r on r.id = pl.run_id
    where c.employee_id = e.id and c.deleted_at is null and (c.status in ('approved', 'submitted', 'pending_approval') or pl.id is not null);

  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'loan_type', l.loan_type, 'amount', l.amount, 'currency', l.currency, 'issued_date', l.issued_date) order by l.issued_date, l.id), '[]'::jsonb)
    into v_loans from public.employee_loans l where l.employee_id = e.id;

  if e.termination_date is not null then
    select * into v_policy from public.policy_versions pv
     where pv.country_code = e.country_code and pv.policy_type = 'end_of_service_benefit' and pv.status = 'active'
       and pv.effective_from <= e.termination_date and (pv.effective_to is null or pv.effective_to >= e.termination_date)
     order by pv.version_no desc limit 1;
  end if;

  select coalesce(jsonb_object_agg(v.component, jsonb_build_object(
           'id', v.id, 'applies', v.applies, 'policy_version_id', v.policy_version_id, 'rule_version', v.rule_version, 'regime', v.regime, 'pay_basis', v.pay_basis,
           'daily_rate_divisor', v.daily_rate_divisor, 'effective_from', v.effective_from, 'worked_example_ref', v.worked_example_ref,
           'local_reviewer_name', v.local_reviewer_name, 'validated_on', v.validated_on)), '{}'::jsonb)
    into v_val
    from public.settlement_method_validations v
    where v.company_id = e.company_id and v.country_code = e.country_code and v.status = 'current'
      and (e.termination_date is null or v.effective_from <= e.termination_date);

  return jsonb_build_object(
    'employee', jsonb_build_object('id', e.id, 'company_id', e.company_id, 'country_code', e.country_code, 'hire_date', e.hire_date, 'period_start', v_period_start,
                                   'termination_date', e.termination_date, 'employment_status', e.employment_status,
                                   -- reached on the employee's own calendar (the country's time zone), not the server's
                                   'exit_date_reached', e.termination_date is not null and e.termination_date <= (now() at time zone public.country_timezone(e.country_code))::date),
    'compensation', v_comp,
    'compensation_records', v_comp_count,
    'leave', v_leave,
    -- termination_settlement_inputs holds one rate per person, not per employment period: a rate entered before the current period began belongs to an earlier exit and is not used.
    'rate_input', case when v_rate.employee_id is null or v_rate.entered_at::date < v_period_start then null else jsonb_build_object('leave_encashment_daily_rate', v_rate.leave_encashment_daily_rate) end,
    'rate_input_from_earlier_period', v_rate.employee_id is not null and v_rate.entered_at::date < v_period_start,
    'claims', v_claims,
    'loans', v_loans,
    'eosb_policy', case when v_policy.id is null then null else jsonb_build_object('id', v_policy.id, 'version_no', v_policy.version_no, 'payload', v_policy.payload) end,
    'validations', v_val,
    'display', jsonb_build_object(
      'rate_entered_by', public.fss_person(v_rate.entered_by), 'rate_entered_at', v_rate.entered_at,
      'validation_recorded_by', (select coalesce(jsonb_object_agg(v.component, public.fss_person(v.recorded_by)), '{}'::jsonb) from public.settlement_method_validations v
                                  where v.company_id = e.company_id and v.country_code = e.country_code and v.status = 'current')));
end;
$$;
revoke all on function public.fss_collect(uuid) from public, anon, authenticated;

create or replace function public.fss_fingerprint(p_inputs jsonb)
returns text
language sql
immutable
as $$
  select md5((p_inputs - 'display')::text);
$$;
revoke all on function public.fss_fingerprint(jsonb) from public, anon, authenticated;

-- The top-level input groups that differ between two snapshots (for "what changed since this version").
create or replace function public.fss_changed_keys(p_old jsonb, p_new jsonb)
returns jsonb
language sql
immutable
as $$
  select coalesce(jsonb_agg(k order by k), '[]'::jsonb)
  from (select jsonb_object_keys((p_old - 'display') || (p_new - 'display')) as k) keys
  where (p_old -> k) is distinct from (p_new -> k);
$$;
revoke all on function public.fss_changed_keys(jsonb, jsonb) from public, anon, authenticated;

-- Figures and unresolved items from one inputs snapshot. Pure: the same inputs always give the same result. A figure that cannot be relied on is NULL (withheld), never zero.
-- Unresolved item kinds: 'blocking' (no final approval while it stands), 'hr' (HR records how it was reconciled when saving), 'finance' (Finance records the check).
create or replace function public.fss_evaluate(p_inputs jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  emp jsonb := p_inputs -> 'employee';
  comp jsonb := p_inputs -> 'compensation';
  lv jsonb := p_inputs -> 'leave';
  val_leave jsonb := p_inputs -> 'validations' -> 'exit_leave';
  val_eosb jsonb := p_inputs -> 'validations' -> 'end_of_service_benefit';
  pol jsonb := p_inputs -> 'eosb_policy';
  v_country text := emp ->> 'country_code';
  v_currency text := comp ->> 'currency';
  v_base numeric := (comp ->> 'base_salary')::numeric;
  v_term date := (emp ->> 'termination_date')::date;
  v_start date := (emp ->> 'period_start')::date;
  v_items jsonb := '[]'::jsonb;
  v_blocked boolean := false;
  -- leave
  v_days numeric := (lv ->> 'balance_days')::numeric;
  v_rate numeric;
  v_rate_basis text;
  v_leave_amount numeric;
  v_leave_status text := 'withheld';
  v_leave_blocked boolean := false;
  v_ent numeric := (lv ->> 'entitlement_through_exit')::numeric;
  v_cred numeric := (lv ->> 'credited_days')::numeric;
  v_diff numeric;
  -- eosb
  v_eosb_amount numeric;
  v_eosb_status text := 'withheld';
  v_years numeric;
  v_remaining numeric;
  v_consumed numeric := 0;
  v_in_tier numeric;
  v_cap numeric;
  v_total_days numeric := 0;
  v_tier jsonb;
  v_tiers_ok boolean := true;
  -- claims and loans
  c jsonb;
  l jsonb;
  g_payable jsonb := '[]'::jsonb;
  g_included jsonb := '[]'::jsonb;
  g_sent jsonb := '[]'::jsonb;
  g_unresolved jsonb := '[]'::jsonb;
  v_claims_payable numeric := 0;
  v_claims_other boolean := false;
  v_loans numeric := 0;
  v_loans_other jsonb := '[]'::jsonb;
  v_total numeric;
begin
  -- Dates and pay ---------------------------------------------------------------------------------------------------------------------------
  if emp ->> 'employment_status' is distinct from 'terminated' or v_term is null then
    v_items := v_items || jsonb_build_object('code', 'dates_missing', 'component', 'dates', 'kind', 'blocking', 'owner', 'HR Admin',
      'message', 'Needs reconciliation: employment has not ended on the record, or the last employment date is missing.');
  elsif not coalesce((emp ->> 'exit_date_reached')::boolean, false) then
    v_items := v_items || jsonb_build_object('code', 'exit_not_reached', 'component', 'dates', 'kind', 'blocking', 'owner', 'HR Admin',
      'message', 'The last employment date has not been reached yet, so nothing can be final.');
  end if;
  if comp is null then
    v_items := v_items || jsonb_build_object('code', 'pay_missing', 'component', 'pay', 'kind', 'blocking', 'owner', 'HR Admin and Finance',
      'message', case when coalesce((p_inputs ->> 'compensation_records')::int, 0) > 1
                      then 'Pay is withheld: more than one current pay record is on file. HR Admin and Finance must leave exactly one.'
                      else 'Pay is withheld: no current pay record is on file. HR Admin and Finance must record it.' end);
  end if;

  -- Exit leave --------------------------------------------------------------------------------------------------------------------------------
  if v_country = 'PL' and not coalesce((lv -> 'poland' ->> 'ready')::boolean, false) then
    v_leave_blocked := true;
    v_items := v_items || jsonb_build_object('code', 'poland_reconciliation', 'component', 'leave', 'kind', 'blocking', 'owner', 'HR Admin',
      'message', case when coalesce((lv -> 'poland' ->> 'recorded')::boolean, false) and (lv -> 'poland' ->> 'termination_date')::date is not distinct from v_term
                      then 'Needs reconciliation: more Annual Leave was used than the entitlement through the last day allows. HR must review and acknowledge it.'
                      when lv -> 'poland' ->> 'review' = 'last_day_changed'
                      then 'Needs HR review: Poland''s Annual Leave was reconciled for a different last day (the last day was corrected afterwards). The earlier reconciliation is kept and nothing is posted again automatically.'
                      when lv -> 'poland' ->> 'review' in ('rehired_no_record', 'earlier_record_unattributed')
                      then 'Needs HR review: this person was rehired, and Poland''s Annual Leave has not been reconciled for this exit. The record of the earlier exit is kept and is not reused; the automatic true-up does not apply to a second employment period.'
                      else 'Needs reconciliation: Poland''s Annual Leave has not been reconciled for this last employment date.' end);
  end if;
  if val_leave is null then
    v_leave_blocked := true;
    v_items := v_items || jsonb_build_object('code', 'exit_leave_method', 'component', 'leave', 'kind', 'blocking', 'owner', 'Local payroll reviewer and HR owner',
      'message', 'Exit leave pay is withheld: method not validated. A local payroll reviewer and the HR owner must confirm the method for this company and country.');
  elsif v_country in ('SA', 'PL') then
    v_rate := (p_inputs -> 'rate_input' ->> 'leave_encashment_daily_rate')::numeric;
    v_rate_basis := 'statutory daily rate entered for this person';
    if v_rate is null then
      v_leave_blocked := true;
      v_items := v_items || jsonb_build_object('code', 'statutory_rate_missing', 'component', 'leave', 'kind', 'blocking', 'owner', 'HR Admin or Finance',
        'message', case when coalesce((p_inputs ->> 'rate_input_from_earlier_period')::boolean, false)
                        then 'Exit leave pay is withheld: the daily rate on record was entered for an earlier employment period. HR Admin or Finance must enter the rate for this one.'
                        else 'Exit leave pay is withheld: the daily rate required for this country has not been entered. HR Admin or Finance must enter it.' end);
    end if;
  elsif (val_leave ->> 'daily_rate_divisor') is null then
    v_leave_blocked := true;
    v_items := v_items || jsonb_build_object('code', 'exit_leave_divisor', 'component', 'leave', 'kind', 'blocking', 'owner', 'Local payroll reviewer and HR owner',
      'message', 'Exit leave pay is withheld: the validated method does not record the divisor that turns monthly basic pay into a daily rate.');
  elsif v_base is not null then
    v_rate := round(v_base / (val_leave ->> 'daily_rate_divisor')::numeric, 2);
    v_rate_basis := 'basic pay divided by ' || trim(trailing '.' from trim(trailing '0' from (val_leave ->> 'daily_rate_divisor')));
  end if;

  if v_country in ('AE', 'SA') then
    if v_ent is null or v_cred is null then
      v_items := v_items || jsonb_build_object('code', 'leave_compare_unavailable', 'component', 'leave', 'kind', 'hr', 'owner', 'HR Admin',
        'message', 'Needs reconciliation: leave due through the last day could not be compared with the credits posted'
                   || coalesce(' (' || (lv ->> 'credited_blocked_reason') || ')', '') || '. HR must reconcile it and say how.');
    else
      v_diff := v_ent - v_cred;
      if v_diff <> 0 then
        v_items := v_items || jsonb_build_object('code', 'leave_difference', 'component', 'leave', 'kind', 'hr', 'owner', 'HR Admin',
          'message', 'Needs reconciliation: leave due through the last day is ' || v_ent || ' day(s) and ' || v_cred || ' day(s) were credited, a difference of ' || v_diff
                     || '. Nothing is posted automatically: HR must correct the leave record or say why no correction is due.');
      end if;
    end if;
    if (lv ->> 'last_whole_step') is not null and v_term is not null and (lv ->> 'last_whole_step')::date < v_term then
      v_items := v_items || jsonb_build_object('code', 'leave_part_period', 'component', 'leave', 'kind', 'hr', 'owner', 'Local payroll reviewer and HR owner',
        'message', 'Leave for the part period from ' || (lv ->> 'last_whole_step') || ' to ' || v_term || ' is not in the figure: no rule for a part period is validated in OS. '
                   || 'HR must apply the validated method and say what was done.');
    end if;
  elsif v_country <> 'PL' then
    v_items := v_items || jsonb_build_object('code', 'leave_compare_unavailable', 'component', 'leave', 'kind', 'hr', 'owner', 'Local payroll reviewer and HR owner',
      'message', 'Needs reconciliation: OS holds no leave entitlement rule for this country, so leave due through the last day was not compared with the credits posted.');
  end if;
  if not coalesce((lv ->> 'confirmation_fresh')::boolean, false) then
    v_items := v_items || jsonb_build_object('code', 'leave_not_confirmed', 'component', 'leave', 'kind', 'hr', 'owner', 'HR Admin',
      'message', 'The leave balance has no current HR confirmation that covers the last day and is later than the last change to the leave record. HR confirms the balance by saving this statement.');
  end if;
  if coalesce((lv ->> 'earlier_period_rows')::int, 0) > 0 then
    v_items := v_items || jsonb_build_object('code', 'earlier_period', 'component', 'leave', 'kind', 'hr', 'owner', 'HR Admin and Finance',
      'message', (lv ->> 'earlier_period_days') || ' day(s) dated before this employment period began are on the leave record and are not included here. '
                 || 'Payment is not tracked in OS: HR and Finance must reconcile them before any of it is used.');
  end if;
  if v_days < 0 then
    v_leave_status := 'advance';
    v_leave_amount := case when v_leave_blocked then null else 0 end;
    v_items := v_items || jsonb_build_object('code', 'leave_advance', 'component', 'leave', 'kind', 'hr', 'owner', 'HR Admin and Finance',
      'message', abs(v_days) || ' day(s) of leave were taken in advance. They are shown for reconciliation only: nothing is deducted from pay here.');
    v_items := v_items || jsonb_build_object('code', 'leave_advance_finance', 'component', 'leave', 'kind', 'finance', 'owner', 'Finance',
      'message', 'Leave taken in advance (' || abs(v_days) || ' day(s)) is not deducted in this statement. Finance must confirm how it is handled.');
  elsif not v_leave_blocked and v_rate is not null then
    v_leave_amount := round(v_days * v_rate, 2);
    v_leave_status := 'figure';
  end if;
  if v_leave_blocked then v_blocked := true; end if;

  -- End-of-service benefit --------------------------------------------------------------------------------------------------------------------
  if v_term is not null and v_start is not null then
    v_years := greatest(0, (v_term - v_start)::numeric / 365.25);
  end if;
  if val_eosb is null then
    v_blocked := true;
    v_items := v_items || jsonb_build_object('code', 'eosb_method', 'component', 'eosb', 'kind', 'blocking', 'owner', 'Local payroll reviewer and HR owner',
      'message', 'End-of-service benefit is withheld: method not validated. A local payroll reviewer and the HR owner must validate it for this company and country.');
  elsif not coalesce((val_eosb ->> 'applies')::boolean, true) then
    v_eosb_status := 'not_applicable';
  elsif pol is null or (pol ->> 'id') is distinct from (val_eosb ->> 'policy_version_id') then
    v_blocked := true;
    v_items := v_items || jsonb_build_object('code', 'eosb_policy', 'component', 'eosb', 'kind', 'blocking', 'owner', 'Local payroll reviewer and HR owner',
      'message', 'End-of-service benefit is withheld: the active policy is not the version that was validated. The reviewer and the HR owner must validate the current version.');
  elsif (val_eosb ->> 'daily_rate_divisor') is null or jsonb_typeof(pol -> 'payload' -> 'tiers') is distinct from 'array' or jsonb_array_length(pol -> 'payload' -> 'tiers') = 0 then
    v_blocked := true;
    v_items := v_items || jsonb_build_object('code', 'eosb_incomplete', 'component', 'eosb', 'kind', 'blocking', 'owner', 'Local payroll reviewer and HR owner',
      'message', 'End-of-service benefit is withheld: the validated policy has no service tiers or no daily-rate divisor on record.');
  elsif v_base is not null and v_years is not null then
    v_remaining := v_years;
    for v_tier in select * from jsonb_array_elements(pol -> 'payload' -> 'tiers') loop
      if jsonb_typeof(v_tier -> 'daysPerYear') is distinct from 'number' or jsonb_typeof(v_tier -> 'upToYears') not in ('number', 'null') then
        v_tiers_ok := false;
        exit;
      end if;
      exit when v_remaining <= 0;
      v_cap := case when jsonb_typeof(v_tier -> 'upToYears') = 'null' then v_remaining else greatest(0, (v_tier ->> 'upToYears')::numeric - v_consumed) end;
      v_in_tier := least(v_remaining, v_cap);
      v_total_days := v_total_days + v_in_tier * (v_tier ->> 'daysPerYear')::numeric;
      v_remaining := v_remaining - v_in_tier;
      v_consumed := v_consumed + v_in_tier;
    end loop;
    if v_tiers_ok then
      v_eosb_amount := round(v_total_days * (v_base / (val_eosb ->> 'daily_rate_divisor')::numeric), 2);
      v_eosb_status := 'figure';
    else
      v_blocked := true;
      v_items := v_items || jsonb_build_object('code', 'eosb_incomplete', 'component', 'eosb', 'kind', 'blocking', 'owner', 'Local payroll reviewer and HR owner',
        'message', 'End-of-service benefit is withheld: the validated policy has a service tier that cannot be read.');
    end if;
  end if;

  -- Claims: only an approved claim on NO payroll run is payable here. A claim on a run is never added again. ----------------------------------------
  for c in select * from jsonb_array_elements(coalesce(p_inputs -> 'claims', '[]'::jsonb)) loop
    if c -> 'run' is not null and jsonb_typeof(c -> 'run') = 'object' then
      if c ->> 'status' <> 'approved' then
        g_unresolved := g_unresolved || c;
      elsif (c -> 'run' ->> 'sent_at') is not null then
        g_sent := g_sent || c;
      else
        g_included := g_included || c;
      end if;
    elsif c ->> 'status' = 'approved' then
      g_payable := g_payable || c;
      if v_currency is not null and c ->> 'currency' = v_currency then
        v_claims_payable := v_claims_payable + (c ->> 'amount')::numeric;
      else
        v_claims_other := true;
      end if;
    else
      g_unresolved := g_unresolved || c;
    end if;
  end loop;
  if v_claims_other and comp is not null then
    v_blocked := true;
    v_items := v_items || jsonb_build_object('code', 'claims_other_currency', 'component', 'claims', 'kind', 'blocking', 'owner', 'Finance',
      'message', 'A combined total is withheld: an approved claim is in a currency other than the pay currency. Finance must reconcile it separately; no exchange rate is applied.');
  end if;
  if jsonb_array_length(g_included) > 0 then
    v_items := v_items || jsonb_build_object('code', 'claims_on_run', 'component', 'claims', 'kind', 'finance', 'owner', 'Finance',
      'message', jsonb_array_length(g_included) || ' claim(s) are already on a payroll run that has not been sent. They are not added here. Finance must confirm they will be paid through that run.');
  end if;
  if jsonb_array_length(g_sent) > 0 then
    v_items := v_items || jsonb_build_object('code', 'claims_sent', 'component', 'claims', 'kind', 'finance', 'owner', 'Finance',
      'message', jsonb_array_length(g_sent) || ' claim(s) are on a payroll run that was sent. Sent is not proof of payment: Finance must confirm each one. They are not added here.');
  end if;
  if jsonb_array_length(g_unresolved) > 0 then
    v_items := v_items || jsonb_build_object('code', 'claims_unresolved', 'component', 'claims', 'kind', 'finance', 'owner', 'Finance',
      'message', jsonb_array_length(g_unresolved) || ' claim(s) are not decided yet or do not match their payroll run. They are not added here. Finance must say how each is handled.');
  end if;

  -- Loans and cash advances: only records in the pay currency are deducted; others withhold the total (unchanged rule). -------------------------------------
  for l in select * from jsonb_array_elements(coalesce(p_inputs -> 'loans', '[]'::jsonb)) loop
    if v_currency is not null and l ->> 'currency' = v_currency then
      v_loans := v_loans + (l ->> 'amount')::numeric;
    else
      v_loans_other := v_loans_other || l;
    end if;
  end loop;
  if jsonb_array_length(v_loans_other) > 0 and comp is not null then
    v_blocked := true;
    v_items := v_items || jsonb_build_object('code', 'loans_other_currency', 'component', 'loans', 'kind', 'blocking', 'owner', 'Finance',
      'message', 'A combined total is withheld: a loan or cash advance is in a currency other than the pay currency. Finance must reconcile it separately; no exchange rate is applied.');
  end if;

  if exists (select 1 from jsonb_array_elements(v_items) i where i ->> 'kind' = 'blocking') then v_blocked := true; end if;
  if not v_blocked and v_leave_amount is not null and (v_eosb_amount is not null or v_eosb_status = 'not_applicable') then
    v_total := round(v_leave_amount + coalesce(v_eosb_amount, 0) + v_claims_payable - v_loans, 2);
  end if;

  return jsonb_build_object(
    'currency', v_currency,
    'years_of_service', round(v_years, 2),
    'leave', jsonb_build_object('status', v_leave_status, 'days', v_days, 'daily_rate', case when v_leave_blocked then null else v_rate end, 'rate_basis', v_rate_basis,
                                'amount', v_leave_amount, 'entitlement_through_exit', v_ent, 'credited_days', v_cred, 'difference_days', v_diff,
                                'earlier_period_days', (lv ->> 'earlier_period_days')::numeric,
                                'reviewer', val_leave ->> 'local_reviewer_name', 'rule_version', val_leave ->> 'rule_version'),
    'eosb', jsonb_build_object('status', v_eosb_status, 'amount', v_eosb_amount, 'reviewer', val_eosb ->> 'local_reviewer_name', 'rule_version', val_eosb ->> 'rule_version',
                               'policy_version_no', pol ->> 'version_no'),
    'claims', jsonb_build_object('payable_amount', case when comp is null then null else v_claims_payable end,
                                 'approved_not_on_run', g_payable, 'included_not_sent', g_included, 'sent', g_sent, 'unresolved', g_unresolved),
    'loans', jsonb_build_object('deduction_amount', case when comp is null then null else v_loans end, 'other_currency', v_loans_other),
    'unresolved', v_items,
    'can_be_final', not v_blocked,
    'total', v_total,
    'payment_status', 'not tracked in OS');
end;
$$;
revoke all on function public.fss_evaluate(jsonb) from public, anon, authenticated;

create or replace function public.fss_version_json(s public.final_settlement_statements)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', s.id, 'version_no', s.version_no, 'status', s.status, 'period_start', s.period_start, 'period_end', s.period_end,
    'inputs', s.inputs, 'figures', s.figures, 'unresolved', s.unresolved, 'inputs_fingerprint', s.inputs_fingerprint, 'currency', s.currency, 'total_amount', s.total_amount,
    'prepared_by', s.prepared_by, 'prepared_by_name', public.fss_person(s.prepared_by), 'prepared_at', s.prepared_at, 'hr_note', s.hr_note,
    'finance_checked_by', s.finance_checked_by, 'finance_checked_by_name', public.fss_person(s.finance_checked_by), 'finance_checked_at', s.finance_checked_at, 'finance_note', s.finance_note,
    'approved_by', s.approved_by, 'approved_by_name', public.fss_person(s.approved_by), 'approved_at', s.approved_at,
    'reopened_by', s.reopened_by, 'reopened_by_name', public.fss_person(s.reopened_by), 'reopened_at', s.reopened_at, 'reopen_reason', s.reopen_reason);
$$;
revoke all on function public.fss_version_json(public.final_settlement_statements) from public, anon, authenticated;

-- 4. RPCs ---------------------------------------------------------------------------------------------------------------------------------------------------------
-- Read. HR Admin, Finance, CEO / CTO of the employee's own company; never the person concerned.
create or replace function public.final_settlement_view(p_employee_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.fss_viewer(p_employee_id);
  v_inputs jsonb;
  v_fp text;
  v_versions jsonb;
  v_latest public.final_settlement_statements%rowtype;
  v_out_of_date boolean := false;
begin
  if v_viewer is null then
    raise exception 'This settlement statement was not found, or you are not permitted to open it.' using errcode = '42501';
  end if;
  if (v_viewer ->> 'is_subject')::boolean then
    raise exception 'You cannot open your own settlement statement.' using errcode = '42501';
  end if;
  v_inputs := public.fss_collect(p_employee_id);
  v_fp := public.fss_fingerprint(v_inputs);
  select * into v_latest from public.final_settlement_statements s where s.employee_id = p_employee_id order by s.version_no desc limit 1;
  select coalesce(jsonb_agg(public.fss_version_json(s) order by s.version_no desc), '[]'::jsonb) into v_versions from public.final_settlement_statements s where s.employee_id = p_employee_id;
  v_out_of_date := v_latest.id is not null and v_latest.status <> 'reopened' and v_latest.inputs_fingerprint <> v_fp;
  return jsonb_build_object(
    'viewer', v_viewer || jsonb_build_object('user_id', auth.uid()),
    'live', jsonb_build_object('inputs', v_inputs, 'figures', public.fss_evaluate(v_inputs), 'fingerprint', v_fp),
    'versions', v_versions,
    'latest_out_of_date', v_out_of_date,
    'latest_changed', case when v_out_of_date then public.fss_changed_keys(v_latest.inputs, v_inputs) else '[]'::jsonb end);
end;
$$;
revoke all on function public.final_settlement_view(uuid) from public, anon;
grant execute on function public.final_settlement_view(uuid) to authenticated;

-- HR Admin confirms dates and balances and saves a version. p_expected_fingerprint is the fingerprint the person was looking at: a change since then is refused (40001).
create or replace function public.final_settlement_save(p_employee_id uuid, p_expected_fingerprint text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.fss_viewer(p_employee_id);
  e public.employees%rowtype;
  v_inputs jsonb;
  v_figures jsonb;
  v_fp text;
  v_latest public.final_settlement_statements%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_new public.final_settlement_statements%rowtype;
begin
  if v_viewer is null or not (v_viewer ->> 'is_hr')::boolean then
    raise exception 'This settlement statement was not found, or you are not permitted to prepare it. HR Admin of the person''s company prepares it.' using errcode = '42501';
  end if;
  if (v_viewer ->> 'is_subject')::boolean then
    raise exception 'You cannot prepare your own settlement statement.' using errcode = '42501';
  end if;
  if v_note is not null and length(v_note) > 2000 then raise exception 'The note is too long (2000 characters at most).'; end if;

  perform pg_advisory_xact_lock(hashtext('final_settlement:' || p_employee_id::text));
  select * into e from public.employees where id = p_employee_id;
  if e.employment_status <> 'terminated' or e.termination_date is null then
    raise exception 'A settlement statement can be saved only after employment has ended and the last employment date is recorded.';
  end if;

  v_inputs := public.fss_collect(p_employee_id);
  v_fp := public.fss_fingerprint(v_inputs);
  select * into v_latest from public.final_settlement_statements s where s.employee_id = p_employee_id order by s.version_no desc limit 1;

  -- A repeat of the same save by the same person returns the version already saved (retry-safe).
  if v_latest.id is not null and v_latest.status = 'hr_confirmed' and v_latest.inputs_fingerprint = v_fp and v_latest.prepared_by = auth.uid() then
    return public.fss_version_json(v_latest) || jsonb_build_object('replayed', true);
  end if;
  if p_expected_fingerprint is distinct from v_fp then
    raise exception 'The figures changed while this page was open. Check them again, then save.' using errcode = '40001';
  end if;
  if v_latest.id is not null and v_latest.status <> 'reopened' and v_latest.inputs_fingerprint = v_fp then
    raise exception 'Version % already covers these figures. Reopen it with a reason before saving another.', v_latest.version_no;
  end if;

  v_figures := public.fss_evaluate(v_inputs);
  if v_note is null and exists (select 1 from jsonb_array_elements(v_figures -> 'unresolved') i where i ->> 'kind' = 'hr') then
    raise exception 'Say how you reconciled the items marked for HR before saving.';
  end if;

  if v_latest.id is not null and v_latest.status <> 'reopened' then
    update public.final_settlement_statements
       set status = 'reopened', reopened_by = auth.uid(), reopened_at = now(),
           reopen_reason = 'Inputs changed since this version was saved: ' || coalesce((select string_agg(k, ', ') from jsonb_array_elements_text(public.fss_changed_keys(v_latest.inputs, v_inputs)) k), 'unknown')
     where id = v_latest.id;
  end if;

  insert into public.final_settlement_statements (employee_id, company_id, country_code, version_no, period_start, period_end, status, inputs, figures, unresolved,
                                                  inputs_fingerprint, currency, total_amount, prepared_by, hr_note)
  values (e.id, e.company_id, e.country_code, coalesce(v_latest.version_no, 0) + 1, public.fss_period_start(e.id), e.termination_date, 'hr_confirmed', v_inputs,
          v_figures - 'unresolved', v_figures -> 'unresolved', v_fp, v_figures ->> 'currency', (v_figures ->> 'total')::numeric, auth.uid(), v_note)
  returning * into v_new;
  return public.fss_version_json(v_new) || jsonb_build_object('replayed', false);
end;
$$;
revoke all on function public.final_settlement_save(uuid, text, text) from public, anon;
grant execute on function public.final_settlement_save(uuid, text, text) to authenticated;

-- Shared opening checks for the three step functions: finds the version, checks the caller against the employee's company, takes the lock, re-reads.
create or replace function public.fss_open_step(p_statement_id uuid)
returns public.final_settlement_statements
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.final_settlement_statements%rowtype;
  v_viewer jsonb;
begin
  select * into s from public.final_settlement_statements where id = p_statement_id;
  v_viewer := case when s.id is null then null else public.fss_viewer(s.employee_id) end;
  if v_viewer is null then
    raise exception 'This settlement statement was not found, or you are not permitted to act on it.' using errcode = '42501';
  end if;
  if (v_viewer ->> 'is_subject')::boolean then
    raise exception 'You cannot act on your own settlement statement.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('final_settlement:' || s.employee_id::text));
  select * into s from public.final_settlement_statements where id = p_statement_id;
  return s;
end;
$$;
revoke all on function public.fss_open_step(uuid) from public, anon, authenticated;

create or replace function public.final_settlement_finance_check(p_statement_id uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.final_settlement_statements%rowtype := public.fss_open_step(p_statement_id);
  v_viewer jsonb := public.fss_viewer(s.employee_id);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not (v_viewer ->> 'is_finance')::boolean then
    raise exception 'Only Finance of the person''s company records the Finance check.' using errcode = '42501';
  end if;
  if s.status = 'finance_checked' and s.finance_checked_by = auth.uid() then
    return public.fss_version_json(s) || jsonb_build_object('replayed', true);
  end if;
  if s.status <> 'hr_confirmed' then
    raise exception 'Version % is not waiting for the Finance check (status: %).', s.version_no, replace(s.status, '_', ' ');
  end if;
  if s.prepared_by = auth.uid() then
    raise exception 'The Finance check must be done by a different person from the one who prepared this version.' using errcode = '42501';
  end if;
  if s.inputs_fingerprint <> public.fss_fingerprint(public.fss_collect(s.employee_id)) then
    raise exception 'The inputs changed after this version was saved. HR must save a new version before Finance checks it.' using errcode = '40001';
  end if;
  if v_note is not null and length(v_note) > 2000 then raise exception 'The note is too long (2000 characters at most).'; end if;
  if v_note is null and exists (select 1 from jsonb_array_elements(s.unresolved) i where i ->> 'kind' = 'finance') then
    raise exception 'Say how you checked the items marked for Finance before recording the check.';
  end if;
  update public.final_settlement_statements set status = 'finance_checked', finance_checked_by = auth.uid(), finance_checked_at = now(), finance_note = v_note
   where id = s.id returning * into s;
  return public.fss_version_json(s) || jsonb_build_object('replayed', false);
end;
$$;
revoke all on function public.final_settlement_finance_check(uuid, text) from public, anon;
grant execute on function public.final_settlement_finance_check(uuid, text) to authenticated;

-- Approval records the reviewed figures as a LIABILITY. It says nothing about payment and marks nothing as paid.
create or replace function public.final_settlement_approve(p_statement_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.final_settlement_statements%rowtype := public.fss_open_step(p_statement_id);
  v_viewer jsonb := public.fss_viewer(s.employee_id);
begin
  if not (v_viewer ->> 'is_executive')::boolean then
    raise exception 'Only a CEO or CTO of the person''s company approves a settlement statement.' using errcode = '42501';
  end if;
  if s.status = 'approved' and s.approved_by = auth.uid() then
    return public.fss_version_json(s) || jsonb_build_object('replayed', true);
  end if;
  if s.status <> 'finance_checked' then
    raise exception 'Version % is not waiting for approval (status: %).', s.version_no, replace(s.status, '_', ' ');
  end if;
  if s.prepared_by = auth.uid() or s.finance_checked_by = auth.uid() then
    raise exception 'Approval must come from a different person from the HR preparer and the Finance checker.' using errcode = '42501';
  end if;
  if s.inputs_fingerprint <> public.fss_fingerprint(public.fss_collect(s.employee_id)) then
    raise exception 'The inputs changed after this version was reviewed. HR must save a new version and Finance must check it again.' using errcode = '40001';
  end if;
  if exists (select 1 from jsonb_array_elements(s.unresolved) i where i ->> 'kind' = 'blocking') or s.total_amount is null then
    raise exception 'This version cannot be approved as final: an amount is withheld or unresolved. Resolve the items listed on the statement first.';
  end if;
  update public.final_settlement_statements set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = s.id returning * into s;
  return public.fss_version_json(s) || jsonb_build_object('replayed', false);
end;
$$;
revoke all on function public.final_settlement_approve(uuid) from public, anon;
grant execute on function public.final_settlement_approve(uuid) to authenticated;

create or replace function public.final_settlement_reopen(p_statement_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.final_settlement_statements%rowtype := public.fss_open_step(p_statement_id);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if s.status = 'reopened' then
    return public.fss_version_json(s) || jsonb_build_object('replayed', true);
  end if;
  if v_reason is null then raise exception 'Give the reason for reopening review.'; end if;
  if length(v_reason) > 2000 then raise exception 'The reason is too long (2000 characters at most).'; end if;
  if exists (select 1 from public.final_settlement_statements n where n.employee_id = s.employee_id and n.version_no > s.version_no) then
    raise exception 'Only the latest version can be reopened.';
  end if;
  update public.final_settlement_statements set status = 'reopened', reopened_by = auth.uid(), reopened_at = now(), reopen_reason = v_reason where id = s.id returning * into s;
  return public.fss_version_json(s) || jsonb_build_object('replayed', false);
end;
$$;
revoke all on function public.final_settlement_reopen(uuid, text) from public, anon;
grant execute on function public.final_settlement_reopen(uuid, text) to authenticated;

-- HR Admin (the HR owner) of the company records the validated method, naming the local payroll reviewer. A new record replaces the current one, which is kept as withdrawn.
create or replace function public.settlement_method_validation_record(
  p_company_id uuid, p_country_code text, p_component text, p_applies boolean, p_rule_version text, p_regime text, p_pay_basis text, p_daily_rate_divisor numeric,
  p_effective_from date, p_worked_example_ref text, p_local_reviewer_name text, p_validated_on date)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_policy uuid;
  v_old public.settlement_method_validations%rowtype;
  v_new public.settlement_method_validations%rowtype;
begin
  if auth.uid() is null or not public.pay_session_active() or p_company_id is null or p_country_code is null
     or not public.has_role('hr_admin', p_company_id, p_country_code) then
    raise exception 'Only HR Admin of this company records a validated settlement method.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.companies c where c.id = p_company_id) or not exists (select 1 from public.countries c where c.code = p_country_code) then
    raise exception 'Only HR Admin of this company records a validated settlement method.' using errcode = '42501';
  end if;
  if p_component is null or p_component not in ('exit_leave', 'end_of_service_benefit') then raise exception 'Choose exit leave or end-of-service benefit.'; end if;
  if p_applies is null then raise exception 'Say whether this component applies.'; end if;
  if p_component = 'exit_leave' and not p_applies then raise exception 'Exit leave always applies: record the validated method.'; end if;
  if nullif(btrim(coalesce(p_rule_version, '')), '') is null or nullif(btrim(coalesce(p_regime, '')), '') is null or nullif(btrim(coalesce(p_pay_basis, '')), '') is null
     or nullif(btrim(coalesce(p_worked_example_ref, '')), '') is null or nullif(btrim(coalesce(p_local_reviewer_name, '')), '') is null
     or p_effective_from is null or p_validated_on is null then
    raise exception 'Fill in the rule version, regime, pay basis, effective date, worked example reference, the local payroll reviewer and the date of validation.';
  end if;
  if p_validated_on > current_date then raise exception 'The validation date cannot be in the future.'; end if;
  if p_daily_rate_divisor is not null and p_daily_rate_divisor <= 0 then raise exception 'The divisor must be more than zero.'; end if;
  if p_applies and p_daily_rate_divisor is null and (p_component = 'end_of_service_benefit' or p_country_code not in ('SA', 'PL')) then
    raise exception 'Record the divisor the reviewer confirmed for turning monthly basic pay into a daily rate.';
  end if;
  if p_component = 'end_of_service_benefit' and p_applies then
    select pv.id into v_policy from public.policy_versions pv
     where pv.country_code = p_country_code and pv.policy_type = 'end_of_service_benefit' and pv.status = 'active'
       and pv.effective_from <= current_date and (pv.effective_to is null or pv.effective_to >= current_date)
     order by pv.version_no desc limit 1;
    if v_policy is null then
      raise exception 'There is no active end-of-service policy for this country to validate. Activate the reviewed policy first, or record that the benefit does not apply.';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('settlement_method:' || p_company_id::text || ':' || p_country_code || ':' || p_component));
  select * into v_old from public.settlement_method_validations v where v.company_id = p_company_id and v.country_code = p_country_code and v.component = p_component and v.status = 'current';
  -- A repeat of the same record by the same person changes nothing (retry-safe).
  if v_old.id is not null and v_old.recorded_by = auth.uid() and v_old.applies = p_applies and v_old.policy_version_id is not distinct from v_policy
     and v_old.rule_version = btrim(p_rule_version) and v_old.regime = btrim(p_regime) and v_old.pay_basis = btrim(p_pay_basis)
     and v_old.daily_rate_divisor is not distinct from p_daily_rate_divisor and v_old.effective_from = p_effective_from
     and v_old.worked_example_ref = btrim(p_worked_example_ref) and v_old.local_reviewer_name = btrim(p_local_reviewer_name) and v_old.validated_on = p_validated_on then
    return to_jsonb(v_old) || jsonb_build_object('replayed', true);
  end if;
  if v_old.id is not null then
    update public.settlement_method_validations set status = 'withdrawn', withdrawn_by = auth.uid(), withdrawn_at = now(), withdraw_reason = 'Replaced by a newer record' where id = v_old.id;
  end if;
  insert into public.settlement_method_validations (company_id, country_code, component, applies, policy_version_id, rule_version, regime, pay_basis, daily_rate_divisor,
                                                    effective_from, worked_example_ref, local_reviewer_name, validated_on, recorded_by)
  values (p_company_id, p_country_code, p_component, p_applies, v_policy, btrim(p_rule_version), btrim(p_regime), btrim(p_pay_basis), p_daily_rate_divisor,
          p_effective_from, btrim(p_worked_example_ref), btrim(p_local_reviewer_name), p_validated_on, auth.uid())
  returning * into v_new;
  return to_jsonb(v_new) || jsonb_build_object('replayed', false);
end;
$$;
revoke all on function public.settlement_method_validation_record(uuid, text, text, boolean, text, text, text, numeric, date, text, text, date) from public, anon;
grant execute on function public.settlement_method_validation_record(uuid, text, text, boolean, text, text, text, numeric, date, text, text, date) to authenticated;

create or replace function public.settlement_method_validation_withdraw(p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.settlement_method_validations%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v from public.settlement_method_validations where id = p_id;
  if auth.uid() is null or not public.pay_session_active() or v.id is null or not public.has_role('hr_admin', v.company_id, v.country_code) then
    raise exception 'This record was not found, or you are not permitted to withdraw it.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('settlement_method:' || v.company_id::text || ':' || v.country_code || ':' || v.component));
  select * into v from public.settlement_method_validations where id = p_id;
  if v.status = 'withdrawn' then return to_jsonb(v) || jsonb_build_object('replayed', true); end if;
  if v_reason is null then raise exception 'Give the reason for withdrawing this validation.'; end if;
  update public.settlement_method_validations set status = 'withdrawn', withdrawn_by = auth.uid(), withdrawn_at = now(), withdraw_reason = left(v_reason, 2000) where id = v.id returning * into v;
  return to_jsonb(v) || jsonb_build_object('replayed', false);
end;
$$;
revoke all on function public.settlement_method_validation_withdraw(uuid, text) from public, anon;
grant execute on function public.settlement_method_validation_withdraw(uuid, text) to authenticated;

-- =====================================================================================================================
-- PART B
-- =====================================================================================================================
-- HR Batch 1, row 96, PART B (payroll runs, reconciliation file, claims position). Self-contained: it does not depend on part A (final settlement).
--
-- WHAT IT DOES
--   B1. payroll_run_inclusions: one row per employee of the run's company each time a draft's lines are generated: included, excluded or
--       "needs Finance review", with the reason codes and the basis (dates, pay in force, earlier pay). Written only by the functions below.
--   B2. generate_payroll_export_lines(): complete successor of the definition in 20270122000500 (the latest one). KEPT word for word: the
--       leave-encashment hold (an automatic encashment line is never deleted, is returned again, days stay days), the claim and encashment
--       source queries, the not-exists tests and the unique-index conflict rule, the delete of earlier automatic lines, the caller's own row
--       policies (it is still SECURITY INVOKER). CHANGED: salary and "other" allowance lines come from the pay version in force for the
--       RUN'S PERIOD (payroll_run_inclusions), not from the pay current on the day of generation, and only for employees whose case needs no
--       undefined rule; an automatic basic-salary / other-allowance line is not added again where Finance already holds a manual line of
--       that kind for the person on the run (no second payable amount).
--   B3. No proration is computed anywhere. A joiner, a leaver, a mid-period pay change, On leave or Suspended status, a zero basic pay and a
--       pay history that is out of order get NO automatic salary line: the case is flagged, and the run cannot be submitted until Finance
--       records a decision for each one (payroll_record_review_decision: an amount as a manual line, or no salary line, with a reason and the
--       real actor).
--   B4. payroll_export_lines: a signed-in person cannot add, change or remove a manual line for THEMSELVES; a manual line needs a reason; the
--       recorded actor is always the signed-in person, never a value sent by the caller.
--   B5. payroll_run_exports + payroll_reconciliation_export(): the versioned reconciliation data of an APPROVED (or sent) run, for the roles
--       that can read the run's lines today (Finance, HR Admin, CEO, CTO of the run's company; policy payroll_lines_select, 20261018000000).
--       Each call records a new version with who took it. It is a reconciliation file, not a bank file, and it does not prove payment.
--   B6. claim_payroll_positions(): where each reimbursement claim stands on payroll (not on a run / on a run not yet sent / on a sent run),
--       for the claimant and for the roles that can already read the claim. No payment state is added.
--   B7. FOUND-05, touched path only: generate_payroll_export_lines is no longer executable by anon.
--   ROUND 2 (QA round 2, sections 2 and 3):
--   B1b. The rule that decides each person's case is in one function (payroll_run_inclusion_facts). payroll_run_changed_cases compares
--        what the last check stored with what the records say now, and the status guard (B3) uses it: a draft whose records changed
--        since its lines were last checked is not submitted until it is re-checked and every changed case is decided again; a run that
--        is with an approver is not approved while a change that affects its period stands (the approver rejects it). Decisions of cases
--        that did not change are kept. New review reasons, none with a calculated amount: an exit or a pay change that is recorded and
--        not yet in force for the period, and a hand-entered pay line that is older than a change of the pay record. The re-check acts
--        on a draft only, whoever calls it, and removes an automatic pay line that no longer agrees with the stored facts.
--        decide_leave_approval, approval_decide_internal, submit_payroll_run and the R0A authoriser checks are not replaced or edited.
--   B8.  Privileges of every function and table of BOTH parts, stated once at the end of the file and set whatever the project's
--        defaults are (a new function is otherwise executable by anon, authenticated and service_role; a new table carries every
--        privilege for them).
--
-- DEPENDS ON: every migration up to 20270126000200 (payroll tables 20260929000000 / 20261022000000, pay_session_active 20270120000100,
--   the encashment hold 20270122000500, the status guard 20270125000200, employee_career_events' applied_at / dismissed_at
--   20270115000100). Nothing of Session B. No existing row is changed. Reads employment_exits (row 93, 20270126000500) where it exists
--   and works without it.
-- VERIFY: supabase/manual-sql/hrb1_r96b_20_verify_readonly.sql (preflight: hrb1_r96b_00_preflight_readonly.sql).
-- FORWARD RECOVERY: supabase/manual-sql/hrb1_r96b_90_forward_recovery.sql. It moves forward only: it removes the two new triggers (so
--   the open-case and changed-records blocks stop) and withdraws the review decision and the reconciliation export from signed-in
--   people; it keeps every table and row, and it does not put an older body of generate_payroll_export_lines back.
-- Idempotent: safe to run twice. Trusted contexts (no signed-in person: migrations, owner SQL) are not restricted, as with the existing guards.

-- ------------------------------------------------------------------------------------------------------------------ B1. inclusion record
create table if not exists public.payroll_run_inclusions (
  run_id            uuid not null references public.payroll_export_runs(id) on delete cascade,
  employee_id       uuid not null,                 -- no foreign key on purpose: the reason stays with the run if the record is later removed
  employee_number   text,
  employee_name     text,
  outcome           text not null check (outcome in ('included', 'excluded', 'needs_review')),
  reason_codes      text[] not null default '{}',
  notes             text[] not null default '{}',
  basis             jsonb not null default '{}'::jsonb,
  compensation_id   uuid references public.compensation_details(id) on delete set null,
  salary_amount     numeric(14,2),
  allowance_other   numeric(14,2),
  currency          text,
  computed_at       timestamptz not null default now(),
  computed_by       uuid,
  decision          text check (decision in ('pay_amount', 'no_salary_line')),
  decision_amount   numeric(14,2),
  decision_reason   text,
  decision_line_id  uuid references public.payroll_export_lines(id) on delete set null,
  decided_by        uuid,
  decided_at        timestamptz,
  decision_history  jsonb not null default '[]'::jsonb,
  period_facts      jsonb not null default '{}'::jsonb,   -- ROUND 2: the facts that decide THIS PERIOD'S amounts, as they stood at the last check (see B1b)
  primary key (run_id, employee_id)
);
alter table public.payroll_run_inclusions enable row level security;
-- ROUND 2: read only for signed-in people. A project that grants every privilege on a new table by default would otherwise leave INSERT,
-- UPDATE, DELETE and TRUNCATE to row security alone (TRUNCATE is not covered by row security at all). The full list is in block B8.
revoke all on public.payroll_run_inclusions from public, anon, authenticated;
grant select on public.payroll_run_inclusions to authenticated;

-- Read: exactly the roles that read the run's lines (payroll_lines_select), and only in an active session. No write policy exists: rows are
-- written by the definer functions below.
drop policy if exists payroll_run_inclusions_select on public.payroll_run_inclusions;
create policy payroll_run_inclusions_select on public.payroll_run_inclusions for select
  using (public.pay_session_active() and exists (
    select 1 from public.payroll_export_runs r
    where r.id = run_id and (has_role('hr_admin', r.company_id) or has_role('finance', r.company_id) or has_role('ceo', r.company_id) or has_role('cto', r.company_id))
  ));

-- PAYROLL CORRECTION (Q25, PEOPLE-08/10). Three columns on the run, all empty for every existing run (no row is changed):
--   lines_checked_at / lines_checked_by   when the lines of this run were last successfully checked ("Re-check for new lines" or the first
--                                         generation), and by whom. Written only by payroll_refresh_run_inclusions. Empty = never checked.
--   replaces_run_id                       the REJECTED run of the same company and period that this run replaces (block B9).
alter table public.payroll_export_runs add column if not exists lines_checked_at timestamptz;
alter table public.payroll_export_runs add column if not exists lines_checked_by uuid;
alter table public.payroll_export_runs add column if not exists replaces_run_id uuid references public.payroll_export_runs(id) on delete restrict;

-- The check is complete when it was recorded AND every person it gave an automatic case has the salary line (and the allowance line, where
-- the pay record has one) that the case calls for: the generator's own line, or a line Finance entered by hand in its place. A generation
-- that failed, never ran, or stopped between the check and the lines therefore never counts. Raises; returns nothing. Owner only.
create or replace function public.payroll_run_assert_checked(p_run_id uuid)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_checked timestamptz;
  v_missing integer;
begin
  select r.lines_checked_at into v_checked from public.payroll_export_runs r where r.id = p_run_id;
  if v_checked is null then
    raise exception 'This payroll run cannot be submitted yet: its lines have not been checked successfully (the run was prepared before checks were recorded, or generating its lines did not finish). Use "Re-check for new lines" while it is a draft, decide any case it lists, then submit. Nothing was changed.' using errcode = '23514';
  end if;
  select count(*)::int into v_missing from public.payroll_run_inclusions i
   where i.run_id = p_run_id and i.outcome = 'included'
     and (not exists (select 1 from public.payroll_export_lines l where l.run_id = p_run_id and l.employee_id = i.employee_id and l.component_code = 'basic_salary'
                        and (l.is_manual or (l.source_reference_id is null and l.amount = i.salary_amount and l.currency = i.currency)))
          or (coalesce(i.allowance_other, 0) > 0
              and not exists (select 1 from public.payroll_export_lines l where l.run_id = p_run_id and l.employee_id = i.employee_id and l.component_code = 'other_allowance'
                                and (l.is_manual or (l.source_reference_id is null and l.amount = i.allowance_other and l.currency = i.currency)))));
  if v_missing > 0 then
    raise exception 'This payroll run cannot be submitted yet: generating its lines did not finish, so % no salary or allowance line that the last check calls for. Use "Re-check for new lines", then submit. Nothing was changed.',
      case when v_missing = 1 then '1 person has' else v_missing || ' people have' end using errcode = '23514';
  end if;
end;
$$;
revoke all on function public.payroll_run_assert_checked(uuid) from public, anon, authenticated;

-- A review case is open until Finance has decided it: an amount (whose manual line still exists) or no salary line.
create or replace function public.payroll_run_open_review_count(p_run_id uuid)
returns integer language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from public.payroll_run_inclusions i
  where i.run_id = p_run_id and i.outcome = 'needs_review'
    and not (i.decided_at is not null and (i.decision = 'no_salary_line' or (i.decision = 'pay_amount' and i.decision_line_id is not null)));
$$;
revoke all on function public.payroll_run_open_review_count(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------------------------------------------------------ B1c. carried corrections
-- (late leave payroll corrections, 24 December 2026) A leave pay difference Finance verified for an EARLIER, sent and paid month
-- (leave_payroll_adjustments, 20270126000600) is put on a payroll run by the generator only, exactly as its source says. This block says,
-- in ONE place used by the generator, the re-check comparison and the guards, which corrections belong on a run and which carried lines no
-- longer agree with their source.
--   DUE on a draft run: the correction is open, its leave is finally approved, its original month is before the run's month, it is on no
--   other run, and this draft is the EARLIEST draft of the company after the original month (a later draft never takes it past an
--   earlier one). Only a draft has anything due: a run that has left draft is not changed, and the correction goes to the next draft.
create or replace function public.payroll_run_carried_due(p_run_id uuid)
returns setof public.leave_payroll_adjustments language plpgsql stable security definer set search_path = public, pg_temp as $$
begin   -- plpgsql on purpose: the body is not read when the file is installed, so a database without row 94 still gets this file's own message
  return query
  select a.*
    from public.payroll_export_runs r
    join public.leave_payroll_adjustments a on a.company_id = r.company_id
    join public.employees e on e.id = a.employee_id and e.company_id = r.company_id
    join public.leave_requests lr on lr.id = a.leave_request_id
   where r.id = p_run_id and r.status = 'draft' and a.status = 'open' and lr.status = 'approved' and lr.deleted_at is null
     and make_date(a.original_period_year, a.original_period_month, 1) < make_date(r.period_year, r.period_month, 1)
     and not exists (select 1 from public.payroll_export_lines pl where pl.source_reference_type = 'leave_pay_adjustment' and pl.source_reference_id = a.id and pl.run_id <> r.id)
     and not exists (select 1 from public.payroll_export_runs d
                      where d.company_id = r.company_id and d.status = 'draft' and d.id <> r.id
                        and make_date(d.period_year, d.period_month, 1) > make_date(a.original_period_year, a.original_period_month, 1)
                        and make_date(d.period_year, d.period_month, 1) < make_date(r.period_year, r.period_month, 1));
end;
$$;
revoke all on function public.payroll_run_carried_due(uuid) from public, anon, authenticated;

-- What is wrong with the carried corrections of a run NOW, one row per correction:
--   carried_correction_due       (a draft) a correction that belongs on this run is not on it: the run was generated before it became due;
--   carried_correction_changed   a carried line whose source was withdrawn, is no longer approved leave, or no longer says what the line says
--                                (employee, direction, amount, currency), or a carried line with no source at all.
create or replace function public.payroll_run_carried_issues(p_run_id uuid)
returns table (employee_id uuid, kind text, adjustment_id uuid)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return query
  select d.employee_id, 'carried_correction_due'::text, d.id
    from public.payroll_run_carried_due(p_run_id) d
   where not exists (select 1 from public.payroll_export_lines l where l.run_id = p_run_id and l.source_reference_type = 'leave_pay_adjustment' and l.source_reference_id = d.id)
  union all
  select l.employee_id, 'carried_correction_changed'::text, l.source_reference_id
    from public.payroll_export_lines l
    join public.payroll_export_runs r on r.id = l.run_id
    left join public.leave_payroll_adjustments a on a.id = l.source_reference_id
    left join public.leave_requests lr on lr.id = a.leave_request_id
   where l.run_id = p_run_id and l.source_reference_type = 'leave_pay_adjustment'
     and (a.id is null or a.status <> 'open' or lr.status is distinct from 'approved' or lr.deleted_at is not null or l.is_manual
          or a.employee_id <> l.employee_id or a.company_id <> r.company_id or a.currency <> l.currency
          or l.amount <> (case when a.direction = 'recover' then -a.amount else a.amount end)
          or l.component_code <> (case when a.direction = 'recover' then 'deduction' else 'other_allowance' end)
          or make_date(a.original_period_year, a.original_period_month, 1) >= make_date(r.period_year, r.period_month, 1));
end;
$$;
revoke all on function public.payroll_run_carried_issues(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------------------------------------------------------ B1b. facts and changes
-- ROUND 2 (QA round 2, section 2, R0E Q24/Q25/Q27). The candidate stored each person's case when the lines were generated and never looked
-- again: a person who left, or a pay change that took effect in the period, AFTER the draft was generated went to approval and into the
-- reconciliation file at the amount of the day of generation. The rule is now worked out in ONE place (payroll_run_inclusion_facts) and used
-- twice: by the re-check, which stores it, and by payroll_run_changed_cases, which compares what is stored with what the records say now.

-- What the records say NOW for every employee of the run's company: a line, an exclusion or a review case, with the reasons and the basis.
-- Reads only; stores nothing. The rows have the shape of payroll_run_inclusions (run-level and decision columns are left empty).
-- The rules of the candidate are kept word for word. ADDED in round 2, each one a review case with NO amount worked out:
--   exit_scheduled_during_period / exit_scheduled_before_period   an exit is recorded for a last day inside or before the period and has not
--        taken effect yet (employment_exits, row 93; skipped where that table does not exist, so part B still installs without row 93);
--   pay_change_scheduled_not_applied   a pay change dated on or before the period end is recorded and not in force yet
--        (employee_career_events, 20270115000100: applied_at and dismissed_at both empty);
--   hand_entered_pay_before_pay_change   the person had an automatic case, Finance entered or changed their basic-salary or other-allowance
--        line by hand, and the pay record for the period changed afterwards. The hand-entered figure is not removed and not trusted: Finance
--        decides again. The reason stays while a hand-entered line of that kind is on the run.
-- period_facts holds only the facts that decide this period's amounts (dates of joining and leaving up to the period end, the pay records
-- for the period, a removed record, a scheduled exit or pay change up to the period end). A status of On leave or Suspended and an exit
-- dated after the period are NOT in it: they are today's facts, not the period's.
create or replace function public.payroll_run_inclusion_facts(p_run_id uuid)
returns setof public.payroll_run_inclusions language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_run payroll_export_runs%rowtype;
  v_start date;
  v_end date;
  e record;
  c_end compensation_details%rowtype;
  c_start compensation_details%rowtype;
  c_cur compensation_details%rowtype;
  v_reasons text[];
  v_notes text[];
  v_outcome text;
  v_basis jsonb;
  v_other numeric;
  v_old payroll_run_inclusions%rowtype;
  v_row payroll_run_inclusions%rowtype;
  v_exits boolean := to_regclass('public.employment_exits') is not null;
  v_exit_day date;
  v_change_day date;
  v_hand boolean;
  v_pay jsonb;
  v_pay_start jsonb;
  v_excl constant text[] := array['record_removed', 'left_before_period', 'not_yet_joined', 'no_pay_record', 'no_pay_record_for_period'];
begin
  select * into v_run from payroll_export_runs where id = p_run_id;
  if not found then
    return;
  end if;
  v_start := make_date(v_run.period_year, v_run.period_month, 1);
  v_end := (v_start + interval '1 month - 1 day')::date;

  for e in select * from employees where company_id = v_run.company_id order by id loop
    v_reasons := '{}'; v_notes := '{}'; c_end := null; c_start := null; c_cur := null; v_other := null; v_exit_day := null; v_change_day := null; v_hand := false; v_old := null;
    select * into c_end from compensation_details where employee_id = e.id and effective_from <= v_end order by effective_from desc, created_at desc limit 1;
    select * into c_start from compensation_details where employee_id = e.id and effective_from <= v_start order by effective_from desc, created_at desc limit 1;
    select * into c_cur from compensation_details where employee_id = e.id and is_current order by effective_from desc, created_at desc limit 1;

    -- Exclusions: facts that mean no salary line belongs on this run at all.
    if e.deleted_at is not null then v_reasons := array_append(v_reasons, 'record_removed'); end if;
    if e.employment_status = 'terminated' and e.termination_date is not null and e.termination_date < v_start then v_reasons := array_append(v_reasons, 'left_before_period'); end if;
    if e.hire_date > v_end then v_reasons := array_append(v_reasons, 'not_yet_joined'); end if;
    if not exists (select 1 from compensation_details where employee_id = e.id) then
      v_reasons := array_append(v_reasons, 'no_pay_record');
    elsif c_end.id is null then
      v_reasons := array_append(v_reasons, 'no_pay_record_for_period');
    end if;

    -- Review cases: an amount would need a rule that is not defined (proration, pay while On leave or Suspended, ...). Nothing is computed.
    if e.hire_date > v_start and e.hire_date <= v_end then v_reasons := array_append(v_reasons, 'joined_during_period'); end if;
    if e.employment_status = 'terminated' then
      if e.termination_date is null then v_reasons := array_append(v_reasons, 'termination_date_missing');
      elsif e.termination_date between v_start and v_end then v_reasons := array_append(v_reasons, 'left_during_period');
      elsif e.termination_date > v_end then v_reasons := array_append(v_reasons, 'left_after_period');
      end if;
    elsif e.employment_status = 'on_leave' then v_reasons := array_append(v_reasons, 'on_leave');
    elsif e.employment_status = 'suspended' then v_reasons := array_append(v_reasons, 'suspended');
    end if;
    -- ROUND 2: an exit recorded for a last day up to the period end that has not taken effect yet (the person still reads as employed).
    if v_exits and e.employment_status <> 'terminated' then
      execute 'select min(x.last_day) from public.employment_exits x where x.employee_id = $1 and x.status = ''scheduled'' and x.closed_by_rehire_at is null and x.last_day <= $2'
        into v_exit_day using e.id, v_end;
      if v_exit_day is not null then
        v_reasons := array_append(v_reasons, case when v_exit_day < v_start then 'exit_scheduled_before_period' else 'exit_scheduled_during_period' end);
      end if;
    end if;
    if c_end.id is not null then
      if c_start.id is distinct from c_end.id then v_reasons := array_append(v_reasons, 'pay_changed_during_period'); end if;
      if c_cur.id is not null and c_cur.effective_from <= v_end and c_cur.id <> c_end.id then v_reasons := array_append(v_reasons, 'pay_history_unclear'); end if;
      if c_end.base_salary is null or c_end.base_salary <= 0 then v_reasons := array_append(v_reasons, 'basic_pay_not_positive'); end if;
      if c_end.allowances->>'other' is not null then v_other := (c_end.allowances->>'other')::numeric; end if;
    end if;
    -- ROUND 2: a pay change dated up to the period end that is recorded and not in force yet (scheduled, or held for HR review).
    select min(c.effective_date) into v_change_day from employee_career_events c
     where c.employee_id = e.id and c.new_base_salary is not null and c.applied_at is null and c.dismissed_at is null and c.effective_date <= v_end;
    if v_change_day is not null then v_reasons := array_append(v_reasons, 'pay_change_scheduled_not_applied'); end if;
    if e.user_id is null then v_notes := array_append(v_notes, 'no_linked_account'); end if;

    -- ROUND 2: a hand-entered pay line that is older than a change of the pay record (only where nothing else makes this a review case).
    select * into v_old from payroll_run_inclusions i where i.run_id = p_run_id and i.employee_id = e.id;
    if cardinality(v_reasons) = 0 and v_old.run_id is not null
       and exists (select 1 from payroll_export_lines m where m.run_id = p_run_id and m.employee_id = e.id and m.is_manual and m.component_code in ('basic_salary', 'other_allowance'))
       and ('hand_entered_pay_before_pay_change' = any(v_old.reason_codes)
            or (v_old.outcome = 'included' and (v_old.salary_amount, v_old.allowance_other, v_old.currency) is distinct from (c_end.base_salary::numeric(14,2), v_other::numeric(14,2), c_end.currency))) then
      v_hand := true;
      v_reasons := array['hand_entered_pay_before_pay_change'];
    end if;

    v_outcome := case when v_reasons && v_excl then 'excluded' when cardinality(v_reasons) > 0 then 'needs_review' else 'included' end;
    if v_outcome = 'included' then v_reasons := array['in_force_whole_period']; end if;

    v_pay := case when c_end.id is null then null else jsonb_build_object('effective_from', c_end.effective_from, 'basic_salary', c_end.base_salary, 'other_allowance', v_other, 'currency', c_end.currency) end;
    v_pay_start := case when c_start.id is null or c_start.id is not distinct from c_end.id then null else
        jsonb_build_object('effective_from', c_start.effective_from, 'basic_salary', c_start.base_salary,
                           'other_allowance', case when c_start.allowances->>'other' is not null then (c_start.allowances->>'other')::numeric end, 'currency', c_start.currency) end;
    v_basis := jsonb_strip_nulls(jsonb_build_object(
      'period_start', v_start, 'period_end', v_end,
      'employment_status', e.employment_status, 'hire_date', e.hire_date, 'termination_date', e.termination_date,
      'pay', v_pay,
      'pay_at_period_start', v_pay_start,
      'current_pay_effective_from', case when 'pay_history_unclear' = any(v_reasons) then c_cur.effective_from end,
      'scheduled_last_day', v_exit_day,
      'scheduled_pay_change_from', v_change_day,
      'pay_when_entered_by_hand', case when v_hand then coalesce(v_old.basis->'pay_when_entered_by_hand',
        jsonb_build_object('basic_salary', v_old.salary_amount, 'other_allowance', v_old.allowance_other, 'currency', v_old.currency)) end));

    v_row := null;
    v_row.run_id := p_run_id;
    v_row.employee_id := e.id;
    v_row.employee_number := e.employee_number;
    v_row.employee_name := btrim(e.first_name || ' ' || e.last_name);
    v_row.outcome := v_outcome;
    v_row.reason_codes := v_reasons;
    v_row.notes := v_notes;
    v_row.basis := v_basis;
    v_row.compensation_id := c_end.id;
    v_row.salary_amount := c_end.base_salary;
    v_row.allowance_other := v_other;
    v_row.currency := c_end.currency;
    v_row.period_facts := jsonb_strip_nulls(jsonb_build_object(
      'record_removed', case when e.deleted_at is not null then true end,
      'hire_date', e.hire_date,
      'left_on', case when e.employment_status = 'terminated' and (e.termination_date is null or e.termination_date <= v_end) then coalesce(e.termination_date::text, 'date missing') end,
      'scheduled_last_day', v_exit_day,
      'scheduled_pay_change_from', v_change_day,
      'pay', v_pay,
      'pay_at_period_start', v_pay_start,
      'pay_history_unclear', case when 'pay_history_unclear' = any(v_reasons) then true end,
      'hand_entered_pay_before_pay_change', case when v_hand then true end));
    return next v_row;
  end loop;
  return;
end;
$$;
revoke all on function public.payroll_run_inclusion_facts(uuid) from public, anon, authenticated;

-- Who has changed since the run's lines were last checked. Internal (the guard and the two functions below use it). Reads only.
--   change_kind  facts_changed | not_on_the_last_check (a person the check did not know, who is not simply excluded) |
--                no_longer_with_this_company (a person the check gave a line or a review case who is not in the company now)
--   material     the change touches the facts that decide THIS PERIOD'S amounts (period_facts). A change of today's status alone is not material.
-- A run with no recorded reasons at all (prepared before this migration, or never generated) returns nothing: it is not judged by a check
-- it never had (the preflight counts such runs).
create or replace function public.payroll_run_changed_cases(p_run_id uuid)
returns table (employee_id uuid, employee_number text, employee_name text, change_kind text, material boolean,
               recorded_outcome text, recorded_reasons text[], current_outcome text, current_reasons text[])
language sql stable security definer set search_path = public, pg_temp as $$
  with stored as (
    select i.* from public.payroll_run_inclusions i where i.run_id = p_run_id
  ), facts as (
    select f.* from public.payroll_run_inclusion_facts(p_run_id) f where exists (select 1 from stored)
  )
  select coalesce(f.employee_id, s.employee_id), coalesce(f.employee_number, s.employee_number), coalesce(f.employee_name, s.employee_name),
         case when s.employee_id is null then 'not_on_the_last_check' when f.employee_id is null then 'no_longer_with_this_company' else 'facts_changed' end,
         case when s.employee_id is null or f.employee_id is null then true else s.period_facts is distinct from f.period_facts end,
         s.outcome, s.reason_codes, f.outcome, f.reason_codes
  from facts f full join stored s on s.employee_id = f.employee_id
  where (s.employee_id is null and f.outcome <> 'excluded')
     or (f.employee_id is null and s.outcome <> 'excluded')
     or (s.employee_id is not null and f.employee_id is not null
         and (s.outcome, s.reason_codes, s.basis, s.salary_amount, s.allowance_other, s.currency, s.period_facts)
             is distinct from (f.outcome, f.reason_codes, f.basis, f.salary_amount::numeric(14,2), f.allowance_other::numeric(14,2), f.currency, f.period_facts))
  union all
  -- (late leave payroll corrections) a carried leave pay correction that is due and missing, or that no longer agrees with its source.
  -- Always material: it is money for this run. Judged like the rest only for a run that has a recorded check.
  select c.employee_id, e.employee_number, btrim(e.first_name || ' ' || e.last_name), c.kind, true, null::text, null::text[], null::text, null::text[]
    from public.payroll_run_carried_issues(p_run_id) c join public.employees e on e.id = c.employee_id
   where exists (select 1 from stored)
  order by 3, 1, 4;
$$;
revoke all on function public.payroll_run_changed_cases(uuid) from public, anon, authenticated;

-- The same list for the screen: the roles that read the run's lines (payroll_lines_select), in an active session. Anyone else, another
-- company's run and a missing run all answer "Not allowed". Reads only.
create or replace function public.payroll_run_changes_since_check(p_run_id uuid)
returns table (employee_id uuid, employee_number text, employee_name text, change_kind text, material boolean,
               recorded_outcome text, recorded_reasons text[], current_outcome text, current_reasons text[])
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_company uuid;
begin
  select r.company_id into v_company from payroll_export_runs r where r.id = p_run_id;
  if auth.uid() is null or v_company is null or not public.pay_session_active()
     or not (public.has_role('finance'::app_role, v_company) or public.has_role('hr_admin'::app_role, v_company)
             or public.has_role('ceo'::app_role, v_company) or public.has_role('cto'::app_role, v_company)) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return query select * from public.payroll_run_changed_cases(p_run_id);
end;
$$;
revoke all on function public.payroll_run_changes_since_check(uuid) from public, anon;
grant execute on function public.payroll_run_changes_since_check(uuid) to authenticated;

-- The re-check ("Re-check for new lines"): stores what payroll_run_inclusion_facts says now, for every employee of the run's company.
-- Returns false and writes nothing when the caller is not an active HR Admin or Finance person of the run's company (generate then does
-- what it did before for such a caller: nothing). (Payroll roles, B10: HR prepares the run, so HR re-checks it; Finance still may.) A decision already recorded is kept while the case is unchanged; when the case changes, the decision
-- and its line are withdrawn (kept in decision_history) so that it is decided again on the new facts.
create or replace function public.payroll_refresh_run_inclusions(p_run_id uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run payroll_export_runs%rowtype;
  f payroll_run_inclusions%rowtype;
  v_old payroll_run_inclusions%rowtype;
begin
  select * into v_run from payroll_export_runs where id = p_run_id;
  if not found then
    return false;
  end if;
  if auth.uid() is not null then
    if not public.pay_session_active() or not (public.has_role('hr_admin'::app_role, v_run.company_id) or public.has_role('finance'::app_role, v_run.company_id)) then
      return false;
    end if;
  end if;
  select * into v_run from payroll_export_runs where id = p_run_id for update;   -- one re-check at a time per run; the status is read under the lock
  -- ROUND 2: only a draft is re-checked, WHOEVER asks. The candidate refused a signed-in person only, so a call with no signed-in person
  -- (the service role, which the generator is open to) could rewrite the recorded reasons of a run that is with an approver or locked.
  if v_run.status <> 'draft' then
    raise exception 'This payroll run is no longer a draft (status: %), so its lines cannot be re-checked. Reload the page to see where it stands.', replace(v_run.status::text, '_', ' ') using errcode = '23514';
  end if;

  -- An employee who has moved to another company since the last re-check no longer belongs to this run.
  delete from payroll_export_lines l using payroll_run_inclusions i
   where i.run_id = p_run_id and l.id = i.decision_line_id
     and not exists (select 1 from employees x where x.id = i.employee_id and x.company_id = v_run.company_id);
  delete from payroll_run_inclusions i
   where i.run_id = p_run_id and not exists (select 1 from employees x where x.id = i.employee_id and x.company_id = v_run.company_id);

  -- The facts are worked out for everyone BEFORE anything is stored (the whole result is read first), so each person is judged against
  -- what the last check recorded.
  for f in select * from public.payroll_run_inclusion_facts(p_run_id) loop
    select * into v_old from payroll_run_inclusions where run_id = p_run_id and employee_id = f.employee_id for update;
    if found then
      if v_old.decided_at is not null and (v_old.outcome <> f.outcome or v_old.reason_codes <> f.reason_codes or v_old.basis <> f.basis) then
        -- The facts changed after Finance decided: the decision no longer answers the case.
        if v_old.decision_line_id is not null then delete from payroll_export_lines where id = v_old.decision_line_id; end if;
        update payroll_run_inclusions
           set decision_history = decision_history || jsonb_build_object('decision', v_old.decision, 'amount', v_old.decision_amount, 'reason', v_old.decision_reason,
                 'decided_by', v_old.decided_by, 'decided_at', v_old.decided_at, 'withdrawn_at', now(), 'withdrawn_because', 'the case changed on a re-check'),
               decision = null, decision_amount = null, decision_reason = null, decision_line_id = null, decided_by = null, decided_at = null
         where run_id = p_run_id and employee_id = f.employee_id;
      end if;
      update payroll_run_inclusions
         set employee_number = f.employee_number, employee_name = f.employee_name, outcome = f.outcome, reason_codes = f.reason_codes, notes = f.notes,
             basis = f.basis, compensation_id = f.compensation_id, salary_amount = f.salary_amount, allowance_other = f.allowance_other, currency = f.currency,
             period_facts = f.period_facts, computed_at = now(), computed_by = auth.uid()
       where run_id = p_run_id and employee_id = f.employee_id;
    else
      insert into payroll_run_inclusions (run_id, employee_id, employee_number, employee_name, outcome, reason_codes, notes, basis, compensation_id, salary_amount, allowance_other, currency, period_facts, computed_by)
      values (p_run_id, f.employee_id, f.employee_number, f.employee_name, f.outcome, f.reason_codes, f.notes, f.basis, f.compensation_id, f.salary_amount, f.allowance_other, f.currency, f.period_facts, auth.uid());
    end if;
  end loop;

  -- ROUND 2: an automatic salary or allowance line that no longer agrees with the facts just stored is removed here, whoever asked for the
  -- re-check. (The generator removes and rewrites every automatic line straight after this; a re-check called on its own must not leave
  -- an out-of-date automatic amount behind either.) Hand-entered lines are never removed here.
  delete from payroll_export_lines l
   where l.run_id = p_run_id and not l.is_manual and l.source_reference_id is null and l.component_code in ('basic_salary', 'other_allowance')
     and not exists (select 1 from payroll_run_inclusions i
                      where i.run_id = p_run_id and i.employee_id = l.employee_id and i.outcome = 'included' and i.currency = l.currency
                        and ((l.component_code = 'basic_salary' and i.salary_amount = l.amount) or (l.component_code = 'other_allowance' and i.allowance_other = l.amount)));
  -- PAYROLL CORRECTION (Q25): the check ran to its end. Recorded here, by this function only (block B9 refuses a direct write of these
  -- columns by a signed-in person). A check that fails rolls back with everything above, so the stamp is never left by a failed one.
  update payroll_export_runs set lines_checked_at = now(), lines_checked_by = auth.uid() where id = p_run_id;
  return true;
end;
$$;
revoke all on function public.payroll_refresh_run_inclusions(uuid) from public, anon;
grant execute on function public.payroll_refresh_run_inclusions(uuid) to authenticated;

-- ------------------------------------------------------------------------------------------------------------------ B2. the generator
-- Successor of 20270122000500. Marked CHANGED where it differs; everything else is the installed text.
-- (Payroll roles, B10) Now SECURITY DEFINER. HR prepares the run but has NO row policy to write a payroll line (HR never enters a figure
-- by hand), so the automatic lines are written here, as the owner, for a caller the re-check has just accepted: an active HR Admin or
-- Finance person of the run's own company, on a DRAFT (payroll_refresh_run_inclusions refuses everything else and nothing is written).
-- Every read below is limited to the run's company by its own condition, as before; auth.uid() still names the person on each line.
-- ADDED: a pay difference Finance recorded for a leave in an EARLIER, already sent and paid month (leave_payroll_adjustments,
-- 20270126000600) is put on the run once, itemised with its original period, the leave and the reason. The unique index on a line's
-- source keeps it on one run only; a returned run releases it and the replacement picks it up once.
create or replace function generate_payroll_export_lines(p_run_id uuid)
returns setof payroll_export_lines
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company_id uuid;
  v_period_start date;
  v_period_end date;
begin
  select company_id, make_date(period_year, period_month, 1), (make_date(period_year, period_month, 1) + interval '1 month - 1 day')::date
  into v_company_id, v_period_start, v_period_end
  from payroll_export_runs where id = p_run_id;

  -- CHANGED: work out who gets a line for this PERIOD first. Not this company's active HR Admin or Finance (or no such run, or not a draft): nothing is written.
  if not public.payroll_refresh_run_inclusions(p_run_id) then
    return;
  end if;

  delete from payroll_export_lines where run_id = p_run_id and is_manual = false
    and component_code <> 'leave_encashment' and source_reference_type is distinct from 'leave_ledger';   -- unchanged: an automatic leave-encashment line stays until its source is resolved

  -- (late leave payroll corrections) ORDER with a withdrawal: the company's open corrections are locked before they are read, and a
  -- withdrawal locks its correction before it looks for the line. Whichever comes second sees what the first one did.
  perform 1 from leave_payroll_adjustments a where a.company_id = v_company_id and a.status = 'open' order by a.id for update;

  return query
  with ins_salary as (
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
    -- CHANGED: the pay in force for the run's period, for people whose case needs no undefined rule; never on top of a manual basic-salary line.
    select p_run_id, i.employee_id, 'basic_salary', i.salary_amount, i.currency, null, null, false, auth.uid()
    from payroll_run_inclusions i
    where i.run_id = p_run_id
      and i.outcome = 'included'
      and not exists (select 1 from payroll_export_lines m where m.run_id = p_run_id and m.employee_id = i.employee_id and m.component_code = 'basic_salary' and m.is_manual)
    returning *
  ),
  ins_allowance as (
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
    -- CHANGED: as above, from the same pay version.
    select p_run_id, i.employee_id, 'other_allowance', i.allowance_other, i.currency, null, null, false, auth.uid()
    from payroll_run_inclusions i
    where i.run_id = p_run_id
      and i.outcome = 'included'
      and i.allowance_other is not null
      and i.allowance_other > 0
      and not exists (select 1 from payroll_export_lines m where m.run_id = p_run_id and m.employee_id = i.employee_id and m.component_code = 'other_allowance' and m.is_manual)
    returning *
  ),
  ins_variable as (
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by, label)
    select p_run_id, c.employee_id, 'reimbursement', c.total_amount, c.currency, 'reimbursement_claim', c.id, false, auth.uid(), null
    from reimbursement_claims c
    join employees e on e.id = c.employee_id
    where e.company_id = v_company_id
      and c.status = 'approved'
      and not exists (
        select 1 from payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = c.id
      )
    union all
    select p_run_id, l.employee_id, 'leave_encashment', l.amount_days, comp.currency, 'leave_ledger', l.id, false, auth.uid(), null
    from leave_ledger l
    join employees e on e.id = l.employee_id
    join compensation_details comp on comp.employee_id = e.id and comp.is_current = true
    where e.company_id = v_company_id
      and l.entry_type = 'encashment'
      and l.txn_date between v_period_start and v_period_end
      and not exists (
        select 1 from payroll_export_lines pl where pl.source_reference_type = 'leave_ledger' and pl.source_reference_id = l.id
      )
    union all
    -- ADDED: a carried leave pay difference, for an EARLIER period only, once. The amount, currency and reason are Finance's own record.
    select p_run_id, a.employee_id, case when a.direction = 'recover' then 'deduction' else 'other_allowance' end,
           case when a.direction = 'recover' then -a.amount else a.amount end, a.currency, 'leave_pay_adjustment', a.id, false, auth.uid(),
           case when a.direction = 'recover' then 'Leave pay recovery' else 'Leave pay correction' end || ' for ' || to_char(make_date(a.original_period_year, a.original_period_month, 1), 'YYYY-MM')
             || ' (leave ' || lr.start_date || ' to ' || lr.end_date || '): ' || a.reason
    from public.payroll_run_carried_due(p_run_id) a   -- which corrections belong on THIS run: one definition (block B1c)
    join leave_requests lr on lr.id = a.leave_request_id
    on conflict (source_reference_type, source_reference_id) where source_reference_id is not null do nothing
    returning *
  )
  select * from ins_salary
  union all
  select * from ins_allowance
  union all
  select * from ins_variable
  union all
  select * from payroll_export_lines where run_id = p_run_id and is_manual = false and (component_code = 'leave_encashment' or source_reference_type = 'leave_ledger');
end;
$$;
-- B7 (FOUND-05, touched path): a signed-out caller has no business here. Row policies already gave it nothing.
revoke all on function generate_payroll_export_lines(uuid) from public, anon;
grant execute on function generate_payroll_export_lines(uuid) to authenticated;
-- The service role keeps the access it had (it had it through PUBLIC where no explicit grant exists); only the signed-out role loses it.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function generate_payroll_export_lines(uuid) to service_role;
  end if;
end $$;

-- ------------------------------------------------------------------------------------------------------------------ B3. Finance decision
-- One decision per review case: 'pay_amount' (a manual basic-salary line for exactly the amount Finance states) or 'no_salary_line'. The
-- reason is required and the actor is the signed-in person. A repeat of the same decision changes nothing; a different decision replaces the
-- earlier one (its line is removed, the earlier decision is kept in decision_history). While the run is a draft, or (payroll roles, B10)
-- while it is SUBMITTED and waiting for the Finance check: HR hands a valid draft to Finance with these questions still open, and the
-- Finance person checking it answers them there. Never by the person who prepared or submitted that run, and never their own case.
create or replace function public.payroll_record_review_decision(p_run_id uuid, p_employee_id uuid, p_decision text, p_amount numeric, p_reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run payroll_export_runs%rowtype;
  v_row payroll_run_inclusions%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_line uuid;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select * into v_run from payroll_export_runs where id = p_run_id for update;
  if not found or not public.has_role('finance'::app_role, v_run.company_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if v_run.status = 'submitted' then
    if not exists (select 1 from approvals a join approval_workflow_steps s on s.workflow_id = a.workflow_id and s.step_order = a.step_order
                    where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id and a.decision = 'pending' and s.approver_type = 'role:finance') then
      raise exception 'This payroll run is not waiting for the Finance check, so a review decision cannot be recorded. Reload the page to see where it stands.' using errcode = '23514';
    end if;
    if v_run.generated_by = auth.uid() or v_run.submitted_by is not distinct from auth.uid() then
      raise exception 'You prepared or submitted this payroll run, so you cannot also decide its Finance review cases. %', public.payroll_run_alternates_text(p_run_id, 'finance', auth.uid()) using errcode = '42501';
    end if;
  elsif v_run.status <> 'draft' then
    raise exception 'This payroll run is % and its review cases can no longer be decided. Reload the page to see where it stands.', replace(v_run.status::text, '_', ' ') using errcode = '23514';
  end if;
  if p_employee_id = public.current_employee_id() then
    raise exception 'You cannot decide your own pay on a payroll run. Another authorised Finance person for this company must record this decision.' using errcode = '42501';
  end if;
  select * into v_row from payroll_run_inclusions where run_id = p_run_id and employee_id = p_employee_id for update;
  if not found or v_row.outcome <> 'needs_review' then
    raise exception 'This person is not waiting for a Finance review on this run. Use "Re-check for new lines" and look again.' using errcode = '23514';
  end if;
  if p_decision is null or p_decision not in ('pay_amount', 'no_salary_line') then
    raise exception 'Choose either an amount to pay on this run or no salary line on this run.' using errcode = '22023';
  end if;
  if length(v_reason) < 3 then
    raise exception 'A reason is required for a Finance review decision.' using errcode = '22023';
  end if;
  if p_decision = 'pay_amount' then
    if p_amount is null or p_amount = 'NaN'::numeric or p_amount <= 0 then
      raise exception 'Enter the amount to pay on this run as a positive number.' using errcode = '22023';
    end if;
    if v_row.currency is null then
      raise exception 'No pay record gives a currency for this person, so an amount cannot be recorded here. HR adds the pay record first.' using errcode = '23514';
    end if;
  end if;

  if v_row.decided_at is not null and v_row.decision = p_decision and v_row.decision_reason = v_reason
     and ((p_decision = 'no_salary_line') or (v_row.decision_amount = round(p_amount, 2) and v_row.decision_line_id is not null)) then
    return 'already';
  end if;

  if v_row.decided_at is not null then
    update payroll_run_inclusions
       set decision_history = decision_history || jsonb_build_object('decision', v_row.decision, 'amount', v_row.decision_amount, 'reason', v_row.decision_reason,
             'decided_by', v_row.decided_by, 'decided_at', v_row.decided_at, 'withdrawn_at', now(), 'withdrawn_because', 'replaced by a later decision')
     where run_id = p_run_id and employee_id = p_employee_id;
  end if;
  if v_row.decision_line_id is not null then
    delete from payroll_export_lines where id = v_row.decision_line_id;
  end if;
  if p_decision = 'pay_amount' then
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, source_reference_type, source_reference_id, created_by)
    values (p_run_id, p_employee_id, 'basic_salary', round(p_amount, 2), v_row.currency, 'Finance review: ' || v_reason, true, null, null, auth.uid())
    returning id into v_line;
  end if;
  update payroll_run_inclusions
     set decision = p_decision, decision_amount = case when p_decision = 'pay_amount' then round(p_amount, 2) end, decision_reason = v_reason,
         decision_line_id = v_line, decided_by = auth.uid(), decided_at = now()
   where run_id = p_run_id and employee_id = p_employee_id;
  return 'recorded';
end;
$$;
revoke all on function public.payroll_record_review_decision(uuid, uuid, text, numeric, text) from public, anon;
grant execute on function public.payroll_record_review_decision(uuid, uuid, text, numeric, text) to authenticated;

-- A run with an open review case does not move on. Signed-in writes only (as the other payroll guards).
-- ROUND 2: neither does a run whose facts changed after its lines were last checked (B1b). The guard sits on the run's status, so it acts
-- for "Submit for approval" (submit_payroll_run) and for each approval decision (decide_leave_approval moves the status inside its own
-- transaction: a refusal here undoes that decision and leaves the step pending). Neither of those functions is replaced or edited.
--   draft -> submitted                    refused on ANY change: Finance presses "Re-check for new lines" and decides again whatever changed.
--   -> pending approval, -> approved      refused on a change that touches this period's amounts (material). The run cannot be re-checked
--                                         once it is with an approver, so the approver rejects it; a change of today's status alone
--                                         (On leave, Suspended, left after the period) does not stop an approval.
create or replace function public.payroll_run_review_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_open integer;
  v_changed integer;
begin
  if auth.uid() is null or new.status is not distinct from old.status or new.status not in ('submitted', 'pending_approval', 'approved') then
    return new;
  end if;
  if new.status = 'submitted' then
    -- PAYROLL CORRECTION (Q25): a draft whose lines were never successfully checked, or whose check left a salary line missing, is not submitted.
    perform public.payroll_run_assert_checked(new.id);
    select count(*)::int into v_changed from public.payroll_run_changed_cases(new.id);
    if v_changed > 0 then
      raise exception 'This payroll run cannot be submitted yet: the records for % changed after its lines were last checked (for example a leaver, a joiner or a pay change). Use "Re-check for new lines", decide again any case that changed, then submit. Nothing was changed.',
        case when v_changed = 1 then '1 person' else v_changed || ' people' end using errcode = '23514';
    end if;
  else
    select count(*)::int into v_changed from public.payroll_run_changed_cases(new.id) c where c.material;
    if v_changed > 0 then
      raise exception 'This payroll run cannot be approved as it stands: the records for % changed after it was checked and submitted, in a way that affects this period (a leaver, a joiner or a pay change). Reject it so that Finance prepares the period again on the current records. Nothing was changed.',
        case when v_changed = 1 then '1 person' else v_changed || ' people' end using errcode = '23514';
    end if;
  end if;
  -- (Payroll roles, B10) An open review case no longer stops HR's SUBMISSION: it is a Finance question, and Finance answers it on the
  -- submitted run. It still stops everything after that: the forward to the executive and the final approval.
  if new.status = 'submitted' then
    return new;
  end if;
  v_open := public.payroll_run_open_review_count(new.id);
  if v_open > 0 then
    raise exception 'This payroll run has % that need a Finance decision (a joiner, a leaver, a pay change in the period, or On leave or Suspended status). Record an amount or "no salary line" with a reason for each one first. Nothing was changed.',
      case when v_open = 1 then '1 case' else v_open || ' cases' end using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_run_review_guard() from public, anon, authenticated;

drop trigger if exists payroll_runs_review_guard on public.payroll_export_runs;
create trigger payroll_runs_review_guard
  before update of status on public.payroll_export_runs
  for each row execute function public.payroll_run_review_guard();

-- ------------------------------------------------------------------------------------------------------------------ B4. own line, actor
-- SECURITY INVOKER on purpose: current_user tells a signed-in person's direct write from a cascade or a trusted function.
-- For the signed-in person's OWN employee record:
--   * an automatic line may only be the one the generator would write (same amount as the stored pay for the period, or the approved claim
--     / leave entry it points at), so re-checking a run they are on still works and nothing else does;
--   * a manual line cannot be added, an existing line cannot be changed, a manual line cannot be removed.
-- For everyone: a manual line carries a reason, and created_by is the signed-in person.
create or replace function public.payroll_line_actor_and_own_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  v_self uuid;
  v_ok boolean;
begin
  if current_user <> 'authenticated' or auth.uid() is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  -- Only this company's Finance can write a line at all (the row policies). Anyone else is left to those policies, which refuse them as before.
  if not exists (select 1 from payroll_export_runs r where r.id = case when tg_op = 'INSERT' then new.run_id else old.run_id end and has_role('finance'::app_role, r.company_id)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  v_self := public.current_employee_id();

  if tg_op = 'DELETE' then
    if v_self is not null and old.employee_id = v_self and old.is_manual then
      raise exception 'You cannot remove a payroll line entered by hand for yourself. Another authorised Finance person for this company must do it.' using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if v_self is not null and (old.employee_id = v_self or new.employee_id = v_self)
       and (new.amount is distinct from old.amount or new.component_code is distinct from old.component_code or new.currency is distinct from old.currency
            or new.label is distinct from old.label or new.employee_id is distinct from old.employee_id or new.is_manual is distinct from old.is_manual
            or new.run_id is distinct from old.run_id) then
      raise exception 'You cannot change a payroll line for yourself. Another authorised Finance person for this company must do it.' using errcode = '42501';
    end if;
    if new.amount is distinct from old.amount or new.component_code is distinct from old.component_code or new.employee_id is distinct from old.employee_id then
      new.created_by := auth.uid();   -- the person who last set the figure
    end if;
    return new;
  end if;

  -- INSERT
  new.created_by := auth.uid();
  if new.is_manual and btrim(coalesce(new.label, '')) = '' then
    raise exception 'A payroll line entered by hand needs a reason.' using errcode = '23514';
  end if;
  if v_self is not null and new.employee_id = v_self then
    if new.is_manual then
      raise exception 'You cannot add a payroll line for yourself. Another authorised Finance person for this company must do it.' using errcode = '42501';
    end if;
    v_ok := case
      when new.component_code = 'basic_salary' and new.source_reference_id is null then
        exists (select 1 from payroll_run_inclusions i where i.run_id = new.run_id and i.employee_id = v_self and i.outcome = 'included' and i.salary_amount = new.amount and i.currency = new.currency)
      when new.component_code = 'other_allowance' and new.source_reference_id is null then
        exists (select 1 from payroll_run_inclusions i where i.run_id = new.run_id and i.employee_id = v_self and i.outcome = 'included' and i.allowance_other = new.amount and i.currency = new.currency)
      when new.component_code = 'reimbursement' and new.source_reference_type = 'reimbursement_claim' then
        exists (select 1 from reimbursement_claims c where c.id = new.source_reference_id and c.employee_id = v_self and c.status = 'approved' and c.total_amount = new.amount and c.currency = new.currency)
      when new.component_code = 'leave_encashment' and new.source_reference_type = 'leave_ledger' then
        exists (select 1 from leave_ledger g where g.id = new.source_reference_id and g.employee_id = v_self and g.entry_type = 'encashment' and g.amount_days = new.amount)
      else false end;
    if not v_ok then
      raise exception 'You cannot add a payroll line for yourself. Another authorised Finance person for this company must do it.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_line_actor_and_own_guard() from public, anon;

drop trigger if exists payroll_lines_actor_and_own_guard on public.payroll_export_lines;
create trigger payroll_lines_actor_and_own_guard
  before insert or update or delete on public.payroll_export_lines
  for each row execute function public.payroll_line_actor_and_own_guard();

-- (late leave payroll corrections, 24 December 2026) A CARRIED LEAVE PAY CORRECTION IS NOT A LINE ANYBODY EDITS. It is written by the
-- generator from the record Finance verified (leave_payroll_adjustments) and removed only by the generator, by the removal of the whole
-- draft, by a returned run or by an authorised withdrawal of its source: all of those run as the owner and are let through here. A
-- signed-in person's own write can therefore not add one, change one, remove one, turn another line into one or point one at another
-- source, whoever they are, for money owed to staff and for a recovery alike. ITS OWN TRIGGER, on purpose: the forward recovery of
-- part B (hrb1_r96b_90) removes payroll_lines_actor_and_own_guard and must never unlock a carried correction with it.
create or replace function public.payroll_line_carried_lock()
returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if current_user <> 'authenticated' or auth.uid() is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if (tg_op <> 'INSERT' and old.source_reference_type is not distinct from 'leave_pay_adjustment')
     or (tg_op <> 'DELETE' and new.source_reference_type is not distinct from 'leave_pay_adjustment') then
    raise exception 'This line is a leave pay correction carried from an earlier month. It cannot be added, changed or removed here: the employee, amount, currency and source are the record Finance verified. If it is wrong, a Finance person (not the person it is about) withdraws it with a reason in Approvals, under "Leave pay differences". Nothing was changed.'
      using errcode = '42501', hint = 'carried_correction_locked';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
drop trigger if exists payroll_lines_carried_lock on public.payroll_export_lines;
create trigger payroll_lines_carried_lock
  before insert or update or delete on public.payroll_export_lines
  for each row execute function public.payroll_line_carried_lock();


-- ------------------------------------------------------------------------------------------------------------------ B5. reconciliation file
create table if not exists public.payroll_run_exports (
  id               uuid primary key default gen_random_uuid(),
  run_id           uuid not null references public.payroll_export_runs(id),
  company_id       uuid not null references public.companies(id),
  version          integer not null check (version >= 1),
  file_format      text not null default 'reconciliation-csv-1',
  run_state        text not null check (run_state in ('approved', 'sent')),
  line_count       integer not null,
  exclusion_count  integer not null,
  exported_by      uuid not null,
  exported_at      timestamptz not null default now(),
  unique (run_id, version)
);
alter table public.payroll_run_exports enable row level security;
revoke all on public.payroll_run_exports from public, anon, authenticated;   -- ROUND 2: read only for signed-in people (see B1 and B8)
grant select on public.payroll_run_exports to authenticated;

drop policy if exists payroll_run_exports_select on public.payroll_run_exports;
create policy payroll_run_exports_select on public.payroll_run_exports for select
  using (public.pay_session_active()
         and (has_role('hr_admin', company_id) or has_role('finance', company_id) or has_role('ceo', company_id) or has_role('cto', company_id)));

-- The reconciliation data of ONE approved (or sent) run, with a new version number recorded against the signed-in person on every call.
-- Same people as the screen: the roles that read the run's lines (payroll_lines_select). Another company's run, a missing run and a missing
-- role all answer "Not allowed". A draft, submitted, pending, rejected or cancelled run gives no file. No personal e-mail, phone, date of
-- birth, bank detail or note is included: only employee number and name.
create or replace function public.payroll_reconciliation_export(p_run_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run payroll_export_runs%rowtype;
  v_version integer;
  v_rows jsonb;
  v_lines integer;
  v_excluded integer;
  v_at timestamptz := now();
  v_fin record;
  v_name text;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select * into v_run from payroll_export_runs where id = p_run_id for update;
  if not found or not (public.has_role('finance'::app_role, v_run.company_id) or public.has_role('hr_admin'::app_role, v_run.company_id)
                       or public.has_role('ceo'::app_role, v_run.company_id) or public.has_role('cto'::app_role, v_run.company_id)) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if v_run.status <> 'approved' then
    raise exception 'A reconciliation file exists only for an approved or sent payroll run. This run is %.', replace(v_run.status::text, '_', ' ') using errcode = '23514';
  end if;
  -- (Payroll and late leave, Q12) An approved run that is not sent yet is not released for payment while a leave request still asks
  -- Finance about its month. Once the run is sent its history is locked and its file stays available.
  if v_run.sent_at is null and public.leave_payroll_open_finance_reviews(v_run.company_id, v_run.period_year, v_run.period_month) > 0 then
    raise exception 'The reconciliation file for this month is on hold: a leave request for this month is still waiting for a Finance review. Decide it in Approvals first. Nothing was changed.' using errcode = '23514', hint = 'leave_review_waiting';
  end if;

  if v_run.sent_at is null and public.leave_pay_findings_holding(v_run.company_id, v_run.period_year, v_run.period_month) > 0 then
    raise exception 'The reconciliation file for this month is on hold: Finance recorded a leave pay difference for it that is not settled. Open Approvals, "Leave pay differences", to see it. Nothing was changed.' using errcode = '23514', hint = 'leave_pay_difference';
  end if;

  select coalesce(jsonb_agg(x.row order by x.sort_name, x.employee_id, x.sort_kind, x.line_id), '[]'::jsonb), count(*) filter (where x.sort_kind = 0), count(*) filter (where x.sort_kind = 1)
    into v_rows, v_lines, v_excluded
  from (
    select coalesce(i.employee_name, btrim(e.first_name || ' ' || e.last_name), '') as sort_name, l.employee_id, 0 as sort_kind, l.id as line_id,
           jsonb_build_object(
             'employee_number', coalesce(i.employee_number, e.employee_number),
             'employee_name', coalesce(i.employee_name, btrim(e.first_name || ' ' || e.last_name)),
             'line_type', l.component_code,
             'description', l.label,
             -- A leave-encashment line generated from the leave record holds DAYS, not money: no amount and no currency are given for it.
             'amount', case when l.component_code = 'leave_encashment' or l.source_reference_type = 'leave_ledger' then null else l.amount end,
             'currency', case when l.component_code = 'leave_encashment' or l.source_reference_type = 'leave_ledger' then null else l.currency end,
             'quantity_days', case when (l.component_code = 'leave_encashment' or l.source_reference_type = 'leave_ledger') and not l.is_manual then l.amount end,
             'entered_by_hand', l.is_manual,
             'source', case l.source_reference_type when 'leave_pay_adjustment' then 'leave pay difference carried from an earlier period' when 'reimbursement_claim' then 'approved claim' when 'leave_ledger' then 'leave record' end,
             'original_period', (select to_char(make_date(a.original_period_year, a.original_period_month, 1), 'YYYY-MM') from leave_payroll_adjustments a
                                  where l.source_reference_type = 'leave_pay_adjustment' and a.id = l.source_reference_id),
             'source_request', (select a.leave_request_id from leave_payroll_adjustments a where l.source_reference_type = 'leave_pay_adjustment' and a.id = l.source_reference_id),
             'entered_by', (select p.full_name from profiles p where p.id = l.created_by),
             'outcome', coalesce(i.outcome, 'not_recorded'),
             'reason_codes', coalesce(to_jsonb(i.reason_codes), '[]'::jsonb),
             'notes', coalesce(to_jsonb(i.notes), '[]'::jsonb),
             'basis', coalesce(i.basis, '{}'::jsonb),
             'review_decision', i.decision, 'review_reason', i.decision_reason,
             'review_decided_by', (select p.full_name from profiles p where p.id = i.decided_by), 'review_decided_at', i.decided_at) as row
    from payroll_export_lines l
    left join employees e on e.id = l.employee_id
    left join payroll_run_inclusions i on i.run_id = l.run_id and i.employee_id = l.employee_id
    where l.run_id = p_run_id
    union all
    select coalesce(i.employee_name, ''), i.employee_id, 1, null,
           jsonb_build_object(
             'employee_number', i.employee_number, 'employee_name', i.employee_name, 'line_type', null, 'description', null, 'amount', null, 'currency', null,
             'quantity_days', null, 'entered_by_hand', null, 'source', null, 'original_period', null, 'source_request', null, 'entered_by', null,
             'outcome', case when i.outcome = 'needs_review' then 'no_salary_line_after_review' else i.outcome end,
             'reason_codes', to_jsonb(i.reason_codes), 'notes', to_jsonb(i.notes), 'basis', i.basis,
             'review_decision', i.decision, 'review_reason', i.decision_reason,
             'review_decided_by', (select p.full_name from profiles p where p.id = i.decided_by), 'review_decided_at', i.decided_at)
    from payroll_run_inclusions i
    where i.run_id = p_run_id and not exists (select 1 from payroll_export_lines l where l.run_id = p_run_id and l.employee_id = i.employee_id)
  ) x;

  select coalesce(max(version), 0) + 1 into v_version from payroll_run_exports where run_id = p_run_id;
  insert into payroll_run_exports (run_id, company_id, version, run_state, line_count, exclusion_count, exported_by, exported_at)
  values (p_run_id, v_run.company_id, v_version, case when v_run.sent_at is not null then 'sent' else 'approved' end, v_lines, v_excluded, auth.uid(), v_at);

  select a.approver_id, a.decided_at into v_fin from approvals a
   where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id and a.decision = 'approved' and a.step_order = 1;   -- the Finance check; the person who decided it is the person on the step
  select p.full_name into v_name from profiles p where p.id = auth.uid();

  return jsonb_build_object(
    'file_format', 'reconciliation-csv-1',
    'version', v_version,
    'exported_at', v_at,
    'exported_by', v_name,
    'company', (select c.legal_name from companies c where c.id = v_run.company_id),
    'run', jsonb_build_object(
      'id', v_run.id, 'period_month', v_run.period_month, 'period_year', v_run.period_year,
      'state', case when v_run.sent_at is not null then 'sent' else 'approved' end,
      'prepared_by', (select p.full_name from profiles p where p.id = v_run.generated_by), 'prepared_at', v_run.generated_at,
      'submitted_by', (select p.full_name from profiles p where p.id = v_run.submitted_by), 'submitted_at', v_run.submitted_at,
      'finance_approver', (select p.full_name from profiles p where p.id = v_fin.approver_id), 'finance_approved_at', v_fin.decided_at,
      'executive_authoriser', (select p.full_name from profiles p where p.id = v_run.authorized_by), 'authorised_at', v_run.authorized_at,
      'marked_sent_at', v_run.sent_at, 'marked_sent_by', (select p.full_name from profiles p where p.id = v_run.sent_by)),
    'rows', v_rows);
end;
$$;
revoke all on function public.payroll_reconciliation_export(uuid) from public, anon;
grant execute on function public.payroll_reconciliation_export(uuid) to authenticated;

-- ------------------------------------------------------------------------------------------------------------------ B6. claims on payroll
-- Where a claim stands on payroll, for claims the caller may already read (reimbursement_select, 20261018000000: the claimant, the manager
-- chain, HR Admin, Finance, CEO, CTO of the claimant's company). Payroll lines themselves stay unreadable to ordinary staff: only the
-- position, the run's period and its sent date are returned. 'sent' means the run was marked as sent. It is not proof of payment.
create or replace function public.claim_payroll_positions(p_claim_ids uuid[])
returns table (claim_id uuid, payroll_position text, run_id uuid, period_month int, period_year int, run_status text, sent_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.id,
         case when r.id is null then 'not_on_a_run' when r.sent_at is not null then 'on_a_sent_run' else 'on_a_run_not_sent' end,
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
revoke all on function public.claim_payroll_positions(uuid[]) from public, anon;
grant execute on function public.claim_payroll_positions(uuid[]) to authenticated;

-- =====================================================================================================================
-- B9. PAYROLL CORRECTION (Q25, PEOPLE-08/10): a rejected run no longer blocks its month; an unchecked run is never routed
-- =====================================================================================================================
-- Found by QA on the round 2 candidate:
--   (1) A material change stops the approval and the screen tells the approver to reject. The table allowed ONE run per company and
--       period whatever its status (unique (company_id, period_month, period_year), 20260929000000), so after the rejection Finance could
--       not prepare the period again: the month was blocked.
--   (2) A draft whose lines were never generated (or whose generation failed) had no recorded check, and "no recorded check" was read as
--       "nothing changed": it could be submitted.
-- What this block does:
--   * The one-per-period rule becomes: at most one run per company and period that is NOT rejected (a partial unique index). Rejected runs
--     stay exactly as they are, with their approval steps, decisions and audit history.
--   * payroll_replace_rejected_run(run): an active HR Admin of the run's company (payroll roles, B10; before it, a Finance person) creates ONE new draft for the same company and
--     period, linked to the rejected run (replaces_run_id). Nothing is copied: the draft has no lines, no check, no approval step and no
--     decision, so it is generated from the records as they are now and needs fresh Finance and executive decisions. A second call (a retry,
--     a second tab, a competing request) answers the same draft and says it did not create it, so only the creating request generates. A replacement that is itself rejected can be replaced in turn.
--   * Ordinary run creation (a plain insert) is refused while ANY run exists for the company and period, a rejected one included: the
--     only way past a rejected run is the linked replacement. A run cannot name a replaced run unless it is that function creating it.
--   * A reimbursement claim or leave entry is on at most one run at any time: unchanged (the unique index on a line's source, 20261015000000;
--     a rejection releases the rejected run's lines, 20261012000000). The replacement picks released items up once.
--   * Approved, sent, pending and cancelled runs are untouched: only a REJECTED run can be replaced.
--   * Routing a run found "submitted" with no approval step (the lost-reply recovery of 20270125000200) makes no status move, so the review
--     guard never saw it. Opening the first approval step of a payroll run now asks the same questions as the status move.
-- Not changed by this correction: decide_leave_approval, create_initial_approval, the status transition guard, the encashment hold, the
-- sent-date rule. (submit_payroll_run and the reconciliation export are replaced later in this file by the payroll roles block, B10.) A run that is already with an approver and was never checked is not judged here (the preflight
-- and the verify file count such runs): this correction is about submission.
-- FORWARD RECOVERY (hrb1_r96b_90): withdraws payroll_replace_rejected_run from signed-in people and removes the first-step trigger. The
-- old table constraint is NOT put back: with a replacement on record it could not be, and putting it back would mean deleting history.

-- (a) one live run per company and period. The table constraint is replaced by the partial index in the same transaction.
alter table public.payroll_export_runs drop constraint if exists payroll_export_runs_company_id_period_month_period_year_key;
create unique index if not exists payroll_export_runs_one_live_per_period
  on public.payroll_export_runs (company_id, period_month, period_year) where status <> 'rejected';
create unique index if not exists payroll_export_runs_one_replacement
  on public.payroll_export_runs (replaces_run_id) where replaces_run_id is not null;

-- (b) the three columns are not a signed-in person's to write. SECURITY INVOKER on purpose (as guard_payroll_run_client_update): current_user
-- tells a direct write from one made inside a definer function.
create or replace function public.payroll_run_protected_columns_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.replaces_run_id is not null or new.lines_checked_at is not null or new.lines_checked_by is not null
       or new.submitted_by is not null or new.submitted_at is not null or new.finance_checked_by is not null or new.finance_checked_at is not null
       or new.checked_version is not null or new.sent_by is not null then
      raise exception 'A payroll run cannot be created as a replacement or as already checked from here. Use "Prepare a replacement run" on the rejected run. Nothing was changed.' using errcode = '42501';
    end if;
  elsif new.replaces_run_id is distinct from old.replaces_run_id or new.lines_checked_at is distinct from old.lines_checked_at
        or new.lines_checked_by is distinct from old.lines_checked_by
        -- (payroll roles, B10) who submitted, who checked, which version and who marked it as sent are recorded by the app, never typed
        or new.submitted_by is distinct from old.submitted_by or new.submitted_at is distinct from old.submitted_at
        or new.finance_checked_by is distinct from old.finance_checked_by or new.finance_checked_at is distinct from old.finance_checked_at
        or new.checked_version is distinct from old.checked_version or new.sent_by is distinct from old.sent_by
        or new.generated_by is distinct from old.generated_by
        or new.company_id is distinct from old.company_id or new.period_month is distinct from old.period_month or new.period_year is distinct from old.period_year then
    raise exception 'The company, the period, the check record and the replacement link of a payroll run cannot be edited. Nothing was changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_run_protected_columns_guard() from public, anon;
drop trigger if exists payroll_runs_protected_columns on public.payroll_export_runs;
create trigger payroll_runs_protected_columns
  before insert or update on public.payroll_export_runs
  for each row execute function public.payroll_run_protected_columns_guard();

-- (c) creation: one at a time per company and period, and never beside an existing run except as its linked replacement. Applies to every
-- writer (it stands where the table constraint stood). The row policies still decide WHO may insert.
create or replace function public.payroll_run_period_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old public.payroll_export_runs%rowtype;
  v_other record;
begin
  perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || new.company_id::text || ':' || new.period_year::text || ':' || new.period_month::text, 0));
  if new.replaces_run_id is null then
    select r.id, r.status into v_other from public.payroll_export_runs r
     where r.company_id = new.company_id and r.period_month = new.period_month and r.period_year = new.period_year
     order by r.generated_at desc, r.id limit 1;
    if found then
      if v_other.status = 'rejected' then
        raise exception 'A payroll run for this company and period was rejected. Open the rejected run and use "Prepare a replacement run"; a second run cannot be started any other way. Nothing was changed.' using errcode = '23505';
      end if;
      raise exception 'A payroll run already exists for this company and period (status: %). Nothing was changed.', replace(v_other.status::text, '_', ' ') using errcode = '23505';
    end if;
    return new;
  end if;
  select * into v_old from public.payroll_export_runs r where r.id = new.replaces_run_id for update;
  if not found or v_old.company_id <> new.company_id or v_old.period_month <> new.period_month or v_old.period_year <> new.period_year then
    raise exception 'A replacement payroll run must be for the same company and period as the run it replaces. Nothing was changed.' using errcode = '23514';
  end if;
  if v_old.status <> 'rejected' then
    raise exception 'Only a rejected payroll run can be replaced (this one is %). Nothing was changed.', replace(v_old.status::text, '_', ' ') using errcode = '23514';
  end if;
  if exists (select 1 from public.payroll_export_runs r where r.replaces_run_id = v_old.id) then
    raise exception 'This rejected payroll run already has a replacement. Nothing was changed.' using errcode = '23505';
  end if;
  if exists (select 1 from public.payroll_export_runs r where r.company_id = new.company_id and r.period_month = new.period_month
               and r.period_year = new.period_year and r.status <> 'rejected') then
    raise exception 'Another payroll run for this company and period is already open, approved or cancelled, so a replacement cannot be started. Nothing was changed.' using errcode = '23505';
  end if;
  if new.status <> 'draft' or new.authorized_by is not null or new.authorized_at is not null or new.sent_at is not null or new.lines_checked_at is not null then
    raise exception 'A replacement payroll run starts as an unchecked draft with no authorisation. Nothing was changed.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_run_period_guard() from public, anon, authenticated;
drop trigger if exists payroll_runs_period_guard on public.payroll_export_runs;
create trigger payroll_runs_period_guard
  before insert on public.payroll_export_runs
  for each row execute function public.payroll_run_period_guard();

-- (d) the action. Answers the replacement draft: a new one, or the one that already exists for this rejected run, AND which of the two it
--     was: {"run_id": ..., "created": true|false}. "created" is true for exactly one request in the draft's life, the one whose transaction
--     inserted it. It is decided here, under the period lock, and nowhere else: the web action generates the draft's lines only when it is
--     true, so a retry, a stale tab or the loser of a race opens the existing draft and changes nothing (remaining corrections, payroll
--     retry). If the creating request's own generation then fails or its reply is lost, nobody else initialises the draft: it stays a
--     visible, unchecked draft that cannot be submitted until Finance presses "Re-check for new lines" (payroll_run_assert_checked).
--     The earlier form of this unpublished function answered a bare id; it is removed first because a return type cannot be replaced.
do $drop_earlier$
begin
  if exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.payroll_replace_rejected_run(uuid)') and p.prorettype <> 'jsonb'::regtype) then
    drop function public.payroll_replace_rejected_run(uuid);
  end if;
end
$drop_earlier$;
create or replace function public.payroll_replace_rejected_run(p_run_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run public.payroll_export_runs%rowtype;
  v_new uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in to continue.' using errcode = '28000';
  end if;
  select * into v_run from public.payroll_export_runs r where r.id = p_run_id;
  -- One answer for a missing run, another company's run and a person who is not this company's active HR Admin: nothing is learned.
  -- (Payroll roles, B10: HR prepares a run, so HR prepares the replacement of a returned one. The old run keeps its own preparer.)
  if not found or not public.pay_session_active() or not public.has_role('hr_admin'::app_role, v_run.company_id) then
    raise exception 'Payroll run not found, or it is not yours to replace.' using errcode = 'P0002';
  end if;
  -- The same lock the creation guard takes, taken first, so a retry and a competing request queue here and the loser reads the winner's draft.
  perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || v_run.company_id::text || ':' || v_run.period_year::text || ':' || v_run.period_month::text, 0));
  select * into v_run from public.payroll_export_runs r where r.id = p_run_id for update;
  if v_run.status <> 'rejected' then
    raise exception 'Only a rejected payroll run can be replaced (this one is %). Nothing was changed.', replace(v_run.status::text, '_', ' ') using errcode = '23514';
  end if;
  select r.id into v_new from public.payroll_export_runs r where r.replaces_run_id = p_run_id;
  if found then
    return jsonb_build_object('run_id', v_new, 'created', false);   -- read only: nothing is written for a draft that already exists
  end if;
  insert into public.payroll_export_runs (company_id, period_month, period_year, generated_by, replaces_run_id)
  values (v_run.company_id, v_run.period_month, v_run.period_year, auth.uid(), p_run_id)
  returning id into v_new;
  return jsonb_build_object('run_id', v_new, 'created', true);
end;
$$;
revoke all on function public.payroll_replace_rejected_run(uuid) from public, anon;
grant execute on function public.payroll_replace_rejected_run(uuid) to authenticated;

-- (e) opening the first approval step of a payroll run asks what the status move asks (see the block comment). Signed-in people only,
-- as with approvals_payroll_run_guard; decide and later steps are not touched.
create or replace function public.approval_payroll_run_checked_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_n integer;
begin
  if new.entity_type <> 'payroll_export_run' or new.step_order <> 1 or auth.uid() is null then
    return new;
  end if;
  perform public.payroll_run_assert_checked(new.entity_id);
  select count(*)::int into v_n from public.payroll_run_changed_cases(new.entity_id);
  if v_n > 0 then
    raise exception 'This payroll run cannot be sent for approval: the records for % changed after its lines were last checked. It must be a draft to be re-checked. Nothing was changed.',
      case when v_n = 1 then '1 person' else v_n || ' people' end using errcode = '23514';
  end if;
  -- (Payroll roles, B10) open Finance review cases go to Finance with the run; they stop the forward to the executive, not the submission.
  return new;
end;
$$;
revoke all on function public.approval_payroll_run_checked_guard() from public, anon, authenticated;
drop trigger if exists approvals_payroll_run_checked_guard on public.approvals;
create trigger approvals_payroll_run_checked_guard
  before insert on public.approvals
  for each row execute function public.approval_payroll_run_checked_guard();

-- =====================================================================================================================
-- B10. WHO DOES WHAT ON A RUN (payroll and late leave; owner decision of 24 December 2026)
-- =====================================================================================================================
-- HR prepares and submits -> ONE Finance person checks and forwards -> EITHER the CEO or the CTO approves once -> Finance pays outside the
-- app and marks the run as sent. Per company. A normal month needs exactly one HR Admin and one Finance person.
--   HR Admin   starts the draft, re-checks it, deletes it, submits it to Finance, prepares the replacement of a returned run. HR writes no
--              payroll line by hand, decides no review case, approves nothing and marks nothing as sent.
--   Finance    records the review cases (an amount, or no salary line) on a draft or on the run it is checking, forwards the exact version
--              it checked, or returns the run to HR with a reason. Never on a run it prepared or submitted; never its own case.
--   CEO, CTO   either gives the one final approval of the version Finance checked, or returns it with a reason. Whoever decides first is
--              the decision; the other reads the outcome. Never the preparer, the submitter or the Finance checker of that run.
--   Finance    after approval: the reconciliation file and "Mark as sent" (the person who marked it is recorded). Sent is not paid.
-- THE PERSON, NOT THE ROLE, IS WHAT IS COMPARED. Somebody with two roles is one person: a role they hold never lets them clear their own
-- step. Being ON the run with an unchanged salary blocks nobody. A CHANGE to a person's own pay on the run (a line entered by hand for
-- them, a review case about them, a carried leave pay difference for them) means somebody else decides that step.
-- RETURNING is always open to a holder of the step's role, conflicted or not: sending a run back clears nothing. That is also the way out
-- for a run that was already waiting when this rule arrived and whose route is no longer eligible (it is returned, HR prepares the linked
-- replacement, and the old run keeps its preparer, its decisions and its reason).
-- NOT EDITED: approval_decide_internal / decide_leave_approval (20270126000200) and create_initial_approval (20270126000700). The decision
-- function is still called by the signed-in person and by no other function. What this block adds around it: payroll_decide_prepare (the
-- person states the step, the decision and the version they are looking at), a guard that checks all of it again inside the decision's
-- own transaction and refuses a payroll decision that was not prepared (a stale tab, a hand-made request), and a guard on the run that
-- checks the person at each status move whichever function made it.

do $b10_needs$
begin
  if to_regclass('public.leave_payroll_adjustments') is null
     or to_regprocedure('public.leave_payroll_open_finance_reviews(uuid, integer, integer)') is null
     or to_regprocedure('public.leave_pay_findings_holding(uuid, integer, integer)') is null
     or to_regprocedure('public.resolve_approver_for_company(text, uuid)') is null then
    raise exception 'Row 96 (payroll roles) needs row 94 (20270126000600) in its current form: the carried leave pay difference and the count of leave requests waiting for Finance. Install row 94 first. Nothing was changed.';
  end if;
end
$b10_needs$;

-- (a) the people on a run. Empty for every existing run: no row is rewritten and no preparer is relabelled.
alter table public.payroll_export_runs add column if not exists submitted_by uuid;
alter table public.payroll_export_runs add column if not exists submitted_at timestamptz;
alter table public.payroll_export_runs add column if not exists finance_checked_by uuid;
alter table public.payroll_export_runs add column if not exists finance_checked_at timestamptz;
alter table public.payroll_export_runs add column if not exists checked_version text;
alter table public.payroll_export_runs add column if not exists sent_by uuid;

-- (a2) Are Finance review cases enforced? Yes while the review guard of part B is attached. hrb1_r96b_90_forward_recovery.sql removes that
-- guard and closes the review decision to signed-in people; the Finance forward must then not ask for decisions nobody can record.
create or replace function public.payroll_review_cases_enforced()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgrelid = 'public.payroll_export_runs'::regclass and t.tgname = 'payroll_runs_review_guard');
$$;
revoke all on function public.payroll_review_cases_enforced() from public, anon, authenticated;

-- (b) the version of a run: its lines and its review decisions, by content. Two reads give the same value exactly when nothing that is
-- paid, to whom, or why has changed. Finance forwards a version; the executive approves that version.
create or replace function public.payroll_run_version(p_run_id uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select md5(
    coalesce((select string_agg(concat_ws('|', l.employee_id, l.component_code, l.amount, l.currency, l.is_manual, coalesce(l.label, ''), coalesce(l.source_reference_type, ''), coalesce(l.source_reference_id::text, '')), ';'
                                order by l.employee_id, l.component_code, l.amount, l.currency, l.is_manual, coalesce(l.label, ''), coalesce(l.source_reference_id::text, ''))
                from public.payroll_export_lines l where l.run_id = p_run_id), '')
    || '#' ||
    coalesce((select string_agg(concat_ws('|', i.employee_id, i.outcome, coalesce(i.decision, ''), coalesce(i.decision_amount::text, ''), coalesce(i.salary_amount::text, ''), coalesce(i.allowance_other::text, ''), coalesce(i.currency, '')), ';' order by i.employee_id)
                from public.payroll_run_inclusions i where i.run_id = p_run_id), ''));
$$;

-- (c) the holders of a role for a company, longest-standing first: the test the approval routing uses (resolve_approver_for_company,
-- 20261216000810), for a NAMED person, and never somebody whose access is held (20270126000500).
create or replace function public.payroll_role_holders(p_company_id uuid, p_roles app_role[])
returns table (user_id uuid, since timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select ur.user_id, min(ur.granted_at)
    from public.user_roles ur
   where ur.role = any (p_roles) and ur.revoked_at is null
     and (ur.company_id is null or ur.company_id = p_company_id)
     and (ur.country_code is null or ur.country_code = (select c.country_code from public.companies c where c.id = p_company_id))
     and not exists (select 1 from public.employees e2 where e2.user_id = ur.user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))
     and public.user_is_active(ur.user_id) and not public._hr_account_held(ur.user_id)
   group by ur.user_id
   order by 2, 1;
$$;

-- A change to this person's OWN pay on this run (see the block comment). Their ordinary salary and allowance lines are not one.
create or replace function public.payroll_run_personal_change(p_run_id uuid, p_user_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.payroll_export_lines l join public.employees e on e.id = l.employee_id
                  where l.run_id = p_run_id and e.user_id = p_user_id and (l.is_manual or l.source_reference_type = 'leave_pay_adjustment'))
      or exists (select 1 from public.payroll_run_inclusions i join public.employees e on e.id = i.employee_id
                  where i.run_id = p_run_id and e.user_id = p_user_id and i.outcome = 'needs_review');
$$;

-- Why this person may not CLEAR this step of this run (null: they may, if they hold the role). p_stage: 'finance' or 'executive'.
create or replace function public.payroll_run_actor_block(p_run_id uuid, p_stage text, p_user_id uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when r.generated_by = p_user_id then 'you prepared this payroll run'
    when r.submitted_by = p_user_id then 'you submitted this payroll run'
    when p_stage = 'executive' and (r.finance_checked_by = p_user_id
           or exists (select 1 from public.approvals a join public.approval_workflow_steps s on s.workflow_id = a.workflow_id and s.step_order = a.step_order
                       where a.entity_type = 'payroll_export_run' and a.entity_id = r.id and a.decision = 'approved' and s.approver_type = 'role:finance' and a.approver_id = p_user_id))
      then 'you gave the Finance check on this payroll run'
    when public.payroll_run_personal_change(r.id, p_user_id) then 'this payroll run contains a change to your own pay'
    else null end
  from public.payroll_export_runs r where r.id = p_run_id;
$$;

-- The people who may clear a step of this run now, longest-standing first.
create or replace function public.payroll_run_eligible(p_run_id uuid, p_stage text)
returns table (user_id uuid, full_name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select h.user_id, coalesce(nullif(btrim(p.full_name), ''), 'A person with no name on record')
    from public.payroll_export_runs r
    cross join lateral public.payroll_role_holders(r.company_id, case when p_stage = 'finance' then array['finance']::app_role[] else array['ceo', 'cto']::app_role[] end) h
    left join public.profiles p on p.id = h.user_id
   where r.id = p_run_id and public.payroll_run_actor_block(r.id, p_stage, h.user_id) is null
   order by h.since, h.user_id;
$$;

-- The sentence that says who can act instead, or who arranges it. Never a silent fallback.
create or replace function public.payroll_run_alternates_text(p_run_id uuid, p_stage text, p_except uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case when count(*) = 0
    then 'Nobody else can do this for this company at the moment. A System Administrator can give the ' || case when p_stage = 'finance' then 'Finance' else 'CEO or CTO' end
         || ' role for this company to an alternate in People & Access, HR roles. The run is kept as it is.'
    else 'It can be done by ' || string_agg(e.full_name, ' or ' order by e.full_name) || '.' end
  from public.payroll_run_eligible(p_run_id, p_stage) e where e.user_id is distinct from p_except;
$$;

-- (d) Successor of resolve_approver_for_company (latest definition: 20261216000810_approval_routing_country_scope.sql). Verbatim, plus ONE
-- clause, marked ADDED: people named in the transaction-local setting app.approver_exclude are left out. Only the payroll decision guard
-- (f) sets it, for the rest of the one decision it is checking, so that the unchanged decision function never routes the executive step to the run's preparer,
-- submitter or Finance checker (which it would otherwise SKIP, finalising the run on the Finance decision). The setting can only take
-- people OUT of the answer; unset or empty, the function answers exactly as before.
create or replace function resolve_approver_for_company(p_approver_type text, p_company_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result uuid;
  v_country text;
begin
  if p_approver_type like 'role:%' then
    select country_code into v_country from companies where id = p_company_id;
    select ur.user_id into v_result
    from user_roles ur
    where (
        case when p_approver_type = 'role:ceo' then ur.role in ('ceo', 'cto')
        else ur.role = replace(p_approver_type, 'role:', '')::app_role end
      )
      and ur.revoked_at is null
      and (ur.company_id is null or ur.company_id = p_company_id)
      and (ur.country_code is null or ur.country_code = v_country)
      and not exists (
        select 1 from employees e2
        where e2.user_id = ur.user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null)
      )
      and user_is_active(ur.user_id)
      and not (ur.user_id::text = any (string_to_array(coalesce(current_setting('app.approver_exclude', true), ''), ',')))   -- ADDED
    order by ur.granted_at asc
    limit 1;
  end if;
  return v_result;
end;
$$;

-- (e) the guard on the run: the PERSON is checked at each move, whichever function makes it. Signed-in people only (as the other payroll
-- guards); definer, so that it can read roles and steps the person cannot.
create or replace function public.payroll_run_roles_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_block text;
  v_n integer;
begin
  if auth.uid() is null then
    return new;
  end if;
  -- "Mark as sent": Finance, the person is recorded, and never while a leave request still asks Finance about this month.
  if new.sent_at is not null and old.sent_at is null then
    if not public.has_role('finance'::app_role, new.company_id) then
      raise exception 'Only a Finance person of this company marks a payroll run as sent. Nothing was changed.' using errcode = '42501';
    end if;
    v_n := public.leave_payroll_open_finance_reviews(new.company_id, new.period_year, new.period_month);
    if v_n > 0 then
      raise exception 'This payroll run cannot be marked as sent yet: % for this month still waiting for a Finance review. Decide them in Approvals first. Nothing was changed.',
        case when v_n = 1 then '1 leave request is' else v_n || ' leave requests are' end using errcode = '23514', hint = 'leave_review_waiting';
    end if;
    v_n := public.leave_pay_findings_holding(new.company_id, new.period_year, new.period_month);
    if v_n > 0 then
      raise exception 'This payroll run is on hold: Finance recorded % for this month that is not settled. Open Approvals, "Leave pay differences", to see it. A run still with Finance or the executive is returned and prepared again; an approved run is released there with a reason. Nothing was changed.',
        case when v_n = 1 then 'a leave pay difference' else v_n || ' leave pay differences' end using errcode = '23514', hint = 'leave_pay_difference';
    end if;
    new.sent_by := auth.uid();
  end if;
  if new.status is not distinct from old.status then
    return new;
  end if;
  if new.status = 'submitted' then
    if not public.has_role('hr_admin'::app_role, new.company_id) then
      raise exception 'A payroll run is submitted to Finance by an HR Admin of the company. Nothing was changed.' using errcode = '42501';
    end if;
    -- who submitted it, and when, is recorded in this same change, whichever request made it
    new.submitted_by := auth.uid();
    new.submitted_at := now();
  elsif new.status = 'pending_approval' then
    v_block := public.payroll_run_actor_block(new.id, 'finance', auth.uid());
    if not public.has_role('finance'::app_role, new.company_id) or v_block is not null then
      raise exception 'You cannot give the Finance check on this payroll run%. % Nothing was changed.', coalesce(': ' || v_block, ''), public.payroll_run_alternates_text(new.id, 'finance', auth.uid())
        using errcode = '42501', hint = 'payroll_conflict';
    end if;
    v_n := public.leave_payroll_open_finance_reviews(new.company_id, new.period_year, new.period_month);
    if v_n > 0 then
      raise exception 'This payroll run cannot go to the executive yet: % for this month still waiting for a Finance review. Decide them in Approvals first. Nothing was changed.',
        case when v_n = 1 then '1 leave request is' else v_n || ' leave requests are' end using errcode = '23514', hint = 'leave_review_waiting';
    end if;
    v_n := public.leave_pay_findings_holding(new.company_id, new.period_year, new.period_month);
    if v_n > 0 then
      raise exception 'This payroll run is on hold: Finance recorded % for this month that is not settled. Open Approvals, "Leave pay differences", to see it. A run still with Finance or the executive is returned and prepared again; an approved run is released there with a reason. Nothing was changed.',
        case when v_n = 1 then 'a leave pay difference' else v_n || ' leave pay differences' end using errcode = '23514', hint = 'leave_pay_difference';
    end if;
    -- The Finance check is recorded in this same change: who gave it, when, and the version of the run they checked.
    new.finance_checked_by := auth.uid();
    new.finance_checked_at := now();
    new.checked_version := public.payroll_run_version(new.id);
  elsif new.status = 'approved' then
    v_block := public.payroll_run_actor_block(new.id, 'executive', auth.uid());
    if not (public.has_role('ceo'::app_role, new.company_id) or public.has_role('cto'::app_role, new.company_id)) or v_block is not null then
      raise exception 'You cannot give the final approval of this payroll run%. % Nothing was changed.', coalesce(': ' || v_block, ''), public.payroll_run_alternates_text(new.id, 'executive', auth.uid())
        using errcode = '42501', hint = 'payroll_conflict';
    end if;
    v_n := public.leave_pay_findings_holding(new.company_id, new.period_year, new.period_month);
    if v_n > 0 then
      raise exception 'This payroll run is on hold: Finance recorded % for this month that is not settled. Open Approvals, "Leave pay differences", to see it. A run still with Finance or the executive is returned and prepared again; an approved run is released there with a reason. Nothing was changed.',
        case when v_n = 1 then 'a leave pay difference' else v_n || ' leave pay differences' end using errcode = '23514', hint = 'leave_pay_difference';
    end if;
    if new.checked_version is not null and new.checked_version is distinct from public.payroll_run_version(new.id) then
      raise exception 'This payroll run changed after Finance checked it, so it cannot be approved as it stands. Return it with a reason so that HR prepares it again. Nothing was changed.'
        using errcode = '23514', hint = 'payroll_version_changed';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists payroll_runs_roles_guard on public.payroll_export_runs;
create trigger payroll_runs_roles_guard
  before update on public.payroll_export_runs
  for each row execute function public.payroll_run_roles_guard();

-- (f) DECIDING A STEP. decide_leave_approval (20270126000200) stays the one function that records a decision, called by the signed-in
-- person themselves and by nothing else (its own verification checks exactly that), and it is not edited. Two things are added around it:
--   payroll_decide_prepare   the person says which step of which run they are about to decide, how, and WHICH VERSION is on their screen.
--                            It checks the person and the version, records that intent for ten minutes, and puts the person on the step
--                            (either executive may take the executive step; any eligible Finance person the Finance step).
--   the guard below          fires inside decide_leave_approval's own transaction, before anything else is written, and checks it all
--                            again at that moment: the intent (same person, same decision, the version that is STILL the run's), the
--                            role, the independence of the person, the open review cases, the leave reviews of the month. A payroll
--                            decision with no intent (an old tab, an old build, a hand-made request) is refused and nothing changes.
-- A lost reply between the two calls changes nothing: the intent lapses, and anyone eligible can start again.
create table if not exists public.payroll_decision_intents (
  approval_id uuid not null references public.approvals(id) on delete cascade,
  user_id     uuid not null,
  run_id      uuid not null references public.payroll_export_runs(id) on delete cascade,
  stage       text not null check (stage in ('finance', 'executive')),
  decision    text not null check (decision in ('approved', 'rejected')),
  version     text,
  created_at  timestamptz not null default now(),
  primary key (approval_id, user_id)
);
alter table public.payroll_decision_intents enable row level security;
create index if not exists idx_payroll_decision_intents_run on public.payroll_decision_intents (run_id);

create or replace function public.approval_payroll_run_route_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run public.payroll_export_runs%rowtype;
  v_intent public.payroll_decision_intents%rowtype;
  v_type text;
  v_stage text;
  v_block text;
  v_now text;
  v_n integer;
begin
  if new.entity_type <> 'payroll_export_run' or auth.uid() is null or new.decision is not distinct from old.decision then
    return new;
  end if;
  select * into v_run from public.payroll_export_runs r where r.id = new.entity_id for update;
  select s.approver_type into v_type from public.approval_workflow_steps s where s.workflow_id = new.workflow_id and s.step_order = new.step_order;
  v_stage := case v_type when 'role:finance' then 'finance' when 'role:ceo' then 'executive' end;
  select * into v_intent from public.payroll_decision_intents i
   where i.approval_id = new.id and i.user_id = auth.uid() and i.decision = new.decision::text and i.created_at > now() - interval '10 minutes';
  if v_stage is null or v_intent.approval_id is null or v_intent.stage <> v_stage then
    raise exception 'A payroll run is decided on the run itself, where the figures being decided are shown. Open it from Approvals. Nothing was changed.'
      using errcode = '42501', hint = 'payroll_decide_on_run';
  end if;
  if not (case when v_stage = 'finance' then public.has_role('finance'::app_role, v_run.company_id)
               else public.has_role('ceo'::app_role, v_run.company_id) or public.has_role('cto'::app_role, v_run.company_id) end) then
    raise exception 'Payroll run not found, or it is not yours to decide.' using errcode = 'P0002';
  end if;
  if new.decision = 'rejected' then
    if length(btrim(coalesce(new.comments, ''))) < 3 then
      raise exception 'Give the reason for returning this payroll run. HR reads it on the run.' using errcode = '22023';
    end if;
  else
    v_block := public.payroll_run_actor_block(v_run.id, v_stage, auth.uid());
    if v_block is not null then
      raise exception 'You cannot % this payroll run: %. % You can still return it with a reason. Nothing was changed.',
        case when v_stage = 'finance' then 'give the Finance check on' else 'give the final approval of' end, v_block, public.payroll_run_alternates_text(v_run.id, v_stage, auth.uid())
        using errcode = '42501', hint = 'payroll_conflict';
    end if;
    v_now := public.payroll_run_version(v_run.id);
    if v_intent.version is null or v_intent.version is distinct from v_now then
      raise exception 'This payroll run changed after you opened it. Review the updated figures before deciding. Nothing was saved.' using errcode = 'P0001', hint = 'payroll_version_changed';
    end if;
    if v_stage = 'finance' then
      v_n := case when public.payroll_review_cases_enforced() then public.payroll_run_open_review_count(v_run.id) else 0 end;
      if v_n > 0 then
        raise exception 'This payroll run has % that still need a Finance decision (a joiner, a leaver, a pay change in the period, or On leave or Suspended status). Record an amount or "no salary line" with a reason for each one, then forward it. Nothing was changed.',
          case when v_n = 1 then '1 case' else v_n || ' cases' end using errcode = '23514', hint = 'payroll_open_reviews';
      end if;
      if not exists (select 1 from public.approval_workflow_steps s where s.workflow_id = new.workflow_id and s.step_order > new.step_order and s.approver_type = 'role:ceo') then
        raise exception 'This company''s payroll approval route does not lead to a CEO or CTO after the Finance check, so the run was not forwarded. Nothing was changed. It needs the administrator.' using errcode = '23514';
      end if;
      if not exists (select 1 from public.payroll_run_eligible(v_run.id, 'executive') e where e.user_id <> auth.uid()) then
        raise exception 'This payroll run cannot go forward yet: no CEO or CTO of this company can give the final approval (it is never given by the person who prepared, submitted or checked the run, or whose own pay it changes). A System Administrator can give the CEO or CTO role to an alternate in People & Access, HR roles. Nothing was changed; the run stays with Finance.'
          using errcode = '42501', hint = 'payroll_no_reviewer';
      end if;
      -- (the Finance check itself, with the version checked, is stamped on the run by payroll_run_roles_guard in the status change that follows)
      -- the executive step is first shown to somebody who may decide it (resolve_approver_for_company, above, reads this)
      -- (left out: the preparer, the submitter, this Finance person, and any executive who cannot approve this run)
      perform set_config('app.approver_exclude', concat_ws(',', v_run.generated_by, v_run.submitted_by, auth.uid(),
        (select string_agg(h.user_id::text, ',') from public.payroll_role_holders(v_run.company_id, array['ceo', 'cto']::app_role[]) h
          where public.payroll_run_actor_block(v_run.id, 'executive', h.user_id) is not null)), true);
    elsif v_run.checked_version is not null and v_run.checked_version is distinct from v_now then
      raise exception 'This payroll run changed after Finance checked it, so it cannot be approved as it stands. Return it with a reason so that HR prepares it again. Nothing was changed.'
        using errcode = '23514', hint = 'payroll_version_changed';
    end if;
  end if;
  delete from public.payroll_decision_intents i where i.approval_id = new.id;
  return new;
end;
$$;
drop trigger if exists approvals_payroll_run_route_guard on public.approvals;
create trigger approvals_payroll_run_route_guard
  before update of decision on public.approvals
  for each row execute function public.approval_payroll_run_route_guard();

-- (g) SUBMIT. Successor of submit_payroll_run (20270125000200). Still one transaction: the status move and the first step succeed or fail
-- together. What changed: an HR Admin of the company submits (the earlier function ran as the Finance person who prepared the run); the
-- submitter is recorded; open Finance review cases no longer stop the submission (they are Finance's to decide on the submitted run, and
-- they stop the forward to the executive instead); and the step goes to a Finance person who neither prepared nor submitted the run. With
-- nobody eligible nothing is sent and the message says who can arrange it. Now SECURITY DEFINER (HR has no direct write to a run), so the
-- checks the earlier form left to the row policies are made here. Answers as before: 'submitted' or 'already_submitted'.
create or replace function public.submit_payroll_run(p_run_id uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run public.payroll_export_runs%rowtype;
  v_first uuid;
  v_workflow uuid;
  v_recover boolean := false;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Payroll run not found, or it is not yours to submit.' using errcode = 'P0002';
  end if;
  select * into v_run from public.payroll_export_runs r where r.id = p_run_id for update;
  if not found or not (public.has_role('hr_admin'::app_role, v_run.company_id) or public.has_role('finance'::app_role, v_run.company_id)
                       or public.has_role('ceo'::app_role, v_run.company_id) or public.has_role('cto'::app_role, v_run.company_id)) then
    raise exception 'Payroll run not found, or it is not yours to submit.' using errcode = 'P0002';
  end if;
  if not public.has_role('hr_admin'::app_role, v_run.company_id) then
    raise exception 'A payroll run is submitted to Finance by an HR Admin of the company. Nothing was changed.' using errcode = '42501';
  end if;

  if v_run.status in ('submitted', 'pending_approval') then
    if exists (select 1 from public.approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id and a.decision = 'pending') then
      return 'already_submitted';
    end if;
    if v_run.status = 'submitted' and not exists (select 1 from public.approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id) then
      v_recover := true;   -- a run found submitted with no step at all (a lost reply of an earlier build): routed now, at HR's explicit request
    else
      raise exception 'This payroll run is marked % but no approval step is open for it. Nothing was changed. It needs the administrator.', replace(v_run.status::text, '_', ' ') using errcode = '23514';
    end if;
  elsif v_run.status <> 'draft' then
    raise exception 'This payroll run is no longer a draft (status: %), so it cannot be submitted again. Reload the page to see where it stands.', replace(v_run.status::text, '_', ' ') using errcode = '23514';
  end if;

  -- The Finance person who will check it: not the preparer, not the submitter (the person is compared, whatever roles they hold).
  select e.user_id into v_first from public.payroll_run_eligible(p_run_id, 'finance') e where e.user_id <> auth.uid() limit 1;
  if v_first is null then
    if not exists (select 1 from public.payroll_role_holders(v_run.company_id, array['finance']::app_role[])) then
      raise exception 'Nobody holds the Finance role for this company, so this payroll run cannot be submitted. A System Administrator can give that role in People & Access, HR roles. Nothing was sent; the draft is kept.' using errcode = '42501', hint = 'payroll_no_reviewer';
    elsif v_run.generated_by <> auth.uid() and exists (select 1 from public.payroll_role_holders(v_run.company_id, array['finance']::app_role[]) h where h.user_id = v_run.generated_by) then
      raise exception 'This draft was prepared by a Finance person, and nobody else in Finance can check it for this company. Delete this draft and start the period again so that HR is the preparer, or ask a System Administrator to give the Finance role to an alternate in People & Access, HR roles. Nothing was sent; the draft is kept.' using errcode = '42501', hint = 'payroll_no_reviewer';
    elsif exists (select 1 from public.payroll_role_holders(v_run.company_id, array['finance']::app_role[]) h where h.user_id = auth.uid()) then
      raise exception 'This payroll run needs a second authorised Finance person for this company to check it, and you are the only one (the Finance check is never given by the person who prepared or submitted the run). Nothing was sent; the draft is kept. A System Administrator can give that role for this company to an alternate in People & Access, HR roles.' using errcode = '42501', hint = 'payroll_no_reviewer';
    else
      raise exception 'Nobody in Finance can check this payroll run for this company at the moment (the Finance check is never given by the person who prepared or submitted the run, or whose own pay it changes). Nothing was sent; the draft is kept. A System Administrator can give the Finance role for this company to an alternate in People & Access, HR roles.' using errcode = '42501', hint = 'payroll_no_reviewer';
    end if;
  end if;

  if v_recover then
    update public.payroll_export_runs set submitted_by = auth.uid(), submitted_at = now() where id = p_run_id and submitted_by is null;   -- a run submitted before this rule records who routed it; one already recorded is left as it is
  else
    update public.payroll_export_runs set status = 'submitted', submitted_by = auth.uid(), submitted_at = now(),
           finance_checked_by = null, finance_checked_at = null, checked_version = null
     where id = p_run_id and status = 'draft';
  end if;
  -- The first step is opened here, for the Finance person found above. (create_initial_approval, 20270126000700, answers only the person
  -- who PREPARED a run, and HR may submit a run a colleague prepared; it is not edited and not called.) The route is the company's own
  -- payroll workflow, read the way that function reads it; the guards on a new payroll step (run status, authorisation, the leave
  -- encashment hold, the completed check) apply to this insert as to any other.
  select w.id into v_workflow from public.approval_workflows w
   where w.company_id = v_run.company_id and w.entity_type = 'payroll_export_run' and w.is_active = true order by w.created_at asc limit 1;
  if v_workflow is null or (select s.approver_type from public.approval_workflow_steps s where s.workflow_id = v_workflow and s.step_order = 1) is distinct from 'role:finance' then
    raise exception 'This company''s payroll approval route is not set up as Finance, then CEO or CTO, so the run cannot be submitted. Nothing was changed. It needs the administrator.' using errcode = '23514';
  end if;
  insert into public.approvals (entity_type, entity_id, workflow_id, step_order, approver_id, decision)
  values ('payroll_export_run', p_run_id, v_workflow, 1, v_first, 'pending');
  return 'submitted';
end;
$$;

-- (h) PREPARE A DECISION (see (f)).
--   p_stage     'finance' (the check) or 'executive' (the final approval): the step the person believes they are deciding. A dual-role
--               person says which; a step that has moved on is never decided by mistake.
--   p_decision  'approved' (Finance: forward to the executive; executive: final approval) or 'rejected' (return to HR, reason required).
--   p_version   the version on the person's screen (payroll_run_state). Required to approve.
-- Answers {"approval_id": ..., "replayed": false}: the person then calls decide_leave_approval for that step, and the guard checks again.
-- When the person has ALREADY made this same decision on this step (a second press, a lost reply), it answers {"replayed": true} with the
-- first result and nothing is to be done. When somebody else decided the step, it says who and when. One valid decision wins: the step and
-- the run are locked by the decision itself, so of two people (or two tabs) the second finds the step decided.
create or replace function public.payroll_decide_prepare(p_run_id uuid, p_stage text, p_decision text, p_reason text, p_version text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run public.payroll_export_runs%rowtype;
  v_a public.approvals%rowtype;
  v_done record;
  v_aid uuid;
  v_type text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_block text;
  v_n integer;
  v_missing constant text := 'Payroll run not found, or it is not yours to decide.';
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception '%', v_missing using errcode = 'P0002';
  end if;
  if p_stage is null or p_stage not in ('finance', 'executive') or p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception 'Choose what to decide.' using errcode = '22023';
  end if;
  select r.* into v_run from public.payroll_export_runs r where r.id = p_run_id;
  if not found or not (case when p_stage = 'finance' then public.has_role('finance'::app_role, v_run.company_id)
                            else public.has_role('ceo'::app_role, v_run.company_id) or public.has_role('cto'::app_role, v_run.company_id) end) then
    raise exception '%', v_missing using errcode = 'P0002';
  end if;
  -- Locks in the order the decision function takes them: the step, then the run.
  select a.id into v_aid from public.approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id and a.decision = 'pending' order by a.step_order limit 1;
  if v_aid is not null then
    perform 1 from public.approvals a where a.id = v_aid for update;
  end if;
  select r.* into v_run from public.payroll_export_runs r where r.id = p_run_id for update;
  select a.* into v_a from public.approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id and a.decision = 'pending' order by a.step_order limit 1 for update;
  if v_a.id is not null then
    select s.approver_type into v_type from public.approval_workflow_steps s where s.workflow_id = v_a.workflow_id and s.step_order = v_a.step_order;
  end if;

  if v_a.id is null or v_run.status::text <> (case when p_stage = 'finance' then 'submitted' else 'pending_approval' end)
     or v_type is distinct from (case when p_stage = 'finance' then 'role:finance' else 'role:ceo' end) then
    -- Nothing of this stage is waiting. A repeat of the person's own decision answers with it; anything else says who decided.
    select a.approver_id, a.decision::text as decision, a.decided_at, coalesce(nullif(btrim(p.full_name), ''), 'someone else') as name into v_done
      from public.approvals a join public.approval_workflow_steps s on s.workflow_id = a.workflow_id and s.step_order = a.step_order
      left join public.profiles p on p.id = a.approver_id
     where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id and a.decision <> 'pending'
       and s.approver_type = (case when p_stage = 'finance' then 'role:finance' else 'role:ceo' end)
     order by a.decided_at desc limit 1;
    if found and v_done.approver_id = auth.uid() and v_done.decision = p_decision then
      return jsonb_build_object('run_id', p_run_id, 'stage', p_stage, 'decision', p_decision, 'status', v_run.status, 'decided_at', v_done.decided_at, 'replayed', true);
    end if;
    if found then
      raise exception 'This step of the payroll run was already decided: % by % on %. Nothing was changed. Refresh to see where the run stands.',
        case when v_done.decision = 'approved' then (case when p_stage = 'finance' then 'checked and forwarded' else 'approved' end) else 'returned' end,
        v_done.name, to_char(v_done.decided_at at time zone 'UTC', 'DD Mon YYYY HH24:MI "UTC"') using errcode = 'P0001', hint = 'payroll_already_decided';
    end if;
    if v_a.id is not null and v_type not in ('role:finance', 'role:ceo') then
      raise exception 'This company''s payroll approval route has a step this page does not know (%). Nothing was changed. It needs the administrator.', v_type using errcode = '23514';
    end if;
    raise exception 'This payroll run is not waiting for % (status: %). Nothing was changed. Refresh to see where it stands.',
      case when p_stage = 'finance' then 'the Finance check' else 'the executive decision' end, replace(v_run.status::text, '_', ' ') using errcode = '23514', hint = 'payroll_not_waiting';
  end if;

  if p_decision = 'rejected' then
    if v_reason is null or length(v_reason) < 3 then
      raise exception 'Give the reason for returning this payroll run. HR reads it on the run.' using errcode = '22023';
    end if;
  else
    v_block := public.payroll_run_actor_block(p_run_id, p_stage, auth.uid());
    if v_block is not null then
      raise exception 'You cannot % this payroll run: %. % You can still return it with a reason. Nothing was changed.',
        case when p_stage = 'finance' then 'give the Finance check on' else 'give the final approval of' end, v_block, public.payroll_run_alternates_text(p_run_id, p_stage, auth.uid())
        using errcode = '42501', hint = 'payroll_conflict';
    end if;
    if p_version is null or p_version is distinct from public.payroll_run_version(p_run_id) then
      raise exception 'This payroll run changed after you opened it. Review the updated figures before deciding. Nothing was saved.' using errcode = 'P0001', hint = 'payroll_version_changed';
    end if;
    v_n := public.leave_pay_findings_holding(v_run.company_id, v_run.period_year, v_run.period_month);
    if v_n > 0 then
      raise exception 'This payroll run is on hold: Finance recorded % for this month that is not settled. Open Approvals, "Leave pay differences", to see it. A run still with Finance or the executive is returned and prepared again; an approved run is released there with a reason. Nothing was changed.',
        case when v_n = 1 then 'a leave pay difference' else v_n || ' leave pay differences' end using errcode = '23514', hint = 'leave_pay_difference';
    end if;
    if p_stage = 'finance' then
      v_n := case when public.payroll_review_cases_enforced() then public.payroll_run_open_review_count(p_run_id) else 0 end;
      if v_n > 0 then
        raise exception 'This payroll run has % that still need a Finance decision (a joiner, a leaver, a pay change in the period, or On leave or Suspended status). Record an amount or "no salary line" with a reason for each one, then forward it. Nothing was changed.',
          case when v_n = 1 then '1 case' else v_n || ' cases' end using errcode = '23514', hint = 'payroll_open_reviews';
      end if;
      v_n := public.leave_payroll_open_finance_reviews(v_run.company_id, v_run.period_year, v_run.period_month);
      if v_n > 0 then
        raise exception 'This payroll run cannot go to the executive yet: % for this month still waiting for a Finance review. Decide them in Approvals first. Nothing was changed.',
          case when v_n = 1 then '1 leave request is' else v_n || ' leave requests are' end using errcode = '23514', hint = 'leave_review_waiting';
      end if;
      if not exists (select 1 from public.payroll_run_eligible(p_run_id, 'executive') e where e.user_id <> auth.uid()) then
        raise exception 'This payroll run cannot go forward yet: no CEO or CTO of this company can give the final approval (it is never given by the person who prepared, submitted or checked the run, or whose own pay it changes). A System Administrator can give the CEO or CTO role to an alternate in People & Access, HR roles. Nothing was changed; the run stays with Finance.'
          using errcode = '42501', hint = 'payroll_no_reviewer';
      end if;
    elsif v_run.checked_version is not null and v_run.checked_version is distinct from p_version then
      raise exception 'This payroll run changed after Finance checked it, so it cannot be approved as it stands. Return it with a reason so that HR prepares it again. Nothing was changed.'
        using errcode = '23514', hint = 'payroll_version_changed';
    end if;
  end if;

  -- The person deciding is the person recorded on the step; their intent is kept for ten minutes.
  if v_a.approver_id is distinct from auth.uid() then
    update public.approvals set approver_id = auth.uid() where id = v_a.id;
  end if;
  delete from public.payroll_decision_intents i where i.created_at < now() - interval '1 day';
  insert into public.payroll_decision_intents (approval_id, user_id, run_id, stage, decision, version)
  values (v_a.id, auth.uid(), p_run_id, p_stage, p_decision, p_version)
  on conflict (approval_id, user_id) do update set stage = excluded.stage, decision = excluded.decision, version = excluded.version, created_at = now();
  return jsonb_build_object('run_id', p_run_id, 'stage', p_stage, 'decision', p_decision, 'approval_id', v_a.id, 'replayed', false);
end;
$$;

-- (i) WHERE A RUN STANDS, for the people who may read it (the roles of payroll_runs_select, in an active session): who did what and when,
-- what is waiting, who can act next, the totals by currency, the version, and what the reader themselves may do. Reads only.
create or replace function public.payroll_run_state(p_run_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_run public.payroll_export_runs%rowtype;
  v_stage text;
  v_hr boolean; v_fin boolean; v_exec boolean;
  v_pending record;
  v_version text;
  v_open integer; v_leave integer; v_changed integer; v_material integer; v_holds integer;
  v_block text;
begin
  select * into v_run from public.payroll_export_runs r where r.id = p_run_id;
  if auth.uid() is null or not found or not public.pay_session_active() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  v_hr := public.has_role('hr_admin'::app_role, v_run.company_id);
  v_fin := public.has_role('finance'::app_role, v_run.company_id);
  v_exec := public.has_role('ceo'::app_role, v_run.company_id) or public.has_role('cto'::app_role, v_run.company_id);
  if not (v_hr or v_fin or v_exec) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select a.id, a.approver_id, s.approver_type into v_pending
    from public.approvals a left join public.approval_workflow_steps s on s.workflow_id = a.workflow_id and s.step_order = a.step_order
   where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id and a.decision = 'pending' order by a.step_order limit 1;
  v_stage := case
    when v_run.status = 'draft' then 'draft'
    when v_run.status = 'submitted' and v_pending.id is null then 'unrouted'
    when v_run.status = 'submitted' and v_pending.approver_type = 'role:finance' then 'finance'
    when v_run.status = 'pending_approval' and v_pending.approver_type = 'role:ceo' then 'executive'
    when v_run.status in ('submitted', 'pending_approval') then 'needs_administrator'
    when v_run.status = 'approved' and v_run.sent_at is null then 'approved'
    when v_run.status = 'approved' then 'sent'
    else v_run.status::text end;
  v_version := public.payroll_run_version(p_run_id);
  v_open := public.payroll_run_open_review_count(p_run_id);
  v_leave := public.leave_payroll_open_finance_reviews(v_run.company_id, v_run.period_year, v_run.period_month);
  v_holds := case when v_run.sent_at is null and v_run.status::text not in ('rejected', 'cancelled') then public.leave_pay_findings_holding(v_run.company_id, v_run.period_year, v_run.period_month) else 0 end;
  if v_run.status in ('draft', 'submitted', 'pending_approval') then
    select count(*)::int, count(*) filter (where c.material)::int into v_changed, v_material from public.payroll_run_changed_cases(p_run_id) c;
  end if;
  v_block := case when v_stage in ('finance', 'executive') then public.payroll_run_actor_block(p_run_id, v_stage, auth.uid()) end;
  return jsonb_build_object(
    'run_id', v_run.id, 'status', v_run.status, 'stage', v_stage, 'version', v_version,
    'period_year', v_run.period_year, 'period_month', v_run.period_month, 'company_id', v_run.company_id,
    'company', (select c.legal_name from public.companies c where c.id = v_run.company_id),
    'prepared_by', (select p.full_name from public.profiles p where p.id = v_run.generated_by), 'prepared_at', v_run.generated_at,
    'submitted_by', (select p.full_name from public.profiles p where p.id = v_run.submitted_by), 'submitted_at', v_run.submitted_at,
    'finance_checked_by', (select p.full_name from public.profiles p where p.id = v_run.finance_checked_by), 'finance_checked_at', v_run.finance_checked_at,
    'changed_since_finance_check', v_run.checked_version is not null and v_run.status = 'pending_approval' and v_run.checked_version is distinct from v_version,
    'authorised_by', (select p.full_name from public.profiles p where p.id = v_run.authorized_by), 'authorised_at', v_run.authorized_at,
    'sent_by', (select p.full_name from public.profiles p where p.id = v_run.sent_by), 'sent_at', v_run.sent_at,
    'lines_checked_at', v_run.lines_checked_at,
    'open_review_cases', v_open, 'leave_reviews_waiting', v_leave, 'leave_pay_holds', v_holds,
    'carried_issues', case when v_run.status in ('draft', 'submitted', 'pending_approval') then (select count(*)::int from public.payroll_run_carried_issues(p_run_id)) else 0 end, 'changed_cases', coalesce(v_changed, 0), 'material_changes', coalesce(v_material, 0),
    'totals', coalesce((select jsonb_agg(jsonb_build_object('currency', t.currency, 'total', t.total, 'lines', t.n, 'people', t.people) order by t.currency)
                          from (select l.currency, sum(l.amount) as total, count(*) as n, count(distinct l.employee_id) as people from public.payroll_export_lines l
                                 where l.run_id = p_run_id and not (l.component_code = 'leave_encashment' or l.source_reference_type is not distinct from 'leave_ledger') group by l.currency) t), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object(
                             'step', case s.approver_type when 'role:finance' then 'finance' when 'role:ceo' then 'executive' else coalesce(s.approver_type, 'step ' || a.step_order) end,
                             'decision', a.decision, 'person', (select p.full_name from public.profiles p where p.id = a.approver_id), 'decided_at', a.decided_at,
                             'reason', case when a.decision = 'rejected' then a.comments end) order by a.step_order, a.created_at)
                           from public.approvals a left join public.approval_workflow_steps s on s.workflow_id = a.workflow_id and s.step_order = a.step_order
                          where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id), '[]'::jsonb),
    'next_people', case when v_stage in ('finance', 'executive') then coalesce((select jsonb_agg(e.full_name) from public.payroll_run_eligible(p_run_id, v_stage) e), '[]'::jsonb)
                        when v_stage = 'draft' then coalesce((select jsonb_agg(e.full_name) from public.payroll_run_eligible(p_run_id, 'finance') e where e.user_id <> auth.uid() or not v_hr), '[]'::jsonb)
                        else '[]'::jsonb end,
    'replaces_run_id', v_run.replaces_run_id,
    'replaced_by_run_id', (select r2.id from public.payroll_export_runs r2 where r2.replaces_run_id = v_run.id),
    'viewer', jsonb_build_object(
      'is_hr', v_hr, 'is_finance', v_fin, 'is_executive', v_exec,
      'can_prepare', v_hr and v_stage = 'draft',
      'can_submit', v_hr and v_stage in ('draft', 'unrouted'),
      'can_record_review', v_fin and (v_stage = 'draft' or (v_stage = 'finance' and v_run.generated_by <> auth.uid() and v_run.submitted_by is distinct from auth.uid())),
      'can_decide', (v_stage = 'finance' and v_fin) or (v_stage = 'executive' and v_exec),
      'can_approve', ((v_stage = 'finance' and v_fin) or (v_stage = 'executive' and v_exec)) and v_block is null,
      'approve_blocked_because', case when (v_stage = 'finance' and v_fin) or (v_stage = 'executive' and v_exec) then v_block end,
      'alternates', case when v_block is not null and ((v_stage = 'finance' and v_fin) or (v_stage = 'executive' and v_exec)) then public.payroll_run_alternates_text(p_run_id, v_stage, auth.uid()) end,
      'can_replace', v_hr and v_run.status = 'rejected',
      'can_export', v_run.status = 'approved',
      'can_mark_sent', v_fin and v_run.status = 'approved' and v_run.sent_at is null));
end;
$$;

-- The runs waiting for the signed-in person's role, for Approvals: a Finance person sees the runs waiting for the Finance check, a CEO or
-- CTO the runs waiting for the executive decision, of their companies. BOTH executives see the same run. Whether this person may approve
-- it (or only return it, and why) is said per run. Reads only; a failure is an error, never an empty list.
create or replace function public.payroll_runs_to_decide()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(public.payroll_run_state(x.id) order by x.period_year, x.period_month, x.id)
      from (select r.id, r.period_year, r.period_month from public.payroll_export_runs r
             where (r.status = 'submitted' and public.has_role('finance'::app_role, r.company_id)
                    and exists (select 1 from public.approvals a join public.approval_workflow_steps s on s.workflow_id = a.workflow_id and s.step_order = a.step_order
                                 where a.entity_type = 'payroll_export_run' and a.entity_id = r.id and a.decision = 'pending' and s.approver_type = 'role:finance'))
                or (r.status = 'pending_approval' and (public.has_role('ceo'::app_role, r.company_id) or public.has_role('cto'::app_role, r.company_id))
                    and exists (select 1 from public.approvals a join public.approval_workflow_steps s on s.workflow_id = a.workflow_id and s.step_order = a.step_order
                                 where a.entity_type = 'payroll_export_run' and a.entity_id = r.id and a.decision = 'pending' and s.approver_type = 'role:ceo'))
             limit 200) x), '[]'::jsonb);
end;
$$;

-- (j) row policies. HR Admin starts a draft and deletes one; a Finance person can still delete a draft they prepared themselves before this
-- rule. Lines stay Finance's to write on a draft (the generator and the review decision write the rest); HR has no line policy at all.
drop policy if exists payroll_runs_insert on public.payroll_export_runs;
create policy payroll_runs_insert on public.payroll_export_runs for insert
  with check (has_role('hr_admin', company_id) and status = 'draft');
drop policy if exists payroll_runs_delete_finance on public.payroll_export_runs;
drop policy if exists payroll_runs_delete_draft on public.payroll_export_runs;
create policy payroll_runs_delete_draft on public.payroll_export_runs for delete
  using (status = 'draft' and (has_role('hr_admin', company_id) or (has_role('finance', company_id) and generated_by = auth.uid())));

-- =====================================================================================================================
-- B8. ROW 96 PRIVILEGES, PARTS A AND B, STATED ONCE (round 2, QA section 3)
-- =====================================================================================================================
-- Owner-reported hosted default: a NEW function is executable by anon, authenticated and service_role, and a NEW table carries every
-- privilege for those three roles, unless the migration takes them away. "revoke ... from public, anon" alone therefore leaves a helper
-- callable by signed-in people and by the service role. This block is the one place that says who may use each object row 96 creates,
-- and it sets exactly that, whatever the defaults were. The statements next to each object above stay as they were; this block decides.
--
--   OWNER ONLY (no API role, the service role included; they are reached only from inside the functions below or as triggers):
--     part A  fss_period_start, fss_viewer, fss_person, fss_collect, fss_fingerprint, fss_changed_keys, fss_evaluate, fss_version_json,
--             fss_open_step, final_settlement_statements_guard (trigger), settlement_method_validations_guard (trigger)
--     part B  payroll_run_open_review_count, payroll_run_inclusion_facts, payroll_run_changed_cases, payroll_run_review_guard (trigger),
--             payroll_line_actor_and_own_guard (trigger), payroll_run_assert_checked, payroll_run_protected_columns_guard (trigger),
--             payroll_run_period_guard (trigger), approval_payroll_run_checked_guard (trigger), payroll_run_version, payroll_role_holders,
--             payroll_run_personal_change, payroll_run_actor_block, payroll_run_eligible, payroll_run_alternates_text,
--             payroll_run_roles_guard (trigger), approval_payroll_run_route_guard (trigger)
--   SIGNED-IN PEOPLE ONLY (each function checks the person, the company and the role itself; none works without a signed-in person, so the
--   service role is not given them):
--     part A  final_settlement_view, final_settlement_save, final_settlement_finance_check, final_settlement_approve,
--             final_settlement_reopen, settlement_method_validation_record, settlement_method_validation_withdraw
--     part B  payroll_record_review_decision, payroll_reconciliation_export, claim_payroll_positions, payroll_run_changes_since_check,
--             payroll_replace_rejected_run, submit_payroll_run (successor, B10), payroll_decide_prepare, payroll_run_state, payroll_runs_to_decide
--   SIGNED-IN PEOPLE AND THE SERVICE ROLE (the one exception):
--     generate_payroll_export_lines   it existed before row 96 and the service role could call it; row 96 takes it from the signed-out
--                                     role only (FOUND-05) and leaves the service role as it was found. No job in the repository calls it.
--     payroll_refresh_run_inclusions  the generator runs as its caller and calls this first, so the same two roles need it. With no
--                                     signed-in person it re-checks a DRAFT only and writes no line.
--   TABLES
--     final_settlement_statements, settlement_method_validations   no privilege for PUBLIC, anon or authenticated
--     payroll_run_inclusions, payroll_run_exports                  authenticated: SELECT only (row security decides which rows); no
--                                                                  INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER; PUBLIC and anon: nothing
--     The service role's table privileges are left as the project gives them (it is the server's own role and bypasses row security on
--     every table by design); nothing in row 96 uses it. hrb1_r96a_20 and hrb1_r96b_20 report what it holds as information.
do $privileges$
declare
  v_service boolean := exists (select 1 from pg_roles where rolname = 'service_role');
  v_sig text;
  v_owner_only constant text[] := array[
    'public.fss_period_start(uuid)', 'public.fss_viewer(uuid)', 'public.fss_person(uuid)', 'public.fss_collect(uuid)', 'public.fss_fingerprint(jsonb)',
    'public.fss_changed_keys(jsonb, jsonb)', 'public.fss_evaluate(jsonb)', 'public.fss_version_json(public.final_settlement_statements)', 'public.fss_open_step(uuid)',
    'public.final_settlement_statements_guard()', 'public.settlement_method_validations_guard()',
    'public.payroll_run_open_review_count(uuid)', 'public.payroll_run_inclusion_facts(uuid)', 'public.payroll_run_changed_cases(uuid)', 'public.payroll_run_carried_due(uuid)', 'public.payroll_run_carried_issues(uuid)',
    'public.payroll_run_review_guard()', 'public.payroll_line_actor_and_own_guard()', 'public.payroll_line_carried_lock()',
    'public.payroll_run_assert_checked(uuid)', 'public.payroll_run_protected_columns_guard()', 'public.payroll_run_period_guard()',
    'public.approval_payroll_run_checked_guard()',
    'public.payroll_review_cases_enforced()', 'public.payroll_run_version(uuid)', 'public.payroll_role_holders(uuid, app_role[])', 'public.payroll_run_personal_change(uuid, uuid)',
    'public.payroll_run_actor_block(uuid, text, uuid)', 'public.payroll_run_eligible(uuid, text)', 'public.payroll_run_alternates_text(uuid, text, uuid)',
    'public.payroll_run_roles_guard()', 'public.approval_payroll_run_route_guard()'];
  v_signed_in constant text[] := array[
    'public.final_settlement_view(uuid)', 'public.final_settlement_save(uuid, text, text)', 'public.final_settlement_finance_check(uuid, text)',
    'public.final_settlement_approve(uuid)', 'public.final_settlement_reopen(uuid, text)',
    'public.settlement_method_validation_record(uuid, text, text, boolean, text, text, text, numeric, date, text, text, date)',
    'public.settlement_method_validation_withdraw(uuid, text)',
    'public.payroll_record_review_decision(uuid, uuid, text, numeric, text)', 'public.payroll_reconciliation_export(uuid)',
    'public.claim_payroll_positions(uuid[])', 'public.payroll_run_changes_since_check(uuid)', 'public.payroll_replace_rejected_run(uuid)',
    'public.submit_payroll_run(uuid)', 'public.payroll_decide_prepare(uuid, text, text, text, text)', 'public.payroll_run_state(uuid)', 'public.payroll_runs_to_decide()'];
  v_with_service constant text[] := array['public.generate_payroll_export_lines(uuid)', 'public.payroll_refresh_run_inclusions(uuid)'];
begin
  foreach v_sig in array v_owner_only || v_signed_in loop
    execute format('revoke all on function %s from public, anon, authenticated', v_sig);
    if v_service then execute format('revoke all on function %s from service_role', v_sig); end if;
  end loop;
  foreach v_sig in array v_signed_in loop
    execute format('grant execute on function %s to authenticated', v_sig);
  end loop;
  foreach v_sig in array v_with_service loop
    execute format('revoke all on function %s from public, anon', v_sig);
    execute format('grant execute on function %s to authenticated', v_sig);
  end loop;
  if v_service then
    grant execute on function public.payroll_refresh_run_inclusions(uuid) to service_role;   -- the generator's own access is left as found (see B2)
  end if;

  revoke all on table public.final_settlement_statements, public.settlement_method_validations from public, anon, authenticated;
  revoke all on table public.payroll_run_inclusions, public.payroll_run_exports, public.payroll_decision_intents from public, anon, authenticated;
  if v_service then revoke all on table public.payroll_decision_intents from service_role; end if;
  grant select on table public.payroll_run_inclusions, public.payroll_run_exports to authenticated;
end
$privileges$;

commit;
