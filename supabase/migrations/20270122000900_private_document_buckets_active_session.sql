-- Private HR document buckets: a DEACTIVATED signed-in session no longer reads, stores, changes or deletes files in employee-documents, identity-documents,
-- insurance-documents and receipts. Additive, idempotent, ONE transaction. Follow-up to 20270122000800 (which did the same for the letters bucket and is NOT changed).
-- CONFIRMED, not inferred: on reviewed head 5d919826 packages/rls-tests/test/private_buckets_inactive_session_storage.rls.test.ts failed for all four buckets. The same
-- identity (same user id, grants, employee link) read its permitted file before AND after only its profile was deactivated (employee own folder, HR Admin of the company,
-- Finance of the company for receipts), and a deactivated HR Admin (the owning employee for receipts) still inserted, changed and deleted files. Their policies test
-- has_role() / current_employee_id() only, and neither looks at account status.
-- WHAT THIS CHANGES: ONE restrictive policy on storage.objects, private_documents_active_session, FOR ALL commands, conditional on the EXACT four bucket ids, requiring
--   public.pay_session_active() (existing helper, 20270120000100; false for anon) in BOTH USING and WITH CHECK. RESTRICTIVE = ANDed with every existing permissive policy, so no
--   role, company, folder, ownership or Finance rule changes and nothing is dropped or edited. For any other bucket the CASE returns true without calling the helper.
-- WHAT DOES NOT CHANGE: the 16 permissive policies of these buckets, the letters bucket and letters_active_session, grants, bucket visibility and settings, signed-link
--   lifetimes, file data, has_role(), pay_session_active(), every table and module. Trusted no-JWT / service-role access is unconstrained exactly as before.
-- DEPENDS ON 20270120000100 (pay_session_active()). Independent of 20270122000800 (either order; each has its own rollback).
-- ROLLBACK (re-opens these four buckets to deactivated sessions): supabase/manual-sql/privdocs_90_rollback.sql
begin;
do $$ begin
  if to_regprocedure('public.pay_session_active()') is null then
    raise exception 'Install 20270120000100 (pay_session_active) first. Nothing was changed.';
  end if;
end $$;

drop policy if exists private_documents_active_session on storage.objects;
create policy private_documents_active_session on storage.objects as restrictive for all
  using (case when bucket_id in ('employee-documents', 'identity-documents', 'insurance-documents', 'receipts') then public.pay_session_active() else true end)
  with check (case when bucket_id in ('employee-documents', 'identity-documents', 'insurance-documents', 'receipts') then public.pay_session_active() else true end);

commit;
