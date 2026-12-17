import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/chat/data", () => ({ loadProjectUnread: vi.fn() }));

type Result = { data: unknown; error: { message: string } | null };
const calls: { table: string; select: string; inCol?: string; inValues?: string[] }[] = [];
let handlers: Record<string, (c: { select: string; inCol?: string; inValues?: string[] }) => Result> = {};

function builder(table: string) {
  const c: { table: string; select: string; inCol?: string; inValues?: string[] } = { table, select: "" };
  const b: Record<string, unknown> = {};
  const chain = () => b;
  for (const m of ["eq", "neq", "is", "not", "order", "limit"]) b[m] = chain;
  b.select = (s: string) => { c.select = s; return b; };
  b.in = (col: string, values: string[]) => { if (!c.inCol) { c.inCol = col; c.inValues = values; } return b; };
  b.then = (resolve: (r: Result) => unknown) => { calls.push({ ...c }); return Promise.resolve((handlers[table] ?? (() => ({ data: [], error: null })))(c)).then(resolve); };
  return b;
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (t: string) => builder(t), rpc: async () => ({ data: [], error: null }) }) }));

import { loadWorkRows } from "./my-work";
import { waitingOnByTask, waitingOnText } from "./work-logic";

const ctx = { userId: "me", grants: [{ companyId: "co", role: "member", capabilities: [] }], personName: () => "Me" } as never;
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id, project_id: "p1", title: `Task ${id}`, assignee_id: "me", team_id: null, milestone_id: null, deliverable_id: null, status: "todo", priority: "normal", requires_review: false,
  blocked_at: null, start_date: null, due_date: null, version: 1, unblock_owner_id: null, ...extra,
});

function setup(over: Record<string, (c: { select: string; inCol?: string; inValues?: string[] }) => Result> = {}) {
  calls.length = 0;
  handlers = {
    proj_tasks: (c) => ({ data: c.inCol === "id" ? [] : c.select === "*" ? [task("t1"), task("t2"), task("t3")] : [], error: null }),
    proj_projects: () => ({ data: [{ id: "p1", reference: "P-1", name: "Proj", status: "active", company_id: "co", pm_user_id: "other" }], error: null }),
    ...over,
  };
}
const flat = async () => {
  const w = await loadWorkRows(ctx);
  return Object.fromEntries(w.mine.map((r) => [r.id, r]));
};

beforeEach(() => vi.resetModules());

describe("waitingOnByTask (pure)", () => {
  it("names only readable, unfinished prerequisites; done, cancelled and unreadable ones never show", () => {
    const m = waitingOnByTask([
      { task_id: "a", depends_on_task_id: "x", prereq: { title: "Wire", status: "in_progress" } },
      { task_id: "a", depends_on_task_id: "y", prereq: { title: "Paint", status: "completed" } },
      { task_id: "a", depends_on_task_id: "z", prereq: { title: "Old", status: "cancelled" } },
      { task_id: "b", depends_on_task_id: "q", prereq: null },
    ]);
    expect(m.get("a")).toEqual(["Wire"]);
    expect(m.has("b")).toBe(false);
  });
  it("text", () => {
    expect(waitingOnText([])).toBeNull();
    expect(waitingOnText(["A"])).toBe("Waiting on A");
    expect(waitingOnText(["A", "B", "C"])).toBe("Waiting on A +2");
  });
});

describe("loadWorkRows dependencies and language", () => {
  it("unfinished prerequisite shows, finished/cancelled does not, an unreadable one shows nothing, in ONE dependency read", async () => {
    setup({
      proj_task_dependencies: () => ({ data: [
        { task_id: "t1", depends_on_task_id: "x", prereq: { title: "Cabling", status: "in_progress" } },
        { task_id: "t2", depends_on_task_id: "y", prereq: { title: "Done one", status: "completed" } },
        { task_id: "t2", depends_on_task_id: "z", prereq: { title: "Dropped", status: "cancelled" } },
        { task_id: "t3", depends_on_task_id: "w", prereq: null },
      ], error: null }),
    });
    const rows = await flat();
    expect(rows.t1!.waitingOn).toEqual(["Cabling"]);
    expect(rows.t2!.waitingOn).toEqual([]);
    expect(rows.t3!.waitingOn).toEqual([]);
    const depCalls = calls.filter((c) => c.table === "proj_task_dependencies");
    expect(depCalls).toHaveLength(1);
    expect(depCalls[0]!.inValues?.sort()).toEqual(["t1", "t2", "t3"]);
  });

  it("does not change which rows are listed (no new block)", async () => {
    setup({ proj_task_dependencies: () => ({ data: [{ task_id: "t1", depends_on_task_id: "x", prereq: { title: "A", status: "todo" } }], error: null }) });
    const w = await loadWorkRows(ctx);
    expect(w.mine.map((r) => r.id).sort()).toEqual(["t1", "t2", "t3"]);
    expect(w.mine.every((r) => r.blocked === false)).toBe(true);
  });

  it("a failed dependency read is flagged, never silent, and the lists still load", async () => {
    setup({ proj_task_dependencies: () => ({ data: null, error: { message: "boom" } }) });
    const w = await loadWorkRows(ctx);
    expect(w.dependenciesFailed).toBe(true);
    expect(w.mine).toHaveLength(3);
    expect(w.mine[0]!.waitingOn).toEqual([]);
  });

  it("language badge comes from the released requirement, batched; unreadable fails closed", async () => {
    setup({
      proj_dp_lines: () => ({ data: [{ id: "l1", task_id: "t1" }, { id: "l2", task_id: "t2" }], error: null }),
      proj_trk_line_ext: () => ({ data: [{ line_id: "l1", language: "ar" }, { line_id: "l2", language: null }], error: null }),
    });
    const rows = await flat();
    expect(rows.t1!.language).toBe("ar");
    expect(rows.t2!.language).toBeNull();
    expect(rows.t3!.language).toBeNull();
    expect(calls.filter((c) => c.table === "proj_dp_lines")).toHaveLength(1);
    expect(calls.filter((c) => c.table === "proj_trk_line_ext")).toHaveLength(1);

    setup({ proj_dp_lines: () => ({ data: null, error: { message: "denied" } }) });
    const rows2 = await flat();
    expect(rows2.t1!.language).toBeNull();
  });

  it("no per-task calls: dependency/language reads are independent of the task count", async () => {
    setup();
    await flat();
    expect(calls.filter((c) => c.table === "proj_task_dependencies")).toHaveLength(1);
    expect(calls.filter((c) => c.table === "proj_dp_lines")).toHaveLength(1);
  });
});
