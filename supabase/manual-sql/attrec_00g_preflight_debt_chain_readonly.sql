-- READ-ONLY preflight for 20270123000800_recovery_debt_chain_settlement.sql (row 76). Changes nothing. Run BEFORE installing (needs rows 72 and 75 installed).
-- Counts CANDIDATES only (plain SQL on today's ledger); a candidate is not a confirmed change. The exact figure changes are listed by attrec_20g_verify_debt_chain_readonly.sql after install.
with voided as (  -- earned credits HR reversed (negative 'reversal' pointing at them)
  select e.id, e.employee_id, e.expiry_date from comp_day_ledger e
  where e.entry_type = 'earned' and exists (select 1 from comp_day_ledger r where r.reversal_of_id = e.id and r.entry_type = 'reversal' and r.days < 0)
), cancelled as (  -- employees with a cancelled redemption (a positive reversal pointing at a redeemed row)
  select distinct l.employee_id from comp_day_ledger l
  where l.entry_type = 'reversal' and l.days > 0 and l.reversal_of_id in (select id from comp_day_ledger where entry_type = 'redeemed')
), swept_voided as (  -- a credit that was swept (expired) AND later reversed, or is still open for reduction
  select distinct e.id from comp_day_ledger e where e.entry_type = 'earned' and exists (select 1 from comp_day_ledger x where x.entry_type = 'expired' and x.reference_id = e.id)
)
select 1 as row_no, 'check' as kind, 'rows 72 and 75 are installed (comp_day_replay with debts tied to a voided credit; comp_day_pick_lot)' as what,
       case when to_regprocedure('public.comp_day_replay(uuid,date)') is not null and to_regprocedure('public.comp_day_pick_lot(numeric[],date[],date[],uuid[],int,date)') is not null
             and pg_get_functiondef('public.comp_day_replay(uuid,date)'::regprocedure) like '%d_open%' then 'OK' else 'NOT OK (install rows 72 and 75 first)' end as value
union all select 2, 'check', 'recovery_request_blocker(uuid) is installed (row 76 replaces it)', case when to_regprocedure('public.recovery_request_blocker(uuid)') is not null then 'OK' else 'NOT OK' end
union all select 3, 'information', 'employees with a voided (reversed) earned credit', (select count(distinct employee_id)::text from voided)
union all select 4, 'information', 'candidates for the chain fix: employees with a voided credit AND a cancelled redemption', (select count(*)::text from (select employee_id from voided intersect select employee_id from cancelled) x)
union all select 5, 'information', 'candidates for the same-instant fix: voided credits whose reversal and re-issue share one created_at (a reduction to a remainder) for an employee that still has an ACTIVE Recovery redemption',
       (select count(distinct e.employee_id)::text from comp_day_ledger e join comp_day_ledger v on v.entry_type = 'reversal' and v.days < 0 and v.reversal_of_id is not null and v.reference_id = e.reference_id and v.created_at = e.created_at and v.reversal_of_id <> e.id
        where e.entry_type = 'earned' and exists (select 1 from comp_day_ledger r where r.employee_id = e.employee_id and r.entry_type = 'redeemed'
              and not exists (select 1 from comp_day_ledger c where c.reversal_of_id = r.id and c.entry_type = 'reversal' and c.days > 0)))
union all select 6, 'information', 'OPEN window_reduction requests on a window whose credit was ALREADY swept (row 76 will refuse their approval, request stays open; HISTORICAL records are never touched)',
       (select count(*)::text from recovery_credit_requests r where r.event_type = 'window_reduction' and r.status::text = 'submitted'
          and exists (select 1 from comp_day_ledger e join recovery_credit_requests q on e.reference_type = 'recovery_credit_request' and e.reference_id = q.id
                      where q.recovery_window_id = r.recovery_window_id and e.entry_type = 'earned' and e.id in (select id from swept_voided)
                        and not exists (select 1 from comp_day_ledger v where v.reversal_of_id = e.id)))
union all select 7, 'information', 'HISTORICAL anomalies (already posted, listed for HR, never changed here): expiry rows that reference a credit HR reversed',
       (select count(*)::text from comp_day_ledger x join voided v on v.id = x.reference_id where x.entry_type = 'expired')
union all select 8, 'information', 'HISTORICAL anomalies: credits whose posted expiry rows total more than the credit itself', (select count(*)::text from (select l.reference_id from comp_day_ledger l join comp_day_ledger e on e.id = l.reference_id and e.entry_type = 'earned' where l.entry_type = 'expired' group by l.reference_id, e.days having -sum(l.days) > e.days) x)
order by 1;
