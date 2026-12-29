-- Round B (rows 117 to 119). READ ONLY. Run before applying. Every row must say OK.
select check_name, case when ok then 'OK' else 'STOP' end as result from (values
  (1, 'row 116 is applied (corrected last day by an executive)', to_regprocedure('public.hr_run_reminders(timestamptz)') is not null and exists (select 1 from public.hr_integrity_switches) is not null),
  (2, 'claims, payroll and project accounts exist', to_regclass('public.reimbursement_claims') is not null and to_regclass('public.payroll_export_lines') is not null and to_regclass('public.pbx_actual_rows') is not null),
  (3, 'the claim position and report functions this release extends exist', to_regprocedure('public.claim_payroll_positions(uuid[])') is not null and to_regprocedure('public.pbx_reopen_settlement(uuid,text)') is not null),
  (4, 'rows 117 to 119 are either not applied yet or fully applied', (to_regclass('public.expense_items') is null) = (to_regprocedure('public.expense_view(uuid)') is null))
) as t(n, check_name, ok) order by n;
