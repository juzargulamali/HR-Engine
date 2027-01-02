-- CHANGES DATA (alert status only). Owner decision. Run the preview first and keep its result.
-- Moves acknowledged alerts whose source proves them resolved to history, with an audit row each. Safe to run again: the second run moves nothing.
-- HR Admin can do the same per company from the Alerts page. No record, balance, credit or total changes.
begin;
select count(*) filter (where public._recovery_alert_close(id, null)) as moved_to_history, count(*) as acknowledged_checked
  from public.recovery_alerts where status = 'acknowledged';
commit;
