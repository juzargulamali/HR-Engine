/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/holidays", useSearchParams: () => new URLSearchParams(), redirect: vi.fn() }));

let grants: { role: string; companyId: string | null; countryCode: string | null }[] = [];
let tables: Record<string, FakeResult> = {};
let rpcs: Record<string, FakeResult> = {};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, rpcs) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId: "e1", email: null, fullName: "Person", grants }) }));

import HolidaysPage from "./page";

const render = async () => renderToStaticMarkup((await HolidaysPage()) as never);
beforeEach(() => {
  rpcs = {};
  grants = [{ role: "employee", companyId: "c1", countryCode: null }];
  tables = {
    countries: rows([{ code: "AE", name: "United Arab Emirates" }, { code: "PL", name: "Poland" }]),
    employees: row({ country_code: "AE" }),
    public_holidays: rows([
      { id: "h1", country_code: "AE", holiday_date: "2099-12-02", name: "National Day" },
      { id: "h2", country_code: "AE", holiday_date: "2020-01-01", name: "New Year's Day" },
      { id: "h3", country_code: "PL", holiday_date: "2099-11-11", name: "Independence Day" },
    ]),
  };
});

describe("Holidays page for staff (U-22)", () => {
  it("shows what is coming in their own country first, folds the past and other countries, and drops the HR explanation and controls", async () => {
    const html = await render();
    expect(html).toContain("Coming up in United Arab Emirates");
    expect(html).toContain("National Day");
    expect(html).toContain("Earlier (1)");
    expect(html).toContain("Other countries (1)");
    expect(html).toContain("Independence Day");
    expect(html.indexOf("National Day")).toBeLessThan(html.indexOf("Independence Day"));
    for (const hr of ["Add a holiday", "leave day-count calculator", "pending confirmation", "Delete"]) expect(html).not.toContain(hr);
  });
  it("lists every country when the person's country cannot be read", async () => {
    tables.employees = failing();
    const html = await render();
    expect(html).toContain("All countries (3)");
    expect(html).toContain("is not recorded on your employee record");
  });
  it("a failed holiday read is still 'could not load', not an empty calendar", async () => {
    tables.public_holidays = failing();
    expect(await render()).toContain("Could not load the public holidays");
  });
  it("HR who manage holidays keep the full page", async () => {
    grants = [{ role: "hr_admin", companyId: null, countryCode: null }];
    const html = await render();
    expect(html).toContain("Add a holiday");
    expect(html).toContain("leave day-count calculator");
  });
});

// HR Batch 1 round 2 (Q10, LEAVE-16): a year with holidays entered is not a confirmed calendar. Fictional rows only.
describe("Holidays page: which calendars HR has confirmed for leave", () => {
  const status = (mayConfirm: boolean) => row([
    { country_code: "AE", year: 2099, state: "not_confirmed", holiday_count: 1, confirmed_at: null, confirmed_by_name: null, confirmed_holiday_count: null, may_confirm: mayConfirm },
    { country_code: "PL", year: 2099, state: "confirmed", holiday_count: 1, confirmed_at: "2098-12-01T09:00:00Z", confirmed_by_name: "Fictional HR", confirmed_holiday_count: 1, may_confirm: mayConfirm },
    { country_code: "AE", year: 2020, state: "not_confirmed", holiday_count: 1, confirmed_at: null, confirmed_by_name: null, confirmed_holiday_count: null, may_confirm: mayConfirm },
  ]);
  it("HR who manage holidays see each year's state and a confirm button only where it is not confirmed; past years are left out", async () => {
    grants = [{ role: "hr_admin", companyId: null, countryCode: null }];
    rpcs = { leave_calendar_status: status(true) };
    const html = await render();
    expect(html).toContain("Calendar confirmed for leave");
    expect(html).toContain("1 holiday entered, not confirmed as complete");
    expect(html).toContain("Confirm 2099 calendar");
    expect(html).toContain("Confirmed by Fictional HR on 1 Dec 2098");
    expect(html.match(/Confirm 2099 calendar/g)).toHaveLength(1);
    expect(html).not.toContain("calendar-status-AE-2020");
  });
  it("staff see the state for their own country, no button, and who can confirm", async () => {
    rpcs = { leave_calendar_status: status(false) };
    const html = await render();
    expect(html).toContain("calendar-status-AE-2099");
    expect(html).not.toContain("calendar-status-PL-2099");
    expect(html).toContain("An HR Admin who manages public holidays for this country can confirm it.");
    expect(html).not.toContain("Confirm 2099 calendar");
  });
  it("a failed status read says so and is never shown as confirmed", async () => {
    rpcs = { leave_calendar_status: failing() };
    const html = await render();
    expect(html).toContain("Could not load which calendars are confirmed. This does not mean they are confirmed.");
    expect(html).not.toContain("Leave for this year can be counted");
  });
});
