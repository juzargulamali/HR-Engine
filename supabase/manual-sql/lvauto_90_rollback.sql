-- GUARDED ROLLBACK (NOT ADVISED) for 20270123000900, 20270123001000 and 20270123001100 (rows 77 to 79) AND, when installed, 20270124000100 and 20270124000200 (rows 80 and 81). There is no partial rollback of rows 80 and 81 alone: rows 80/81 replace the two posting batches, so removing them means removing rows 77 to 79 too. One transaction, safe to run twice. Roll the web app and the scheduled routes back FIRST or together:
-- they call the functions this file drops.
-- WHAT IT DOES (only when nothing was ever posted): drops the HR RPCs, the posting batches, the lbc_* helpers, comp_day_replay_lots and the four tables (confirmations, classifications, switches, runs). It touches NO ledger row,
-- NO employee, NO balance, and it edits no earlier migration's object.
-- IT REFUSES (ABORT, nothing changes) as soon as ANY of these is true, because dropping the records would leave posted balances with no explanation and no way to find them:
--   1. any ledger row was posted by a confirmation or a classification (reference_type 'balance_confirmation' or 'recovery_classification', annual or Recovery ledger);
--   2. any Recovery classification exists;
--   3. any automation run was recorded, or either automation switch is ON now, or either switch was EVER switched on (the audit trail has an update that set enabled = true, or the change log of row 80 records an enable). A switch that was never on cannot have posted a row.
-- A confirmation that posted nothing (an exact match, or needs_review) is only dropped if you deliberately run, in this same session BEFORE this file:   set lvauto.accept_drop_unposted_confirmations = 'yes';
-- (dropping it puts those people back to "held": the scheduled run will not accrue them until HR confirms again).
-- FORWARD RECOVERY once anything was posted (this file will refuse, by design): NEVER delete or undo a staff balance and never edit a posted row. Switch both jobs OFF (lvauto_71_disable_jobs.sql),
-- then correct through the application: HR opens the person and uses "Confirm leave balances" again, with a reason. Because a current confirmation exists the system records it as a superseding confirmation (kind 'correction') that re-states the figure and posts only the signed difference as a new ledger row.
-- A Recovery credit can be reduced in the application only where it is a single credit that arrived through an attendance-window Recovery credit request (that reduction arrives as a request in Approvals); an opening-balance or confirmation credit has no reduction screen: leave it and ask the system owner.
-- Every correction keeps the earlier confirmation, its reason and its ledger rows.
-- GUARD ORDER: the guard below is evaluated at run time on every run, but this file is DESTRUCTIVE while nothing was ever posted (it then really drops rows 77 to 79). Never run it as a diagnostic or a test. To learn whether a rollback is still possible, use the read-only files (lvauto_30_report_status_readonly.sql and lvauto_20_verify_readonly.sql) and only run this file when you have decided to roll back; after the first posting or a job switch-on it refuses (ABORT, nothing changes). See lvauto_README.md.
-- NEW OBJECTS (closeout: hr_replay_receipt, hr_preview_recovery_breakdown and the lbc_* request-hash / part helpers are dropped with the other HR RPCs and lbc_* helpers).
-- NEW OBJECTS (QA changes to rows 77 and 79, still unpublished): the entitlement basis table leave_entitlement_bases and its functions lbc_issue_entitlement_basis, lbc_fte_signature, lbc_entitlement_to_date, lbc_active_leave_policy_id, lbc_actor_is_hr, and the trigger leave_ledger_employee_lock on leave_ledger. Those are dropped too; the trigger is removed only when nothing was posted (a posting leaves the guard refusing).
begin;

do $$
declare
  v_posted int;
  v_ever_on int;
