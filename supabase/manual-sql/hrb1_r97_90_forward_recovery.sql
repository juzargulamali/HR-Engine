-- HR Batch 1, row 97: FORWARD RECOVERY. CHANGES THE DATABASE. Owner-run, only if a part of migration 20270126000900 must be switched off.
-- It moves forward and FAILS CLOSED. It never puts an older, weaker body back: no unguarded release of a held payroll run, no download for HR
-- Admin or a company-only CEO or CTO, no final deduction on an unconfirmed Annual balance.
-- What it does (one transaction; running it twice changes nothing more):
--   1. withdraws the request, decision, view and list of an exception from signed-in people. The app then says the exception could not be
--      requested or decided. A held run STAYS held: the release trigger on leave_pay_findings stays, so Finance cannot release by the old route either.
--      Findings already released by an approved exception stay released. Every exception record stays.
--   2. withdraws payroll_reconciliation_export from signed-in people. The app says the file could not be made. Nobody, Finance and the founders
--      included, can make a new file until a new migration restores it; files already made stay readable by the same rule.
-- What it leaves in place, and why:
--   * the exception table, its rows, its guard and audit triggers, and the founder and download-rule helpers: nothing created since installation is deleted;
--   * the release trigger (without it a held run could be released from a reason alone again);
--   * provisional Annual Leave (decision 6): putting the old leave_advance_recheck or ledger guard back would allow the final deduction on an
--     unconfirmed balance again. If that rule itself must change, it is a new migration, with the owner's decision.
-- Verify: hrb1_r97_20_verify_readonly.sql rows 3 and 12 say WITHDRAWN. Rows of the earlier verify files that name a reconciliation export grant say so too.
begin;
revoke all on function public.payroll_release_exception_request(uuid, text) from public, anon, authenticated;
revoke all on function public.payroll_release_exception_decide(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.payroll_release_exception_view(uuid) from public, anon, authenticated;
revoke all on function public.payroll_release_exception_list() from public, anon, authenticated;
revoke all on function public.payroll_reconciliation_export(uuid) from public, anon, authenticated;
commit;
