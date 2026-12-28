-- READ ONLY. Run before rows 109, 110 and 111 (internships; internship pay and the older-balance figure; reports and statement release).
-- Expected: row_108_installed = true; rows 109-111 not yet present; existing interns listed so HR can record their terms afterwards.
begin read only;
select to_regclass('public.employment_cases') is not null as row_108_installed,
       to_regclass('public.internship_terms') is null as row_109_absent,
       to_regprocedure('public.ic_entitlement_exceptions()') is null as row_110_absent,
       to_regclass('public.payroll_statement_releases') is null as row_111_absent,
       case when to_regprocedure('public.employment_exits_recovery_guard()') is null then 'OK' else 'STOP: exit processing is switched off or paused. Switch back on (hrb1_r93_90 header) or resume (hrb1_r93_92) and verify before any further update' end as exit_processing;
select company_id, count(*) as people_already_typed_intern from public.employees where employment_type = 'intern' and deleted_at is null group by company_id;
commit;
