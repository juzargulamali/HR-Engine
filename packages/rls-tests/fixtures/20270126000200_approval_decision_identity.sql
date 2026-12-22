-- TEST FIXTURE, NOT A MIGRATION (lives outside supabase/migrations; never installed, never bundled into Session B's package).
-- Session C (draft PR #145) approval decision identity migration, as published at its head.
-- Source: claude/r0a-approval-integrity at 00f9e0f94aca33dc831f39d85982f2bf42b4ffbe, supabase/migrations/20270126000200_approval_decision_identity.sql
-- Body sha256 (everything after the END line below, byte for byte): 5fc8af8099f87a1e7e964ab418b5d23c620f2138855ec524111833540037307f
-- The test helper (src/fixtures.ts) strips this header, asserts the sha256 and FAILS on a missing file or on drift. Never edit the body; add a new fixture instead.
-- END FIXTURE HEADER
-- R0A approval integrity: an approval is decided only by an identified, active, authorised person (audit FOUND-01, NEW-V3).
--
-- Before: decide_leave_approval(uuid, approval_decision, text) skipped its assigned-approver check when nobody was signed in, and every
-- role (PUBLIC, so anon too) could execute it. A caller with no identity could decide any step that has an assigned approver (leave,
-- claims, timesheets, letters, payroll runs, lead steps of Recovery credit); the audit trail recorded origin "system" with no actor and a
-- payroll run's authorised_by fell back to its requester.
--
-- Now:
--   1. decide_leave_approval is the signed-in entry point only: a missing identity is refused, whatever the grants are. EXECUTE is
--      revoked from PUBLIC and anon and granted to authenticated. service_role is left exactly as it was found (never added).
--   2. The decision itself lives in approval_decide_internal(uuid, approval_decision, text, uuid, text): same rules and effects as before,
--      with the actor and the origin passed in by the trusted caller, the account checked as active, and no missing-identity exception.
--      Only the owner can execute it (explicitly revoked from PUBLIC, anon, authenticated and service_role).
--   3. The one automated decision that exists (recovery_route_request: a CEO or CTO's own Recovery credit) needs positive evidence of the
--      trusted automation (the scheduled processor through the service key, or a database-owner session), states a named origin, and can
--      decide nothing else. Any other context with no signed-in person goes to the normal HR queue.
--   4. A payroll run's authoriser is the person who decided; it never defaults to the requester.
-- Unchanged: every state transition, ledger effect, queue and self-decision rule, cancellation and payroll guards, the audit trigger,
-- create_initial_approval and decide_recovery_credit_request (they run in the deciding person's own session). No row is changed.
--
-- One transaction. Before any write it requires a recognised, coherent state of the three functions (signatures, definitions by
-- fingerprint, owner, security settings, access lists, callers): ORIGINAL, CONTAINED (r0a_10 applied) or CORRECTED (this file already
-- applied: a repeat). Anything else, including a partial installation or a later edit, stops it. After the last statement it requires
-- the CORRECTED state exactly, or everything is rolled back.
begin;

do $r0a$
declare
  v_state text;
  v_detail text;
begin
  select q.state, q.detail into v_state, v_detail from (
-- r0a-state:begin (identical in every r0a file and in migration 20270126000200; generated, do not edit one copy)
with fn as (
  select p.oid, p.proname, md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) as fp, r.rolname as owner, p.prosecdef, l.lanname,
         coalesce(p.proconfig::text, '') as cfg, p.prorettype::regtype::text as ret,
         (select coalesce(string_agg(g.name, ',' order by g.name), '') from (
            select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as name
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.privilege_type = 'EXECUTE') g) as grantees
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_roles r on r.oid = p.proowner join pg_language l on l.oid = p.prolang
  where n.nspname = 'public' and p.proname in ('decide_leave_approval', 'recovery_route_request', 'approval_decide_internal')
), d as (select * from fn where oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')
), rt as (select * from fn where oid = to_regprocedure('public.recovery_route_request(uuid)')
), it as (select * from fn where oid = to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)')
), f as (
  select
    (select count(*) from fn where proname = 'decide_leave_approval') as n_d,
    (select count(*) from fn where proname = 'recovery_route_request') as n_r,
    (select count(*) from fn where proname = 'approval_decide_internal') as n_i,
    (select fp from d) as fd, (select fp from rt) as fr, (select fp from it) as fi,
    coalesce((select owner = 'postgres' and prosecdef and lanname = 'plpgsql' and cfg = '{search_path=public}' and ret = 'void' from d), false) as d_shape,
    coalesce((select owner = 'postgres' and prosecdef and lanname = 'plpgsql' and cfg = '{search_path=public}' and ret = 'uuid' from rt), false) as r_shape,
    coalesce((select owner = 'postgres' and prosecdef and lanname = 'plpgsql' and cfg = '{search_path=public}' and ret = 'void' from it), false) as i_shape,
    (select grantees from d) as d_acl, (select grantees from rt) as r_acl, (select grantees from it) as i_acl,
    coalesce((select has_function_privilege('anon', oid, 'execute') from d), true) as d_anon,
    coalesce((select has_function_privilege('authenticated', oid, 'execute') from d), false) as d_auth,
    coalesce((select has_function_privilege('service_role', oid, 'execute') from d), false) as d_service,
    coalesce((select has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute') from rt), true) as r_api,
    coalesce((select has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('service_role', oid, 'execute') from it), false) as i_api,
    (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
       where n.nspname = 'public' and c.proname <> 'decide_leave_approval' and c.prosrc ~* '(perform|select)\s+(public\.)?decide_leave_approval\s*\(') as c_d,
    (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
       where n.nspname = 'public' and c.proname <> 'approval_decide_internal' and c.prosrc ~* '(perform|select)\s+(public\.)?approval_decide_internal\s*\(') as c_i,
    (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
       where n.nspname = 'public' and c.proname <> 'recovery_route_request' and c.prosrc ~* '(perform|select)\s+(public\.)?recovery_route_request\s*\(') as c_r,
    -- every function that calls one of the three must itself run as the same owner, or it would depend on its caller's privileges
    (select count(*) from pg_proc c join pg_namespace n on n.oid = c.pronamespace join pg_roles r on r.oid = c.proowner
       where n.nspname = 'public' and c.prosrc ~* '(perform|select)\s+(public\.)?(decide_leave_approval|approval_decide_internal|recovery_route_request)\s*\('
         and not (c.prosecdef and r.rolname = 'postgres')) as weak_callers
), v as (
  select f.*,
    -- the decision function's access list may name only these; anything else is drift
    not exists (select 1 from unnest(string_to_array(coalesce(f.d_acl, ''), ',')) g where g not in ('PUBLIC', 'anon', 'authenticated', 'postgres', 'service_role')) as d_acl_known,
    (f.n_d = 1 and f.n_r = 1 and f.d_shape and f.r_shape and f.weak_callers = 0 and f.r_acl in ('postgres', 'postgres,service_role') and not f.r_api
       and f.c_r = 'recovery_recalculate_employee(uuid,timestamp with time zone,text,text,uuid); recovery_sync_window_requests(uuid,uuid,text,text)') as base_ok
  from f
)
select case
    when not base_ok or not d_acl_known then 'UNRECOGNISED'
    when fd = 'a6b75149a23ac38e4706e2e16fac8b75' and fr = '65092c507ac94c75cf320294177b9257' and n_i = 0 and c_d = 'create_initial_approval(approvable_entity,uuid); decide_recovery_credit_request(uuid,approval_decision,text,text); recovery_route_request(uuid)' and c_i = '' then
      case when d_anon and d_auth then 'ORIGINAL'
           when not d_anon and d_auth and d_acl not like '%PUBLIC%' and d_acl not like '%anon%' then 'CONTAINED'
           else 'UNRECOGNISED' end
    when fd = 'd69ceade1ca534a260b1789fe9f783ec' and fr = '249af42dce0d9199553ebd7f8d9fa5cb' and fi = '10872371eabca68eba147cac51906edb' and n_i = 1 and i_shape and i_acl = 'postgres' and not i_api
         and c_d = 'create_initial_approval(approvable_entity,uuid); decide_recovery_credit_request(uuid,approval_decision,text,text)' and c_i = 'decide_leave_approval(uuid,approval_decision,text); recovery_route_request(uuid)'
         and not d_anon and d_auth and d_acl not like '%PUBLIC%' and d_acl not like '%anon%' then 'CORRECTED'
    else 'UNRECOGNISED' end as state,
  format('decide: count=%s fingerprint=%s shape_ok=%s access=[%s] anon=%s authenticated=%s service_role=%s | route: count=%s fingerprint=%s shape_ok=%s access=[%s] api_roles=%s | internal: count=%s fingerprint=%s shape_ok=%s access=[%s] api_roles=%s | callers of decide=[%s] of internal=[%s] of route=[%s] not_owner_definer=%s',
         n_d, coalesce(fd, 'none'), d_shape, coalesce(d_acl, ''), d_anon, d_auth, d_service, n_r, coalesce(fr, 'none'), r_shape, coalesce(r_acl, ''), r_api,
         n_i, coalesce(fi, 'none'), i_shape, coalesce(i_acl, ''), i_api, c_d, c_i, c_r, weak_callers) as detail
from v
-- r0a-state:end
  ) q;
  if v_state is null or v_state not in ('ORIGINAL', 'CONTAINED', 'CORRECTED') then
    raise exception 'R0A migration stopped: the approval functions are not in a recognised state. State found: %. Nothing was changed. Facts: %', coalesce(v_state, 'none'), v_detail;
  end if;
  perform set_config('r0a.state_before', v_state, true);
end
$r0a$;

create or replace function approval_decide_internal(p_approval_id uuid, p_decision approval_decision, p_comments text, p_actor uuid, p_origin text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_approval approvals%rowtype;
  v_employee_id uuid;
  v_requester_user_id uuid;
  v_amount numeric(12,2);
  v_leave_request leave_requests%rowtype;
  v_remaining numeric(6,2);
  v_rule record;
  v_available numeric(6,2);
  v_draw numeric(6,2);
  v_had_configured_rule boolean;
  v_timesheet timesheets%rowtype;
  v_payroll_company_id uuid;
  v_recovery_request recovery_credit_requests%rowtype;
  v_comp_day_ledger_id uuid;
  v_step record;
  v_next_approver uuid;
  v_found_next boolean := false;
  v_queue_role text;
  v_queue_company_id uuid;
  v_queue_beneficiary_user_id uuid;
  v_dup_ref_type text;
  v_dup_ref_id uuid;
  v_blocker text;
begin
  -- R0A: who is deciding is stated by the trusted caller and checked here; it is never inferred from a missing identity.
  -- 'user': a signed-in person. The stated actor must be the session's own identity and the account must be active.
  -- 'system:executive_recovery_auto': the one automated decision that exists (a CEO or CTO's own Recovery credit, with no approver above
  -- them). It needs positive evidence of the trusted automation, not just the absence of a person: either the scheduled processor
  -- (recovery_process_due marks its transaction, and it is reached only with the service key) or a session of the database owner itself
  -- (owner SQL, local rehearsal). The step it may decide is checked further down.
  if p_origin = 'user' then
    if p_actor is null or p_actor is distinct from auth.uid() then
      raise exception 'Sign in to decide an approval.' using errcode = '42501';
    end if;
    if not exists (select 1 from profiles pr where pr.id = p_actor and pr.is_active and pr.account_status <> 'deactivated') then
      raise exception 'This account is not active, so it cannot decide approvals.' using errcode = '42501';
    end if;
  elsif p_origin = 'system:executive_recovery_auto' then
    if p_actor is not null or auth.uid() is not null then
      raise exception 'An automated decision cannot carry a person''s identity.' using errcode = '42501';
    end if;
    if not (session_user = current_user or (coalesce(auth.role(), '') = 'service_role' and coalesce(current_setting('app.audit_origin', true), '') = 'processor')) then
      raise exception 'This automated decision can only be made by the background processor.' using errcode = '42501';
    end if;
  else
    raise exception 'Unknown decision origin.' using errcode = '42501';
  end if;

  if p_decision not in ('approved', 'rejected') then
    raise exception 'Decision must be ''approved'' or ''rejected''';
  end if;

  select * into v_approval from approvals where id = p_approval_id for update;
  if not found then
    raise exception 'Approval not found';
  end if;

  if v_approval.approver_id is not null then
    if p_origin = 'user' then
      if v_approval.approver_id <> p_actor then
        raise exception 'Only the assigned approver may decide this';
      end if;
    elsif v_approval.entity_type <> 'recovery_credit' or p_decision <> 'approved' or not exists (
      select 1 from recovery_credit_requests r join employees e on e.id = r.employee_id
      where r.id = v_approval.entity_id and e.user_id = v_approval.approver_id and is_c_level(e.user_id, e.company_id)
    ) then
      -- The automated origin decides nothing but a CEO or CTO's own Recovery credit step.
      raise exception 'Only the assigned approver may decide this';
    end if;
  elsif v_approval.queue_roles is not null then
    -- NEW self-clock queue step (approvals.queue_roles' own doc comment) —
    -- ANY user currently holding ONE of these role(s) IN THE APPROVAL'S OWN
    -- COMPANY may decide it (more than one role only for the shared
    -- CEO/CTO queue). Company/beneficiary resolved the same way the LEGACY
    -- role_queue branch below does.
    if v_approval.entity_type = 'recovery_credit' then
      select e.company_id, e.user_id into v_queue_company_id, v_queue_beneficiary_user_id
      from recovery_credit_requests r join employees e on e.id = r.employee_id
      where r.id = v_approval.entity_id;
    else
      raise exception 'queue_roles approval steps are only supported for recovery_credit.';
    end if;

    if auth.uid() is null or not exists (select 1 from unnest(v_approval.queue_roles) qr where has_role(qr, v_queue_company_id)) then
      raise exception 'Only an active % may decide this.', array_to_string(v_approval.queue_roles, ' or ');
    end if;
    if auth.uid() = v_queue_beneficiary_user_id then
      raise exception 'You cannot decide a recovery credit request for your own attendance. Ask another eligible approver to decide it.';
    end if;

    -- The 'employee_lead_then_hr' route's step 2 (this HR queue step) may
    -- only be decided once step 1 (the project lead's own decision) is
    -- ITSELF 'approved' — required so a MATERIAL correction that resets
    -- step 1 back to pending (see adjust_recovery_credit_request()'s own
    -- "renewed lead approval" doc comment) can never be bypassed by HR
    -- deciding step 2 while step 1 sits un-re-approved. A no-op for every
    -- single-step route (step_order is always 1 there).
    if v_approval.step_order > 1 and not exists (
      select 1 from approvals a2
      where a2.entity_type = v_approval.entity_type and a2.entity_id = v_approval.entity_id
        and a2.step_order = v_approval.step_order - 1 and a2.decision = 'approved'
    ) then
      raise exception 'Awaiting a renewed project lead approval after a correction before this may be decided.';
    end if;
  else
    -- LEGACY role_queue:% mechanism via approval_workflow_steps (currently
    -- only the manual/overnight recovery_credit family's single HR step —
    -- see that column's own doc comment): there's no single assigned
    -- approver_id to compare against auth.uid(); instead ANY user currently
    -- holding the step's named role IN THE APPROVAL'S OWN COMPANY may
    -- decide it. Resolved here, before entity dispatch below (which only
    -- runs after the decision is already recorded), since this needs the
    -- company + beneficiary user up front. Unchanged by the new
    -- queue_roles mechanism above — never reached for a self-clock-routed
    -- recovery_credit row, since those always carry queue_roles instead.
    select approver_type into v_queue_role
    from approval_workflow_steps where workflow_id = v_approval.workflow_id and step_order = v_approval.step_order;
    if v_queue_role is null or v_queue_role not like 'role_queue:%' then
      raise exception 'This approval has no assigned approver and is not a recognized role-queue step.';
    end if;

    if v_approval.entity_type = 'recovery_credit' then
      select e.company_id, e.user_id into v_queue_company_id, v_queue_beneficiary_user_id
      from recovery_credit_requests r join employees e on e.id = r.employee_id
      where r.id = v_approval.entity_id;
    else
      raise exception 'Role-queue approval steps are only supported for recovery_credit.';
    end if;

    if auth.uid() is null or not has_role(replace(v_queue_role, 'role_queue:', '')::app_role, v_queue_company_id) then
      raise exception 'Only an active % may decide this.', replace(v_queue_role, 'role_queue:', '');
    end if;
    -- The project lead HR checked the work with is never an application
    -- approver (no role, no seat in this table) — the only self-decision
    -- risk here is the BENEFICIARY employee themselves also happening to
    -- hold hr_admin and trying to decide their own request.
    if auth.uid() = v_queue_beneficiary_user_id then
      raise exception 'You cannot decide a recovery credit request for your own attendance. Ask another HR Admin to decide it.';
    end if;
  end if;

  if v_approval.decision <> 'pending' then
    raise exception 'This approval has already been decided';
  end if;

  update approvals set decision = p_decision, decided_at = now(), comments = p_comments where id = p_approval_id;

  if v_approval.entity_type = 'leave_request' then
    select * into v_leave_request from leave_requests where id = v_approval.entity_id for update;
    v_employee_id := v_leave_request.employee_id;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  elsif v_approval.entity_type = 'reimbursement_claim' then
    select employee_id, total_amount into v_employee_id, v_amount
    from reimbursement_claims where id = v_approval.entity_id for update;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  elsif v_approval.entity_type = 'timesheet' then
    select * into v_timesheet from timesheets where id = v_approval.entity_id for update;
    v_employee_id := v_timesheet.employee_id;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  elsif v_approval.entity_type = 'generated_letter' then
    select employee_id into v_employee_id from generated_letters where id = v_approval.entity_id for update;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  elsif v_approval.entity_type = 'payroll_export_run' then
    select company_id, generated_by into v_payroll_company_id, v_requester_user_id
    from payroll_export_runs where id = v_approval.entity_id for update;
  elsif v_approval.entity_type = 'recovery_credit' then
    select * into v_recovery_request from recovery_credit_requests where id = v_approval.entity_id for update;
    v_employee_id := v_recovery_request.employee_id;
    select user_id into v_requester_user_id from employees where id = v_employee_id;
  else
    return; -- reserved for future entity types; nothing further to do here
  end if;

  if p_decision = 'rejected' then
    if v_approval.entity_type = 'leave_request' then
      update leave_requests set status = 'rejected', decided_at = now() where id = v_approval.entity_id;
    elsif v_approval.entity_type = 'reimbursement_claim' then
      update reimbursement_claims set status = 'rejected', decided_at = now() where id = v_approval.entity_id;
    elsif v_approval.entity_type = 'timesheet' then
      update timesheets set status = 'rejected', decided_at = now() where id = v_approval.entity_id;
    elsif v_approval.entity_type = 'generated_letter' then
      update generated_letters set status = 'void' where id = v_approval.entity_id;
    elsif v_approval.entity_type = 'payroll_export_run' then
      update payroll_export_runs set status = 'rejected' where id = v_approval.entity_id;
      -- Release this run's claim on its source rows (approved reimbursements,
      -- leave-encashment ledger entries) so a rejected run doesn't
      -- permanently block them from ever being paid — otherwise
      -- generate_payroll_export_lines()'s "not exists" check (keyed only on
      -- source_reference_type/id, with no regard for the referencing run's
      -- status) would treat them as already exported, forever.
      delete from payroll_export_lines where run_id = v_approval.entity_id;
    elsif v_approval.entity_type = 'recovery_credit' then
      update recovery_credit_requests set status = 'rejected', decided_at = now() where id = v_approval.entity_id;
    end if;
    return; -- rejection stops the chain; earlier decisions in the log are untouched
  end if;

  if v_approval.entity_type = 'recovery_credit' and v_recovery_request.applicant_route is not null then
    -- NEW self-clock 4-tier routing — bypasses the generic
    -- approval_workflow_steps walk below entirely (see
    -- recovery_credit_requests.applicant_route's own doc comment: the four
    -- routes have different total step counts, which that generic walk
    -- doesn't fit). Only the 'employee_lead_then_hr' route ever advances
    -- (its own step 1, the lead's decision, to step 2, the HR queue); every
    -- other route — and this route's own step 2 — IS the final step, so it
    -- falls straight through to the shared finalize block below exactly
    -- like v_found_next = false does for every other entity type.
    if v_recovery_request.applicant_route = 'employee_lead_then_hr' and v_approval.step_order = 1 then
      if not exists (select 1 from approvals where entity_type = 'recovery_credit' and entity_id = v_approval.entity_id and step_order = 2) then
        insert into approvals (entity_type, entity_id, step_order, queue_roles, decision)
        values ('recovery_credit', v_approval.entity_id, 2, array['hr_admin']::app_role[], 'pending');
      end if;
      -- The lead's "provisional release" — nothing is credited yet.
      update recovery_credit_requests set status = 'pending_approval' where id = v_approval.entity_id;
      return;
    end if;
  else
    -- Walk every remaining step in order (not just the next one) — a step
    -- whose condition doesn't apply (amount below its threshold) is skipped,
    -- and a step that resolves to the requester themselves is skipped too
    -- (self-approval prevention). A step that resolves to NO ONE AT ALL (the
    -- role has zero holders in this company) is different: that's not "skip
    -- and keep going", it's "this cannot legitimately proceed" — abort the
    -- whole decision rather than silently finalizing as if this step had
    -- been satisfied.
    for v_step in
      select step_order, approver_type, condition
      from approval_workflow_steps
      where workflow_id = v_approval.workflow_id and step_order > v_approval.step_order
      order by step_order asc
    loop
      if v_step.condition is not null and v_step.condition ? 'amount_gt' then
        if v_amount is null or v_amount <= (v_step.condition ->> 'amount_gt')::numeric then
          continue; -- this step's threshold doesn't apply to this entity
        end if;
      end if;

      if v_approval.entity_type = 'payroll_export_run' then
        v_next_approver := resolve_approver_for_company(v_step.approver_type, v_payroll_company_id);
      else
        v_next_approver := resolve_approver(v_step.approver_type, v_employee_id);
      end if;

      if v_next_approver is null then
        raise exception 'Cannot advance this approval: no one currently holds the "%" role required for the next step. Ask HR Admin to assign that role, then try again.', v_step.approver_type;
      end if;

      if v_next_approver <> v_requester_user_id then
        insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id)
        values (v_approval.entity_type, v_approval.entity_id, v_approval.workflow_id, v_step.step_order, v_next_approver);
        v_found_next := true;
        exit;
      end if;
      -- self-approval: keep walking forward to find a different eligible approver
    end loop;

    if v_found_next then
      if v_approval.entity_type = 'leave_request' then
        update leave_requests set status = 'pending_approval' where id = v_approval.entity_id;
      elsif v_approval.entity_type = 'reimbursement_claim' then
        update reimbursement_claims set status = 'pending_approval' where id = v_approval.entity_id;
      elsif v_approval.entity_type = 'timesheet' then
        update timesheets set status = 'pending_approval' where id = v_approval.entity_id;
      elsif v_approval.entity_type = 'payroll_export_run' then
        update payroll_export_runs set status = 'pending_approval' where id = v_approval.entity_id;
      elsif v_approval.entity_type = 'recovery_credit' then
        -- The manager's "provisional release" — nothing is credited yet.
        update recovery_credit_requests set status = 'pending_approval' where id = v_approval.entity_id;
      end if;
      -- generated_letter has only ever had one step (role:ceo) so it never reaches here
      return;
    end if;
  end if;

  -- Final approval — entity-specific finalization.
  if v_approval.entity_type = 'leave_request' then
    v_remaining := v_leave_request.total_days;

    -- The row-level "for update" locks above only cover this one
    -- leave_request/approval pair -- they don't stop a SECOND, independent
    -- leave request for the SAME employee from being finalized concurrently
    -- (two approvers, or one approver clicking through two pending items
    -- quickly). Both would otherwise read the same comp_day_ledger SUM
    -- before either commits its deduction, letting both draw from what
    -- looks like an independent full balance and overdraw it. An advisory
    -- lock keyed on the employee serializes comp-day balance reads+writes
    -- across concurrent decisions for that employee; it's released
    -- automatically at transaction end.
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_leave_request.employee_id::text));

    v_had_configured_rule := false;
    for v_rule in
      select dpr.source_ledger
      from deduction_priority_rules dpr
      join employees e on e.id = v_leave_request.employee_id
      where dpr.leave_type_code = v_leave_request.leave_type_code
        and (dpr.company_id = e.company_id or (dpr.company_id is null and dpr.country_code = e.country_code))
        and dpr.effective_from <= v_leave_request.start_date
      order by dpr.priority_order asc
    loop
      v_had_configured_rule := true;
      exit when v_remaining <= 0;

      if v_rule.source_ledger = 'comp_day' then
        -- QA item 1: the spendable Recovery balance is the SHARED replay figure (comp_day_spendable): each credit's own remaining days, a spend consumed FIFO from the credits unexpired on
        -- the approval date, a cancellation returning to the credit its spend consumed and keeping that credit's original expiry. A credit that has expired (even when the sweep is late) is never
        -- spendable, and a cancellation cannot make an expired credit spendable. The employee advisory lock above serialises concurrent decisions for this employee.
        v_available := coalesce(comp_day_spendable(v_leave_request.employee_id), 0);
        if v_available > 0 then
          v_draw := least(v_remaining, v_available);
          -- A single aggregate 'redeemed' entry, not linked to one specific
          -- earned row — oldest-expiring-first is a property of how the
          -- expiry cron's pooling algorithm (computeCompDayExpiry) reads
          -- the ledger afterward (it always consumes the earliest-expiring
          -- surviving balance first), not of which earned row a redemption
          -- names, so this draw participates correctly in FIFO consumption
          -- without needing per-request linkage.
          insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by)
          values (v_leave_request.employee_id, v_leave_request.start_date, 'redeemed', -v_draw, 'leave_request', v_leave_request.id, coalesce(p_actor, v_requester_user_id));
          v_remaining := v_remaining - v_draw;
        end if;
      elsif v_rule.source_ledger = 'leave_ledger' then
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by)
        values (v_leave_request.employee_id, v_leave_request.leave_type_code, v_leave_request.start_date, 'deduction', -v_remaining, 'leave_request', v_leave_request.id, coalesce(p_actor, v_requester_user_id));
        v_remaining := 0;
      end if;
    end loop;

    if v_remaining > 0 then
      if v_had_configured_rule then
        -- At least one deduction_priority_rules row WAS configured for this
        -- leave type (e.g. Recovery Leave's comp_day-only rule) and it
        -- could not cover the full request — refuse outright rather than
        -- falling through to an unconfigured leave_ledger balance that has
        -- no real accrual behind it at all. This whole function call rolls
        -- back on this exception (including the partial comp_day
        -- 'redeemed' entry just above and the approvals row updated
        -- earlier), so nothing is left half-applied.
        raise exception 'Insufficient balance to approve this %: % day(s) requested, only % day(s) available from the configured funding source(s) for this leave type.',
          v_leave_request.leave_type_code, v_leave_request.total_days, (v_leave_request.total_days - v_remaining);
      else
        -- No deduction_priority_rules row has ever been configured for
        -- this leave type at all (true of every leave type this system
        -- shipped with before Recovery Leave, e.g. annual/sick) — same
        -- unconditional leave_ledger fallback as always, unchanged.
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by)
        values (v_leave_request.employee_id, v_leave_request.leave_type_code, v_leave_request.start_date, 'deduction', -v_remaining, 'leave_request', v_leave_request.id, coalesce(p_actor, v_requester_user_id));
      end if;
    end if;

    update leave_requests set status = 'approved', decided_at = now() where id = v_leave_request.id;

  elsif v_approval.entity_type = 'reimbursement_claim' then
    -- No ledger write here — approved claims are picked up by the payroll
    -- export job. Finalizing just unblocks that downstream step.
    update reimbursement_claims set status = 'approved', decided_at = now() where id = v_approval.entity_id;

  elsif v_approval.entity_type = 'timesheet' then
    -- Deliberately no ledger write — timesheets are deprecated. Comp-days
    -- for weekend/holiday work come from Attendance instead (see
    -- bulkRecordAttendance in apps/web/src/lib/actions/attendance.ts).
    update timesheets set status = 'approved', decided_at = now() where id = v_timesheet.id;

  elsif v_approval.entity_type = 'generated_letter' then
    update generated_letters set status = 'issued' where id = v_approval.entity_id;

  elsif v_approval.entity_type = 'payroll_export_run' then
    -- R0A: the authoriser is the person who decided, never the requester by default.
    if p_actor is null then
      raise exception 'A payroll run is authorised by a signed-in person.' using errcode = '42501';
    end if;
    -- The C-level exec's decision (ceo or cto — the final, always-present
    -- step) stamps authorized_by/at — the one place this column is ever
    -- set, since there's no direct UPDATE policy on those columns for
    -- anyone.
    update payroll_export_runs
    set status = 'approved', authorized_by = p_actor, authorized_at = now()
    where id = v_approval.entity_id;

  elsif v_approval.entity_type = 'recovery_credit' then
    -- HR Admin's (or, for the self-clock 4-tier routes, whichever queue/
    -- lead step is actually final for this request's applicant_route —
    -- see the step-advancement block above) final approval — the ONLY
    -- point anywhere in this system that posts the actual earned
    -- comp_day_ledger row for a recovery credit. Defensively re-checks for
    -- an existing active credit first (decide_leave_approval() already
    -- refuses to re-decide a non-'pending' approval, so this can only run
    -- once per approvals row in practice — this is a second, independent
    -- backstop, the same "already credited?" check
    -- record_attendance_and_recovery()/sync_attendance_recovery_for_day()
    -- use). The reference is the LEGACY attendance_record for that family,
    -- or the request itself for the self-clock family (segment_id set,
    -- attendance_record_id null) — see recovery_credit_requests' own doc
    -- comment for why there's no single evidence row to point at there (a
    -- day's total can span more than one segment).
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_recovery_request.employee_id::text));

    -- Window-based requests (working period / 24-elapsed-hour windows): final
    -- approval is refused HERE, in the database, unless the window is closed,
    -- the amount still matches the evidence, and any required HR verification
    -- has happened — a direct call can never skip what the UI shows. Legacy
    -- request types return NULL from the blocker and behave exactly as before.
    v_blocker := recovery_request_blocker(v_recovery_request.id);
    if v_blocker is not null then
      raise exception '%', v_blocker;
    end if;
    if v_recovery_request.event_type in ('window', 'window_top_up', 'window_reduction') then
      perform recovery_post_window_ledger(v_recovery_request.id, coalesce(p_actor, v_requester_user_id));
      return;
    end if;

    if v_recovery_request.attendance_record_id is not null then
      v_dup_ref_type := 'attendance_record';
      v_dup_ref_id := v_recovery_request.attendance_record_id;
    else
      v_dup_ref_type := 'recovery_credit_request';
      v_dup_ref_id := v_recovery_request.id;
    end if;

    if not exists (
      select 1 from comp_day_ledger cl
      where cl.reference_type = v_dup_ref_type and cl.reference_id = v_dup_ref_id and cl.entry_type = 'earned'
        and not exists (select 1 from comp_day_ledger r where r.reversal_of_id = cl.id)
    ) then
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, created_by)
      values (
        v_recovery_request.employee_id,
        v_recovery_request.work_date,
        'earned',
        v_recovery_request.proposed_days,
        case v_recovery_request.event_type when 'overnight' then 'overnight_extension' else 'holiday_worked' end,
        v_recovery_request.work_date + interval '180 days',
        v_dup_ref_type,
        v_dup_ref_id,
        coalesce(p_actor, v_requester_user_id)
      )
      returning id into v_comp_day_ledger_id;

      update recovery_credit_requests
      set status = 'approved', decided_at = now(), comp_day_ledger_id = v_comp_day_ledger_id
      where id = v_recovery_request.id;
    else
      update recovery_credit_requests set status = 'approved', decided_at = now() where id = v_recovery_request.id;
    end if;
  end if;
