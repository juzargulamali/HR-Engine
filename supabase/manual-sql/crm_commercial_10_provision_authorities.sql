-- WRITES (only crm_commercial_authorities). Run AFTER migration 20270124000100 and BEFORE migration 20270124000200 (which refuses to apply until this has run).
--
-- WHY: commercial material of an enquiry (value, budget note, payment terms, PO and evidence reference, quotations, proposals, closure, audit rows, files) is
-- readable only by the CURRENT owner of that enquiry and by the two people designated here. Nobody is designated by role, by name in code, or by an editable profile
-- field: this table is the single place, owner-provisioned, holding user ids only.
--
-- BEFORE RUNNING: replace the two placeholder emails with the login emails of the two people. The script refuses to run while a placeholder remains, refuses an
-- email that is not an active user, refuses a person who does not hold an ACTIVE FOUNDER grant on the company (an authority counts only while that grant and an
-- active profile hold, so a removed founder loses it automatically), and refuses to designate anyone other than exactly two people unless v_allow_other_count is true.
-- It does NOT create or change any founder grant, role, company or HR data. Running it twice is harmless.
-- ROLLBACK: see the end of this file (guarded: it removes designations, which makes migration 20270124000200 refuse to apply again).

do $$
declare
  v_emails text[] := array['REPLACE-WITH-FIRST-AUTHORITY-EMAIL', 'REPLACE-WITH-SECOND-AUTHORITY-EMAIL'];
  v_company_names text[] := null;            -- null = every company that has Sales grants; or e.g. array['Enginious FZ-LLC']
  v_allow_other_count boolean := false;
  v_email text; v_user uuid; v_company record; v_done int := 0;
begin
  if coalesce(array_length(v_emails, 1), 0) <> 2 and not v_allow_other_count then
    raise exception 'Exactly two people are expected. Set v_allow_other_count only if the owner has decided otherwise.';
  end if;
  foreach v_email in array v_emails loop
    if v_email like 'REPLACE-WITH-%' or position('@' in v_email) = 0 then raise exception 'Edit the emails at the top of this file first (found: %).', v_email; end if;
    select p.id into v_user from profiles p where lower(p.email) = lower(btrim(v_email)) and p.is_active;
    if v_user is null then raise exception 'No active user has the email %.', v_email; end if;
    for v_company in
      select distinct c.id, c.legal_name from companies c join crm_company_grants g on g.company_id = c.id and g.revoked_at is null
      where c.is_active and c.deleted_at is null and (v_company_names is null or c.legal_name = any (v_company_names))
    loop
      if not exists (select 1 from crm_company_grants g where g.user_id = v_user and g.company_id = v_company.id and g.revoked_at is null and 'founder' = any (g.capabilities)) then
        raise exception '% does not hold an active founder grant for %. Grant that first (supabase/manual-sql/crm_30_bootstrap_founders.sql), then run this again.', v_email, v_company.legal_name;
      end if;
      insert into crm_commercial_authorities (company_id, user_id, note) values (v_company.id, v_user, 'Designated by owner (manual SQL)')
      on conflict (user_id, company_id) where revoked_at is null do nothing;
      v_done := v_done + 1;
    end loop;
  end loop;
  if v_done = 0 then raise exception 'Nothing was designated: no company has active Sales grants, or v_company_names matched nothing.'; end if;
  raise notice 'designations written or confirmed: %', v_done;
end $$;

-- Result: who holds commercial authority now (ids and emails are shown here for the owner only; the app never shows this list).
select c.legal_name, p.email, a.designated_at from crm_commercial_authorities a join companies c on c.id = a.company_id join profiles p on p.id = a.user_id
where a.revoked_at is null order by c.legal_name, p.email;

-- ROLLBACK (guarded). Uncomment only after migration 20270124000200 has been rolled back with crm_commercial_90_rollback.sql, otherwise nobody can read commercial data.
-- update crm_commercial_authorities set revoked_at = now(), note = coalesce(note, '') || ' | revoked by owner rollback' where revoked_at is null;
