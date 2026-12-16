import type { RoleGrant } from "../types";
import { hasRole, isCLevel, isFinance, isHrAdmin, isSysAdmin } from "./core";

/**
 * These mirror the RLS policies in
 * supabase/migrations/20260924000000_phase1_contracts_compensation_identity.sql.
 * "Am I looking at my own record" isn't a role — it's an id comparison the
 * caller already has (session.employeeId === the record's employee_id), so
 * every function here takes it as an explicit `isSelf` flag rather than
 * trying to infer it from role grants, which is where the manager-chain
 * check (`is_manager_of`) and same-employee check genuinely can't be
 * mirrored client-side without a query — see types.ts's `RoleGrant` comment.
 */

export function canViewCompensation(grants: readonly RoleGrant[], companyId: string, isSelf: boolean): boolean {
  return isSelf || isHrAdmin(grants, { companyId }) || isFinance(grants, { companyId });
}

export function canEditCompensation(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId }) || isFinance(grants, { companyId });
}

/**
 * Mirrors correct_pay_record (supabase/migrations/20270118000200_people_hr_pay_correction.sql): correcting a mistaken pay record needs exactly the permission changing pay does
 * (record_employment_change): HR Admin or Finance of the employee's company, nobody else, and no wider. The database decides again on save.
 */
export function canCorrectPayRecord(grants: readonly RoleGrant[], companyId: string): boolean {
  return canEditCompensation(grants, companyId);
}

/** Who reads the corrections of pay records (compensation_corrections_select): HR Admin or Finance of the company. The employee reads their current pay, not the staff notes. */
export function canViewPayCorrections(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId }) || isFinance(grants, { companyId });
}

/** Mirrors career_events_select — same visibility tier as compensation. */
export function canViewCareerEvents(grants: readonly RoleGrant[], companyId: string, isSelf: boolean): boolean {
  return isSelf || isHrAdmin(grants, { companyId }) || isFinance(grants, { companyId });
}

/** Mirrors career_events_insert — HR Admin only, distinct from Finance's own plain compensation-adjustment tool. */
export function canRecordCareerEvent(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId });
}

export function canViewIdentityDocuments(grants: readonly RoleGrant[], companyId: string, isSelf: boolean): boolean {
  return isSelf || isHrAdmin(grants, { companyId });
}

export function canManageIdentityDocuments(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId });
}

/** Mirrors employee_loans_select/insert/delete — same visibility tier as compensation. */
export function canViewLoans(grants: readonly RoleGrant[], companyId: string, isSelf: boolean): boolean {
  return isSelf || isHrAdmin(grants, { companyId }) || isFinance(grants, { companyId });
}

export function canManageLoans(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId }) || isFinance(grants, { companyId });
}

/** Mirrors insurance_policies_select/insert/delete — same visibility tier as identity documents. */
export function canViewInsurance(grants: readonly RoleGrant[], companyId: string, isSelf: boolean): boolean {
  return isSelf || isHrAdmin(grants, { companyId });
}

export function canManageInsurance(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId });
}

/**
 * Whether this viewer can see contract history at all. A Line Manager's
 * result set is further restricted to the current version only by the RLS
 * policy itself (`is_manager_of(employee_id) and is_current`) — that part
 * is a query-shape restriction, not a yes/no permission, so it isn't
 * something this boolean can express; don't use this alone to decide
 * whether to show "previous versions" in the UI for a manager viewer.
 */
export function canViewContracts(
  grants: readonly RoleGrant[],
  companyId: string,
  { isSelf, isManager }: { isSelf: boolean; isManager: boolean },
): boolean {
  return isSelf || isManager || isHrAdmin(grants, { companyId }) || isFinance(grants, { companyId }) || isCLevel(grants, { companyId });
}

export function canManageContracts(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId });
}

/** Mirrors employees_update_hr — restoring a soft-deleted employee is HR Admin's alone, not Sys Admin's. */
export function canDeleteOrRestoreEmployee(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId });
}

/** Mirrors the employees_select bypass — who can even see that a deleted row exists. */
export function canViewDeletedEmployees(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId }) || isSysAdmin(grants);
}

/** Mirrors employees_write_hr (insert) and employees_update_hr (update) — both HR Admin only. */
export function canCreateEmployee(grants: readonly RoleGrant[], companyId: string): boolean {
  return hasRole(grants, "hr_admin", { companyId });
}

export function canEditEmployeeCore(grants: readonly RoleGrant[], companyId: string): boolean {
  return hasRole(grants, "hr_admin", { companyId });
}

/**
 * Who may be SENT an employee's private profile fields: personal email, personal phone, full date of birth (and therefore birth year and age).
 * Only the employee themself and HR Admin whose grant covers the employee's company and country. A title alone (System Administrator, line manager, Finance, CEO, CTO)
 * never qualifies; a separately held HR Admin grant does, in its own scope. Business contact details are a different thing and are not governed here.
 * A birthday notice ("Birthdays today") is a separate permission and never carries any of these values.
 */
export function canViewPrivateEmployeeFields(grants: readonly RoleGrant[], companyId: string, countryCode: string, isSelf: boolean): boolean {
  return isSelf || isHrAdmin(grants, { companyId, countryCode });
}

/**
 * The genuine line-manager match used for display decisions: both ids must exist and be equal. `null === null` (an unlinked login looking at a managerless employee)
 * is NOT a match. The database decides again with is_manager_of(), which uses the same non-null rule.
 */
export function isDirectManagerOf(viewerEmployeeId: string | null | undefined, employeeManagerId: string | null | undefined): boolean {
  return typeof viewerEmployeeId === "string" && viewerEmployeeId.length > 0 && typeof employeeManagerId === "string" && employeeManagerId === viewerEmployeeId;
}
