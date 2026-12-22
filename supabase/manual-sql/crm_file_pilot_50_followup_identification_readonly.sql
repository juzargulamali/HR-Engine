-- READ-ONLY. Identifies which Microsoft file-management follow-up package (if any) is installed, by its ACTUAL OBJECTS AND DEFINITIONS and not by a version number. Changes nothing (the whole file runs in a READ ONLY
-- transaction: the first statement is SET TRANSACTION READ ONLY, so a client that sends the whole text at once (the SQL editor) runs it as ONE implicit transaction in which any write would be refused, and the
-- database CLOSES that transaction itself when the text ends, leaving the last result grid visible (there is no BEGIN without a COMMIT, so nothing is left open on a pooled connection). A client that sends one
-- statement at a time (psql) only prints a warning for the SET; the file still contains no write statement (a test scans for it). Output is yes/no, counts and object states only (no names, e-mails or identifiers of people or files).
-- WHY: two different migrations were written with the same version 20270126000200: the Microsoft follow-up of Session B (originally 20270126000200_microsoft_file_management_followup.sql, draft PR #144; on this LOCAL rename branch it is
-- 20270126000300_microsoft_file_management_followup.sql, install-order row 91) and the approval
-- decision identity migration of Session C (20270126000200_approval_decision_identity.sql, draft PR #145). A migration-history row with that version does NOT prove which of the two is installed (and a manual
-- install leaves no history row at all), so this pack reads the objects themselves. If the history table cannot be read (missing, or no privilege) the pack says so and the objects decide. It is independent of both packages and of every other pack; run it on the hosted database ONLY when the owner asks for it.
-- Run it ANYTIME (before row 89, after row 89, after the follow-up). It does not need row 89, the follow-up or the approval package. Pack 41 stays the pack that verifies a complete installation.
--
-- HOW TO READ IT. Every function of the follow-up is classified: absent / old body (the row 59, 85 or 89 definition) / follow-up body (the marker text is there, the definition is identical to the migration file, the privileges are
-- the intended ones) / differing (the marker is there but the definition or the privileges differ: edited, partly applied or another version) . The 'VERDICT' rows at the end summarise: Microsoft follow-up complete / partial /
-- absent / ambiguous, and the approval decision identity package (Session C) present / partial / absent; 'VERDICT summary' puts base, follow-up (n/7), C and history in one line. 'ACTION' says what to do and
-- 'RECONCILIATION' names the forward path for the state found (never an edit or delete of a history row; nothing here writes).
-- BEFORE ROW 89, proj_file_usable still has its row 59 definition: that difference is EXPECTED (row 89 itself changes it) and is labelled so; it is not a finding and does not move the verdict, PROVIDED the body is a recognised one:
-- every earlier definition is checked against a list of KNOWN prior definitions (md5 of the definition with white space collapsed: pre-row-89 proj_file_usable, the row 89 body, and the earlier bodies of the follow-up functions,
-- which the old follow-up revision shares with row 91). A body that is on no list (unrecognised pre-row-89 guard, changed post-row-89 guard, an unexpected older function) is a STOP, never "safe to install".
-- ONE CLASSIFICATION. The 'CLASSIFICATION' row is the single decision (one CASE, below). 'ACTION' and 'RECONCILIATION' are two wordings of that one code and cannot disagree: if one says STOP the other is a reviewer path, never an
-- install instruction. Installation is never inferred from a version being free: the 'VERSION EVIDENCE' row is evidence only. A clean result means "no current follow-up detected" for the database as it is NOW; it is NOT historical
-- clearance (a history table that is missing or not readable leaves what was ever run UNKNOWN, and a missing and an unreadable history table are reported separately). Running this pack again on the same database adds nothing.
-- IF THE FOLLOW-UP IS COMPLETE, PARTIAL OR AMBIGUOUS, OR A DEFINITION IS UNRECOGNISED, OR A HISTORY ROW CONFLICTS WITH THE OBJECTS: STOP. DO NOT RENAME, REAPPLY OR EDIT ANYTHING. SEND THIS OUTPUT TO THE OWNER'S REVIEWER (never rewrite applied history).
-- Privileges are compared for the app roles only (anon must not run any of them; authenticated runs exactly the answer functions); the server role is not compared because a hosted project may grant it by default.
-- The follow-up body fingerprints below were taken from the migration file in this branch (md5 of the definition with white space collapsed). A 'differing' state with the marker present means the installed definition
-- is not the one in this branch: report it, do not guess.
set transaction read only;
with obj as (
  select * from (values
    ('public.crm_file_cloud_states(uuid)',                                                              'v_cloud',                  '3dd291a723a951752baeb85aeab35225', true,  'adc48f006a2fb920d7a9c78227d87cf8'),
    ('public.crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)',                          'p_replace',                'b9aa1de8072974b0d5e0870616fcc19b', false, null),
    ('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)',          'crm_cloud_observe',        'e1b21bd84c24e3937bae2fab4f892f8f', false, 'db651174c20bbd501ebd57a68d5ab3cb'),
    ('public.proj_file_plan_usable(uuid,uuid)',                                                         'submission_export',        '426d5afaa888d93abddfd1f02cc62000', true,  null),
    ('public.proj_plan_file_choices(uuid)',                                                             'proj_file_plan_usable',    'cef2c8fc022a946d2b82b83fceaf0403', true,  null),
    ('public.proj_dp_link_file(uuid,text,uuid,uuid,text)',                                              'proj_file_plan_usable',    'eb176d1afb8cf2abe094d64ceff73a55', true,  'cd7b017611c3b988df62c77527966acd'),
    ('public.proj_dp_os_extras(uuid)',                                                                  'proj_file_plan_usable',    '21ed26c234a8349f9c409065c5c89d38', true,  '1dbdea9f460eb4f67d9ab507770a7080')
  ) as t(sig, marker, fp, app_can_run, old_fp)
), cls as (
  select o.sig, o.marker,
    case when to_regprocedure(o.sig) is null then 'absent'
         when not (select p.prosrc ~ o.marker from pg_proc p where p.oid = to_regprocedure(o.sig))
           then case when o.old_fp is not null and (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(o.sig)) = o.old_fp then 'old body'
                     else 'UNRECOGNISED old body (marker absent, and the definition is none of the known earlier definitions)' end
         when (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(o.sig)) is distinct from o.fp then 'differing (marker present, definition not identical to this branch)'
         when has_function_privilege('anon', o.sig, 'execute') or has_function_privilege('authenticated', o.sig, 'execute') is distinct from o.app_can_run
           then 'differing (follow-up body, privileges differ)'
         else 'follow-up body' end as state
  from obj o
), hist as (
  select case when not exists (select 1 from pg_namespace where nspname = 'supabase_migrations') then 'missing'
              when not has_schema_privilege('supabase_migrations', 'usage') then 'unreadable'
              when to_regclass('supabase_migrations.schema_migrations') is null then 'missing'
              when not has_table_privilege('supabase_migrations.schema_migrations', 'select') then 'unreadable'
              else 'readable' end as hstate
), histtxt as (
  select case when (select hstate from hist) = 'readable' then coalesce((xpath('//r/text()', query_to_xml(
                'select coalesce(string_agg(version || '':'' || coalesce(name, ''''), '' ; '' order by version), '''') as r from supabase_migrations.schema_migrations where version in (''20270126000100'', ''20270126000200'', ''20270126000300'')',
                false, false, '')))[1]::text, '') end as txt
), c as (
  select
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'approval_decide_internal') as n_internal,
    coalesce((select p.prosrc ~* 'approval_decide_internal' from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')), false) as decide_calls,
    coalesce((select p.prosrc ~* 'approval_decide_internal' from pg_proc p where p.oid = to_regprocedure('public.recovery_route_request(uuid)')), false) as route_calls
), s as (
  select
    (select count(*) from cls where state = 'follow-up body') as n_exact,
    (select count(*) from cls where state like 'differing%') as n_diff,
    (select count(*) from cls where state = 'old body') as n_old,
    (select count(*) from cls where state = 'absent') as n_abs,
    (select count(*) from cls where state like 'UNRECOGNISED%') as n_unrec,
    to_regprocedure('public.proj_file_usable(uuid,uuid)') is not null as usable_exists,
    coalesce((select p.prosrc ~ 'enginious.cloud_output' from pg_proc p where p.oid = to_regprocedure('public.proj_file_usable(uuid,uuid)')), false) as usable_marker,
    coalesce((select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.proj_file_usable(uuid,uuid)')), '') as usable_md5,
    to_regprocedure('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)') is not null as r89_fn,
    to_regclass('public.file_cloud_audit') is not null as r89_audit,
    exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.file_integration_settings') and a.attname = 'cloud_files_enabled' and not a.attisdropped) as r89_setting,
    exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.proj_files') and a.attname = 'cloud_workspace_id' and not a.attisdropped) as r89_projcol,
    exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.crm_files') and a.attname = 'cloud_workspace_id' and not a.attisdropped) as r89_crmcol,
    (select hstate from hist) as hstate,
    (select txt from histtxt) as htxt,
    (select (n_internal = 1)::int + decide_calls::int + route_calls::int from c) as c_parts
), v0 as (
  select s.*,
    case when not usable_exists then 'missing'
         when usable_md5 = '10302cb0d82a284173a92b6b80bb5cc7' then 'post89'
         when usable_md5 = 'cbfcc1cbc19bef407f1930e3b7dfc65b' then 'pre89'
         when usable_marker then 'changed'
         else 'unrecognised' end as usable_state,
    r89_fn::int + r89_audit::int + r89_setting::int + r89_projcol::int + r89_crmcol::int + usable_marker::int as base_markers
  from s
), v1 as (
  select v0.*,
    case when base_markers = 0 then 'absent' when base_markers = 6 then 'present' else 'incomplete' end as base_state,
    case when c_parts = 3 then 'present' when c_parts = 0 then 'absent' else 'partial' end as c_verdict,
    string_to_array(coalesce(htxt, ''), ' ; ') as harr
  from v0
), v as (
  select v1.*,
    (base_state = 'present') as base_present,
    case when base_state = 'absent' and (n_exact + n_diff) > 0 then 'ambiguous'
         when n_exact = 7 and n_diff = 0 and n_unrec = 0 then 'complete'
         when n_diff > 0 or n_unrec > 0 then 'ambiguous'
         when n_exact > 0 then 'partial'
         else 'absent' end as b_verdict,
    ('20270126000200:microsoft_file_management_followup' = any(harr)) as h_b200,
    ('20270126000300:microsoft_file_management_followup' = any(harr)) as h_b300,
    ('20270126000200:approval_decision_identity' = any(harr)) as h_c,
    exists (select 1 from unnest(harr) e where e like '20270126000200:%') as h_200,
    exists (select 1 from unnest(harr) e where e like '20270126000300:%') as h_300,
    exists (select 1 from unnest(harr) e where e like '20270126000100:%' and e <> '20270126000100:microsoft_file_management') as h_100_other
  from v1
), v2 as (
  select v.*, (h_b200 or h_b300) as h_b from v
), w as (
  select v2.*, case
      when hstate = 'missing' then 'cannot check (no history table); objects decide'
      when hstate = 'unreadable' then 'cannot check (history table not readable for this role); objects decide'
      when h_100_other then 'MISMATCH: a 20270126000100 history row has a name that is not row 89''s'
      when h_200 and not (h_b200 or h_c) then 'MISMATCH: a 20270126000200 history row has a name that is neither package'
      when h_300 and not h_b300 then 'MISMATCH: a 20270126000300 history row has a name that is not the Microsoft follow-up'
      when h_b and b_verdict <> 'complete' then 'MISMATCH: history says the Microsoft follow-up is installed, the objects say ' || b_verdict
      when h_c and c_verdict <> 'present' then 'MISMATCH: history says the approval package is installed, the objects say ' || c_verdict
      when b_verdict <> 'absent' and not h_b then 'NO HISTORY ROW for installed Microsoft follow-up objects (manual install, or the history row was removed)'
      when c_verdict <> 'absent' and h_b200 and not h_c then 'MISMATCH: history names the Microsoft follow-up under 20270126000200 but approval package objects are installed (manual install without its own history row)'
      when c_verdict <> 'absent' and not h_c then 'NO HISTORY ROW for installed approval package objects (manual install, or the history row was removed)'
      when (h_200 or h_300) and b_verdict = 'absent' and c_verdict = 'absent' then 'MISMATCH: a 20270126000200 or 20270126000300 history row exists but neither package''s objects are installed'
      else 'consistent' end as agree
  from v2
), dc as (
  -- THE ONE CLASSIFICATION. ACTION and RECONCILIATION below are two wordings of this code only.
  select w.*, case
      when usable_state in ('changed', 'unrecognised', 'missing') or (base_state = 'present' and usable_state <> 'post89') or (base_state = 'absent' and usable_state <> 'pre89') or n_unrec > 0 then 'STOP_DEFINITIONS'
      when base_state = 'incomplete' then 'STOP_BASE_INCOMPLETE'
      when b_verdict in ('partial', 'ambiguous') then 'STOP_B_PARTIAL_OR_AMBIGUOUS'
      when c_verdict = 'partial' then 'STOP_C_PARTIAL'
      when agree like 'MISMATCH%' then 'STOP_HISTORY_CONFLICT'
      when b_verdict = 'complete' and h_b300 then case when c_verdict = 'present' and hstate <> 'readable' then 'STOP_BOTH_INSTALLED' when h_b200 then 'COMPLETE_RECORDED_OLD200' else 'COMPLETE_RECORDED' end
      when b_verdict = 'complete' and c_verdict = 'present' then 'STOP_BOTH_INSTALLED'
      when b_verdict = 'complete' and h_b200 then 'STOP_B_COMPLETE_OLD200'
      when b_verdict = 'complete' and hstate <> 'readable' then 'STOP_B_COMPLETE_HISTORY_UNKNOWN'
      when b_verdict = 'complete' then 'STOP_B_COMPLETE_NO_HISTORY_ROW'
      else 'CLEAN' end as code
  from w
), d as (
  select dc.*, code like 'STOP%' as is_stop,
    case hstate when 'missing' then 'history table missing, so what was ever run is UNKNOWN' when 'unreadable' then 'history table exists but is not readable for this role, so what was ever run is UNKNOWN'
      else case when htxt = '' then 'history readable, no row for 20270126000100 / 200 / 300' else 'history readable: ' || htxt end end as hphrase,
    case when h_b200 then ' Session C''s version 20270126000200 is OCCUPIED in this history by the old follow-up record, so Session C''s migration cannot be recorded under it here; this pack does not tell anyone to renumber it (Session C''s session decides).' else '' end as c_occupied,
    ' Never edit, delete or add a history row.' as keep_rows
  from dc
)
select check_name, result from (
select 1 as ord, 'migration history table (supabase_migrations.schema_migrations) exists' as check_name, case (select hstate from d) when 'readable' then 'yes' when 'missing' then 'no (the table does not exist here: history is UNKNOWN and the objects below decide)' else 'exists but is NOT readable for this role (history is UNKNOWN and the objects below decide)' end as result
union all select 2, 'history rows for 20270126000100 / 20270126000200 / 20270126000300 (version:name)', case when (select hstate from d) <> 'readable' then 'n/a' when (select htxt from d) = '' then 'none of the three' else (select htxt from d) end
union all select 3, 'row 89 base (crm_cloud_file_record, file_cloud_audit, cloud_files_enabled, the cloud columns of proj_files and crm_files, and the proj_file_usable marker): ' || (select base_markers from d) || ' of 6 present', (select base_state from d) || case when (select base_state from d) = 'absent' then ' (row 89 not installed: the follow-up cannot be complete)' when (select base_state from d) = 'incomplete' then ' (some but not all row 89 objects: STOP, send to the reviewer)' else '' end
union all select 10 + row_number() over (order by sig), 'follow-up object ' || sig, state from cls
union all select 20, 'proj_file_usable is NOT relaxed (the follow-up must not change it)', case (select usable_state from d)
    when 'missing' then 'absent (row 59 not installed): STOP'
    when 'post89' then case when (select base_state from d) = 'present' then 'ok' else 'the row 89 body is present although the row 89 base is ' || (select base_state from d) end
    when 'pre89' then case when (select base_state from d) = 'absent' then 'recognised pre-row-89 body (no enginious.cloud_output marker yet; the marker arrives in row 89): expected before row 89 (not a finding)' else 'CHANGED: the row 89 base is ' || (select base_state from d) || ' but proj_file_usable still has the pre-row-89 body' end
    when 'changed' then 'CHANGED: the row 89 marker is there but the definition is not the recognised row 89 body (STOP)'
    else case when (select base_state from d) = 'absent' then 'UNEXPECTED: neither the recognised pre-row-89 body nor the row 89 body (STOP: report it)' else 'CHANGED: the row 89 base is ' || (select base_state from d) || ' but the definition is neither the recognised row 89 body nor the recognised pre-row-89 body (STOP)' end end
union all select 30, 'approval decision identity (Session C): approval_decide_internal exists', case when (select n_internal from c) = 1 then 'yes' when (select n_internal from c) = 0 then 'no' else 'MORE THAN ONE' end
union all select 31, 'approval decision identity (Session C): decide_leave_approval calls approval_decide_internal', case when (select decide_calls from c) then 'yes' else 'no' end
union all select 32, 'approval decision identity (Session C): recovery_route_request calls approval_decide_internal', case when (select route_calls from c) then 'yes' else 'no' end
union all select 40, 'history and objects agree for versions 20270126000200 / 20270126000300', (select agree from d)
union all select 41, 'both packages installed (one version cannot record both)', case when (select b_verdict from d) <> 'absent' and (select c_verdict from d) <> 'absent' then case when (select hstate from d) <> 'readable' then 'yes: both have objects; the history cannot be read, so the recorded versions of both are UNKNOWN' when (select h_b300 and h_c from d) then 'yes: both have objects; the history records both under different versions (20270126000200 approval package, 20270126000300 Microsoft follow-up)' else 'yes: both have objects; the history can show only one of them' end else 'no' end
union all select 90, 'VERDICT Microsoft follow-up (Session B, by objects)', (select b_verdict from d) || ' (' || (select n_exact from d) || ' of 7 objects at the follow-up definition, ' || (select n_old from d) || ' old body, ' || (select n_abs from d) || ' absent, ' || (select n_diff from d) || ' differing, ' || (select n_unrec from d) || ' unrecognised)'
union all select 91, 'VERDICT approval decision identity (Session C, by objects)', (select c_verdict from d)
union all select 92, 'VERDICT history for 20270126000200 / 20270126000300', case (select hstate from d) when 'missing' then 'unknown (no history table)' when 'unreadable' then 'unknown (history table not readable for this role)' else case when (select h_300 from d) then '20270126000300 PRESENT in history' when (select h_200 from d) then '20270126000200 present in history (' || (select htxt from d) || ')' else 'neither present' end end
union all select 93, 'VERDICT summary', 'B base ' || (select base_state from d) || ', follow-up ' || (select b_verdict from d) || ' (' || (select n_exact from d) || '/7), C ' || (select c_verdict from d)
    || '; ' || case (select hstate from d) when 'missing' then 'history unknown (no history table; the objects decide)' when 'unreadable' then 'history unknown (history table not readable; the objects decide)' else case when (select htxt from d) = '' then 'history: no row for 20270126000100 / 20270126000200 / 20270126000300' else 'history: ' || (select htxt from d) end end
union all select 94, 'VERSION EVIDENCE (evidence only; never a permission to install)', case when (select hstate from d) <> 'readable' then 'recorded versions UNKNOWN (' || (select hphrase from d) || '). Objects: follow-up ' || (select b_verdict from d) || ', approval package ' || (select c_verdict from d) || '. A version that cannot be read is neither taken nor free.'
    else '20270126000200: ' || case when (select h_b200 from d) then 'recorded for the OLD follow-up revision (OCCUPIED, Session C cannot be recorded under it here)' when (select h_c from d) then 'recorded for the approval package' when (select h_200 from d) then 'recorded under another name' else 'no row' end
       || '; 20270126000300: ' || case when (select h_b300 from d) then 'recorded for the Microsoft follow-up' when (select h_300 from d) then 'recorded under another name' else 'no row' end || '. A free version is not an approval to install.' end
union all select 97, 'CLASSIFICATION (the single source of ACTION and RECONCILIATION)', (select code from d)
union all select 98, 'RECONCILIATION', (select case code
    when 'STOP_DEFINITIONS' then 'REVIEWER: an existing definition is not one this pack recognises (an unrecognised earlier body, an edited or changed proj_file_usable, or an unexpected older function; see the follow-up object rows and proj_file_usable). Send this output to the owner''s reviewer; nothing may be installed or reapplied until the reviewer has identified it.' || keep_rows
    when 'STOP_BASE_INCOMPLETE' then 'REVIEWER: row 89 is only partly present (' || base_markers || ' of 6 of its objects). Send this output to the owner''s reviewer; a half-installed base is not a clean baseline and nothing is installed from this output.' || keep_rows
    when 'STOP_B_PARTIAL_OR_AMBIGUOUS' then 'REVIEWER: the Microsoft follow-up is ' || b_verdict || '. Send this output to the owner''s reviewer. Re-applying row 91 (20270126000300) is idempotent (create or replace) and would restore the intended definitions, but it would also overwrite a deliberate hand edit, so apply it only after the reviewer agrees; then run pack 41.' || keep_rows
    when 'STOP_C_PARTIAL' then 'REVIEWER: the approval package is partial; that is Session C''s package and row 91 does not change it. Send this output to the owner''s reviewer.' || keep_rows
    when 'STOP_HISTORY_CONFLICT' then 'REVIEWER: the history and the objects conflict (' || agree || '). Send this output to the owner''s reviewer. Preserve every history row; this pack does not tell anyone to renumber, edit or delete anything.' || c_occupied || keep_rows
    when 'STOP_BOTH_INSTALLED' then case when hstate <> 'readable' then 'REVIEWER: objects of both packages are installed and the history cannot be read, so the recorded versions of both are UNKNOWN (' || hphrase || '). Send this output to the owner''s reviewer; no renumbering is suggested.' || keep_rows
      else 'FORWARD: both packages are installed and their versions are different (approval package 20270126000200, Microsoft follow-up 20270126000300), so there is no version conflict. ' || case when h_c then 'The approval package''s history row stays as it is. ' else 'The approval package has no history row of its own (that is Session C''s decision, not row 91''s). ' end || 'Row 91 re-creates identical objects (no-op; a repeated row 91 may still tighten privileges) and may be applied once the reviewer agrees, which records it under 20270126000300.' || keep_rows end
    when 'STOP_B_COMPLETE_OLD200' then 'FORWARD: already applied under 20270126000200 (history row microsoft_file_management_followup). Row 91 re-creates identical objects (no-op for the function bodies; a repeated row 91 may still tighten privileges, for example remove default server-role grants) and may be applied once the reviewer agrees; leave the 20270126000200 history row as it is and note it in the install-order guide.' || c_occupied || keep_rows
    when 'STOP_B_COMPLETE_HISTORY_UNKNOWN' then 'FORWARD: the follow-up objects are complete (' || hphrase || '; the objects decide). Row 91 re-creates identical objects (no-op for the function bodies; a repeated row 91 may still tighten privileges) and may be applied once the reviewer agrees; it would be recorded under 20270126000300 and nothing is renamed. Recorded versions are unknown, so neither version is described as taken or free.' || keep_rows
    when 'STOP_B_COMPLETE_NO_HISTORY_ROW' then 'FORWARD: already applied with no history row (manual install). Row 91 re-creates identical objects (no-op for the function bodies; a repeated row 91 may still tighten privileges) and may be applied once the reviewer agrees; this pack only reports the missing history row and never inserts one.' || keep_rows
    when 'COMPLETE_RECORDED' then 'none needed: row 91 (20270126000300) is applied and recorded under its own version.' || case when c_verdict = 'present' and not h_c then ' The approval package has no history row of its own (Session C''s decision).' else '' end
    when 'COMPLETE_RECORDED_OLD200' then 'none needed for row 91 (20270126000300 is applied and recorded); the earlier 20270126000200 history row of the same follow-up is kept as history.' || c_occupied || keep_rows
    else case when base_present then 'none needed: install row 91 (20270126000300) after row 89 as a clean-baseline path; no history row needs any change. No current follow-up detected; ' || hphrase || ' (not historical clearance).'
         else 'none needed: install row 89, then (Session C''s row 90 only if that package is also being installed) row 91 (20270126000300) as a clean-baseline path; no history row needs any change. No current follow-up detected; ' || hphrase || ' (not historical clearance).' end
    end from d)
union all select 99, 'ACTION', (select case
    when is_stop then 'STOP. ' || case code
      when 'STOP_DEFINITIONS' then 'A definition is not one this pack recognises (an unrecognised earlier body, a changed proj_file_usable or an unexpected older function).'
      when 'STOP_BASE_INCOMPLETE' then 'Row 89 is only partly present.'
      when 'STOP_B_PARTIAL_OR_AMBIGUOUS' then 'The Microsoft follow-up is ' || b_verdict || '.'
      when 'STOP_C_PARTIAL' then 'The approval package is partly applied.'
      when 'STOP_HISTORY_CONFLICT' then 'A history row conflicts with the objects (' || agree || ').'
      when 'STOP_BOTH_INSTALLED' then 'Objects of both packages are installed.'
      else 'The Microsoft follow-up is already applied (complete) but its history row is not the expected one (' || hphrase || ').' end
      || ' Do NOT install, rename, reapply or edit anything. Send this whole output to the owner''s reviewer. The forward path, which never edits or deletes a history row, is in the RECONCILIATION row.'
    when code = 'COMPLETE_RECORDED' then 'No action. The Microsoft follow-up is installed and recorded as row 91 (20270126000300), the history agrees with the objects' || case when c_verdict = 'present' then ', and the approval package (row 90, 20270126000200) is present' else '' end || '. Run pack 41 for the full verification.'
    when code = 'COMPLETE_RECORDED_OLD200' then 'No action. The Microsoft follow-up is installed and recorded as row 91 (20270126000300). The old follow-up revision is also recorded under 20270126000200.' || c_occupied || ' Run pack 41 for the full verification.'
    else 'No current follow-up detected (' || hphrase || '); Session C ' || case c_verdict when 'present' then 'present' else 'absent' end || '; row 89 base ' || base_state || '. This is NOT historical clearance: it describes the database as it is now, not what was ever run, and a version being free or unreadable is not an approval. If the owner is installing, the order is ' || case when base_present then 'row 91 after row 89, as a CLEAN-BASELINE path' else 'row 89 then row 91, as a CLEAN-BASELINE path (a single all-or-nothing owner script is pack 51)' end || '; history stays unknown unless it is readable. Run pack 41 afterwards. There is no need to repeat this identical check.' end from d)
) q order by ord;
