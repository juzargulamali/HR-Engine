-- OWNER-RUN. CHANGES DATA (settings only, one company at a time, repeat-safe). FM1 job folders: the switch, the move switch and the access-boundary attestation (migration 20270126000400, install-order row 92).
-- EDIT the values just below (the first three always; ROLE and AUDIENCE_FINGERPRINT only for AUDIENCE_SET and AUDIENCE_REPLACE), run the whole file once, then run fm1_20 (verify). Nothing here touches Microsoft, a file, a folder or a person's access; it only records the owner's decision in fm1_settings (audited in fm1_audit).
-- ACTIONS ('<ACTION>'):
--   FM1_ON            job folders ON for the company: containers for NEW eligible enquiries, folder templates, "Open folder". Needs: Microsoft switch ON, cloud files ON, approved working and Protected roots, rows 89 and 91 verified (pack 41).
--   FM1_OFF           job folders (and moves) OFF. Containers, transitions and audit are KEPT; legacy workspaces are untouched. Repeat-safe.
--   MOVES_ON          allow the guarded moves (Enquiries -> Projects in Progress -> Completed Projects and back). Needs FM1 ON and a VALID access-boundary attestation (below). Still needs a person's recorded confirmation per move.
--   MOVES_OFF         moves OFF (job folders stay on).
--   BOUNDARY_ATTEST   record YOUR statement that: (a) the Sales child folder's audience is restricted independently of the branch folders, or the branches share one audience; (b) no sharing links exist on job folders;
--                     (c) PM and marketing groups have no access to Sales child folders. Direct "Open folder" links and every move are refused without it. It names the approved tenant, site, library and working root and is VOID
--                     as soon as any of those change, and after 90 days. The application cannot read SharePoint inheritance or unique permissions with the access it has (Unverified): this attestation is a PERSON'S statement, not a proof.
--   BOUNDARY_CLEAR    withdraw the attestation (direct links and moves stop at once; the in-app views keep working).
--   AUDIENCE_SET      record the APPROVED AUDIENCE of one folder role, ONCE per company and role, BEFORE any move (also edit <ROLE> and <AUDIENCE_FINGERPRINT>; <NOTE> is your short note, up to 300 characters). <ROLE> is container (a job folder),
--                     sales_root (the Sales root) or project_root (the Project root). Take the fingerprint from the application's reading of the REAL, full effective audience of that folder AFTER you have reviewed who can open it
--                     (64 lowercase hexadecimal characters; the database never holds a list of people). Without all three, every move is refused with approved_audience_missing. Repeat-safe: the same value again changes nothing.
--                     It REFUSES to overwrite a different approved value (use AUDIENCE_REPLACE).
--   AUDIENCE_REPLACE  change an approved audience you have already recorded (only after you have reviewed the new audience; the change is audited and in-flight moves are re-checked against the new value). Refuses if none is recorded.
--   Review order for a first move: FM1_ON, BOUNDARY_ATTEST, then AUDIENCE_SET for container, sales_root and project_root, then MOVES_ON. AUDIENCE_SET does not need MOVES_ON and does not switch anything. It is not cleared by BOUNDARY_CLEAR.
-- SAFE RECOVERY: this pack never deletes anything. To stop everything use fm1_48_switch_off.sql. After the first container or move exists the schema cannot be rolled back (fm1_90 refuses); recovery is FORWARD (switch off, fix with a new migration).
begin;
do $$
declare
  v_company  text := '<COMPANY_ID>';        -- the company's id (uuid)
  v_action   text := '<ACTION>';            -- FM1_ON | FM1_OFF | MOVES_ON | MOVES_OFF | BOUNDARY_ATTEST | BOUNDARY_CLEAR
  v_by       text := '<ATTESTED_BY>';       -- BOUNDARY_ATTEST only: the owner's name (up to 120 characters)
  v_note     text := '<NOTE>';              -- BOUNDARY_ATTEST and AUDIENCE_SET / AUDIENCE_REPLACE: a short note (up to 300 characters), e.g. how it was checked
  v_role     text := '<ROLE>';              -- AUDIENCE_SET / AUDIENCE_REPLACE only: container | sales_root | project_root
  v_fp       text := '<AUDIENCE_FINGERPRINT>'; -- AUDIENCE_SET / AUDIENCE_REPLACE only: 64 lowercase hexadecimal characters, from the reviewed reading of that folder's full effective audience
  c uuid; s public.file_integration_settings; f public.fm1_settings; a public.fm1_boundary_audiences;
