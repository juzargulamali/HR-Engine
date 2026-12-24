-- OWNER-RUN. CHANGES DATA (one setting for one company, repeat-safe). FM2 file accountability: the switch (migration 20270126000400, install-order row 92). EDIT the two values, run once, then run fm2_20 (verify).
-- ON gives the Sales checklist and the project requirement lists an owner, a due date, a stage and a next action per item, exceptions derived at read time, exception requests with no self-bypass, and the completion gate.
-- It sends no notification, creates no task and starts no job. It does not change any existing checklist row, input or file. OFF hides it again: every record and audit row is KEPT.
-- SAFE RECOVERY: never deletes. To stop use fm2_48_switch_off.sql. After the first item exists the schema cannot be rolled back (fm1_90 / fm2_90 refuse); recovery is FORWARD.
begin;
do $$
declare v_company text := '<COMPANY_ID>'; v_on text := '<ON_or_OFF>'; c uuid;
begin
  if to_regclass('public.fm2_settings') is null then raise exception 'REFUSED: migration 20270126000400 (row 92) is not installed. Nothing changed.'; end if;
  begin c := v_company::uuid; exception when others then raise exception 'REFUSED: put the company id in place of <COMPANY_ID>. Nothing changed.'; end;
  if not exists (select 1 from public.companies where id = c) then raise exception 'REFUSED: unknown company. Nothing changed.'; end if;
  if v_on not in ('ON', 'OFF') then raise exception 'REFUSED: <ON_or_OFF> must be ON or OFF. Nothing changed.'; end if;
  perform public.fm2_settings_set(c, v_on = 'ON');
end $$;
select company_id, fm2_enabled as "file accountability ON" from public.fm2_settings where company_id::text = '<COMPANY_ID>';
commit;
