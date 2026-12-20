-- READ-ONLY. Run BEFORE migration 20270124000700 on the hosted database. Changes nothing. Output has counts and yes/no only (no names, e-mails or identifiers).
-- Every row should say ok or an expected value; "INSTALL FIRST" means the earlier pilot rows (82 to 85) are missing.
select 'earlier pilot migrations present (rows 82 to 85)' as check_name,
       case when to_regclass('public.file_integration_settings') is not null and to_regclass('public.file_workspaces') is not null and to_regclass('public.crm_file_requests') is not null
             and to_regclass('public.crm_file_cloud_claims') is not null and to_regprocedure('public.crm_file_cloud_claim(uuid,uuid,uuid,text,text)') is not null then 'ok' else 'INSTALL FIRST' end as result
union all select 'this migration is not installed yet', case when to_regclass('public.file_pilot_participants') is null then 'ok (not installed)' else 'already installed: run the verify pack instead' end
union all select 'companies with the Microsoft switch ON (the pilot lists still decide who and what)', (select count(*)::text from file_integration_settings where microsoft_enabled)
union all select 'workspaces that already exist (kept; they are not part of the pilot until the record is listed)', (select count(*)::text from file_workspaces)
union all select 'protected submissions that already exist (kept; approval needs the reviewer and the record to be listed)', (select count(*)::text from proj_output_pilot_submissions)
union all select 'attach claims in flight (should be 0 or a few minutes old)', (select count(*)::text from crm_file_cloud_claims where file_id is null);
