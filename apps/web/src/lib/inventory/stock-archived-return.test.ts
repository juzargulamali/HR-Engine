import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;
const projects: Row[] = [
  { id: "p-active", company_id: "c1", reference: "P-1", name: "Active", status: "active" },
  { id: "p-done", company_id: "c1", reference: "P-2", name: "Completed", status: "completed" },
  { id: "p-arch-out", company_id: "c1", reference: "P-3", name: "Archived, kit out", status: "archived" },
  { id: "p-arch-bal", company_id: "c1", reference: "P-4", name: "Archived, cable out", status: "archived" },
  { id: "p-arch-clear", company_id: "c1", reference: "P-5", name: "Archived, all back", status: "archived" },
  { id: "p-arch-other", company_id: "c2", reference: "P-6", name: "Archived, other company", status: "archived" },
];
const units: Row[] = [
  { project_id: "p-arch-out", custody_kind: "project" },
  { project_id: "p-arch-clear", custody_kind: "warehouse" }, // came back: no longer in project custody
  { project_id: "p-arch-other", custody_kind: "project" },
];
const balances: Row[] = [
  { project_id: "p-arch-bal", holder_kind: "project", qty: 4 },
  { project_id: "p-arch-clear", holder_kind: "project", qty: 0 },
];
const reads: string[] = [];
let failTable: string | null = null;
let limitHit = false;
let limitN = 0;

/** A small query engine for the three tables the loader reads (eq / neq / in / gt); anything else is ignored. */
function table(name: string) {
  const filters: ((r: Row) => boolean)[] = [];
  const q: Record<string, unknown> = {};
  const self = new Proxy(q, {
    get(_t, prop: string) {
      if (prop === "then") {
        const src = name === "proj_projects" ? projects : name === "inv_units" ? units : name === "inv_balances" ? balances : [];
        reads.push(name);
        return (res: (v: unknown) => unknown) => {
          if (failTable === name) return Promise.resolve({ data: null, error: { message: "boom" } }).then(res);
          let data = src.filter((r) => filters.every((f) => f(r)));
          if (limitHit && name === "inv_units") data = Array.from({ length: limitN }, () => ({ project_id: "p-arch-out", custody_kind: "project" }));
          return Promise.resolve({ data, error: null }).then(res);
        };
      }
      if (prop === "eq") return (c: string, v: unknown) => (filters.push((r) => r[c] === v), self);
      if (prop === "neq") return (c: string, v: unknown) => (filters.push((r) => r[c] !== v), self);
      if (prop === "in") return (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), self);
      if (prop === "gt") return (c: string, v: number) => (filters.push((r) => Number(r[c]) > v), self);
      if (prop === "limit") return (n: number) => { limitN = n; return self; };
      return () => self;
    },
  });
  return self;
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (t: string) => table(t), rpc: () => table("none") }) }));

import { loadFormContext } from "./stock";
import type { InventoryContext } from "./context";

const location = { id: "l1", company_id: "c1", name: "Dubai", timezone: "Asia/Dubai", is_active: true };
const ctx = {
  grants: [{ companyId: "c1", capabilities: ["warehouse"] }], assignedLocationIds: ["l1"], locations: [location],
  companyName: () => "Enginious", locationName: () => "Dubai", companies: [],
} as unknown as InventoryContext;

describe("loadFormContext: archived projects with equipment still out", () => {
  it("lists an archived project (unit or counted balance still in project custody) so its equipment can be received; leaves out archived projects with nothing out and other companies", async () => {
    reads.length = 0;
    const f = await loadFormContext(ctx, { projects: true, archivedReturns: true });
    const ids = f.projects.map((p) => p.id).sort();
    expect(ids).toEqual(["p-active", "p-arch-bal", "p-arch-out", "p-done"]);
    expect(f.projects.find((p) => p.id === "p-arch-out")?.status).toBe("archived");
    expect(f.projects.find((p) => p.id === "p-done")?.status).toBe("completed");
    // Batched: one read of units and one of balances in total, whatever the number of projects.
    expect(reads.filter((t) => t === "inv_units")).toHaveLength(1);
    expect(reads.filter((t) => t === "inv_balances")).toHaveLength(1);
  });
  it("Dispatch (projects only) lists no archived project and never runs the archive lookup, even when that lookup would fail", async () => {
    reads.length = 0; failTable = "inv_units";
    try {
      const f = await loadFormContext(ctx, { projects: true });
      expect(f.projects.map((p) => p.id).sort()).toEqual(["p-active", "p-done"]);
      expect(reads).not.toContain("inv_units");
      expect(reads).not.toContain("inv_balances");
      expect(reads.filter((t) => t === "proj_projects")).toHaveLength(1);
    } finally { failTable = null; }
  });
  it("Return surfaces a failed archive lookup (it never reads as an empty list)", async () => {
    failTable = "inv_balances";
    try { await expect(loadFormContext(ctx, { projects: true, archivedReturns: true })).rejects.toThrow(/equipment still out on archived projects/); } finally { failTable = null; }
  });
  it("Return says so when the lookup reaches a limit instead of silently cutting the list", async () => {
    limitHit = true;
    try { await expect(loadFormContext(ctx, { projects: true, archivedReturns: true })).rejects.toThrow(/too many|limit/i); } finally { limitHit = false; }
  });
  it("does not read archived projects at all when the form needs no projects", async () => {
    reads.length = 0;
    await loadFormContext(ctx, {});
    expect(reads).not.toContain("inv_units");
  });
});
