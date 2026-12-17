-- EMERGENCY REVERSAL of 20270122000700_deactivated_approver_reads. A deactivated session with a surviving token can again READ pending approvals, timesheets and
-- Recovery Leave requests, and recovery_decider_inbox() again returns the applicant's name and request details to it (decisions stay refused by 20270122000100).
-- Exact state afterwards = before the migration: no inactive_session_approver_read policies; recovery_decider_inbox is the 20261216000600 definition verbatim.
-- Does not touch pay_session_active(), Stage C or #124. Default recovery is to re-apply the migration. Never run hosted by Claude. One transaction, safe to run twice.
begin;
drop policy if exists inactive_session_approver_read on public.approvals;
drop policy if exists inactive_session_approver_read on public.timesheets;
drop policy if exists inactive_session_approver_read on public.recovery_credit_requests;
create or replace function recovery_decider_inbox(p_request_ids uuid[] default null)
returns table(
  approval_id uuid,
  step_order int,
  workflow_id uuid,
  approver_id uuid,
  queue_roles app_role[],
  approval_created_at timestamptz,
  id uuid,
  employee_id uuid,
  employee_name text,
  company_id uuid,
  country_code text,
  work_date date,
  event_type text,
  proposed_days numeric,
  attendance_record_id uuid,
  corrected_at timestamptz,
  work_mode text,
  project_name text,
  project_lead_employee_id uuid,
  applicant_route text,
  needs_policy_review boolean,
  routing_issue text,
  recovery_window_id uuid,
  consumption_ack_at timestamptz
)
language sql stable security definer
set search_path = public
as $$
  select a.id, a.step_order, a.workflow_id, a.approver_id, a.queue_roles, a.created_at,
         r.id, r.employee_id,
         coalesce(nullif(btrim(concat_ws(' ', e.first_name, e.last_name)), ''), 'Unnamed employee'),
         e.company_id, e.country_code,
         r.work_date, r.event_type::text, r.proposed_days, r.attendance_record_id, r.corrected_at, r.work_mode::text, r.project_name,
         r.project_lead_employee_id, r.applicant_route::text, r.needs_policy_review, r.routing_issue, r.recovery_window_id, r.consumption_ack_at
  from approvals a
  join recovery_credit_requests r on r.id = a.entity_id
  join employees e on e.id = r.employee_id
  where auth.uid() is not null
    and a.entity_type = 'recovery_credit' and a.decision = 'pending'
    and (p_request_ids is null or r.id = any (p_request_ids))
    and e.user_id is distinct from auth.uid()
    and (
      a.approver_id = auth.uid()
      or (
        a.approver_id is null
        and (
          (a.queue_roles is null and has_role('hr_admin', e.company_id))   -- the earlier single HR queue step
          or (a.queue_roles is not null and exists (select 1 from unnest(a.queue_roles) qr where has_role(qr, e.company_id)))
        )
      )
    )
  order by a.created_at, a.id;
$$;


revoke all on function recovery_decider_inbox(uuid[]) from public, anon;
grant execute on function recovery_decider_inbox(uuid[]) to authenticated;
commit;
