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
 * The founders (payroll_is_founder, row 97): a CEO or CTO grant held for ALL companies and ALL countries, the same definition as row 95's
 * leave_is_global_executive. A grant that names a company, or a country (even the run company's own), is not a founder. The database decides;
 * grants passed in are the active ones (revoked grants are not loaded).
 */
export function isPayrollFounder(grants: readonly RoleGrant[]): boolean {
  return grants.some((g) => (g.role === "ceo" || g.role === "cto") && g.companyId === null && g.countryCode === null);
}

/**
 * Who may download the full reconciliation file of a run (payroll_reconciliation_download_allowed, row 97): active Finance of the run's
 * company, and the founders (isPayrollFounder). HR Admin alone, a manager title, or a CEO or CTO title for one company or one country alone
 * do not. A person with several grants keeps the rights of any one that qualifies. Separate from canViewPayrollExport, which stays the rule
 * for viewing the run. The database decides; this only chooses what the screen offers.
 */
export function canDownloadPayrollReconciliation(grants: readonly RoleGrant[], companyId: string): boolean {
  return isFinance(grants, { companyId }) || isPayrollFounder(grants);
}

/** Mirrors letter_templates_write / generated_letters_insert. */
export function canManageLetters(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId });
}
