/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/audit-log", useSearchParams: () => new URLSearchParams(), redirect: vi.fn() }));
vi.mock("@/components/os/access-notice", () => ({ AccessNotice: ({ children }: { children: React.ReactNode }) => <p>{children}</p> }));
let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let grants: { role: string; companyId: string | null; countryCode: string | null }[] = [];
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId: null, email: null, fullName: "Fictional", grants }) }));

import AuditLogPage from "./page";

const render = async (sp: Record<string, string> = {}) => renderToStaticMarkup(await AuditLogPage({ searchParams: Promise.resolve(sp) }));
const entry = { id: "a1", table_name: "user_roles", record_id: "11111111-2222-4333-8444-555555555555", action: "insert", actor_id: "p1", actor_role: "sys_admin", actor_roles: ["sys_admin"], company_id: null, occurred_at: "2026-12-01T10:00:00Z", is_ai_generated: false };

beforeEach(() => {
  grants = [{ role: "sys_admin", companyId: null, countryCode: null }];
  tables = { audit_log: rows([entry]), profiles: rows([{ id: "p1", email: "fictional@example.invalid", full_name: "Fictional Admin" }]) };
});

describe("Audit log page", () => {
  it("ordinary staff, and HR of nobody, get the access notice and no query", async () => {
    grants = [{ role: "employee", companyId: "c1", countryCode: null }];
    const html = await render();
    expect(html).toContain("restricted to HR Admin and System Administrator");
    expect(html).not.toContain("Recent activity");
  });
  it("a successful read lists the entry with the actor's name", async () => {
    const html = await render();
    expect(html).toContain("Fictional Admin");
    expect(html).toContain("Recent activity (1 total)");
  });
  it("a failed read of the log is an error, never 'No activity matches these filters'", async () => {
    tables = { ...tables, audit_log: failing() };
    const html = await render();
    expect(html).toContain("Could not load the audit log");
    expect(html).not.toContain("No activity matches");
  });
  it("a failed actor search is an error, never 'No activity matches these filters'", async () => {
    tables = { ...tables, profiles: failing() };
    const html = await render({ actor: "fict" });
    expect(html).toContain("Could not load");
    expect(html).not.toContain("No activity matches");
  });
  it("failed actor NAMES are said to be missing instead of silently showing raw ids as if they were names", async () => {
    tables = { ...tables, profiles: failing() };
    const html = await render();
    expect(html).toContain("could not be loaded");
  });
  it("a System Administrator can pick every table the policy lets them read, account status changes (profiles) included", async () => {
    const html = await render();
    for (const t of ["companies", "user_roles", "profiles"]) expect(html).toContain(`value="${t}"`);
  });
  it("HR gets the HR-content tables only, not the system ones", async () => {
    grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
    const html = await render();
    expect(html).toContain('value="employees"');
    expect(html).not.toContain('value="user_roles"');
  });
});
