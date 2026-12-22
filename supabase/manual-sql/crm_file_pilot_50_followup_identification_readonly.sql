-- READ-ONLY. Identifies which Microsoft file-management follow-up package (if any) is installed, by its ACTUAL OBJECTS AND DEFINITIONS and not by a version number. Changes nothing (the whole file runs in a READ ONLY
-- transaction; any write would be refused by the database). Output is yes/no, counts and object states only (no names, e-mails or identifiers of people or files).
-- WHY: two different migrations have been written with the same version 20270126000200: the Microsoft follow-up of Session B (20270126000200_microsoft_file_management_followup.sql, draft PR #144) and the approval
-- decision identity migration of Session C (20270126000200_approval_decision_identity.sql, draft PR #145). A migration-history row with that version does NOT prove which of the two is installed (and a manual
-- install leaves no history row at all), so this pack reads the objects themselves. It is independent of both packages and of every other pack; run it on the hosted database ONLY when the owner asks for it.
-- Run it ANYTIME (before row 89, after row 89, after the follow-up). It does not need row 89, the follow-up or the approval package. Pack 41 stays the pack that verifies a complete installation.
--
-- HOW TO READ IT. Every function of the follow-up is classified: absent / old body (the row 59, 85 or 89 definition) / follow-up body (the marker text is there, the definition is identical to the migration file, the privileges are
-- the intended ones) / differing (the marker is there but the definition or the privileges differ: edited, partly applied or another version) . The 'VERDICT' rows at the end summarise: Microsoft follow-up complete / partial /
-- absent / ambiguous, and the approval decision identity package (Session C) present / partial / absent. The last row ('ACTION') says what to do.
-- IF THE FOLLOW-UP IS COMPLETE, PARTIAL OR AMBIGUOUS, OR A HISTORY ROW CONFLICTS WITH THE OBJECTS: STOP. DO NOT RENAME, REAPPLY OR EDIT ANYTHING. SEND THIS OUTPUT TO THE OWNER'S REVIEWER (never rewrite applied history).
-- Privileges are compared for the app roles only (anon must not run any of them; authenticated runs exactly the answer functions); the server role is not compared because a hosted project may grant it by default.
-- The follow-up body fingerprints below were taken from the migration file in this branch (md5 of the definition with white space collapsed). A 'differing' state with the marker present means the installed definition
-- is not the one in this branch: report it, do not guess.
begin read only;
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
  select case when to_regclass('supabase_migrations.schema_migrations') is null then null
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
    to_regprocedure('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)') is not null as r89_fn,
    to_regclass('public.crm_file_cloud_claims') is not null as pilot_tables,
    (select txt from hist) as htxt,
    (select txt from hist) is not null as htable,
    (select (n_internal = 1)::int + decide_calls::int + route_calls::int from c) as c_parts
), v as (
  select s.*,
    case when n_exact = 7 and n_diff = 0 then 'complete'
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
)
select check_name, result from (
select 1 as ord, 'migration history table (supabase_migrations.schema_migrations) exists' as check_name, case when (select htable from v) then 'yes' else 'no (history cannot be checked; the objects below decide)' end as result
union all select 2, 'history rows for 20270126000100 / 20270126000200 / 20270126000300 (version:name)', case when not (select htable from v) then 'n/a' when (select htxt from v) = '' then 'none of the three' else (select htxt from v) end
union all select 3, 'row 89 base present (crm_cloud_file_record and the pilot tables exist)', case when (select r89_fn and pilot_tables from v) then 'yes' else 'no (row 89 not installed: the follow-up cannot be complete)' end
union all select 10 + row_number() over (order by sig), 'follow-up object ' || sig, state from cls
union all select 20, 'proj_file_usable is NOT relaxed (the follow-up must not change it)', case when not (select usable_exists from v) then 'absent (row 59 not installed)' when (select usable_ok from v) then 'ok' else 'CHANGED' end
union all select 30, 'approval decision identity (Session C): approval_decide_internal exists', case when (select n_internal from c) = 1 then 'yes' when (select n_internal from c) = 0 then 'no' else 'MORE THAN ONE' end
union all select 31, 'approval decision identity (Session C): decide_leave_approval calls approval_decide_internal', case when (select decide_calls from c) then 'yes' else 'no' end
union all select 32, 'approval decision identity (Session C): recovery_route_request calls approval_decide_internal', case when (select route_calls from c) then 'yes' else 'no' end
union all select 40, 'history and objects agree for versions 20270126000200 / 20270126000300', case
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
    else 'consistent' end
union all select 41, 'both packages installed (one version cannot record both)', case when (select b_verdict from v) <> 'absent' and (select c_verdict from v) <> 'absent' then 'yes: both have objects; the history can show only one of them' else 'no' end
union all select 90, 'VERDICT Microsoft follow-up (Session B, by objects)', (select b_verdict from v) || ' (' || (select n_exact from v) || ' of 7 objects at the follow-up definition, ' || (select n_old from v) || ' old body, ' || (select n_abs from v) || ' absent, ' || (select n_diff from v) || ' differing)'
union all select 91, 'VERDICT approval decision identity (Session C, by objects)', (select c_verdict from v)
union all select 92, 'VERDICT history for 20270126000200 / 20270126000300', case when not (select htable from v) then 'unknown (no history table)' when (select h_300 from v) then '20270126000300 PRESENT in history' when (select h_200 from v) then '20270126000200 present in history (' || (select htxt from v) || ')' else 'neither present' end
union all select 99, 'ACTION', case
    when (select b_verdict from v) <> 'absent' or (select c_verdict from v) = 'partial' or (select h_300 from v)
      or coalesce((select htable and (h_200 or h_300) and not (h_b and b_verdict = 'complete') and not (h_c and c_verdict = 'present') from v), false)
      or ((select b_verdict from v) <> 'absent' and (select c_verdict from v) <> 'absent')
      then 'STOP. The Microsoft follow-up is applied, partly applied or ambiguous (or a history row conflicts). Do NOT rename, reapply or edit anything. Send this whole output to the owner''s reviewer.'
    when (select c_verdict from v) = 'present' then 'No Microsoft follow-up object found. The approval package is present: a different follow-up version number would be needed for the Microsoft follow-up (owner decision; nothing is changed by this pack).'
    else 'No Microsoft follow-up object found and no conflicting history row. Nothing is applied under either package for this version. Renaming is not blocked by this pack (the owner still confirms the follow-up was never applied anywhere).' end
) q order by ord;
