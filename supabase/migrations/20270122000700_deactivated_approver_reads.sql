-- PR #127 close-out: a DEACTIVATED approver whose session still works could still READ the decision queue. Reproduced on the pinned head
-- (packages/rls-tests/test/r2_deactivated_approver.rls.test.ts, BEFORE suite): with a fresh read the deactivated manager still received their pending Timesheet,
-- ordinary Leave and Recovery Leave approval rows, the timesheet row, the recovery request row, and recovery_decider_inbox() (a SECURITY DEFINER function) returned the
-- applicant's name, company, work date and amount. The DECISIONS were already refused (20270122000100 trigger: "This account is not active, so it cannot decide approvals.";
-- decide_recovery_credit_request delegates to it) and the earlier r2inact policies already hid leave_requests and employee names. Nothing changed state.
--
-- WHAT THIS CHANGES (additive; no has_role, grant, routing, calculation or decision change; active approvers, queue routing and scope are untouched):
--   1. A RESTRICTIVE select policy "inactive_session_approver_read" (using public.pay_session_active()) on approvals, timesheets and recovery_credit_requests.
--      Restrictive policies are ANDed with the existing permissive ones, so none of them is rewritten. No-JWT work (jobs, migrations, seeds) and SECURITY DEFINER
--      functions owned by the table owner are unaffected.
--   2. recovery_decider_inbox(uuid[]): the installed definition (20261216000600) verbatim plus ONE condition, "and public.pay_session_active()". It is SECURITY DEFINER
--      and so bypasses row policies; it must test the caller's status itself.
-- DEPENDS ON: public.pay_session_active() (20270120000100). Install after 20270122000600.
-- ROLLBACK: supabase/manual-sql/r2appr_90_rollback.sql (re-opens the three tables and the inbox to deactivated sessions; restores the function verbatim).

do $$
declare t text;
begin
  foreach t in array array['approvals','timesheets','recovery_credit_requests'] loop
    execute format('drop policy if exists inactive_session_approver_read on public.%I', t);
    execute format('create policy inactive_session_approver_read on public.%I as restrictive for select using (public.pay_session_active())', t);
  end loop;
end $$;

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
    and public.pay_session_active()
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
