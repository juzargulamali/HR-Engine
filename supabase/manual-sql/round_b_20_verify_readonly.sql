-- Round B (rows 117 to 119). READ ONLY. Run after applying. Every row must say OK.
select check_name, case when ok then 'OK' else 'STOP' end as result from (values
  (1, 'the eight expense tables exist with row level security on',
     (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relname in ('expense_settings', 'expense_batches', 'expense_items', 'expense_allocations', 'expense_events', 'expense_payments', 'expense_evidence', 'expense_discarded_uploads') and relrowsecurity) = 8),
  (2, 'signed-in and anonymous roles have no direct access to them',
     not exists (select 1 from (values ('expense_settings'), ('expense_batches'), ('expense_items'), ('expense_allocations'), ('expense_events'), ('expense_payments'), ('expense_evidence'), ('expense_discarded_uploads')) t(n), (values ('anon'), ('authenticated')) r(role)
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
  (9, 'the claim position function knows direct and company payments', pg_get_functiondef('public.claim_payroll_positions(uuid[])'::regprocedure) like '%claim_not_owed_reason%'),
  (10, 'the reimbursements report scopes a split cost and keeps non-payroll money apart', exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = '_rpt_rows' and prosrc like '%_rpt_claim_share%' and prosrc like '%claim_not_owed_reason%')
     and exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'rpt_report' and prosrc like '%your part only%')),
  (11, 'the team relationship cannot read a split claim whole', (select count(*) from pg_policies where schemaname = 'public' and policyname in ('reimbursement_split_share', 'reimbursement_lines_split_share') and permissive = 'RESTRICTIVE') = 2),
  (12, 'a discarded upload cannot be linked afterwards', (select count(*) from pg_trigger where not tgisinternal and tgname = 'expense_refuse_discarded') = 3),
  (13, 'an advance line may name the receipt entered for it', exists (select 1 from pg_constraint where conname = 'pbx_actual_rows_claim' and pg_get_constraintdef(oid) like '%advance%')),
  (14, 'the final-expenses save keeps the chosen receipt and nothing is linked by itself', pg_get_functiondef('public.pbx_save_actuals_draft(uuid,integer,jsonb,jsonb)'::regprocedure) like '%v_via is distinct from ''advance''%'
     and to_regprocedure('public.expense_actual_matches(uuid)') is not null and to_regprocedure('public.expense_advance_receipts(uuid)') is not null),
  (15, 'an unfinished import is discarded only in the version that was seen', to_regprocedure('public.expense_batch_discard(uuid,integer)') is not null and to_regprocedure('public.expense_batch_discard(uuid)') is null),
  (16, 'a person who has left can be reimbursed: the rule is in the save, the confirmation, the participants and the reminders',
     to_regprocedure('public.expense_offline_payer(uuid)') is not null and to_regprocedure('public.expense_can_enter_for_others()') is not null
     and coalesce((select bool_and(pg_get_functiondef(f::regprocedure) like m) from (values
            ('public.expense_confirm_offline(uuid,integer,text)', '%expense_offline_payer%'),
            ('public.expense_participants(uuid)', '%payer confirmation recorded offline%'),
            ('public.expense_run_reminders(timestamp with time zone)', '%expense_confirmers%'),
            ('public.expense_confirmers(uuid)', '%expense_resolvers%'),
            ('public.expense_resolve_stranded(uuid,integer,text)', '%expense_stranded%')) t(f, m)), false)
     and has_function_privilege('authenticated', 'public.expense_resolve_stranded(uuid,integer,text)', 'execute')
     and not has_function_privilege('anon', 'public.expense_resolve_stranded(uuid,integer,text)', 'execute')
     and not has_function_privilege('authenticated', 'public.expense_stranded(uuid)', 'execute')
     and not has_function_privilege('authenticated', 'public.expense_resolvers(uuid)', 'execute')),
  (17, 'a cost outside employment is refused at sending and at every later step, however late the exit is processed',
     to_regprocedure('public.expense_date_problem(uuid,date,boolean)') is not null
     and (select count(distinct tgname) from pg_trigger where not tgisinternal and tgname in ('expense_date_guard', 'expense_run_date_guard')) = 2
     and coalesce((select bool_and(pg_get_functiondef(f::regprocedure) like m) from (values
            ('public.expense_submit(uuid,integer,text)', '%expense_date_problem%'),
            ('public.claim_not_owed_reason(uuid)', '%outside_employment%')) t(f, m)), false)),
  (18, 'a retry is matched against what is stored, and the matching functions are closed',
     to_regprocedure('public._exp_same(public.expense_items,jsonb)') is not null
     and pg_get_functiondef('public.expense_save(jsonb)'::regprocedure) like '%_exp_replay%'
     and not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname in ('_exp_same', '_exp_replay', 'expense_date_problem', 'expense_date_guard', 'expense_run_date_guard')
                     and (has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('anon', oid, 'execute'))))
) as t(n, check_name, ok) order by n;
