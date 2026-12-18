/**
 * @vitest-environment jsdom
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/actions/assets");
let tables: Record<string, FakeResult> = {};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables) }));
let grants: unknown[] = [];
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", grants }) }));

async function settle(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: unknown }>;
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") return settle(await (el.type as (p: unknown) => Promise<unknown>)(el.props));
  if (el.props.children === undefined) return el;
  return cloneElement(el, undefined, ...([await settle(el.props.children)].flat() as ReactNode[]));
}
const render = async () => {
  const { default: Page } = await import("./page");
  return renderToStaticMarkup((await settle(await Page())) as never);
};

const asset = { id: "a1", company_id: "c1", asset_tag: "LAP-1", category: "laptop", description: null, purchase_date: null, value: 10, status: "issued" };
beforeEach(() => {
  grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
  tables = {
    assets: rows([asset]),
    companies: rows([{ id: "c1", legal_name: "Co" }]),
    asset_assignments: rows([{ asset_id: "a1", employee_id: "e1", issued_date: "2026-01-01" }]),
    employees: rows([{ id: "e1", first_name: "Bilal", last_name: "X", employment_status: "terminated", termination_date: "2026-11-30", deleted_at: null }]),
  };
});

describe("Assets register page", () => {
  it("lists a leaver's unreturned item under outstanding returns", async () => {
    const html = await render();
    expect(html).toContain("Outstanding returns");
    expect(html).toContain("Bilal X");
    expect(html).toContain("has left or is leaving");
  });
  it("a plain employee or other role sees the restricted notice only", async () => {
    grants = [{ role: "employee", companyId: "c1", countryCode: null }];
    const html = await render();
    expect(html).toContain("restricted to HR Admin and Finance");
    expect(html).not.toContain("LAP-1");
  });
  it("failed assignment read says so and never claims nothing is out", async () => {
    tables.asset_assignments = failing();
    const html = await render();
    expect(html).toContain("Could not load who holds each item");
    expect(html).not.toContain("Nothing from this register is out with anyone");
    expect(html).toContain("LAP-1");
  });
  it("failed register read says so and never claims no assets on file", async () => {
    tables.assets = failing();
    const html = await render();
    expect(html).toContain("Could not load the asset register");
    expect(html).not.toContain("No assets on file yet");
  });
  it("failed holder read says names could not be read", async () => {
    tables.employees = failing();
    const html = await render();
    expect(html).toContain("Could not load the holders");
  });
});
