-- REVERSAL of 20270126001800 (row 106). Run only deliberately; the default recovery is to fix forward or re-apply the migration.
-- Put back a web build that does not call record_attendance_register first. After this, changes are no longer recorded and a blank
-- rejection is accepted again. History already written stays in audit_log (it is never deleted); only its HR read policy goes,
-- and re-applying the migration restores access to it.
begin;
drop trigger if exists attendance_register_history_guard on public.attendance_records;
drop trigger if exists leave_rejection_reason_guard on public.approvals;
drop policy if exists audit_log_select_attendance_register on public.audit_log;
drop function if exists public.record_attendance_register(date, jsonb);
drop function if exists public.attendance_register_history_guard();
drop function if exists public.leave_rejection_reason_guard();
commit;
