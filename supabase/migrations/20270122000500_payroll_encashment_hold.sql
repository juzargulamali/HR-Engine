-- Round 2 targeted: HOLD payroll runs that contain an AUTOMATIC leave-encashment line.
-- generate_payroll_export_lines (20261022000000:167) stores leave_ledger.amount_days as payroll_export_lines.amount (3 days -> "AED 3"). Owner decision (temporary): days are never money.
-- A run is AFFECTED when it has at least one line with component_code = 'leave_encashment' OR source_reference_type = 'leave_ledger' (the run's own stored data; manual codes offered by the UI never include leave_encashment).
-- While affected, a signed-in session cannot: move the run to submitted / pending_approval / approved, set sent_at, or record a POSITIVE decision on its payroll approval step (both steps).
-- Rejection, deleting/editing lines on a draft, deleting the draft, and re-generation stay available. Trusted no-JWT contexts (auth.uid() is null: superuser, cron, SQL editor) are unconstrained.
-- decide_leave_approval is NOT edited: the approvals trigger raises inside its transaction, so the whole decision (approvals row, run status) rolls back and leaves no partial record.
-- Fail closed: any error while evaluating propagates and aborts the statement. Additive, idempotent, one transaction. ROLLBACK: supabase/manual-sql/r2hold_90_rollback.sql
begin;

create or replace function public.payroll_run_has_auto_encashment(p_run_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.payroll_export_lines l
    where l.run_id = p_run_id
      and (l.component_code = 'leave_encashment' or l.source_reference_type = 'leave_ledger')
  );
$$;
revoke all on function public.payroll_run_has_auto_encashment(uuid) from public, anon, authenticated;

create or replace function public.payroll_encashment_hold_run_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;   -- trusted no-JWT context
  end if;
  if (tg_op = 'INSERT' and (new.status in ('submitted', 'pending_approval', 'approved') or new.sent_at is not null))
     or (tg_op = 'UPDATE' and (
          (new.status is distinct from old.status and new.status in ('submitted', 'pending_approval', 'approved'))
          or (new.sent_at is distinct from old.sent_at and new.sent_at is not null)))
  then
    if tg_op = 'UPDATE' and public.payroll_run_has_auto_encashment(new.id) then
      raise exception 'This payroll run is on hold: it contains leave encashment recorded in days, and an approved monetary basis for leave encashment is pending. It cannot be submitted, approved or marked sent yet.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_encashment_hold_run_guard() from public, anon, authenticated;

drop trigger if exists payroll_runs_encashment_hold on public.payroll_export_runs;
create trigger payroll_runs_encashment_hold before insert or update on public.payroll_export_runs
  for each row execute function public.payroll_encashment_hold_run_guard();

create or replace function public.payroll_encashment_hold_approval_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or new.entity_type is distinct from 'payroll_export_run' then
    return new;
  end if;
  if new.decision = 'approved' and old.decision is distinct from 'approved' and public.payroll_run_has_auto_encashment(new.entity_id) then
    raise exception 'This payroll run is on hold: it contains leave encashment recorded in days, and an approved monetary basis for leave encashment is pending. It cannot be approved yet; it can still be rejected.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_encashment_hold_approval_guard() from public, anon, authenticated;

drop trigger if exists approvals_payroll_encashment_hold on public.approvals;
create trigger approvals_payroll_encashment_hold before update on public.approvals
  for each row execute function public.payroll_encashment_hold_approval_guard();

-- The marker cannot be edited away by a signed-in session (no retagging an automatic line to dodge the hold). Deleting the line stays the correction path.
create or replace function public.payroll_encashment_marker_immutable()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if current_user = 'authenticated'
     and (old.component_code = 'leave_encashment' or old.source_reference_type = 'leave_ledger')
     and (new.component_code is distinct from old.component_code
          or new.source_reference_type is distinct from old.source_reference_type
          or new.source_reference_id is distinct from old.source_reference_id) then
    raise exception 'An automatic leave-encashment line cannot be re-labelled; delete it from the draft instead.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_encashment_marker_immutable() from public, anon, authenticated;

drop trigger if exists payroll_lines_encashment_marker on public.payroll_export_lines;
create trigger payroll_lines_encashment_marker before update on public.payroll_export_lines
  for each row execute function public.payroll_encashment_marker_immutable();

commit;
