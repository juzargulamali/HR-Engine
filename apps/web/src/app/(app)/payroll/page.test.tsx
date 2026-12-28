/**
 * @vitest-environment jsdom
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, rows, type FakeResult } from "@/test/fake-supabase";

// The payroll list (fictional data): the companies come from the person's roles, one company at a time (PEOPLE-09), and the wording
// promises only what exists (PEOPLE-08).
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/payroll", redirect: vi.fn() }));
vi.mock("./new-payroll-run-form", () => ({ NewPayrollRunForm: ({ companyId }: { companyId: string }) => <form data-new-run-for={companyId} /> }));
vi.mock("@/components/workspace/list-memory", () => ({ RememberList: () => null }));
vi.mock("@/components/workspace/clickable-row", () => ({ ClickableRow: ({ children }: { children: ReactNode }) => <tr>{children}</tr> }));

type Grant = { role: string; companyId: string | null; countryCode: string | null };
let session: { userId: string; employeeId: string | null; grants: Grant[]; loadFailed?: boolean } = { userId: "u1", employeeId: null, grants: [] };
let tables: Record<string, FakeResult | (() => FakeResult)> = {};
const filters: string[] = [];
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => session }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const base = fakeSupabase(tables);
    const from = (table: string) => {
      const wrap = (target: unknown): unknown => new Proxy(function () {}, {
        get: (_t, prop) => (prop === "then" ? (target as PromiseLike<unknown>).then.bind(target) : (...args: unknown[]) => { if (prop === "eq") filters.push(`${table}.${String(args[0])}=${String(args[1])}`); return wrap((target as Record<string, (...a: unknown[]) => unknown>)[prop as string]!(...args)); }),
      });
      return wrap(base.from(table));
    };
    // the late-change list is one function call, scoped to the chosen company
    const rpc = async (name: string, args?: { p_company_id?: string }) => { if (name === "lc_pay_review_list") filters.push(`${name}=${args?.p_company_id}`); return { data: [], error: null }; };
    return { ...base, from, rpc };
  },
}));

import PayrollPage from "./page";

async function settle(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: unknown }>;
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") return settle(await (el.type as (p: unknown) => Promise<unknown>)(el.props));
  if (el.props.children === undefined) return el;
  return cloneElement(el, undefined, ...([await settle(el.props.children)].flat() as ReactNode[]));
}
const page = async (company?: string) => renderToStaticMarkup((await settle(await PayrollPage({ searchParams: Promise.resolve(company ? { company } : {}) }))) as never);
const fin = (companyId: string): Grant => ({ role: "finance", companyId, countryCode: null });

beforeEach(() => {
  filters.length = 0;
  session = { userId: "u1", employeeId: null, grants: [] };
  tables = {
    companies: rows([{ id: "cA", legal_name: "Fictional Alder LLC" }, { id: "cB", legal_name: "Fictional Beech LLC" }, { id: "cC", legal_name: "Fictional Cedar LLC" }]),
    payroll_export_runs: rows([{ id: "r1", period_month: 2, period_year: 2030, status: "approved", sent_at: null }]),
  };
});

describe("Payroll list page", () => {
  // CHANGED (payroll roles): an HR Admin starts a run; Finance sees the runs and is told who starts one.
  const hr = (companyId: string) => ({ role: "hr_admin" as const, companyId, countryCode: null });
  it("an HR Admin of two companies with NO employee record works in each, one at a time", async () => {
    session.grants = [hr("cA"), hr("cB")];
    // R3 company-selection decision: with no address, no remembered choice and no employer, the page asks. It never picks by name order.
    let html = await page();
    expect(html).not.toContain("Payroll runs: Fictional");
    expect(html).not.toContain("data-new-run-for");
    expect(filters).toEqual([]);

    html = await page("cA");
    expect(html).toContain("Payroll runs: Fictional Alder LLC");
    expect(html).toContain('href="/payroll?company=cB"');
    expect(html).not.toContain("Fictional Cedar LLC"); // no role there: not offered
    expect(html).toContain('data-new-run-for="cA"');
    expect(filters).toContain("payroll_export_runs.company_id=cA");
    expect(html).not.toContain("restricted");

    filters.length = 0;
    html = await page("cB");
    expect(html).toContain("Payroll runs: Fictional Beech LLC");
    expect(html).toContain('data-new-run-for="cB"');
    expect(filters).toEqual(["payroll_export_runs.company_id=cB", "lc_pay_review_list=cB"]); // never two companies in one list
  });

  it("a company the person holds no role for cannot be chosen through the address", async () => {
    session.grants = [fin("cA")];
    const html = await page("cC");
    expect(html).toContain("Payroll runs: Fictional Alder LLC");
    expect(filters).toEqual(["payroll_export_runs.company_id=cA", "lc_pay_review_list=cA"]);
    expect(html).not.toContain("company-chooser"); // one company: no chooser
  });

  it.each(["finance", "ceo", "cto"] as const)("a viewer who is not an HR Admin (%s) sees the runs, is not offered a new run, and is told who starts one", async (role) => {
    session.grants = [{ role, companyId: "cA", countryCode: null }];
    const html = await page();
    expect(html).toContain("Payroll runs: Fictional Alder LLC");
    expect(html).not.toContain("data-new-run-for");
    expect(html).toContain("A run is started by an HR Admin of Fictional Alder LLC.");
  });

  it("no grant: a clear no-access message; a failed read: could not load, never 'no access' or an empty list", async () => {
    session.grants = [{ role: "employee", companyId: "cA", countryCode: null }];
    expect(await page()).toContain("You do not have access to payroll.");
    session = { ...session, grants: [], loadFailed: true };
    let html = await page();
    expect(html).toContain("Could not load your account");
    expect(html).not.toContain("do not have access");
    session = { userId: "u1", employeeId: null, grants: [fin("cA")] };
    tables = { ...tables, companies: failing() };
    html = await page();
    expect(html).toContain("Could not load the companies");
    expect(html).not.toContain("do not have access");
    tables = { ...tables, companies: rows([{ id: "cA", legal_name: "Fictional Alder LLC" }]), payroll_export_runs: failing() };
    html = await page();
    expect(html).toContain("Could not load the payroll runs");
    expect(html).not.toContain("No payroll runs yet");
  });

  it("the wording promises only what exists: a reconciliation CSV after approval, not a bank file and not proof of payment", async () => {
    session.grants = [fin("cA")];
    const html = await page();
    expect(html).toContain("reconciliation");
    expect(html).toContain("it is not a bank file");
    expect(html).toContain("shows");
    expect(html).not.toContain("before it can be downloaded");
    expect(html).not.toContain("Payroll-variable export");
  });
});

describe("Payroll list page: which company (no guess by name)", () => {
  const hr = (companyId: string) => ({ role: "hr_admin" as const, companyId, countryCode: null });
  it("asks when there is no safe choice, and reads no runs", async () => {
    session.grants = [hr("cA"), hr("cB")];
    const html = await page();
    expect(html).toContain("Choose a company above to see its payroll runs.");
    expect(html).not.toContain('aria-current="page"');
    expect(html).not.toContain("data-new-run-for");
    expect(filters).toEqual([]);
  });
  it("a company in the address that is not allowed is explained and never replaced", async () => {
    session.grants = [hr("cA"), hr("cB")];
    const html = await page("cC");
    expect(html).toContain("not one you can use here");
    expect(html).not.toContain("data-new-run-for");
    expect(filters).toEqual([]);
  });
});
