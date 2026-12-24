-- HR Batch 1, row 97: policy closeout (24 December 2026, Stage 6). ONE FILE, ONE TRANSACTION. Additive and repeatable (create or replace, if not exists,
-- drop-then-create of the policies and triggers it owns). It follows row 96 (20270126000800) and changes nothing of rows 89 to 96 on disk.
--   1. An approved, UNSENT payroll run with a known or uncertain leave pay difference is sent as approved only by a founder-approved EXCEPTION
--      (Finance requests with a reason, a CEO or CTO whose grant has NO company and NO country, approves once). A trigger makes this hold on EVERY path,
--      the earlier leave_pay_finding_resolve 'release_as_approved' included (it is not changed: its update is refused unless an exception covers it).
--   4. The FULL reconciliation file (payroll_reconciliation_export and the stored export rows) is taken by active Finance of the run's company and the
--      founders only. An HR Admin grant alone, a manager title, or a CEO or CTO title for one company alone no longer is enough.
--   6. Provisional Annual Leave: the days on record covering a request is no longer enough for the final approval. HR's confirmation of the balance
--      is required first (leave_advance_recheck state 'confirmation_needed'; the ledger guard refuses and keeps the request).
-- No role, no grant, no setting and no row of a staff balance or confirmation is created or changed. Nothing is switched on.
begin;

-- =====================================================================================================================================
-- PART 1 (decision 1): an approved, UNSENT payroll run that still has a known or uncertain leave pay difference may be sent as approved
-- only by an EXCEPTION. Finance requests it with a reason; either founder (a CEO or CTO grant that is not tied to one company) approves
-- it once. One approval is enough. The payroll approval of the run is not that authority.
-- =====================================================================================================================================

