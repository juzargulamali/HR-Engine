-- READ-ONLY. Run AFTER the commercial migrations. Compare with section D of crm_commercial_00_preflight_readonly.sql: every count must be IDENTICAL
-- (these migrations change who may read, never what is stored). Run as the database owner; the counts are not subject to row level security.
select (select count(*) from crm_opportunities) as enquiries, (select count(*) from crm_files) as files, (select count(*) from crm_proposals) as proposals,
       (select count(*) from crm_quotations) as quotations, (select count(*) from crm_closures) as closures, (select count(*) from crm_audit_log) as audit_rows,
       (select count(*) from crm_opportunities where value is not null) as with_value, (select count(*) from proj_files where deleted_at is not null) as removed_project_files;
