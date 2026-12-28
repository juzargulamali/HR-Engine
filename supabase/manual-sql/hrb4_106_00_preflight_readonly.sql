-- READ-ONLY preflight for 20270126001800_attendance_register_history_and_leave_rejection_reason.sql (row 106). Changes nothing.
-- Rows 1 and 2 must say OK. Rows 3 and 4 are counts for information: existing entries and earlier decisions are not changed.
select 1 as row_no, 'tables and functions the file uses exist' as check_name,
       case when to_regclass('public.attendance_records') is not null and to_regclass('public.audit_log') is not null and to_regclass('public.approvals') is not null
                 and to_regprocedure('public.record_attendance_and_recovery(date,jsonb)') is not null and to_regprocedure('public.session_account_active()') is not null then 'OK' else 'MISSING: stop' end as result
union all select 2, 'already installed? (re-apply is safe)', case when to_regprocedure('public.record_attendance_register(date,jsonb)') is null then 'OK: not yet' else 'OK: yes' end
union all select 3, 'typed register entries (information)', count(*)::text from public.attendance_records where source <> 'self_clock'
union all select 4, 'earlier leave rejections without a reason (information; left as they are)', count(*)::text from public.approvals where entity_type = 'leave_request' and decision = 'rejected' and nullif(btrim(comments), '') is null
order by 1;
