/**
 * Fixture helper (row 97, 20270126000900): HR must have confirmed an employee's Annual Leave balance before an approval takes days from it, even
 * when the balance on record covers the request. Tests that are about something else (routing, cancellation, recovery limits...) seed a balance and
 * then need that confirmation to exist, exactly as the app has it after HR has confirmed the balance. This writes it the way the database owner
 * would for a fixture: a CURRENT, confirmed row at the figure on record now, for each employee who has Annual rows and no current confirmation.
 * It never changes a ledger figure. Fictional data only.
 */
export const CONFIRM_ANNUAL_BALANCES_SQL = `
  do $confirm$ begin if to_regclass('public.leave_balance_confirmations') is null then return; end if; execute $q$
  insert into leave_balance_confirmations (id, employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance,
      mode, entitlement_covered, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
    select gen_random_uuid(), b.employee_id, e.company_id, 'annual', 'confirmation', 'current', 'confirmed', current_date, greatest(b.fig, 0), greatest(b.fig, 0), 0, greatest(b.fig, 0),
           'imported_balance', 0, clock_timestamp(), 'fixture', 'fixture', 'fixture-' || gen_random_uuid(), (select id from auth.users order by created_at limit 1)
      from (select employee_id, sum(amount_days) as fig from leave_ledger where leave_type_code = 'annual' group by employee_id) b
      join employees e on e.id = b.employee_id
     where not exists (select 1 from leave_balance_confirmations c where c.employee_id = b.employee_id and c.leave_kind = 'annual' and c.status = 'current')
  on conflict do nothing
  $q$; end $confirm$;
`;
