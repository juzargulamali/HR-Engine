-- Round A. READ ONLY. After each row: that row's lines say OK (later rows say NOT YET until installed).
with f as (
  select (select count(*) from pg_proc where proname = 'leave_hr_final_reasons') > 0 as h113, to_regclass('public.hr_correction_notices') is not null as h114,
         to_regclass('public.pay_term_authorities') is not null as h115, to_regprocedure('public.hr_exit_correction_notice()') is not null as h116
), off as (
  select coalesce(string_agg(key, ', ' order by key), '') as keys from hr_integrity_switches where not enabled and key in ('leave_manager_then_hr', 'correction_employee_review', 'pay_founder_authority', 'exit_correction_executive', 'first_salary_check')
)
select 113 as row_no, 'row 113: manager confirms, then one HR decision' as check_name, case when not h113 then 'NOT YET'
  when (select count(*) from pg_trigger where tgname = 'leave_hr_item_order_guard' and tgenabled = 'O') = 3 and has_function_privilege('authenticated', 'public.leave_hr_final_waiting()', 'execute')
   and not has_function_privilege('anon', 'public.leave_hr_final_waiting()', 'execute') then 'OK' else 'FAIL' end as result from f
union all select 114, 'row 114: corrections reviewed by the employee; reminders not scheduled', case when not h114 then 'NOT YET'
  when (select bool_and(c.relrowsecurity) from pg_class c where c.relname in ('hr_correction_notices', 'hr_correction_events', 'hr_reminder_log', 'hr_attendance_gaps', 'hr_attendance_changes'))
   and (select count(*) from pg_trigger where tgname = 'hr_attendance_hold_guard' and tgenabled = 'O') = 2
   and exists (select 1 from pg_trigger where tgname = 'hr_attendance_first_absence_notice' and tgenabled = 'O') and not has_table_privilege('authenticated', 'public.hr_attendance_changes', 'select')
   and not has_function_privilege('anon', 'public.hr_attention_items()', 'execute')
   and not has_table_privilege('authenticated', 'public.hr_attendance_gaps', 'select') and not has_function_privilege('anon', 'public.hr_attendance_gap_list()', 'execute')
   and not has_table_privilege('authenticated', 'public.hr_correction_notices', 'select') and not has_function_privilege('authenticated', 'public.hr_run_reminders(timestamptz)', 'execute')
   and exists (select 1 from pg_trigger where tgname = 'hr_balance_review_independence' and tgenabled = 'O')
   and to_regprocedure('public.hr_attendance_change_apply(uuid)') is null and to_regprocedure('public.hr_attendance_change_withdraw(uuid)') is null
   and to_regprocedure('public.hr_attendance_change_apply(uuid, uuid, integer)') is not null and to_regprocedure('public.hr_attendance_change_withdraw(uuid, uuid, integer)') is not null
   and to_regprocedure('public._hr_attendance_gap_route(uuid, date, uuid)') is null
   and coalesce((select pg_get_function_result(p.oid) from pg_proc p where p.oid = to_regprocedure('public.hr_attendance_gap_report(date, time without time zone, time without time zone, text, uuid, text)')), '') = 'jsonb'
   and position('gap_already_on_record' in pg_get_functiondef(to_regprocedure('public.hr_attendance_gap_resolve(uuid, boolean, text)'))) > 0
   and position('attendance_overlap' in pg_get_functiondef(to_regprocedure('public.hr_add_missing_attendance(uuid, timestamp with time zone, timestamp with time zone, text, text, uuid, text)'))) > 0 then 'OK' else 'FAIL' end from f
union all select 115, 'row 115: founder authority, then Finance', case when not h115 then 'NOT YET'
  when has_function_privilege('authenticated', 'public.pay_change_authorise(uuid, text)', 'execute') and not has_table_privilege('authenticated', 'public.pay_term_authorities', 'select')
   and exists (select 1 from pg_trigger where tgname = 'approvals_payroll_first_salary_guard' and tgenabled = 'O') and not has_table_privilege('authenticated', 'public.payroll_first_salary_checks', 'select')
   and (select count(*) from pg_trigger where tgname in ('payroll_first_salary_send_guard', 'payroll_first_salary_file_guard') and tgenabled = 'O') = 2
   and to_regclass('public.payroll_salary_splits') is not null and not has_table_privilege('authenticated', 'public.payroll_salary_splits', 'select')
   and has_function_privilege('authenticated', 'public.payroll_first_salary_split(uuid, uuid, text, numeric, numeric, text)', 'execute') and not has_function_privilege('anon', 'public.payroll_first_salary_split(uuid, uuid, text, numeric, numeric, text)', 'execute')
   and not has_function_privilege('authenticated', 'public._payroll_shared_month(uuid, date)', 'execute')
   and to_regprocedure('public._payroll_employments(uuid)') is not null and not has_function_privilege('authenticated', 'public._payroll_employments(uuid)', 'execute')
   and not has_function_privilege('authenticated', 'public._payroll_month_employments(uuid, date)', 'execute')
   and not has_function_privilege('authenticated', 'public._payroll_first_salary_participant(uuid, uuid)', 'execute') and not has_function_privilege('authenticated', 'public._payroll_move_final_step(uuid)', 'execute')
   and not has_function_privilege('authenticated', 'public.payroll_run_actor_block(uuid, text, uuid)', 'execute')
   and position('_payroll_first_salary_participant' in pg_get_functiondef(to_regprocedure('public.payroll_run_actor_block(uuid, text, uuid)'))) > 0
   and not has_table_privilege('authenticated', 'public.payroll_prior_pay_evidence', 'select') and to_regprocedure('public.payroll_prior_pay_confirm(uuid, uuid, text)') is null and not has_function_privilege('anon', 'public.payroll_prior_pay_confirm(uuid, uuid, text, date, text)', 'execute')
   and not has_function_privilege('anon', 'public.payroll_first_salary_list(uuid)', 'execute')
   and position('_payroll_statement_held' in pg_get_functiondef(to_regprocedure('public.payroll_release_statements(uuid, text, uuid[])'))) > 0
   and position('_payroll_statement_held' in pg_get_functiondef(to_regprocedure('public.payroll_statement_state(uuid)'))) > 0
   and position('earlier_employment_before_rehire' in pg_get_functiondef(to_regprocedure('public.payroll_run_inclusion_facts(uuid)'))) > 0
   and to_regprocedure('public._payroll_earlier_employment(uuid, date, date)') is not null
   and not has_function_privilege('authenticated', 'public._payroll_earlier_employment(uuid, date, date)', 'execute')
   and not has_function_privilege('authenticated', 'public._payroll_statement_held(uuid)', 'execute') then 'OK' else 'FAIL' end from f
union all select 116, 'row 116: CEO or CTO approves a corrected last day', case when not h116 then 'NOT YET'
  when exists (select 1 from pg_trigger where tgname = 'hr_exit_correction_notice' and tgenabled = 'O') then 'OK' else 'FAIL' end from f
union all select 200, 'new rules switched off by the owner (empty = all on)', keys from off
union all select 201, 'balance changes waiting without an employee notice (should be 0 after row 114)', (select case when to_regclass('public.hr_correction_notices') is null then 'NOT YET'
  else (xpath('/row/n/text()', query_to_xml('select count(*) as n from leave_balance_change_reviews r where r.status = ''waiting'' and not exists (select 1 from hr_correction_notices x where x.kind = ''leave_balance'' and x.subject_id = r.id)', false, true, '')))[1]::text end)
order by 1;
