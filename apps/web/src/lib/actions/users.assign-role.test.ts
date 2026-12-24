import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/email-link", () => ({ createEmailLinkClient: () => ({}) }));

const inserted: Record<string, unknown>[] = [];
let insertError: { code?: string; message: string } | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: (table: string) => ({ insert: async (row: Record<string, unknown>) => { if (!insertError) inserted.push({ table, ...row }); return { error: insertError }; } }) }),
}));
let sessionUser: string | null = "me";
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => (sessionUser ? { userId: sessionUser, email: null, fullName: null, grants: [{ role: "sys_admin", companyId: null, countryCode: null }], employeeId: null } : null) }));

import { assignRole } from "./users";
import { ALL_COMPANIES_CHOICE, roleScopeText } from "@/lib/people-access/role-scope";

// HR Batch 1 (PEOPLE-11, FOUND-06, Q08): a role for every company is never the silent result of leaving the company blank, and nobody
// grants themselves a role. The database refuses a self-grant on every path; these tests cover the form's action. Fictional ids.
const OTHER = "11111111-1111-4111-8111-111111111111";
const ME = "22222222-2222-4222-8222-222222222222";
const CO = "33333333-3333-4333-8333-333333333333";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };

beforeEach(() => { inserted.length = 0; insertError = null; sessionUser = ME; });

describe("assignRole", () => {
  it("a named company grants the role for that company only", async () => {
    expect(await assignRole({ error: null }, fd({ userId: OTHER, role: "finance", companyId: CO }))).toEqual({ error: null });
    expect(inserted).toEqual([{ table: "user_roles", user_id: OTHER, role: "finance", company_id: CO }]);
  });

  it("a blank company grants nothing, for an executive, HR, Finance or any other role, and says how to choose every company on purpose", async () => {
    for (const role of ["ceo", "cto", "hr_admin", "finance", "sys_admin", "employee"]) {
      const r = await assignRole({ error: null }, fd({ userId: OTHER, role, companyId: "" }));
      expect(r.error, role).toMatch(/Choose the company this role is for/);
      expect(r.error).toMatch(/Nothing was granted/);
    }
    const missing = new FormData(); missing.append("userId", OTHER); missing.append("role", "finance");   // the field not sent at all
    expect((await assignRole({ error: null }, missing)).error).toMatch(/Choose the company this role is for/);
    expect(inserted).toEqual([]);
  });

  it("All companies needs the explicit choice AND the confirmation; only then is the grant made with no company", async () => {
    expect((await assignRole({ error: null }, fd({ userId: OTHER, role: "hr_admin", companyId: ALL_COMPANIES_CHOICE }))).error).toMatch(/Confirm that this role should apply to every company/);
    expect((await assignRole({ error: null }, fd({ userId: OTHER, role: "hr_admin", companyId: ALL_COMPANIES_CHOICE, confirmAllCompanies: "no" }))).error).toMatch(/Confirm/);
    expect(inserted).toEqual([]);
    expect(await assignRole({ error: null }, fd({ userId: OTHER, role: "hr_admin", companyId: ALL_COMPANIES_CHOICE, confirmAllCompanies: "yes" }))).toEqual({ error: null });
    expect(inserted).toEqual([{ table: "user_roles", user_id: OTHER, role: "hr_admin", company_id: null }]);
  });

  it("nobody grants themselves a role, for one company or for all; nothing is written", async () => {
    expect((await assignRole({ error: null }, fd({ userId: ME, role: "finance", companyId: CO }))).error).toMatch(/cannot give yourself a role/);
    expect((await assignRole({ error: null }, fd({ userId: ME, role: "ceo", companyId: ALL_COMPANIES_CHOICE, confirmAllCompanies: "yes" }))).error).toMatch(/cannot give yourself a role/);
    expect(inserted).toEqual([]);
  });

  it("the database's refusal (for example a self-grant by a path this action did not see) is shown, and a signed-out person is told to sign in", async () => {
    insertError = { code: "42501", message: "You cannot give yourself a role or widen your own access. Another System Administrator must do it." };
    expect((await assignRole({ error: null }, fd({ userId: OTHER, role: "finance", companyId: CO }))).error).toMatch(/cannot give yourself a role/);
    sessionUser = null;
    expect((await assignRole({ error: null }, fd({ userId: OTHER, role: "finance", companyId: CO }))).error).toMatch(/Sign in again/);
  });
});

describe("how a grant's scope reads on the role screen", () => {
  it("a company is named, no company is 'All companies', and a country with no company says it gives no company access", () => {
    expect(roleScopeText({ companyId: CO }, "Fictional Co LLC")).toBe("Fictional Co LLC");
    expect(roleScopeText({ companyId: null, countryCode: null })).toBe("All companies");
    expect(roleScopeText({ companyId: null, countryCode: "SA" })).toBe("SA only: no company access until companies are named");
  });
});
