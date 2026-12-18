-- EMERGENCY REVERSAL of 20270122000900 ONLY. RISK: after this file a DEACTIVATED HR Admin, Finance user or employee whose session token has not expired can again read the files
-- their role or folder reaches in employee-documents, identity-documents, insurance-documents and receipts (identity documents and insurance cards included), and a deactivated
-- HR Admin (the owning employee for receipts) can again store, change and delete them. Run only deliberately; the default recovery is to re-apply the migration (idempotent,
-- keeps the protection). Never run hosted by Claude.
-- INDEPENDENT of every other sequence: it drops one policy. It does NOT touch the letters guard (20270122000800, lettersact_90_rollback.sql), pay_session_active() (row 56),
-- Stage C (row 55c), any Round 2 object, any permissive policy, grant, bucket, file or profile. One transaction, safe to run twice.
begin;
drop policy if exists private_documents_active_session on storage.objects;
commit;
