import { beforeEach, describe, expect, it, vi } from "vitest";

// Payroll roles (row 96 block B10): the Finance check and the executive decision. The database behaviour (who may decide, the version,
// two people at once, conflicts) is proved in packages/rls-tests/test/payroll_roles_workflow.rls.test.ts. This proves what the action
// sends, in which order, and what it tells the person; every name and figure is fictional.
vi.mock("server-only", () => ({}));
const revalidated: string[] = [];
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { revalidated.push(p); } }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

type Answer = { data?: unknown; error?: { message: string; code?: string; hint?: string } | null };
const calls: { fn: string; args: Record<string, unknown> }[] = [];
let prepare: (n: number) => Answer | "throws" = () => ({ data: { approval_id: "a1", replayed: false }, error: null });
let decide: () => Answer | "throws" = () => ({ data: null, error: null });
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      const answer = fn === "payroll_decide_prepare" ? prepare(calls.filter((c) => c.fn === fn).length) : fn === "decide_leave_approval" ? decide() : { data: null, error: null };
      if (answer === "throws") throw new TypeError("fetch failed");
      return answer;
    },
    from: () => { throw new Error("the decision writes no table from the app"); },
    auth: { getUser: async () => ({ data: { user: { id: "fin" } } }) },
  }),
}));

import { decidePayrollRun } from "./payroll";

const RUN = "11111111-1111-4111-8111-111111111111";
const input = (over: Partial<Parameters<typeof decidePayrollRun>[0]> = {}) => ({ runId: RUN, stage: "finance" as const, decision: "approved" as const, version: "v-shown", ...over });
const names = () => calls.map((c) => c.fn);

beforeEach(() => {
  calls.length = 0;
  revalidated.length = 0;
  prepare = () => ({ data: { approval_id: "a1", replayed: false }, error: null });
  decide = () => ({ data: null, error: null });
});

