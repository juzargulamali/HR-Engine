-- READ-ONLY preflight for 20270120000200_cancel_leave_comp_reversal_note. Changes nothing.
-- Row 1: comp_day_ledger must have NO note column (the migration depends on it). Row 2: whether the old definition (names note) is still installed. Row 3: approved future requests that used comp days (information).
select 1 as row_no, 'comp_day_ledger has no note column' as check_name, case when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='comp_day_ledger' and column_name='note') then 'OK' else 'UNEXPECTED: column exists, stop and ask' end as result
union all select 2, 'cancel_leave_request still names comp_day_ledger.note (old definition)', case when pg_get_functiondef('public.cancel_leave_request(uuid)'::regprocedure) ~ 'comp_day_ledger \([^)]*note' then 'yes (migration needed)' else 'no (already fixed)' end
union all select 3, 'approved future requests with a comp-day redemption (information)', count(distinct lr.id)::text from public.leave_requests lr join public.comp_day_ledger c on c.reference_type='leave_request' and c.reference_id=lr.id and c.days<0 where lr.status='approved' and lr.start_date>current_date
order by 1;
