-- CHANGES THE DATABASE. Pauses the new actions of rows 128 to 131 without deleting anything or undoing any decision.
-- Kept working on purpose: recording and confirming or reconciling a direct payment already reserved (so no claim is stranded or paid twice),
-- the reservation guards, the final settlement holds with Finance's answers and corrections to them, every reader, and the corrected eligibility rules. Resume with approvals_alerts_91_resume.sql.
begin;
revoke execute on function public.hr_self_clock_propose(uuid,timestamptz,text) from authenticated;
revoke execute on function public.hr_self_clock_decide(uuid,integer,boolean,text) from authenticated;
revoke execute on function public.hr_self_clock_finish(uuid,integer) from authenticated;
revoke execute on function public.recovery_verify_and_approve(uuid,text,integer) from authenticated;
revoke execute on function public.recovery_alerts_reconcile(uuid,boolean,text) from authenticated;
revoke execute on function public.leave_hr_direct_decide(uuid,boolean,text) from authenticated;
revoke execute on function public.leave_founder_cover(uuid,uuid,text) from authenticated;
revoke execute on function public.expense_founder_clear(uuid,integer,text) from authenticated;
revoke execute on function public.expense_direct_reserve(uuid) from authenticated;
revoke execute on function public.expense_direct_release(uuid,text) from authenticated;
alter table public.recovery_alerts disable trigger recovery_alert_settle;
alter table public.recovery_periods disable trigger recovery_alert_settle;
alter table public.recovery_windows disable trigger recovery_alert_settle;
alter table public.recovery_credit_requests disable trigger recovery_alert_settle;
commit;
