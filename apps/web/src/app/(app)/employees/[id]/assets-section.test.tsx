/**
 * @vitest-environment jsdom
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/actions/assets");

let tables: Record<string, FakeResult> = {};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables) }));

async function settle(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: unknown }>;
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") return settle(await (el.type as (p: unknown) => Promise<unknown>)(el.props));
  if (el.props.children === undefined) return el;
  return cloneElement(el, undefined, ...([await settle(el.props.children)].flat() as ReactNode[]));
}
const render = async (p: { canManage: boolean }) => {
  const { AssetsSection } = await import("./assets-section");
  return renderToStaticMarkup((await settle(await AssetsSection({ employeeId: "e1", companyId: "c1", ...p }))) as never);
};

const current = { id: "s1", asset_id: "a1", issued_date: "2026-01-02", returned_date: null, condition_on_issue: null, condition_on_return: null };
const returned = { id: "s0", asset_id: "a0", issued_date: "2025-01-02", returned_date: "2025-06-01", condition_on_issue: null, condition_on_return: "Good" };

beforeEach(() => {
  tables = { asset_assignments: rows([current, returned]), assets: rows([{ id: "a1", asset_tag: "LAP-1", category: "laptop" }, { id: "a0", asset_tag: "OLD-0", category: "phone" }]) };
});

describe("Assets tab: offboarding", () => {
  it("a leaver who still holds an item is told it must come back and who acts next", async () => {
    tables.employees = row({ id: "e1", first_name: "A", last_name: "B", employment_status: "terminated", termination_date: "2026-11-30", deleted_at: null });
    const html = await render({ canManage: true });
    expect(html).toContain("has left");
    expect(html).toContain("still holds 1 item");
    expect(html).toContain("collect them and record each return");
    const readOnly = await render({ canManage: false });
    expect(readOnly).toContain("HR Admin collects them");
  });

  it("someone leaving in the future is flagged too; an active employee is not", async () => {
    tables.employees = row({ id: "e1", first_name: "A", last_name: "B", employment_status: "active", termination_date: "2099-01-01", deleted_at: null });
    expect(await render({ canManage: true })).toContain("is leaving");
    tables.employees = row({ id: "e1", first_name: "A", last_name: "B", employment_status: "active", termination_date: null, deleted_at: null });
    expect(await render({ canManage: true })).not.toContain("must come back");
  });

  it("returned history stays visible next to the current item", async () => {
    tables.employees = row({ id: "e1", first_name: "A", last_name: "B", employment_status: "active", termination_date: null, deleted_at: null });
    const html = await render({ canManage: false });
    expect(html).toContain("OLD-0");
    expect(html).toContain("2025-06-01");
    expect(html).toContain("Current");
  });

  it("an unreadable employee row says so instead of silently skipping the leaver check", async () => {
    tables.employees = failing();
    const html = await render({ canManage: true });
    expect(html).toContain("Could not load whether this person has left");
    expect(html).toContain("LAP-1");
  });

  it("no open items means no banner and no extra check", async () => {
    tables.asset_assignments = rows([returned]);
    tables.employees = failing();
    const html = await render({ canManage: true });
    expect(html).not.toContain("must come back");
    expect(html).not.toContain("Could not load whether");
  });
});
