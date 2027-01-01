/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/reimbursements", redirect: vi.fn() }));
vi.mock("./expense-form", () => ({ ExpenseForm: ({ defaultCurrency }: { defaultCurrency: string }) => <form data-currency={defaultCurrency}>Add expense</form> }));
vi.mock("./delete-draft-claim-button", () => ({ DeleteDraftClaimButton: () => null }));
vi.mock("@/components/workspace/list-memory", () => ({ RememberList: () => null }));

let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
let grants: { role: string; companyId: string | null; countryCode: string | null }[] = [];
let employeeId: string | null = "e1";
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, rpcs) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId, email: null, fullName: "Aisha", grants }) }));

import ReimbursementsPage from "./page";

const render = async () => renderToStaticMarkup(await ReimbursementsPage());

beforeEach(() => {
  rpcs = {}; grants = []; employeeId = "e1";
  tables = {
    reimbursement_claims: rows([{ id: "c1", claim_date: "2026-10-30", currency: "PLN", total_amount: 120, status: "draft" }]),
    employees: row({ company_id: "co1" }),
    companies: row({ default_currency: "PLN" }),
  };
});

describe("My reimbursements", () => {
  it("healthy: lists claims and pre-fills the company's currency", async () => {
    const html = await render();
    expect(html).toContain("PLN 120");
    expect(html).toContain('data-currency="PLN"');
  });
  it("a failed claims read is an error, not 'No claims yet' (which invites a duplicate)", async () => {
    tables = { ...tables, reimbursement_claims: failing() };
    const html = await render();
    expect(html).toContain("Could not load your claims");
    expect(html).not.toContain("No earlier claims");
  });
  it("a failed company read never pre-fills a made-up AED", async () => {
    tables = { ...tables, companies: failing() };
    const html = await render();
    expect(html).toContain("Could not load your company");
    expect(html).not.toContain('data-currency="AED"');
    expect(html).not.toContain("data-currency");
  });
  it("a successful read with no claims still says so", async () => {
    tables = { ...tables, reimbursement_claims: rows([]) };
    expect(await render()).toContain("No earlier claims");
  });
});

describe("An approved claim's place on payroll (PEOPLE-14)", () => {
  const approved = { id: "c9", claim_date: "2026-10-30", currency: "PLN", total_amount: 80, status: "approved" };
  const pos = (over: Record<string, unknown>) => rows([{ claim_id: "c9", payroll_position: "not_on_a_run", run_id: null, period_month: null, period_year: null, run_status: null, sent_at: null, ...over }]);

  it("the claimant sees each position in words, and never 'no further action needed'", async () => {
    tables = { ...tables, reimbursement_claims: rows([approved]) };
    rpcs = { claim_payroll_positions: pos({}) };
    let html = await render();
    expect(html).toContain("Approved. Not on a payroll run yet.");
    expect(html).not.toMatch(/no further action/i);
    rpcs = { claim_payroll_positions: pos({ payroll_position: "on_a_run_not_sent", period_month: 11, period_year: 2026, run_status: "draft" }) };
    expect(await render()).toContain("Included in the 11/2026 payroll run (draft, not sent yet)");
    rpcs = { claim_payroll_positions: pos({ payroll_position: "on_a_sent_run", period_month: 11, period_year: 2026, run_status: "approved", sent_at: "2026-12-01T08:00:00Z" }) };
    html = await render();
    expect(html).toContain("marked as sent on 1 Dec 2026");
    expect(html).toContain("Sent is not proof of payment");
  });

  it("a failed position read says it could not be loaded", async () => {
    tables = { ...tables, reimbursement_claims: rows([approved]) };
    rpcs = { claim_payroll_positions: failing() };
    expect(await render()).toContain("Its place on payroll could not be loaded");
  });

  it("Finance sees the approved claims of the chosen company with their payroll position; others get no such list", async () => {
    expect(await render()).not.toContain("finance-approved-claims");
    grants = [{ role: "finance", companyId: "co1", countryCode: null }];
    tables = { ...tables, companies: rows([{ id: "co1", legal_name: "Fictional Alder LLC", default_currency: "PLN" }, { id: "co2", legal_name: "Fictional Beech LLC", default_currency: "PLN" }]),
      employees: rows([{ id: "e7", first_name: "Fictional", last_name: "Claimant", company_id: "co1" }]),
      reimbursement_claims: rows([{ ...approved, employee_id: "e7" }]) };
    rpcs = { claim_payroll_positions: pos({ payroll_position: "on_a_sent_run", run_id: "r1", period_month: 11, period_year: 2026, run_status: "approved", sent_at: "2026-12-01T08:00:00Z" }) };
    const html = await render();
    expect(html).toContain("Approved claims: Fictional Alder LLC");
    expect(html).toContain("Fictional Claimant");
    expect(html).toContain("On a sent run (not proof of payment)");
    expect(html).toContain('href="/payroll/r1"');
    expect(html).not.toContain("Fictional Beech LLC"); // no role there: not offered
  });

  it("a Finance person with no employee record still gets the Finance list, and a failed read says so", async () => {
    employeeId = null;
    grants = [{ role: "finance", companyId: "co1", countryCode: null }];
    tables = { companies: rows([{ id: "co1", legal_name: "Fictional Alder LLC" }]), employees: rows([{ id: "e7", first_name: "Fictional", last_name: "Claimant" }]), reimbursement_claims: rows([]) };
    let html = await render();
    expect(html).toContain("No approved claims for Fictional Alder LLC.");
    expect(html).not.toContain("No employee record is linked");
    tables = { ...tables, companies: failing() };
    html = await render();
    expect(html).toContain("Could not load the approved claims");
  });
});
