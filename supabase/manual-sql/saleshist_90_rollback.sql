-- RECOVERY for 20270126001900_sales_file_and_approval_history. Stops the recording: removes the checklist trigger and its function and restores the previous
-- crm_quote_request_approval (20270111000100). NOTHING RECORDED IS DELETED: crm_file_request_history and the timeline entries stay readable. Changes made while it is rolled back
-- are not recorded and are not filled in later. The new web build still reads the table, so it keeps working. Re-apply the migration to record again. One transaction, safe twice.
begin;
drop trigger if exists crm_file_requests_history on crm_file_requests;
drop function if exists crm_file_request_history_record();
create or replace function crm_quote_request_approval(p_proposal uuid) returns uuid
language plpgsql security definer
set search_path = public
as $$
declare q crm_quotations; v_hash text; v_id uuid;
begin
  q := crm_quote_load_editable(p_proposal);
  -- An approval is bound to the exact version: a draft that still carries inherited terms is not a version that can go out (20270111000100).
  if crm_quote_terms_need_review(q.terms_label, q.terms) then
    raise exception 'Replace the terms carried over into this draft with the current estimate format before requesting approval (estimate page, Details step). Nothing was changed' using errcode = '23514';
  end if;
  v_hash := crm_quote_content_hash(p_proposal);
  update crm_approvals set state = 'changes_requested', decided_by = auth.uid(), decided_at = now(),
         instruction = 'Withdrawn automatically: the quotation changed after approval was requested'
   where proposal_id = p_proposal and state = 'pending' and quote_content_hash is distinct from v_hash;
  v_id := crm_request_approval(q.opportunity_id, p_proposal);
  update crm_approvals set quote_content_hash = v_hash where id = v_id;
  return v_id;
end;
$$;
commit;
