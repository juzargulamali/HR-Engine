-- READ-ONLY preflight for 20270123000100_leave_ledger_correctness and 20270123000200_attendance_presence_stale_clear (db1 fragment). Changes nothing.
-- Rows 1-4 say which old definitions are still installed (so the migration is needed). Rows 5-9 are INFORMATION about data the fixes will behave differently on; no row is ever changed by the migrations.
select 1 as row_no, 'migration 000100 needed: decide_leave_approval still sums every comp-day row (no lapsed-credit exclusion; after row 72 it names comp_day_spendable instead, which also counts as installed)' as check_name,
       case when pg_get_functiondef('public.decide_leave_approval(uuid,approval_decision,text)'::regprocedure) !~ 'comp_day_lapsed_unswept|comp_day_spendable' then 'yes (migration needed)' else 'no (already installed)' end as result
union all select 2, 'migration 000100 needed: submit_leave_request still stores p_total_days unchecked',
       case when pg_get_functiondef('public.submit_leave_request(text,date,date,boolean,boolean,numeric,text)'::regprocedure) !~ 'leave_expected_total_days' then 'yes (migration needed)' else 'no (already installed)' end
union all select 3, 'migration 000100 needed: the one-adjustment-per-window index still counts approved rows',
       case when exists (select 1 from pg_indexes where indexname = 'recovery_credit_requests_active_adjustment_per_window' and indexdef ~ 'cancelled') then 'yes (migration needed)' else 'no (already installed or index missing: stop and ask if missing)' end
union all select 4, 'migration 000200 needed: sync_attendance_presence_for_day does not yet clear a vacated self-clock date',
       case when pg_get_functiondef('public.sync_attendance_presence_for_day(uuid,date)'::regprocedure) !~ 'F10' then 'yes (migration needed)' else 'no (already installed)' end
union all select 5, 'information (APPROXIMATE, a conservative candidate count, not the exact figure): earned Recovery credits whose own expiry date has passed and that no expiry row names yet. A spend may already have used some of them and one credit does not hide another; the exact days per employee come from attrec_20c_verify_spendable_readonly.sql row 9 after row 72 is installed',
       (select count(*)::text from public.comp_day_ledger l where l.entry_type = 'earned' and l.expiry_date is not null and l.expiry_date <= current_date
          and not exists (select 1 from public.comp_day_ledger x where x.entry_type = 'expired' and x.reference_id = l.id))
union all select 6, 'information: approved window top-up/reduction requests (the index change lets a later correction raise a new one)',
       (select count(*)::text from public.recovery_credit_requests where event_type in ('window_top_up','window_reduction') and status = 'approved')
union all select 7, 'information: self-clock presence rows that are present with no clock segment on that local date (what the F10 fix clears when a date is next synced)',
       (select count(*)::text from public.attendance_records ar join public.employees e on e.id = ar.employee_id
         where ar.source = 'self_clock' and ar.status = 'present'
           and not exists (select 1 from public.attendance_segments s where s.employee_id = ar.employee_id and (s.segment_start at time zone public.country_timezone(e.country_code))::date = ar.work_date))
union all select 8, 'information: pending and approved leave requests (the day-count check only applies to NEW submissions)',
       (select count(*)::text from public.leave_requests where status in ('submitted','pending_approval','approved'))
union all select 9, 'information: employees whose country has no active leave_rules policy at today (the day-count check is skipped for them, as the app already blocks submission)',
       (select count(*)::text from public.employees e where e.deleted_at is null and not exists (select 1 from public.policy_versions pv where pv.country_code = e.country_code and pv.policy_type = 'leave_rules' and pv.status = 'active' and pv.effective_from <= current_date and (pv.effective_to is null or pv.effective_to >= current_date)))
order by 1;
