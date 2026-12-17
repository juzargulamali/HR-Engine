/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, rows, row, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/admin/companies", useSearchParams: () => new URLSearchParams(), redirect: vi.fn() }));
vi.mock("@/components/os/access-notice", () => ({ AccessNotice: ({ title, children }: { title: string; children: React.ReactNode }) => <section><h1>{title}</h1><p>{children}</p></section> }));
vi.mock("./companies/create-company-form", () => ({ CreateCompanyForm: () => null }));
vi.mock("./companies/issuer-details-button", () => ({ IssuerDetailsButton: () => null }));
vi.mock("./companies/deactivate-or-restore-company-button", () => ({ DeactivateOrRestoreCompanyButton: () => null }));
vi.mock("../ai-suggestions/draft-decision-buttons", () => ({ DraftDecisionButtons: () => null }));
let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
let grants: { role: string; companyId: string | null; countryCode: string | null }[] = [];
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, rpcs) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId: null, email: null, fullName: "Fictional", grants }) }));

import AdminLayout from "./layout";
import CompaniesPage from "./companies/page";
import BackgroundProcessingPage from "./background-processing/page";
import AiSuggestionsPage from "../ai-suggestions/page";

const html = async (el: Promise<React.ReactElement | null> | React.ReactElement | null) => renderToStaticMarkup((await el) as React.ReactElement);
const status = { stale: false, open_failures: 0, windows_policy_active: false, scheduler_ready: { ready: true, reasons: [] }, last_success_at: null, work_remaining: { open_periods: 0, open_windowed_sessions: 0, unresolved_failures: 0, unrouted_window_requests: 0 }, database_fingerprint: "fict-fp" };

beforeEach(() => {
  grants = [{ role: "sys_admin", companyId: null, countryCode: null }];
  tables = { companies: rows([{ id: "c1", legal_name: "Fictional Aurora LLC", country_code: "AE", default_currency: "AED", deleted_at: null }]), countries: rows([{ code: "AE", name: "United Arab Emirates" }]), ai_drafts: rows([]) };
  rpcs = { recovery_scheduler_status: row(status) };
});

describe("Administration screens", () => {
  it("only a System Administrator gets past the Administration layout; HR Admin, an employee and a company-scoped role do not", async () => {
    for (const g of [[{ role: "hr_admin", companyId: "c1", countryCode: null }], [{ role: "employee", companyId: "c1", countryCode: null }], []]) {
      grants = g;
      const out = await html(AdminLayout({ children: <p>secret admin content</p> }));
      expect(out).toContain("System Administrator role");
      expect(out).not.toContain("secret admin content");
    }
    grants = [{ role: "sys_admin", companyId: null, countryCode: null }];
    expect(await html(AdminLayout({ children: <p>secret admin content</p> }))).toContain("secret admin content");
  });
  it("Companies: lists, says 'No companies yet' only for a successful empty read, and names a failed read", async () => {
    expect(await html(CompaniesPage())).toContain("Fictional Aurora LLC");
    tables = { ...tables, companies: rows([]) };
    expect(await html(CompaniesPage())).toContain("No companies yet.");
    tables = { ...tables, companies: failing() };
    const bad = await html(CompaniesPage());
    expect(bad).toContain("Could not load the companies");
    expect(bad).not.toContain("No companies yet");
    tables = { ...tables, companies: rows([]), countries: failing() };
    expect(await html(CompaniesPage())).toContain("Could not load the companies");
  });
  it("Background processing: a failed or refused status read says it could not load; it never shows a healthy status", async () => {
    expect(await html(BackgroundProcessingPage())).toContain("verified running");
    rpcs = { recovery_scheduler_status: failing("Only HR Admin or Sys Admin may read the Recovery Leave processor status.") };
    const bad = await html(BackgroundProcessingPage());
    expect(bad).toContain("Could not load the background processing status");
    expect(bad).not.toContain("verified running");
  });
  it("AI suggestions: restricted to HR Admin and Sys Admin; an empty read says none pending; a failed read says it could not load", async () => {
    grants = [{ role: "employee", companyId: "c1", countryCode: null }];
    expect(await html(AiSuggestionsPage())).toContain("restricted to HR Admin and Sys Admin");
    grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
    expect(await html(AiSuggestionsPage())).toContain("No pending AI suggestions.");
    tables = { ...tables, ai_drafts: failing() };
    const bad = await html(AiSuggestionsPage());
    expect(bad).toContain("Could not load the AI suggestions");
    expect(bad).not.toContain("No pending AI suggestions");
  });
});
