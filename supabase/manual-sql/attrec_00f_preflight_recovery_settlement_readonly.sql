-- READ-ONLY preflight for 20270123000700_recovery_reduction_cancellation_settlement.sql . Changes nothing. Run BEFORE installing (needs row 72, 20270123000400, already installed).
-- Counts CANDIDATES only (plain SQL on today's ledger); a candidate is not a confirmed change. The exact figure changes are listed by attrec_20f_verify_recovery_settlement_readonly.sql row 8 after install.
-- The shape: a credit that HR reversed (negative 'reversal' pointing at an earned row) AFTER a redemption had consumed it, and a later positive 'reversal' cancelling that redemption.
with reduced as (
  select e.id as earned_id, e.employee_id
  from comp_day_ledger e
  where e.entry_type = 'earned' and exists (select 1 from comp_day_ledger r where r.reversal_of_id = e.id and r.entry_type = 'reversal' and r.days < 0)
),
cancelled as (
  select distinct l.employee_id from comp_day_ledger l
  where l.entry_type = 'reversal' and l.days > 0 and l.reversal_of_id in (select id from comp_day_ledger where entry_type = 'redeemed')
)
select 1 as row_no, 'check' as kind, 'row 72 helper comp_day_replay(uuid,date) is installed (this fix replaces it)' as what,
       case when to_regprocedure('public.comp_day_replay(uuid,date)') is not null then 'OK' else 'NOT OK (install 20270123000400 first)' end as value
union all select 2, 'information', 'employees with a reduced (reversed) earned credit', (select count(distinct employee_id)::text from reduced)
union all select 3, 'information', 'candidates: employees with BOTH a reduced credit AND a cancelled redemption (the figures this migration changes)', (select count(*)::text from (select employee_id from reduced intersect select employee_id from cancelled) x)
union all select 4, 'information', 'credits that already have MORE expiry rows than one (possible earlier double expiry; listed, never changed here)',
       (select count(*)::text from (select reference_id from comp_day_ledger where entry_type = 'expired' and reference_id is not null group by reference_id having count(*) > 1) x)
union all select 5, 'information', 'credits whose expiry rows total more than the credit itself (possible earlier over-expiry; listed for HR review, never changed here)',
       (select count(*)::text from (select l.reference_id from comp_day_ledger l join comp_day_ledger e on e.id = l.reference_id and e.entry_type = 'earned'
          where l.entry_type = 'expired' group by l.reference_id, e.days having -sum(l.days) > e.days) x)
order by 1;