-- The founders: the CEO and the CTO for ALL companies and ALL countries, the one definition row 95 already uses (leave_is_global_executive: a grant
-- with no company AND no country). A CEO or CTO grant that names a company, or a country (even the run's own), is never a founder. The person is
-- active, not revoked, and has not left (the same eligibility test as row 95's leave_other_global_executive). No name or ID is written here.
create or replace function public.payroll_user_is_global_executive(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_user_id is not null
     and exists (select 1 from public.user_roles ur
                  where ur.user_id = p_user_id and ur.role in ('ceo'::app_role, 'cto'::app_role) and ur.revoked_at is null
                    and ur.company_id is null and ur.country_code is null)
     and not exists (select 1 from public.employees e2 where e2.user_id = p_user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))
     and exists (select 1 from public.profiles pr where pr.id = p_user_id and pr.is_active and pr.account_status <> 'deactivated');
$$;
revoke all on function public.payroll_user_is_global_executive(uuid) from public, anon, authenticated;

create or replace function public.payroll_is_founder(p_company_id uuid)

returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null
     and exists (select 1 from public.companies c where c.id = p_company_id)
     and public.payroll_user_is_global_executive(auth.uid())
     and public.pay_session_active();
$$;
-- Read by the row policies below, so the signed-in role needs to execute it; it answers about the caller only.
revoke all on function public.payroll_is_founder(uuid) from public, anon;
grant execute on function public.payroll_is_founder(uuid) to authenticated;

-- The same test for a named person (to list who could decide). Internal.
create or replace function public.payroll_is_founder_user(p_user_id uuid, p_company_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.companies c where c.id = p_company_id) and public.payroll_user_is_global_executive(p_user_id);
$$;
revoke all on function public.payroll_is_founder_user(uuid, uuid) from public, anon, authenticated;

-- Is the person who asked for an exception still someone who may ask (active, not left, Finance of the company)? Internal.
create or replace function public.payroll_exception_requester_eligible(p_user_id uuid, p_company_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_roles ur where ur.user_id = p_user_id and ur.role = 'finance'::app_role and ur.revoked_at is null
                  and (ur.company_id is null or ur.company_id = p_company_id) and ur.country_code is null)
     and not exists (select 1 from public.employees e2 where e2.user_id = p_user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))
     and exists (select 1 from public.profiles pr where pr.id = p_user_id and pr.is_active and pr.account_status <> 'deactivated');
$$;
revoke all on function public.payroll_exception_requester_eligible(uuid, uuid) from public, anon, authenticated;

create table if not exists public.payroll_release_exceptions (
  id            uuid primary key default gen_random_uuid(),
  run_id        uuid not null references public.payroll_export_runs(id),
  company_id    uuid not null references public.companies(id),
  period_year   integer not null,
  period_month  integer not null,
  status        text not null default 'requested' check (status in ('requested', 'approved', 'declined', 'superseded')),
  reason        text not null check (length(btrim(reason)) >= 3),
  basis_key     text not null,
  findings      jsonb not null check (jsonb_typeof(findings) = 'array' and jsonb_array_length(findings) > 0),
  requested_by  uuid not null,
  requested_at  timestamptz not null default now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  superseded_at timestamptz,
  check ((status in ('approved', 'declined')) = (decided_by is not null and decided_at is not null)),
  check ((status = 'superseded') = (superseded_at is not null)),
  check (status <> 'declined' or length(btrim(coalesce(decision_note, ''))) >= 3)
);
create unique index if not exists payroll_release_exceptions_one_open on public.payroll_release_exceptions (run_id) where status = 'requested';
create index if not exists payroll_release_exceptions_run on public.payroll_release_exceptions (run_id, requested_at);
alter table public.payroll_release_exceptions enable row level security;
revoke all on public.payroll_release_exceptions from public, anon, authenticated;
grant select on public.payroll_release_exceptions to authenticated;
drop policy if exists payroll_release_exceptions_select on public.payroll_release_exceptions;
create policy payroll_release_exceptions_select on public.payroll_release_exceptions for select
  using (public.pay_session_active() and (public.has_role('finance'::app_role, company_id) or public.payroll_is_founder(company_id)));

create or replace function public.payroll_release_exceptions_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then raise exception 'A payroll send exception is a record and cannot be deleted.' using errcode = '23514'; end if;
  if tg_op = 'UPDATE' then
    if (new.run_id, new.company_id, new.period_year, new.period_month, new.reason, new.basis_key, new.findings, new.requested_by, new.requested_at)
       is distinct from (old.run_id, old.company_id, old.period_year, old.period_month, old.reason, old.basis_key, old.findings, old.requested_by, old.requested_at) then
      raise exception 'A payroll send exception cannot be edited. Request a new one.' using errcode = '23514';
    end if;
    -- A signed-in person's change goes through the request and decide functions only (they set this switch for their own transaction).
    if auth.uid() is not null and coalesce(current_setting('app.payroll_exception_fn', true), '') <> 'on' then
      raise exception 'A payroll send exception changes only through its request and decision. Nothing was changed.' using errcode = '42501';
    end if;
    if old.status <> 'requested' and new.status is distinct from old.status then
      raise exception 'This payroll send exception was already %. It cannot change.', old.status using errcode = '23514';
    end if;
    if old.status <> 'requested' and (new.decided_by, new.decided_at, new.decision_note) is distinct from (old.decided_by, old.decided_at, old.decision_note) then
      raise exception 'A decision on a payroll send exception cannot be changed.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists payroll_release_exceptions_guard on public.payroll_release_exceptions;
create trigger payroll_release_exceptions_guard before update or delete on public.payroll_release_exceptions for each row execute function public.payroll_release_exceptions_guard();
drop trigger if exists audit_payroll_release_exceptions on public.payroll_release_exceptions;
create trigger audit_payroll_release_exceptions after insert or update on public.payroll_release_exceptions for each row execute function public.write_audit_log();

-- Every path that sets released_at on a pay finding (the old resolver included) now needs an APPROVED exception that names this finding,
-- for this reason, decided by the person recorded as releasing it. A release cannot be undone. A trusted context with no signed-in
-- person (migrations, owner SQL, fixtures) is not second-guessed, the rule every guard of rows 94 to 96 follows.
create or replace function public.leave_pay_findings_release_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.released_at is not null and new.released_at is null then
    raise exception 'A pay finding that was released as approved cannot be un-released. Nothing was changed.' using errcode = '23514', hint = 'release_final';
  end if;
  if new.released_at is not null and old.released_at is null and auth.uid() is not null then
    if not exists (select 1 from public.payroll_release_exceptions x
                    where x.status = 'approved' and x.decided_by is not distinct from new.released_by and x.reason = new.release_reason
                      and x.findings @> jsonb_build_array(jsonb_build_object('finding_id', new.id::text))) then
      raise exception 'A month cannot be released as approved by Finance alone. Finance asks for an exception on the payroll run, and the CEO or the CTO approves it. Nothing was changed.'
        using errcode = '42501', hint = 'release_needs_exception';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists leave_pay_findings_release_guard on public.leave_pay_findings;
create trigger leave_pay_findings_release_guard before update on public.leave_pay_findings for each row execute function public.leave_pay_findings_release_guard();

-- What a decision is bound to: the run (its company, period and the version that was approved), the approved figures, and the exact
-- outstanding findings. Same finding rule as leave_pay_findings_holding. Reads only.
create or replace function public.payroll_release_exception_basis(p_run_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  r public.payroll_export_runs%rowtype;
  v_findings jsonb;
  v_fig text;
begin
  select * into r from public.payroll_export_runs where id = p_run_id;
  if not found then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('finding_id', f.id::text, 'finding', f.finding, 'stated', f.stated, 'employee_id', f.employee_id::text, 'leave_request_id', f.leave_request_id::text) order by f.id), '[]'::jsonb)
    into v_findings
    from public.leave_pay_findings f join public.leave_requests lr on lr.id = f.leave_request_id
   where f.company_id = r.company_id and f.period_year = r.period_year and f.period_month = r.period_month and f.status = 'open'
     and f.finding in ('difference', 'unresolved') and f.released_at is null and lr.deleted_at is null and lr.status::text not in ('rejected', 'cancelled');
  select md5(coalesce(string_agg(l.id::text || '|' || l.employee_id::text || '|' || l.component_code || '|' || l.amount::text || '|' || l.currency, ';' order by l.id), '')) into v_fig
    from public.payroll_export_lines l where l.run_id = p_run_id;
  return jsonb_build_object('run_id', r.id, 'company_id', r.company_id, 'period_year', r.period_year, 'period_month', r.period_month,
    'findings', v_findings, 'figures_key', v_fig,
    'run_key', md5(r.id::text || '|' || r.company_id::text || '|' || r.status::text || '|' || coalesce(r.authorized_at::text, '') || '|' || coalesce(r.authorized_by::text, '') || '|' || v_fig || '|' || v_findings::text));
end;
$$;
revoke all on function public.payroll_release_exception_basis(uuid) from public, anon, authenticated;

-- Is there anybody who could decide this run's exception? (a founder, active, not the requester, not conflicted on the run or the findings)
create or replace function public.payroll_release_exception_deciders(p_run_id uuid, p_requester uuid)
returns integer language sql stable security definer set search_path = public, pg_temp as $$
  select count(distinct ur.user_id)::int
    from public.payroll_export_runs r
    join public.user_roles ur on ur.role in ('ceo'::app_role, 'cto'::app_role) and ur.revoked_at is null and ur.company_id is null and ur.country_code is null
    where r.id = p_run_id and ur.user_id is distinct from p_requester
      and public.payroll_is_founder_user(ur.user_id, r.company_id)
      and public.payroll_run_actor_block(r.id, 'executive', ur.user_id) is null
      and not exists (select 1 from public.leave_pay_findings f join public.employees e on e.id = f.employee_id
                       where f.company_id = r.company_id and f.period_year = r.period_year and f.period_month = r.period_month and f.status = 'open'
                         and f.finding in ('difference', 'unresolved') and f.released_at is null and e.user_id = ur.user_id);
