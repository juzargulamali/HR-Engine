/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/people-access" }));

import { PersonList } from "./person-list";
import type { PaPerson } from "@/lib/people-access/data";

const person = (key: string, name: string, accountStatus: PaPerson["accountStatus"]): PaPerson => ({
  key, userId: key, employeeId: null, name, email: null, jobTitle: null, employeeCompanyId: null, accountStatus, roles: [], grants: [],
});
const base = { companies: [], companyNames: new Map<string, string>(), showRoles: false };

describe("People & Access list: deactivated people", () => {
  afterEach(cleanup);

  it("offers to show hidden deactivated people and says how many are hidden", () => {
    render(<PersonList {...base} people={[person("u:1", "Amina", "active")]} total={1} hiddenDeactivated={3} params={{ q: "am" }} />);
    const t = screen.getByTestId("pa-deactivated-toggle");
    expect(t.textContent).toContain("3 deactivated people are hidden");
    const link = screen.getByRole("link", { name: "Show deactivated people" });
    expect(link.getAttribute("href")).toBe("/people-access?q=am&inactive=1");
  });

  it("uses the singular for one", () => {
    render(<PersonList {...base} people={[]} total={0} hiddenDeactivated={1} params={{}} />);
    expect(screen.getByTestId("pa-deactivated-toggle").textContent).toContain("1 deactivated person is hidden");
    expect(screen.getByText(/Deactivated people are hidden/)).toBeTruthy();
  });

  it("when shown, marks them and offers to hide them again, keeping the search", () => {
    render(<PersonList {...base} people={[person("u:2", "Lena", "deactivated")]} total={1} hiddenDeactivated={0} params={{ q: "le", inactive: "1" }} />);
    expect(screen.getByText("Deactivated")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Hide deactivated people" });
    expect(link.getAttribute("href")).toBe("/people-access?q=le");
  });

  it("shows no toggle when nobody is deactivated", () => {
    render(<PersonList {...base} people={[person("u:1", "Amina", "active")]} total={1} hiddenDeactivated={0} params={{}} />);
    expect(screen.queryByTestId("pa-deactivated-toggle")).toBeNull();
  });
});

describe("People & Access list: role badges from verified scope", () => {
  afterEach(cleanup);
  const withRoles = (roles: PaPerson["roles"]): PaPerson => ({ ...person("u:9", "Sam", "active"), jobTitle: "Global CEO", roles });
  it("shows Global CEO only when verified, keeps a job title as a title, and scopes a country CEO", () => {
    render(<PersonList {...base} showRoles companyNames={new Map([["c1", "Enginious A"]])} people={[
      withRoles([{ id: "1", role: "ceo", companyId: null, countryCode: null, verifiedFounder: true }, { id: "2", role: "sys_admin", companyId: null, countryCode: null }]),
      { ...withRoles([{ id: "3", role: "ceo", companyId: "c1", countryCode: null }]), key: "u:8", name: "Lee" },
      { ...withRoles([{ id: "4", role: "cto", companyId: null, countryCode: null }]), key: "u:7", name: "Kim" },
    ]} total={3} hiddenDeactivated={0} params={{}} />);
    expect(screen.getByText("Global CEO", { selector: "span[class*=badge], div" })).toBeTruthy();
    expect(screen.getByText("System Administrator")).toBeTruthy();
    expect(screen.getByText("CEO of Enginious A")).toBeTruthy();
    expect(screen.getByText("CTO")).toBeTruthy();
  });
});

describe("People & Access list: a failed directory read", () => {
  afterEach(cleanup);
  it("says it could not load, with a reload link that keeps the search, and never 'No one matches'", () => {
    render(<PersonList {...base} people={[]} total={0} hiddenDeactivated={0} params={{ q: "am" }} readFailed />);
    expect(screen.getByTestId("pa-read-failed").textContent).toContain("Couldn't load people.");
    expect(screen.getByRole("link", { name: "Try again" }).getAttribute("href")).toBe("/people-access?q=am");
    expect(screen.queryByText(/No one matches/)).toBeNull();
  });
  it("a genuinely empty search still says no one matches", () => {
    render(<PersonList {...base} people={[]} total={0} hiddenDeactivated={0} params={{ q: "zz" }} />);
    expect(screen.getByText(/No one matches/)).toBeTruthy(); expect(screen.queryByTestId("pa-read-failed")).toBeNull();
  });
});
