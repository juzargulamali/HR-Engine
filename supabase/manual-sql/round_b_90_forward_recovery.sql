-- Round B (rows 117 to 119). CHANGES THE DATABASE. Forward recovery once expenses exist: nothing is deleted and no table or history is dropped.
-- The one switch lets the older Submit button send an unclassified claim again (its old approval route). Use it only if the new web build must be withdrawn.
-- Expenses already entered keep their own route, records and protections either way: they cannot be sent down the old route, deleted, paid twice or added to payroll twice.
-- To turn the rule back on, set classification_required = true. Run only after the preservation file, during a write pause.
-- Never replay row 93 or an older switch-off, and never use the row 111 pause or resume files on this schema.
begin;
-- update public.expense_settings set classification_required = false;
commit;
