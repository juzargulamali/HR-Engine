-- HR Batch 1, row 97: READ-ONLY preservation snapshot. Changes nothing. Run it BEFORE migration 20270126000900 and again AFTER it (and after any
-- forward recovery). The two results must be identical: row 97 creates one new table and replaces functions; it must not change, add or remove a
-- decision, a release, a figure, a file record, a balance or a confirmation. Keep both results with the release record.
-- The 'digest' is an md5 of the ordered rows, so a change of one value shows. Only counts and digests are returned: no name, no amount, no note.
select 'payroll runs (status, figures link, approval, sent)' as what, count(*)::text as n,
       md5(coalesce(string_agg(r.id::text || r.status::text || coalesce(r.authorized_by::text, '') || coalesce(r.authorized_at::text, '') || coalesce(r.sent_at::text, '') || coalesce(r.sent_by::text, ''), ';' order by r.id), '')) as digest from payroll_export_runs r
union all select 'payroll lines (amounts)', count(*)::text, md5(coalesce(string_agg(l.id::text || l.employee_id::text || l.component_code || l.amount::text || l.currency, ';' order by l.id), '')) from payroll_export_lines l
union all select 'payroll approvals', count(*)::text, md5(coalesce(string_agg(a.id::text || a.decision::text || coalesce(a.approver_id::text, ''), ';' order by a.id), '')) from approvals a where a.entity_type::text = 'payroll_export_run'
union all select 'reconciliation file records', count(*)::text, md5(coalesce(string_agg(e.id::text || e.version::text || e.exported_by::text, ';' order by e.id), '')) from payroll_run_exports e
union all select 'pay findings (decisions, releases)', count(*)::text, md5(coalesce(string_agg(f.id::text || f.finding || f.status || coalesce(f.released_by::text, '') || coalesce(f.released_at::text, '') || coalesce(f.hr_decided_by::text, '') || jsonb_array_length(f.history)::text, ';' order by f.id), '')) from leave_pay_findings f
union all select 'leave requests (status)', count(*)::text, md5(coalesce(string_agg(r.id::text || r.status::text || coalesce(r.total_days::text, ''), ';' order by r.id), '')) from leave_requests r
union all select 'leave approvals', count(*)::text, md5(coalesce(string_agg(a.id::text || a.decision::text, ';' order by a.id), '')) from approvals a where a.entity_type::text = 'leave_request'
union all select 'leave ledger (every entry)', count(*)::text, md5(coalesce(string_agg(l.id::text || l.amount_days::text || l.entry_type::text, ';' order by l.id), '')) from leave_ledger l
union all select 'leave balance confirmations', count(*)::text, md5(coalesce(string_agg(c.id::text || c.status || c.outcome, ';' order by c.id), '')) from leave_balance_confirmations c
union all select 'leave advance agreements', count(*)::text, md5(coalesce(string_agg(x.id::text || x.status || x.advance_days::text, ';' order by x.id), '')) from leave_advance_agreements x
union all select 'role grants (active)', count(*)::text, md5(coalesce(string_agg(ur.user_id::text || ur.role::text || coalesce(ur.company_id::text, '') || coalesce(ur.country_code, ''), ';' order by ur.user_id, ur.role, ur.company_id, ur.country_code), '')) from user_roles ur where ur.revoked_at is null
order by 1;
