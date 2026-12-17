-- READ-ONLY preflight for 20270122000200_hr_suggestions_scope. Changes nothing. Run before the migration. 'information' rows are counts only, never a pass or fail.
select 1 as row_no, 'check' as kind, '#124 row 56 installed (pay_session_active() exists)' as check_name,
       case when to_regprocedure('public.pay_session_active()') is not null then 'OK' else 'MISSING: install 20270120000100 first, then stop and ask' end as result
union all select 2, 'information', 'AI suggestions by status (draft / authorized / rejected)', (select count(*) filter (where status='draft') from public.ai_drafts)||' / '||(select count(*) filter (where status='authorized') from public.ai_drafts)||' / '||(select count(*) filter (where status='rejected') from public.ai_drafts)
union all select 3, 'information', 'already installed? (scope policy present)', case when exists (select 1 from pg_policies where tablename='ai_drafts' and policyname='ai_drafts_hr_scope_select') then 'yes (re-apply is safe)' else 'not yet' end
order by 1;
