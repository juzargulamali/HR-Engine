import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// rejectAiDraft must (1) decide only a PENDING draft (status = 'draft' filter), (2) ask for the changed row back and report success only when EXACTLY ONE row changed,
// (3) otherwise say "Could not reject" (RLS hides an out-of-scope draft, or it was already decided: an UPDATE that touches 0 rows is not a success).
// Recording stand-in for the Supabase client, same shape as assets.test.ts. Not a query engine.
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

import { rejectAiDraft } from "./aiDrafts";

const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const updates = () => log.filter((c) => c.startsWith("ai_drafts.update("));

describe("rejectAiDraft", () => {
  beforeEach(() => { log.length = 0; script = () => ({ data: [], error: null }); });

  it("only decides a pending draft: the update carries status = 'draft'", async () => {
    script = () => ({ data: [{ id: D }], error: null });
    await rejectAiDraft(D);
    expect(updates()).toHaveLength(1);
    expect(updates()[0]).toContain("eq:status:draft");
    expect(updates()[0]).toContain("eq:id:" + D);
  });

  it("reports success only when exactly one row changed", async () => {
    script = () => ({ data: [{ id: D }], error: null });
    expect(await rejectAiDraft(D)).toEqual({ error: null });
  });

  it("an update that changed no row is NOT a success (draft hidden by RLS, or already decided)", async () => {
    script = () => ({ data: [], error: null });
    const r = await rejectAiDraft(D);
    expect(r.error).toMatch(/Could not reject/);
  });

  it("a null result is not a success either", async () => {
    script = () => ({ data: null, error: null });
    expect((await rejectAiDraft(D)).error).toMatch(/Could not reject/);
  });

  it("more than one changed row is not reported as success", async () => {
    script = () => ({ data: [{ id: D }, { id: "x" }], error: null });
    expect((await rejectAiDraft(D)).error).toMatch(/Could not reject/);
  });

  it("a database error is surfaced as Could not reject", async () => {
    script = () => ({ data: null, error: { message: "Only a pending suggestion can be decided." } });
    const r = await rejectAiDraft(D);
    expect(r.error).toMatch(/Could not reject/);
  });
});
