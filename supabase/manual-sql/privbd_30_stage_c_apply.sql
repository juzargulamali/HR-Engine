-- STAGE C (GATED RESTRICTION; the last of A, B, B2, B3, C): column-level read protection of employees.personal_email, employees.phone and employees.date_of_birth.
-- THIS FILE IS DELIBERATELY NOT IN supabase/migrations/. A plain migration run (supabase db push, a CI replay, applying the whole folder) applies A, B, B2 and B3 and STOPS BEFORE C by construction.
-- Stage C is applied only on purpose, from the owner pack supabase/manual-sql/privbd_30_stage_c_apply.sql (same SQL), after the checklist in docs/enginious-os/modules/birthdays-today.md section 5
-- and an explicit acknowledgement in the same SQL session: `set privbd.confirm_stage_c = 'yes';`. Without it the first statement below raises and nothing is changed.
-- DO NOT INSTALL until the web build that reads those columns through employee_private_fields() (this branch) is the ONLY build that can still be served AND no old form that
-- could submit a blank date of birth can still be open. Until this file is installed, privacy is NOT complete: a direct data-API read of the three fields still works for every
-- role whose row policy shows the row. Order, gate and checks: docs/launch-refinement-install-order.md row 55; docs/enginious-os/modules/birthdays-today.md section 5.
--
-- Builds that BREAK once this is installed (deliberately unsupported; the gate prevents serving them):
--   * main (28a121c6 and earlier): the employee page selects the three columns in its first query, so the whole detail view fails.
--   * draft #121 (1aa5b00b): the private read fails separately and the HR form can then submit a blank date of birth.
--
-- WHAT. SELECT on employees is withdrawn from anon and authenticated, then granted back on an EXPLICIT, reviewed list of every column except the three (a column added later, and a
-- replay of this file, can therefore never widen access: a new column stays private until a migration grants it by name). INSERT and UPDATE privileges are untouched, so the
-- permitted create and edit paths keep working (writing a column does not need reading it). Row policies, names, business contact details and every other column are unchanged.
-- Reviewed column list (employees at 20270119000300): id user_id employee_number company_id country_code department_id manager_id first_name last_name nationality gender hire_date
-- termination_date employment_status employment_type job_title cost_center work_location created_at created_by updated_at updated_by deleted_at deleted_by
-- recognised_prior_service_years is_first_ever_employment.
-- ATOMIC: one transaction, so an interrupted run leaves the previous privileges.
-- ROLLBACK: the default recovery KEEPS this protection (re-apply this file; it is idempotent). The only way back is the clearly labelled EMERGENCY file
-- supabase/manual-sql/privbd_91_emergency_reopen_stage_c.sql, which re-opens the exposure for signed-in users (never for anon).

begin;

do $gate$
begin
  if coalesce(current_setting('privbd.confirm_stage_c', true), '') <> 'yes' then
    raise exception 'Stage C is gated. Read docs/enginious-os/modules/birthdays-today.md section 5, then run: set privbd.confirm_stage_c = ''yes''; in the same SQL session before this file.';
  end if;
end
$gate$;

revoke select on table public.employees from anon, authenticated;
grant select (
  id, user_id, employee_number, company_id, country_code, department_id, manager_id, first_name, last_name, nationality, gender, hire_date,
  termination_date, employment_status, employment_type, job_title, cost_center, work_location, created_at, created_by, updated_at, updated_by,
  deleted_at, deleted_by, recognised_prior_service_years, is_first_ever_employment
) on table public.employees to authenticated;

commit;
