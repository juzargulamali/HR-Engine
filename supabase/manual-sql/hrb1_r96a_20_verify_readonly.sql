-- HR Batch 1, row 96 part A (final settlement statement): READ-ONLY verification. Changes nothing. One row per check: every row must say PASS.
-- A row that says FAIL is a failure even though the file itself ran to the end: read the result column, never the fact that the command finished.
-- Rows 2, 4 and 6 are the privilege rows (round 2): they name what they check and test what each role can actually do, so a project default that the migration did not take away shows as FAIL.
-- Run it after migration 20270126000800. After hrb1_r96a_90 (forward recovery) row 5 says FAIL by design (the seven functions are closed to the app); every other row still says PASS.
-- If a table is missing this file stops with an error naming it: run hrb1_r96a_00 first.
with rpc(name) as (values ('final_settlement_view'), ('final_settlement_save'), ('final_settlement_finance_check'), ('final_settlement_approve'), ('final_settlement_reopen'),
                          ('settlement_method_validation_record'), ('settlement_method_validation_withdraw')),
helper(name) as (values ('fss_period_start'), ('fss_viewer'), ('fss_person'), ('fss_collect'), ('fss_fingerprint'), ('fss_changed_keys'), ('fss_evaluate'), ('fss_version_json'), ('fss_open_step'),
                        ('final_settlement_statements_guard'), ('settlement_method_validations_guard')),
fn as (
  -- One row per function with what each role can actually do (has_function_privilege follows PUBLIC and role membership, so a default
  -- that was never taken away shows here). to_public: EXECUTE is granted to PUBLIC, or no access list was ever set (which means PUBLIC).
  select p.oid, p.proname, p.prosecdef, coalesce(p.proconfig::text, '') as cfg,
         has_function_privilege('anon', p.oid, 'execute') as anon_x,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_x,
         coalesce((select bool_or(has_function_privilege(r.oid, p.oid, 'execute')) from pg_roles r where r.rolname = 'service_role'), false) as service_x,
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as to_public
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
),
tp as (
  -- Every table privilege an API role holds on the two tables, table-wide or on any column, whoever granted it and however (directly, through PUBLIC).
  select c.relname as tbl, r.rolname as grantee, x.priv
  from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
  cross join (select oid, rolname from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) r
  cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) x(priv)
  where c.relkind = 'r' and c.relname in ('final_settlement_statements', 'settlement_method_validations')
    and (has_table_privilege(r.oid, c.oid, x.priv) or (x.priv in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') and has_any_column_privilege(r.oid, c.oid, x.priv)))
)
select 1 as row, 'both tables exist with row level security on' as check,
       case when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ('final_settlement_statements', 'settlement_method_validations') and c.relrowsecurity) = 2
            then 'PASS' else 'FAIL' end as result, '' as detail
union all
select 2, 'privileges on final_settlement_statements and settlement_method_validations: anon, authenticated and PUBLIC hold none (checked: SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, table-wide and on any column)',
       case when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('final_settlement_statements', 'settlement_method_validations')) = 2
             and not exists (select 1 from tp where grantee in ('anon', 'authenticated'))
            then 'PASS' else 'FAIL' end,
       coalesce((select string_agg(grantee || ' ' || priv || ' on ' || tbl, '; ' order by tbl, grantee, priv) from tp where grantee in ('anon', 'authenticated')),
                'none held. Service role (the server''s own role; it bypasses row security on every table by design; nothing in row 96 uses it), for information: '
                || coalesce((select string_agg(distinct priv, ', ') from tp where grantee = 'service_role'), 'no privilege'))
union all
select 3, 'the keep-as-saved and audit triggers are on both tables',
       case when (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled <> 'D'
                    and ((t.tgrelid = 'public.final_settlement_statements'::regclass and t.tgname in ('final_settlement_statements_guard', 'audit_final_settlement_statements'))
                      or (t.tgrelid = 'public.settlement_method_validations'::regclass and t.tgname in ('settlement_method_validations_guard', 'audit_settlement_method_validations')))) = 4
            then 'PASS' else 'FAIL' end, ''
