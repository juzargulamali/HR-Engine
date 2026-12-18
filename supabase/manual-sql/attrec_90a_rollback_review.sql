-- ROLLBACK for 20270123000300_leave_day_work_review (NOT ADVISED once HR has restored any day). One transaction, safe to run twice.
-- WHAT IT DOES: removes the three RPCs, the restoration guard on leave_ledger and the helpers, and puts back the 20270120000200 definition of cancel_leave_request.
-- WHAT IT CANNOT DO (by design): it does NOT delete or reverse any ledger row and does NOT drop leave_day_reviews. Restorations already posted stay in leave_ledger (they are ordinary, linked
--   'reversal' rows; the balance already includes them) and the review rows and their audit history stay as the record. Undoing a restoration is a separate, audited correction decided by HR, never done here.
-- WARNING: the restored (old) cancel_leave_request treats ANY existing reversal as "fully reversed", so after a half restoration a later cancel would NOT return the remaining charge. Do not roll back
--   while an approved future request with a restoration exists (preflight below shows them).
select 'approved requests that already have a leave day restoration (rolling back cancel_leave_request affects these)' as note, count(distinct r.reference_id) as requests
from public.leave_ledger r where r.reference_type = 'leave_day_review';
begin;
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
