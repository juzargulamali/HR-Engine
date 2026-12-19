-- READ-ONLY. Run in the SQL Editor BEFORE migration 20270124000100 (commercial authority). Changes nothing. Send the result back to the reviewer.
-- It lists (A) the people who currently hold an active founder grant per company, so the owner can choose the two commercial authorities, (B) companies that
-- have Sales grants (each needs one authority before migration 20270124000200 will apply), (C) how many enquiries carry a value or a PO reference today
-- (the rows that become private to their owner and the authorities), and (D) the preservation baseline to compare after the change.
select 'A founder grants' as section, c.legal_name, p.email, p.is_active as profile_active, g.capabilities
from crm_company_grants g join companies c on c.id = g.company_id join profiles p on p.id = g.user_id
where g.revoked_at is null and 'founder' = any (g.capabilities) order by c.legal_name, p.email;

select 'B companies with Sales grants' as section, c.legal_name, count(*) filter (where g.revoked_at is null) as active_grants
from crm_company_grants g join companies c on c.id = g.company_id group by c.legal_name order by c.legal_name;

select 'C enquiries holding commercial data' as section, c.legal_name,
       count(*) as enquiries,
       count(*) filter (where o.value is not null) as with_value,
       count(*) filter (where o.evidence_reference is not null) as with_po_reference,
       count(*) filter (where o.owner_id is null) as without_owner
from crm_opportunities o join companies c on c.id = o.company_id group by c.legal_name order by c.legal_name;

select 'D baseline counts' as section,
       (select count(*) from crm_opportunities) as enquiries, (select count(*) from crm_files) as files, (select count(*) from crm_proposals) as proposals,
       (select count(*) from crm_quotations) as quotations, (select count(*) from crm_closures) as closures, (select count(*) from crm_audit_log) as audit_rows;

select 'E already installed' as section, to_regclass('public.crm_commercial_authorities') is not null as authority_table, to_regprocedure('public.crm_can_view_commercial(uuid)') is not null as helper;
