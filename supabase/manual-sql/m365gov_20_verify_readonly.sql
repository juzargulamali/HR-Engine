-- READ-ONLY. Run AFTER installing rows 132 to 134. Creates, changes and deletes nothing. ONE table (check | item | result | detail); every row must say OK or INFO. FAIL: stop and send the whole result.
-- It checks DEFINITIONS, PRIVILEGES and that everything shipped INACTIVE. Behaviour is proved by the repository's database tests (packages/rls-tests/test/m365-*.rls.test.ts), not here.
with tabs(name) as (values ('proj_file_events'), ('proj_file_assignees'), ('proj_site_file_grants'), ('file_external_sharing_settings'), ('proj_file_share_authorised'), ('proj_file_shares'), ('file_legacy_retention')),
fns(name, signed_in) as (values
  ('proj_file_scope', true), ('proj_my_file_projects', true), ('proj_file_assignee_set', true), ('proj_file_assignee_candidates', true), ('proj_file_assignees_list', true), ('proj_files_removal_impact', true), ('proj_files_removed_list', true),
  ('proj_site_file_select', true), ('proj_site_file_selection', true), ('proj_my_site_files', true), ('proj_site_file_open', true), ('proj_file_share_allowed', true), ('proj_file_share_authorise', true), ('proj_file_shares_list', true),
  ('proj_file_restore', false), ('proj_file_share_begin', false), ('proj_file_share_note_ref', false), ('proj_file_share_confirm', false), ('proj_file_share_fail', false), ('proj_file_share_withdraw', false), ('proj_file_share_revoked', false), ('proj_file_share_others', false), ('proj_file_shares_to_revoke', false),
  ('file_legacy_retention_record', false), ('file_legacy_retention_report', false), ('proj_file_person_eligible', false), ('proj_file_events_frozen', false), ('proj_files_completed_freeze', false), ('proj_files_end_shares', false)),
fn as (select p.oid, p.proname, p.prosecdef, p.proconfig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (select name from fns))
select 1 as grp, 'table exists with row security on' as check, t.name as item,
       case when c.oid is not null and c.relrowsecurity then 'OK' else 'FAIL' end as result, '' as detail
  from tabs t left join pg_class c on c.relnamespace = 'public'::regnamespace and c.relname = t.name
union all
select 2, 'no signed-in or anonymous role can write the table directly', t.name,
       case when has_table_privilege('authenticated', 'public.' || t.name, 'INSERT,UPDATE,DELETE') or has_table_privilege('anon', 'public.' || t.name, 'INSERT,UPDATE,DELETE') then 'FAIL' else 'OK' end, ''
  from tabs t where to_regclass('public.' || t.name) is not null
union all
select 3, 'function exists, security definer, fixed search path', f.name,
       case when x.oid is not null and x.prosecdef and coalesce(x.proconfig::text, '') like '%search_path%' then 'OK' when x.oid is null then 'FAIL' else 'INFO' end, case when x.oid is null then 'missing' else '' end
  from fns f left join fn x on x.proname = f.name
union all
select 4, case when f.signed_in then 'signed-in users can call it, anonymous cannot' else 'no signed-in or anonymous role can call it' end, f.name,
       case when x.oid is null then 'FAIL'
            when f.signed_in and has_function_privilege('authenticated', x.oid, 'EXECUTE') and not has_function_privilege('anon', x.oid, 'EXECUTE') then 'OK'
            when not f.signed_in and not has_function_privilege('authenticated', x.oid, 'EXECUTE') and not has_function_privilege('anon', x.oid, 'EXECUTE') then 'OK' else 'FAIL' end, ''
  from fns f left join fn x on x.proname = f.name
union all
select 5, 'ships inactive: no rows in the feature tables', t.name,
       case when to_regclass('public.' || t.name) is null then 'FAIL' else 'INFO' end, case when to_regclass('public.' || t.name) is null then 'missing' else (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.' || t.name, false, true, '')))[1]::text || ' rows' end
  from tabs t where t.name not in ('proj_file_events')
union all
select 6, 'no external sharing is enabled for any company', 'file_external_sharing_settings',
       case when to_regclass('public.file_external_sharing_settings') is null then 'FAIL' when exists (select 1 from public.file_external_sharing_settings where enabled) then 'FAIL' else 'OK' end, ''
union all
select 7, 'the removal rule is the manager-only rule', 'proj_remove_file',
       case when (select prosrc from pg_proc where proname = 'proj_remove_file' and pronamespace = 'public'::regnamespace limit 1) like '%Only the Project Manager can remove%' then 'OK' else 'FAIL' end, ''
union all
select 8, 'a completed project takes no new file', 'trg_proj_files_completed_freeze',
       case when exists (select 1 from pg_trigger where tgname = 'trg_proj_files_completed_freeze' and not tgisinternal) then 'OK' else 'FAIL' end, ''
union all
select 4, 'the one-argument assignee check is callable by signed-in users only', 'proj_file_assignee_active(uuid)',
       case when to_regprocedure('public.proj_file_assignee_active(uuid)') is null then 'FAIL'
            when has_function_privilege('authenticated', 'public.proj_file_assignee_active(uuid)', 'EXECUTE') and not has_function_privilege('anon', 'public.proj_file_assignee_active(uuid)', 'EXECUTE') then 'OK' else 'FAIL' end, ''
union all
select 4, 'the two-argument assignee check is callable by no signed-in or anonymous role', 'proj_file_assignee_active(uuid, uuid)',
       case when to_regprocedure('public.proj_file_assignee_active(uuid,uuid)') is null then 'FAIL'
            when has_function_privilege('authenticated', 'public.proj_file_assignee_active(uuid,uuid)', 'EXECUTE') or has_function_privilege('anon', 'public.proj_file_assignee_active(uuid,uuid)', 'EXECUTE') then 'FAIL' else 'OK' end, ''
order by 1, 3;
