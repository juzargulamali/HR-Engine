import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * A recording stand-in: every chained call is logged as "table.op(filters)" and the answer comes from `script`. Not a query engine.
 * It is enough to see which writes the actions attempt and with which guards.
 */
type Answer = { data?: unknown; error?: { message: string } | null };
const log: string[] = [];
let script: (call: string) => Answer = () => ({ data: [], error: null });
function builder(table: string) {
  const parts: string[] = [];
  let op = "select";
  const run = () => {
    const call = `${table}.${op}(${parts.join(",")})`;
    log.push(call);
    return Promise.resolve(script(call));
  };
  const b: Record<string, unknown> = {};
  for (const m of ["insert", "update", "delete"]) b[m] = (v: unknown) => { op = m; parts.push(JSON.stringify(v)); return b; };
  for (const m of ["eq", "is", "in", "select"]) b[m] = (...a: unknown[]) => { parts.push(`${m}:${a.join(":")}`); return b; };
  b.maybeSingle = () => run();
  b.single = () => run();
  b.then = (res: (v: Answer) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
  return b;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: builder, auth: { getUser: async () => ({ data: { user: { id: "hr-user" } } }) } }),
}));

import { assignAsset, retireAsset, returnAsset } from "./assets";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const S = "55555555-5555-4555-8555-555555555555";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const writes = () => log.filter((c) => /\.(insert|update|delete)\(/.test(c));

beforeEach(() => { log.length = 0; script = () => ({ data: [], error: null }); });

describe("returnAsset", () => {
  const form = () => fd({ assignmentId: S, assetId: A, employeeId: E, newStatus: "in_stock" });

  it("only closes an assignment that is still open, and says so when it is not (history is never overwritten)", async () => {
    // the guarded update matches no open row: already returned
    script = (c) => (c.startsWith("asset_assignments.update") ? { data: [], error: null } : { data: [], error: null });
    const r = await returnAsset({ error: null }, form());
    expect(r.error).toMatch(/already (been )?returned|no longer/i);
    expect(log.find((c) => c.startsWith("asset_assignments.update"))).toContain("is:returned_date:");
    expect(writes().some((c) => c.startsWith("assets.update"))).toBe(false);
  });

  it("does not flip the asset's status when the assignment was not open", async () => {
    script = () => ({ data: [], error: null });
    await returnAsset({ error: null }, form());
    expect(writes().filter((c) => c.startsWith("assets."))).toEqual([]);
  });

  it("a real open assignment is closed and the asset status follows", async () => {
    script = (c) => (c.startsWith("asset_assignments.update") || c.startsWith("assets.update") ? { data: [{ id: S }], error: null } : { data: [], error: null });
    expect((await returnAsset({ error: null }, form())).error).toBeNull();
    expect(writes().some((c) => c.startsWith("assets.update"))).toBe(true);
  });
});

describe("assignAsset", () => {
  const form = () => fd({ assetId: A, employeeId: E, issuedDate: "2026-12-01" });

  it("refuses an asset that is not in stock (no second open assignment)", async () => {
    script = (c) => (c.startsWith("assets.select") ? { data: { status: "issued", company_id: "c1" }, error: null } : c.startsWith("employees.select") ? { data: { company_id: "c1" }, error: null } : { data: [], error: null });
    const r = await assignAsset({ error: null }, form());
    expect(r.error).toMatch(/not in stock/i);
    expect(writes()).toEqual([]);
  });

  it("refuses an employee of another company", async () => {
    script = (c) => (c.startsWith("assets.select") ? { data: { status: "in_stock", company_id: "c1" }, error: null } : c.startsWith("employees.select") ? { data: { company_id: "c2" }, error: null } : { data: [], error: null });
    const r = await assignAsset({ error: null }, form());
    expect(r.error).toMatch(/company/i);
    expect(writes()).toEqual([]);
  });

  it("a failed read of the asset is an error, not a pass", async () => {
    script = (c) => (c.startsWith("assets.select") ? { data: null, error: { message: "down" } } : { data: [], error: null });
    expect((await assignAsset({ error: null }, form())).error).toMatch(/could not|down/i);
    expect(writes()).toEqual([]);
  });

  it("assigns an in-stock asset of the same company", async () => {
    script = (c) => (c.startsWith("assets.select") ? { data: { status: "in_stock", company_id: "c1" }, error: null } : c.startsWith("employees.select") ? { data: { company_id: "c1" }, error: null } : c.startsWith("assets.update") ? { data: [{ id: A }], error: null } : { data: [], error: null });
    expect((await assignAsset({ error: null }, form())).error).toBeNull();
    expect(writes().map((c) => c.split("(")[0])).toEqual(["asset_assignments.insert", "assets.update"]);
  });
});

describe("retireAsset", () => {
  it("refuses to retire an item somebody still holds", async () => {
    script = (c) => (c.startsWith("asset_assignments.select") ? { data: [{ id: S }], error: null } : { data: [], error: null });
    const r = await retireAsset(A);
    expect(r.error).toMatch(/still held|return it first/i);
    expect(writes()).toEqual([]);
  });

  it("retires an item nobody holds", async () => {
    script = (c) => (c.startsWith("assets.update") ? { data: [{ id: A }], error: null } : { data: [], error: null });
    expect((await retireAsset(A)).error).toBeNull();
    expect(writes().some((c) => c.startsWith("assets.update"))).toBe(true);
  });

  it("a zero-row update (other company, deactivated session, missing item) is NOT reported as retired", async () => {
    script = () => ({ data: [], error: null });
    expect((await retireAsset(A)).error).toMatch(/not retired/i);
  });
});

describe("zero-row status updates are not reported as success", () => {
  it("assign: the assignment row exists but the asset status update changed no row", async () => {
    script = (c) => (c.startsWith("assets.select") ? { data: { status: "in_stock", company_id: "c1" }, error: null } : c.startsWith("employees.select") ? { data: { company_id: "c1" }, error: null } : { data: [], error: null });
    expect((await assignAsset({ error: null }, fd({ assetId: A, employeeId: E, issuedDate: "2026-12-01" }))).error).toMatch(/status could not be updated/i);
  });
  it("return: the assignment closed but the asset status update changed no row", async () => {
    script = (c) => (c.startsWith("asset_assignments.update") ? { data: [{ id: S }], error: null } : { data: [], error: null });
    expect((await returnAsset({ error: null }, fd({ assignmentId: S, assetId: A, employeeId: E, newStatus: "in_stock" }))).error).toMatch(/status could not be updated/i);
  });
});
