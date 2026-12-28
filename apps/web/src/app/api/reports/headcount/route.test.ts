import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: { id: "u1" } as null | { id: string },
  session: null as null | { grants: { role: string; companyId: string | null; countryCode: string | null }[]; loadFailed?: boolean },
  rows: [] as Record<string, unknown>[],
  selected: "",
  fail: false,
}));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => state.session }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ({ data: null, error: null }),   // the download log (row 111)
    auth: { getUser: async () => ({ data: { user: state.user } }) },
    from: () => {
      const chain = { select: (cols: string) => { state.selected = cols; return chain; }, is: () => chain, order: async () => (state.fail ? { data: null, error: { message: "secret detail" } } : { data: state.rows, error: null }) };
      return chain;
    },
  }),
}));

import { GET } from "./route";

const person = (over: Record<string, unknown> = {}) => ({ employee_number: "F-1", first_name: "Fictional", last_name: "Person", country_code: "AE", job_title: "Technician", employment_status: "active", employment_type: "full_time", hire_date: "2024-01-01", termination_date: null, ...over });

beforeEach(() => { state.user = { id: "u1" }; state.session = { grants: [{ role: "hr_admin", companyId: "c1", countryCode: null }] }; state.rows = [person()]; state.fail = false; state.selected = ""; });

describe("GET /api/reports/headcount", () => {
  it("is for the people the Employees screen shows the button to: an HR Admin of any company or a System Administrator", async () => {
    expect((await GET()).status).toBe(200);
    state.session = { grants: [{ role: "sys_admin", companyId: null, countryCode: null }] };
    expect((await GET()).status).toBe(200);
    for (const role of ["employee", "line_manager", "finance", "ceo", "cto"]) {
      state.session = { grants: [{ role, companyId: "c1", countryCode: null }] };
      const res = await GET();
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain("Fictional");
    }
    state.user = null;
    expect((await GET()).status).toBe(401);
  });

  it("a failed read says it could not load and gives no file and no database detail", async () => {
    state.session = { grants: [], loadFailed: true };
    expect((await GET()).status).toBe(503);
    state.session = { grants: [{ role: "hr_admin", companyId: "c1", countryCode: null }] };
    state.fail = true;
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("secret detail");
  });

  it("neutralises formula cells and never asks for a private field", async () => {
    state.rows = [person({ first_name: "=HYPERLINK(\"http://example.test\")", last_name: "+1", job_title: "@cmd, with comma", employee_number: "-9" })];
    const res = await GET();
    const body = await res.text();
    const line = body.trimEnd().split("\r\n")[1]!;
    expect(line.startsWith("'-9,\"'=HYPERLINK(\"\"http://example.test\"\")\",'+1,AE,\"'@cmd, with comma\",active,full_time,2024-01-01,")).toBe(true);
    for (const field of ["personal_email", "phone", "date_of_birth", "nationality", "gender"]) expect(state.selected).not.toContain(field);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});