$$;
revoke all on function public.payroll_release_exception_deciders(uuid, uuid) from public, anon, authenticated;

-- REQUEST. Finance of the run's company; the run is approved and not sent; there is an outstanding finding; no leave request still waits
-- for Finance for that month; somebody eligible can decide. A repeat with the same reason answers with the same request; a new reason, or
-- a changed basis, replaces a request that is still open (the old one is kept, as superseded).
create or replace function public.payroll_release_exception_request(p_run_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.payroll_export_runs%rowtype;
  b jsonb;
  x public.payroll_release_exceptions%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_key text;
  v_block text;
  v_new uuid;
  v_missing constant text := 'This payroll run could not be found, or it is not yours to act on.';
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception '%', v_missing using errcode = '42501'; end if;
  select * into r from public.payroll_export_runs where id = p_run_id;
  if not found or not public.has_role('finance'::app_role, r.company_id) then raise exception '%', v_missing using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || r.company_id::text || ':' || r.period_year::text || ':' || r.period_month::text, 0));
  select * into r from public.payroll_export_runs where id = p_run_id for update;
  if length(v_reason) < 3 then raise exception 'Give the reason. Nothing was saved.' using errcode = '22023'; end if;
  if r.status::text <> 'approved' or r.sent_at is not null then
    raise exception 'A send exception is asked for only on a run that is approved and not yet sent. This run is %. Nothing was saved.',
      case when r.sent_at is not null then 'sent' else replace(r.status::text, '_', ' ') end using errcode = '23514', hint = 'release_exception_run_state';
  end if;
  v_block := public.payroll_run_actor_block(r.id, 'finance', auth.uid());
  if v_block is not null then
    raise exception 'You cannot ask for this exception: %. Another Finance person of your company asks. Nothing was saved.', v_block using errcode = '42501', hint = 'release_exception_conflict';
  end if;
  b := public.payroll_release_exception_basis(r.id);
  if jsonb_array_length(b -> 'findings') = 0 then
    raise exception 'No leave pay difference is holding this run, so no exception is needed. Nothing was saved.' using errcode = '23514', hint = 'release_exception_nothing_held';
  end if;
  if exists (select 1 from jsonb_array_elements(b -> 'findings') j
              join public.employees e on e.id = (j ->> 'employee_id')::uuid where e.user_id = auth.uid()) then
    raise exception 'One of the open findings is about your own leave. Another Finance person of your company asks for this exception. Nothing was saved.' using errcode = '42501', hint = 'release_exception_conflict';
  end if;
  if exists (select 1 from jsonb_array_elements(b -> 'findings') j
              join public.leave_pay_findings f on f.id = (j ->> 'finding_id')::uuid where f.hr_decided_by = auth.uid()) then
    raise exception 'You confirmed one of these leaves as HR, so you cannot also ask to send the run as approved as Finance. Another Finance person of your company asks. Nothing was saved.' using errcode = '42501', hint = 'same_person_hr_and_finance';
  end if;
  if public.leave_payroll_open_finance_reviews(r.company_id, r.period_year, r.period_month) > 0 then
    raise exception 'A leave request for this month still waits for a Finance review. Decide it in Approvals first. Nothing was saved.' using errcode = '23514', hint = 'release_exception_open_review';
  end if;
  if public.payroll_release_exception_deciders(r.id, auth.uid()) = 0 then
    raise exception 'Nobody can decide this exception at the moment: it needs the CEO or the CTO (a founder), who is not the person asking and has no conflict on this run. The hold stays. Settle the difference with HR, or check who currently holds the CEO and CTO roles and whether they are free of a conflict on this run. Nothing was saved.'
      using errcode = '23514', hint = 'release_exception_no_executive';
  end if;
  v_key := md5((b ->> 'run_key') || '|' || v_reason);
  select * into x from public.payroll_release_exceptions where run_id = r.id and status = 'requested' for update;
  if found then
    if x.basis_key = v_key and x.requested_by = auth.uid() then
      return jsonb_build_object('exception_id', x.id, 'status', x.status, 'basis_key', x.basis_key, 'replayed', true);
    end if;
    perform set_config('app.payroll_exception_fn', 'on', true);
    update public.payroll_release_exceptions set status = 'superseded', superseded_at = now() where id = x.id;
    perform set_config('app.payroll_exception_fn', 'off', true);
  end if;
  insert into public.payroll_release_exceptions (run_id, company_id, period_year, period_month, reason, basis_key, findings, requested_by)
  values (r.id, r.company_id, r.period_year, r.period_month, v_reason, v_key, b -> 'findings', auth.uid()) returning id into v_new;
  return jsonb_build_object('exception_id', v_new, 'status', 'requested', 'basis_key', v_key, 'replayed', false);
end;
$$;
revoke all on function public.payroll_release_exception_request(uuid, text) from public, anon;
grant execute on function public.payroll_release_exception_request(uuid, text) to authenticated;

