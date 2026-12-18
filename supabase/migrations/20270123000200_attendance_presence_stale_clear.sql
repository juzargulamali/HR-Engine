-- F10: after HR moves a shift off a local date, the obsolete SELF-CLOCK presence row for that date is put back to 'not_recorded' (status, work mode and hours cleared) when no clock segment remains on it.
-- Rows from any other source (manual, biometric, import) and the target date's own row are never touched. Additive, idempotent, one transaction, no historical row is rewritten by the migration itself (only the next sync of an affected date clears it).
-- ROLLBACK: supabase/manual-sql (owner pack db1 rollback) restores the 20261107000000 body.
begin;

create or replace function sync_attendance_presence_for_day(p_employee_id uuid, p_work_date date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_country_code text;
  v_tz text;
  v_total_hours numeric;
  v_is_open boolean;
  v_latest_work_mode text;
  v_mapped_work_mode text;
  v_existing attendance_records%rowtype;
begin
  select country_code into v_country_code from employees where id = p_employee_id and deleted_at is null;
  if v_country_code is null then
    return;
  end if;
  v_tz := country_timezone(v_country_code);

  -- Hours worked so far today, from CLOSED segments only -- while a segment
  -- is still open, no partial/live figure is shown at all (see v_is_open
  -- below), only "Clocked in", per this feature's own requirement.
  select coalesce(sum(extract(epoch from (segment_end - segment_start))), 0) / 3600.0
  into v_total_hours
  from attendance_segments
  where employee_id = p_employee_id and segment_end is not null
    and (segment_start at time zone v_tz)::date = p_work_date;

  -- Whether THIS DATE'S OWN segment is still open — segment_end is null is
  -- the authoritative "still open" signal (schema.sql's own check
  -- constraint and its one-open-segment-per-session partial unique index
  -- both key off exactly this), never the overall session's status: a
  -- session stays 'open' as a whole for as long as ANY of its segments is,
  -- which is a different question from whether the specific segment that
  -- started on p_work_date is the one still open (a switch across local
  -- midnight closes the OLD date's own segment while the session as a whole
  -- keeps going into the new date).
  select exists (
    select 1 from attendance_segments s
    where s.employee_id = p_employee_id and s.segment_end is null
      and (s.segment_start at time zone v_tz)::date = p_work_date
  ) into v_is_open;

  -- Representative work mode for this day: the most recently STARTED
  -- segment touching this local date (open or closed) -- "what they're
  -- doing right now", or what they were last doing before clocking out.
  select work_mode into v_latest_work_mode
  from attendance_segments
  where employee_id = p_employee_id and (segment_start at time zone v_tz)::date = p_work_date
  order by segment_start desc limit 1;

  if v_latest_work_mode is null then
    -- Nothing (left) on this local date for this employee -- e.g. a
    -- corrected/removed segment left no trace here.
    -- F10: a SELF-CLOCK presence row this function wrote earlier for the vacated date is now obsolete: put it back to the
    -- not-recorded default. Rows from any other source (manual, biometric, import) are never touched, so a manual entry
    -- (and its presence_conflict marker) stays exactly as HR left it. No clock evidence remains on this date, so nothing is lost.
    update attendance_records
    set status = 'not_recorded', work_mode = null, hours_worked = null, presence_conflict = null
    where employee_id = p_employee_id and work_date = p_work_date
      and source = 'self_clock' and status = 'present';
    return;
  end if;

  -- attendance_records.work_mode predates this feature and uses its own
  -- vocabulary (bulk-attendance-form.tsx's manual-entry options) --
  -- attendance_segments.work_mode is never widened or renamed to match it.
  v_mapped_work_mode := case v_latest_work_mode
    when 'office' then 'office'
    when 'wfh' then 'work_from_home'
    when 'site_work' then 'client_site'
    when 'client_meeting' then 'field_work'
    when 'business_travel' then 'business_travel'
    else null
  end;

  select * into v_existing from attendance_records
  where employee_id = p_employee_id and work_date = p_work_date
  for update;

  if v_existing.id is not null and v_existing.source <> 'self_clock' and v_existing.status <> 'not_recorded' then
    if v_existing.presence_conflict is null then
      update attendance_records
      set presence_conflict = 'Self-clock activity exists for this day, which was already recorded as ''' || v_existing.status || ''' (source: ' || v_existing.source || '). Not overwritten -- review and re-save manually if this should change.'
      where id = v_existing.id;
    end if;
    return;
  end if;

  insert into attendance_records (employee_id, work_date, status, work_mode, hours_worked, source)
  values (p_employee_id, p_work_date, 'present', v_mapped_work_mode, case when v_is_open then null else nullif(v_total_hours, 0) end, 'self_clock')
  on conflict (employee_id, work_date) do update
  set status = 'present',
      work_mode = excluded.work_mode,
      hours_worked = excluded.hours_worked,
      source = 'self_clock',
      presence_conflict = null
  where attendance_records.source = 'self_clock' or attendance_records.status = 'not_recorded';
end;
$$;

commit;
