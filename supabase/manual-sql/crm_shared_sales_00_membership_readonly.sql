-- READ-ONLY. Changes nothing. Run in the SQL Editor BEFORE or AFTER the file-pilot migrations; the answer does not depend on them.
--
-- PR #132 keeps reading of enquiries and commercial material exactly as it already is in main: every ACTIVE Sales member of a company (an unrevoked crm_company_grants row
-- for an active profile; an empty capabilities list is an ordinary salesperson) reads that company's enquiries, files, proposals, quotations and payment terms. No grant is
-- created or changed by the migrations. This query tells the owner WHICH memberships that rule covers today, so any support-only grant can be reviewed before rollout.
-- It returns counts and capability patterns only: no names, no e-mail addresses, no ids.
--
-- Pattern meanings:  founder = founder grant;  salesperson = no capabilities;  delegate = only support capabilities (assign_owner, confirm_availability, manage_*, view_audit,
-- reopen_closed) and no founder: these people can read commercial material today. If any delegate is not a Sales colleague, the owner decides whether to revoke the grant
-- (the one decision this check can raise); nothing in the migrations depends on it.
with active as (
  select g.company_id, g.user_id, g.capabilities,
         case when 'founder' = any (g.capabilities) then 'founder'
              when cardinality(g.capabilities) = 0 then 'salesperson'
              else 'delegate' end as pattern
  from crm_company_grants g join profiles p on p.id = g.user_id and p.is_active
  where g.revoked_at is null)
select 'A active Sales memberships by company and pattern' as section, c.legal_name, a.pattern, count(*) as members,
       count(*) filter (where exists (select 1 from proj_company_grants pg where pg.user_id = a.user_id and pg.company_id = a.company_id and pg.revoked_at is null)) as also_hold_a_projects_grant
from active a join companies c on c.id = a.company_id group by c.legal_name, a.pattern order by c.legal_name, a.pattern;

select 'B delegate capability sets (these members already read commercial material)' as section, c.legal_name, g.capabilities, count(*) as members
from crm_company_grants g join profiles p on p.id = g.user_id and p.is_active join companies c on c.id = g.company_id
where g.revoked_at is null and cardinality(g.capabilities) > 0 and not ('founder' = any (g.capabilities))
group by c.legal_name, g.capabilities order by c.legal_name;

select 'C inactive or revoked (read nothing)' as section, c.legal_name,
       count(*) filter (where g.revoked_at is not null) as revoked_grants,
       count(*) filter (where g.revoked_at is null and not p.is_active) as inactive_accounts
from crm_company_grants g join profiles p on p.id = g.user_id join companies c on c.id = g.company_id group by c.legal_name order by c.legal_name;

select 'D what is readable' as section, c.legal_name, count(distinct o.id) as enquiries, count(distinct f.id) filter (where f.deleted_at is null) as files, count(distinct pr.id) as proposals
from companies c left join crm_opportunities o on o.company_id = c.id left join crm_files f on f.opportunity_id = o.id left join crm_proposals pr on pr.opportunity_id = o.id
group by c.legal_name order by c.legal_name;