-- DECIDE. A founder, not the person who asked, with no conflict on the run or the findings. Under the period lock, the run row and the
-- exception row: the basis is read again and must be the one shown. Approving releases exactly the findings named, as the old resolver did
-- (they STAY OPEN for reconciliation); nothing about the approved or sent figures changes. One approval is enough.
create or replace function public.payroll_release_exception_decide(p_exception_id uuid, p_decision text, p_note text, p_basis_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  x public.payroll_release_exceptions%rowtype;
  r public.payroll_export_runs%rowtype;
  b jsonb;
  v_note text := btrim(coalesce(p_note, ''));
  v_block text;
  v_name text;
  v_missing constant text := 'This exception could not be found, or it is not yours to decide.';
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception '%', v_missing using errcode = '42501'; end if;
  select * into x from public.payroll_release_exceptions where id = p_exception_id;
  if not found or not public.payroll_is_founder(x.company_id) then raise exception '%', v_missing using errcode = '42501'; end if;
  -- An explicit decision, before anything is read for update or written. A null, blank or unknown value is never an approval (a NOT IN test alone lets null through).
  if p_decision is null or p_decision not in ('approved', 'declined') then
    raise exception 'Say whether you approve or decline. Nothing was changed.' using errcode = '22023', hint = 'decision_required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || x.company_id::text || ':' || x.period_year::text || ':' || x.period_month::text, 0));
  select * into r from public.payroll_export_runs where id = x.run_id for update;
  select * into x from public.payroll_release_exceptions where id = p_exception_id for update;
  if x.status in ('approved', 'declined') then
    -- A replay is the SAME decision with the SAME inputs (the basis shown and the note). Anything else is told what was decided and is never reported as a repeat.
    if x.decided_by = auth.uid() and x.status = p_decision and p_basis_key is not distinct from x.basis_key
       and coalesce(nullif(v_note, ''), '') = coalesce(nullif(btrim(x.decision_note), ''), '') then
      return jsonb_build_object('status', x.status, 'replayed', true);
    end if;
    select coalesce(nullif(btrim(p.full_name), ''), 'another person') into v_name from public.profiles p where p.id = x.decided_by;
    raise exception 'This exception was already % by % on %. Nothing was changed. Refresh to see it.', x.status, v_name, to_char(x.decided_at at time zone 'UTC', 'DD Mon YYYY HH24:MI "UTC"')
      using errcode = 'P0001', hint = 'exception_already_decided';
  end if;
  if x.status = 'superseded' then
    raise exception 'This exception was replaced by a newer request. Refresh to see it. Nothing was changed.' using errcode = 'P0001', hint = 'exception_superseded';
  end if;
  if x.requested_by = auth.uid() then
    raise exception 'You asked for this exception, so another person decides it. Nothing was changed.' using errcode = '42501', hint = 'same_person_request_and_decision';
  end if;
  if not public.payroll_exception_requester_eligible(x.requested_by, x.company_id) then
    raise exception 'The person who asked for this exception can no longer ask for it. Another Finance person of the company asks again. Nothing was changed.' using errcode = 'P0001', hint = 'exception_requester_changed';
  end if;
  v_block := public.payroll_run_actor_block(r.id, 'executive', auth.uid());
  if v_block is not null then
    raise exception 'You cannot decide this exception: %. The other founder decides it. Nothing was changed.', v_block using errcode = '42501', hint = 'release_exception_conflict';
  end if;
  if exists (select 1 from jsonb_array_elements(x.findings) j join public.employees e on e.id = (j ->> 'employee_id')::uuid where e.user_id = auth.uid()) then
    raise exception 'One of the open findings is about your own leave, so the other founder decides this exception. Nothing was changed.' using errcode = '42501', hint = 'release_exception_conflict';
  end if;
  if p_decision = 'declined' and length(v_note) < 3 then raise exception 'Give the reason for declining. Nothing was saved.' using errcode = '22023'; end if;
  b := public.payroll_release_exception_basis(r.id);
  if r.status::text <> 'approved' or r.sent_at is not null or p_basis_key is distinct from x.basis_key or md5((b ->> 'run_key') || '|' || x.reason) <> x.basis_key then
    raise exception 'The run or the findings changed after this exception was asked for. Read the updated page before deciding. Nothing was changed.' using errcode = 'P0001', hint = 'exception_basis_changed';
  end if;
  perform set_config('app.payroll_exception_fn', 'on', true);
  if p_decision = 'declined' then
    update public.payroll_release_exceptions set status = 'declined', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = x.id;
    perform set_config('app.payroll_exception_fn', 'off', true);
    return jsonb_build_object('status', 'declined', 'replayed', false);
  end if;
  update public.payroll_release_exceptions set status = 'approved', decided_by = auth.uid(), decided_at = now(), decision_note = nullif(v_note, '') where id = x.id;
  update public.leave_pay_findings f
     set released_by = auth.uid(), released_at = now(), release_reason = x.reason,
         history = f.history || jsonb_build_object('event', 'released as approved by exception', 'by', auth.uid(), 'at', now(), 'reason', x.reason, 'finding', f.finding,
                                                   'requested_by', x.requested_by, 'exception_id', x.id)
   where f.id in (select (j ->> 'finding_id')::uuid from jsonb_array_elements(x.findings) j) and f.released_at is null;
  perform set_config('app.payroll_exception_fn', 'off', true);
  return jsonb_build_object('status', 'approved', 'replayed', false);
end;
$$;
revoke all on function public.payroll_release_exception_decide(uuid, text, text, text) from public, anon;
grant execute on function public.payroll_release_exception_decide(uuid, text, text, text) to authenticated;

-- THE SCREEN. One run's exception state, for HR, Finance and the founders of its company. Names, leave dates and the kind of finding only:
-- no Finance amount of a pay difference, no private note.
create or replace function public.payroll_release_exception_view(p_run_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  r public.payroll_export_runs%rowtype;
  b jsonb;
  x public.payroll_release_exceptions%rowtype;
  v_fin boolean; v_founder boolean; v_hr boolean;
  v_have boolean;      -- an exception record exists (FOUND is reset by later SELECT INTO, so it is kept here)
  v_stale boolean := false;
  v_status text;
  v_can_request boolean := false; v_can_decide boolean := false;
  v_blocked text; v_next text; v_deciders integer;
  v_sent boolean;
  v_outstanding boolean; v_after_approval boolean := false; v_earlier integer;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into r from public.payroll_export_runs where id = p_run_id;
  v_fin := found and public.has_role('finance'::app_role, r.company_id);
  v_hr := found and public.has_role('hr_admin'::app_role, r.company_id);
  v_founder := found and public.payroll_is_founder(r.company_id);
  if not found or not (v_fin or v_hr or v_founder or public.has_role('ceo'::app_role, r.company_id) or public.has_role('cto'::app_role, r.company_id)) then
    raise exception 'This payroll run could not be found.' using errcode = '42501';
  end if;
  b := public.payroll_release_exception_basis(r.id);
  select * into x from public.payroll_release_exceptions where run_id = r.id order by requested_at desc limit 1;
  v_have := found;
  -- A request is stale when the run or its findings changed, or when the person who asked can no longer ask (the founder is then not asked to decide it).
  if v_have and x.status = 'requested' then v_stale := md5((b ->> 'run_key') || '|' || x.reason) <> x.basis_key or not public.payroll_exception_requester_eligible(x.requested_by, x.company_id); end if;
  v_status := case when not v_have then null when v_stale then 'superseded' else x.status end;
  v_sent := r.sent_at is not null;
  v_outstanding := jsonb_array_length(b -> 'findings') > 0;
  -- A new difference after an approved exception: the earlier approval stays as decided and covers only the findings it named (they are released and no longer outstanding).
  v_after_approval := v_have and v_status = 'approved' and v_outstanding and not v_sent;
  select count(*) into v_earlier from public.payroll_release_exceptions where run_id = r.id and status = 'approved';
  v_deciders := public.payroll_release_exception_deciders(r.id, case when v_have and x.status = 'requested' then x.requested_by else auth.uid() end);
  if r.status::text = 'approved' and not v_sent and jsonb_array_length(b -> 'findings') > 0 then
    if v_fin then
      v_blocked := public.payroll_run_actor_block(r.id, 'finance', auth.uid());
      if v_blocked is null and exists (select 1 from jsonb_array_elements(b -> 'findings') j join public.employees e on e.id = (j ->> 'employee_id')::uuid where e.user_id = auth.uid()) then v_blocked := 'an open finding is about your own leave'; end if;
      if v_blocked is null and public.leave_payroll_open_finance_reviews(r.company_id, r.period_year, r.period_month) > 0 then v_blocked := 'a leave request for this month still waits for a Finance review'; end if;
      v_can_request := v_blocked is null and v_deciders > 0 and (v_status is null or v_status in ('declined', 'superseded') or v_after_approval);
    end if;
    if v_founder and v_status = 'requested' and x.requested_by <> auth.uid() then
      v_blocked := public.payroll_run_actor_block(r.id, 'executive', auth.uid());
      if v_blocked is null and exists (select 1 from jsonb_array_elements(x.findings) j join public.employees e on e.id = (j ->> 'employee_id')::uuid where e.user_id = auth.uid()) then v_blocked := 'one of the findings is about your own leave'; end if;
      v_can_decide := v_blocked is null;
    end if;
  end if;
  v_next := case when r.status::text <> 'approved' or v_sent or jsonb_array_length(b -> 'findings') = 0 then null
                 when v_status = 'requested' then 'executive'
                 else 'hr_finance' end;
  return jsonb_build_object(
    'exception', case when not v_have then null else jsonb_build_object(
        'id', x.id, 'status', v_status, 'reason', x.reason, 'requested_at', x.requested_at, 'decided_at', x.decided_at, 'decision_note', x.decision_note, 'basis_key', x.basis_key,
        'requested_by_name', (select coalesce(nullif(btrim(p.full_name), ''), 'A person with no name on record') from public.profiles p where p.id = x.requested_by),
        'decided_by_name', (select coalesce(nullif(btrim(p.full_name), ''), 'A person with no name on record') from public.profiles p where p.id = x.decided_by)) end,
    'findings', coalesce((select jsonb_agg(jsonb_build_object('finding_id', j ->> 'finding_id', 'period', to_char(make_date(r.period_year, r.period_month, 1), 'YYYY-MM'),
                  'employee_name', btrim(e.first_name || ' ' || e.last_name), 'leave_start', lr.start_date, 'leave_end', lr.end_date,
                  'kind', j ->> 'finding', 'note_state', j ->> 'stated') order by lr.start_date, j ->> 'finding_id')
                from jsonb_array_elements(case when v_status = 'requested' and not v_stale then x.findings else b -> 'findings' end) j
                join public.employees e on e.id = (j ->> 'employee_id')::uuid join public.leave_requests lr on lr.id = (j ->> 'leave_request_id')::uuid), '[]'::jsonb),
    'approved', jsonb_build_object(
        'line_count', (select count(*) from public.payroll_export_lines l where l.run_id = r.id),
        'currency_totals', coalesce((select jsonb_agg(jsonb_build_object('currency', t.currency, 'total', t.total, 'lines', t.lines, 'people', t.people) order by t.currency)
                                       from (select l.currency, sum(l.amount) as total, count(*) as lines, count(distinct l.employee_id) as people
                                               from public.payroll_export_lines l where l.run_id = r.id group by l.currency) t), '[]'::jsonb),
        'approved_at', r.authorized_at, 'sent', v_sent),
    'earlier_approved', v_earlier,
    'new_hold_after_approval', v_after_approval,
    'can_request', v_can_request,
    'can_decide', v_can_decide,
    'next_actor', v_next,
    'blocked_because', v_blocked,
    'no_eligible_executive', (r.status::text = 'approved' and not v_sent and jsonb_array_length(b -> 'findings') > 0 and v_deciders = 0));
end;
$$;
revoke all on function public.payroll_release_exception_view(uuid) from public, anon;
grant execute on function public.payroll_release_exception_view(uuid) to authenticated;

-- THE LIST for Approvals: requests waiting for a founder to decide, and (for Finance) the exceptions raised in their companies.
create or replace function public.payroll_release_exception_list()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'exception_id', x.id, 'run_id', x.run_id, 'company_name', c.legal_name, 'period', to_char(make_date(x.period_year, x.period_month, 1), 'YYYY-MM'),
             'status', case when x.status = 'requested' and (md5((public.payroll_release_exception_basis(x.run_id) ->> 'run_key') || '|' || x.reason) <> x.basis_key
                                                              or not public.payroll_exception_requester_eligible(x.requested_by, x.company_id)) then 'superseded' else x.status end,
             'requested_by_name', (select coalesce(nullif(btrim(p.full_name), ''), 'A person with no name on record') from public.profiles p where p.id = x.requested_by),
             'requested_at', x.requested_at,
             'can_decide', x.status = 'requested' and public.payroll_is_founder(x.company_id) and x.requested_by <> auth.uid()
                           and md5((public.payroll_release_exception_basis(x.run_id) ->> 'run_key') || '|' || x.reason) = x.basis_key
                           and public.payroll_exception_requester_eligible(x.requested_by, x.company_id)
                           and public.payroll_run_actor_block(x.run_id, 'executive', auth.uid()) is null) order by x.requested_at desc)
      from public.payroll_release_exceptions x join public.companies c on c.id = x.company_id
     where (x.status = 'requested' or x.requested_at > now() - interval '30 days')
       and (public.payroll_is_founder(x.company_id) or public.has_role('finance'::app_role, x.company_id))), '[]'::jsonb);
