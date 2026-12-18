-- Letters storage: a DEACTIVATED signed-in session no longer reads, stores or deletes letter FILES. Additive, idempotent, ONE transaction.
-- Found in the Session A pilot (follow-up). The `letters` bucket policies (letters_select, letters_select_ceo, letters_write, letters_delete; the employee branch of
-- letters_select was narrowed by 20261216000800) decide by has_role() / current_employee_id() only, and neither looks at account status. So a deactivated HR Admin,
-- CEO, CTO or employee whose session token had not yet expired could still read the stored file of any letter their role reaches (including a pending one for the
-- HR / CEO / CTO branches), and a deactivated HR Admin could still store and delete files. The letter ROW (generated_letters) was already hidden from such a session
-- (by the restrictive inactive_session_read policy on employees, 20270122000300), so only the stored FILE was exposed. Reproduced on a populated local copy and by
-- packages/rls-tests/test/letters_inactive_session_storage.rls.test.ts before this change.
-- WHAT THIS CHANGES: ONE restrictive policy on storage.objects, letters_active_session, FOR ALL commands, that applies ONLY to bucket_id = 'letters' and requires
--   public.pay_session_active() (the existing active-caller test from 20270120000100: true only for a signed-in session whose profile is active and not deactivated;
--   false for anon). Because it is RESTRICTIVE it is ANDed with every existing permissive policy, so no role, company, folder or issue-state rule changes and
--   nothing existing is dropped or edited. For every other bucket the predicate is a CASE that returns true without calling the helper.
-- WHAT DOES NOT CHANGE: the four permissive letters policies, generated_letters policies, templates, approvals, every other bucket (employee-documents,
--   identity-documents, insurance-documents and receipts have the same gap and are reported separately, deliberately NOT changed here), has_role(), pay_session_active().
-- NO-JWT / service-role access (migrations, the SQL editor, trusted server jobs using the service key) bypasses row security or has no auth.uid(), exactly as before.
-- DEPENDS ON 20270120000100 (pay_session_active()). Needs the letters bucket policies from 20260929000000 / 20261002000000 / 20261018000000 / 20261216000800 in place.
-- ROLLBACK (re-opens letter files to deactivated sessions): supabase/manual-sql/lettersact_90_rollback.sql
begin;
do $$ begin
  if to_regprocedure('public.pay_session_active()') is null then
    raise exception 'Install 20270120000100 (pay_session_active) first. Nothing was changed.';
  end if;
end $$;

drop policy if exists letters_active_session on storage.objects;
create policy letters_active_session on storage.objects as restrictive for all
  using (case when bucket_id = 'letters' then public.pay_session_active() else true end)
  with check (case when bucket_id = 'letters' then public.pay_session_active() else true end);

commit;
