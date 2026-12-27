/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// MOCKED: the session, the Supabase client (companies, employees and the two leave RPCs), the directory flags loader and the three client-side list components.
// What is real: the page's own logic (who sees the indicator, the ?balances= filter, failed reads saying so, paging by the filtered ids).
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ usePathname: () => "/employees", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
let grants: unknown[] = [];
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId: null, grants }) }));

type Row = { id: string; first_name: string; last_name: string; employee_number: string; job_title: string; employment_status: string; company_id: string; country_code: string; manager_id: string | null; user_id: string | null; deleted_at: string | null };
const mk = (n: number): Row => ({ id: `e${n}`, first_name: `Person${n}`, last_name: "Test", employee_number: `E${n}`, job_title: "Tech", employment_status: "active", company_id: "c1", country_code: "AE", manager_id: null, user_id: null, deleted_at: null });
const state: { employees: Row[]; statuses: unknown; statusError: boolean; automation: unknown; inIds: string[] | null; rpcCalls: string[]; balancesArg: unknown } = { employees: [], statuses: [], statusError: false, automation: [], inIds: null, rpcCalls: [], balancesArg: undefined };
const srow = (id: string, a: string, r: string) => ({ employee_id: id, company_id: "c1", annual_status: a, annual_reason: null, recovery_status: r, recovery_reason: null, annual_confirmed_through: null, recovery_confirmed_through: null, hire_date: "2024-01-01", country_code: "AE" });

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string) => {
      state.rpcCalls.push(name);
      if (name === "hr_leave_balance_status") return state.statusError ? { data: null, error: { message: "boom" } } : { data: state.statuses, error: null };
      return { data: state.automation, error: null };
    },
    from(table: string) {
      if (table === "companies") return { select: async () => ({ data: [{ id: "c1", legal_name: "Test Co" }], error: null }) };
      return {
        select(cols: string) {
          let ids: string[] | null = null;
          const q: Record<string, unknown> = {
            order: () => q, is: () => q, eq: () => q, or: () => q,
            in: (_c: string, v: string[]) => { ids = v; state.inIds = v; return q; },
            range: (from: number, to: number) => {
              const all = ids ? state.employees.filter((e) => ids!.includes(e.id)) : state.employees;
              return Promise.resolve({ data: cols === "id" ? all.map((e) => ({ id: e.id })) : all.slice(0, to - from + 1), count: all.length, error: null });
            },
            then: (ok: (v: unknown) => unknown) => ok({ data: ids ? state.employees.filter((e) => ids!.includes(e.id)) : state.employees, count: ids ? ids.length : state.employees.length, error: null }),
          };
          return q;
        },
      };
    },
  }),
}));
vi.mock("@/lib/hr/directory-data", () => ({ loadDirectoryExceptions: async (_s: unknown, _r: unknown, _g: unknown, balances: unknown) => { state.balancesArg = balances; return new Map(); } }));
vi.mock("@/components/workspace/list-toolbar", () => ({ ListToolbar: ({ filters }: { filters: { name: string; options?: { value: string; label: string }[] }[] }) => <div data-testid="toolbar">{filters.map((f) => `${f.name}:${(f.options ?? []).map((o) => o.value).join("|")}`).join(";")}</div> }));
vi.mock("@/components/workspace/list-memory", () => ({ RememberList: () => null }));
vi.mock("@/components/workspace/clickable-row", () => ({ ClickableRow: ({ children }: { children: React.ReactNode }) => <tr>{children}</tr> }));

import EmployeesPage from "./page";

const render = async (sp: Record<string, string> = {}) => renderToStaticMarkup(await EmployeesPage({ searchParams: Promise.resolve(sp) }));

beforeEach(() => {
  grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
  state.employees = [1, 2, 3, 4].map(mk);
  state.statuses = [srow("e1", "confirmed", "confirmed"), srow("e2", "pending", "pending"), srow("e3", "needs_review", "confirmed"), srow("e4", "confirmed", "pending")];
  state.statusError = false;
  state.automation = [{ job_key: "leave_accrual", enabled: false }, { job_key: "comp_day_expiry", enabled: false }];
  state.inIds = null; state.rpcCalls = []; state.balancesArg = undefined;
});

