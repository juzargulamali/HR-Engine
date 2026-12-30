-- Round B (rows 117 to 119). READ ONLY. Run before applying and again after: rows 1 to 8 must be identical. It returns counts and totals only, no names.
select n, item, value from (
  select 1 as n, 'claims by status and currency' as item, coalesce(string_agg(status || ' ' || currency || ': ' || k || ' / ' || s, '; ' order by status, currency), 'none') as value
    from (select status::text, currency, count(*) as k, sum(total_amount) as s from public.reimbursement_claims where deleted_at is null group by 1, 2) a
  union all select 2, 'claim lines: count, total, with a receipt', count(*) || ' / ' || coalesce(sum(amount), 0) || ' / ' || count(receipt_file_path) from public.reimbursement_claim_lines
  union all select 3, 'claim lines fingerprint', coalesce(md5(string_agg(id::text || claim_id::text || amount::text || expense_date::text || coalesce(receipt_file_path, ''), ',' order by id)), 'none') from public.reimbursement_claim_lines
  union all select 4, 'claim approval steps by decision', coalesce(string_agg(decision || ': ' || k, '; ' order by decision), 'none')
    from (select decision::text, count(*) as k from public.approvals where entity_type = 'reimbursement_claim' group by 1) d
  union all select 5, 'payroll runs: count, sent', count(*) || ' / ' || count(sent_at) from public.payroll_export_runs
  union all select 6, 'payroll claim lines: count and total by currency', coalesce(string_agg(currency || ': ' || k || ' / ' || s, '; ' order by currency), 'none')
    from (select currency, count(*) as k, sum(amount) as s from public.payroll_export_lines where source_reference_type = 'reimbursement_claim' group by 1) p
  union all select 7, 'project actual rows: count and linked claims', count(*) || ' / ' || count(claim_id) from public.pbx_actual_rows
  union all select 8, 'receipt objects', count(*)::text from storage.objects where bucket_id = 'receipts'
) t order by n;
