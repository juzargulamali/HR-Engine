-- READ-ONLY verification for 20270122000800 (letters_storage_active_session). Changes nothing. Every `check` row must say OK. `information` rows are for reading.
-- Checks only the scope and effect of letters_active_session. Another restrictive policy on storage.objects (for example private_documents_active_session, row 68) may coexist.
select 1 as row_no, 'check' as kind, 'row security is enabled on storage.objects' as check_name,
       case when (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass) then 'OK' else 'NOT OK' end as result
union all select 2, 'check', 'the letters bucket exists and is PRIVATE (never changed by this pack)',
       case when exists (select 1 from storage.buckets where id = 'letters' and not public) then 'OK'
            when exists (select 1 from storage.buckets where id = 'letters') then 'NOT OK: the letters bucket is PUBLIC (change it deliberately, not by this pack)'
            else 'NOT OK: the letters bucket does not exist' end
union all select 3, 'check', 'letters_active_session is exactly one RESTRICTIVE policy, for ALL commands, for role public, on storage.objects',
       case when (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'letters_active_session' and permissive = 'RESTRICTIVE' and cmd = 'ALL' and roles = '{public}') = 1 then 'OK' else 'NOT OK' end
union all select 4, 'check', 'its USING condition applies pay_session_active() to bucket_id = letters and passes every other bucket through (ELSE true)',
       case when exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'letters_active_session'
                         and qual ilike '%bucket_id = ''letters''%' and qual ilike '%pay_session_active()%' and qual ilike '%else true%') then 'OK' else 'NOT OK' end
union all select 5, 'check', 'its WITH CHECK condition says the same (stores and changes are also guarded)',
       case when exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'letters_active_session'
                         and with_check ilike '%bucket_id = ''letters''%' and with_check ilike '%pay_session_active()%' and with_check ilike '%else true%') then 'OK' else 'NOT OK' end
union all select 6, 'check', 'the four permissive letters policies are all still present (nothing dropped or edited)',
       case when (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and permissive = 'PERMISSIVE' and policyname in ('letters_delete','letters_select','letters_select_ceo','letters_write')) = 4 then 'OK' else 'NOT OK' end
union all select 7, 'check', 'the existing helper pay_session_active() is installed',
       case when to_regprocedure('public.pay_session_active()') is not null then 'OK' else 'NOT OK' end
union all select 8, 'information', 'other restrictive policies on storage.objects (allowed to coexist; names only)',
       coalesce((select string_agg(policyname, ', ' order by policyname) from pg_policies where schemaname = 'storage' and tablename = 'objects' and permissive = 'RESTRICTIVE' and policyname <> 'letters_active_session'), 'none')
union all select 9, 'information', 'letter files and letter rows (must equal the preflight counts: nothing is changed)',
       (select count(*) from storage.objects where bucket_id = 'letters')::text || ' files / ' || (select count(*) from public.generated_letters)::text || ' rows'
order by 1;
