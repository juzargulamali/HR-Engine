-- READ-ONLY. Run AFTER migrations 20270124000100 and 20270124000200 (and 20270124000300 for the last two rows). One result table; every row must read PASS.
select check_name, result, detail from (
  select 1 as ord, 'authority table closed to the API roles' as check_name,
         case when not exists (select 1 from information_schema.role_table_grants where table_name = 'crm_commercial_authorities' and grantee in ('anon', 'authenticated', 'PUBLIC'))
              and not exists (select 1 from pg_policies where tablename = 'crm_commercial_authorities') then 'PASS' else 'FAIL' end as result, 'no grant, no policy' as detail
  union all select 2, 'every company with Sales grants has a usable authority',
         case when not exists (select 1 from (select distinct company_id from crm_company_grants where revoked_at is null) c
              where not exists (select 1 from crm_commercial_authorities a join crm_company_grants g on g.user_id = a.user_id and g.company_id = a.company_id and g.revoked_at is null and 'founder' = any (g.capabilities)
                                join profiles p on p.id = a.user_id and p.is_active where a.company_id = c.company_id and a.revoked_at is null)) then 'PASS' else 'FAIL' end, ''
  union all select 3, 'no more than two active authorities per company (the owner decision)',
         case when not exists (select 1 from crm_commercial_authorities where revoked_at is null group by company_id having count(*) > 2) then 'PASS' else 'FAIL' end, ''
  union all select 4, 'commercial columns withdrawn from the API roles',
         case when not exists (select 1 from information_schema.column_privileges where table_name = 'crm_opportunities' and grantee = 'authenticated' and privilege_type = 'SELECT' and column_name in ('value','budget_note','payment_terms','evidence_type','evidence_reference','evidence_date')) then 'PASS' else 'FAIL' end, ''
  union all select 5, 'anon holds no column privilege on crm_opportunities',
         case when not exists (select 1 from information_schema.column_privileges where table_name = 'crm_opportunities' and grantee = 'anon' and privilege_type = 'SELECT') then 'PASS' else 'FAIL' end, ''
  union all select 6, 'ten commercial tables use the per-enquiry rule',
         case when (select count(*) from pg_policies where policyname like '%\_select' and (qual like '%crm_can_view_commercial%') and tablename like 'crm\_%') >= 10 then 'PASS' else 'FAIL' end,
         (select count(*)::text from pg_policies where qual like '%crm_can_view_commercial%')
  union all select 7, 'audit log readable by designated authorities only',
         case when exists (select 1 from pg_policies where tablename = 'crm_audit_log' and qual like '%crm_is_commercial_authority%') then 'PASS' else 'FAIL' end, ''
  union all select 8, 'trigger functions not callable through the API',
         case when not has_function_privilege('authenticated', 'crm_files_commercial_guard()', 'execute') and not has_function_privilege('authenticated', 'crm_owner_change_guard()', 'execute') then 'PASS' else 'FAIL' end, ''
  union all select 9, 'project file reference guard installed (20270124000300)',
         case when exists (select 1 from pg_trigger where tgname = 'proj_files_reference_guard') and exists (select 1 from pg_trigger where tgname = 'proj_file_ref_lock_guard') then 'PASS' else 'FAIL' end, ''
  union all select 10, 'project file guard functions not callable through the API',
         case when not has_function_privilege('authenticated', 'proj_files_reference_guard()', 'execute') then 'PASS' else 'FAIL' end, ''
) r order by ord;
