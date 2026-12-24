import type { RoleGrant } from "../types";
import { hasRole, isFinance, isHrAdmin } from "./core";

/** Mirrors employee_documents_table_insert/_update in supabase/migrations/20260928000000_phase5_...sql. */
export function canManageEmployeeDocuments(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId });
}

/** Mirrors employee_documents_table_select: the owner (self) or HR Admin — never a manager or Finance. */
export function canViewEmployeeDocuments(grants: readonly RoleGrant[], companyId: string, isSelf: boolean): boolean {
  return isSelf || isHrAdmin(grants, { companyId });
}

/**
 * Who may open a leaver's final settlement statement: HR Admin (prepares), Finance (checks) and a CEO / CTO (approves) of the employee's own company.
 * The database applies the same test and also refuses the person concerned (final_settlement_view, migration 20270126000800).
 */
export function canViewFinalSettlement(grants: readonly RoleGrant[], companyId: string): boolean {
  return isHrAdmin(grants, { companyId }) || isFinance(grants, { companyId }) || hasRole(grants, "ceo", { companyId }) || hasRole(grants, "cto", { companyId });
}
