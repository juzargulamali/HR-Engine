-- READ-ONLY. CORRECTED RESUMPTION CHECK. Run before you switch the pilot (or Microsoft file management) back ON, and any time you need to know who was EVER enrolled. Changes nothing; no name, e-mail or id is printed.
-- "Nobody else was ever enrolled" is decided from the PERMANENT audit history (file_pilot_audit, append-only), not only from the rows that exist now: a person or record that was enrolled and later DELETED
-- still shows up in the history. Compare the counts with what you expect (for the first pilot: 1 person and 1 record).
with ev as (
  select subject, change, user_id, scope_kind, scope_id from file_pilot_audit
)
select 'people EVER enrolled (distinct, from the permanent history)' as check_name, (select count(distinct user_id)::text from ev where subject = 'person' and change in ('enrolled', 're-enrolled')) as result
union all select 'people listed now (rows, active or removed)', (select count(*)::text from file_pilot_participants)
union all select 'people listed now and active', (select count(*)::text from file_pilot_participants where removed_at is null)
union all select 'the history and the rows agree on WHO was ever enrolled',
       case when exists (select 1 from ev e where e.subject = 'person' and e.change in ('enrolled', 're-enrolled') and not exists (select 1 from file_pilot_participants p where p.user_id = e.user_id)) then 'DIFFERENT: someone was enrolled and their row no longer exists (see the deleted count below)'
            else 'ok: every person ever enrolled still has a row' end
union all select 'people rows DELETED according to the history', (select count(*)::text from ev where subject = 'person' and change = 'deleted')
union all select 'records EVER enrolled (distinct, from the permanent history)', (select count(distinct (scope_kind, scope_id))::text from ev where subject = 'record' and change in ('enrolled', 're-enrolled'))
union all select 'records listed now (rows, active or removed)', (select count(*)::text from file_pilot_scopes)
union all select 'records listed now and active', (select count(*)::text from file_pilot_scopes where removed_at is null)
union all select 'the history and the rows agree on WHAT was ever enrolled',
       case when exists (select 1 from ev e where e.subject = 'record' and e.change in ('enrolled', 're-enrolled') and not exists (select 1 from file_pilot_scopes s where s.scope_kind = e.scope_kind and s.scope_id = e.scope_id)) then 'DIFFERENT: a record was enrolled and its row no longer exists (see the deleted count below)'
            else 'ok: every record ever enrolled still has a row' end
union all select 'record rows DELETED according to the history', (select count(*)::text from ev where subject = 'record' and change = 'deleted')
union all select 'the pilot audit is append-only (trigger present)', case when exists (select 1 from pg_trigger where tgname = 'file_pilot_audit_frozen' and not tgisinternal) then 'ok' else 'MISSING' end
union all select 'earliest and latest recorded enrolment change', coalesce((select min(at)::date::text || ' to ' || max(at)::date::text from file_pilot_audit), 'none recorded')
union all select 'companies with the Microsoft switch ON', (select count(*)::text from file_integration_settings where microsoft_enabled)
union all select 'companies with Microsoft file management ON', case when exists (select 1 from information_schema.columns where table_name = 'file_integration_settings' and column_name = 'cloud_files_enabled') then (select count(*)::text from file_integration_settings s where coalesce((to_jsonb(s) ->> 'cloud_files_enabled')::boolean, false)) else 'not installed' end
union all select 'Protected verification recorded (companies)', case when exists (select 1 from information_schema.columns where table_name = 'file_integration_settings' and column_name = 'protected_verified_at') then (select count(*)::text from file_integration_settings s where to_jsonb(s) ->> 'protected_verified_at' is not null) else 'not installed' end
union all select 'Microsoft file references recorded (cloud files)', ((select count(*) from proj_files where kind = 'cloud') + (select count(*) from crm_files where kind = 'cloud'))::text
union all select 'workspaces (kept)', (select count(*)::text from file_workspaces);
