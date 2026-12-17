/**
 * @vitest-environment jsdom
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

// The payroll run page (fictional data): an affected draft keeps the automatic line with no Delete control; an affected approved-but-unsent run stays held;
// a SENT affected run is history (original sent date, no hold warning, no request to submit, days never shown as money); a clean draft is unchanged.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); }, useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/payroll/r1", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ grants: {} }) }));
vi.mock("@enginious-hr/domain", async (orig) => ({ ...(await orig<object>()), canViewPayrollExport: () => true, canManagePayrollExport: () => true }));
vi.mock("@/lib/actions/payroll");
vi.mock("@/components/workspace/list-memory", () => ({ BackLink: () => null }));

const down = failing();
let tables: Record<string, FakeResult | (() => FakeResult)> = {};
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const base = fakeSupabase(tables);
    return { ...base, from: (t: string) => (tables[t] === undefined ? base.from("__down__") : base.from(t)) };
  },
}));
beforeEach(() => { tables = { __down__: down }; });

async function settle(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: unknown }>;
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") return settle(await (el.type as (p: unknown) => Promise<unknown>)(el.props));
  if (el.props.children === undefined) return el;
  return cloneElement(el, undefined, ...([await settle(el.props.children)].flat() as ReactNode[]));
}
const rendered = async (node: Promise<unknown> | unknown) => renderToStaticMarkup((await settle(await node)) as never);

const salary = { id: "l1", employee_id: "e1", component_code: "basic_salary", amount: "6000", currency: "AED", label: null, is_manual: false, source_reference_type: null };
const days = { id: "l2", employee_id: "e1", component_code: "leave_encashment", amount: "3", currency: "AED", label: null, is_manual: false, source_reference_type: "leave_ledger" };
const bonus = { id: "l3", employee_id: "e1", component_code: "bonus", amount: "3", currency: "AED", label: "Genuine bonus", is_manual: true, source_reference_type: null };
const run = (status: string, sent_at: string | null) => ({ id: "r1", company_id: "c1", period_month: 5, period_year: 2041, status, authorized_by: null, authorized_at: null, sent_at });
const setup = (r: ReturnType<typeof run>, lines: unknown[]) => {
  tables = { payroll_export_runs: row(r), payroll_export_lines: rows(lines as never), employees: rows([{ id: "e1", first_name: "Fictional", last_name: "One" }]), companies: row({ default_currency: "AED" }) };
};
const page = async () => { const { default: P } = await import("./page"); return rendered(P({ params: Promise.resolve({ id: "r1" }) })); };

describe("payroll run page", () => {
  it("affected draft: on hold, days not money, partial total, NO Delete control on the automatic line, other lines keep Edit/Delete", async () => {
    setup(run("draft", null), [salary, days, bonus]);
    const html = await page();
    expect(html).toContain("On hold.");
    expect(html).toContain("3 days - amount pending");
    expect(html).not.toContain("AED 3");
    expect(html).toContain("partial, leave encashment pending");
    expect(html).toContain("Kept while on hold");
    expect(html.match(/>Delete</g)?.length ?? 0).toBe(2);   // the salary and bonus lines only; the automatic line has none
    expect(html).not.toMatch(/delete (that|the) line/i);
  });
  it("affected approved-but-unsent run stays held; no Mark as sent offered as available", async () => {
    setup(run("approved", null), [salary, days]);
    const html = await page();
    expect(html).toContain("On hold.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Mark as sent/);
  });
  it("SENT affected run is history: original sent date, no hold warning, no submit request, historical days explained, never money", async () => {
    setup(run("approved", "2041-06-02T09:00:00Z"), [salary, days]);
    const html = await page();
    expect(html).not.toContain("On hold.");
    expect(html).not.toContain("cannot be submitted");
    expect(html).not.toContain("amount pending");
    expect(html).toContain("Sent on ");
    expect(html).toContain("sent history");
    expect(html).toContain("not as money");
    expect(html).toContain("does not show or verify what, if anything, was paid");
    expect(html).toContain("3 days - historical quantity, not an amount");
    expect(html).toContain("excludes leave encashment days recorded in this run");
    expect(html).not.toContain("AED 3");
    expect(html).not.toMatch(/Submit for approval|Mark as sent/);
  });
  it("clean draft with a genuine monetary 3 renders as before: no hold, AED 3 shown, Delete on every line", async () => {
    setup(run("draft", null), [salary, bonus]);
    const html = await page();
    expect(html).not.toContain("On hold.");
    expect(html).not.toContain("historical");
    expect(html).toContain("AED 6003");
  });
  it("lines that cannot be read: no hold claim, no total, says it could not load", async () => {
    tables = { payroll_export_runs: row(run("draft", null)), payroll_export_lines: failing(), employees: rows([]), companies: row({ default_currency: "AED" }) };
    const html = await page();
    expect(html).toContain("could not");
    expect(html).not.toContain("Sent on ");
  });
  const edited = { ...days, id: "l4", amount: "250", is_manual: true };
  it("legacy EDITED encashment amount (unsent): never shown as days or money; hold stays; excluded from totals", async () => {
    setup(run("draft", null), [salary, edited]);
    const html = await page();
    expect(html).toContain("On hold.");
    expect(html).toContain("quantity unverified (edited after generation) - amount pending");
    expect(html).not.toContain("250 days");
    expect(html).not.toContain("AED 250");
    expect(html).toContain("partial, leave encashment pending");
  });
  it("legacy EDITED encashment amount (sent history): original sent date kept, quantity unverified, not days, not money, excluded from totals", async () => {
    setup(run("approved", "2041-06-02T09:00:00Z"), [salary, edited]);
    const html = await page();
    expect(html).toContain("Sent on ");
    expect(html).not.toContain("On hold.");
    expect(html).toContain("quantity unverified (edited after generation) - not shown as days or money");
    expect(html).not.toContain("250 days");
    expect(html).not.toContain("AED 250");
    expect(html).toContain("excludes leave encashment days recorded in this run");
  });
});
