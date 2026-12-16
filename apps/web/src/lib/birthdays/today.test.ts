import { describe, expect, it } from "vitest";
import type { RoleGrant } from "@enginious-hr/domain";
import { isExecutiveViewer, selectBirthdayNotices, type BirthdayCandidate, type BirthdayViewer } from "./today";

// Fictional people, a fixed clock. Companies: UAE-1 (AE), UAE-2 (AE, a second company), SA-1 (SA), PL-1 (PL).
const UAE1 = "c-uae-1", UAE2 = "c-uae-2", SA1 = "c-sa-1", PL1 = "c-pl-1";
const person = (id: string, first: string, company: string, country: string, dob: string | null, extra: Partial<BirthdayCandidate> = {}): BirthdayCandidate => ({
  id, first_name: first, last_name: "Test", date_of_birth: dob, company_id: company, country_code: country, employment_status: "active", deleted_at: null, termination_date: null, ...extra,
});
const NOON = new Date("2026-06-10T08:00:00Z"); // 12:00 Dubai, 10:00 Warsaw, 11:00 Riyadh: the same date everywhere
const people: BirthdayCandidate[] = [
  person("ana", "Ana", UAE1, "AE", "1990-06-10"),            // birthday today, UAE company 1
  person("bo", "Bo", UAE1, "AE", "1985-06-10"),              // simultaneous
  person("cy", "Cy", UAE2, "AE", "1992-06-10"),              // same country, other company
  person("di", "Di", SA1, "SA", "1988-06-10"),
  person("ed", "Ed", PL1, "PL", "1995-06-10"),
  person("fay", "Fay", UAE1, "AE", "1990-06-09"),            // yesterday
  person("gus", "Gus", UAE1, "AE", "1990-06-11"),            // tomorrow
  person("hal", "Hal", UAE1, "AE", null),                    // no date of birth
  person("ivy", "Ivy", UAE1, "AE", "1990-06-10", { employment_status: "terminated" }),
  person("jon", "Jon", UAE1, "AE", "1990-06-10", { deleted_at: "2026-01-01T00:00:00Z" }),
  person("kim", "Kim", UAE1, "AE", "1990-06-10", { termination_date: "2026-06-01" }),
];
const viewer = (employeeId: string | null, companyId: string | null, countryCode: string | null, grants: RoleGrant[] = []): BirthdayViewer => ({ employeeId, companyId, countryCode, grants });
const names = (v: BirthdayViewer, c = people, now = NOON) => selectBirthdayNotices(v, c, now).map((n) => n.name.replace(" Test", ""));
const g = (role: RoleGrant["role"], companyId: string | null = null, countryCode: string | null = null): RoleGrant => ({ role, companyId, countryCode });

describe("Birthdays today: audience", () => {
  it("an ordinary employee sees colleagues of their own company AND country, not themselves", () => {
    expect(names(viewer("zed", UAE1, "AE", [g("employee", UAE1)]))).toEqual(["Ana", "Bo"]);
    expect(names(viewer("ana", UAE1, "AE", [g("employee", UAE1)]))).toEqual(["Bo"]); // own greeting says it once
  });
  it("same country but another company, and same company but another country, are different audiences", () => {
    expect(names(viewer("zed", UAE2, "AE"))).toEqual(["Cy"]);
    expect(names(viewer("zed", UAE1, "SA"))).toEqual([]);
    expect(names(viewer("zed", SA1, "SA"))).toEqual(["Di"]);
    expect(names(viewer("zed", PL1, "PL"))).toEqual(["Ed"]);
  });
  it("a manager, HR Admin, Finance user and System Administrator get the same local audience as anybody else", () => {
    for (const role of ["line_manager", "hr_admin", "finance", "sys_admin"] as const) expect(names(viewer("zed", UAE1, "AE", [g(role, UAE1)]))).toEqual(["Ana", "Bo"]);
  });
  it("every active CEO or CTO sees every region, whatever their own scope", () => {
    const all = ["Ana", "Bo", "Cy", "Di", "Ed"];
    expect(names(viewer("x", PL1, "PL", [g("ceo", PL1)]))).toEqual(all);               // Poland-only CEO sees UAE and Saudi
    expect(names(viewer("x", UAE1, "AE", [g("cto", UAE1)]))).toEqual(all);             // UAE-only CTO sees Poland and Saudi
    expect(names(viewer("x", SA1, "SA", [g("ceo", null, "SA")]))).toEqual(all);        // country-scoped
    expect(names(viewer("x", UAE1, "AE", [g("ceo")]))).toEqual(all);                   // group CEO
  });
  it("an executive entry carries a region label; a local entry carries none", () => {
    expect(selectBirthdayNotices(viewer("x", PL1, "PL", [g("ceo", PL1)]), people, NOON).map((n) => n.regionLabel)).toEqual(["UAE", "UAE", "UAE", "Saudi Arabia", "Poland"]);
    expect(selectBirthdayNotices(viewer("zed", UAE1, "AE"), people, NOON).every((n) => n.regionLabel === null)).toBe(true);
  });
  it("the role decides, never a job title; a revoked role is not in the grants and gives nothing", () => {
    expect(isExecutiveViewer([g("employee", UAE1), g("hr_admin", UAE1)])).toBe(false);
    expect(isExecutiveViewer([])).toBe(false);
    expect(names(viewer("zed", UAE1, "AE", []))).toEqual(["Ana", "Bo"]);
  });
  it("a person with several roles gets the widest of their notice audiences (executive) and nothing more", () => {
    expect(names(viewer("zed", UAE1, "AE", [g("employee", UAE1), g("hr_admin", UAE1), g("cto", UAE1)]))).toHaveLength(5);
  });
  it("no verified membership: an unlinked System Administrator or a login with no company/country sees nobody; an unlinked executive still sees all regions", () => {
    expect(names(viewer(null, null, null, [g("sys_admin")]))).toEqual([]);
    expect(names(viewer("zed", null, null, [g("employee")]))).toEqual([]);
    expect(names(viewer(null, null, null, [g("ceo")]))).toHaveLength(5);
  });
});