describe("employees directory: leave balance indicator and filter (HR Admin)", () => {
  it("shows Pending / Confirmed / Needs review for every eligible employee, not only exception lists", async () => {
    const html = await render();
    expect(html).toContain("Leave balances");
    const cells = [...html.matchAll(/data-testid="employee-balance-status".*?<\/td>/g)].map((m) => m[0]);
    expect(cells).toHaveLength(4);
    expect(cells[0]).toContain("Confirmed");
    expect(cells[1]).toContain("Pending");
    expect(cells[2]).toContain("Needs review");
    expect(cells[3]).toContain("Pending");   // one kind confirmed, one pending is pending overall
    expect(html).toContain('href="/employees/e2?tab=leave&amp;step=opening-balances#opening-balances"');
  });
  it("the status is an accessible shortcut: a link of at least 44px with the person and the kind that needs action in its name", async () => {
    const html = await render();
    const links = [...html.matchAll(/<a [^>]*data-testid="balance-shortcut"[^>]*>/g)].map((m) => m[0]);
    expect(links).toHaveLength(4);
    for (const l of links) { expect(l).toContain("min-h-11"); expect(l).toContain("min-w-11"); expect(l).toMatch(/aria-label="(Pending|Confirmed|Needs review)\. Open leave balances for /); }
    expect(links[1]).toMatch(/aria-label="Pending\. Open leave balances for [^"]+: Annual Leave needs confirming\."/);
  });
  it("offers the filter and passes the status map to the setup flags (one read)", async () => {
    const html = await render();
    expect(html).toContain("balances:|pending|confirmed|review");
    expect(state.rpcCalls.filter((n) => n === "hr_leave_balance_status")).toHaveLength(1);
    expect((state.balancesArg as Map<string, unknown>).get("e2")).toEqual({ annual: "pending", recovery: "pending" });
  });
  it("?balances=pending lists exactly the pending people and pages by them; no bulk confirmation control exists", async () => {
    const html = await render({ balances: "pending" });
    expect(state.inIds!.sort()).toEqual(["e2", "e4"]);
    expect(html).toContain("Person2");
    expect(html).toContain("Person4");
    expect(html).not.toContain("Person1");
    expect(html).toContain("(2 total)");
    expect(html).not.toMatch(/Confirm all|bulk/i);
  });
  it("?balances=review and ?balances=confirmed pick the right people", async () => {
    await render({ balances: "review" });
    expect(state.inIds).toEqual(["e3"]);
    await render({ balances: "confirmed" });
    expect(state.inIds).toEqual(["e1"]);
  });
  it("a filter with no match says so, and an unknown filter value is ignored", async () => {
    state.statuses = [srow("e1", "confirmed", "confirmed")];
    const html = await render({ balances: "pending" });
    expect(html).toContain("No employees match these filters.");
    state.inIds = null;
    await render({ balances: "nonsense" });
    expect(state.inIds).toBeNull();
  });
  it("a failed status read says it could not load: with the filter it is an error page, without it the column is hidden with a note (never empty or 'confirmed')", async () => {
    state.statusError = true;
    expect(await render({ balances: "pending" })).toContain("Could not load the leave balance status");
    const html = await render();
    expect(html).toContain('data-testid="balances-status-error"');
    expect(html).not.toContain('data-testid="employee-balance-status"');
    expect(html).toContain("Person1");
  });
  it("shows the automation status line for HR, and says when it could not load", async () => {
    const html = await render();
    expect(html).toContain("Annual Leave accrual: off. Nothing is posted automatically until the owner switches it on.");
    state.automation = null;
    expect(await render()).toContain('data-testid="automation-error"');
  });
});

describe("employees directory: other viewers", () => {
  it("someone who is not an HR Admin sees no balance column, no filter and makes no leave balance call", async () => {
    grants = [{ role: "finance", companyId: "c1", countryCode: null }];
    const html = await render({ balances: "pending" });
    expect(html).not.toContain("Leave balances");
    expect(html).not.toContain("balances:");
    expect(state.rpcCalls).toEqual([]);
    expect(state.inIds).toBeNull();
  });
  it("INT-3: the Terminated filter shows its rows under a title that says so (not Active), with the status badge on each row", async () => {
    state.employees = [{ ...mk(1), employment_status: "terminated" }, { ...mk(2), employment_status: "terminated" }];
    const html = await render({ status: "terminated" });
    expect(html).toContain("Terminated employees (former)"); expect(html).not.toContain("Active employees");
    expect(html).toContain("terminated");
  });
});
