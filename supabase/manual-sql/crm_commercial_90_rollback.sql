-- WRITES. GUARDED ROLLBACK of migrations 20270124000200 and 20270124000300. READ THIS BEFORE RUNNING.
--
-- THIS WIDENS ACCESS: it restores the company-wide read rule, so every person with a Sales grant can again read the value, PO reference, files, quotations,
-- closure and audit rows of every enquiry in their company. Run it only to recover from a fault in the new rule, then re-apply the migration as soon as it is fixed.
-- It does not delete or rewrite any data, history or designation. It refuses to run unless the confirmation below is changed on purpose.
begin;   -- one transaction: if the confirmation below stops the script, NOTHING is changed (also under a runner that continues after an error)
do $$
declare v_confirm text := 'NO';   -- change to: YES-WIDEN-ACCESS
begin
  if v_confirm <> 'YES-WIDEN-ACCESS' then raise exception 'Rollback not confirmed. It restores company-wide commercial access. Edit v_confirm only if that is intended.'; end if;
end $$;

-- The view stays (crm_enquiry_list reads through it) but stops filtering: every Sales grant holder of the company sees the columns again.
create or replace view crm_opportunity_commercial with (security_invoker = false) as
  select o.id, o.company_id, o.owner_id, o.currency, o.value, o.budget_note, o.payment_terms, o.evidence_type, o.evidence_reference, o.evidence_date
  from crm_opportunities o where crm_has_access(o.company_id);
grant select on table crm_opportunities to authenticated;      -- restores the column privileges (all columns)
do $$
declare t text;
begin
  foreach t in array array['crm_files','crm_proposals','crm_approvals','crm_closures','crm_zoho_references','crm_quotations','crm_quotation_snapshots','crm_quotation_sections','crm_quotation_lines','crm_estimate_sends'] loop
    execute format('drop policy if exists %I on %I', t || '_select', t);
    execute format('create policy %I on %I for select using (crm_has_access(company_id))', t || '_select', t);
  end loop;
end $$;
drop policy if exists crm_opportunity_events_select on crm_opportunity_events;
create policy crm_opportunity_events_select on crm_opportunity_events for select using (crm_has_access(company_id));
drop policy if exists crm_audit_log_select on crm_audit_log;
create policy crm_audit_log_select on crm_audit_log for select
  using ((company_id is not null and crm_has_capability(company_id, 'view_audit')) or (company_id is null and crm_is_any_founder()));
drop trigger if exists crm_files_commercial_guard on crm_files;
drop trigger if exists crm_upload_intents_commercial_guard on crm_upload_intents;
drop trigger if exists crm_owner_change_guard on crm_opportunities;
-- Project file guard (20270124000300): removing it re-allows deleting a referenced file. Keep it unless it is the fault.
-- drop trigger if exists proj_files_reference_guard on proj_files;
commit;