begin
  if to_regclass('public.leave_balance_confirmations') is null and to_regclass('public.recovery_credit_classifications') is null and to_regclass('public.automation_job_settings') is null then
    raise notice 'Rows 77 to 79 are not installed: nothing to roll back.';
    return;
  end if;

  v_posted := (select count(*) from public.leave_ledger where reference_type in ('balance_confirmation', 'recovery_classification'))
            + (select count(*) from public.comp_day_ledger where reference_type in ('balance_confirmation', 'recovery_classification'));
  if v_posted > 0 then
    raise exception 'ABORT: % ledger row(s) were posted by a balance confirmation or a classification. Rolling back would orphan them. Use forward recovery (see the header of this file): disable the jobs, then post a corrective superseding confirmation. Nothing changed.', v_posted;
  end if;

  if to_regclass('public.recovery_credit_classifications') is not null and exists (select 1 from public.recovery_credit_classifications) then
    raise exception 'ABORT: a Recovery credit classification exists. Use forward recovery (see the header). Nothing changed.';
  end if;

  if to_regclass('public.automation_job_runs') is not null and exists (select 1 from public.automation_job_runs) then
    raise exception 'ABORT: an automation run was recorded, so a scheduled job may have posted ledger rows. Use forward recovery (see the header). Nothing changed.';
  end if;

  if to_regclass('public.automation_job_settings') is not null then
    if exists (select 1 from public.automation_job_settings where enabled) then
      raise exception 'ABORT: an automation job is switched ON. Run lvauto_71_disable_jobs.sql first; if it was ever on, rollback stays refused (forward recovery). Nothing changed.';
    end if;
    v_ever_on := (select count(*) from public.audit_log where table_name = 'automation_job_settings' and after_data ->> 'enabled' = 'true');
    if v_ever_on > 0 then
      raise exception 'ABORT: an automation job was switched on at some point, so a scheduled run may have posted rows that carry no confirmation reference. Use forward recovery (see the header). Nothing changed.';
    end if;
  end if;

  if to_regclass('public.automation_job_changes') is not null and exists (select 1 from public.automation_job_changes where action in ('enable', 'sql_enable')) then
    raise exception 'ABORT: the change log records that a job was switched on, so a scheduled run may have posted rows. Use forward recovery (see the header). Nothing changed.';
  end if;

  if to_regclass('public.leave_balance_confirmations') is not null and exists (select 1 from public.leave_balance_confirmations)
     and coalesce(current_setting('lvauto.accept_drop_unposted_confirmations', true), '') <> 'yes' then
    raise exception 'ABORT: confirmations exist that posted nothing. Dropping them puts those people back to held. If that is intended run: set lvauto.accept_drop_unposted_confirmations = ''yes''; in this session first. Nothing changed.';
  end if;
end $$;

do $$
declare r record;
begin
  if to_regclass('public.leave_balance_confirmations') is null and to_regclass('public.recovery_credit_classifications') is null and to_regclass('public.automation_job_settings') is null then return; end if;
  drop trigger if exists leave_ledger_employee_lock on public.leave_ledger;
  -- rows 80 and 81 (only reachable here when nothing was ever switched on, see the guard above): the change log, the owner binding and their functions go first.
  drop table if exists public.automation_job_changes cascade;
  drop table if exists public.automation_job_reviews cascade;
  drop function if exists public.leave_automation_record_review(uuid, text, integer, text, text);
  drop function if exists public.leave_automation_authorise_review(uuid, text, integer, text, text);
  drop table if exists public.leave_automation_operators cascade;
  drop function if exists public.owner_leave_automation_set(text, boolean, integer, text, text, uuid);
  drop function if exists public.owner_leave_automation_state();
  drop function if exists public.leave_automation_readiness();
  drop function if exists public.leave_automation_is_operator();
  drop function if exists public.automation_job_changes_immutable();
  drop function if exists public.leave_automation_operators_audit();
  drop table if exists public.leave_entitlement_bases cascade;
  for r in
    select p.oid::regprocedure as sig from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and (p.proname like 'lbc\_%' or p.proname in (
        'hr_leave_balance_facts', 'hr_confirm_leave_balances', 'hr_preview_recovery_classification', 'hr_classify_recovery_credit', 'hr_leave_balance_status', 'hr_leave_automation_status',
        'hr_replay_receipt', 'hr_preview_recovery_breakdown',
        'leave_accrual_post_batch', 'comp_expiry_post_batch', 'automation_job_enabled', 'automation_record_run', 'comp_day_replay_lots', 'leave_ledger_employee_lock',
        'leave_balance_confirmations_immutable', 'recovery_credit_classifications_immutable', 'automation_job_settings_audit',
        'automation_job_settings_version_bump', 'automation_job_settings_log_change'))
  loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
  drop table if exists public.recovery_credit_classifications cascade;
  drop table if exists public.leave_balance_confirmations cascade;
  drop table if exists public.automation_job_runs cascade;
  drop table if exists public.automation_job_settings cascade;
end $$;

select 'finished: rows 77 to 79 are not installed (removed now or not installed before); no ledger row was touched' as result;
commit;
