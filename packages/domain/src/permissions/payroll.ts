import type { RoleGrant } from "../types";
import { isCLevel, isFinance, isHrAdmin } from "./core";

/**
 * The Finance side of a payroll run: hand-entered lines on a draft, the decision on a review case, the Finance check, "Mark as sent".
 * Mirrors payroll_runs_update_finance and the payroll line policies. It no longer starts or submits a run (payroll roles, row 96 B10).
 */
export function canManagePayrollExport(grants: readonly RoleGrant[], companyId: string): boolean {
  return isFinance(grants, { companyId });
}

/**
 * Who prepares a payroll run: an HR Admin of the company starts the draft, re-checks it, submits it to Finance, deletes it and prepares
 * the replacement of a returned run. Mirrors payroll_runs_insert, payroll_runs_delete_draft and submit_payroll_run (row 96 B10). The
 * database decides; this only chooses what the screen offers.
 */
export function canPreparePayrollRun(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId });
}

/** Mirrors payroll_runs_select: HR Admin, Finance, and any C-level exec (CEO/CTO) can all view a run. */
export function canViewPayrollExport(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId }) || isFinance(grants, { companyId }) || isCLevel(grants, { companyId });
}

/**
 * Who may download the full reconciliation file of a run (payroll_reconciliation_download_allowed, row 97): active Finance of the run's
 * company, and the founders, meaning a CEO or CTO grant that is NOT tied to one company (companyId null) and whose country is null or the
 * run company's country. HR Admin alone, a manager title, or a company-scoped CEO/CTO title alone do not. A person with several grants
 * keeps the rights of any one that qualifies. Grants passed in are the active ones (revoked grants are not loaded). Separate from
 * canViewPayrollExport, which stays the rule for viewing the run. The database decides; this only chooses what the screen offers.
 */
export function canDownloadPayrollReconciliation(grants: readonly RoleGrant[], companyId: string, companyCountry?: string | null): boolean {
  if (isFinance(grants, { companyId })) return true;
  return grants.some(
    (g) =>
      (g.role === "ceo" || g.role === "cto") &&
      g.companyId === null &&
      (g.countryCode === null || (companyCountry != null && g.countryCode === companyCountry)),
  );
}

/** Mirrors letter_templates_write / generated_letters_insert. */
export function canManageLetters(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId });
}
