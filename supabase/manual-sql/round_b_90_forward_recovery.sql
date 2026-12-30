-- Round B (rows 117 to 119). CHANGES THE DATABASE. Forward recovery once expenses exist: nothing is deleted and no table or history is dropped.
-- Use it ONLY if the new web build must be withdrawn and the older Submit button has to work again.
-- What it does: one switch (expense_settings.classification_required) is turned off, so the older Submit can send a claim that says no job or company,
-- on the old approval route. Expenses already entered keep their own route, records and protections: they cannot be sent down the old route, deleted,
-- paid twice or added to payroll twice.
--
-- HOW TO RUN (in this order)
--   1. Run round_b_05_preservation_readonly.sql and save its output. Pause data entry.
--   2. In this file, change NOT CONFIRMED (one place, below) to WITHDRAW NEW EXPENSE SCREENS. Run the whole file.
--      Run as it is, unchanged, it stops with an error and changes nothing.
--   3. The last result must show classification_required = false. Then withdraw the web build.
--   4. To turn the rule on again after the new build is back: run round_b_91_restore_classification.sql.
-- Never replay row 93 or an older switch-off, and never use the row 111 pause or resume files on this schema.
begin;
do $guard$
declare
  confirmation constant text := 'NOT CONFIRMED';
  changed integer;
begin
  if confirmation <> 'WITHDRAW NEW EXPENSE SCREENS' then
    raise exception 'Nothing was changed. Read the steps at the top of this file, then replace NOT CONFIRMED.';
  end if;
  update public.expense_settings set classification_required = false where classification_required;
  get diagnostics changed = row_count;
  if changed <> 1 then
    raise exception 'Nothing was changed: the switch is already off, or expense_settings is not as expected.';
  end if;
end
$guard$;
commit;
select classification_required from public.expense_settings;
