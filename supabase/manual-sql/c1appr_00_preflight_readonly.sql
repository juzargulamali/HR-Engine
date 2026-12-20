-- READ-ONLY preflight for 20270125000100_request_cancellation_integrity (Session C1, findings F-01 and F-02). Changes nothing.
-- COUNTS ONLY: no names, ids or amounts. 'check' rows must say OK; 'information' rows are counts to read and keep.
--
-- What the counts mean. Rows 2 to 9 are records that existed before the correction. The migration does NOT change any of them:
--   * a pending step on a cancelled, decided or missing request can no longer be decided (the database refuses) and no longer shows in the approver's queue or counts;
--   * a claim already submitted with no expense (row 7) stays where it is: it can no longer be approved or sent to an approver, only rejected by its approver or
--     cancelled by the person who sent it. Nothing is rejected or cancelled automatically;
--   * a claim that was cancelled and then approved, or already exported, is left exactly as it is. Whether to reverse it is an OWNER DECISION (flagged, not repaired).
-- What this cannot tell (row 14): history older than the audit log, or changed outside the app, leaves no trace to count.
select 1 as row_no, 'check' as kind, 'the tables this correction guards exist (claims, claim lines, timesheets, approvals)' as check_name,
       case when to_regclass('public.reimbursement_claims') is not null and to_regclass('public.reimbursement_claim_lines') is not null
                 and to_regclass('public.timesheets') is not null and to_regclass('public.approvals') is not null
                 and to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)') is not null
                 and to_regprocedure('public.create_initial_approval(approvable_entity, uuid)') is not null
                 and to_regprocedure('public.pay_session_active()') is not null
            then 'OK' else 'MISSING: stop and ask' end as result
union all select 2, 'information', 'cancelled expense claims that still have a pending approval step',
       (select count(distinct c.id) from public.reimbursement_claims c join public.approvals a on a.entity_type = 'reimbursement_claim' and a.entity_id = c.id and a.decision = 'pending' where c.status = 'cancelled')::text
union all select 3, 'information', 'cancelled timesheets that still have a pending approval step',
       (select count(distinct t.id) from public.timesheets t join public.approvals a on a.entity_type = 'timesheet' and a.entity_id = t.id and a.decision = 'pending' where t.status = 'cancelled')::text
union all select 4, 'information', 'pending approval steps whose expense claim or timesheet is missing, deleted, or already approved or rejected',
       (select count(*) from public.approvals a where a.decision = 'pending' and (
          (a.entity_type = 'reimbursement_claim' and not exists (select 1 from public.reimbursement_claims c where c.id = a.entity_id and c.deleted_at is null and c.status in ('submitted', 'pending_approval', 'cancelled')))
          or (a.entity_type = 'timesheet' and not exists (select 1 from public.timesheets t where t.id = a.entity_id and t.status in ('submitted', 'pending_approval', 'cancelled')))))::text
union all select 5, 'information', 'submitted or pending expense claims with no pending approval step',
       (select count(*) from public.reimbursement_claims c where c.deleted_at is null and c.status in ('submitted', 'pending_approval')
          and not exists (select 1 from public.approvals a where a.entity_type = 'reimbursement_claim' and a.entity_id = c.id and a.decision = 'pending'))::text
union all select 6, 'information', 'submitted or pending timesheets with no pending approval step',
       (select count(*) from public.timesheets t where t.status in ('submitted', 'pending_approval')
          and not exists (select 1 from public.approvals a where a.entity_type = 'timesheet' and a.entity_id = t.id and a.decision = 'pending'))::text
union all select 7, 'information', 'submitted or pending expense claims with no expense line (total 0.00)',
       (select count(*) from public.reimbursement_claims c where c.deleted_at is null and c.status in ('submitted', 'pending_approval')
          and not exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = c.id))::text
union all select 8, 'information', 'approved expense claims with no expense line (total 0.00)',
       (select count(*) from public.reimbursement_claims c where c.deleted_at is null and c.status = 'approved'
          and not exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = c.id))::text
union all select 9, 'information', 'expense claims or timesheets with more than one pending approval step',
       (select count(*) from (select 1 from public.approvals a where a.decision = 'pending' and a.entity_type in ('reimbursement_claim', 'timesheet') group by a.entity_type, a.entity_id having count(*) > 1) x)::text
union all select 10, 'information', 'approved expense claims whose history shows a cancellation before the approval',
       (select count(*) from public.reimbursement_claims c where c.status = 'approved' and exists (
          select 1 from public.audit_log x where x.table_name = 'reimbursement_claims' and x.record_id = c.id and x.action = 'update'
            and x.before_data ->> 'status' = 'cancelled' and x.after_data ->> 'status' in ('approved', 'pending_approval')))::text
union all select 11, 'information', '... of which already on a payroll export line',
       (select count(*) from public.reimbursement_claims c where c.status = 'approved' and exists (
          select 1 from public.audit_log x where x.table_name = 'reimbursement_claims' and x.record_id = c.id and x.action = 'update'
            and x.before_data ->> 'status' = 'cancelled' and x.after_data ->> 'status' in ('approved', 'pending_approval'))
          and exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = c.id))::text
union all select 12, 'information', '... of which on a payroll run already approved or marked sent',
       (select count(*) from public.reimbursement_claims c where c.status = 'approved' and exists (
          select 1 from public.audit_log x where x.table_name = 'reimbursement_claims' and x.record_id = c.id and x.action = 'update'
            and x.before_data ->> 'status' = 'cancelled' and x.after_data ->> 'status' in ('approved', 'pending_approval'))
          and exists (select 1 from public.payroll_export_lines l join public.payroll_export_runs r on r.id = l.run_id
                      where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = c.id and (r.status = 'approved' or r.sent_at is not null)))::text
union all select 13, 'information', 'approved timesheets whose history shows a cancellation before the approval (no ledger or pay effect)',
       (select count(*) from public.timesheets t where t.status = 'approved' and exists (
          select 1 from public.audit_log x where x.table_name = 'timesheets' and x.record_id = t.id and x.action = 'update'
            and x.before_data ->> 'status' = 'cancelled' and x.after_data ->> 'status' in ('approved', 'pending_approval')))::text
union all select 14, 'information', 'audit history available for rows 10 to 13: expense claim updates recorded / earliest (date only)',
       (select count(*)::text || ' / ' || coalesce(min(occurred_at)::date::text, 'none') from public.audit_log where table_name = 'reimbursement_claims' and action = 'update')
union all select 15, 'information', 'already installed? (the three triggers present)',
       case when (select count(*) from pg_trigger where not tgisinternal and tgname in ('reimbursement_claims_status_guard', 'timesheets_status_guard', 'approvals_source_guard')) = 3
            then 'yes (re-apply is safe)' else 'not yet' end
order by 1;
