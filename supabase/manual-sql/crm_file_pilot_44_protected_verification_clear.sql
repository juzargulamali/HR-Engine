-- NOTE: clearing writes one more permanent audit row (verification_cleared) and does NOT make pack 95 (rollback) possible again: the audit rows of pack 43 and of this pack stay for good. Forward recovery only (see pack 48).
-- OWNER-RUN. CHANGES DATA (one settings row). WITHDRAWS the Protected verification: from the next request Protected submission and approval of Microsoft files are refused again until pack 43 is run again.
-- Use it when anything about the Protected folder's permissions is in doubt. It changes nothing else (the Microsoft switch, the pilot lists and every record stay as they are). Repeat-safe: with nothing recorded it says so.
-- Type the company id ONCE (replace the <PLACEHOLDER>, keep the quotes). It refuses with a <PLACEHOLDER> still in place, for a malformed id, for a company without a settings row, and when the migration is not installed.
begin;
do $$
declare v_company text := '<COMPANY_ID>'; v_had boolean;
begin
  if to_regprocedure('public.file_protected_verification_clear(uuid)') is null then raise exception 'REFUSED: migration 20270126000100 is not installed. Nothing changed.'; end if;
  if v_company like '<%' then raise exception 'REFUSED: replace <COMPANY_ID> with the real value (keep the quotes). Nothing changed.'; end if;
  begin
    select protected_verified_at is not null into v_had from public.file_integration_settings where company_id = v_company::uuid;
    if not found then raise exception 'REFUSED: no settings row for that company. Nothing changed.'; end if;
    perform public.file_protected_verification_clear(v_company::uuid);
  exception when invalid_text_representation then
    raise exception 'REFUSED: the company id is not a valid id. Nothing changed.';
  end;
  raise notice '%', case when v_had then 'The verification was withdrawn.' else 'Nothing was recorded, so nothing changed.' end;
end $$;
select public.file_protected_verification_state(company_id) as verification, cloud_files_enabled as "cloud files on" from public.file_integration_settings order by company_id;
commit;
