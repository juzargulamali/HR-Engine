import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/email-link", () => ({ createEmailLinkClient: vi.fn() }));
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { appointExecutive, endAppointment } from "./appointments";
import { assignRole } from "./users";

const ME = "11111111-1111-4111-8111-111111111111", THEM = "22222222-2222-4222-8222-222222222222", CO = "33333333-3333-4333-8333-333333333333";
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const session = (role: string) => ({ userId: ME, email: "x@example.invalid", fullName: "X", grants: [{ role, companyId: null, countryCode: null }], employeeId: null }) as never;
afterEach(() => vi.clearAllMocks());

describe("country CEO and CTO appointments", () => {
  it("inserts one company-scoped row with the signed-in client and reports the database's refusal in plain words", async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(session("ceo"));
    const insert = vi.fn().mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: { code: "42501", message: 'new row violates row-level security policy for table "user_roles"' } }).mockResolvedValueOnce({ error: { code: "23505", message: "dup" } });
    vi.mocked(createClient).mockResolvedValue({ from: () => ({ insert }) } as never);
    expect(await appointExecutive({ error: null }, form({ userId: THEM, role: "cto", companyId: CO }))).toEqual({ error: null });
    expect(insert).toHaveBeenCalledWith({ user_id: THEM, role: "cto", company_id: CO });
    expect((await appointExecutive({ error: null }, form({ userId: THEM, role: "ceo", companyId: CO }))).error).toMatch(/Only the CEO or CTO can appoint/);
    expect((await appointExecutive({ error: null }, form({ userId: THEM, role: "ceo", companyId: CO }))).error).toMatch(/already holds that post/);
  });
  it("refuses a missing company, any other role and a self-appointment before reaching the database", async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(session("ceo"));
    expect((await appointExecutive({ error: null }, form({ userId: THEM, role: "cto", companyId: "" }))).error).toMatch(/Nothing was appointed/);
    expect((await appointExecutive({ error: null }, form({ userId: THEM, role: "sys_admin", companyId: CO }))).error).toMatch(/Nothing was appointed/);
    expect((await appointExecutive({ error: null }, form({ userId: ME, role: "cto", companyId: CO }))).error).toMatch(/cannot give yourself/);
    expect(createClient).not.toHaveBeenCalled();
  });
  it("ending an appointment twice says so and changes nothing the second time", async () => {
    vi.mocked(createClient).mockResolvedValue({ rpc: vi.fn().mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: { message: "This role grant no longer exists" } }) } as never);
    expect(await endAppointment("g1")).toEqual({ error: null });
    expect((await endAppointment("g1")).error).toMatch(/already ended/);
  });
  it("closeout: the ordinary role form never appoints a country CEO or CTO for a System Administrator, even for one company", async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(session("sys_admin"));
    for (const role of ["ceo", "cto"]) {
      const r = await assignRole({ error: null }, form({ userId: THEM, role, companyId: CO }));
      expect(r.error).toMatch(/appointed by the CEO or CTO.*Nothing was granted/);
    }
    expect(createClient).not.toHaveBeenCalled();
  });
  it("the ordinary role form refuses an all-companies CEO or CTO before the database has to", async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(session("sys_admin"));
    const r = await assignRole({ error: null }, form({ userId: THEM, role: "ceo", companyId: "__all_companies__", confirmAllCompanies: "yes" }));
    expect(r.error).toMatch(/global CEO and CTO posts are fixed/);
    expect(createClient).not.toHaveBeenCalled();
  });
});
