-- HR Batch 1, row 96 part A (final settlement statement): FORWARD RECOVERY. CHANGES THE DATABASE (access to seven functions only). Owner-run, only if the
-- settlement statement must be switched off.
-- WHAT IT DOES: withdraws the right of signed-in people to call the seven settlement functions. The final settlement card on a leaver's Compensation tab then
--   says it could not load. Nobody can read, save, check, approve or reopen a statement, or record a method validation, until access is restored.
-- WHAT IT DOES NOT DO: it deletes nothing and rewrites nothing. Every saved statement version and every method validation recorded since the migration stays
--   exactly as saved (two tables, both without API access before and after). It restores no older function body: part A replaced none. It does not touch
--   part B (payroll and claims) of the same migration, leave, payroll, claims, loans or any other table.
-- AFTER IT: hrb1_r96a_20 row 5 says FAIL by design; every other row still says PASS.
-- TO RESTORE: run migration 20270126000800 again (it is idempotent and grants the seven functions back), then hrb1_r96a_20.
-- It refuses, changing nothing, when part A is not fully installed (run hrb1_r96a_00). Safe to run twice. One transaction.
begin;

do $recovery$
declare
  v_missing text;
begin
  select string_agg(x.sig, ', ') into v_missing
  from (values ('public.final_settlement_view(uuid)'), ('public.final_settlement_save(uuid, text, text)'), ('public.final_settlement_finance_check(uuid, text)'),
               ('public.final_settlement_approve(uuid)'), ('public.final_settlement_reopen(uuid, text)'),
               ('public.settlement_method_validation_record(uuid, text, text, boolean, text, text, text, numeric, date, text, text, date)'),
               ('public.settlement_method_validation_withdraw(uuid, text)')) x(sig)
  where to_regprocedure(x.sig) is null;
  if v_missing is not null or to_regclass('public.final_settlement_statements') is null or to_regclass('public.settlement_method_validations') is null then
    raise exception 'Row 96 part A is not fully installed (missing: %). Nothing was changed. Run hrb1_r96a_00_preflight_readonly.sql.', coalesce(v_missing, 'a table');
  end if;
end;
$recovery$;

revoke all on function public.final_settlement_view(uuid) from public, anon, authenticated;
revoke all on function public.final_settlement_save(uuid, text, text) from public, anon, authenticated;
revoke all on function public.final_settlement_finance_check(uuid, text) from public, anon, authenticated;
revoke all on function public.final_settlement_approve(uuid) from public, anon, authenticated;
revoke all on function public.final_settlement_reopen(uuid, text) from public, anon, authenticated;
revoke all on function public.settlement_method_validation_record(uuid, text, text, boolean, text, text, text, numeric, date, text, text, date) from public, anon, authenticated;
revoke all on function public.settlement_method_validation_withdraw(uuid, text) from public, anon, authenticated;

commit;