describe("decidePayrollRun", () => {
  it("states the step, the decision and the VERSION on screen, then decides that one step as the signed-in person", async () => {
    expect(await decidePayrollRun(input())).toEqual({ error: null });
    expect(calls).toEqual([
      { fn: "payroll_decide_prepare", args: { p_run_id: RUN, p_stage: "finance", p_decision: "approved", p_reason: null, p_version: "v-shown" } },
      { fn: "decide_leave_approval", args: { p_approval_id: "a1", p_decision: "approved", p_comments: null } },
    ]);
  });

  it("a return needs a reason before anything is sent, and the reason travels with both calls", async () => {
    expect((await decidePayrollRun(input({ decision: "rejected" }))).error).toMatch(/^Give the reason for returning this payroll run/);
    expect((await decidePayrollRun(input({ decision: "rejected", reason: "  x " }))).error).toMatch(/^Give the reason/);
    expect(calls).toEqual([]);
    expect(await decidePayrollRun(input({ stage: "executive", decision: "rejected", reason: " Fictional: one allowance is wrong " }))).toEqual({ error: null });
    expect(calls[0]!.args).toMatchObject({ p_stage: "executive", p_decision: "rejected", p_reason: "Fictional: one allowance is wrong" });
    expect(calls[1]!.args).toEqual({ p_approval_id: "a1", p_decision: "rejected", p_comments: "Fictional: one allowance is wrong" });
  });

  it("a malformed request (no version, an unknown step) sends nothing", async () => {
    expect((await decidePayrollRun(input({ version: "" }))).error).toMatch(/Nothing was changed/);
    expect((await decidePayrollRun({ ...input(), stage: "owner" as never })).error).toMatch(/Nothing was changed/);
    expect(calls).toEqual([]);
  });

  it.each([
    ["payroll_version_changed", "This payroll run changed after you opened it. Review the updated figures before deciding. Nothing was saved."],
    ["payroll_already_decided", "This step of the payroll run was already decided: approved by Fictional Cto on 02 Jun 2041 09:00 UTC. Nothing was changed. Refresh to see where the run stands."],
    ["payroll_not_waiting", "This payroll run is not waiting for the executive decision (status: approved). Nothing was changed. Refresh to see where it stands."],
  ])("refused at the first call (%s): the database's sentence, a refresh is offered, and NO decision is sent", async (hint, message) => {
    prepare = () => ({ data: null, error: { code: "P0001", message, hint } });
    expect(await decidePayrollRun(input())).toEqual({ error: message, stale: true });
    expect(names()).toEqual(["payroll_decide_prepare"]);
    expect(revalidated).toEqual([]); // found in the browser walk: a refusal must not re-render the page, or the reason vanishes before it is read
  });

  it("a recorded decision re-renders the run, the list and Approvals", async () => {
    expect(await decidePayrollRun(input())).toEqual({ error: null });
    expect(revalidated).toEqual(["/payroll", `/payroll/${RUN}`, "/approvals"]);
  });

  it("a conflict (own pay, prepared or submitted the run) is said in the database's words and is not 'stale'", async () => {
    const message = "You cannot give the Finance check on this payroll run: you prepared this run. Fictional Other can give it. You can still return it with a reason. Nothing was changed.";
    prepare = () => ({ data: null, error: { code: "42501", message, hint: "payroll_conflict" } });
    expect(await decidePayrollRun(input())).toEqual({ error: message, stale: false });
    expect(names()).toEqual(["payroll_decide_prepare"]);
  });

  it("a repeated press, or a second tab, by the person who already decided: success, nothing new is sent", async () => {
    prepare = () => ({ data: { replayed: true, decided_at: "2041-06-02T09:00:00Z" }, error: null });
    expect(await decidePayrollRun(input())).toEqual({ error: null, already: true });
    expect(names()).toEqual(["payroll_decide_prepare"]);
  });

  it("the other executive decided between the two calls: the guard's refusal is shown and a refresh is offered; the decision is sent once", async () => {
    const message = "This step of the payroll run was already decided: returned by Fictional Ceo on 02 Jun 2041 09:00 UTC. Nothing was changed. Refresh to see where the run stands.";
    decide = () => ({ data: null, error: { code: "P0001", message, hint: "payroll_already_decided" } });
    expect(await decidePayrollRun(input({ stage: "executive" }))).toEqual({ error: message, stale: true });
    expect(names()).toEqual(["payroll_decide_prepare", "decide_leave_approval"]);
    expect(revalidated).toEqual([]);
  });

  it("a raw technical refusal is never shown", async () => {
    decide = () => ({ data: null, error: { code: "42501", message: "permission denied for table approvals" } });
    expect((await decidePayrollRun(input())).error).toBe("This decision was refused. Nothing was changed. Reload the page.");
  });

  it("the first call never arrives: nothing was decided, and the person is told so (preparing is not deciding)", async () => {
    prepare = () => "throws";
    expect((await decidePayrollRun(input())).error).toBe("The decision could not be sent. Nothing was decided. Check your connection and try again.");
    expect(names()).toEqual(["payroll_decide_prepare"]);
  });

  it("the decision's reply is lost: the database is asked once what it holds, the decision is NEVER sent twice", async () => {
    // (a) it was recorded
    decide = () => "throws";
    prepare = (n) => (n === 1 ? { data: { approval_id: "a1", replayed: false }, error: null } : { data: { replayed: true }, error: null });
    expect(await decidePayrollRun(input())).toEqual({ error: null });
    expect(names()).toEqual(["payroll_decide_prepare", "decide_leave_approval", "payroll_decide_prepare"]);
    // (b) it was not recorded
    calls.length = 0;
    prepare = () => ({ data: { approval_id: "a1", replayed: false }, error: null });
    expect((await decidePayrollRun(input())).error).toBe("Your decision was not recorded. Nothing was changed. Press the button again.");
    expect(names().filter((n) => n === "decide_leave_approval")).toHaveLength(1);
    // (c) somebody else's decision is what the database holds
    calls.length = 0;
    prepare = (n) => (n === 1 ? { data: { approval_id: "a1", replayed: false }, error: null } : { data: null, error: { code: "P0001", message: "This step of the payroll run was already decided: approved by Fictional Cto on 02 Jun 2041 09:00 UTC. Nothing was changed. Refresh to see where the run stands.", hint: "payroll_already_decided" } });
    expect(await decidePayrollRun(input())).toMatchObject({ stale: true, error: expect.stringContaining("already decided: approved by Fictional Cto") });
    // (d) nothing can be read: never success, never "not recorded"
    calls.length = 0;
    prepare = (n) => (n === 1 ? { data: { approval_id: "a1", replayed: false }, error: null } : "throws");
    expect(await decidePayrollRun(input())).toEqual({ error: "We couldn't confirm the change. Refresh to check the status.", stale: true });
  });
});
