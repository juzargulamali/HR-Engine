-- ROLLBACK for 20270123000300_leave_day_work_review (row 71; NOT ADVISED). ONE transaction, safe to run twice. SAFE ONLY while NO leave day restoration exists: it ABORTS ATOMICALLY (raises an exception, nothing changed) if any restoration ledger row or decided restored review exists, or if row 73 is still installed (run attrec_90a_rollback_row73_review_safety.sql and attrec_90b first).
-- WHAT IT DOES: removes the three RPCs, the restoration guard on leave_ledger and the helpers, and puts back the 20270120000200 definition of cancel_leave_request.
-- WHAT IT CANNOT DO (by design): it does NOT delete or reverse any ledger row and does NOT drop leave_day_reviews. Restorations already posted stay in leave_ledger (they are ordinary, linked
--   'reversal' rows; the balance already includes them) and the review rows and their audit history stay as the record. Undoing a restoration is a separate, audited correction decided by HR, never done here.
-- WHY THE GUARD: the restored (old) cancel_leave_request treats ANY existing reversal as "fully reversed", so after a half restoration a later cancel would NOT return the remaining charge, and the restoration guard on leave_ledger would be gone.
begin;
-- GUARD (aborts the whole script, nothing changed, if it is unsafe). Raises an exception, so the transaction is rolled back; it is never only a notice.
do $guard$
declare v_restored int; v_reviews int := 0;
begin
  if to_regprocedure('public.hr_decide_leave_day_review(uuid,date,text,text,text)') is not null then
    raise exception 'Rollback refused: the row 73 (20270123000500) five-argument hr_decide_leave_day_review is still installed. Run attrec_90a_rollback_row73_review_safety.sql first. Nothing was changed.';
  end if;
  select count(*) into v_restored from public.leave_ledger where reference_type = 'leave_day_review';
  if to_regclass('public.leave_day_reviews') is not null then
    execute 'select count(*) from public.leave_day_reviews where status = ''decided'' and restored_days > 0' into v_reviews;
  end if;
  if v_restored > 0 or v_reviews > 0 then
    raise exception 'Rollback refused: % leave day restoration ledger row(s) and % decided review(s) with restored days exist. Removing the restoration guard and putting back the old cancel_leave_request would let a later cancellation of a part-restored request miss the remaining charge. Nothing was changed. Undo of a restoration is a separate audited HR correction; do not roll back.', v_restored, v_reviews;
  end if;
end
$guard$;
drop function if exists public.hr_get_leave_day_review(uuid, date);
drop function if exists public.hr_decide_leave_day_review(uuid, date, text, text);
drop function if exists public.hr_list_leave_work_overlaps(uuid, date, date);
drop trigger if exists leave_ledger_restore_guard on public.leave_ledger;
drop function if exists public.leave_ledger_restore_guard();
drop function if exists public.ldr_facts(uuid, date);
drop function if exists public.ldr_work_on_date(uuid, date, text, timestamptz);
drop function if exists public.ldr_assert_hr(uuid);
create or replace function cancel_leave_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request leave_requests%rowtype;
  v_ledger_row record;
  v_comp_row record;
begin
  select lr.* into v_request
  from leave_requests lr
  join employees e on e.id = lr.employee_id
  where lr.id = p_request_id and e.user_id = auth.uid()
  for update of lr;
  if v_request.id is null then
    raise exception 'Leave request not found, or it is not yours to cancel';
  end if;
  if v_request.status not in ('submitted', 'pending_approval', 'approved') then
    raise exception 'This request can no longer be cancelled (status: %)', v_request.status;
  end if;
  if v_request.status = 'approved' and v_request.start_date <= current_date then
    raise exception 'An approved request can only be cancelled before it starts — once it has started, ask HR for a manual adjustment instead';
  end if;
  update leave_requests set status = 'cancelled', decided_at = now() where id = p_request_id;
  update approvals
  set decision = 'cancelled', decided_at = now(), comments = coalesce(comments, 'Cancelled by requester')
  where entity_type = 'leave_request' and entity_id = p_request_id and decision = 'pending';
  if v_request.status = 'approved' then
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_request.employee_id::text));
    for v_ledger_row in
      select l.* from leave_ledger l
      where l.reference_type = 'leave_request' and l.reference_id = p_request_id and l.amount_days < 0
        and not exists (select 1 from leave_ledger r where r.reversal_of_id = l.id)
    loop
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by)
      values (v_ledger_row.employee_id, v_ledger_row.leave_type_code, current_date, 'reversal', -v_ledger_row.amount_days, 'leave_request', p_request_id, v_ledger_row.id, 'Reversed: leave request cancelled before it started', auth.uid());
    end loop;
    for v_comp_row in
      select c.* from comp_day_ledger c
      where c.reference_type = 'leave_request' and c.reference_id = p_request_id and c.days < 0
        and not exists (select 1 from comp_day_ledger r where r.reversal_of_id = c.id)
    loop
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, reversal_of_id, created_by)
      values (v_comp_row.employee_id, current_date, 'reversal', -v_comp_row.days, 'leave_request', p_request_id, v_comp_row.id, auth.uid());
    end loop;
  end if;
end;
$$;
commit;
