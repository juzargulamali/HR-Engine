-- Round 2: a payroll run can only be marked sent once it is approved, and the first sent date is never changed.
-- Today the policy payroll_runs_update_finance (20260929000000:758) lets an active Finance user of the company set sent_at on ANY run (draft, submitted, ...) and overwrite it.
-- Separate row trigger, additive and idempotent. A signed-in client session (current_user = 'authenticated') is constrained; trusted no-JWT contexts
-- (superuser/service/cron/SQL editor, SECURITY DEFINER functions owned by postgres) are not. Works for anon-evaluated paths: no function call that anon cannot execute.
-- ATOMIC, IDEMPOTENT, independent of the other 20270122 migrations. ROLLBACK: supabase/manual-sql/r2sent_90_rollback.sql
begin;

create or replace function public.payroll_sent_requires_approved_guard()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if current_user <> 'authenticated' then
    return new;   -- trusted context
  end if;
  if tg_op = 'INSERT' then
    if new.sent_at is not null then
      raise exception 'A payroll run can only be marked sent after it is approved.' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.sent_at is distinct from old.sent_at then
    if old.sent_at is not null then
      raise exception 'This payroll run was already marked sent; the original date is kept.' using errcode = '23514';
    end if;
    if old.status <> 'approved' or new.status <> 'approved' then
      raise exception 'A payroll run can only be marked sent after it is approved.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_sent_requires_approved_guard() from public, anon, authenticated;

drop trigger if exists payroll_runs_sent_requires_approved on public.payroll_export_runs;
create trigger payroll_runs_sent_requires_approved before insert or update on public.payroll_export_runs
  for each row execute function public.payroll_sent_requires_approved_guard();

commit;
