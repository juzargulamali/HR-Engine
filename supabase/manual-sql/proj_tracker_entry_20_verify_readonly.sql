-- READ ONLY. Run AFTER 20270120000400_proj_tracker_entry_languages_inputs_media.sql. Every row must say OK (rows marked INFO are numbers). Creates no row.
select n, item, result from (
  select 1 as n, 'the six new tables exist with row security on' as item,
         case when (select count(*) from pg_class c where c.relname in ('proj_trk_scope_links', 'proj_trk_line_ext', 'proj_trk_item_langs', 'proj_trk_inputs', 'proj_trk_input_events', 'proj_trk_file_links') and c.relrowsecurity) = 6 then 'OK' else 'FAIL' end as result
  union all select 2, 'three of them have exactly one policy (read for people who can read the project details); the file links, inputs and events tables have none, so they are readable only through proj_dp_os_extras',
         case when (select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid where c.relname in ('proj_trk_scope_links', 'proj_trk_line_ext', 'proj_trk_item_langs') and p.polcmd = 'r') = 3
                   and not exists (select 1 from pg_policy p join pg_class c on c.oid = p.polrelid where c.relname in ('proj_trk_file_links', 'proj_trk_inputs', 'proj_trk_input_events'))
                   and not exists (select 1 from pg_policy p join pg_class c on c.oid = p.polrelid where c.relname like 'proj_trk_%' and p.polcmd <> 'r') then 'OK' else 'FAIL' end
  union all select 3, 'signed-in users can only READ the three readable tables and nothing at all of the links, inputs and events tables; anon has nothing (hosted check: the test database grants every table, so this row is for the hosted run)',
         case when not exists (select 1 from information_schema.role_table_grants where table_name like 'proj_trk_%' and grantee in ('anon', 'public'))
                   and not exists (select 1 from information_schema.role_table_grants where table_name like 'proj_trk_%' and grantee = 'authenticated' and privilege_type in ('INSERT', 'UPDATE', 'DELETE'))
                   and not exists (select 1 from information_schema.role_table_grants where table_name in ('proj_trk_file_links', 'proj_trk_inputs', 'proj_trk_input_events') and grantee = 'authenticated') then 'OK' else 'FAIL - a write or links privilege is granted' end
  union all select 4, 'the screens'' functions exist and signed-in users can call them; anon and public cannot; the internal helpers are not callable',
         case when (select count(*) from (values ('public.proj_dp_confirm_scope_links(uuid, jsonb, integer)'), ('public.proj_dp_seed_scope(uuid)'), ('public.proj_dp_set_line_language(uuid, text, text)'), ('public.proj_dp_set_item_language(uuid, text, boolean)'),
              ('public.proj_dp_verify_line(uuid, boolean, text)'), ('public.proj_dp_save_input(uuid, uuid, jsonb, integer, text)'), ('public.proj_dp_receive_input(uuid, uuid, text, integer, text)'), ('public.proj_dp_decide_input(uuid, text, text, integer)'),
              ('public.proj_dp_add_input_feedback(uuid, text, uuid, text)'), ('public.proj_dp_remove_input(uuid)'), ('public.proj_dp_link_file(uuid, text, uuid, uuid, text)'), ('public.proj_dp_unlink_file(uuid)'), ('public.proj_dp_os_extras(uuid)')) f(sig)
              where to_regprocedure(f.sig) is not null and has_function_privilege('authenticated', f.sig, 'execute') and not has_function_privilege('anon', f.sig, 'execute')) = 13
              and not has_function_privilege('authenticated', 'public.proj_dp_can_edit_any(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.proj_dp_line_editable(uuid)', 'execute') then 'OK' else 'FAIL - missing or privileges differ' end
  union all select 5, 'accepted-scope seeding now skips a technology the Project Manager grouped',
         case when (select prosrc from pg_proc where oid = to_regprocedure('public.proj_dp_seed_scope(uuid)')) like '%proj_trk_scope_links%' then 'OK' else 'FAIL - old function body' end
  union all select 6, 'a file link may only point at a file the same person can open in the same project (the link function calls proj_file_usable)',
         case when (select prosrc from pg_proc where oid = to_regprocedure('public.proj_dp_link_file(uuid, text, uuid, uuid, text)')) like '%proj_file_usable%' then 'OK' else 'FAIL' end
  union all select 7, 'the listing hides files the reader may not open (the read function filters on proj_file_usable)',
         case when (select prosrc from pg_proc where oid = to_regprocedure('public.proj_dp_os_extras(uuid)')) like '%proj_file_usable%' then 'OK' else 'FAIL' end
  union all select 8, 'no link points at a file of another project',
         case when not exists (select 1 from proj_trk_file_links k join proj_files f on f.id = k.file_id where f.project_id <> k.project_id) then 'OK' else 'FAIL' end
  union all select 9, 'no input has a received file of another project, and every received input has a received time',
         case when not exists (select 1 from proj_trk_inputs i join proj_files f on f.id = i.received_file_id where f.project_id <> i.project_id) and not exists (select 1 from proj_trk_inputs where (received_version = 0) <> (received_at is null)) then 'OK' else 'FAIL' end
  union all select 10, 'no stored URL anywhere: the links and inputs tables hold ids only (no column named url, signed_url or token)',
         case when not exists (select 1 from information_schema.columns where table_name like 'proj_trk_%' and (column_name ~ 'url' or column_name ~ 'token')) then 'OK' else 'FAIL' end
  union all select 11, 'scope links point at activations of their own project',
         case when not exists (select 1 from proj_trk_scope_links l join proj_dp_items i on i.id = l.item_id where i.project_id <> l.project_id) then 'OK' else 'FAIL' end
  union all select 12, 'INFO: grouped technologies / language tags / inputs / file links',
         (select (select count(*) from proj_trk_scope_links) || ' / ' || (select count(*) from proj_trk_line_ext) || ' / ' || (select count(*) from proj_trk_inputs) || ' / ' || (select count(*) from proj_trk_file_links))
) x order by n;
