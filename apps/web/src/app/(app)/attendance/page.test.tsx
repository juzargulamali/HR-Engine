/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, rows, type FakeResult } from "@/test/fake-supabase";

// Attendance (fictional data): a failed read is not "No attendance recorded yet", a row of zeros or "No active employees".
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/attendance", useSearchParams: () => new URLSearchParams(), redirect: vi.fn() }));

let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
let session: Record<string, unknown> = {};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, rpcs) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => session }));

import AttendancePage from "./page";

const page = async () => renderToStaticMarkup((await AttendancePage({ searchParams: Promise.resolve({}) } as never)) as React.ReactElement);
const COMPANY = { id: "c1", legal_name: "Fictional Enginious UAE LLC", country_code: "AE" };

describe("My Attendance (an employee's own record)", () => {
  beforeEach(() => { session = { userId: "u1", employeeId: "e1", email: null, fullName: "Eve", grants: [] }; rpcs = {}; tables = { companies: rows([COMPANY]) }; });

  it("the record cannot be read: says so, never 'No attendance recorded yet.'", async () => {
    tables = { ...tables, attendance_records: failing() };
    const html = await page();
    expect(html).toContain("Could not load your attendance record");
    expect(html).not.toContain("No attendance recorded yet.");
  });
  it("a real empty record keeps its empty state; a record that loaded is shown", async () => {
    tables = { ...tables, attendance_records: rows([]) };
    expect(await page()).toContain("No attendance recorded yet.");
    tables = { ...tables, attendance_records: rows([{ id: "a1", work_date: "2041-03-03", hours_worked: 8, status: "present" }]) };
    const html = await page();
    expect(html).toContain("2041-03-03");
    expect(html).not.toContain("Could not load");
  });
});

describe("the attendance register (HR)", () => {
  beforeEach(() => {
    session = { userId: "u2", employeeId: "e2", email: null, fullName: "Hana", grants: [{ role: "hr_admin", companyId: "c1", countryCode: null }] };
    tables = { companies: rows([COMPANY]) };
    rpcs = {};
  });

  it("the register cannot be read: one load error with a retry, and no zero counts or 'No active employees' drawn as fact", async () => {
    rpcs = { attendance_register_for_date: failing("permission denied for function attendance_register_for_date") };
    const html = await page();
    expect(html).toContain("Could not load the attendance register");
    expect(html).toContain("Try again");
    expect(html).not.toContain("permission denied");                      // the database's own words are not shown to staff
    expect(html).not.toContain("No active employees in this company yet.");
    expect(html).not.toContain("Live clock status");                      // the four count tiles are not drawn
    expect(html).not.toContain("No clock evidence");
  });
  it("a company with nobody in it keeps its real empty state", async () => {
    rpcs = { attendance_register_for_date: rows([]) };
    const html = await page();
    expect(html).toContain("No active employees in this company yet.");
    expect(html).not.toContain("Could not load the attendance register");
    expect(html).toContain("Live clock status");
  });
});
