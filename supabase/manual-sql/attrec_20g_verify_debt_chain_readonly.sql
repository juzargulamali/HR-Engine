-- READ-ONLY verification for 20270123000800_recovery_debt_chain_settlement.sql (row 76). Changes nothing. Run AFTER install. Every `check` row must say OK; `information` rows are for reading.
-- Replaces comp_day_replay(uuid,date) and recovery_request_blocker(uuid) only. attrec_20c_verify_spendable_readonly.sql (row 72) rows 1-8 and attrec_20f_verify_recovery_settlement_readonly.sql (row 75) rows 2-5 still apply and must stay OK
-- (their body markers: this file's row 1 supersedes the row 75 marker; the row 75 SECURITY / grants rows are unchanged).
select 1 as row_no, 'check' as kind, 'comp_day_replay(uuid,date) is the row 76 body (debt chain queue) and keeps SECURITY INVOKER, stable, search_path = public' as check_name,
       case when pg_get_functiondef('public.comp_day_replay(uuid,date)'::regprocedure) like '%q_lot%' and pg_get_functiondef('public.comp_day_replay(uuid,date)'::regprocedure) like '%l_rvd%'
             and not (select prosecdef from pg_proc where oid = 'public.comp_day_replay(uuid,date)'::regprocedure) and (select provolatile = 's' from pg_proc where oid = 'public.comp_day_replay(uuid,date)'::regprocedure)
             and (select proconfig @> array['search_path=public'] from pg_proc where oid = 'public.comp_day_replay(uuid,date)'::regprocedure) then 'OK' else 'NOT OK' end as result
union all select 2, 'check', 'comp_day_replay is executable by authenticated and NOT by anon or public',
       case when has_function_privilege('authenticated', 'public.comp_day_replay(uuid,date)', 'execute') and not has_function_privilege('anon', 'public.comp_day_replay(uuid,date)', 'execute') then 'OK' else 'NOT OK' end
union all select 3, 'check', 'recovery_request_blocker(uuid) is the row 76 body (refuses a reduction of an already-swept credit), SECURITY DEFINER, stable, search_path = public, and is still NOT executable by authenticated, anon or public',
       case when pg_get_functiondef('public.recovery_request_blocker(uuid)'::regprocedure) like '%already expired and was deducted%'
             and (select prosecdef from pg_proc where oid = 'public.recovery_request_blocker(uuid)'::regprocedure) and (select provolatile = 's' from pg_proc where oid = 'public.recovery_request_blocker(uuid)'::regprocedure)
             and (select proconfig @> array['search_path=public'] from pg_proc where oid = 'public.recovery_request_blocker(uuid)'::regprocedure)
             and not has_function_privilege('authenticated', 'public.recovery_request_blocker(uuid)', 'execute') and not has_function_privilege('anon', 'public.recovery_request_blocker(uuid)', 'execute') then 'OK' else 'NOT OK' end
union all select 4, 'check', 'no employee has a negative spendable or lapsed-unswept figure, or a spendable figure above the ledger sum',
       case when not exists (select 1 from employees e cross join lateral comp_day_replay(e.id, null) r left join lateral (select coalesce(sum(days), 0) s from comp_day_ledger where employee_id = e.id) t on true
                             where r.spendable < 0 or r.lapsed_unswept < 0 or r.spendable > greatest(0, t.s) + 0.005) then 'OK' else 'NOT OK' end
union all select 5, 'check', 'INDEPENDENT check: no expiry is PROPOSED against a fully reversed credit. At the expiry date of every fully reversed credit, the proposed expiry never exceeds what the expired, not-fully-reversed credits could still hold (their days minus expiry rows already posted), computed without replaying any spend. Employee-level bound; the per-credit proof is in the RLS test.',
       case when (
  with rev as (
    select e.id, e.employee_id, e.expiry_date
    from comp_day_ledger e
    where e.entry_type = 'earned' and e.expiry_date is not null
      and coalesce((select sum(-v.days) from comp_day_ledger v where v.reversal_of_id = e.id and v.entry_type = 'reversal' and v.days < 0), 0) >= e.days
  ), probes as (select distinct employee_id, expiry_date as asof from rev)
  select count(*)::int as n
  from probes p
  cross join lateral comp_day_replay(p.employee_id, p.asof) r
  where r.lapsed_unswept > coalesce((
      select sum(e.days + coalesce((select sum(x.days) from comp_day_ledger x where x.entry_type = 'expired' and x.reference_id = e.id), 0))
      from comp_day_ledger e
      where e.employee_id = p.employee_id and e.entry_type = 'earned' and e.expiry_date <= p.asof and e.id not in (select id from rev)
    ), 0) + 0.005
       ) = 0 then 'OK' else 'NOT OK' end
union all select 6, 'check', 'a swept credit with an OPEN reduction request is refused with the HR-readable message (rows listed in information row 8); no open request is approvable into a second deduction',
       case when not exists (select 1 from recovery_credit_requests r where r.event_type = 'window_reduction' and r.status::text = 'submitted'
            and exists (select 1 from comp_day_ledger e join recovery_credit_requests q on e.reference_type = 'recovery_credit_request' and e.reference_id = q.id
                        where q.recovery_window_id = r.recovery_window_id and e.entry_type = 'earned' and not exists (select 1 from comp_day_ledger v where v.reversal_of_id = e.id)
                          and exists (select 1 from comp_day_ledger x where x.entry_type = 'expired' and x.reference_id = e.id))
            and coalesce(public.recovery_request_blocker(r.id), '') not like '%already expired and was deducted%') then 'OK' else 'NOT OK' end
union all select 7, 'information', 'employees whose history is REVIEW-NEEDED (an unsettled debt on a voided credit, an overspend or an untraceable row). Nothing is guessed or changed; the sweep skips only the affected credits.',
       (select count(*)::text from employees e cross join lateral comp_day_replay(e.id, null) r where r.review_needed > 0)
union all select 8, 'information', 'OPEN window_reduction requests currently refused because the credit was already swept (HR sees the message; the requests stay open)',
       (select count(*)::text from recovery_credit_requests r where r.event_type = 'window_reduction' and r.status::text = 'submitted' and public.recovery_request_blocker(r.id) like '%already expired and was deducted%')
union all select 9, 'information', 'days the next expiry sweep would post (lapsed and not yet swept, excluding credits the replay marks suspect). NEW proposed debits; compare with HISTORICAL rows below.',
       (select coalesce(sum(r.lapsed_unswept), 0)::text from employees e cross join lateral comp_day_replay(e.id, null) r)
union all select 10, 'information', 'HISTORICAL anomaly (already posted, never changed here): expiry rows that reference a credit HR fully reversed',
       (select count(*)::text from comp_day_ledger x join comp_day_ledger e on e.id = x.reference_id and e.entry_type = 'earned'
         where x.entry_type = 'expired' and coalesce((select sum(-v.days) from comp_day_ledger v where v.reversal_of_id = e.id and v.entry_type = 'reversal' and v.days < 0), 0) >= e.days)
union all select 11, 'information', 'HISTORICAL anomaly: credits whose already-posted expiry rows total more than the credit (damage from before the fixes, if any). Listed for HR review; this pack never changes a posted row.',
       (select count(*)::text from (select l.reference_id from comp_day_ledger l join comp_day_ledger e on e.id = l.reference_id and e.entry_type = 'earned' where l.entry_type = 'expired' group by l.reference_id, e.days having -sum(l.days) > e.days) x)
order by 1;
-- To list the ids (no names): select e.id, r.spendable, r.lapsed_unswept, r.review_needed from employees e cross join lateral comp_day_replay(e.id, null) r where r.review_needed > 0 or r.lapsed_unswept > 0 order by e.id;