end;
$$;

revoke all on function approval_decide_internal(uuid, approval_decision, text, uuid, text) from public, anon, authenticated, service_role;

comment on function approval_decide_internal(uuid, approval_decision, text, uuid, text) is
  'Internal. Records one approval decision and its effects for a stated actor and origin. Called only by decide_leave_approval (a signed-in person) and recovery_route_request (the one automated decision). Not executable by any API role.';

create or replace function decide_leave_approval(p_approval_id uuid, p_decision approval_decision, p_comments text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- The database boundary: a decision needs a signed-in person. This holds even where an execution privilege exists. The internal function
  -- checks that the person is the session's own identity, that the account is active and that they may decide this step.
  if auth.uid() is null then
    raise exception 'Sign in to decide an approval.' using errcode = '42501';
  end if;
  perform approval_decide_internal(p_approval_id, p_decision, p_comments, auth.uid(), 'user');
end;
$$;

revoke execute on function public.decide_leave_approval(uuid, approval_decision, text) from public;
revoke execute on function public.decide_leave_approval(uuid, approval_decision, text) from anon;
grant execute on function public.decide_leave_approval(uuid, approval_decision, text) to authenticated;

create or replace function recovery_route_request(p_request_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  r recovery_credit_requests%rowtype;
  v_company uuid;
  v_user uuid;
  v_lead_user uuid;
  v_roles app_role[];
  v_approval_id uuid;
  v_trusted_automation boolean;
begin
  select * into r from recovery_credit_requests where id = p_request_id for update;
  if not found then raise exception 'Recovery credit request not found.'; end if;
  select e.company_id, e.user_id into v_company, v_user from employees e where e.id = r.employee_id;

  select id into v_approval_id from approvals where entity_type = 'recovery_credit' and entity_id = p_request_id and step_order = 1;
  if v_approval_id is not null then return v_approval_id; end if;
  -- A CEO/CTO's credit needs no approver. When nothing blocks it (the window is
  -- closed and verified, the amount is current) it is approved right here, by the
  -- system, through the same decide_leave_approval() finalisation as any approval.
  -- It only runs for the background processor (no signed-in user) or the CEO/CTO's
  -- own session, so a correction an HR Admin makes after approval creates a
  -- request that goes to the HR queue for a human to approve, never auto-approved.
  -- Anything recovery_request_blocker() reports (HR verification pending, a
  -- reduction that needs acknowledging, a stale amount) also falls through to the
  -- normal single-step HR queue below.
  -- R0A: "nobody signed in" is no longer what allows the automatic approval. It needs positive evidence of the trusted automation: the
  -- scheduled processor (recovery_process_due marks its transaction and is reached only with the service key) or a session of the
  -- database owner itself. Any other context with no signed-in person falls through to the normal HR queue, where a human decides.
  v_trusted_automation := auth.uid() is null and (session_user = current_user or (coalesce(auth.role(), '') = 'service_role' and coalesce(current_setting('app.audit_origin', true), '') = 'processor'));
  if is_c_level(v_user, v_company)
     and (v_trusted_automation or (auth.uid() is not null and auth.uid() = v_user))
     and recovery_request_blocker(p_request_id) is null then
    begin
      insert into approvals (entity_type, entity_id, step_order, approver_id, decision)
      values ('recovery_credit', p_request_id, 1, v_user, 'pending')
      returning id into v_approval_id;
    exception when unique_violation then
      select id into v_approval_id from approvals
      where entity_type = 'recovery_credit' and entity_id = p_request_id and step_order = 1;
      return v_approval_id;
    end;
    -- R0A: the decision states who makes it (the executive's own session, or the named automated origin).
    perform approval_decide_internal(
      v_approval_id, 'approved',
      'Approved automatically: a CEO or CTO''s Recovery Leave needs no approver.',
      auth.uid(),
      case when v_trusted_automation then 'system:executive_recovery_auto' else 'user' end
    );
    update recovery_credit_requests set routing_issue = null where id = p_request_id and routing_issue is not null;
    return v_approval_id;
  end if;

  if r.applicant_route is null then return null; end if;

  if r.applicant_route = 'employee_lead_then_hr' then
    select e.user_id into v_lead_user from employees e
    where e.id = r.project_lead_employee_id and e.employment_status <> 'terminated' and e.deleted_at is null and user_is_active(e.user_id);
    if v_lead_user is null then
      update recovery_credit_requests set routing_issue = 'The named project lead has no active HR Engine account to approve with. HR must assign another lead.' where id = p_request_id;
      return null;
    end if;
    if v_lead_user = v_user then
      update recovery_credit_requests set routing_issue = 'The resolved project lead is the applicant. HR must review this request.' where id = p_request_id;
      return null;
    end if;
    if not recovery_eligible_approver_exists(v_company, array['hr_admin']::app_role[], v_user) then
      update recovery_credit_requests set routing_issue = 'No HR Admin is currently available to take the second approval step.' where id = p_request_id;
      return null;
    end if;
    insert into approvals (entity_type, entity_id, step_order, approver_id, decision)
    values ('recovery_credit', p_request_id, 1, v_lead_user, 'pending')
    on conflict (entity_type, entity_id, step_order) do nothing
    returning id into v_approval_id;
  else
    v_roles := case r.applicant_route when 'hr_admin_ceo_cto_queue' then array['ceo', 'cto']::app_role[] else array['hr_admin']::app_role[] end;
    if not recovery_eligible_approver_exists(v_company, v_roles, v_user) then
      update recovery_credit_requests
      set routing_issue = 'No eligible approver currently holds the ' || array_to_string(v_roles, ' or ') || ' role for this company.'
      where id = p_request_id;
      return null;
    end if;
    insert into approvals (entity_type, entity_id, step_order, queue_roles, decision)
    values ('recovery_credit', p_request_id, 1, v_roles, 'pending')
    on conflict (entity_type, entity_id, step_order) do nothing
    returning id into v_approval_id;
  end if;

  update recovery_credit_requests set routing_issue = null where id = p_request_id and routing_issue is not null;
  if v_approval_id is null then
    select id into v_approval_id from approvals where entity_type = 'recovery_credit' and entity_id = p_request_id and step_order = 1;
  end if;
  return v_approval_id;
end;
$$;

revoke all on function recovery_route_request(uuid) from public, anon, authenticated;

do $r0a$
declare
  v_state text;
  v_detail text;
  v_before text := current_setting('r0a.state_before', true);
begin
  select q.state, q.detail into v_state, v_detail from (
-- r0a-state:begin (identical in every r0a file and in migration 20270126000200; generated, do not edit one copy)
with fn as (
  select p.oid, p.proname, md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) as fp, r.rolname as owner, p.prosecdef, l.lanname,
         coalesce(p.proconfig::text, '') as cfg, p.prorettype::regtype::text as ret,
         (select coalesce(string_agg(g.name, ',' order by g.name), '') from (
            select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as name
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.privilege_type = 'EXECUTE') g) as grantees
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_roles r on r.oid = p.proowner join pg_language l on l.oid = p.prolang
  where n.nspname = 'public' and p.proname in ('decide_leave_approval', 'recovery_route_request', 'approval_decide_internal')
), d as (select * from fn where oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')
), rt as (select * from fn where oid = to_regprocedure('public.recovery_route_request(uuid)')
), it as (select * from fn where oid = to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)')
), f as (
  select
    (select count(*) from fn where proname = 'decide_leave_approval') as n_d,
    (select count(*) from fn where proname = 'recovery_route_request') as n_r,
    (select count(*) from fn where proname = 'approval_decide_internal') as n_i,
    (select fp from d) as fd, (select fp from rt) as fr, (select fp from it) as fi,
    coalesce((select owner = 'postgres' and prosecdef and lanname = 'plpgsql' and cfg = '{search_path=public}' and ret = 'void' from d), false) as d_shape,
    coalesce((select owner = 'postgres' and prosecdef and lanname = 'plpgsql' and cfg = '{search_path=public}' and ret = 'uuid' from rt), false) as r_shape,
    coalesce((select owner = 'postgres' and prosecdef and lanname = 'plpgsql' and cfg = '{search_path=public}' and ret = 'void' from it), false) as i_shape,
    (select grantees from d) as d_acl, (select grantees from rt) as r_acl, (select grantees from it) as i_acl,
    coalesce((select has_function_privilege('anon', oid, 'execute') from d), true) as d_anon,
    coalesce((select has_function_privilege('authenticated', oid, 'execute') from d), false) as d_auth,
    coalesce((select has_function_privilege('service_role', oid, 'execute') from d), false) as d_service,
    coalesce((select has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute') from rt), true) as r_api,
    coalesce((select has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('service_role', oid, 'execute') from it), false) as i_api,
    (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
       where n.nspname = 'public' and c.proname <> 'decide_leave_approval' and c.prosrc ~* '(perform|select)\s+(public\.)?decide_leave_approval\s*\(') as c_d,
    (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
       where n.nspname = 'public' and c.proname <> 'approval_decide_internal' and c.prosrc ~* '(perform|select)\s+(public\.)?approval_decide_internal\s*\(') as c_i,
    (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
       where n.nspname = 'public' and c.proname <> 'recovery_route_request' and c.prosrc ~* '(perform|select)\s+(public\.)?recovery_route_request\s*\(') as c_r,
    -- every function that calls one of the three must itself run as the same owner, or it would depend on its caller's privileges
    (select count(*) from pg_proc c join pg_namespace n on n.oid = c.pronamespace join pg_roles r on r.oid = c.proowner
       where n.nspname = 'public' and c.prosrc ~* '(perform|select)\s+(public\.)?(decide_leave_approval|approval_decide_internal|recovery_route_request)\s*\('
         and not (c.prosecdef and r.rolname = 'postgres')) as weak_callers
), v as (
  select f.*,
    -- the decision function's access list may name only these; anything else is drift
    not exists (select 1 from unnest(string_to_array(coalesce(f.d_acl, ''), ',')) g where g not in ('PUBLIC', 'anon', 'authenticated', 'postgres', 'service_role')) as d_acl_known,
    (f.n_d = 1 and f.n_r = 1 and f.d_shape and f.r_shape and f.weak_callers = 0 and f.r_acl in ('postgres', 'postgres,service_role') and not f.r_api
       and f.c_r = 'recovery_recalculate_employee(uuid,timestamp with time zone,text,text,uuid); recovery_sync_window_requests(uuid,uuid,text,text)') as base_ok
  from f
)
select case
    when not base_ok or not d_acl_known then 'UNRECOGNISED'
    when fd = 'a6b75149a23ac38e4706e2e16fac8b75' and fr = '65092c507ac94c75cf320294177b9257' and n_i = 0 and c_d = 'create_initial_approval(approvable_entity,uuid); decide_recovery_credit_request(uuid,approval_decision,text,text); recovery_route_request(uuid)' and c_i = '' then
      case when d_anon and d_auth then 'ORIGINAL'
           when not d_anon and d_auth and d_acl not like '%PUBLIC%' and d_acl not like '%anon%' then 'CONTAINED'
           else 'UNRECOGNISED' end
    when fd = 'd69ceade1ca534a260b1789fe9f783ec' and fr = '249af42dce0d9199553ebd7f8d9fa5cb' and fi = '10872371eabca68eba147cac51906edb' and n_i = 1 and i_shape and i_acl = 'postgres' and not i_api
         and c_d = 'create_initial_approval(approvable_entity,uuid); decide_recovery_credit_request(uuid,approval_decision,text,text)' and c_i = 'decide_leave_approval(uuid,approval_decision,text); recovery_route_request(uuid)'
         and not d_anon and d_auth and d_acl not like '%PUBLIC%' and d_acl not like '%anon%' then 'CORRECTED'
    else 'UNRECOGNISED' end as state,
  format('decide: count=%s fingerprint=%s shape_ok=%s access=[%s] anon=%s authenticated=%s service_role=%s | route: count=%s fingerprint=%s shape_ok=%s access=[%s] api_roles=%s | internal: count=%s fingerprint=%s shape_ok=%s access=[%s] api_roles=%s | callers of decide=[%s] of internal=[%s] of route=[%s] not_owner_definer=%s',
         n_d, coalesce(fd, 'none'), d_shape, coalesce(d_acl, ''), d_anon, d_auth, d_service, n_r, coalesce(fr, 'none'), r_shape, coalesce(r_acl, ''), r_api,
         n_i, coalesce(fi, 'none'), i_shape, coalesce(i_acl, ''), i_api, c_d, c_i, c_r, weak_callers) as detail
from v
-- r0a-state:end
  ) q;
  if not (v_state = 'CORRECTED') then
    raise exception 'R0A migration stopped: the result is not the corrected state. State before: %, after: %. Nothing was changed. Facts: %', v_before, coalesce(v_state, 'none'), v_detail;
  end if;
end
$r0a$;

commit;
