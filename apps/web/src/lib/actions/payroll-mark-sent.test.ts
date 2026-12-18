import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

/** Recording stand-in (see assets.test.ts): each chained call is logged as "table.op(filters)"; `script` answers. Not a query engine. */
type Answer = { data?: unknown; error?: { message: string } | null };
const log: string[] = [];
let script: (call: string) => Answer = () => ({ data: null, error: null });
function builder(table: string) {
  const parts: string[] = [];
  let op = "select";
  const run = () => { const call = `${table}.${op}(${parts.join(",")})`; log.push(call); return Promise.resolve(script(call)); };
  const b: Record<string, unknown> = {};
  for (const m of ["insert", "update", "delete"]) b[m] = (v: unknown) => { op = m; parts.push(m === "update" ? Object.keys(v as object).join("+") : JSON.stringify(v)); return b; };
  for (const m of ["eq", "is", "in", "select"]) b[m] = (...a: unknown[]) => { parts.push(`${m}:${a.join(":")}`); return b; };
  b.maybeSingle = () => run();
  b.single = () => run();
  b.then = (res: (v: Answer) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
  return b;
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: builder, rpc: async () => ({ error: null }), auth: { getUser: async () => ({ data: { user: { id: "fin" } } }) } }) }));

import { markPayrollSent } from "./payroll";

const RUN = "11111111-1111-4111-8111-111111111111";
const updates = () => log.filter((c) => c.startsWith("payroll_export_runs.update"));
const answerRun = (run: { status: string; sent_at: string | null } | null, updated: unknown[] = [{ id: RUN }]) =>
  (script = (c) => (c.startsWith("payroll_export_lines.select") ? { data: [], error: null } : c.startsWith("payroll_export_runs.update") ? { data: updated, error: null } : { data: run, error: null }));

beforeEach(() => { log.length = 0; script = () => ({ data: null, error: null }); });

describe("markPayrollSent", () => {
  it.each(["draft", "submitted", "pending_approval", "rejected", "cancelled"])("refuses a %s run and writes nothing", async (status) => {
    answerRun({ status, sent_at: null });
    const r = await markPayrollSent(RUN);
    expect(r.error).toMatch(/only an approved run/i);
    expect(updates()).toEqual([]);
  });

  it("an approved, not-yet-sent run is marked sent, guarded on status and on sent_at still being empty", async () => {
    answerRun({ status: "approved", sent_at: null });
    expect(await markPayrollSent(RUN)).toEqual({ error: null });
    expect(updates()).toHaveLength(1);
    expect(updates()[0]).toContain("eq:status:approved");
    expect(updates()[0]).toContain("is:sent_at:,");
  });

  it("a second mark-sent does not overwrite the first date and says so", async () => {
    answerRun({ status: "approved", sent_at: "2027-01-05T09:00:00Z" });
    const r = await markPayrollSent(RUN);
    expect(r.error).toMatch(/already marked as sent/i);
    expect(r.error).toContain("2027-01-05");
    expect(updates()).toEqual([]);
  });

  it("an update that changes no row (lost a race) is reported, never silent success", async () => {
    answerRun({ status: "approved", sent_at: null }, []);
    expect((await markPayrollSent(RUN)).error).toMatch(/not marked as sent/i);
  });

  it("a run that cannot be read says so", async () => {
    answerRun(null);
    expect((await markPayrollSent(RUN)).error).toMatch(/could not find/i);
  });
});
