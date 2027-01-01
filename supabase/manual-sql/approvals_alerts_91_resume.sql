-- CHANGES THE DATABASE. Undoes approvals_alerts_90_pause.sql. Run approvals_alerts_20_verify_readonly.sql afterwards.
begin;
grant execute on function public.hr_self_clock_propose(uuid,timestamptz,text) to authenticated;
grant execute on function public.hr_self_clock_decide(uuid,integer,boolean,text) to authenticated;
grant execute on function public.hr_self_clock_finish(uuid,integer) to authenticated;
grant execute on function public.recovery_verify_and_approve(uuid,text,integer) to authenticated;
grant execute on function public.recovery_alerts_reconcile(uuid,boolean,text) to authenticated;
grant execute on function public.leave_hr_direct_decide(uuid,boolean,text) to authenticated;
grant execute on function public.leave_founder_cover(uuid,uuid,text) to authenticated;
grant execute on function public.expense_founder_clear(uuid,integer,text) to authenticated;
grant execute on function public.expense_direct_reserve(uuid) to authenticated;
grant execute on function public.expense_direct_release(uuid,text) to authenticated;
alter table public.recovery_alerts enable trigger recovery_alert_settle;
alter table public.recovery_periods enable trigger recovery_alert_settle;
alter table public.recovery_windows enable trigger recovery_alert_settle;
alter table public.recovery_credit_requests enable trigger recovery_alert_settle;
commit;
