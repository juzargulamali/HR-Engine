-- OWNER-RUN. CHANGES DATA. EMERGENCY SWITCH-OFF of FM1 (job folders and moves) for EVERY company at once. Needs no editing; repeat-safe; works whether or not anything was ever switched on.
-- After it runs: no new job container, no move, no direct "Open folder" for job folders (the application checks the switch before any Microsoft work); the in-app file views and every legacy workspace keep working as before.
-- NOTHING is deleted or changed otherwise: containers, transition records, activation folder records, the access-boundary attestation and the audit stay exactly as they are. A move that was IN PROGRESS stays 'moving' in
-- the record; the application treats it as uncertain and fails closed until a person reconciles it after you switch moves back on. Microsoft itself is NOT touched by this pack (use pack 48 for that).
-- SWITCH-OFF IS NOT ROLLBACK: once any row exists fm1_90 refuses for good. Recovery is FORWARD: this pack, then a fix as a NEW migration.
begin;
do $$
declare r record;
begin
  if to_regclass('public.fm1_settings') is null then return; end if;
  for r in select company_id from public.fm1_settings where fm1_enabled or moves_enabled loop perform public.fm1_settings_set(r.company_id, false, false); end loop;
end $$;
select count(*) filter (where fm1_enabled) as "companies with job folders ON (must be 0)", count(*) filter (where moves_enabled) as "companies with moves ON (must be 0)", count(*) as "settings rows" from public.fm1_settings;
commit;
