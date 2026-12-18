-- READ-ONLY verification for 20270123000700_recovery_reduction_cancellation_settlement.sql . Changes nothing. Run AFTER install. Every `check` row must say OK; `information` rows are for reading.
-- This migration replaces ONLY comp_day_replay(uuid,date); attrec_20c_verify_spendable_readonly.sql (row 72) rows 1 to 8 still apply and must stay OK (row 2 covers the same function's security and grants).
select 1 as row_no, 'check' as kind, 'comp_day_replay(uuid,date) is the row 75 body (debts tied to a voided credit) and keeps SECURITY INVOKER, stable, search_path = public' as check_name,
       case when pg_get_functiondef('public.comp_day_replay(uuid,date)'::regprocedure) like '%d_open%' and pg_get_functiondef('public.comp_day_replay(uuid,date)'::regprocedure) like '%l_sus%'
             and not (select prosecdef from pg_proc where oid = 'public.comp_day_replay(uuid,date)'::regprocedure) and (select provolatile = 's' from pg_proc where oid = 'public.comp_day_replay(uuid,date)'::regprocedure)
             and (select proconfig @> array['search_path=public'] from pg_proc where oid = 'public.comp_day_replay(uuid,date)'::regprocedure) then 'OK' else 'NOT OK' end as result
union all select 2, 'check', 'comp_day_replay is executable by authenticated and NOT by anon or public',
       case when has_function_privilege('authenticated', 'public.comp_day_replay(uuid,date)', 'execute') and not has_function_privilege('anon', 'public.comp_day_replay(uuid,date)', 'execute') then 'OK' else 'NOT OK' end
union all select 3, 'check', 'the row 72 siblings are untouched: comp_day_spendable, comp_day_spendable_many, comp_day_pick_lot, comp_day_lapsed_unswept still exist; decide_leave_approval still reads comp_day_spendable',
       case when to_regprocedure('public.comp_day_spendable(uuid,date)') is not null and to_regprocedure('public.comp_day_spendable_many(uuid[])') is not null and to_regprocedure('public.comp_day_pick_lot(numeric[],date[],date[],uuid[],int,date)') is not null
             and to_regprocedure('public.comp_day_lapsed_unswept(uuid,date)') is not null and pg_get_functiondef('public.decide_leave_approval(uuid,approval_decision,text)'::regprocedure) like '%comp_day_spendable(v_leave_request.employee_id)%' then 'OK' else 'NOT OK' end
union all select 4, 'check', 'no employee has a negative spendable or lapsed-unswept figure, or a spendable figure above the ledger sum',
       case when not exists (select 1 from employees e cross join lateral comp_day_replay(e.id, null) r left join lateral (select coalesce(sum(days), 0) s from comp_day_ledger where employee_id = e.id) t on true
                             where r.spendable < 0 or r.lapsed_unswept < 0 or r.spendable > greatest(0, t.s) + 0.005) then 'OK' else 'NOT OK' end
union all select 5, 'check', 'no credit is proposed for expiry for more days than it still holds (lapsed-unswept never exceeds the ledger sum, floored at zero: an employee whose ledger sum is negative, an outstanding debt the replay keeps, may have no lapsed-unswept days at all)',
       case when not exists (select 1 from employees e cross join lateral comp_day_replay(e.id, null) r where r.lapsed_unswept > greatest(0, (select coalesce(sum(days), 0) from comp_day_ledger where employee_id = e.id)) + 0.005) then 'OK' else 'NOT OK' end
union all select 6, 'information', 'employees whose history is REVIEW-NEEDED (an unsettled debt on a voided credit, an overspend or an untraceable row). Nothing is guessed or changed; the sweep skips only the affected credits.',
       (select count(*)::text from employees e cross join lateral comp_day_replay(e.id, null) r where r.review_needed > 0)
union all select 7, 'information', 'days the next expiry sweep would post (lapsed and not yet swept, excluding credits the replay marks suspect)',
       (select coalesce(sum(r.lapsed_unswept), 0)::text from employees e cross join lateral comp_day_replay(e.id, null) r)
union all select 8, 'information', 'employees with BOTH a reduced credit AND a cancelled redemption (the shape fixed here); list ids below. Their figure no longer includes the voided credit twice.',
       (select count(*)::text from (select e.employee_id from comp_day_ledger e where e.entry_type = 'earned' and exists (select 1 from comp_day_ledger r where r.reversal_of_id = e.id and r.entry_type = 'reversal' and r.days < 0)
          intersect select l.employee_id from comp_day_ledger l where l.entry_type = 'reversal' and l.days > 0 and l.reversal_of_id in (select id from comp_day_ledger where entry_type = 'redeemed')) x)
union all select 9, 'information', 'EXISTING over-expiry: credits whose already-posted expiry rows total more than the credit (damage from before the fix, if any). Listed for HR review; this pack never changes a posted row.',
       (select count(*)::text from (select l.reference_id from comp_day_ledger l join comp_day_ledger e on e.id = l.reference_id and e.entry_type = 'earned'
          where l.entry_type = 'expired' group by l.reference_id, e.days having -sum(l.days) > e.days) x)
order by 1;
-- To list the ids (no names): select e.id, r.spendable, r.lapsed_unswept, r.review_needed from employees e cross join lateral comp_day_replay(e.id, null) r where r.review_needed > 0 or r.lapsed_unswept > 0 order by e.id;
