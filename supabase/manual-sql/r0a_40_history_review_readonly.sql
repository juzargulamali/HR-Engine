-- R0A approval integrity: OPTIONAL, READ-ONLY review of past decisions. Changes nothing. Returns counts only: no names, no ids, no amounts.
-- Purpose: after the correction, see whether any past decision deserves a closer look. It cannot prove misuse and must not be read that way.
--   * A decision with no recorded person is NOT evidence of misuse on its own, and a comment is NOT evidence of automation on its own.
--   * Row 3 counts a decision as documented automation only when everything that the one automated approval produces is present together:
--     a Recovery credit, first step, approved; the step is assigned to the applicant; the applicant held CEO or CTO in that company at the
--     time; the step was created and decided in the same transaction (the audit rows of its creation and its decision carry the same
--     time and neither names a person); the request stands approved; and the audit trail's origin is the scheduled processor.
--   * Row 4 (inconclusive) holds decisions with no recorded person that claim or resemble automation but lack part of that evidence
--     (for example the automatic-approval comment on another kind of request, or an owner-session run whose origin reads "system").
--   * Rows 4 to 7 and 10 to 12 are starting lists for people to check against email, payroll and attendance records. Nothing here edits history.
-- How a decision is read: the audit trail row written when an approvals row left 'pending' (audit_log, table approvals, action update).
with decided as (
  select a.id, a.entity_type, a.entity_id, a.step_order, a.approver_id, a.comments, a.decision
  from public.approvals a where a.decision in ('approved', 'rejected')
), trail as (
  select d.*, t.actor_id, t.origin, t.occurred_at, (t.occurred_at is not null) as has_trail
  from decided d
  left join lateral (
    select l.actor_id, l.origin, l.occurred_at from public.audit_log l
    where l.table_name = 'approvals' and l.record_id = d.id and l.action = 'update'
      and l.before_data->>'decision' = 'pending' and l.after_data->>'decision' in ('approved', 'rejected')
    order by l.occurred_at desc limit 1
  ) t on true
), evidence as (
  select t.*,
    (t.comments like 'Approved automatically:%') as says_automatic,
    (t.entity_type = 'recovery_credit' and t.step_order = 1 and t.decision = 'approved' and t.approver_id is not null
      and exists (select 1 from public.recovery_credit_requests r join public.employees e on e.id = r.employee_id
                  where r.id = t.entity_id and r.status = 'approved' and e.user_id = t.approver_id
                    and exists (select 1 from public.user_roles ur where ur.user_id = e.user_id and ur.role in ('ceo', 'cto')
                                  and (ur.company_id is null or ur.company_id = e.company_id)
                                  and ur.granted_at <= t.occurred_at and (ur.revoked_at is null or ur.revoked_at > t.occurred_at)))
      and exists (select 1 from public.audit_log c where c.table_name = 'approvals' and c.record_id = t.id and c.action = 'insert'
                    and c.actor_id is null and c.occurred_at = t.occurred_at)) as eligible_event
  from trail t
), classed as (
  select *, case
    when not has_trail then 'missing_history'
    when actor_id is not null and (approver_id is null or actor_id = approver_id) then 'consistent'
    when actor_id is not null then 'other_person'
    when eligible_event and says_automatic and origin = 'processor' then 'documented_system'
    when eligible_event or says_automatic or origin = 'processor' then 'inconclusive'
    else 'no_person_recorded' end as class
  from evidence
), runs as (
  select r.id, r.generated_by, r.authorized_by, r.status,
         (select a.id from public.approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = r.id and a.decision = 'approved' order by a.step_order desc limit 1) as final_step
  from public.payroll_export_runs r where r.authorized_by is not null or r.authorized_at is not null
)
select 1 as row_no, 'information' as kind, 'approval steps approved or rejected, all types' as what, (select count(*) from classed)::text as count
union all select 2, 'information', 'consistent: the audit trail names the assigned approver (or, for a queue step, a signed-in person)', (select count(*) from classed where class = 'consistent')::text
union all select 3, 'documented system decision', 'the scheduled processor approved a CEO or CTO''s own Recovery credit: eligible event, decision and processor origin all present', (select count(*) from classed where class = 'documented_system')::text
union all select 4, 'inconclusive: review', 'no person recorded; claims or resembles automation but part of the evidence is missing (comment alone, wrong kind of request, or origin not the processor)', (select count(*) from classed where class = 'inconclusive')::text
union all select 5, 'missing history', 'no audit trail row for the decision (older than the trail, or not captured): nothing can be concluded', (select count(*) from classed where class = 'missing_history')::text
union all select 6, 'needs a closer look', 'no person recorded and nothing that points to automation', (select count(*) from classed where class = 'no_person_recorded')::text
union all select 7, 'needs a closer look', 'the audit trail names a different person from the assigned approver', (select count(*) from classed where class = 'other_person')::text
union all select 8, 'information', 'rows 4 and 6 by type (type=count)', (select coalesce(string_agg(entity_type || '=' || n, ', ' order by entity_type), 'none') from (select entity_type::text, count(*) as n from classed where class in ('inconclusive', 'no_person_recorded') group by 1) x)
union all select 9, 'information', 'payroll runs carrying an authorisation', (select count(*) from runs)::text
union all select 10, 'needs a closer look', 'payroll runs whose recorded authoriser is the person who generated the run', (select count(*) from runs where authorized_by = generated_by)::text
union all select 11, 'needs a closer look', 'payroll runs whose recorded authoriser is not the approver of the final approved step, or not the person the audit trail names for it',
  (select count(*) from runs r join classed c on c.id = r.final_step where (c.approver_id is not null and r.authorized_by is distinct from c.approver_id) or (c.actor_id is not null and r.authorized_by is distinct from c.actor_id))::text
union all select 12, 'needs a closer look', 'payroll runs carrying an authorisation with no approved step at all', (select count(*) from runs where final_step is null)::text
union all select 13, 'information', 'payroll runs whose final step has no person in the audit trail (also counted in rows 4, 5 or 6)', (select count(*) from runs r join classed c on c.id = r.final_step where c.class in ('inconclusive', 'no_person_recorded', 'missing_history'))::text
union all select 14, 'information', 'approved-leave deductions recorded under the requester''s own account (expected for a CEO or CTO; otherwise compare with rows 6 and 7)',
  (select count(*) from public.leave_ledger l join public.employees e on e.id = l.employee_id where l.reference_type = 'leave_request' and l.entry_type = 'deduction' and l.created_by = e.user_id)::text
union all select 15, 'information', 'steps closed because the requester withdrew the request (not decisions; not classified above)', (select count(*) from public.approvals where decision not in ('pending', 'approved', 'rejected'))::text
order by 1;
