-- HR Batch 1, row 96 part B: FORWARD RECOVERY. CHANGES THE DATABASE. Owner-run, only if part B of migration 20270126000800 must be switched off.
-- It moves forward. It does NOT put an older body of generate_payroll_export_lines back (that would undo the period-effective pay rule and
-- any later work on the function); if the generator itself must change, that is a new migration.
-- What it does:
--   1. removes the trigger that stops a run with open Finance review cases, or with records that changed since its lines were last
--      checked, from being submitted or approved;
--   2. removes the trigger that refuses a person's own hand-entered payroll line and fixes the recorded actor;
--   3. withdraws, from signed-in people, the review decision and the reconciliation export. The app then says the decision could not be
--      recorded and that the file could not be made. Nothing shows a wrong figure.
--   4. (payroll correction) withdraws "Prepare a replacement run" from signed-in people and removes the trigger that asks the completed-check
--      question when a run found submitted with no approval step is routed. A rejected run then blocks its company and period again, as
--      before the correction; the app says the replacement could not be prepared.
-- What it leaves in place, and why:
--   * the rule "one run per company and period that is not rejected", the creation guard and the protected-columns guard. The old table
--     constraint (one run whatever its status) is NOT put back: once a replacement is on record it cannot be, and putting it back would
--     mean deleting a rejected run or its replacement. No history is lost by this file. The check record and the replacement link stay.
--   * the two tables and every row in them (inclusion reasons, Finance decisions, export history): nothing created since installation is
--     deleted or edited, and the screens keep showing the reasons;
--   * the read-only claims position (where an approved claim stands on payroll) and the read-only list of what changed since the last
--     check: they change nothing and stay available, so the run page still shows who changed;
--   * the generator: salary lines still come from the pay in force for the run's period, and review cases still get NO automatic line.
--     With step 1 removed such a run can be submitted without a decision, and a run whose records changed can be submitted and approved
--     without a re-check, so while this file is in force Finance must press "Re-check for new lines" and read the "Needs Finance review"
--     and "Changed since the last check" lists by hand before submitting, and the approvers before approving. Re-apply the migration to
--     restore the block.
--   * THE PAYROLL ROLES (block B10: an HR Admin prepares and submits, one Finance person checks, either the CEO or the CTO approves once,
--     Finance marks as sent; the prepared decision bound to the version on screen; the person recorded at each step). They are NOT
--     withdrawn by this file and the Finance-prepares route is NOT put back: the app at this version sends HR to start and submit a run,
--     so removing the role guards alone would leave a route nobody can complete, and putting the earlier submit function back would
--     relabel who may prepare a run that is already on its way. If the role route itself must change, that is a new migration.
--     With step 1 and step 3 of this file in force the Finance forward no longer asks for review decisions (nobody could record one):
--     payroll_review_cases_enforced() answers false, and Finance reads the "Needs Finance review" list by hand, as said above.
--   * A run that was waiting when the roles arrived and whose route is not eligible needs no SQL: the person on the step returns it with
--     a reason and HR prepares the linked replacement (when step 4 of this file is in force: HR starts the period again only after the
--     migration is re-applied, because a returned run then blocks its period).
--   * LATE LEAVE PAYROLL CORRECTIONS. The lock on a carried leave pay correction (trigger payroll_lines_carried_lock) is NOT removed by
--     this file, although step 2 removes the actor guard: with part B withdrawn nobody can still add, change or remove a carried line by
--     hand, and the way to correct one stays the authorised withdrawal of its source (Approvals, "Leave pay differences"). The holds of
--     a month with an unsettled leave pay difference live in the payroll roles (B10) and stay with them. With step 1 removed the
--     "correction due, re-check first" refusal at Submit is gone with the other changed-records refusals: HR presses "Re-check for new
--     lines" before submitting, as said above. This file ends by checking that the lock is still in place.
-- Stops without changing anything unless part B is installed or already withdrawn. Repeatable. One transaction.
begin;

do $r96b$
declare
  v_fp text := (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.generate_payroll_export_lines(uuid)'));
begin
  if v_fp is distinct from 'a2cb66aa27de8684bb31312dab5f15be'
     or to_regclass('public.payroll_run_inclusions') is null or to_regclass('public.payroll_run_exports') is null
     or to_regprocedure('public.payroll_record_review_decision(uuid, uuid, text, numeric, text)') is null
     or to_regprocedure('public.payroll_reconciliation_export(uuid)') is null
     or to_regprocedure('public.claim_payroll_positions(uuid[])') is null
     or to_regprocedure('public.payroll_run_changed_cases(uuid)') is null or to_regprocedure('public.payroll_run_changes_since_check(uuid)') is null then
    raise exception 'hrb1_r96b_90: part B of 20270126000800 is not installed in the form this file knows (generator fingerprint %). Nothing was changed.', coalesce(v_fp, 'none');
  end if;
end
$r96b$;

drop trigger if exists payroll_runs_review_guard on public.payroll_export_runs;
drop trigger if exists payroll_lines_actor_and_own_guard on public.payroll_export_lines;
revoke execute on function public.payroll_record_review_decision(uuid, uuid, text, numeric, text) from authenticated;
revoke execute on function public.payroll_reconciliation_export(uuid) from authenticated;
drop trigger if exists approvals_payroll_run_checked_guard on public.approvals;
do $r96b$
begin
  if to_regprocedure('public.payroll_replace_rejected_run(uuid)') is not null then
    revoke execute on function public.payroll_replace_rejected_run(uuid) from authenticated;
  end if;
end
$r96b$;

do $r96b$
begin
  if exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgname in ('payroll_runs_review_guard', 'payroll_lines_actor_and_own_guard', 'approvals_payroll_run_checked_guard'))
     or (to_regprocedure('public.payroll_replace_rejected_run(uuid)') is not null and has_function_privilege('authenticated', 'public.payroll_replace_rejected_run(uuid)', 'execute'))
     or has_function_privilege('authenticated', 'public.payroll_reconciliation_export(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.payroll_record_review_decision(uuid, uuid, text, numeric, text)', 'execute') then
    raise exception 'hrb1_r96b_90: the withdrawal did not take effect. Rolled back; nothing was changed.';
  end if;
  if not exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgname = 'payroll_lines_carried_lock' and t.tgrelid = 'public.payroll_export_lines'::regclass) then
    raise exception 'hrb1_r96b_90: the lock on carried leave pay corrections (payroll_lines_carried_lock) is not in place. Rolled back; nothing was changed. Re-apply migration 20270126000800 first.';
  end if;
end
$r96b$;

commit;
