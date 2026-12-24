import { beforeEach, describe, expect, it, vi } from "vitest";

// HR Batch 1 round 2 (Q13): "Mark as read" on the in-app notices about an all-companies executive's own leave. MOCKED: the database client (the
// table's own rule, that a person changes only their own notices, is proven in packages/rls-tests/test/hr_leave_routing_checks.rls.test.ts).
const calls: { table: string; update: unknown; filters: [string, string, unknown][] }[] = [];
let user: { id: string } | null = { id: "u-hr" };
let updateError: { message: string } | null = null;
const revalidated: string[] = [];

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user } }) },
    from: (table: string) => ({
      update: (values: unknown) => {
        const call = { table, update: values, filters: [] as [string, string, unknown][] };
        calls.push(call);
        const chain = {
          eq: (c: string, v: unknown) => { call.filters.push(["eq", c, v]); return chain; },
          is: (c: string, v: unknown) => { call.filters.push(["is", c, v]); return chain; },
          in: (c: string, v: unknown) => { call.filters.push(["in", c, v]); return Promise.resolve({ error: updateError }); },
        };
        return chain;
      },
    }),
  }),
}));

import { markExecutiveLeaveNoticesRead } from "./leaveHr";

const A = "22222222-2222-4222-8222-222222222222";
const B = "33333333-3333-4333-8333-333333333333";
const form = (...ids: string[]) => { const f = new FormData(); for (const id of ids) f.append("noticeId", id); return f; };

beforeEach(() => { calls.length = 0; revalidated.length = 0; user = { id: "u-hr" }; updateError = null; });

describe("mark the executive leave notices as read", () => {
  it("marks only the signed-in person's own unread notices of that one kind, by id, and reloads Approvals", async () => {
    await markExecutiveLeaveNoticesRead(form(A, B));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.table).toBe("notifications");
    expect(Object.keys(calls[0]!.update as object)).toEqual(["read_at"]);
    expect(calls[0]!.filters).toEqual([["eq", "user_id", "u-hr"], ["eq", "type", "leave_executive_self_processed"], ["is", "read_at", null], ["in", "id", [A, B]]]);
    expect(revalidated).toEqual(["/approvals"]);
  });

  it("writes nothing when nothing valid was sent or nobody is signed in", async () => {
    await markExecutiveLeaveNoticesRead(form());
    await markExecutiveLeaveNoticesRead(form("not-an-id"));
    user = null;
    await markExecutiveLeaveNoticesRead(form(A));
    expect(calls).toHaveLength(0);
  });

  it("a failed save leaves the notices in place: the page is reloaded and shows them again", async () => {
    updateError = { message: "the data service did not answer" };
    await markExecutiveLeaveNoticesRead(form(A));
    expect(calls).toHaveLength(1);
    expect(revalidated).toEqual(["/approvals"]);
  });
});
