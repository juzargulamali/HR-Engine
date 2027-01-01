-- Acknowledged working-time alerts checked against their own source. READ ONLY. Needs row 129.
-- 'replaced', 'cleared' and 'handled' would move to history. Everything else stays, with the reason. Identifiers only; no names.
with x as (
  select a.company_id, a.id, s.outcome, s.reason from public.recovery_alerts a cross join lateral public._recovery_alert_state(a.id) s where a.status = 'acknowledged'
)
select 'count' as line, company_id, outcome, reason, count(*) as alerts, null::uuid as alert_id from x group by company_id, outcome, reason
union all select 'unmatched', company_id, outcome, reason, 1, id from x where outcome = 'unmatched'
order by 1, 2, 3;
