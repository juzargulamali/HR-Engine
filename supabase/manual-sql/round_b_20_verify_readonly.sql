-- Round B (rows 117 to 119). READ ONLY. Run after applying. Every row must say OK.
select check_name, case when ok then 'OK' else 'STOP' end as result from (values
  (1, 'the seven expense tables exist with row level security on',
     (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relname in ('expense_settings', 'expense_batches', 'expense_items', 'expense_allocations', 'expense_events', 'expense_payments', 'expense_evidence') and relrowsecurity) = 7),
  (2, 'signed-in and anonymous roles have no direct access to them',
     not exists (select 1 from (values ('expense_settings'), ('expense_batches'), ('expense_items'), ('expense_allocations'), ('expense_events'), ('expense_payments'), ('expense_evidence')) t(n), (values ('anon'), ('authenticated')) r(role)
                  where has_table_privilege(r.role, 'public.' || t.n, 'select') or has_table_privilege(r.role, 'public.' || t.n, 'insert') or has_table_privilege(r.role, 'public.' || t.n, 'update') or has_table_privilege(r.role, 'public.' || t.n, 'delete'))),
  (3, 'internal functions are closed', not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace
     and proname in ('_exp_advance', '_exp_end', '_exp_open', 'expense_operational', 'expense_clearers', 'claim_not_owed_reason', 'expense_run_reminders')
     and (has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('anon', oid, 'execute')))),
  (4, 'no expense function is open to anonymous callers', not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname like 'expense\_%' and has_function_privilege('anon', oid, 'execute'))),
  (5, 'guards are in place', (select count(distinct tgname) from pg_trigger where not tgisinternal and tgname in ('expense_claim_delete_guard', 'expense_no_legacy_step', 'expense_payroll_guard', 'expense_actual_link_guard')) = 4),
  (6, 'the receipt read policy and the two that keep referenced proof are in place', (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and (policyname = 'receipts_select_expense' or (policyname in ('receipts_keep_proof_delete', 'receipts_keep_proof_update') and permissive = 'RESTRICTIVE'))) = 3),
  (7, 'a new claim must be classified (switch on)', coalesce((select classification_required from public.expense_settings limit 1), false)),
  (8, 'only Finance reopens a settlement', pg_get_functiondef('public.pbx_reopen_settlement(uuid,text)'::regprocedure) like '%Only Finance of this company can reopen settlement%'),
  (9, 'the claim position function knows direct and company payments', pg_get_functiondef('public.claim_payroll_positions(uuid[])'::regprocedure) like '%claim_not_owed_reason%')
) as t(n, check_name, ok) order by n;
