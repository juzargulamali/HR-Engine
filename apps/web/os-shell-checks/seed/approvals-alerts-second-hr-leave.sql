-- LOCAL throwaway database only: another overdue leave request of the sole HR employee, for the temporary-cover step of approvals-alerts-flow.mjs.
begin; set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated"}', true);
select submit_leave_request('sick', current_date + 45, current_date + 45, false, false, 1, 'Fictional appointment');
commit;
update approvals set created_at = now() - interval '12 days' where entity_type = 'leave_request' and decision = 'pending'
  and entity_id in (select id from leave_requests where employee_id = '00000000-0000-4000-8000-0000000000e2');
