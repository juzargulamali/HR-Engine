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
-- BEFORE ROW 89, proj_file_usable still has its row 59 definition: that difference is EXPECTED (row 89 itself changes it) and is labelled so; it is not a finding and does not move the verdict.
-- IF THE FOLLOW-UP IS COMPLETE, PARTIAL OR AMBIGUOUS, OR A HISTORY ROW CONFLICTS WITH THE OBJECTS: STOP. DO NOT RENAME, REAPPLY OR EDIT ANYTHING. SEND THIS OUTPUT TO THE OWNER'S REVIEWER (never rewrite applied history).
-- Privileges are compared for the app roles only (anon must not run any of them; authenticated runs exactly the answer functions); the server role is not compared because a hosted project may grant it by default.
-- The follow-up body fingerprints below were taken from the migration file in this branch (md5 of the definition with white space collapsed). A 'differing' state with the marker present means the installed definition
-- is not the one in this branch: report it, do not guess.
set transaction read only;
with obj as (
  select * from (values
    ('public.crm_file_cloud_states(uuid)',                                                              'v_cloud',                  '3dd291a723a951752baeb85aeab35225', true),
    ('public.crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)',                          'p_replace',                'b9aa1de8072974b0d5e0870616fcc19b', false),
    ('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)',          'crm_cloud_observe',        'e1b21bd84c24e3937bae2fab4f892f8f', false),
    ('public.proj_file_plan_usable(uuid,uuid)',                                                         'submission_export',        '426d5afaa888d93abddfd1f02cc62000', true),
    ('public.proj_plan_file_choices(uuid)',                                                             'proj_file_plan_usable',    'cef2c8fc022a946d2b82b83fceaf0403', true),
    ('public.proj_dp_link_file(uuid,text,uuid,uuid,text)',                                              'proj_file_plan_usable',    'eb176d1afb8cf2abe094d64ceff73a55', true),
    ('public.proj_dp_os_extras(uuid)',                                                                  'proj_file_plan_usable',    '21ed26c234a8349f9c409065c5c89d38', true)
  ) as t(sig, marker, fp, app_can_run)
), cls as (
  select o.sig, o.marker,
    case when to_regprocedure(o.sig) is null then 'absent'
         when not (select p.prosrc ~ o.marker from pg_proc p where p.oid = to_regprocedure(o.sig)) then 'old body'
         when (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(o.sig)) is distinct from o.fp then 'differing (marker present, definition not identical to this branch)'
         when has_function_privilege('anon', o.sig, 'execute') or has_function_privilege('authenticated', o.sig, 'execute') is distinct from o.app_can_run
           then 'differing (follow-up body, privileges differ)'
         else 'follow-up body' end as state
  from obj o
), hist as (
  select case when not exists (select 1 from pg_namespace where nspname = 'supabase_migrations') then null
              when not has_schema_privilege('supabase_migrations', 'usage') then null
              when to_regclass('supabase_migrations.schema_migrations') is null then null
              when not has_table_privilege('supabase_migrations.schema_migrations', 'select') then null
              else coalesce((xpath('//r/text()', query_to_xml(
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
    coalesce((select p.prosrc ~ 'enginious.cloud_output' from pg_proc p where p.oid = to_regprocedure('public.proj_file_usable(uuid,uuid)')), false) as usable_ok,
    to_regprocedure('public.proj_file_usable(uuid,uuid)') is not null as usable_exists,
    coalesce((select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) = 'cbfcc1cbc19bef407f1930e3b7dfc65b' from pg_proc p where p.oid = to_regprocedure('public.proj_file_usable(uuid,uuid)')), false) as usable_pre89,
    to_regprocedure('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)') is not null as r89_fn,
    to_regclass('public.crm_file_cloud_claims') is not null as pilot_tables,
    (select txt from hist) as htxt,
    (select txt from hist) is not null as htable,
    (select (n_internal = 1)::int + decide_calls::int + route_calls::int from c) as c_parts
), v as (
  select s.*,
    (r89_fn and pilot_tables) as base_present,
    case when not (r89_fn and pilot_tables) and (n_exact + n_diff) > 0 then 'ambiguous'
         when n_exact = 7 and n_diff = 0 then 'complete'
         when n_diff > 0 then 'ambiguous'
         when n_exact > 0 then 'partial'
         else 'absent' end as b_verdict,
    case when c_parts = 3 then 'present' when c_parts = 0 then 'absent' else 'partial' end as c_verdict,
    coalesce(htxt ~ '20270126000[23]00:microsoft_file_management_followup', false) as h_b,
    coalesce(htxt ~ '20270126000200:microsoft_file_management_followup', false) as h_b200,
    coalesce(htxt ~ '20270126000300:microsoft_file_management_followup', false) as h_b300,
    coalesce(htxt ~ '20270126000200:approval_decision_identity', false) as h_c,
    coalesce(htxt ~ '20270126000200:', false) as h_200,
    coalesce(htxt ~ '20270126000300:', false) as h_300
  from s
), w as (
  select case
      when not (select htable from v) then 'cannot check (no history table); objects decide'
      when (select h_200 from v) and not (select h_b200 or h_c from v) then 'MISMATCH: a 20270126000200 history row has a name that is neither package'
      when (select h_300 from v) and not (select h_b300 from v) then 'MISMATCH: a 20270126000300 history row has a name that is not the Microsoft follow-up'
      when (select h_b from v) and (select b_verdict from v) <> 'complete' then 'MISMATCH: history says the Microsoft follow-up is installed, the objects say ' || (select b_verdict from v)
      when (select h_c from v) and (select b_verdict from v) <> 'absent' and not (select h_b from v) then 'MISMATCH: history names the approval package but Microsoft follow-up objects are installed (manual install without its own history row, or another route)'
      when (select h_c from v) and (select c_verdict from v) <> 'present' then 'MISMATCH: history says the approval package is installed, the objects say ' || (select c_verdict from v)
      when (select b_verdict from v) <> 'absent' and not (select h_b from v) then 'NO HISTORY ROW for installed Microsoft follow-up objects (manual install, or the history row was removed)'
      when (select c_verdict from v) <> 'absent' and (select h_b200 from v) and not (select h_c from v) then 'MISMATCH: history names the Microsoft follow-up under 20270126000200 but approval package objects are installed (manual install without its own history row)'
      when (select c_verdict from v) <> 'absent' and not (select h_c from v) then 'NO HISTORY ROW for installed approval package objects (manual install, or the history row was removed)'
      when (select h_200 or h_300 from v) and (select b_verdict from v) = 'absent' and (select c_verdict from v) = 'absent' then 'MISMATCH: a 20270126000200 or 20270126000300 history row exists but neither package''s objects are installed'
      else 'consistent' end as agree
)
select check_name, result from (
select 1 as ord, 'migration history table (supabase_migrations.schema_migrations) exists' as check_name, case when (select htable from v) then 'yes' else 'no (history cannot be checked: the table is missing or not readable for this role; history is UNKNOWN and the objects below decide)' end as result
union all select 2, 'history rows for 20270126000100 / 20270126000200 / 20270126000300 (version:name)', case when not (select htable from v) then 'n/a' when (select htxt from v) = '' then 'none of the three' else (select htxt from v) end
union all select 3, 'row 89 base present (crm_cloud_file_record and the pilot tables exist)', case when (select r89_fn and pilot_tables from v) then 'yes' else 'no (row 89 not installed: the follow-up cannot be complete)' end
union all select 10 + row_number() over (order by sig), 'follow-up object ' || sig, state from cls
union all select 20, 'proj_file_usable is NOT relaxed (the follow-up must not change it)', case when not (select usable_exists from v) then 'absent (row 59 not installed)' when (select usable_ok from v) then 'ok' when not (select base_present from v) and (select usable_pre89 from v) then 'recognised pre-row-89 body (no enginious.cloud_output marker yet; the marker arrives in row 89): expected before row 89 (not a finding)' when not (select base_present from v) then 'UNEXPECTED: neither the recognised pre-row-89 body nor the row 89 body (report it; it does not change the verdict by itself)' else 'CHANGED' end
union all select 30, 'approval decision identity (Session C): approval_decide_internal exists', case when (select n_internal from c) = 1 then 'yes' when (select n_internal from c) = 0 then 'no' else 'MORE THAN ONE' end
union all select 31, 'approval decision identity (Session C): decide_leave_approval calls approval_decide_internal', case when (select decide_calls from c) then 'yes' else 'no' end
union all select 32, 'approval decision identity (Session C): recovery_route_request calls approval_decide_internal', case when (select route_calls from c) then 'yes' else 'no' end
union all select 40, 'history and objects agree for versions 20270126000200 / 20270126000300', (select agree from w)
union all select 41, 'both packages installed (one version cannot record both)', case when (select b_verdict from v) <> 'absent' and (select c_verdict from v) <> 'absent' then case when (select h_b300 and h_c from v) then 'yes: both have objects; the history records both under different versions (20270126000200 approval package, 20270126000300 Microsoft follow-up)' else 'yes: both have objects; the history can show only one of them' end else 'no' end
union all select 90, 'VERDICT Microsoft follow-up (Session B, by objects)', (select b_verdict from v) || ' (' || (select n_exact from v) || ' of 7 objects at the follow-up definition, ' || (select n_old from v) || ' old body, ' || (select n_abs from v) || ' absent, ' || (select n_diff from v) || ' differing)'
union all select 91, 'VERDICT approval decision identity (Session C, by objects)', (select c_verdict from v)
union all select 92, 'VERDICT history for 20270126000200 / 20270126000300', case when not (select htable from v) then 'unknown (no history table)' when (select h_300 from v) then '20270126000300 PRESENT in history' when (select h_200 from v) then '20270126000200 present in history (' || (select htxt from v) || ')' else 'neither present' end
union all select 93, 'VERDICT summary', 'B base ' || case when (select base_present from v) then 'present' else 'absent' end || ', follow-up ' || (select b_verdict from v) || ' (' || (select n_exact from v) || '/7), C ' || (select c_verdict from v)
    || '; ' || case when not (select htable from v) then 'history unknown (no readable history table; the objects decide)' when (select htxt from v) = '' then 'history: no row for 20270126000100 / 20270126000200 / 20270126000300' else 'history: ' || (select htxt from v) end
union all select 98, 'RECONCILIATION', case
    when ((select b_verdict from v) = 'complete' and (select h_b300 from v) and (select agree from w) = 'consistent') then 'none needed: row 91 (20270126000300) is applied and recorded under its own version' || case when (select h_b200 from v) then '; the earlier 20270126000200 history row of the same follow-up is kept as history (never edit or delete a history row)' else '' end || '.'
    when (select b_verdict from v) = 'complete' and (select c_verdict from v) = 'present' and not (select h_b200 from v) then 'FORWARD: both packages are installed and their versions are different (approval package 20270126000200, Microsoft follow-up 20270126000300), so there is no version conflict. ' || case when (select h_c from v) then 'The approval package''s history row stays as it is. ' else 'The approval package has no history row of its own (that is Session C''s decision, not row 91''s). ' end || 'Row 91 re-creates identical objects (no-op) and may be installed once the reviewer agrees, which records it under 20270126000300; never edit or delete a history row.'
    when (select b_verdict from v) <> 'absent' and (select c_verdict from v) <> 'absent' then 'OWNER DECISION: both packages are installed, and the single version 20270126000200 cannot hold both history rows. Do not rename, edit or delete anything. Session C''s session decides whether its migration takes another version (Session C is not an installation prerequisite for the Microsoft follow-up); the owner records the situation in the ledger; never edit or delete a history row.'
    when (select b_verdict from v) in ('partial', 'ambiguous') then 'REVIEWER: the Microsoft follow-up is ' || (select b_verdict from v) || '. Send this output to the owner''s reviewer. Re-applying row 91 (20270126000300) is idempotent (create or replace) and would restore the intended definitions, but it would also overwrite a deliberate hand edit, so apply it only after the reviewer agrees; then run pack 41. Never edit or delete a history row.'
    when (select b_verdict from v) = 'complete' and (select c_verdict from v) = 'absent' and not (select htable from v) then 'FORWARD: already applied (history unknown: no readable history table; the objects decide). Row 91 re-creates identical objects (no-op) and may be installed once the reviewer agrees; row 91 would be recorded under 20270126000300 and nothing is renamed; never edit or delete a history row.'
    when (select b_verdict from v) = 'complete' and (select c_verdict from v) = 'absent' and (select h_b200 from v) then 'FORWARD: already applied under 20270126000200 (history row microsoft_file_management_followup). Row 91 re-creates identical objects (no-op) and may be installed once the reviewer agrees; leave the 20270126000200 history row as it is and note it in the install-order guide; never edit or delete a history row.'
    when (select b_verdict from v) = 'complete' and (select c_verdict from v) = 'absent' and not (select h_200 or h_300 from v) then 'FORWARD: already applied with no history row (manual install). Row 91 re-creates identical objects (no-op) and may be installed once the reviewer agrees; this pack only reports the missing history row and never inserts one; never edit or delete a history row.'
    when (select b_verdict from v) = 'complete' then 'REVIEWER: the Microsoft follow-up is complete but a history row does not agree with the objects (see the history and objects row). Send this output to the owner''s reviewer; never edit or delete a history row.'
    when (select c_verdict from v) = 'partial' then 'REVIEWER: the approval package is partial; that is Session C''s package and row 91 does not change it. Send this output to the owner''s reviewer; never edit or delete a history row.'
    when (select h_200 or h_300 from v) and not (select h_c and c_verdict = 'present' from v) then 'REVIEWER: a 20270126000200 or 20270126000300 history row exists but its objects are not installed. Send this output to the owner''s reviewer; never edit or delete a history row.'
    when (select base_present from v) then 'none needed: install row 91 (20270126000300) after row 89; no history row needs any change.'
    else 'none needed: install row 89, then (Session C''s row 90 only if that package is also being installed) row 91 (20270126000300); no history row needs any change.' end
union all select 99, 'ACTION', case
    when ((select b_verdict from v) = 'complete' and (select h_b300 from v) and (select agree from w) = 'consistent') then 'No action. The Microsoft follow-up is installed and recorded as row 91 (20270126000300), the history agrees with the objects' || case when (select c_verdict from v) = 'present' then ', and the approval package (row 90, 20270126000200) is recorded under its own version' else '' end || '. Run pack 41 for the full verification.'
    when (select b_verdict from v) <> 'absent' or (select c_verdict from v) = 'partial' or (select h_300 from v)
      or coalesce((select htable and (h_200 or h_300) and not (h_b and b_verdict = 'complete') and not (h_c and c_verdict = 'present') from v), false)
      or ((select b_verdict from v) <> 'absent' and (select c_verdict from v) <> 'absent')
      then 'STOP. The Microsoft follow-up is applied, partly applied or ambiguous (or a history row conflicts). Do NOT rename, reapply or edit anything. Send this whole output to the owner''s reviewer. The forward path, which never edits or deletes a history row, is in the RECONCILIATION row.'
    when (select c_verdict from v) = 'present' then 'No Microsoft follow-up object found. The approval package is present (row 90, 20270126000200): there is no version conflict with the follow-up as row 91 (20270126000300). It is safe to install ' || case when (select base_present from v) then 'row 91' else 'row 89 then row 91 in order' end || '; no rename conflict.'
    when (select base_present from v) then 'No Microsoft follow-up object found and no conflicting history row; Session C absent. Row 89 is installed: it is safe to install row 91 (20270126000300); no rename conflict. Run pack 41 afterwards.'
    else 'No Microsoft follow-up object found and no conflicting history row; Session C absent; row 89 base absent. It is safe to install row 89 then row 91 in order; no rename conflict. (A history table that cannot be read leaves the history UNKNOWN; the objects decide.)' end
) q order by ord;
