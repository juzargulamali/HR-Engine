import { describe, expect, it } from "vitest";
import { canDownloadPayrollReconciliation, isPayrollFounder, canManagePayrollExport, canPreparePayrollRun, canViewPayrollExport } from "../src/permissions/payroll";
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

// Row 97: who may download the full reconciliation file. Finance of the run's company and the founders (CEO or CTO not tied to one company).
describe("canDownloadPayrollReconciliation", () => {
  const g = (role: RoleGrant["role"], companyId: string | null = "co-a", countryCode: string | null = null): RoleGrant => ({ role, companyId, countryCode });
  it("Finance of the company may; Finance of another company may not", () => {
    expect(canDownloadPayrollReconciliation([g("finance")], "co-a")).toBe(true);
    expect(canDownloadPayrollReconciliation([g("finance", "co-b")], "co-a")).toBe(false);
  });
  it("HR Admin alone, a manager and an employee may not", () => {
    for (const role of ["hr_admin", "line_manager", "employee"] as const) expect(canDownloadPayrollReconciliation([g(role)], "co-a"), role).toBe(false);
  });
  it("a CEO or CTO tied to one company may not (a title is not the founder right)", () => {
    for (const role of ["ceo", "cto"] as const) expect(canDownloadPayrollReconciliation([g(role)], "co-a"), role).toBe(false);
  });
  it("a CEO or CTO not tied to a company may", () => {
    for (const role of ["ceo", "cto"] as const) expect(canDownloadPayrollReconciliation([g(role, null)], "co-a"), role).toBe(true);
  });
  it("a CEO or CTO whose grant names a country is not a founder, in that country or any other (QA correction, 25 December 2026)", () => {
    for (const role of ["ceo", "cto"] as const) for (const country of ["AE", "PL"]) expect(canDownloadPayrollReconciliation([g(role, null, country)], "co-a"), `${role} ${country}`).toBe(false);
    expect(canDownloadPayrollReconciliation([g("ceo", "co-a", "AE")], "co-a")).toBe(false);
    expect(canDownloadPayrollReconciliation([g("hr_admin"), g("cto", null, "AE")], "co-a")).toBe(false);   // an HR grant beside a country-only grant adds nothing
    expect(isPayrollFounder([g("ceo", null, "AE"), g("cto", null, "PL")])).toBe(false);
    expect(isPayrollFounder([g("ceo", null), g("hr_admin")])).toBe(true);
  });
  it("one person with HR plus a qualifying grant keeps that grant's right; HR plus a company-scoped CEO does not gain it", () => {
    expect(canDownloadPayrollReconciliation([g("hr_admin"), g("ceo", null)], "co-a")).toBe(true);
    expect(canDownloadPayrollReconciliation([g("hr_admin"), g("finance")], "co-a")).toBe(true);
    expect(canDownloadPayrollReconciliation([g("hr_admin"), g("ceo", "co-a")], "co-a")).toBe(false);
  });
  it("revoked grants are not loaded (the session reads user_roles where revoked_at is null), so no grants means no right; viewing stays as it was", () => {
    expect(canDownloadPayrollReconciliation([], "co-a")).toBe(false);
    expect(canViewPayrollExport([g("hr_admin")], "co-a")).toBe(true);
  });
});
