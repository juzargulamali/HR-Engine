-- LOCAL throwaway database only: a second fictional expense of the Finance employee, for the uncertain-transfer steps of approvals-alerts-flow.mjs.
begin; set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000b2","role":"authenticated"}', true);
select expense_submit((r->>'claim_id')::uuid, (r->>'version')::int, null) from (select expense_save(jsonb_build_object('kind', 'internal', 'employee_id', '00000000-0000-4000-8000-0000000000f2', 'expense_date', current_date - 1, 'amount', 55, 'category', 'travel', 'purpose', 'Fictional courier', 'receipt_path', '00000000-0000-4000-8000-00000000a001/00000000-0000-4000-8000-0000000000f2/receipts/courier.pdf')) as r) s;
commit;
