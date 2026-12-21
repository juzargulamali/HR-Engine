-- OWNER-RUN. CHANGES DATA (one settings row). Turns Microsoft FILE MANAGEMENT (uploads, working-file selection, protected copies, app-mediated open) ON or OFF for ONE company. It is a second, independent switch on top of the
-- Microsoft company switch and the pilot lists: ALL of them must allow a use. Default after the migration: OFF. OFF is always allowed and takes effect on the next request; ON is refused unless every precondition holds.
-- The change is audited in file_cloud_audit. Repeat-safe (a company already in that state is reported and left alone). Protected submission and approval ALSO need the owner's Protected verification (pack 43).
-- Type the company id and ON or OFF ONCE (replace the <PLACEHOLDER>s, keep the quotes).
-- ON is REFUSED, changing nothing: with a <PLACEHOLDER> in place; for a malformed company id; when the migration is not installed; when the Microsoft company switch is OFF; when the tenant, site, library, Working root or
-- Protected root is not recorded as approved (or the two roots are the same folder); and when nobody and nothing is listed in the pilot (pack 45 and 46).
begin;
do $$
declare
  v_company text := '<COMPANY_ID>';
  v_state   text := '<ON_or_OFF>';
  v_co uuid; s public.file_integration_settings;
begin
  if to_regclass('public.file_cloud_audit') is null then raise exception 'REFUSED: migration 20270126000100 is not installed. Nothing changed.'; end if;
  if v_company like '<%' or v_state like '<%' then raise exception 'REFUSED: replace every <PLACEHOLDER> with the real value (keep the quotes). Nothing changed.'; end if;
  if upper(btrim(v_state)) not in ('ON', 'OFF') then raise exception 'REFUSED: the state must be ON or OFF. Nothing changed.'; end if;
  begin v_co := v_company::uuid; exception when invalid_text_representation then raise exception 'REFUSED: the company id is not a valid id. Nothing changed.'; end;
  select * into s from public.file_integration_settings where company_id = v_co for update;
  if not found then raise exception 'REFUSED: no settings row for that company. Nothing changed.'; end if;
  if upper(btrim(v_state)) = 'OFF' then
    update public.file_integration_settings set cloud_files_enabled = false where company_id = v_co and cloud_files_enabled;
    return;
  end if;
  if not s.microsoft_enabled then raise exception 'REFUSED: the Microsoft company switch is OFF. Nothing changed.'; end if;
  if s.tenant_ref is null or s.site_ref is null or s.library_ref is null or s.working_root_ref is null or s.protected_root_ref is null or s.working_root_ref = s.protected_root_ref then
    raise exception 'REFUSED: the approved tenant, site, library, Working root and (different) Protected root are not all recorded. Nothing changed.';
  end if;
  if not exists (select 1 from public.file_pilot_participants p where p.company_id = v_co and p.removed_at is null) or not exists (select 1 from public.file_pilot_scopes c where c.company_id = v_co and c.removed_at is null) then
    raise exception 'REFUSED: no person or no record is listed in the pilot for that company. Nothing changed.';
  end if;
  update public.file_integration_settings set cloud_files_enabled = true where company_id = v_co and not cloud_files_enabled;
end $$;
select microsoft_enabled as "Microsoft switch", cloud_files_enabled as "cloud files", public.file_protected_verification_state(company_id) as "Protected verification" from public.file_integration_settings order by company_id;
commit;
