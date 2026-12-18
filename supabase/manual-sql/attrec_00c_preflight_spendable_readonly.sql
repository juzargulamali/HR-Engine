-- READ-ONLY preflight for 20270123000400_recovery_spendable_agreement.sql (owner pack attrec_00c). Changes nothing. Run BEFORE installing row 72 (after rows 69 to 71 are installed, which is not required for this file: it reads comp_day_ledger only).
-- The exact "which employees' spendable figure changes" comparison needs the new replay function, so it is in attrec_20c_verify_spendable_readonly.sql (run AFTER install; it lists every employee whose
-- spendable figure differs from the old approval figure). This preflight gives CANDIDATE counts only (plain SQL on today's ledger); a candidate is not a confirmed change.
-- Dates use the database current_date; the migration itself uses each employee's own country time zone.
with per_emp as (
  select l.employee_id,
         count(*) filter (where l.entry_type = 'earned') as earned_rows,
         count(*) filter (where l.entry_type = 'earned' and l.expiry_date is not null) as dated_earned,
         count(*) filter (where l.entry_type = 'earned' and l.expiry_date is not null and l.expiry_date <= current_date) as lapsed_dated,
         count(*) filter (where l.entry_type = 'redeemed') as redeemed_rows,
         count(*) filter (where l.entry_type = 'reversal' and l.days > 0 and l.reversal_of_id is not null) as linked_cancellations,
         count(*) filter (where l.entry_type = 'reversal' and l.days > 0 and l.reversal_of_id is null) as unlinked_positive_reversals,
         count(*) filter (where l.entry_type = 'expired' and l.reference_id is null) as unlinked_expiry_rows,
         coalesce(sum(greatest(0, -l.days)) filter (where l.entry_type in ('redeemed', 'adjustment')), 0) as spent,
         coalesce(sum(l.days) filter (where l.entry_type = 'earned'), 0) as earned_total
  from comp_day_ledger l group by l.employee_id
)
select 1 as row_no, 'information' as kind, 'employees with any Recovery ledger row' as what, count(*)::text as value from per_emp
union all select 2, 'information', 'candidates: a spend exists AND an earned credit has a date that is already past (the old pooling could mis-charge it)', count(*)::text from per_emp where redeemed_rows > 0 and lapsed_dated > 0
union all select 3, 'information', 'candidates: a cancellation linked to a spend AND an earned credit has a date that is already past (cancel-after-expiry shape)', count(*)::text from per_emp where linked_cancellations > 0 and lapsed_dated > 0
union all select 4, 'information', 'candidates: spends exist AND two or more dated credits (allocation across different expiries)', count(*)::text from per_emp where redeemed_rows > 0 and dated_earned >= 2
union all select 5, 'information', 'review-needed candidates: positive reversals that point at no spend (rows, not employees)', coalesce(sum(unlinked_positive_reversals), 0)::text from per_emp
union all select 6, 'information', 'review-needed candidates: expiry rows that name no credit (rows, not employees)', coalesce(sum(unlinked_expiry_rows), 0)::text from per_emp
union all select 7, 'information', 'review-needed candidates: spent more than all earned credits together (employees)', count(*)::text from per_emp where spent > earned_total
order by 1;
