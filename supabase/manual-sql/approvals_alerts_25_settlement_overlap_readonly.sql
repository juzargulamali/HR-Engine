-- Approvals and alerts. READ ONLY, before or after rows 128 to 131. Reimbursements that a final settlement version approved as payable, with what
-- else OS has on record for them. Identifiers, amounts and statuses only; no names. Nothing here shows what a bank actually did, and nothing is changed.
-- 'also on payroll' and 'also recorded paid' are possible double payments: the owner reconciles them against bank records outside OS.
-- 'reopened, not on another route' is held once row 131 is installed, until independent Finance answers on the person's Compensation tab.
with listed as (
  select s.employee_id, s.company_id, (x ->> 'id')::uuid as claim_id, x ->> 'amount' as amount, x ->> 'currency' as currency, s.version_no, s.status
    from public.final_settlement_statements s, jsonb_array_elements(s.figures -> 'claims' -> 'approved_not_on_run') x
   where s.approved_at is not null
), facts as (
  select l.*,
    (select string_agg(r.period_year || '-' || r.period_month || ' ' || r.status::text || case when r.sent_at is not null then ' sent' else ' not sent' end, ', ')
       from public.payroll_export_lines p join public.payroll_export_runs r on r.id = p.run_id
      where p.source_reference_type = 'reimbursement_claim' and p.source_reference_id = l.claim_id) as payroll,
    (select sum(p.amount) from public.expense_payments p where p.claim_id = l.claim_id and p.reversed_at is null) as recorded_paid
  from listed l
)
select case when payroll is not null then 'also on payroll' when recorded_paid is not null then 'also recorded paid'
            when status = 'reopened' then 'reopened, not on another route' else 'approved settlement only' end as finding,
       company_id, employee_id, claim_id, amount, currency, version_no, status as version_status, payroll, recorded_paid
  from facts order by 1, 2, 3, 4, 7;