end;
$$;
revoke all on function public.payroll_release_exception_list() from public, anon;
grant execute on function public.payroll_release_exception_list() to authenticated;


-- =====================================================================================================================================
-- PART 2 (decision 4): who may take the FULL reconciliation file. Active Finance of the run's company, and the founders. An HR Admin
-- grant alone, a manager title, or a CEO or CTO title held for one company alone does not. Viewing the run is unchanged.
-- =====================================================================================================================================
create or replace function public.payroll_reconciliation_download_allowed(p_company_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and public.pay_session_active()
     and (public.has_role('finance'::app_role, p_company_id) or public.payroll_is_founder(p_company_id));
$$;
revoke all on function public.payroll_reconciliation_download_allowed(uuid) from public, anon;
grant execute on function public.payroll_reconciliation_download_allowed(uuid) to authenticated;

drop policy if exists payroll_run_exports_select on public.payroll_run_exports;
create policy payroll_run_exports_select on public.payroll_run_exports for select
  using (public.payroll_reconciliation_download_allowed(company_id));

-- =====================================================================================================================================
-- PART 3 (decision 6): provisional Annual Leave. The functions below are the row 94 text with ONE change each (marked "Row 97").
-- =====================================================================================================================================
create or replace function public.leave_advance_recheck(p_request_id uuid, p_deduct_days numeric)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  r public.leave_requests%rowtype;
  x public.leave_advance_agreements%rowtype;
  v_days numeric;
  v_balance numeric;
  v_existing numeric;
  v_after numeric;
  v_needed numeric;
  v_consented numeric;
  v_conf jsonb;
  v_limit numeric := public.leave_advance_limit_days();
  v_state text;
begin
  select * into r from public.leave_requests where id = p_request_id and deleted_at is null;
  if r.id is null or r.leave_type_code <> 'annual' or r.status not in ('submitted', 'pending_approval') then
    return jsonb_build_object('state', 'not_applicable');
  end if;
  v_days := coalesce(p_deduct_days, r.total_days);
  select coalesce(sum(l.amount_days), 0) into v_balance from public.leave_ledger l where l.employee_id = r.employee_id and l.leave_type_code = 'annual';
  -- (round 2, rehire; same rule as leave_balance_position) Days of an EARLIER employment period that are still isolated (row 93) never cover a new booking.
  if to_regprocedure('public._hr_annual_isolated_days(uuid)') is not null then
    execute 'select $1 - public._hr_annual_isolated_days($2)' into v_balance using v_balance, r.employee_id;
  end if;
  v_existing := greatest(0, -v_balance);
  v_after := greatest(0, -(v_balance - v_days));
  v_needed := v_after - v_existing;
  select * into x from public.leave_advance_agreements where leave_request_id = r.id;
  v_consented := coalesce(x.advance_days, r.advance_days, 0);
  v_conf := public.leave_annual_confirmation_state(r.employee_id);

  if v_needed <= 0 and v_conf ->> 'state' <> 'confirmed' then
    -- Row 97: the days on record cover the request, but HR has not confirmed (or no longer stands behind) the Annual balance, so it is
    -- provisional. No shortfall is claimed and no advance is needed: final approval and the deduction wait for HR's confirmation.
    v_state := 'confirmation_needed';
  elsif v_needed <= 0 then
    v_state := 'covered';
  elsif v_conf ->> 'state' <> 'confirmed' then
    v_state := 'balance_unknown';
  elsif v_after > v_limit then
    v_state := 'over_limit';
  elsif x.id is not null and x.status = 'declined' then
    v_state := 'hr_declined';
  elsif v_needed > v_consented then
    v_state := 'consent_needed';
  elsif public.hr_integrity_enabled('leave_advance_hr_agreement') and not (x.id is not null and x.status = 'agreed' and x.advance_days >= v_needed) then
    v_state := 'hr_needed';
  else
    v_state := 'ready';
  end if;

  return jsonb_build_object(
    'state', v_state,
    'request_id', r.id,
    'days', v_days,
    'balance', v_balance,
    'existing_advance', v_existing,
    'advance_needed', v_needed,
    'advance_after', v_after,
    'advance_limit', v_limit,
    'consented_days', v_consented,
    'submitted_advance_days', r.advance_days,
    'hr_status', x.status,
    'hr_agreed_days', case when x.status = 'agreed' then x.advance_days else null end,
    'confirmation_state', v_conf ->> 'state',
    'confirmation_reason', v_conf ->> 'reason',
    'confirmed_through', v_conf ->> 'confirmed_through',
    'next_actor', case v_state
        when 'balance_unknown' then 'hr'
        when 'confirmation_needed' then 'hr'
        when 'over_limit' then 'approver'
        when 'hr_declined' then 'approver'
        when 'consent_needed' then 'employee'
        when 'hr_needed' then 'hr'
        else null end);
end;
$$;
revoke all on function public.leave_advance_recheck(uuid, numeric) from public, anon, authenticated;

create or replace function public.leave_ledger_integrity_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_emp_user uuid;
  v_req public.leave_requests%rowtype;
  v_chk jsonb;
  v_state text;
  v_limit numeric := public.leave_advance_limit_days();
begin
  -- Batches and owner maintenance run with no signed-in person and are not second-guessed here (they carry their own run records).
  if auth.uid() is null then
    return new;
  end if;

  -- The real actor: whoever is signed in, never a value the caller supplied.
  new.created_by := auth.uid();

  select e.user_id into v_emp_user from public.employees e where e.id = new.employee_id;

  if new.reference_type is null or new.reference_type in ('manual_adjustment', 'opening_balance', 'balance_confirmation', 'balance_change_review') then
    if v_emp_user is not null and v_emp_user = auth.uid() then
      raise exception 'You cannot post a change to your own leave balance. Another HR Admin of your company must do it.' using errcode = '42501';
    end if;
    if new.reference_type is null or new.reference_type in ('manual_adjustment', 'opening_balance') then
      raise exception 'A manual balance change is prepared by one HR Admin and approved by another before it is posted. Use the balance change review on the employee''s Leave tab. Nothing was posted.'
        using errcode = '42501';
    end if;
    if new.reference_type = 'balance_change_review' then
      if new.entry_type not in ('adjustment', 'reversal') or not exists (
        select 1 from public.leave_balance_change_reviews r
        where r.id = new.reference_id and r.employee_id = new.employee_id and r.leave_type_code = new.leave_type_code and r.status = 'approved'
          and r.decided_by = auth.uid() and r.prepared_by <> auth.uid() and r.difference = new.amount_days and r.ledger_entry_id is null
      ) then
        raise exception 'This balance change has no approved review behind it. Nothing was posted.' using errcode = '42501';
      end if;
    end if;
    if new.reference_type = 'balance_confirmation' then
      if new.entry_type not in ('adjustment', 'accrual') or not exists (
        select 1 from public.leave_balance_confirmations c where c.id = new.reference_id and c.employee_id = new.employee_id and c.created_by = auth.uid()
      ) then
        raise exception 'This entry has no leave balance confirmation behind it. Nothing was posted.' using errcode = '42501';
      end if;
    end if;
  end if;

  if new.reference_type = 'leave_request' and new.entry_type = 'deduction' then
    select * into v_req from public.leave_requests r where r.id = new.reference_id for update;
    if v_req.id is null or v_req.employee_id <> new.employee_id or v_req.leave_type_code <> new.leave_type_code then
      raise exception 'A leave deduction must belong to a leave request of the same person and leave type. Nothing was posted.' using errcode = '23514';
    end if;
    if v_req.status not in ('submitted', 'pending_approval') then
      raise exception 'This leave request is % and is not waiting for a decision, so nothing more can be taken off the balance for it.', v_req.status using errcode = '23514';
    end if;
    if new.amount_days >= 0 or -new.amount_days > v_req.total_days then
      raise exception 'A leave deduction cannot be more than the days of its request. Nothing was posted.' using errcode = '23514';
    end if;
    if exists (select 1 from public.leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = new.reference_id and l.entry_type = 'deduction') then
      raise exception 'The days of this leave request were already taken off the balance. Nothing more was posted.' using errcode = '23505';
    end if;

    -- Round 2 (Q01, Q30, F7): the advance is worked out AGAIN at the moment the days are actually taken off, from the balance as it is now
    -- (every booking already approved is in it), not from what was captured when the request was sent. Serialised per person, after the
    -- lock every decision already holds (comp_day_ledger first, leave_ledger second: the order submit and the balance confirmation use).
    -- Nothing is posted and the request stays waiting, with its step, when: the balance does not cover the days and HR's confirmation is
    -- absent or out of date (the shortfall is unknown: HR resolves it); the limit would be passed; the advance now needed is more than the
    -- employee agreed to; or HR has not agreed to that amount. The exception rolls the whole decision back, an automatic one included.
    if new.leave_type_code = 'annual' then
      perform pg_advisory_xact_lock(hashtext('leave_ledger:' || new.employee_id::text));
      v_chk := public.leave_advance_recheck(v_req.id, -new.amount_days);
      v_state := v_chk ->> 'state';
      if v_state = 'balance_unknown' then
        raise exception 'The Annual Leave balance on record (% day(s)) does not cover this request of % day(s), and the shortfall cannot be known: %. Nothing was approved and nothing was taken off the balance. The request is kept. An HR Admin of the employee''s company confirms the balance on the employee''s Leave tab; then decide it again.',
          trim_scale((v_chk ->> 'balance')::numeric), trim_scale(-new.amount_days), rtrim(coalesce(v_chk ->> 'confirmation_reason', 'HR has not confirmed this balance'), '.')
          using errcode = '23514', hint = 'advance_balance_unknown';
      elsif v_state = 'confirmation_needed' then
        raise exception 'The Annual Leave balance on record (% day(s)) covers this request of % day(s), but HR has not confirmed it yet: %. Nothing was approved and nothing was taken off the balance. The request and any earlier review are kept. An HR Admin of the employee''s company confirms the balance on the employee''s Leave tab; then approve again.',
          trim_scale((v_chk ->> 'balance')::numeric), trim_scale(-new.amount_days), rtrim(coalesce(v_chk ->> 'confirmation_reason', 'HR has not confirmed this balance'), '.')
          using errcode = '23514', hint = 'advance_confirmation_needed';
      elsif v_state = 'over_limit' then
        raise exception 'Approving this would leave % day(s) of advance Annual Leave outstanding. The limit is % at any one time (the balance is % before this request of % day(s)). Reject it or ask HR; nothing was approved.',
          trim_scale((v_chk ->> 'advance_after')::numeric), trim_scale(v_limit), trim_scale((v_chk ->> 'balance')::numeric), trim_scale(-new.amount_days)
          using errcode = '23514', hint = 'advance_over_limit';
      elsif v_state = 'hr_declined' then
        raise exception 'HR did not agree to the % day(s) of advance Annual Leave on this request, so it cannot be approved. Reject it, or ask the employee to cancel it and send a shorter request.', trim_scale((v_chk ->> 'consented_days')::numeric)
          using errcode = 'P0001', hint = 'advance_hr_declined';
      elsif v_state = 'consent_needed' then
        raise exception 'This request now needs % day(s) of advance Annual Leave: the balance changed while it was waiting, and the employee agreed to % day(s) when it was sent. The employee must confirm the new figure on My Leave, and an HR Admin must agree to it, before the request can be approved. Nothing was approved and nothing was taken off the balance.',
          trim_scale((v_chk ->> 'advance_needed')::numeric), trim_scale((v_chk ->> 'consented_days')::numeric)
          using errcode = '23514', hint = 'advance_consent_needed';
      elsif v_state = 'hr_needed' then
        raise exception 'This request includes % day(s) of advance Annual Leave. An HR Admin of the employee''s company must agree to the advance before the request can be approved, and HR has not decided yet. Nothing was saved.', trim_scale((v_chk ->> 'advance_needed')::numeric)
          using errcode = 'P0001', hint = 'advance_hr_pending';
      elsif v_state not in ('ready', 'covered') then
        -- Row 97: a state this guard does not know is never posted.
        raise exception 'This request cannot be approved right now (%). Nothing was approved and nothing was taken off the balance. The request is kept.', coalesce(v_state, 'unknown')
          using errcode = '23514', hint = 'advance_state_unknown';
      elsif v_state in ('ready', 'covered') then
        -- the amount actually in effect when the days were taken off (none when the balance covers them), and who approved it, kept on the
        -- agreement where one exists
        update public.leave_advance_agreements
           set posted_days = (v_chk ->> 'advance_needed')::numeric, posted_at = now(), posted_by = auth.uid()
         where leave_request_id = v_req.id;
      end if;
    end if;
  end if;

  return new;
end;
$$;
revoke all on function public.leave_ledger_integrity_guard() from public, anon, authenticated;

create or replace function public.hr_leave_advance_rechecks()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(t.chk || jsonb_build_object(
             'employee_id', t.employee_id, 'employee_name', t.employee_name, 'leave_type_code', 'annual',
             'start_date', t.start_date, 'end_date', t.end_date, 'total_days', t.total_days) order by t.start_date, t.id)
      from (
        select lr.id, lr.start_date, lr.end_date, lr.total_days, e.id as employee_id, btrim(e.first_name || ' ' || e.last_name) as employee_name,
               public.leave_advance_recheck(lr.id, null) as chk
          from public.leave_requests lr
          join public.employees e on e.id = lr.employee_id
         where lr.deleted_at is null and lr.leave_type_code = 'annual' and lr.status in ('submitted', 'pending_approval')
           and e.user_id is distinct from auth.uid()
           and public.has_role('hr_admin', e.company_id, e.country_code)
      ) t
     where t.chk ->> 'state' in ('balance_unknown', 'confirmation_needed', 'consent_needed', 'over_limit')), '[]'::jsonb);
