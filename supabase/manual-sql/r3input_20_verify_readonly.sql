-- READ-ONLY verification for 20270126001600_proj_input_stale_save. Changes nothing. Every row must say OK.
with fn(name, sig) as (values ('proj_dp_save_input', 'public.proj_dp_save_input(uuid,uuid,jsonb,integer,text)'),
                              ('proj_dp_receive_input', 'public.proj_dp_receive_input(uuid,uuid,text,integer,text)'),
                              ('proj_dp_decide_input', 'public.proj_dp_decide_input(uuid,text,text,integer)'))
select 1 as row_no, 'check' as kind, 'the input version check exists and refuses with 55000' as check_name,
  case when pg_get_functiondef(to_regprocedure('public.proj_dp_check_input_version(integer,integer)')) like '%55000%' then 'OK' else 'MISSING' end as result
union all select 2, 'check', 'save, receive and decide use it, not the retried check',
  case when (select count(*) from fn where to_regprocedure(sig) is not null and pg_get_functiondef(to_regprocedure(sig)) like '%proj_dp_check_input_version%'
             and pg_get_functiondef(to_regprocedure(sig)) not like '%proj_check_version%') = 3 then 'OK' else 'WRONG' end
union all select 3, 'check', 'signed-in users can still run the three functions and anonymous cannot',
  case when (select count(*) from fn where has_function_privilege('authenticated', to_regprocedure(sig), 'execute') and not has_function_privilege('anon', to_regprocedure(sig), 'execute')) = 3 then 'OK' else 'WRONG' end
union all select 4, 'check', 'the helper is not callable by anonymous or signed-in users',
  case when not has_function_privilege('anon', to_regprocedure('public.proj_dp_check_input_version(integer,integer)'), 'execute')
        and not has_function_privilege('authenticated', to_regprocedure('public.proj_dp_check_input_version(integer,integer)'), 'execute') then 'OK' else 'WRONG' end
order by 1;
