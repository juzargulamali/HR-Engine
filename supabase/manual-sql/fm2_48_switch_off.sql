-- OWNER-RUN. CHANGES DATA. EMERGENCY SWITCH-OFF of FM2 (file accountability) for EVERY company at once. Needs no editing; repeat-safe. Every item, outcome, exception and audit row is KEPT; the screens and functions answer "off"
-- and the completion gate reads 'unchecked' (so a person must confirm the documents by hand before a Completed move). It does not touch the existing Sales checklist, Tracker inputs, files or Microsoft.
-- SWITCH-OFF IS NOT ROLLBACK: once any item or audit row exists fm1_90 / fm2_90 refuse for good. Recovery is FORWARD: this pack, then a fix as a NEW migration.
begin;
do $$
declare r record;
begin
  if to_regclass('public.fm2_settings') is null then return; end if;
  for r in select company_id from public.fm2_settings where fm2_enabled loop perform public.fm2_settings_set(r.company_id, false); end loop;
end $$;
select count(*) filter (where fm2_enabled) as "companies with file accountability ON (must be 0)", count(*) as "settings rows" from public.fm2_settings;
commit;
