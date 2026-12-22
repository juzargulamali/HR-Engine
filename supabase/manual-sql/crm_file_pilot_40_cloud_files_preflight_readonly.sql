-- READ-ONLY. Run BEFORE migration 20270126000100 (Microsoft file management, install-order row 89) on the hosted database. Changes nothing. Output is counts and yes/no only (no names, e-mails or identifiers).
-- Every row should say ok or an expected value. "INSTALL FIRST" means an earlier pilot row (82 to 86) is missing; "already installed" means run the verify pack (41) instead.
-- Round 5d: the ONLY fresh manual route for B is crm_file_pilot_51_b_install_atomic.sql (rows 89 and 91 together, all or nothing), after the MATCHED read-only pack 50 says CLASSIFICATION CLEAN with the row 89 base absent (the older pack 50 output is not a substitute). Pack 51 refuses by itself on any STOP.
-- If either row is already installed STOP and use pack 50 (never pack 51); there is no separate 'row 89 first, row 91 next' step.
-- The LIVE restricted pilot is expected to be ACTIVE (switch ON, one founder, one enquiry): this pack only REPORTS that, it never requires it and never changes it. The migration is additive: it enrols nobody,
-- switches nothing, and leaves every row below exactly as it is (pack 42 proves that: run it before and after and compare).
select 'earlier pilot migrations present (rows 82 to 86)' as check_name,
       case when to_regclass('public.file_integration_settings') is not null and to_regclass('public.file_workspaces') is not null and to_regclass('public.crm_file_requests') is not null
             and to_regclass('public.crm_file_cloud_claims') is not null and to_regclass('public.file_pilot_participants') is not null and to_regclass('public.file_pilot_audit') is not null
             and to_regprocedure('public.file_pilot_enabled(text,uuid)') is not null and to_regprocedure('public.proj_protected_copy_attest(uuid,uuid,text,text,text,text,text,bigint)') is not null then 'ok' else 'INSTALL FIRST' end as result
union all select 'this migration is not installed yet', case when to_regclass('public.proj_output_copy_attempts') is null and to_regclass('public.file_cloud_audit') is null then 'ok (not installed)' else 'already installed: run the verify pack (41) instead' end
union all select 'follow-up migration 20270126000300 (row 91) is not installed yet (it needs row 89 first)', case when to_regprocedure('public.proj_file_plan_usable(uuid,uuid)') is not null then 'already installed: run the verify pack (41)' when to_regclass('public.file_cloud_audit') is null then 'ok (not installed; rows 89 and 91 are installed together by pack 51 on a clean baseline)' else 'row 89 is installed and row 91 is not: STOP for the reviewer (pack 50); pack 51 refuses this state' end
union all select 'companies with the Microsoft switch ON (the pilot lists still decide who and what)', (select count(*)::text from file_integration_settings where microsoft_enabled)
union all select 'pilot: people currently listed (active)', (select count(*)::text from file_pilot_participants where removed_at is null)
union all select 'pilot: records currently listed (active)', (select count(*)::text from file_pilot_scopes where removed_at is null)
union all select 'pilot: audit rows (permanent history, kept)', (select count(*)::text from file_pilot_audit)
union all select 'owner-approved working and Protected roots recorded (companies)', (select count(*)::text from file_integration_settings where working_root_ref is not null and protected_root_ref is not null)
union all select 'workspaces that already exist (kept)', (select count(*)::text from file_workspaces)
union all select 'protected submissions that already exist (kept)', (select count(*)::text from proj_output_pilot_submissions)
union all select 'protected copies that already exist (kept; all are digest evidence)', (select count(*)::text from proj_output_protected_copies)
union all select 'stored (Supabase) enquiry and project files (kept; never migrated, deleted or changed)', (select (select count(*) from crm_files) + (select count(*) from proj_files))::text
union all select 'attach claims in flight (should be 0 or a few minutes old)', (select count(*)::text from crm_file_cloud_claims where file_id is null)
union all select 'protected-submission claims in flight (should be 0 or a few minutes old)', (select count(*)::text from proj_pilot_submission_claims where state = 'open');
