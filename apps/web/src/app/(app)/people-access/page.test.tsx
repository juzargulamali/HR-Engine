/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

let result: unknown;
vi.mock("@/lib/people-access/data", () => ({ loadPeopleAccess: async () => result }));
vi.mock("@/components/os/access-notice", () => ({ AccessNotice: ({ title, children }: { title: string; children: React.ReactNode }) => <div><h1>{title}</h1><p>{children}</p></div> }));
vi.mock("@/components/people-access/person-list", () => ({ PersonList: () => <div data-testid="directory" /> }));
vi.mock("@/components/people-access/person-detail", () => ({ PersonDetail: () => null }));
vi.mock("@/components/people-access/invite-user-form", () => ({ InviteUserForm: () => null }));
vi.mock("@/components/people-access/company-settings", () => ({ CompanySettingsView: () => null }));
vi.mock("@/components/people-access/unsaved-access-guard", () => ({ UnsavedAccessGuard: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import PeopleAccessPage from "./page";

const render_ = async () => render(await PeopleAccessPage({ searchParams: Promise.resolve({}) }));
const okData = (isGlobalFounder: boolean) => ({ kind: "ok", data: { isGlobalFounder, isSysAdmin: true, isHrAdmin: false, companies: [], managed: [], people: [], totalPeople: 0, hiddenDeactivated: 0, selected: null, tabs: [], companySettings: { projects: [], inventory: [] } } });

describe("People & Access: the way to Country appointments (FOUND-06 / PEOPLE-11 / NEW-V5)", () => {
  afterEach(cleanup);
  it("a founder without wider access gets the link and no directory", async () => {
    result = { kind: "denied", isGlobalFounder: true };
    await render_();
    expect(screen.getByRole("link", { name: "Open Country appointments" }).getAttribute("href")).toBe("/people-access/appointments");
    expect(screen.queryByTestId("directory")).toBeNull();
  });
  it("someone who is not a founder is told they cannot manage people, with no link", async () => {
    result = { kind: "denied", isGlobalFounder: false };
    await render_();
    expect(screen.getByText(/You cannot manage people or access/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Country appointments/ })).toBeNull();
  });
  it("a founder who also manages people sees Country appointments in the page's own navigation", async () => {
    result = okData(true);
    await render_();
    expect(screen.getByRole("link", { name: "Country appointments" }).getAttribute("href")).toBe("/people-access/appointments");
    expect(screen.getByTestId("directory")).toBeTruthy();
  });
  it("a System Administrator who is not a founder sees no such link", async () => {
    result = okData(false);
    await render_();
    expect(screen.queryByRole("link", { name: /Country appointments/ })).toBeNull();
  });
});