describe("Birthdays today: who is announced", () => {
  const exec = viewer("x", UAE1, "AE", [g("ceo")]);
  it("not yesterday, not tomorrow, nobody celebrating gives an empty list", () => {
    expect(names(exec, people, new Date("2026-06-12T08:00:00Z"))).toEqual([]);
    const d9 = names(exec, people, new Date("2026-06-09T08:00:00Z")); expect(d9).toEqual(["Fay"]);
    const d11 = names(exec, people, new Date("2026-06-11T08:00:00Z")); expect(d11).toEqual(["Gus"]);
  });
  it("leaves out a missing date of birth, a former employee (terminated, removed, past termination date)", () => {
    expect(names(exec)).not.toContain("Hal"); expect(names(exec)).not.toContain("Ivy"); expect(names(exec)).not.toContain("Jon"); expect(names(exec)).not.toContain("Kim");
  });
  it("uses the celebrant's own local midnight (Dubai and Riyadh start 11 June before Warsaw does)", () => {
    const late = new Date("2026-06-10T21:30:00Z");
    const c = [person("dubai", "Dubai", UAE1, "AE", "1990-06-11"), person("warsaw", "Warsaw", PL1, "PL", "1990-06-11"), person("riyadh", "Riyadh", SA1, "SA", "1990-06-11")];
    expect(names(exec, c, late)).toEqual(["Dubai", "Riyadh"]);          // 11 June has started in UTC+4 and UTC+3, not yet in Warsaw (UTC+2 in June)
    expect(names(exec, c, new Date("2026-06-10T22:30:00Z"))).toEqual(["Dubai", "Riyadh", "Warsaw"]);
  });
  it("a 29 February birthday shows on 28 February in a non-leap year and on 29 February in a leap year", () => {
    const leap = [person("lea", "Lea", UAE1, "AE", "2000-02-29")];
    expect(names(exec, leap, new Date("2027-02-28T08:00:00Z"))).toEqual(["Lea"]);
    expect(names(exec, leap, new Date("2027-03-01T08:00:00Z"))).toEqual([]);
    expect(names(exec, leap, new Date("2028-02-29T08:00:00Z"))).toEqual(["Lea"]);
    expect(names(exec, leap, new Date("2028-02-28T08:00:00Z"))).toEqual([]);
  });
});

describe("Birthdays today: nothing private leaves", () => {
  it("a notice has only an id, a display name and a region label: no date of birth, year, age, contact or profile link", () => {
    for (const n of selectBirthdayNotices(viewer("x", UAE1, "AE", [g("ceo")]), people, NOON)) {
      expect(Object.keys(n).sort()).toEqual(["id", "name", "regionLabel"]);
      expect(JSON.stringify(n)).not.toMatch(/1990|1985|1992|1988|1995|@|\+971|\/employees\//);
    }
  });
});
