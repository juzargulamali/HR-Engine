-- LOCAL throwaway database only: fictional people and cases for approvals-alerts-flow.mjs. Applied after the local-stack seed.
\set ON_ERROR_STOP on
-- One HR Admin in the UAE company (Hana), reporting to a founder; the founder is a CEO for all companies; two Finance people.
delete from user_roles where user_id = '00000000-0000-4000-8000-0000000000a1';
update user_roles set company_id = null where user_id = '00000000-0000-4000-8000-0000000000a3' and role = 'ceo';
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000b1', 'fin@e2e.local'), ('00000000-0000-4000-8000-0000000000b2', 'finemp@e2e.local');
insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id) values
  ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000b1', 'L-20', '00000000-0000-4000-8000-00000000a001', 'AE', 'Farah', 'Finance', '2024-01-01', '00000000-0000-4000-8000-0000000000e3'),
  ('00000000-0000-4000-8000-0000000000f2', '00000000-0000-4000-8000-0000000000b2', 'L-21', '00000000-0000-4000-8000-00000000a001', 'AE', 'Felix', 'Ledger', '2024-01-01', '00000000-0000-4000-8000-0000000000e3');
insert into user_roles (user_id, role, company_id) values
  ('00000000-0000-4000-8000-0000000000b1', 'finance', '00000000-0000-4000-8000-00000000a001'),
  ('00000000-0000-4000-8000-0000000000b2', 'finance', '00000000-0000-4000-8000-00000000a001');
update employees set manager_id = '00000000-0000-4000-8000-0000000000e3' where id = '00000000-0000-4000-8000-0000000000e2';
-- A second founder, who can take over HR's own leave decision when the reporting founder is due and away.
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000b3', 'cto@e2e.local');
insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
  ('00000000-0000-4000-8000-0000000000f3', '00000000-0000-4000-8000-0000000000b3', 'L-22', '00000000-0000-4000-8000-00000000a001', 'AE', 'Theo', 'Technical', '2024-01-01');
insert into user_roles (user_id, role) values ('00000000-0000-4000-8000-0000000000b3', 'cto');
-- A second independent Finance person, who checks a bank reversal someone else reported.
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000b4', 'fin2@e2e.local');
insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
  ('00000000-0000-4000-8000-0000000000f4', '00000000-0000-4000-8000-0000000000b4', 'L-23', '00000000-0000-4000-8000-00000000a001', 'AE', 'Nadia', 'Second', '2024-01-01');
insert into user_roles (user_id, role, company_id) values ('00000000-0000-4000-8000-0000000000b4', 'finance', '00000000-0000-4000-8000-00000000a001');
update profiles p set full_name = e.first_name || ' ' || e.last_name from employees e where e.user_id = p.id;

-- HR's own forgotten clock-out (a shift opened last Saturday, a rest day), and two long overnight shifts of one employee with alerts already acknowledged.
begin;
select set_config('recovery.defer', 'on', true);
insert into attendance_sessions (id, employee_id, clock_in_at, status) values ('00000000-0000-4000-8000-00000000c001', '00000000-0000-4000-8000-0000000000e2', date_trunc('week', now()) - interval '43 hours', 'open');
insert into attendance_segments (session_id, employee_id, work_mode, segment_start) values ('00000000-0000-4000-8000-00000000c001', '00000000-0000-4000-8000-0000000000e2', 'office', date_trunc('week', now()) - interval '43 hours');
insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status)
  select ('00000000-0000-4000-8000-00000000c10' || k)::uuid, '00000000-0000-4000-8000-0000000000e5', date_trunc('day', now()) - make_interval(days => 3 * k, hours => 4), date_trunc('day', now()) - make_interval(days => 3 * k - 1, hours => 6), 'closed' from generate_series(1, 2) k;
insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end, project_lead_employee_id)
  select id, employee_id, 'office', clock_in_at, clock_out_at, '00000000-0000-4000-8000-0000000000e7' from attendance_sessions where employee_id = '00000000-0000-4000-8000-0000000000e5';
select set_config('recovery.defer', 'off', true);
commit;
select recovery_recalculate_employee('00000000-0000-4000-8000-0000000000e5'::uuid, null, 'seed');
update recovery_alerts set status = 'acknowledged' where employee_id = '00000000-0000-4000-8000-0000000000e5';

-- Leave rules, then an employee's sick leave that the manager has left waiting.
insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
  values ('00000000-0000-4000-8000-00000000c301', 'AE', 'leave_rules', 301, '2025-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a3', now());
insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('00000000-0000-4000-8000-00000000c301', 'sick', 'Sick Leave', 'none');
begin; set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000a5","role":"authenticated"}', true);
select submit_leave_request('sick', current_date + 20, current_date + 20, false, false, 1, 'Fictional appointment');
commit;
begin; set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated"}', true);
select submit_leave_request('sick', current_date + 30, current_date + 30, false, false, 1, 'Fictional appointment');
commit;
update approvals set created_at = now() - interval '12 days' where entity_type = 'leave_request' and decision = 'pending';

-- A title and salary change prepared by HR; a Finance employee's own travel expense.
insert into compensation_details (employee_id, effective_from, base_salary, currency, allowances, created_by) values ('00000000-0000-4000-8000-0000000000e7', '2025-01-01', 1000, 'AED', '{}'::jsonb, '00000000-0000-4000-8000-0000000000a2');
begin; set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated"}', true);
select record_employment_change('00000000-0000-4000-8000-0000000000e7', current_date, 'Fictional Senior Lead', 1200, null, 'Fictional review');
commit;
begin; set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000b2","role":"authenticated"}', true);
select expense_submit((r->>'claim_id')::uuid, (r->>'version')::int, null) from (select expense_save(jsonb_build_object('kind', 'internal', 'employee_id', '00000000-0000-4000-8000-0000000000f2', 'expense_date', current_date - 1, 'amount', 42, 'category', 'travel', 'purpose', 'Fictional taxi to a supplier', 'receipt_path', '00000000-0000-4000-8000-00000000a001/00000000-0000-4000-8000-0000000000f2/receipts/taxi.pdf')) as r) s;
commit;
select type, status from (select alert_type as type, status from recovery_alerts) a order by 1;
