import type { RlsTestDatabase } from "./harness";

/**
 * Row 108 lets employment be ended only from a resignation or termination case that is ready. Test files written before that rule are about what happens
 * AFTER an exit is recorded, so this test-only trigger gives every exit they record an agreed case first. The rule itself is tested in
 * hr_employment_lifecycle.rls.test.ts; nothing here exists outside a disposable test database.
 */
export async function agreedCaseForEveryExit(db: RlsTestDatabase): Promise<void> {
  await db.seed(`
    create or replace function public.test_agreed_exit_case() returns trigger language plpgsql security definer set search_path = public as $$
    declare v_case uuid; v_by uuid := coalesce(auth.uid(), new.scheduled_by);
    begin
      update employment_cases set status = 'closed' where employee_id = new.employee_id and status not in ('withdrawn', 'rejected', 'closed');
      insert into employment_cases (employee_id, company_id, kind, status, notice_date, proposed_last_day, reason_given_by, version_no)
        values (new.employee_id, new.company_id, 'resignation', 'open', new.last_day, new.last_day, v_by, 1) returning id into v_case;
      insert into employment_case_versions (case_id, version_no, notice_start, last_day_worked, last_day_employed, access_cutoff_at, contract_notice_confirmed, applied_notice_days, rationale, prepared_by)
        values (v_case, 1, new.last_day, new.last_day, new.last_day, new.access_cutoff_at, false, 0, 'Test fixture', v_by);
      update employment_cases set employee_response = 'accepted_externally', response_version = 1, response_terms_key = public._lc_terms_key(v_case, 1) where id = v_case;
      return new;
    end $$;
    drop trigger if exists aa_test_agreed_exit_case on public.employment_exits;
    create trigger aa_test_agreed_exit_case before insert on public.employment_exits for each row execute function public.test_agreed_exit_case();
  `);
}