union all
select 4, 'the seven functions for signed-in people (final_settlement_view, _save, _finance_check, _approve, _reopen, settlement_method_validation_record, _withdraw) exist once each, run as definer with a fixed search path, and are NOT executable by anon, by PUBLIC or by the service role',
       case when (select count(*) from fn join rpc on rpc.name = fn.proname) = 7
             and not exists (select 1 from fn join rpc on rpc.name = fn.proname where not fn.prosecdef or fn.cfg not like '%search_path=public%' or fn.anon_x or fn.to_public or fn.service_x)
            then 'PASS' else 'FAIL' end,
       coalesce((select string_agg(fn.proname || case when fn.anon_x then ' [anon]' else '' end || case when fn.to_public then ' [PUBLIC]' else '' end || case when fn.service_x then ' [service_role]' else '' end
                                   || case when not fn.prosecdef then ' [not definer]' else '' end || case when fn.cfg not like '%search_path=public%' then ' [search path]' else '' end, ', ' order by fn.proname)
                 from fn join rpc on rpc.name = fn.proname where not fn.prosecdef or fn.cfg not like '%search_path=public%' or fn.anon_x or fn.to_public or fn.service_x),
                (select count(*) from fn join rpc on rpc.name = fn.proname) || ' of 7 found')
union all
select 5, 'a signed-in person can call the seven functions (FAIL here is expected after forward recovery)',
       case when (select count(*) from fn join rpc on rpc.name = fn.proname where fn.auth_x) = 7 then 'PASS' else 'FAIL' end,
       (select count(*) from fn join rpc on rpc.name = fn.proname where fn.auth_x) || ' of 7 open to signed-in people'
union all
select 6, 'the eleven internal helpers (fss_period_start, fss_viewer, fss_person, fss_collect, fss_fingerprint, fss_changed_keys, fss_evaluate, fss_version_json, fss_open_step, final_settlement_statements_guard, settlement_method_validations_guard) exist and only their owner can execute them: not anon, not authenticated, not the service role, not PUBLIC',
       case when (select count(*) from fn join helper on helper.name = fn.proname) = 11
             and not exists (select 1 from fn join helper on helper.name = fn.proname where fn.anon_x or fn.auth_x or fn.service_x or fn.to_public)
            then 'PASS' else 'FAIL' end,
       coalesce((select string_agg(fn.proname, ', ' order by fn.proname) from fn join helper on helper.name = fn.proname where fn.anon_x or fn.auth_x or fn.service_x or fn.to_public),
                case when (select count(*) from fn join helper on helper.name = fn.proname) = 11 then '' else (select count(*) from fn join helper on helper.name = fn.proname) || ' of 11 found' end)
union all
select 7, 'three different people on every reviewed version, and never the person concerned',
       case when not exists (select 1 from public.final_settlement_statements s join public.employees e on e.id = s.employee_id
                             where s.finance_checked_by = s.prepared_by or s.approved_by = s.prepared_by or s.approved_by = s.finance_checked_by
                                or e.user_id in (s.prepared_by, s.finance_checked_by, s.approved_by))
            then 'PASS' else 'FAIL' end,
       (select count(*) from public.final_settlement_statements) || ' saved version(s)'
union all
select 8, 'no approved version has a withheld amount or a blocking item',
       case when not exists (select 1 from public.final_settlement_statements s where s.approved_at is not null
                             and (s.total_amount is null or exists (select 1 from jsonb_array_elements(s.unresolved) i where i ->> 'kind' = 'blocking')))
            then 'PASS' else 'FAIL' end, ''
union all
select 9, 'version numbers run 1, 2, 3 with no gap and at most one open version per person',
       case when not exists (select 1 from (select employee_id, count(*) as n, max(version_no) as m, count(*) filter (where status <> 'reopened') as open_n from public.final_settlement_statements group by employee_id) v where v.n <> v.m or v.open_n > 1)
            then 'PASS' else 'FAIL' end, ''
union all
select 10, 'every saved version still matches the fingerprint of its own inputs',
       case when not exists (select 1 from public.final_settlement_statements s where s.inputs_fingerprint <> md5((s.inputs - 'display')::text)) then 'PASS' else 'FAIL' end, ''
union all
select 11, 'one current method validation at most per company, country and component',
       case when not exists (select 1 from public.settlement_method_validations where status = 'current' group by company_id, country_code, component having count(*) > 1) then 'PASS' else 'FAIL' end,
       (select count(*) filter (where status = 'current') || ' current, ' || count(*) filter (where status = 'withdrawn') || ' withdrawn' from public.settlement_method_validations)
order by 1;
