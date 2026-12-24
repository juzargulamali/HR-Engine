import type { RlsTestDatabase } from "./harness";

// HR Batch 1 (20270126000600): a leave balance confirmation that changes a figure needs a waiting review prepared by a DIFFERENT person.
// The suites written before that rule confirm with one HR Admin, because the review is not what they test. This fixture stands in for the
// other person: it writes, as the database owner, the waiting review a second HR Admin would have prepared for exactly these figures
// (current figure and difference read from the same facts function the real prepare function uses). The rule itself is tested, with real
// people and the real functions, in hr_leave_balance_change_review.rls.test.ts.

/** A fictional preparer: never the confirming person, never the employee. */
export const FIXTURE_PREPARER = "00000000-0000-0000-0000-0000000000fe";

type Figure = { figure?: unknown; mode?: unknown } | null | undefined;

export async function stageSecondReview(db: RlsTestDatabase, employeeId: string, through: string, annual: Figure, recovery: Figure): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(through))) return;
  let facts: Record<string, any>;
  try {
    facts = (await db.seed(`select lbc_facts('${employeeId}', '${through}') as f`)).rows[0].f;
  } catch {
    return; // the confirmation itself will say why
  }
  for (const [kind, input] of [["annual", annual], ["recovery", recovery]] as const) {
    if (!input || typeof input !== "object" || typeof input.figure !== "number" || !Number.isFinite(input.figure)) continue;
    const figure = Math.round(input.figure * 100) / 100;
    const mode = kind === "annual" ? (input.mode === "fresh_start" || input.mode === "imported_balance" ? input.mode : null) : null;
    if (kind === "annual" && !mode) continue;
    const current = kind === "annual" ? facts?.annual?.figure_as_of_date : facts?.recovery?.spendable;
    if (typeof current !== "number") continue;
    const difference = Math.round((figure - current) * 100) / 100;
    if (difference === 0 || figure < 0 || figure > 400) continue;
    await db.seed(`
      update leave_balance_change_reviews set status = 'withdrawn', decided_by = '${FIXTURE_PREPARER}', decided_at = now()
        where employee_id = '${employeeId}' and leave_type_code = '${kind}' and status = 'waiting';
      insert into leave_balance_change_reviews (employee_id, company_id, source, leave_kind, leave_type_code, effective_date, mode, current_figure, proposed_figure, difference,
          reason, reference, prepared_by, idempotency_key)
        select e.id, e.company_id, 'confirmation', '${kind}', '${kind}', '${through}', ${mode ? `'${mode}'` : "null"}, ${current}, ${figure}, ${difference},
          'Fixture: prepared by a second HR Admin', 'fixture reference', '${FIXTURE_PREPARER}', 'fixture-' || gen_random_uuid()
        from employees e where e.id = '${employeeId}';`);
  }
}
