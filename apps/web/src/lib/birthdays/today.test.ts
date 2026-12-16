import { describe, expect, it } from "vitest";
import type { RoleGrant } from "@enginious-hr/domain";
import { isExecutiveViewer, presentBirthdays, type BirthdayRow } from "./today";

// Who is on the list (audience, clock, eligibility, 29 February) is decided by the database operation and is tested there with an injected clock
// (packages/rls-tests/test/birthdays_today.rls.test.ts). This file covers what the page does with the answer.
const g = (role: RoleGrant["role"], companyId: string | null = null, countryCode: string | null = null): RoleGrant => ({ role, companyId, countryCode });
const row = (kind: "self" | "colleague", name: string, country = "AE", given: string | null = null): BirthdayRow => ({ kind, display_name: name, given_name: given, country_code: country });

describe("presentBirthdays", () => {
  it("separates the personal birthday from the colleagues and keeps the verified given name", () => {
    const r = presentBirthdays([row("colleague", "Una Unrelated"), row("self", "Eve Employee", "AE", "Eve"), row("colleague", "Leo Lead")], false);
    expect(r.self).toEqual({ givenName: "Eve" });
    expect(r.notices.map((n) => n.name)).toEqual(["Leo Lead", "Una Unrelated"]);
  });
  it("the self row never becomes a notice (no repeat in the team list)", () => {
    const r = presentBirthdays([row("self", "Eve Employee", "AE", "Eve")], false);
    expect(r.notices).toEqual([]);
  });
  it("no given name available keeps a neutral greeting (null, never a guessed name)", () => {
    expect(presentBirthdays([row("self", "Eve Employee", "AE", "  ")], false).self).toEqual({ givenName: null });
    expect(presentBirthdays([], false).self).toBeNull();
  });
  it("region labels only for executives: UAE, Saudi Arabia, Poland", () => {
    const rows = [row("colleague", "A One", "AE"), row("colleague", "B Two", "SA"), row("colleague", "C Three", "PL")];
    expect(presentBirthdays(rows, true).notices.map((n) => n.regionLabel)).toEqual(["UAE", "Saudi Arabia", "Poland"]);
    expect(presentBirthdays(rows, false).notices.map((n) => n.regionLabel)).toEqual([null, null, null]);
  });
  it("carries no identifier, date, age or contact: only name and region label", () => {
    const n = presentBirthdays([row("colleague", "A One")], true).notices[0]!;
    expect(Object.keys(n).sort()).toEqual(["name", "regionLabel"]);
  });
});

describe("isExecutiveViewer (label display only; the database decides the audience)", () => {
  it("CEO or CTO of any scope, never another role", () => {
    expect(isExecutiveViewer([g("ceo", "c1", "PL")])).toBe(true);
    expect(isExecutiveViewer([g("cto")])).toBe(true);
    for (const r of ["hr_admin", "finance", "sys_admin", "line_manager"] as const) expect(isExecutiveViewer([g(r)])).toBe(false);
  });
});
