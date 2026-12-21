-- OWNER-RUN. CHANGES DATA (one row of file_pilot_participants). Adds ONE person to the ALREADY ACTIVE restricted pilot, without switching anything off and without re-enrolling anyone else.
-- Enrolling grants NO right of its own: the person still needs their ordinary Sales or Projects access for the record. It is audited by the existing pilot audit (append-only).
-- Type the company id and the person's sign-in e-mail ONCE (replace the <PLACEHOLDER>s, keep the quotes). ATOMIC and REPEAT-SAFE: a person already listed changes nothing; a person who was removed is listed again (audited as re-enrolled).
-- It REFUSES, changing nothing: with a <PLACEHOLDER> in place; for a malformed company id; when the pilot tables are missing; when the company's Microsoft switch is OFF (this pack is for an ACTIVE pilot);
-- when the e-mail matches no account or more than one; when the account is not active; and when the person has no Sales or Projects access in that company at all (enrolling them would do nothing).
-- Output: counts only (people listed, removed). No name, e-mail or id is printed.
begin;
do $$
declare
  v_company text := '<COMPANY_ID>';
  v_email   text := '<PERSON_SIGN_IN_EMAIL>';
  v_note    text := '<NOTE_OR_LEAVE_EMPTY>';
  v_ids uuid[]; v_user uuid; v_co uuid;
begin
  if to_regclass('public.file_pilot_participants') is null then raise exception 'REFUSED: the limited-pilot migration is not installed. Nothing changed.'; end if;
  if v_company like '<%' or v_email like '<%' then raise exception 'REFUSED: replace every <PLACEHOLDER> with the real value (keep the quotes). Nothing changed.'; end if;
  if v_note like '<%' then v_note := null; end if;
  if v_note is not null and length(v_note) > 200 then raise exception 'REFUSED: the note is longer than 200 characters. Nothing changed.'; end if;
  begin v_co := v_company::uuid; exception when invalid_text_representation then raise exception 'REFUSED: the company id is not a valid id. Nothing changed.'; end;
  if not exists (select 1 from public.file_integration_settings s where s.company_id = v_co and s.microsoft_enabled) then
    raise exception 'REFUSED: the Microsoft company switch is OFF for that company, so there is no active pilot to add to. Nothing changed.';
  end if;
  select array_agg(p.id) into v_ids from public.profiles p where lower(btrim(p.email)) = lower(btrim(v_email));
  if v_ids is null then raise exception 'REFUSED: no account has that e-mail. Nothing changed.'; end if;
  if cardinality(v_ids) > 1 then raise exception 'REFUSED: more than one account has that e-mail. Nothing changed.'; end if;
  v_user := v_ids[1];
  if not exists (select 1 from public.profiles p where p.id = v_user and p.is_active and p.account_status = 'active') then raise exception 'REFUSED: that account is not active. Nothing changed.'; end if;
  if not exists (select 1 from public.crm_company_grants g where g.user_id = v_user and g.company_id = v_co and g.revoked_at is null)
     and not exists (select 1 from public.proj_company_grants g where g.user_id = v_user and g.company_id = v_co and g.revoked_at is null) then
    raise exception 'REFUSED: that person has no Sales or Projects access in that company, so listing them would do nothing. Nothing changed.';
  end if;
  insert into public.file_pilot_participants (company_id, user_id, note) values (v_co, v_user, v_note)
  on conflict (company_id, user_id) do update set removed_at = null, note = coalesce(excluded.note, public.file_pilot_participants.note) where public.file_pilot_participants.removed_at is not null;
end $$;
select count(*) filter (where removed_at is null) as "people listed (active)", count(*) filter (where removed_at is not null) as "people removed" from public.file_pilot_participants;
commit;
