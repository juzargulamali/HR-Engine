-- OWNER-RUN. CHANGES DATA (one row of file_pilot_scopes). Adds ONE enquiry or ONE project to the ALREADY ACTIVE restricted pilot, without switching anything off and without re-enrolling anything else.
-- A listed record is usable only by LISTED people (pack 45) who also hold their ordinary Sales or Projects access. Audited by the existing append-only pilot audit.
-- Type the company id, the record kind ('enquiry' or 'project') and its REFERENCE (for example OPP-... or the project reference) ONCE (replace the <PLACEHOLDER>s, keep the quotes). ATOMIC and REPEAT-SAFE: a record already listed
-- changes nothing; a record that was removed is listed again (audited as re-enrolled).
-- It REFUSES, changing nothing: with a <PLACEHOLDER> in place; for a malformed company id; for a kind other than enquiry or project; when the pilot tables are missing; when the company's Microsoft switch is OFF;
-- when the reference matches no record of THAT company (a record of another company is never found), or more than one; when the enquiry is lost or the project is completed or archived; and when the record is already
-- listed under another company. Output: counts only.
begin;
do $$
declare
  v_company text := '<COMPANY_ID>';
  v_kind    text := '<enquiry_or_project>';
  v_ref     text := '<RECORD_REFERENCE>';
  v_note    text := '<NOTE_OR_LEAVE_EMPTY>';
  v_co uuid; v_ids uuid[]; v_id uuid; v_n integer;
begin
  if to_regclass('public.file_pilot_scopes') is null then raise exception 'REFUSED: the limited-pilot migration is not installed. Nothing changed.'; end if;
  if v_company like '<%' or v_kind like '<%' or v_ref like '<%' then raise exception 'REFUSED: replace every <PLACEHOLDER> with the real value (keep the quotes). Nothing changed.'; end if;
  if v_note like '<%' then v_note := null; end if;
  if v_note is not null and length(v_note) > 200 then raise exception 'REFUSED: the note is longer than 200 characters. Nothing changed.'; end if;
  if v_kind not in ('enquiry', 'project') then raise exception 'REFUSED: the kind must be enquiry or project. Nothing changed.'; end if;
  begin v_co := v_company::uuid; exception when invalid_text_representation then raise exception 'REFUSED: the company id is not a valid id. Nothing changed.'; end;
  if not exists (select 1 from public.file_integration_settings s where s.company_id = v_co and s.microsoft_enabled) then
    raise exception 'REFUSED: the Microsoft company switch is OFF for that company, so there is no active pilot to add to. Nothing changed.';
  end if;
  if v_kind = 'enquiry' then
    select array_agg(o.id) into v_ids from public.crm_opportunities o where o.company_id = v_co and o.reference = btrim(v_ref);
    if v_ids is not null and cardinality(v_ids) = 1 and exists (select 1 from public.crm_opportunities o where o.id = v_ids[1] and o.stage = 'lost') then raise exception 'REFUSED: that enquiry is lost. Nothing changed.'; end if;
  else
    select array_agg(p.id) into v_ids from public.proj_projects p where p.company_id = v_co and p.reference = btrim(v_ref);
    if v_ids is not null and cardinality(v_ids) = 1 and exists (select 1 from public.proj_projects p where p.id = v_ids[1] and (p.status in ('completed', 'archived') or p.archived_at is not null)) then raise exception 'REFUSED: that project is completed or archived. Nothing changed.'; end if;
  end if;
  if v_ids is null then raise exception 'REFUSED: no % of that company has that reference. Nothing changed.', v_kind; end if;
  if cardinality(v_ids) > 1 then raise exception 'REFUSED: more than one % has that reference. Nothing changed.', v_kind; end if;
  v_id := v_ids[1];
  if exists (select 1 from public.file_pilot_scopes s where s.scope_kind = v_kind and s.scope_id = v_id and s.company_id <> v_co) then raise exception 'REFUSED: that record is already listed under another company. Nothing changed.'; end if;
  insert into public.file_pilot_scopes (scope_kind, scope_id, company_id, note) values (v_kind, v_id, v_co, v_note)
  on conflict (scope_kind, scope_id) do update set removed_at = null, note = coalesce(excluded.note, public.file_pilot_scopes.note) where public.file_pilot_scopes.removed_at is not null;
  get diagnostics v_n = row_count;
end $$;
select count(*) filter (where removed_at is null) as "records listed (active)", count(*) filter (where removed_at is not null) as "records removed" from public.file_pilot_scopes;
commit;
