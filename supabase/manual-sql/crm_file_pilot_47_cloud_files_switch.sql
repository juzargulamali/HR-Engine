-- OWNER-RUN. CHANGES DATA (one settings row). Turns Microsoft FILE MANAGEMENT (uploads, working-file selection, protected copies, app-mediated open) ON or OFF for ONE company. It is a second, independent switch on top of the
-- Microsoft company switch and the pilot lists: ALL of them must allow a use. Default after the migration: OFF. OFF is always allowed and takes effect on the next request; ON is refused unless every precondition holds.
-- The change is audited in file_cloud_audit. Repeat-safe (a company already in that state is reported and left alone). Protected submission and approval ALSO need the owner's Protected verification (pack 43).
-- Type the company id and ON or OFF ONCE (replace the <PLACEHOLDER>s, keep the quotes).
-- ON is REFUSED, changing nothing: with a <PLACEHOLDER> in place; for a malformed company id; when the migration is not installed; when the Microsoft company switch is OFF; when the tenant, site, library, Working root or
-- Protected root is not recorded as approved (or the two roots are the same folder); when nobody and nothing is listed in the pilot (pack 45 and 46); and when the FOLLOW-UP migration 20270126000300 (install-order
-- row 91) is not completely installed: the checklist state function, the delivery-plan functions, the observation write and their grants are checked by signature, body marker and privilege (the SAME criteria as the
-- row 91 rows of pack 41; a missing, partial, ambiguous or reverted follow-up, for example after pack 96, is refused). OFF and the emergency pack 48 never need the follow-up and always work.
-- This pack never records the Protected verification (pack 43) and never approves the diagnostic: those stay separate explicit owner gates.
-- It locks the settings table row first (pack 96 locks the whole table), so an activation and a follow-up rollback can never overlap.
begin;
do $$
declare
  v_company text := '<COMPANY_ID>';
  v_state   text := '<ON_or_OFF>';
  v_co uuid; s public.file_integration_settings; g record; v_bad text := '';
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
  -- the follow-up (row 91) must be completely installed: same criteria as pack 41's 'row 91' rows (signature, body marker, privileges)
  for g in select * from (values
    ('public.crm_file_cloud_states(uuid)', 'moved_out.\) then .missing..*observed_version is null then .unknown.', true, false),
    ('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)', 'crm_cloud_observe', false, true),
    ('public.crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)', 'p_replace', false, false),
    ('public.proj_file_plan_usable(uuid,uuid)', 'submission_export', true, false),
    ('public.proj_plan_file_choices(uuid)', 'proj_file_plan_usable', true, false),
    ('public.proj_dp_link_file(uuid,text,uuid,uuid,text)', 'proj_file_plan_usable', true, false),
    ('public.proj_dp_os_extras(uuid)', 'proj_file_plan_usable', true, false)
  ) as t(sig, marker, app_can_run, server_can_run) loop
    if to_regprocedure(g.sig) is null then v_bad := v_bad || ' missing: ' || g.sig || ';';
    elsif (select p.prosrc !~ g.marker from pg_proc p where p.oid = to_regprocedure(g.sig)) then v_bad := v_bad || ' old or changed body: ' || g.sig || ';';
    elsif has_function_privilege('anon', g.sig, 'execute') or has_function_privilege('authenticated', g.sig, 'execute') is distinct from g.app_can_run
       or (exists (select 1 from pg_roles where rolname = 'service_role') and has_function_privilege('service_role', g.sig, 'execute') is distinct from g.server_can_run) then v_bad := v_bad || ' wrong privilege: ' || g.sig || ';';
    end if;
  end loop;
  if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('crm_file_cloud_states', 'crm_cloud_observe', 'crm_cloud_file_record', 'proj_file_plan_usable', 'proj_plan_file_choices', 'proj_dp_link_file', 'proj_dp_os_extras')) <> 7 then v_bad := v_bad || ' ambiguous: a follow-up function exists more than once;'; end if;
  if to_regprocedure('public.proj_file_usable(uuid,uuid)') is null or not (select p.prosrc ~ 'enginious.cloud_output' from pg_proc p where p.oid = to_regprocedure('public.proj_file_usable(uuid,uuid)')) then v_bad := v_bad || ' proj_file_usable is missing or was changed;'; end if;
  if v_bad <> '' then raise exception 'REFUSED: the follow-up migration 20270126000300 (install-order row 91) is not installed or not complete (%). Install it (or reconcile with pack 41) before switching on. Nothing changed.', btrim(v_bad); end if;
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
