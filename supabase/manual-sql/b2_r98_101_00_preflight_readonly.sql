-- Batch 2, rows 98 to 101 (handover authority, commercial decision guard, equipment single demand, warehouse scope and transfer receipt): READ-ONLY preflight. Changes nothing.
-- Run it before migrations 20270126001000, 20270126001100, 20270126001200 and 20270126001300, in that order. 'check' rows must say OK; a row that says STOP means apply nothing.
-- 'review' rows are not stop conditions: they say what the new rules will meet in the data. Nothing here is changed, merged or removed by the migrations: no backfill, no mass merge.
select 1 as row_no, 'check' as kind, 'the baseline is installed: rows 93 to 97 (policy closeout) and R0A (approval decision identity)' as check_name,
       case when to_regprocedure('public.payroll_release_exception_request(uuid, text)') is not null and to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null
            then 'OK' else 'STOP: install rows 93 to 97 and R0A first (docs/launch-refinement-install-order.md)' end as result
union all select 2, 'check', 'the tables and functions rows 98 to 101 replace exist (Sales, Projects and Inventory are installed)',
       case when to_regclass('public.proj_handovers') is not null and to_regclass('public.crm_approvals') is not null and to_regclass('public.inv_requests') is not null
                 and to_regclass('public.inv_request_lines') is not null and to_regclass('public.inv_reservations') is not null and to_regclass('public.inv_transfers') is not null
                 and to_regprocedure('public.proj_lock_handover(uuid)') is not null and to_regprocedure('public.crm_decide_approval(uuid, text, text)') is not null
                 and to_regprocedure('public.proj_dp_release(uuid, uuid[])') is not null and to_regprocedure('public.inv_transfer_receive(uuid, uuid, text, jsonb, text)') is not null
            then 'OK' else 'STOP: an earlier Sales, Projects or Inventory migration is missing' end
union all select 3, 'information', 'rows 98 to 101 already installed (a repeat is safe: every statement is create or replace or if not exists)',
       (to_regprocedure('public.proj_dp_declare_same(uuid, uuid, jsonb)') is not null)::text
union all select 4, 'review', 'handovers waiting on a person (submitted or with a PM): from now on the Sales founder of the company can also read, resubmit and withdraw them',
       (select count(*)::text from proj_handovers where status in ('submitted', 'pm_assigned', 'clarification_requested'))
union all select 5, 'review', 'commercial approvals still pending (a second, different decision on the same one is refused from now on)',
       (select count(*)::text from crm_approvals where state = 'pending')
union all select 6, 'review', 'Tracker hardware lines already released that share an item with an imported Sales request line on the same project (possible doubled demand; the migration does NOT merge or remove anything: the owner or PM uses "Declare same" where it really is one requirement)',
       (select count(*)::text from proj_dp_lines l join proj_dp_items i on i.id = l.item_id
         where l.section = 'hardware' and l.inv_item_id is not null and l.removed_at is null and i.source_key like 'tech:%'
           and exists (select 1 from inv_requests q join inv_request_lines rl on rl.request_id = q.id
               where q.project_id = l.project_id and q.source = 'sales_handover' and rl.item_id = l.inv_item_id and rl.status <> 'cancelled'))
union all select 7, 'review', 'project equipment requests in progress whose every line is cancelled (shown as in progress; they settle the next time a line or a return changes)',
       (select count(*)::text from inv_requests q where q.kind = 'project' and q.status = 'in_progress'
          and not exists (select 1 from inv_request_lines l where l.request_id = q.id and l.status <> 'cancelled'))
union all select 8, 'review', 'warehouse transfers on the way now (receiving needs an explicit list or "everything" from now on; the web build sends it)',
       (select count(*)::text from inv_transfers where status = 'in_transit')
union all select 9, 'review', 'project units recorded as missing (finding one now closes its project reservation once)',
       (select count(*)::text from inv_units where lifecycle = 'missing' and custody_kind = 'project')
union all select 10, 'check', 'founder binding: exactly one ACTIVE GLOBAL CEO (no company, no country) with an active account (an empty database with no role grants is fine: there is nobody to bind)',
       case when not exists (select 1 from user_roles where revoked_at is null) then 'OK (nothing to bind)'
            when (select count(*) from user_roles r join profiles p on p.id = r.user_id and p.account_status = 'active' where r.role = 'ceo' and r.revoked_at is null and r.company_id is null and r.country_code is null) = 1
             and (select count(*) from user_roles where role = 'ceo' and revoked_at is null and company_id is null and country_code is null) = 1 then 'OK'
            else 'STOP: found ' || (select count(*) from user_roles where role = 'ceo' and revoked_at is null and company_id is null and country_code is null)::text
                 || ' active global CEO grant(s) (or the holder is not active). Resolve with the owner before installing: the install refuses to bind a missing, doubled or ambiguous post' end
union all select 11, 'check', 'founder binding: exactly one ACTIVE GLOBAL CTO (no company, no country) with an active account',
       case when not exists (select 1 from user_roles where revoked_at is null) then 'OK (nothing to bind)'
            when (select count(*) from user_roles r join profiles p on p.id = r.user_id and p.account_status = 'active' where r.role = 'cto' and r.revoked_at is null and r.company_id is null and r.country_code is null) = 1
             and (select count(*) from user_roles where role = 'cto' and revoked_at is null and company_id is null and country_code is null) = 1 then 'OK'
            else 'STOP: found ' || (select count(*) from user_roles where role = 'cto' and revoked_at is null and company_id is null and country_code is null)::text
                 || ' active global CTO grant(s) (or the holder is not active). Resolve with the owner before installing' end
union all select 12, 'check', 'founder binding: the same account does not hold both posts and neither holder is a duplicate of the other (ambiguous)',
       case when exists (select 1 from user_roles a join user_roles b on b.user_id = a.user_id and b.role = 'cto' and b.revoked_at is null and b.company_id is null and b.country_code is null
                          where a.role = 'ceo' and a.revoked_at is null and a.company_id is null and a.country_code is null)
            then 'STOP: one account holds both global posts' else 'OK' end
union all select 13, 'review', 'THE ACCOUNT THE INSTALL WILL BIND AS GLOBAL CEO (the owner confirms this is the intended person; nothing is hard-coded)',
       coalesce((select string_agg(u.email, ', ') from user_roles r join auth.users u on u.id = r.user_id where r.role = 'ceo' and r.revoked_at is null and r.company_id is null and r.country_code is null), 'none')
union all select 14, 'review', 'THE ACCOUNT THE INSTALL WILL BIND AS GLOBAL CTO (the owner confirms this is the intended person)',
       coalesce((select string_agg(u.email, ', ') from user_roles r join auth.users u on u.id = r.user_id where r.role = 'cto' and r.revoked_at is null and r.company_id is null and r.country_code is null), 'none')
union all select 15, 'review', 'historical duplicate ACTIVE grants (same person, role, company and country): left exactly as they are; from now on a new identical grant is refused and two at the same moment leave one',
       (select count(*)::text from (select 1 from user_roles where revoked_at is null group by user_id, role, company_id, country_code having count(*) > 1) d)
union all select 16, 'review', 'scoped country CEO or CTO appointments that exist now (kept; a country title never confers a global right)',
       (select count(*)::text from user_roles where role in ('ceo', 'cto') and revoked_at is null and company_id is not null)
union all select 17, 'information', 'the installing role may add the account-deletion guard on auth.users (if false the install keeps going with a warning and the profile, employee and role guards still apply; the owner then adds that guard with the owner recovery file)',
       has_table_privilege(current_user, 'auth.users', 'trigger')::text
order by 1;
