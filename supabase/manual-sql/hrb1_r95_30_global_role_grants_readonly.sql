-- HR Batch 1 R0E: READ-ONLY list of every ACTIVE role grant that names no company. Changes nothing. Usable before or after the migration.
-- 'ALL COMPANIES' rows apply to every company, including companies added later. Who may hold a global executive, HR or Finance role is
-- an owner decision: review each row and revoke in People & Access what should not be global. 'COUNTRY ONLY' rows give no company
-- access (a country describes responsibility; access needs named companies).
select ur.role::text as role,
       case when ur.country_code is null then 'ALL COMPANIES' else 'COUNTRY ONLY (' || ur.country_code || '): no company access until companies are named' end as scope,
       coalesce(pr.full_name, pr.email, ur.user_id::text) as holder,
       pr.email as holder_email,
       (pr.is_active and pr.account_status <> 'deactivated') as account_active,
       ur.company_id,
       ur.country_code,
       ur.granted_at,
       coalesce(gb.full_name, gb.email, case when ur.granted_by is null then 'not recorded (owner SQL or service key)' else ur.granted_by::text end) as granted_by,
       (ur.granted_by = ur.user_id) as granted_to_self,
       ur.id as grant_id
from user_roles ur
left join profiles pr on pr.id = ur.user_id
left join profiles gb on gb.id = ur.granted_by
where ur.revoked_at is null and ur.company_id is null
order by case ur.role::text when 'sys_admin' then 1 when 'ceo' then 2 when 'cto' then 3 when 'hr_admin' then 4 when 'finance' then 5 else 6 end, holder;
