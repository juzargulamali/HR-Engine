-- Round A. CHANGES THE DATABASE. Forward recovery once the new rules have been used: nothing is deleted and no table or history is dropped.
-- Run only the lines for the rule you are stopping (each is independent), in the SQL editor, after the preservation file. To turn a rule back on set enabled = true.
--   113 off: HR agrees to special items and the manager approves, as before. A request already waiting for HR's final decision can still be decided by HR.
--   114 off: a manual balance change needs a different HR Admin again (notices stay readable).
--   115 off: one of HR or Finance prepares a pay change and another approves it.
--   116 off: a different HR Admin, CEO or CTO approves a corrected last day.
--   first salary check off: payroll approvals, marking sent and the unsent file no longer wait for it; recorded checks and prior-payment evidence are kept.
-- Turning a rule off applies nothing that is waiting: a held attendance change or balance change stays held until it is confirmed or independently reviewed and then applied,
-- or withdrawn. Turning 114 off stops NEW holds only. Notices and reminders already delivered stay. The reminder job is not part of this file: it runs only if
-- HR_REMINDERS_ENABLED is "true" and something calls it.
-- The row 111 pause/resume files of earlier releases do not support this schema and stop without changing anything.
begin;
-- insert into hr_integrity_switches (key, enabled, note) values ('leave_manager_then_hr', false, 'owner: stopped') on conflict (key) do update set enabled = false, updated_at = now();
-- insert into hr_integrity_switches (key, enabled, note) values ('correction_employee_review', false, 'owner: stopped') on conflict (key) do update set enabled = false, updated_at = now();
-- insert into hr_integrity_switches (key, enabled, note) values ('pay_founder_authority', false, 'owner: stopped') on conflict (key) do update set enabled = false, updated_at = now();
-- insert into hr_integrity_switches (key, enabled, note) values ('exit_correction_executive', false, 'owner: stopped') on conflict (key) do update set enabled = false, updated_at = now();
-- insert into hr_integrity_switches (key, enabled, note) values ('first_salary_check', false, 'owner: stopped') on conflict (key) do update set enabled = false, updated_at = now();
commit;
