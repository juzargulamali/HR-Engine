-- HR Batch 1, R0D part B (Recovery Leave integrity): READ-ONLY verification. Changes nothing.
-- Run it after migration 20270126000600_hr_leave_ledger_integrity.sql (part B). One row per check: every row must say PASS.
-- If any row says FAIL: stop, keep the result, and report it. Do not run the forward-recovery file to "fix" a FAIL of rows 1 to 12
-- (that file only switches the new refusals off). Row 13 says which of the five rules are switched on; after a normal installation all five are.
-- Rows 15 to 18 are round 2: Recovery credits waiting for HR (on hold, or with no date) are not used by a booking and not expired.
with fns(sig, definer, api) as (values
  -- sig, runs as its owner (SECURITY DEFINER), signed-in people may call it
  ('public.hr_integrity_enabled(text)', true, true),
  ('public.hr_days_text(numeric)', false, true),
  ('public.recovery_ledger_guard()', false, false),
  ('public.recovery_is_scheduled_workday(text, date)', true, false),
  ('public.recovery_request_workdays(text, date, date, boolean, boolean)', true, false),
  ('public.recovery_break_evaluate(uuid, date, date, boolean, boolean, text, uuid)', true, false),
  ('public.recovery_break_covered(uuid[], numeric)', true, false),
  ('public.recovery_limit_guard()', true, false),
  ('public.recovery_limit_preview(date, date, boolean, boolean, text)', true, true),
  ('public.recovery_limit_for_request(uuid)', true, true),
  ('public.submit_leave_request_with_recovery_exception(text, date, date, boolean, boolean, numeric, text, text)', true, true),
  ('public.hr_decide_recovery_limit_exception(uuid, text, text)', true, true),
  ('public.recovery_credit_assert_hr(uuid)', true, false),
  ('public.hr_hold_recovery_credit(uuid, text)', true, true),
  ('public.hr_release_recovery_credit_hold(uuid, text)', true, true),
  ('public.hr_release_recovery_credit_hold_for_credit(uuid, text)', true, true),
  ('public.hr_extend_recovery_credit(uuid, date, text, text)', true, true),
  ('public.recovery_credit_lots(uuid)', true, true),
  ('public.recovery_credit_position(uuid)', true, false),
  ('public.recovery_waiting_message(text, numeric, numeric, numeric)', false, false),
  ('public.recovery_credit_summary(uuid)', true, true),
  ('public.recovery_usable_guard()', true, false),
  ('public.recovery_hold_absorb_refund()', true, false),
  ('public.hr_recovery_credits_waiting()', true, true),
  ('public.manager_confirm_leave_day_work(uuid, date, numeric, text)', true, true),
  ('public.manager_leave_day_work_list()', true, true),
  ('public.hr_decide_leave_day_review(uuid, date, text, text, text)', true, true),
  ('public.attendance_self_correction_guard()', true, false)
), f as (
  select fns.sig, fns.definer, fns.api, p.oid, p.prosecdef, coalesce(p.proconfig::text, '') as cfg, p.prosrc
  from fns left join pg_proc p on p.oid = to_regprocedure(fns.sig)
), tabs(name) as (values ('recovery_limit_exceptions'), ('recovery_credit_holds'), ('recovery_credit_extensions'), ('leave_day_work_confirmations')
), trg(name, tbl) as (values
  ('comp_day_ledger_integrity_guard', 'comp_day_ledger'), ('leave_requests_recovery_limit_before', 'leave_requests'), ('leave_requests_recovery_limit_after', 'leave_requests'),
  ('attendance_session_corrections_no_self', 'attendance_session_corrections'), ('attendance_sessions_no_self_close', 'attendance_sessions'),
  ('leave_requests_recovery_usable_before', 'leave_requests'), ('approvals_recovery_usable_guard', 'approvals'), ('comp_day_ledger_hold_absorb_refund', 'comp_day_ledger')
), rows as (
  select 1 as row_no, 'All 28 functions of part B exist' as item,
         (select count(*) from f where oid is null) = 0 as ok,
         coalesce((select 'missing: ' || string_agg(sig, '; ' order by sig) from f where oid is null), 'all present') as detail
  union all
  select 2, 'Every function has a fixed search path; each runs as its owner or as the caller exactly as designed',
         (select count(*) from f where oid is not null and (cfg not like '%search_path=public%' or prosecdef is distinct from definer)) = 0,
         coalesce((select 'wrong: ' || string_agg(sig, '; ' order by sig) from f where oid is not null and (cfg not like '%search_path=public%' or prosecdef is distinct from definer)), 'as designed')
  union all
  select 3, 'No function of part B can be called without signing in (anon), and none is open to PUBLIC',
         (select count(*) from f where oid is not null and (has_function_privilege('anon', oid, 'execute')
            or exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = f.oid), acldefault('f', (select proowner from pg_proc where oid = f.oid)))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))) = 0,
         coalesce((select 'open: ' || string_agg(sig, '; ' order by sig) from f where oid is not null and has_function_privilege('anon', oid, 'execute')), 'none open')
  union all
  select 4, 'Signed-in people can call exactly the functions meant for the app, and none of the internal ones',
         (select count(*) from f where oid is not null and has_function_privilege('authenticated', oid, 'execute') is distinct from api) = 0,
         coalesce((select 'wrong: ' || string_agg(sig, '; ' order by sig) from f where oid is not null and has_function_privilege('authenticated', oid, 'execute') is distinct from api), 'as designed')
  union all
  select 5, 'The eight triggers are in place and enabled',
         (select count(*) from trg where not exists (select 1 from pg_trigger t where t.tgname = trg.name and t.tgrelid = to_regclass('public.' || trg.tbl) and not t.tgisinternal and t.tgenabled = 'O')) = 0,
         coalesce((select 'missing or disabled: ' || string_agg(name, '; ' order by name) from trg where not exists (select 1 from pg_trigger t where t.tgname = trg.name and t.tgrelid = to_regclass('public.' || trg.tbl) and not t.tgisinternal and t.tgenabled = 'O')), 'all enabled')
  union all
  select 6, 'The Recovery ledger guard runs before every insert and update of a ledger row',
         exists (select 1 from pg_trigger t where t.tgname = 'comp_day_ledger_integrity_guard' and t.tgrelid = to_regclass('public.comp_day_ledger') and (t.tgtype & 2) = 2 and (t.tgtype & 4) = 4 and (t.tgtype & 16) = 16 and (t.tgtype & 1) = 1),
         'row-level, BEFORE INSERT OR UPDATE'
  union all
  select 7, 'The four new tables have row-level security on, and no API role can write to them directly',
         (select count(*) from tabs where to_regclass('public.' || name) is null
            or not (select relrowsecurity from pg_class where oid = to_regclass('public.' || name))
            or has_table_privilege('anon', 'public.' || name, 'select') or has_table_privilege('anon', 'public.' || name, 'insert')
            or has_table_privilege('authenticated', 'public.' || name, 'insert') or has_table_privilege('authenticated', 'public.' || name, 'update') or has_table_privilege('authenticated', 'public.' || name, 'delete')) = 0,
         'recovery_limit_exceptions, recovery_credit_holds, recovery_credit_extensions, leave_day_work_confirmations'
  union all
  select 8, 'The switch table cannot be read or written by any API role',
         to_regclass('public.hr_integrity_switches') is not null
           and not has_table_privilege('anon', 'public.hr_integrity_switches', 'select') and not has_table_privilege('authenticated', 'public.hr_integrity_switches', 'select')
           and not has_table_privilege('authenticated', 'public.hr_integrity_switches', 'update') and not has_table_privilege('authenticated', 'public.hr_integrity_switches', 'insert'),
         'hr_integrity_switches'
  union all
  select 9, 'A direct Recovery ledger entry is limited by policy to a reduction with a reason, by an HR Admin, never on their own record',
         exists (select 1 from pg_policy where polname = 'comp_ledger_insert_hr' and polrelid = to_regclass('public.comp_day_ledger') and polcmd = 'a'
                   and pg_get_expr(polwithcheck, polrelid) like '%days < %' and pg_get_expr(polwithcheck, polrelid) like '%current_employee_id()%' and pg_get_expr(polwithcheck, polrelid) like '%note%')
           and (select count(*) from pg_policy where polrelid = to_regclass('public.comp_day_ledger') and polcmd in ('a', '*')) = 1
           and (select count(*) from pg_policy where polrelid = to_regclass('public.comp_day_ledger') and polcmd in ('w', 'd')) = 0,
         'one insert policy, no update or delete policy'
  union all
  select 10, 'HR''s leave day review is the new definition (manager''s confirmation required, own leave refused) and still checks the evidence',
         coalesce((select prosrc like '%manager_confirmation_missing%' and prosrc like '%You cannot review work on your own leave%' and prosrc like '%evidence_token%' and prosrc like '%ldr_assert_hr%'
                   from f where sig = 'public.hr_decide_leave_day_review(uuid, date, text, text, text)'), false),
         'hr_decide_leave_day_review'
  union all
  select 11, 'R0A is untouched: no function of part B calls decide_leave_approval, approval_decide_internal or recovery_route_request',
         (select count(*) from f where oid is not null and prosrc ~* '(perform|select)\s+(public\.)?(decide_leave_approval|approval_decide_internal|recovery_route_request)\s*\(') = 0,
         'run r0a_20_verify_readonly.sql as well: it must still pass in full'
  union all
  select 12, 'Accrual and Recovery expiry are still OFF (this work changes neither switch)',
         (select count(*) from public.automation_job_settings where job_key in ('leave_accrual', 'comp_day_expiry') and not enabled) = 2
           and (select count(*) from public.automation_job_settings where enabled) = 0,
         coalesce((select string_agg(job_key || '=' || case when enabled then 'ON' else 'OFF' end, ', ' order by job_key) from public.automation_job_settings), 'no rows')
  union all
  select 13, 'The five rules of part B are present and switched on',
         (select count(*) from public.hr_integrity_switches where key in ('recovery_ledger_guard', 'recovery_limits', 'leave_day_manager_confirmation', 'attendance_self_correction_guard', 'recovery_review_blocks_use') and enabled) = 5,
         coalesce((select string_agg(key || '=' || case when enabled then 'ON' else 'OFF' end, ', ' order by key) from public.hr_integrity_switches), 'no rows')
  union all
  select 14, 'The Recovery ledger has its reason column, and no ledger row was changed by the installation (no row carries a reason yet unless one was posted since)',
         exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'comp_day_ledger' and column_name = 'note'),
         (select count(*)::text || ' ledger row(s), ' || count(*) filter (where note is not null)::text || ' with a reason' from public.comp_day_ledger)
  union all
  select 15, 'Every active hold has taken its days out of the balance with its own linked ledger entry (so no booking and no expiry run can reach them)',
         (select count(*) from public.recovery_credit_holds h where h.status = 'active'
            and (h.void_id is null or h.days_on_hold <= 0
                 or h.days_on_hold is distinct from (select -sum(l.days) from public.comp_day_ledger l where l.reference_type = 'recovery_credit_hold' and l.reference_id = h.id and l.days < 0)
                 or exists (select 1 from public.comp_day_ledger l where l.reference_type = 'recovery_credit_hold' and l.reference_id = h.id and l.days > 0))) = 0,
         (select count(*) filter (where status = 'active')::text || ' active hold(s), ' || coalesce(sum(days_on_hold) filter (where status = 'active'), 0)::text || ' day(s) on hold' from public.recovery_credit_holds)
  union all
  select 16, 'No hold has returned its days twice or returned more than it took out; the returned credit carries the original earned date',
         (select count(*) from public.recovery_credit_holds h
           where (select count(*) from public.comp_day_ledger l where l.reference_type = 'recovery_credit_hold' and l.reference_id = h.id and l.days > 0) > 1
              or coalesce((select sum(l.days) from public.comp_day_ledger l where l.reference_type = 'recovery_credit_hold' and l.reference_id = h.id), 0) > 0
              or exists (select 1 from public.comp_day_ledger l where l.reference_type = 'recovery_credit_hold' and l.reference_id = h.id and l.days > 0 and l.txn_date is distinct from h.original_earned_date)) = 0,
         (select count(*) filter (where status = 'released')::text || ' released hold(s), ' || count(*) filter (where status = 'released' and coalesce(days_returned, 0) = 0)::text || ' of them returned nothing' from public.recovery_credit_holds)
  union all
  select 17, 'The three refusals that name HR are in place: at submission, at each approval step and at the ledger',
         exists (select 1 from pg_trigger t where t.tgname = 'leave_requests_recovery_usable_before' and t.tgrelid = to_regclass('public.leave_requests') and (t.tgtype & 2) = 2 and (t.tgtype & 4) = 4 and t.tgenabled = 'O')
           and exists (select 1 from pg_trigger t where t.tgname = 'approvals_recovery_usable_guard' and t.tgrelid = to_regclass('public.approvals') and (t.tgtype & 2) = 2 and (t.tgtype & 16) = 16 and t.tgenabled = 'O')
           and coalesce((select prosrc like '%recovery_review_blocks_use%' and prosrc like '%recovery_credit_position%' and prosrc like '%on hold for HR review and cannot be expired%' from f where sig = 'public.recovery_ledger_guard()'), false)
           and coalesce((select prosrc like '%waiting for HR to review%' from f where sig = 'public.recovery_waiting_message(text, numeric, numeric, numeric)'), false),
         'leave_requests_recovery_usable_before, approvals_recovery_usable_guard, recovery_ledger_guard'
  union all
  select 18, 'The usable figure leaves out credits with no date, a hold cannot be placed on one, and a release returns the ORIGINAL dates (no date is invented, nothing is expired)',
         coalesce((select prosrc like '%lot_expiry is null%' and prosrc like '%waiting_for_hr%' from f where sig = 'public.recovery_credit_position(uuid)'), false)
           and coalesce((select prosrc like '%no date recorded%' and prosrc like '%recovery_credit_hold%' from f where sig = 'public.hr_hold_recovery_credit(uuid, text)'), false)
           and coalesce((select prosrc like '%original_earned_date%' and prosrc like '%original_expiry_date%' and prosrc not like '%''expired''%' from f where sig = 'public.hr_release_recovery_credit_hold(uuid, text)'), false),
         'recovery_credit_position, hr_hold_recovery_credit, hr_release_recovery_credit_hold'
)
select row_no, item, case when ok then 'PASS' else 'FAIL' end as result, detail from rows order by row_no;
