-- READ-ONLY preflight for 20270126001600_proj_input_stale_save. Changes nothing. 'check' rows must say OK; 'information' rows describe the current state.
select 1 as row_no, 'check' as kind, 'the three client-input functions of 20270120000400 exist' as check_name,
  case when to_regprocedure('public.proj_dp_save_input(uuid,uuid,jsonb,integer,text)') is not null
        and to_regprocedure('public.proj_dp_receive_input(uuid,uuid,text,integer,text)') is not null
        and to_regprocedure('public.proj_dp_decide_input(uuid,text,text,integer)') is not null then 'OK' else 'MISSING' end as result
union all select 2, 'information', 'this correction is already installed',
  case when to_regprocedure('public.proj_dp_check_input_version(integer,integer)') is not null then 'yes' else 'not installed yet' end
order by 1;