begin
  if to_regclass('public.fm1_settings') is null then raise exception 'REFUSED: migration 20270126000400 (row 92) is not installed. Nothing changed.'; end if;
  begin c := v_company::uuid; exception when others then raise exception 'REFUSED: put the company id in place of <COMPANY_ID>. Nothing changed.'; end;
  select * into s from public.file_integration_settings where company_id = c;
  if not found then raise exception 'REFUSED: that company has no Microsoft file settings. Nothing changed.'; end if;
  select * into f from public.fm1_settings where company_id = c;
  if v_action = 'FM1_ON' then
    if not s.microsoft_enabled or not coalesce(s.cloud_files_enabled, false) then raise exception 'REFUSED: Microsoft and cloud files must be ON for this company first (packs 45 to 47). Nothing changed.'; end if;
    if s.tenant_ref is null or s.site_ref is null or s.library_ref is null or s.working_root_ref is null or s.protected_root_ref is null then raise exception 'REFUSED: the approved site, library, working root and Protected root are not all recorded. Nothing changed.'; end if;
    perform public.fm1_settings_set(c, true, coalesce(f.moves_enabled, false));
  elsif v_action = 'FM1_OFF' then perform public.fm1_settings_set(c, false, false);
  elsif v_action = 'MOVES_ON' then
    if not coalesce(f.fm1_enabled, false) then raise exception 'REFUSED: job folders are not ON for this company. Nothing changed.'; end if;
    if not public.fm1_boundary_valid(c) then raise exception 'REFUSED: there is no valid access-boundary attestation (run BOUNDARY_ATTEST first). Nothing changed.'; end if;
    perform public.fm1_settings_set(c, true, true);
  elsif v_action = 'MOVES_OFF' then perform public.fm1_settings_set(c, coalesce(f.fm1_enabled, false), false);
  elsif v_action = 'BOUNDARY_ATTEST' then perform public.fm1_boundary_attest(c, v_by, nullif(v_note, '<NOTE>'));
  elsif v_action = 'BOUNDARY_CLEAR' then perform public.fm1_boundary_clear(c);
  elsif v_action in ('AUDIENCE_SET', 'AUDIENCE_REPLACE') then
    if to_regprocedure('public.fm1_boundary_audience_set(uuid,text,text,text)') is null or to_regclass('public.fm1_boundary_audiences') is null then raise exception 'REFUSED: the approved-audience record is not installed (migration 20270126000400, row 92, as corrected). Nothing changed.'; end if;
    if v_role not in ('container', 'sales_root', 'project_root') then raise exception 'REFUSED: <ROLE> must be container, sales_root or project_root. Nothing changed.'; end if;
    if v_fp !~ '^[0-9a-f]{64}$' then raise exception 'REFUSED: <AUDIENCE_FINGERPRINT> must be 64 lowercase hexadecimal characters taken from the reviewed reading. Nothing changed.'; end if;
    select * into a from public.fm1_boundary_audiences where company_id = c and scope_role = v_role;
    if v_action = 'AUDIENCE_SET' and found and a.audience_fp <> v_fp then raise exception 'REFUSED: an approved audience is already recorded for this role and differs; use AUDIENCE_REPLACE after reviewing the new audience. Nothing changed.'; end if;
    if v_action = 'AUDIENCE_REPLACE' and not found then raise exception 'REFUSED: no approved audience is recorded for this role; use AUDIENCE_SET. Nothing changed.'; end if;
    if not (found and a.audience_fp = v_fp) then perform public.fm1_boundary_audience_set(c, v_role, v_fp, nullif(v_note, '<NOTE>')); end if;
  else raise exception 'REFUSED: <ACTION> must be one of FM1_ON, FM1_OFF, MOVES_ON, MOVES_OFF, BOUNDARY_ATTEST, BOUNDARY_CLEAR, AUDIENCE_SET, AUDIENCE_REPLACE. Nothing changed.';
  end if;
end $$;
select s.company_id, s.fm1_enabled as "job folders ON", s.moves_enabled as "moves ON", public.fm1_boundary_valid(s.company_id) as "boundary attestation valid", s.boundary_attested_at,
       coalesce((select string_agg(a.scope_role, ', ' order by a.scope_role) from public.fm1_boundary_audiences a where a.company_id = s.company_id), 'none') as "approved audiences recorded (roles)"
from public.fm1_settings s where s.company_id::text = '<COMPANY_ID>';
commit;
