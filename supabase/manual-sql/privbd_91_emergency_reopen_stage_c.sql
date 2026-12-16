-- EMERGENCY REVERSAL of Stage C (it RESTORES direct reads). WRITES (one table's SELECT privilege; no row is touched). THIS RE-OPENS THE EXPOSURE.
-- It lets every signed-in user whose row policy shows an employee row (HR Admin, System Administrator, Finance, CEO, CTO, the line manager, the employee) read personal e-mail, personal phone and date of birth
-- through the data API again. It is NOT the recovery path. Use it only to restore service to a web build that reads those columns directly (main or draft #121) when you cannot deploy this branch's web build,
-- and only with the owner's decision. It never grants anything to anonymous visitors (they were never meant to read employees; row security already refused them).
-- THE DEFAULT RECOVERY KEEPS THE PROTECTION: re-apply migration 20270119000300 (idempotent) and deploy the web build of this branch; privacy is not complete while this file's effect is in place
-- (privbd_20_verify_readonly.sql then reports "PRIVACY COMPLETE: NO").
-- After running: privbd_05_preservation_check_readonly.sql must match your BEFORE snapshot (no data changes).
begin;
grant select on table public.employees to authenticated;
commit;
