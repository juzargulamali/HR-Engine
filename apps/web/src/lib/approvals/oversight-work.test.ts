import { beforeEach, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({ projects: null as unknown, crm: null as unknown, inventory: null as unknown }));
vi.mock("@/lib/projects/context", () => ({ getProjectsContext: async () => ctx.projects }));
vi.mock("@/lib/crm/context", () => ({ getCrmContext: async () => ctx.crm }));
vi.mock("@/lib/inventory/context", () => ({ getInventoryContext: async () => ctx.inventory }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn() }));

import { loadWorkOversight } from "./oversight-work";

type Table = { data: unknown[] | null; error: unknown };
const client = (tables: Record<string, Table>) => ({
  from(name: string) {
    const out = tables[name] ?? { data: [], error: null };
    const chain: Record<string, unknown> = { then: (ok: (v: Table) => unknown) => Promise.resolve(out).then(ok) };
    for (const m of ["select", "in", "eq", "or", "order", "limit"]) chain[m] = () => chain;
    return chain;
  },
}) as never;

const handover = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, company_id: "c1", status, pm_user_id: null, pm_assigned_at: null, sales_owner_id: "sales", prepared_by: "sales", crm_reference: id.toUpperCase(), title: "Fictional show",
  submitted_at: "2026-03-02T08:00:00Z", clarification_requested_at: null, updated_at: "2026-03-02T08:00:00Z", ...extra,
});
const tables = {
  profiles: { data: [{ id: "pm", full_name: "Pat Manager" }, { id: "sales", full_name: "Sam Sales" }], error: null },
  proj_handovers: { data: [handover("h1", "pm_assigned", { pm_user_id: "pm" }), handover("h2", "pm_assigned", { pm_user_id: "me" }), handover("h3", "clarification_requested")], error: null },
  crm_approvals: { data: [{ id: "a1", opportunity_id: "o1", company_id: "c1", requested_by: "sales", requested_at: "2026-03-01T08:00:00Z" }], error: null },
  crm_opportunities: { data: [{ id: "o1", reference: "ENQ-1", title: "Fictional stand" }], error: null },
  inv_requests: { data: [{ id: "e1", company_id: "c1", code: "EQ-1", title: "Screens", status: "submitted", requested_by: "sales", submitted_at: "2026-03-03T08:00:00Z", needed_from: null, updated_at: "2026-03-03T08:00:00Z" }], error: null },
};

beforeEach(() => {
  ctx.projects = { installed: true, userId: "me", grants: [] };
  ctx.crm = { userId: "me", grants: [{ companyId: "c1", role: "sales_user", capabilities: [] }] };
  ctx.inventory = { installed: true, userId: "me", grants: [] };
});

describe("oversight of Sales, Projects and equipment work", () => {
  it("names who holds each item, what is done and what follows, and leaves out the viewer's own", async () => {
    const r = await loadWorkOversight(client(tables));
    expect(r.failed).toBe(false);
    expect(r.rows.map((x) => x.key)).toEqual(["handover:h1", "handover:h3", "commercial:a1", "equipment:e1"]);
    expect(r.rows[0]).toMatchObject({ who: "Pat Manager", next: "Accept the handover or ask a question", then: "The project starts" });
    expect(r.rows[1]).toMatchObject({ who: "Sam Sales" });
    expect(r.rows[2]).toMatchObject({ who: "A Sales founder", what: "Commercial approval ENQ-1: Fictional stand" });
    expect(r.rows[2]!.done).toMatch(/^Sent by Sam Sales /);
    expect(r.rows[3]).toMatchObject({ who: "The warehouse", href: "/inventory/requests/e1" });
  });

  it("a part that cannot be read is reported and the rest is still shown", async () => {
    const r = await loadWorkOversight(client({ ...tables, crm_approvals: { data: null, error: { message: "down" } } }));
    expect(r.failed).toBe(true);
    expect(r.rows.some((x) => x.key.startsWith("handover:"))).toBe(true);
    ctx.inventory = { loadFailed: true };
    expect((await loadWorkOversight(client(tables))).failed).toBe(true);
  });

  it("someone with no access to an area gets nothing from it and no error", async () => {
    ctx.projects = null; ctx.crm = null; ctx.inventory = null;
    expect(await loadWorkOversight(client(tables))).toEqual({ rows: [], failed: false, limited: false });
  });
});
