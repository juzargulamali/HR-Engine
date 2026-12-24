import { describe, expect, it } from "vitest";
import { canManagePayrollExport, canPreparePayrollRun, canViewPayrollExport } from "../src/permissions/payroll";
import type { RoleGrant } from "../src/types";

// Payroll roles: HR prepares and submits, Finance checks, the CEO or CTO approves. These choose what the screens offer; the database
// decides (packages/rls-tests/test/payroll_roles_workflow.rls.test.ts).
const grant = (role: RoleGrant["role"], companyId: string | null = "co-a"): RoleGrant => ({ role, companyId, countryCode: null });

describe("payroll roles", () => {
  it("an HR Admin of the company prepares a run and has no Finance side", () => {
    expect(canPreparePayrollRun([grant("hr_admin")], "co-a")).toBe(true);
    expect(canManagePayrollExport([grant("hr_admin")], "co-a")).toBe(false);
  });
  it("Finance has the Finance side and does not prepare a run", () => {
    expect(canManagePayrollExport([grant("finance")], "co-a")).toBe(true);
    expect(canPreparePayrollRun([grant("finance")], "co-a")).toBe(false);
  });
  it("neither reaches another company; the CEO and CTO view and hold neither side; a manager and an employee see nothing", () => {
    expect(canPreparePayrollRun([grant("hr_admin", "co-b")], "co-a")).toBe(false);
    expect(canManagePayrollExport([grant("finance", "co-b")], "co-a")).toBe(false);
    for (const role of ["ceo", "cto"] as const) {
      expect(canViewPayrollExport([grant(role)], "co-a")).toBe(true);
      expect(canPreparePayrollRun([grant(role)], "co-a")).toBe(false);
      expect(canManagePayrollExport([grant(role)], "co-a")).toBe(false);
    }
    for (const role of ["line_manager", "employee"] as const) {
      expect(canViewPayrollExport([grant(role)], "co-a")).toBe(false);
      expect(canPreparePayrollRun([grant(role)], "co-a")).toBe(false);
    }
  });
  it("one person holding both roles has both sides on screen; the database keeps them apart on a run", () => {
    const both = [grant("hr_admin"), grant("finance")];
    expect(canPreparePayrollRun(both, "co-a") && canManagePayrollExport(both, "co-a")).toBe(true);
  });
});
