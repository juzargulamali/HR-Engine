-- HR Batch 1, row 96 part A (final settlement statement): READ-ONLY preflight. Changes nothing. Run it before migration 20270126000800 and before hrb1_r96a_90.
-- Row 1 is the only 'check' row. It must say OK with one of these states:
--   NOT INSTALLED   none of part A's objects exist and every prerequisite is present: the migration can be installed.
--   INSTALLED       all of part A's objects exist: the migration can be installed again (it is idempotent) or verified with hrb1_r96a_20.
-- STOP on:
--   PREREQUISITE MISSING   a migration up to 20270126000200 is not installed (the detail names what is missing).
--   PARTIAL                some of part A's objects exist and others do not: do not continue; report the detail.
-- The remaining rows are information to keep with the result (how many leavers a statement could be prepared for, what is already saved).
with pre as (
  select array_remove(array[
    case when to_regprocedure('public.pay_session_active()') is null then 'pay_session_active()' end,
    case when to_regprocedure('public.has_role(app_role, uuid, text)') is null then 'has_role(app_role, uuid, text)' end,
    case when to_regprocedure('public.lbc_entitlement_to_date(uuid, date)') is null then 'lbc_entitlement_to_date(uuid, date)' end,
    case when to_regprocedure('public.lbc_completed_months(date, date)') is null then 'lbc_completed_months(date, date)' end,
    case when to_regprocedure('public.country_timezone(text)') is null then 'country_timezone(text)' end,
    case when to_regprocedure('public.write_audit_log()') is null then 'write_audit_log()' end,
    case when to_regclass('public.leave_balance_confirmations') is null then 'leave_balance_confirmations' end,
    case when to_regclass('public.poland_termination_leave_reconciliations') is null then 'poland_termination_leave_reconciliations' end,
    case when to_regclass('public.termination_settlement_inputs') is null then 'termination_settlement_inputs' end,
    case when to_regclass('public.payroll_export_lines') is null then 'payroll_export_lines' end,
    case when to_regclass('public.payroll_export_runs') is null then 'payroll_export_runs' end,
    case when to_regclass('public.reimbursement_claims') is null then 'reimbursement_claims' end,
    case when to_regclass('public.employee_loans') is null then 'employee_loans' end,
    case when to_regclass('public.policy_versions') is null then 'policy_versions' end
  ], null) as missing
), obj as (
  select
    (to_regclass('public.final_settlement_statements') is not null)::int + (to_regclass('public.settlement_method_validations') is not null)::int as tables_present,
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
       and p.proname in ('final_settlement_view', 'final_settlement_save', 'final_settlement_finance_check', 'final_settlement_approve', 'final_settlement_reopen',
                         'settlement_method_validation_record', 'settlement_method_validation_withdraw',
                         'fss_period_start', 'fss_viewer', 'fss_person', 'fss_collect', 'fss_fingerprint', 'fss_changed_keys', 'fss_evaluate', 'fss_version_json', 'fss_open_step',
                         'final_settlement_statements_guard', 'settlement_method_validations_guard')) as functions_present
), st as (
  select pre.missing, obj.tables_present, obj.functions_present,
    case when cardinality(pre.missing) > 0 then 'PREREQUISITE MISSING'
         when obj.tables_present = 0 and obj.functions_present = 0 then 'NOT INSTALLED'
         when obj.tables_present = 2 and obj.functions_present = 18 then 'INSTALLED'
         else 'PARTIAL' end as state
  from pre, obj
)
select 1 as row, 'check' as kind, 'state' as item,
       case when state in ('NOT INSTALLED', 'INSTALLED') then 'OK: ' || state else 'STOP: ' || state end as result,
       case when state = 'PREREQUISITE MISSING' then 'missing: ' || array_to_string(missing, ', ')
            when state = 'PARTIAL' then tables_present || ' of 2 tables and ' || functions_present || ' of 18 functions exist'
            else tables_present || ' of 2 tables, ' || functions_present || ' of 18 functions' end as detail
from st
union all
select 2, 'info', 'people whose employment has ended, by country',
       coalesce((select string_agg(country_code || ': ' || n, ', ' order by country_code) from (select country_code, count(*) as n from public.employees where employment_status = 'terminated' and deleted_at is null group by country_code) c), 'none'),
       'a statement can be prepared for each; none is created by the migration'
union all
select 3, 'info', 'active end-of-service policies, by country',
       coalesce((select string_agg(country_code || ': version ' || version_no, ', ' order by country_code) from public.policy_versions where policy_type = 'end_of_service_benefit' and status = 'active'), 'none'),
       'with none, the end-of-service line is withheld until a reviewer validates a policy or confirms that none applies'
union all
select 4, 'info', 'approved claims that are on a payroll run',
       (select count(*)::text from public.reimbursement_claims c where c.status = 'approved' and c.deleted_at is null
          and exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = c.id)),
       'the old screen added these to the settlement again; the statement lists them with their run and does not add them'
order by 1;
