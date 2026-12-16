import { describe, expect, it } from "vitest";
import {
  canCorrectPayRecord,
  canDeleteOrRestoreEmployee,
  canEditCompensation,
  canEditEmployeeCore,
  canManageContracts,
  canManageIdentityDocuments,
  canManageInsurance,
  canManageLoans,
  canRecordCareerEvent,
  canViewCareerEvents,
  canViewCompensation,
  canViewContracts,
  canViewDeletedEmployees,
  canViewIdentityDocuments,
  canViewInsurance,
  canViewLoans,
  canViewPayCorrections,
  canViewPrivateEmployeeFields,
  isDirectManagerOf,
} from "../../src/permissions/employees";
import type { RoleGrant } from "../../src/types";

const COMPANY_A = "11111111-1111-1111-1111-111111111111";
const COMPANY_B = "22222222-2222-2222-2222-222222222222";

const hrAdminA: RoleGrant[] = [{ role: "hr_admin", companyId: COMPANY_A, countryCode: null }];
const financeA: RoleGrant[] = [{ role: "finance", companyId: COMPANY_A, countryCode: null }];
const ceoA: RoleGrant[] = [{ role: "ceo", companyId: COMPANY_A, countryCode: null }];
const managerA: RoleGrant[] = [{ role: "line_manager", companyId: COMPANY_A, countryCode: null }];
const employeeOnly: RoleGrant[] = [{ role: "employee", companyId: COMPANY_A, countryCode: null }];
const sysAdmin: RoleGrant[] = [{ role: "sys_admin", companyId: null, countryCode: null }];

describe("compensation permissions", () => {
  it("lets the employee view their own, HR Admin and Finance view anyone in their company", () => {
    expect(canViewCompensation(employeeOnly, COMPANY_A, true)).toBe(true);
    expect(canViewCompensation(employeeOnly, COMPANY_A, false)).toBe(false);
    expect(canViewCompensation(hrAdminA, COMPANY_A, false)).toBe(true);
    expect(canViewCompensation(financeA, COMPANY_A, false)).toBe(true);
    expect(canViewCompensation(hrAdminA, COMPANY_B, false)).toBe(false);
  });

  it("never lets a line manager or CEO view compensation, and never lets the employee edit it", () => {
    expect(canViewCompensation(managerA, COMPANY_A, false)).toBe(false);
    expect(canViewCompensation(ceoA, COMPANY_A, false)).toBe(false);
    expect(canEditCompensation(employeeOnly, COMPANY_A)).toBe(false);
    expect(canEditCompensation(hrAdminA, COMPANY_A)).toBe(true);
    expect(canEditCompensation(financeA, COMPANY_A)).toBe(true);
  });
});

describe("career event permissions", () => {
  it("view mirrors compensation's visibility tier — self, HR Admin, Finance", () => {
    expect(canViewCareerEvents(employeeOnly, COMPANY_A, true)).toBe(true);
    expect(canViewCareerEvents(employeeOnly, COMPANY_A, false)).toBe(false);
    expect(canViewCareerEvents(hrAdminA, COMPANY_A, false)).toBe(true);
    expect(canViewCareerEvents(financeA, COMPANY_A, false)).toBe(true);
    expect(canViewCareerEvents(managerA, COMPANY_A, false)).toBe(false);
    expect(canViewCareerEvents(ceoA, COMPANY_A, false)).toBe(false);
  });

  it("recording a career event is HR Admin only, unlike plain compensation edits which Finance can also do", () => {
    expect(canRecordCareerEvent(hrAdminA, COMPANY_A)).toBe(true);
    expect(canRecordCareerEvent(financeA, COMPANY_A)).toBe(false);
    expect(canRecordCareerEvent(hrAdminA, COMPANY_B)).toBe(false);
  });
});

describe("identity document permissions", () => {
  it("is self + HR Admin only — never Finance, CEO, or a manager", () => {
    expect(canViewIdentityDocuments(employeeOnly, COMPANY_A, true)).toBe(true);
    expect(canViewIdentityDocuments(hrAdminA, COMPANY_A, false)).toBe(true);
    expect(canViewIdentityDocuments(financeA, COMPANY_A, false)).toBe(false);
    expect(canViewIdentityDocuments(ceoA, COMPANY_A, false)).toBe(false);
    expect(canViewIdentityDocuments(managerA, COMPANY_A, false)).toBe(false);
    expect(canManageIdentityDocuments(hrAdminA, COMPANY_A)).toBe(true);
    expect(canManageIdentityDocuments(financeA, COMPANY_A)).toBe(false);
  });
});

