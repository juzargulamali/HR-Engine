-- HR Batch 1, R0D part B (Recovery Leave integrity): FORWARD RECOVERY. CHANGES THE DATABASE. Owner-run, only if the new refusals of
-- migration 20270126000600 (part B) must be withdrawn while a problem is looked at.
--
-- What it does: it switches the five new rules OFF in hr_integrity_switches. Nothing else. It moves forward: no function is put back to an
-- older body, no trigger, table, column or row is removed, and every row recorded since the installation stays (exceptions, holds,
-- extensions, confirmations, ledger reasons). With the rules off:
--   recovery_ledger_guard             the Recovery ledger accepts what it accepted before the migration (HR Admin only, by policy)
--   recovery_limits                   a Recovery Leave request is no longer checked against 3 / 10 days per break
--   leave_day_manager_confirmation    HR can restore leave for work on a leave day without the manager's confirmation
--   attendance_self_correction_guard  an HR Admin can again correct, add or close their own attendance
--   recovery_review_blocks_use        a booking may again draw on a Recovery credit that has no date, and the three refusals that name HR
--                                     (submission, approval, ledger) stop. It does NOT hand back days that are on hold: a hold took its
--                                     days out of the balance when it was placed, and they stay on the hold, visible, until an HR Admin
--                                     releases it with a resolution (the release still returns them once, with the original dates). An
--                                     'expired' entry against a held credit is refused only while recovery_ledger_guard is on.
-- What stays ON whatever this file does: an HR Admin cannot review work on their own leave; an HR Admin cannot hold, release or extend
-- their own Recovery credit; the new functions keep their own permission checks. Accrual and Recovery expiry are not touched (both OFF).
--
-- To withdraw only one rule, change the list in the UPDATE below before running. To switch the rules back on afterwards, run the same
-- statement with "enabled = true" (re-running the migration does not switch a rule back on).
-- Before any write it requires part B to be fully installed; otherwise it stops and changes nothing. Safe to run twice. One transaction.
begin;

do $hrb1$
declare
  v_missing text;
begin
  select string_agg(x, ', ') into v_missing from (
    select 'hr_integrity_switches' as x where to_regclass('public.hr_integrity_switches') is null
    union all select 'recovery_ledger_guard()' where to_regprocedure('public.recovery_ledger_guard()') is null
    union all select 'recovery_limit_guard()' where to_regprocedure('public.recovery_limit_guard()') is null
    union all select 'attendance_self_correction_guard()' where to_regprocedure('public.attendance_self_correction_guard()') is null
    union all select 'hr_integrity_enabled(text)' where to_regprocedure('public.hr_integrity_enabled(text)') is null
    union all select 'recovery_usable_guard()' where to_regprocedure('public.recovery_usable_guard()') is null
  ) m;
  if v_missing is not null then
    raise exception 'Part B of migration 20270126000600 is not (fully) installed: % missing. This file is not the right tool. Nothing was changed.', v_missing;
  end if;
end $hrb1$;

-- a rule whose row is missing counts as ON, so make sure the five rows exist before switching them
insert into public.hr_integrity_switches (key, note) values
  ('recovery_ledger_guard', 'Recovery ledger rules on insert and update (20270126000600 part B, section 1)'),
  ('recovery_limits', 'Recovery Leave limits per break and the exception gate on approval (section 2)'),
  ('leave_day_manager_confirmation', 'A restoration of leave for work on a leave day needs the manager''s confirmation (section 4)'),
  ('attendance_self_correction_guard', 'An HR Admin cannot correct their own attendance (section 5)'),
  ('recovery_review_blocks_use', 'Recovery credits waiting for HR (on hold, or with no date) are not used by a booking (section 3, round 2)')
on conflict (key) do nothing;

update public.hr_integrity_switches
   set enabled = false, updated_at = now(), note = coalesce(note, '') || ' | switched off by hrb1_r94b_90_forward_recovery.sql'
 where key in ('recovery_ledger_guard', 'recovery_limits', 'leave_day_manager_confirmation', 'attendance_self_correction_guard', 'recovery_review_blocks_use')
   and enabled;

do $hrb1$
begin
  if (select count(*) from public.hr_integrity_switches
       where key in ('recovery_ledger_guard', 'recovery_limits', 'leave_day_manager_confirmation', 'attendance_self_correction_guard', 'recovery_review_blocks_use') and not enabled) <> 5 then
    raise exception 'The five rules are not all switched off as expected. Nothing was changed.';
  end if;
  if exists (select 1 from public.automation_job_settings where enabled) then
    raise exception 'An automation job is switched ON. This file does not change those switches; nothing was changed here. Report this.';
  end if;
end $hrb1$;

commit;

-- The result to keep: every row OFF.
select key, case when enabled then 'ON' else 'OFF' end as state, updated_at from public.hr_integrity_switches order by key;
