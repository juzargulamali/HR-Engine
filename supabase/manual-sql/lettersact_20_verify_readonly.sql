-- READ-ONLY verification for 20270122000800 (letters_storage_active_session). Changes nothing. Every `check` row must say OK.
select 1 as row_no, 'check' as kind, 'letters_active_session is one RESTRICTIVE policy for ALL commands on storage.objects' as check_name,
       case when (select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname='letters_active_session' and permissive='RESTRICTIVE' and cmd='ALL')=1 then 'OK' else 'NOT OK' end as result
union all select 2, 'check', 'it calls pay_session_active() for the letters bucket in both USING and WITH CHECK',
       case when exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='letters_active_session' and qual ilike '%pay_session_active%' and qual ilike '%letters%' and with_check ilike '%pay_session_active%') then 'OK' else 'NOT OK' end
union all select 3, 'check', 'the four permissive letters policies are all still present (nothing dropped or edited)',
       case when (select count(*) from pg_policies where schemaname='storage' and tablename='objects' and permissive='PERMISSIVE' and policyname in ('letters_delete','letters_select','letters_select_ceo','letters_write'))=4 then 'OK' else 'NOT OK' end
union all select 4, 'check', 'no other bucket carries a restrictive policy from this change (the restrictive policy is the only one on storage.objects)',
       case when (select count(*) from pg_policies where schemaname='storage' and tablename='objects' and permissive='RESTRICTIVE' and policyname<>'letters_active_session')=0 then 'OK' else 'NOT OK: another restrictive policy exists (information: check it is not this change)' end
union all select 5, 'check', 'the other buckets keep their policies (employee-documents, identity-documents, insurance-documents, receipts: 4 each)',
       case when (select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname ~ '^(employee_documents|identity_documents|insurance_documents|receipts)_')=16 then 'OK' else 'NOT OK' end
union all select 6, 'check', 'the helper is the existing pay_session_active() (false for anon)',
       case when to_regprocedure('public.pay_session_active()') is not null then 'OK' else 'NOT OK' end
union all select 7, 'information', 'letter files and letter rows (must equal the preflight counts: nothing is changed)', (select count(*) from storage.objects where bucket_id='letters')::text || ' files / ' || (select count(*) from public.generated_letters)::text || ' rows'
order by 1;
