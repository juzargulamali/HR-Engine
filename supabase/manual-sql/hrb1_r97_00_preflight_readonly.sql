-- HR Batch 1, row 97 (policy closeout): READ-ONLY preflight. Changes nothing. Run it before migration 20270126000900_hr_policy_closeout.sql.
-- 'check' rows must say OK. A row that says STOP means apply nothing. 'review' rows are not stop conditions: the migration installs with any value;
-- they say what the three new rules will meet in the data, so nobody is surprised afterwards. Keep the whole result with the release record.
--   Rows 1 to 3: the earlier rows this file builds on (89 to 96) are installed.   Row 4: already installed (information; a repeat is safe).
--   Rows 5 to 8: decision 1 (an exception to send an approved, unsent run as approved).
--   Rows 9 to 11: decision 4 (who may take the full reconciliation file).
--   Rows 12 to 16: decision 6 (provisional Annual Leave: HR's confirmation before the final deduction).
select 1 as row_no, 'check' as kind, 'rows 94 and 96 are installed (leave ledger integrity; settlement, payroll and claims)' as check_name,
       case when to_regprocedure('public.leave_advance_recheck(uuid, numeric)') is not null and to_regprocedure('public.leave_pay_finding_resolve(uuid, jsonb)') is not null
                 and to_regprocedure('public.payroll_reconciliation_export(uuid)') is not null and to_regprocedure('public.payroll_run_state(uuid)') is not null
            then 'OK' else 'STOP: install rows 94 to 96 first (docs/launch-refinement-install-order.md)' end as result
union all select 2, 'check', 'the pieces this file reads exist (payroll runs, exported lines, pay findings, the export history, role grants)',
       case when to_regclass('public.payroll_export_runs') is not null and to_regclass('public.payroll_export_lines') is not null and to_regclass('public.leave_pay_findings') is not null
                 and to_regclass('public.payroll_run_exports') is not null and to_regprocedure('public.payroll_run_actor_block(uuid, text, uuid)') is not null
                 and to_regprocedure('public.leave_annual_confirmation_state(uuid)') is not null and to_regprocedure('public.pay_session_active()') is not null
            then 'OK' else 'STOP: an earlier migration is missing' end
union all select 3, 'check', 'R0A (migration 20270126000200, approval decision identity) is installed',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null then 'OK' else 'STOP: install 20270126000200 first' end
union all select 4, 'information', 'this migration is already installed (a repeat is safe)', (to_regclass('public.payroll_release_exceptions') is not null)::text
union all select 5, 'review', 'approved, UNSENT payroll runs held now by an open leave pay difference or an unresolved one (after install each needs an exception, approved by a founder, to be sent)',
       (select count(*)::text from payroll_export_runs r where r.status = 'approved' and r.sent_at is null and public.leave_pay_findings_holding(r.company_id, r.period_year, r.period_month) > 0)
union all select 6, 'review', 'pay findings already RELEASED as approved before this file (kept exactly as they are: they stay released and open for reconciliation; no exception record exists for them)',
       (select count(*)::text from leave_pay_findings where released_at is not null)
union all select 7, 'review', 'companies that could not get an exception decided today: no active founder (a CEO or CTO grant for ALL companies and ALL countries, active account, not left). A CEO or CTO limited to one company or one country is not a founder. Their held runs stay held until the owner puts a founder in place; nothing here asks anyone to grant global authority to get past a hold',
       (select case when n.k = 0 then (select coalesce(string_agg(c.legal_name, '; ' order by c.legal_name), 'none') from companies c) else 'none' end
          from (select count(distinct ur.user_id) as k from user_roles ur join profiles pr on pr.id = ur.user_id and pr.is_active and pr.account_status <> 'deactivated'
                 where ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null
                   and not exists (select 1 from employees e where e.user_id = ur.user_id and (e.employment_status = 'terminated' or e.deleted_at is not null))) n)
union all select 8, 'review', 'active founders (distinct people holding a CEO or CTO grant with no company AND no country, active, not left): with fewer than two, the founder who is also the requester, or whose own leave is the finding, leaves nobody to decide',
       (select count(distinct ur.user_id)::text from user_roles ur join profiles pr on pr.id = ur.user_id and pr.is_active and pr.account_status <> 'deactivated'
         where ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null
           and not exists (select 1 from employees e where e.user_id = ur.user_id and (e.employment_status = 'terminated' or e.deleted_at is not null)))
union all select 9, 'review', 'people who can take the full reconciliation file today only because of HR Admin, or a CEO or CTO grant for one company or one country (they lose the download; they keep viewing the run)',
       (select count(distinct ur.user_id)::text from user_roles ur
         where ur.revoked_at is null and ur.role in ('hr_admin', 'ceo', 'cto')
           and not exists (select 1 from user_roles f where f.user_id = ur.user_id and f.revoked_at is null
                            and (f.role = 'finance' or (f.role in ('ceo', 'cto') and f.company_id is null and f.country_code is null))))
union all select 10, 'review', 'companies with no active Finance holder (nobody of the company could then take the file except a founder)',
       (select coalesce(string_agg(c.legal_name, '; ' order by c.legal_name), 'none') from companies c
         where not exists (select 1 from user_roles ur join profiles pr on pr.id = ur.user_id and pr.is_active where ur.role = 'finance' and ur.revoked_at is null and (ur.company_id is null or ur.company_id = c.id)))
union all select 11, 'information', 'reconciliation files already made (kept; the history is not changed)', (select count(*)::text from payroll_run_exports)
union all select 12, 'review', 'waiting Annual Leave requests whose balance on record covers the days but has no current HR confirmation (after install each is held for HR to confirm; nothing is deleted, the employee''s input and earlier reviews stay)',
       (select count(*)::text from leave_requests lr where lr.deleted_at is null and lr.leave_type_code = 'annual' and lr.status in ('submitted', 'pending_approval')
          and (select coalesce(sum(l.amount_days), 0) from leave_ledger l where l.employee_id = lr.employee_id and l.leave_type_code = 'annual') >= lr.total_days
          and public.leave_annual_confirmation_state(lr.employee_id) ->> 'state' <> 'confirmed')
union all select 13, 'review', 'people with a waiting Annual Leave request and no current HR confirmation (HR confirms on the Leave tab, Confirm leave balances)',
       (select count(distinct lr.employee_id)::text from leave_requests lr where lr.deleted_at is null and lr.leave_type_code = 'annual' and lr.status in ('submitted', 'pending_approval')
          and public.leave_annual_confirmation_state(lr.employee_id) ->> 'state' <> 'confirmed')
union all select 14, 'review', 'active people with an Annual Leave ledger and no current confirmation at all (their next final approval waits for HR; this file confirms nothing and backfills nothing)',
       (select count(distinct l.employee_id)::text from leave_ledger l join employees e on e.id = l.employee_id and e.deleted_at is null and e.employment_status <> 'terminated'
         where l.leave_type_code = 'annual' and not exists (select 1 from leave_balance_confirmations c where c.employee_id = l.employee_id and c.leave_kind = 'annual' and c.status = 'current'))
union all select 15, 'review', 'active CEO or CTO grants for all companies: their own leave is processed at once only with a current confirmation after install',
       (select count(distinct ur.user_id)::text from user_roles ur where ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null)
union all select 16, 'information', 'leave_ledger_integrity_guard and leave_advance_recheck are replaced as a whole (same signatures, same triggers); a request mid-approval when the file runs simply meets the new rule on its next decision', 'info'
order by 1;
