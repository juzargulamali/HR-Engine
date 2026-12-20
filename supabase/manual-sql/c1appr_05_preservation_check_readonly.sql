-- READ-ONLY preservation check for 20270125000100_request_cancellation_integrity. Changes nothing.
-- Run it BEFORE the migration and keep the result; run it AFTER (and after a rollback, and after a re-apply). Every row must be identical each time:
-- the migration, its rollback and its re-application change no data. (If people used the system between two runs, a difference is real use: look at which table.)
-- Counts and fingerprints only: no names, ids or amounts are shown.
select 'reimbursement_claims' as table_name, count(*)::text as row_count, coalesce(md5(string_agg(md5(row(c.id, c.status, c.total_amount, c.submitted_at, c.decided_at, c.deleted_at)::text), '' order by c.id)), 'empty') as fingerprint from public.reimbursement_claims c
union all select 'reimbursement_claim_lines', count(*)::text, coalesce(md5(string_agg(md5(row(l.id, l.claim_id, l.line_no, l.amount, l.receipt_file_path)::text), '' order by l.id)), 'empty') from public.reimbursement_claim_lines l
union all select 'timesheets', count(*)::text, coalesce(md5(string_agg(md5(row(t.id, t.status, t.submitted_at, t.decided_at)::text), '' order by t.id)), 'empty') from public.timesheets t
union all select 'timesheet_entries', count(*)::text, coalesce(md5(string_agg(md5(row(e.id, e.timesheet_id, e.hours)::text), '' order by e.id)), 'empty') from public.timesheet_entries e
union all select 'approvals', count(*)::text, coalesce(md5(string_agg(md5(row(a.id, a.entity_type, a.entity_id, a.step_order, a.approver_id, a.decision, a.decided_at, a.comments, a.created_at)::text), '' order by a.id)), 'empty') from public.approvals a
union all select 'payroll_export_runs', count(*)::text, coalesce(md5(string_agg(md5(row(r.id, r.status, r.sent_at, r.authorized_by, r.authorized_at)::text), '' order by r.id)), 'empty') from public.payroll_export_runs r
union all select 'payroll_export_lines', count(*)::text, coalesce(md5(string_agg(md5(row(p.id, p.run_id, p.component_code, p.amount, p.source_reference_id)::text), '' order by p.id)), 'empty') from public.payroll_export_lines p
order by 1;
