-- Round B (rows 117 to 119). CHANGES THE DATABASE. Turns the classification rule back on after round_b_90_forward_recovery.sql.
-- Run once the web build that has the expense screens is live again. Nothing else changes: claims sent on the old route while the rule was off
-- stay on that route and finish there; drafts not yet sent are held until they are given a job or company.
-- Afterwards run round_b_20_verify_readonly.sql: every row must say OK.
begin;
update public.expense_settings set classification_required = true where not classification_required;
commit;
select classification_required from public.expense_settings;
