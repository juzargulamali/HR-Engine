-- *** READ FIRST: THIS PACK MAKES PACK 95 (THE ROLLBACK) REFUSE FOR GOOD. *** Recording a verification writes a permanent row to file_cloud_audit (the cloud audit is append-only; nothing, including pack 44, ever deletes it).
-- Pack 95 refuses while ANY cloud audit row exists, so after this pack runs the migration can no longer be rolled back, even after pack 44 (clear) and pack 47 (cloud OFF). That is deliberate: the audit is evidence.
-- If you may still want to roll the migration back (nothing Microsoft-managed exists yet), do NOT run this pack. After it has run, the way back is FORWARD RECOVERY only: pack 48 (emergency switch-off) or pack 47 (cloud
-- OFF) stops all use at once, every record and audit row is kept, and any correction is made with a NEW migration. NEVER delete audit rows to get a rollback through.
-- OWNER-RUN. CHANGES DATA (one settings row). Records the owner's verification of the Protected folder: "I checked in SharePoint that the Protected folder has its OWN permissions and that only the Owners
-- (and the Enginious OS application) can see it, and that no sharing link exists." Run it ONLY after you have checked that yourself. Microsoft Protected submission and approval stay refused until this is recorded,
-- and a verification is void after 90 days or as soon as the approved tenant, site, library or Protected root changes (it is then cleared automatically; run this pack again after re-checking).
--
-- HOW: type each value ONCE in the block below, replacing every <PLACEHOLDER> (keep the quotes), then run the whole file. The values are the ones you approved for this company: the tenant, the SharePoint site, the
-- document library (drive) and the item id of the Protected folder. They must EQUAL what is stored as approved; otherwise this refuses and changes nothing. It also refuses when the Microsoft company switch is OFF,
-- when the approved Working and Protected roots are not recorded, when a value is still a <PLACEHOLDER>, and when the migration is not installed. Repeating it with the same values only refreshes the date.
-- Output: one word (valid, expired, changed, not_verified or invalid) and counts; no identifier is printed. The change is audited in file_cloud_audit (who is the database user, not your typed name).
begin;
do $$
declare
  v_company text := '<COMPANY_ID>';
  v_tenant  text := '<TENANT_ID>';
  v_site    text := '<SHAREPOINT_SITE_ID>';
  v_library text := '<LIBRARY_DRIVE_ID>';
  v_root    text := '<PROTECTED_FOLDER_ITEM_ID>';
  v_by      text := '<YOUR_NAME>';
  v_note    text := '<NOTE_OR_LEAVE_EMPTY>';
begin
  raise notice 'WARNING: recording this verification writes a permanent audit row. From now on pack 95 (rollback) refuses, even after pack 44. The way back is forward recovery (pack 47 or 48 to switch off; a new migration to fix). Never delete audit rows.';
  if to_regprocedure('public.file_protected_verification_set(uuid,text,text,text,text,text,text)') is null then
    raise exception 'REFUSED: migration 20270126000100 is not installed. Nothing changed.';
  end if;
  if v_company like '<%' or v_tenant like '<%' or v_site like '<%' or v_library like '<%' or v_root like '<%' or v_by like '<%' then
    raise exception 'REFUSED: replace every <PLACEHOLDER> with the real value (keep the quotes). Nothing changed.';
  end if;
  if v_note like '<%' then v_note := null; end if;
  begin
    perform public.file_protected_verification_set(v_company::uuid, v_tenant, v_site, v_library, v_root, v_by, v_note);
  exception when invalid_text_representation then
    raise exception 'REFUSED: the company id is not a valid id. Nothing changed.';
  end;
end $$;
select public.file_protected_verification_state(company_id) as verification, microsoft_enabled as "switch on", cloud_files_enabled as "cloud files on",
       (protected_verified_at is not null) as "verification recorded", protected_verified_at is not null and protected_verified_at > now() - interval '90 days' as "within 90 days"
from public.file_integration_settings order by company_id;
commit;
