-- READ-ONLY. Run BEFORE installing rows 132 to 134 (20270126004400, 20270126004500, 20270126004600). It creates, changes and deletes nothing. Returns ONE table (check | item | result | detail);
-- every row must say OK or INFO. FAIL means stop: do not install, and send the whole result.
-- It checks only that what these rows build on is there, and shows whether any of them is already installed (INFO, so a repeat run is understood).
with need(kind, name) as (values
  ('table','proj_files'), ('table','proj_projects'), ('table','proj_site_crew'), ('table','proj_plan_items'), ('table','proj_sales_links'), ('table','file_workspaces'),
  ('table','file_integration_settings'), ('table','file_pilot_participants'), ('table','profiles'), ('table','employees'),
  ('function','file_act_as'), ('function','file_integration_enabled'), ('function','file_scope_can'), ('function','proj_remove_file'), ('function','proj_can_manage'),
  ('function','proj_site_technician_eligible'), ('function','proj_lock_project'), ('function','cloud_file_row_guard'), ('function','proj_file_contributor_guard')),
have as (
  select n.kind, n.name, case n.kind when 'table' then exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = n.name and c.relkind = 'r')
                                      else exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = n.name) end as ok from need n),
later(name) as (values ('proj_file_events'), ('proj_file_assignees'), ('proj_site_file_grants'), ('proj_file_shares'), ('file_external_sharing_settings'), ('file_legacy_retention'))
select 'the base these rows need is installed' as check, h.kind || ' ' || h.name as item, case when h.ok then 'OK' else 'FAIL' end as result, '' as detail from have h
union all
select 'this row is already installed (information only)', l.name, 'INFO', case when to_regclass('public.' || l.name) is not null then 'present' else 'not yet installed' end from later l
union all
select 'the storage switch is readable and its value', 'file_storage_microsoft_only', case when to_regprocedure('public.file_storage_microsoft_only()') is null then 'FAIL' else 'INFO' end, 'row 102 must be installed; this file does not call it'
order by 1, 2;
