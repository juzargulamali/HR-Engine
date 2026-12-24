-- OWNER-RUN. READ-ONLY. ROLLBACK REFUSAL for FM2. FM2 (file accountability) and FM1 (job folders) are ONE migration (20270126000400, row 92); FM2 cannot be rolled back on its own, because FM1's move checks read FM2's completion gate.
-- This pack never changes anything. It says why, and what to do:
--   * to STOP using FM2 at any time: fm2_48_switch_off.sql (keeps every item and audit row);
--   * to remove the whole of row 92 on a CLEAN install (nothing ever switched on or recorded): fm1_90_rollback.sql, which itself refuses once any row exists;
--   * after the first item, exception, container or move exists: FORWARD RECOVERY only (switch off, fix with a NEW migration). Audit rows are append-only evidence and are never deleted.
select 'REFUSED: FM2 cannot be rolled back separately. Read the header.' as result
union all select 'fm2_items rows kept: ' || (select count(*)::text from public.fm2_items)
union all select 'fm2_audit rows kept (append-only): ' || (select count(*)::text from public.fm2_audit)
union all select 'companies with FM2 ON: ' || (select count(*) filter (where fm2_enabled)::text from public.fm2_settings);
