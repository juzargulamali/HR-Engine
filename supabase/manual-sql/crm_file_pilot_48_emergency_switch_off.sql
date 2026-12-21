-- OWNER-RUN. CHANGES DATA. EMERGENCY SWITCH-OFF: turns Microsoft OFF for EVERY company at once, and Microsoft file management OFF with it. It needs no editing, depends on no other pack and works even if the
-- file-management migration is not installed (it then only turns the old company switch off). From the next request nothing in Enginious OS uses Microsoft: no folder, upload, copy, open or approval; there is NO
-- fallback to Supabase for a Microsoft-managed file (it simply cannot be opened until you turn Microsoft on again). Files already in SharePoint, every record, enrolment, audit row, evidence row and the Protected
-- verification are KEPT exactly as they are (a verification still expires after 90 days). Repeat-safe.
-- SWITCH-OFF IS NOT ROLLBACK: once any cloud audit row, verification, cloud file or evidence exists, pack 95 refuses for good (it never deletes audit data). Recovery is FORWARD: this pack (or 47) stops all use, nothing is lost,
-- and a defect is fixed with a NEW migration while Microsoft stays off. Rolling the schema back is possible only on a clean install (pack 95).
-- TO RESUME later: run pack 49 (history check), then switch the company on again (your own action), then pack 47 for cloud files, and pack 43 if the verification is older than 90 days or was cleared.
begin;
do $$
begin
  update public.file_integration_settings set microsoft_enabled = false where microsoft_enabled;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'file_integration_settings' and column_name = 'cloud_files_enabled') then
    execute 'update public.file_integration_settings set cloud_files_enabled = false where cloud_files_enabled';
  end if;
end $$;
select count(*) filter (where microsoft_enabled) as "companies with Microsoft ON (must be 0)", count(*) as "settings rows" from public.file_integration_settings;
commit;