end;
$$;
revoke all on function public.hr_leave_advance_rechecks() from public, anon;
grant execute on function public.hr_leave_advance_rechecks() to authenticated;

-- =====================================================================================================================================
-- PART 4 (decision 4): the full reconciliation file and the run state follow the one download rule. Row 96 text with the role test swapped.
-- =====================================================================================================================================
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
  if not found or not public.payroll_reconciliation_download_allowed(v_run.company_id) then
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
      'can_export', v_run.status = 'approved' and public.payroll_reconciliation_download_allowed(v_run.company_id),
      'can_mark_sent', v_fin and v_run.status = 'approved' and v_run.sent_at is null));
end;
$$;

-- =====================================================================================================================================
-- PRIVILEGES of the objects this file ADDS (the replaced functions keep the access list they had). A hosted project grants every new function
-- and table to anon, authenticated and service_role by default, and PostgreSQL grants a new function to PUBLIC: all of that is withdrawn here
-- for what is new, then only what is meant is granted. The pattern is row 96's.
-- =====================================================================================================================================
do $privileges$
declare
  v_sig text;
  v_service boolean := exists (select 1 from pg_roles where rolname = 'service_role');
  v_owner_only constant text[] := array['public.payroll_is_founder_user(uuid, uuid)', 'public.payroll_user_is_global_executive(uuid)', 'public.payroll_exception_requester_eligible(uuid, uuid)', 'public.payroll_release_exception_basis(uuid)', 'public.payroll_release_exception_deciders(uuid, uuid)',
                                        'public.payroll_release_exceptions_guard()', 'public.leave_pay_findings_release_guard()'];
  v_signed_in constant text[] := array['public.payroll_is_founder(uuid)', 'public.payroll_release_exception_request(uuid, text)', 'public.payroll_release_exception_decide(uuid, text, text, text)',
                                       'public.payroll_release_exception_view(uuid)', 'public.payroll_release_exception_list()', 'public.payroll_reconciliation_download_allowed(uuid)'];
begin
  foreach v_sig in array v_owner_only || v_signed_in loop
    execute format('revoke all on function %s from public, anon, authenticated', v_sig);
    if v_service then execute format('revoke all on function %s from service_role', v_sig); end if;
  end loop;
  foreach v_sig in array v_signed_in loop
    execute format('grant execute on function %s to authenticated', v_sig);
  end loop;
  revoke all on table public.payroll_release_exceptions from public, anon, authenticated;
  if v_service then revoke all on table public.payroll_release_exceptions from service_role; end if;
  grant select on table public.payroll_release_exceptions to authenticated;
end
$privileges$;

commit;
