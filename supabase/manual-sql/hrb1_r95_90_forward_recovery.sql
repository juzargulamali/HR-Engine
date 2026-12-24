-- HR Batch 1 R0E (personal adjustments and scoped approvals): FORWARD RECOVERY. CHANGES THE DATABASE. Owner-run, only if the new refusals
-- of migration 20270126000700 must be withdrawn. It moves forward: it switches the rules off with one setting. It restores no older
-- function body, drops nothing and deletes no row, so later work on the same functions is never overwritten.
--
-- WHAT STOPS WORKING AS INSTALLED (the behaviour returns to what it was before the migration):
--   * a person can again write a pay, allowance, bank or job change on their own record, and change their own job title, hire date,
--     employment type, company, country and reporting manager, where their role otherwise allows it;
--   * a System Administrator can again grant themselves a role (a grantor other than the signer is still refused);
--   * a self or circular reporting line is again accepted by the database (is_manager_of still cannot loop);
--   * the daily job again applies a scheduled change whoever prepared it;
--   * a payroll run's first step again goes to the longest-standing Finance holder, and is refused when that is the submitter.
--   * a CEO or CTO of one company again has their own leave approved on the spot (not only an all-companies CEO or CTO);
--   * a change of manager no longer moves the employee's waiting leave requests to the new manager.
--   * (round 2) a leave request whose first reviewer is missing, inactive or the requester is again REFUSED when it is sent, not kept;
--   * (round 2) eligibility is no longer read again when a leave step is decided: the assigned, active person decides, as R0A alone
--     requires. The rule that an executive's own first step is given only to an all-companies CEO or CTO is not applied to new steps.
--   * ROUND 2: a salary or allowance change, and a pay correction, are again applied at once by the one HR Admin or Finance person
--     who makes them, with no second person; a direct write to a pay record is again accepted where the role allows it; and the daily
--     job again applies a scheduled pay change without looking for an approval. The approvals already recorded (table
--     pay_change_approvals) stay, readable; nothing can be decided on them while the rules are off.
-- WHAT KEEPS WORKING: correction requests (table personal_correction_requests) stay, readable and usable, with their own rules: the
-- requester still cannot decide, arrange or mark their own request. An HR Admin can still name a reviewer for a leave request that is
-- stuck (hr_reassign_leave_approval), and a leave step still cannot be given to its requester. Leave requests already waiting with an
-- all-companies executive or marked as needing a reviewer stay as they are. Nothing created since the migration is changed or removed.
-- (Round 2) The list HR names from stays narrow: for an executive's own leave only an all-companies CEO or CTO can be named. In-app notices
-- already written (notifications, type leave_executive_self_processed) stay; new ones are written only for an all-companies CEO or CTO.
-- That includes an attendance correction asked for by an employee who holds neither HR Admin nor Finance (round 2, Q19): it has no switch
-- of its own because it posts nothing. It stays a request that the manager decides and an HR Admin applies with the usual attendance tool.
-- Requests already waiting stay and can still be decided, withdrawn or marked as corrected.
--
-- STOP CONDITION: while any scheduled job or pay change prepared by the employee it concerns is still waiting, this file changes
-- nothing: with the rules off the next daily run would apply it. An HR Admin (not that employee) cancels those first on the employee's
-- Employment tab; then run this file again.
-- SECOND STOP CONDITION (round 2): while any pay change or pay correction is still waiting for its second person, this file changes
-- nothing: with the rules off the daily job would apply a waiting scheduled change on its date with no approval, and a waiting one could
-- no longer be decided. Each is approved or declined by a second authorised person, or withdrawn by the person who prepared it, first.
-- TO SWITCH THE RULES ON AGAIN (no reinstall needed):
--   update public.hr_personal_adjustment_settings set enforce = true, changed_at = now(), note = 'rules switched on again';
-- then run hrb1_r95_20_verify_readonly.sql: all rows PASS.
begin;

do $recovery$
declare
  v_waiting integer;
begin
  if to_regclass('public.hr_personal_adjustment_settings') is null then
    raise exception 'Forward recovery stopped: migration 20270126000700 is not installed, so there is nothing to withdraw. Nothing was changed.';
  end if;
  select count(*) into v_waiting
    from public.employee_career_events ev join public.employees e on e.id = ev.employee_id
   where ev.applied_at is null and ev.dismissed_at is null and ev.created_by is not null and e.user_id = ev.created_by;
  if v_waiting > 0 then
    raise exception 'Forward recovery stopped: % scheduled job or pay change(s) prepared by the employee concerned are still waiting. With the rules off the daily job would apply them. An HR Admin must cancel them first. Nothing was changed.', v_waiting;
  end if;
  if to_regclass('public.pay_change_approvals') is not null then
    execute 'select count(*) from public.pay_change_approvals where status = ''waiting''' into v_waiting;
    if v_waiting > 0 then
      raise exception 'Forward recovery stopped: % pay change(s) or correction(s) are still waiting for a second person''s approval. With the rules off the daily job would apply a scheduled one without it. Each must be approved, declined or withdrawn first. Nothing was changed.', v_waiting;
    end if;
  end if;
  update public.hr_personal_adjustment_settings
     set enforce = false, changed_at = now(), note = 'hrb1_r95_90_forward_recovery.sql: rules switched off'
   where id;
  if not found then
    insert into public.hr_personal_adjustment_settings (id, enforce, note) values (true, false, 'hrb1_r95_90_forward_recovery.sql: rules switched off');
  end if;
end
$recovery$;

commit;