describe("loan/cash advance permissions", () => {
  it("mirrors compensation's visibility tier — self, HR Admin, Finance; never a manager or CEO", () => {
    expect(canViewLoans(employeeOnly, COMPANY_A, true)).toBe(true);
    expect(canViewLoans(employeeOnly, COMPANY_A, false)).toBe(false);
    expect(canViewLoans(hrAdminA, COMPANY_A, false)).toBe(true);
    expect(canViewLoans(financeA, COMPANY_A, false)).toBe(true);
    expect(canViewLoans(managerA, COMPANY_A, false)).toBe(false);
    expect(canViewLoans(ceoA, COMPANY_A, false)).toBe(false);
    expect(canViewLoans(hrAdminA, COMPANY_B, false)).toBe(false);
    expect(canManageLoans(hrAdminA, COMPANY_A)).toBe(true);
    expect(canManageLoans(financeA, COMPANY_A)).toBe(true);
    expect(canManageLoans(employeeOnly, COMPANY_A)).toBe(false);
  });
});

describe("insurance policy permissions", () => {
  it("mirrors identity documents' visibility tier — self + HR Admin only", () => {
    expect(canViewInsurance(employeeOnly, COMPANY_A, true)).toBe(true);
    expect(canViewInsurance(hrAdminA, COMPANY_A, false)).toBe(true);
    expect(canViewInsurance(financeA, COMPANY_A, false)).toBe(false);
    expect(canViewInsurance(ceoA, COMPANY_A, false)).toBe(false);
    expect(canViewInsurance(managerA, COMPANY_A, false)).toBe(false);
    expect(canManageInsurance(hrAdminA, COMPANY_A)).toBe(true);
    expect(canManageInsurance(financeA, COMPANY_A)).toBe(false);
  });
});

describe("contract permissions", () => {
  it("includes self, the manager, HR Admin, Finance, and CEO", () => {
    expect(canViewContracts(employeeOnly, COMPANY_A, { isSelf: true, isManager: false })).toBe(true);
    expect(canViewContracts(managerA, COMPANY_A, { isSelf: false, isManager: true })).toBe(true);
    expect(canViewContracts(hrAdminA, COMPANY_A, { isSelf: false, isManager: false })).toBe(true);
    expect(canViewContracts(financeA, COMPANY_A, { isSelf: false, isManager: false })).toBe(true);
    expect(canViewContracts(ceoA, COMPANY_A, { isSelf: false, isManager: false })).toBe(true);
  });

  it("excludes an unrelated employee who is neither self nor their manager", () => {
    expect(canViewContracts(employeeOnly, COMPANY_A, { isSelf: false, isManager: false })).toBe(false);
  });

  it("restricts editing to HR Admin", () => {
    expect(canManageContracts(hrAdminA, COMPANY_A)).toBe(true);
    expect(canManageContracts(financeA, COMPANY_A)).toBe(false);
    expect(canManageContracts(managerA, COMPANY_A)).toBe(false);
  });
});

describe("core profile edit permission", () => {
  it("mirrors employees_update_hr — HR Admin only, scoped to their company", () => {
    expect(canEditEmployeeCore(hrAdminA, COMPANY_A)).toBe(true);
    expect(canEditEmployeeCore(hrAdminA, COMPANY_B)).toBe(false);
    expect(canEditEmployeeCore(managerA, COMPANY_A)).toBe(false);
    expect(canEditEmployeeCore(employeeOnly, COMPANY_A)).toBe(false);
  });
});

describe("soft delete permissions", () => {
  it("only HR Admin can delete or restore, never Sys Admin", () => {
    expect(canDeleteOrRestoreEmployee(hrAdminA, COMPANY_A)).toBe(true);
    expect(canDeleteOrRestoreEmployee(sysAdmin, COMPANY_A)).toBe(false);
  });

  it("HR Admin and Sys Admin can both see that a deleted employee exists", () => {
    expect(canViewDeletedEmployees(hrAdminA, COMPANY_A)).toBe(true);
    expect(canViewDeletedEmployees(sysAdmin, COMPANY_A)).toBe(true);
    expect(canViewDeletedEmployees(financeA, COMPANY_A)).toBe(false);
  });
});

