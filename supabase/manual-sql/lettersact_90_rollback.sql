-- EMERGENCY REVERSAL of 20270122000800. RISK: after this file a DEACTIVATED HR Admin, CEO, CTO or employee whose session token has not expired can again read letter
-- FILES their role reaches (and a deactivated HR Admin can again store and delete them). Run only deliberately; the default recovery is to re-apply the migration
-- (idempotent, keeps the protection). Never run hosted by Claude.
-- EXACT STATE AFTER THIS FILE = the state before the migration: the four permissive letters policies as they were; no restrictive policy on storage.objects.
-- No file, letter, role or profile is touched. One transaction, safe to run twice.
begin;
drop policy if exists letters_active_session on storage.objects;
commit;
