-- READ-ONLY preflight for 20270126001700_hr_exit_leave_reconciliation.sql (row 105). Changes nothing. Run before the migration.
-- Rows 1 to 3 must say OK. Rows 4 to 9 are counts only (no names): they show how many existing bookings will start holding figures. Each request is
-- judged against the one period it was sent in (the first rehire after it was sent), so a person rehired twice is counted once.
select 1 as row_no, 'rows 93 to 96 installed (20270126000500 to 000900)' as check_name,
       case when to_regclass('public.employment_periods') is not null and to_regprocedure('public.final_settlement_view(uuid)') is not null
                 and to_regprocedure('public.leave_balance_position(uuid,text,numeric,uuid)') is not null and to_regclass('public.leave_change_requests') is not null then 'OK' else 'MISSING: stop' end as result
union all select 2, 'the three functions replaced by this file exist',
       case when to_regprocedure('public._hr_annual_closing_entry_ids(uuid)') is not null and to_regprocedure('public.lbc_annual_future_detail(uuid,date)') is not null
                 and to_regprocedure('public.fss_evaluate(jsonb)') is not null then 'OK' else 'MISSING: stop' end
union all select 3, 'already installed? (re-apply is safe)', case when to_regclass('public.exit_leave_records') is null then 'OK: not yet' else 'OK: yes' end
union all select 4, 'leavers with an Annual Leave request ending after their last day (information)', count(distinct r.employee_id)::text
  from public.leave_requests r join public.employees e on e.id = r.employee_id
 where e.employment_status = 'terminated' and r.leave_type_code = 'annual' and r.deleted_at is null and r.status in ('submitted','pending_approval','approved') and r.end_date > e.termination_date
union all select 5, 'rehired people, earlier period not reconciled, with a request past that last day (information)', count(distinct r.employee_id)::text
  from public.leave_requests r join public.employment_periods p on p.id = (select q.id from public.employment_periods q where q.employee_id = r.employee_id and q.rehired_at >= r.created_at order by q.rehired_at limit 1)
 where p.annual_balance_status <> 'reconciled' and r.leave_type_code = 'annual' and r.deleted_at is null and r.status in ('submitted','pending_approval','approved') and r.end_date > p.end_date
union all select 6, 'approved final settlements (information; saved versions are never changed)', count(*)::text from public.final_settlement_statements where status = 'approved'
union all select 7, 'rehired with a ZERO earlier balance and a booking past that last day: Annual Leave is held at install until HR and Finance finish (owner action)', count(distinct p.employee_id)::text
  from public.employment_periods p join public.leave_requests r on p.id = (select q.id from public.employment_periods q where q.employee_id = r.employee_id and q.rehired_at >= r.created_at order by q.rehired_at limit 1)
 where p.annual_balance_status = 'none' and r.leave_type_code = 'annual' and r.deleted_at is null and r.status in ('submitted','pending_approval','approved') and r.end_date > p.end_date
union all select 8, 'of those, people who already have a live Annual Leave request from the new period (it cannot be approved while held)', count(distinct p.employee_id)::text
  from public.employment_periods p join public.leave_requests n on n.employee_id = p.employee_id and n.created_at > p.rehired_at
 where p.annual_balance_status = 'none' and n.leave_type_code = 'annual' and n.deleted_at is null and n.status in ('submitted','pending_approval','approved')
   and exists (select 1 from public.leave_requests r where r.employee_id = p.employee_id and r.created_at <= p.rehired_at and r.leave_type_code = 'annual'
                  and p.id = (select q.id from public.employment_periods q where q.employee_id = r.employee_id and q.rehired_at >= r.created_at order by q.rehired_at limit 1)
                  and r.deleted_at is null and r.status in ('submitted','pending_approval','approved') and r.end_date > p.end_date)
union all select 9, 'earlier-period requests of rehired people whose dates after the last day stop counting', count(distinct r.id)::text
  from public.leave_requests r join public.employment_periods p on p.id = (select q.id from public.employment_periods q where q.employee_id = r.employee_id and q.rehired_at >= r.created_at order by q.rehired_at limit 1)
 where r.deleted_at is null and r.status in ('submitted','pending_approval','approved') and r.end_date > p.end_date
union all select 10, 'exit processing is in its normal active state (never install an update while it is off)',
       case when to_regprocedure('public.employment_exits_recovery_guard()') is null then 'OK' else 'STOP: exit processing is switched off or paused. Switch back on (hrb1_r93_90 header) or resume (hrb1_r93_92) and verify before any further update' end
order by 1;
