-- R0A approval integrity: OPTIONAL, READ-ONLY review of past decisions. Changes nothing. Returns counts only: no names, no ids, no amounts.
-- Purpose: after the correction, see whether any past decision deserves a closer look. It cannot prove misuse and must not be read that way:
--   * a decision with no recorded person is NOT evidence of misuse on its own. The background processor and the audit trail's own gaps produce
--     the same picture; rows 3 and 4 separate those out before row 5 counts what is left.
--   * "needs a closer look" (rows 5, 6, 9, 10, 11) means: ask the people involved, compare with email and payroll records. It is a starting list.
-- How a decision is read: the audit trail row written when an approvals row left 'pending' (audit_log, table approvals, action update).
with decided as (
  select a.id, a.entity_type, a.entity_id, a.step_order, a.approver_id, a.queue_roles, a.comments, a.decision
  from public.approvals a where a.decision in ('approved', 'rejected')
), trail as (
  select d.*, t.actor_id, t.origin, (t.record_id is not null) as has_trail
  from decided d
  left join lateral (
    select l.record_id, l.actor_id, l.origin from public.audit_log l
    where l.table_name = 'approvals' and l.record_id = d.id and l.action = 'update'
      and l.before_data->>'decision' = 'pending' and l.after_data->>'decision' in ('approved', 'rejected')
    order by l.occurred_at desc limit 1
  ) t on true
), classed as (
  select *, case
    when not has_trail then 'missing_history'
    when actor_id is null and comments like 'Approved automatically:%' then 'documented_system'
    when actor_id is null then 'no_person_recorded'
    when approver_id is not null and actor_id <> approver_id then 'other_person'
    else 'consistent' end as class
  from trail
), runs as (
  select r.id, r.generated_by, r.authorized_by, r.status,
         (select a.id from public.approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = r.id and a.decision = 'approved' order by a.step_order desc limit 1) as final_step
  from public.payroll_export_runs r where r.authorized_by is not null or r.authorized_at is not null
)
select 1 as row_no, 'information' as kind, 'approval steps approved or rejected, all types' as what, (select count(*) from classed)::text as count
union all select 2, 'information', 'consistent: the audit trail names the assigned approver (or, for a queue step, a signed-in person)', (select count(*) from classed where class = 'consistent')::text
union all select 3, 'documented system decision', 'no person recorded and the step carries the automatic-approval note (a CEO or CTO request with no approver above them)', (select count(*) from classed where class = 'documented_system')::text
union all select 4, 'missing history', 'no audit trail row for the decision (older than the trail, or not captured): nothing can be concluded', (select count(*) from classed where class = 'missing_history')::text
union all select 5, 'needs a closer look', 'no person recorded, not a documented automatic approval', (select count(*) from classed where class = 'no_person_recorded')::text
union all select 6, 'needs a closer look', 'the audit trail names a different person from the assigned approver', (select count(*) from classed where class = 'other_person')::text
union all select 7, 'information', 'row 5 by type (type=count)', (select coalesce(string_agg(entity_type || '=' || n, ', ' order by entity_type), 'none') from (select entity_type::text, count(*) as n from classed where class = 'no_person_recorded' group by 1) x)
union all select 8, 'information', 'payroll runs carrying an authorisation', (select count(*) from runs)::text
union all select 9, 'needs a closer look', 'payroll runs whose recorded authoriser is the person who generated the run', (select count(*) from runs where authorized_by = generated_by)::text
union all select 10, 'needs a closer look', 'payroll runs whose recorded authoriser is not the approver of the final approved step', (select count(*) from runs r join public.approvals a on a.id = r.final_step where a.approver_id is not null and r.authorized_by is distinct from a.approver_id)::text
union all select 11, 'needs a closer look', 'payroll runs carrying an authorisation with no approved step at all', (select count(*) from runs where final_step is null)::text
union all select 12, 'information', 'payroll runs whose final step has no person in the audit trail (subset of rows 4 and 5)', (select count(*) from runs r join classed c on c.id = r.final_step where c.class in ('no_person_recorded', 'missing_history'))::text
union all select 13, 'information', 'approved-leave deductions recorded under the requester''s own account (expected for a CEO or CTO; otherwise compare with rows 5 and 6)',
  (select count(*) from public.leave_ledger l join public.employees e on e.id = l.employee_id where l.reference_type = 'leave_request' and l.entry_type = 'deduction' and l.created_by = e.user_id)::text
union all select 14, 'information', 'steps closed because the requester withdrew the request (not decisions; not classified above)', (select count(*) from public.approvals where decision not in ('pending', 'approved', 'rejected'))::text
order by 1;
