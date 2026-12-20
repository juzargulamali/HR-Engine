-- READ-ONLY verification for 20270125000100_request_cancellation_integrity. Changes nothing. 'check' rows must say OK; 'information' rows are counts only.
select 1 as row_no, 'check' as kind, 'trigger reimbursement_claims_status_guard is on reimbursement_claims and enabled' as check_name,
       case when exists (select 1 from pg_trigger where tgname = 'reimbursement_claims_status_guard' and tgrelid = 'public.reimbursement_claims'::regclass and tgenabled = 'O' and not tgisinternal) then 'OK' else 'FAIL' end as result
union all select 2, 'check', 'trigger timesheets_status_guard is on timesheets and enabled',
       case when exists (select 1 from pg_trigger where tgname = 'timesheets_status_guard' and tgrelid = 'public.timesheets'::regclass and tgenabled = 'O' and not tgisinternal) then 'OK' else 'FAIL' end
union all select 3, 'check', 'trigger approvals_source_guard is on approvals and enabled',
       case when exists (select 1 from pg_trigger where tgname = 'approvals_source_guard' and tgrelid = 'public.approvals'::regclass and tgenabled = 'O' and not tgisinternal) then 'OK' else 'FAIL' end
union all select 4, 'check', 'trigger reimbursement_claim_lines_claim_lock is on reimbursement_claim_lines and enabled',
       case when exists (select 1 from pg_trigger where tgname = 'reimbursement_claim_lines_claim_lock' and tgrelid = 'public.reimbursement_claim_lines'::regclass and tgenabled = 'O' and not tgisinternal) then 'OK' else 'FAIL' end
union all select 5, 'check', 'the three guard functions cannot be called by anon, authenticated or public',
       case when to_regprocedure('public.request_status_guard()') is not null and to_regprocedure('public.approval_source_guard()') is not null and to_regprocedure('public.claim_line_claim_lock()') is not null
                 and not has_function_privilege('anon', 'public.request_status_guard()', 'execute') and not has_function_privilege('authenticated', 'public.request_status_guard()', 'execute')
                 and not has_function_privilege('anon', 'public.approval_source_guard()', 'execute') and not has_function_privilege('authenticated', 'public.approval_source_guard()', 'execute')
                 and not has_function_privilege('anon', 'public.claim_line_claim_lock()', 'execute') and not has_function_privilege('authenticated', 'public.claim_line_claim_lock()', 'execute')
            then 'OK' else 'FAIL' end
union all select 6, 'check', 'the four actions and the stale-step list exist, signed-in people may call them, signed-out callers may not',
       case when (select bool_and(to_regprocedure(f) is not null and has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
                  from unnest(array['public.submit_reimbursement_claim(uuid)', 'public.cancel_reimbursement_claim(uuid)', 'public.submit_timesheet(uuid)', 'public.cancel_timesheet(uuid)', 'public.my_stale_approval_ids()']) f)
            then 'OK' else 'FAIL' end
union all select 7, 'check', 'the existing protections are still present (active-session guards, claim total guard, audit triggers)',
       case when (select count(*) from pg_trigger where not tgisinternal and tgname in ('approvals_decision_active_session', 'reimbursement_claims_active_session', 'reimbursement_claims_guard_total', 'audit_approvals', 'audit_reimbursements', 'audit_timesheets')) = 6
            then 'OK' else 'FAIL: an earlier migration is missing' end
union all select 8, 'check', 'the approval functions this correction relies on are unchanged in signature',
       case when to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)') is not null and to_regprocedure('public.create_initial_approval(approvable_entity, uuid)') is not null then 'OK' else 'FAIL' end
union all select 9, 'check', 'the approvals guard refuses approving or routing an expense claim that has no expense (claims submitted empty before the correction)',
       case when (select p.prosrc like '%has no expense, so it cannot be approved%' and p.prosrc like '%has no expense, so it cannot be sent for a decision%'
                  from pg_proc p where p.oid = to_regprocedure('public.approval_source_guard()')) then 'OK' else 'FAIL' end
union all select 10, 'information', 'pending steps that can no longer be decided (left from before; hidden from queues, not repaired: owner decision)',
       (select count(*) from public.approvals a where a.decision = 'pending' and (
          (a.entity_type = 'reimbursement_claim' and not exists (select 1 from public.reimbursement_claims c where c.id = a.entity_id and c.deleted_at is null and c.status in ('submitted', 'pending_approval')))
          or (a.entity_type = 'timesheet' and not exists (select 1 from public.timesheets t where t.id = a.entity_id and t.status in ('submitted', 'pending_approval')))))::text
union all select 11, 'information', 'expense claims waiting for a decision / timesheets waiting for a decision',
       (select count(*) from public.reimbursement_claims where status in ('submitted', 'pending_approval'))::text || ' / ' || (select count(*) from public.timesheets where status in ('submitted', 'pending_approval'))::text
union all select 12, 'information', 'expense claims waiting for a decision with no expense (cannot be approved; reject or cancel: owner or approver decision, nothing automatic)',
       (select count(*) from public.reimbursement_claims c where c.status in ('submitted', 'pending_approval')
          and not exists (select 1 from public.reimbursement_claim_lines l where l.claim_id = c.id and l.amount > 0))::text
order by 1;
