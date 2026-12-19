-- READ-ONLY. Changes nothing. One result set. Run in the SQL Editor before or after the file-pilot migrations; the answer does not depend on them.
--
-- WHAT MAIN ALREADY DOES (nothing here changes it): every ACTIVE holder of a Sales grant (an unrevoked crm_company_grants row on an active profile; an empty capability list
-- is an ordinary salesperson) READS that company's enquiries, files, proposals, quotations and payment terms (crm_has_access). The same holder can also start an upload and add
-- a link on any enquiry of the company (crm_create_upload_intent, crm_register_file need only crm_has_access). Removing a file and saving the checklist need the owner or a
-- founder. So a grant holder is NOT read-only today, and the pilot never calls them read-only.
--
-- GRANT versus JOB FUNCTION: a grant says what the system allows; the HR record says what the person does. "hr_department_sales" is true when an active HR employee record in
-- the same company sits in a department whose name contains 'sales' (case-insensitive). It is a hint from HR data, not proof; no account is reclassified by it.
--
-- Output columns: company, pattern, grant_holders, hr_department_sales, no_hr_record, other_department, also_projects_grant, owner_decision.
-- Counts only: no names, no e-mail addresses, no ids. Rows are per company and pattern; the last rows (kind = 'total') add the company totals.
-- Pattern meanings: founder = founder grant; salesperson = no capabilities; delegate = only support capabilities (assign_owner, confirm_availability, manage_*, view_audit,
-- reopen_closed) and no founder. owner_decision names the SMALLEST decision: it is raised only for a delegate or a grant holder with no Sales HR evidence, and the pilot stays
-- restricted to the people the owner confirms until it is answered. Nothing is revoked and no support capability is removed by this report or by the migrations.
with active as (
  select g.company_id, g.user_id, g.capabilities,
         case when 'founder' = any (g.capabilities) then 'founder'
              when cardinality(g.capabilities) = 0 then 'salesperson'
              else 'delegate' end as pattern
  from crm_company_grants g join profiles p on p.id = g.user_id and p.is_active
  where g.revoked_at is null),
classified as (
  select a.*,
         (select coalesce(bool_or(d.name ilike '%sales%'), false) from employees e join departments d on d.id = e.department_id
            where e.user_id = a.user_id and e.company_id = a.company_id and e.employment_status = 'active') as hr_sales,
         exists (select 1 from employees e where e.user_id = a.user_id and e.company_id = a.company_id and e.employment_status = 'active') as has_hr,
         exists (select 1 from proj_company_grants pg where pg.user_id = a.user_id and pg.company_id = a.company_id and pg.revoked_at is null) as projects_grant
  from active a),
rows_ as (
  select 'grants' as kind, c.legal_name as company, x.pattern, count(*) as grant_holders,
         count(*) filter (where x.hr_sales) as hr_department_sales,
         count(*) filter (where not x.has_hr) as no_hr_record,
         count(*) filter (where x.has_hr and not x.hr_sales) as other_department,
         count(*) filter (where x.projects_grant) as also_projects_grant,
         case when x.pattern = 'delegate' and count(*) filter (where not x.hr_sales) > 0
                then 'Confirm each support-only grant holder is a Sales colleague; if not, the owner decides whether to revoke that grant (the pilot stays restricted to confirmed people until then).'
              when count(*) filter (where not x.hr_sales) > 0
                then 'Some grant holders have no Sales HR evidence; the owner confirms them as Sales or leaves the pilot restricted to the confirmed ones.'
              else 'None: every grant holder of this pattern has Sales HR evidence.' end as owner_decision
  from classified x join companies c on c.id = x.company_id group by c.legal_name, x.pattern),
totals as (
  select 'total' as kind, c.legal_name as company, 'all patterns' as pattern, count(*) as grant_holders,
         count(*) filter (where x.hr_sales) as hr_department_sales, count(*) filter (where not x.has_hr) as no_hr_record, count(*) filter (where x.has_hr and not x.hr_sales) as other_department, count(*) filter (where x.projects_grant) as also_projects_grant,
         'Revoked grants and inactive accounts read nothing: ' || coalesce((select count(*) from crm_company_grants g2 join profiles p2 on p2.id = g2.user_id where g2.company_id = c.id and (g2.revoked_at is not null or not p2.is_active)), 0)::text || '.' as owner_decision
  from classified x join companies c on c.id = x.company_id group by c.id, c.legal_name)
select * from rows_ union all select * from totals order by company, kind, pattern;
