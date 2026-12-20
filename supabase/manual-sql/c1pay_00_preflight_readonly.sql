-- READ-ONLY preflight for 20270125000200_payroll_run_status_integrity (Session C1, finding S-02). Changes nothing.
-- COUNTS ONLY: no names, ids, periods or amounts. 'check' rows must say OK; 'information' rows are counts to read and keep.
--
-- Rows 2 to 6 count payroll runs the old weakness may already have touched. The migration does NOT change any of them. A run that carries an
-- authorisation stamp or a sent date but is no longer "approved" cannot be moved by the app after the correction either: what to do with each
-- one is an OWNER DECISION (flagged, not repaired). No export is regenerated and nothing already sent is rewritten.
-- What this cannot tell: a run that was moved back and then approved again looks normal today unless the audit history (rows 5 and 7) kept the
-- move; history older than the audit log, or changed outside the app, leaves nothing to count.
select 1 as row_no, 'check' as kind, 'the tables and functions this correction guards exist' as check_name,
       case when to_regclass('public.payroll_export_runs') is not null and to_regclass('public.approvals') is not null
                 and to_regprocedure('public.guard_payroll_run_client_update()') is not null
                 and to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)') is not null
                 and to_regprocedure('public.create_initial_approval(approvable_entity, uuid)') is not null
            then 'OK' else 'MISSING: stop and ask' end as result
union all select 2, 'information', 'payroll runs carrying an authorisation stamp whose status is not approved',
       (select count(*) from public.payroll_export_runs r where (r.authorized_by is not null or r.authorized_at is not null) and r.status <> 'approved')::text
union all select 3, 'information', '... of which already marked sent',
       (select count(*) from public.payroll_export_runs r where (r.authorized_by is not null or r.authorized_at is not null) and r.status <> 'approved' and r.sent_at is not null)::text
union all select 4, 'information', 'payroll runs marked sent whose status is not approved',
       (select count(*) from public.payroll_export_runs r where r.sent_at is not null and r.status <> 'approved')::text
union all select 5, 'information', 'payroll runs whose history shows a move out of approved, rejected or pending approval back to draft or submitted',
       (select count(distinct x.record_id) from public.audit_log x where x.table_name = 'payroll_export_runs' and x.action = 'update'
          and x.before_data ->> 'status' in ('approved', 'rejected', 'pending_approval') and x.after_data ->> 'status' in ('draft', 'submitted'))::text
union all select 6, 'information', 'payroll runs submitted or pending approval with no pending approval step (nobody can act on them)',
       (select count(*) from public.payroll_export_runs r where r.status in ('submitted', 'pending_approval')
          and not exists (select 1 from public.approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = r.id and a.decision = 'pending'))::text
union all select 7, 'information', 'pending payroll approval steps on a run that is not submitted or pending approval (cannot be decided after the correction)',
       (select count(*) from public.approvals a where a.entity_type = 'payroll_export_run' and a.decision = 'pending'
          and not exists (select 1 from public.payroll_export_runs r where r.id = a.entity_id and r.status in ('submitted', 'pending_approval')))::text
union all select 8, 'information', 'audit history available for row 5: payroll run updates recorded / earliest (date only)',
       (select count(*)::text || ' / ' || coalesce(min(occurred_at)::date::text, 'none') from public.audit_log where table_name = 'payroll_export_runs' and action = 'update')
union all select 9, 'information', 'already installed? (the two triggers present)',
       case when (select count(*) from pg_trigger where not tgisinternal and tgname in ('payroll_runs_status_transition_guard', 'approvals_payroll_run_guard')) = 2
            then 'yes (re-apply is safe)' else 'not yet' end
order by 1;
