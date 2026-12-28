-- Sales history (migration 20270126001900): READ-ONLY preflight. Changes nothing. 'check' rows must say OK; a row that says STOP means do not apply.
select 1 as row_no, 'check' as kind, 'the enquiry checklist and the quotation approval functions are installed (20270124000600, 20270111000100, 20270126001100)' as check_name,
       case when to_regclass('public.crm_file_requests') is not null and to_regprocedure('public.crm_quote_request_approval(uuid)') is not null
                 and to_regprocedure('public.crm_quote_terms_need_review(text, jsonb)') is not null and to_regprocedure('public.crm_person_name(uuid)') is not null
                 and to_regprocedure('public.crm_quote_decide_approval(uuid, text, text, text)') is not null
            then 'OK' else 'STOP: an earlier Sales migration is missing (docs/launch-refinement-install-order.md)' end as result
union all select 2, 'information', 'already installed (a repeat is safe)', (to_regclass('public.crm_file_request_history') is not null)::text
union all select 3, 'review', 'checklist rows holding a file now: their EARLIER history is not known and is not invented', (select count(*)::text from crm_file_requests where file_id is not null)
union all select 4, 'review', 'approval requests waiting now (one whose quotation has changed is recorded when it is withdrawn, from now on)', (select count(*)::text from crm_approvals where state = 'pending')
order by 1;