describe("correcting a pay record", () => {
  const allGrants: [string, RoleGrant[]][] = [["employee", employeeOnly], ["hr_admin A", hrAdminA], ["finance A", financeA], ["ceo A", ceoA], ["line manager A", managerA], ["sys admin", sysAdmin]];

  it("is exactly the permission that changes pay: HR Admin or Finance of that company, for every role and both companies", () => {
    for (const [, grants] of allGrants) {
      for (const company of [COMPANY_A, COMPANY_B]) expect(canCorrectPayRecord(grants, company)).toBe(canEditCompensation(grants, company));
    }
    expect(canCorrectPayRecord(hrAdminA, COMPANY_A)).toBe(true);
    expect(canCorrectPayRecord(financeA, COMPANY_A)).toBe(true);
  });

  it("is refused to another company's HR Admin or Finance, the CEO, a line manager, a Sys Admin and a plain employee", () => {
    expect(canCorrectPayRecord(hrAdminA, COMPANY_B)).toBe(false);
    expect(canCorrectPayRecord(financeA, COMPANY_B)).toBe(false);
    expect(canCorrectPayRecord(ceoA, COMPANY_A)).toBe(false);
    expect(canCorrectPayRecord(managerA, COMPANY_A)).toBe(false);
    expect(canCorrectPayRecord(sysAdmin, COMPANY_A)).toBe(false);
    expect(canCorrectPayRecord(employeeOnly, COMPANY_A)).toBe(false);
    expect(canCorrectPayRecord([], COMPANY_A)).toBe(false);
  });

  it("the corrections are read by HR Admin and Finance of the company only, not by the employee", () => {
    expect(canViewPayCorrections(hrAdminA, COMPANY_A)).toBe(true);
    expect(canViewPayCorrections(financeA, COMPANY_A)).toBe(true);
    expect(canViewPayCorrections(hrAdminA, COMPANY_B)).toBe(false);
    expect(canViewPayCorrections(employeeOnly, COMPANY_A)).toBe(false);
    expect(canViewPayCorrections(ceoA, COMPANY_A)).toBe(false);
  });
});

describe("private profile fields (personal email, personal phone, date of birth)", () => {
  const AE = "AE", PL = "PL";
  const hrPolandCountry: RoleGrant[] = [{ role: "hr_admin", companyId: null, countryCode: PL }];
  const hrGroup: RoleGrant[] = [{ role: "hr_admin", companyId: null, countryCode: null }];
  const cto: RoleGrant[] = [{ role: "cto", companyId: null, countryCode: null }];
  it("is allowed to the employee themself and to HR Admin whose grant covers the company and country", () => {
    expect(canViewPrivateEmployeeFields(employeeOnly, COMPANY_A, AE, true)).toBe(true);
    expect(canViewPrivateEmployeeFields(hrAdminA, COMPANY_A, AE, false)).toBe(true);
    expect(canViewPrivateEmployeeFields(hrGroup, COMPANY_B, PL, false)).toBe(true);
    expect(canViewPrivateEmployeeFields(hrPolandCountry, COMPANY_B, PL, false)).toBe(true);
  });
  it("is refused to HR Admin outside the company or country", () => {
    expect(canViewPrivateEmployeeFields(hrAdminA, COMPANY_B, AE, false)).toBe(false);
    expect(canViewPrivateEmployeeFields(hrPolandCountry, COMPANY_B, AE, false)).toBe(false);
  });
  it("is never given by a title alone: System Administrator, line manager, Finance, CEO, CTO", () => {
    for (const g of [sysAdmin, managerA, financeA, ceoA, cto, employeeOnly, []]) expect(canViewPrivateEmployeeFields(g, COMPANY_A, AE, false)).toBe(false);
  });
  it("a separately held HR Admin grant on a System Administrator is evaluated in its own scope", () => {
    const both: RoleGrant[] = [...sysAdmin, ...hrAdminA];
    expect(canViewPrivateEmployeeFields(both, COMPANY_A, AE, false)).toBe(true);
    expect(canViewPrivateEmployeeFields(both, COMPANY_B, AE, false)).toBe(false);
  });
});

describe("isDirectManagerOf", () => {
  it("needs a linked viewer and an assigned manager and an equal id", () => {
    expect(isDirectManagerOf("m1", "m1")).toBe(true);
    expect(isDirectManagerOf("m1", "m2")).toBe(false);
    expect(isDirectManagerOf("m1", null)).toBe(false);
    expect(isDirectManagerOf(null, "m1")).toBe(false);
  });
  it("null equals null is NOT a match (unlinked login, managerless employee)", () => {
    expect(isDirectManagerOf(null, null)).toBe(false);
    expect(isDirectManagerOf(undefined, undefined)).toBe(false);
    expect(isDirectManagerOf("", "")).toBe(false);
  });
});
