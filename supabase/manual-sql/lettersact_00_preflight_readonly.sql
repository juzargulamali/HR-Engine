-- READ-ONLY preflight for 20270122000800 (letters_storage_active_session). Changes nothing. Run before the migration.
-- Expect: row 1 OK (pay_session_active exists: install 20270120000100 first), row 2 = 4 permissive letters policies (letters_delete, letters_select, letters_select_ceo,
-- letters_write), row 3 = 0 before (1 = already installed, re-applying is safe), rows 4 to 5 are information.
select 1 as row_no, 'pay_session_active() exists (20270120000100)' as check_name,
       case when to_regprocedure('public.pay_session_active()') is not null then 'OK' else 'MISSING: install 20270120000100 first' end as result
union all select 2, 'permissive letters policies on storage.objects (expect 4)',
       count(*)::text from pg_policies where schemaname='storage' and tablename='objects' and permissive='PERMISSIVE' and policyname in ('letters_delete','letters_select','letters_select_ceo','letters_write')
union all select 3, 'letters_active_session already installed (0 = not yet)', count(*)::text from pg_policies where schemaname='storage' and tablename='objects' and policyname='letters_active_session'
union all select 4, 'letter files stored (information)', count(*)::text from storage.objects where bucket_id='letters'
union all select 5, 'letter rows (information)', count(*)::text from public.generated_letters
order by 1;
