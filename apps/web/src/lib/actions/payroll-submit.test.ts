import { beforeEach, describe, expect, it, vi } from "vitest";

// Session C1 (S-02): "Submit for approval" from an old Payroll page, a second request, or after a late routing failure. The database guard
// is proved in packages/rls-tests/test/payroll_run_status_integrity.rls.test.ts; this proves what the action writes and what it says.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/email/leave-notifications", () => ({ notifyAfterLeaveDecision: vi.fn() }));

type Answer = { data?: unknown; error?: { message: string } | null };
const log: string[] = [];
let script: (call: string) => Answer = () => ({ data: null, error: null });
let rpc: (fn: string) => Answer = () => ({ data: null, error: null });
function builder(table: string) {
  const parts: string[] = [];
  let op = "select";
  const run = () => { const call = `${table}.${op}(${parts.join(",")})`; log.push(call); return Promise.resolve(script(call)); };
  const b: Record<string, unknown> = {};
  for (const m of ["insert", "update", "delete"]) b[m] = (v: unknown) => { op = m; parts.push(JSON.stringify(v)); return b; };
  for (const m of ["eq", "is", "in", "select", "order", "limit"]) b[m] = (...a: unknown[]) => { if (m !== "select" || op !== "select") parts.push(`${m}:${a.join(":")}`); return b; };
  b.maybeSingle = () => run();
  b.single = () => run();
  b.then = (res: (v: Answer) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
  return b;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: builder, rpc: async (fn: string) => { log.push(`rpc:${fn}`); return rpc(fn); }, auth: { getUser: async () => ({ data: { user: { id: "fin" } } }) } }),
}));

import { submitPayrollRun } from "./payroll";

const RUN = "11111111-1111-4111-8111-111111111111";
const updates = () => log.filter((c) => c.startsWith("payroll_export_runs.update"));
const SUBMIT = `payroll_export_runs.update({"status":"submitted"},eq:id:${RUN},eq:status:draft,select:id)`;
const REVERT = `payroll_export_runs.update({"status":"draft"},eq:id:${RUN},eq:status:submitted,select:id)`;
/** A run with no leave encashment (so the hold plays no part), a Finance workflow, and another Finance person as the first approver. */
function world({ submitMoves = [{ id: RUN }] as unknown[] | null, submitError = null as string | null, statusNow = "draft" as string | null, statusError = false, revertMoves = [{ id: RUN }] as unknown[] | null, revertError = null as string | null, routingError = null as string | null } = {}) {
  script = (c) => {
    if (c.startsWith("payroll_export_lines.select")) return { data: [], error: null };
    if (c.startsWith("approval_workflows.select")) return { data: [{ id: "wf" }], error: null };
    if (c.startsWith("approval_workflow_steps.select")) return { data: { approver_type: "role:finance" }, error: null };
    if (c === SUBMIT) return { data: submitMoves, error: submitError ? { message: submitError } : null };
    if (c === REVERT) return { data: revertMoves, error: revertError ? { message: revertError } : null };
    if (c.startsWith("payroll_export_runs.select")) return statusError ? { data: null, error: { message: "down" } } : { data: statusNow ? { status: statusNow, sent_at: null } : null, error: null };
    return { data: null, error: null };
  };
  rpc = (fn) => fn === "resolve_approver_for_company" ? { data: "fin-2", error: null } : fn === "create_initial_approval" ? { data: routingError ? null : "step-1", error: routingError ? { message: routingError } : null } : { data: null, error: null };
}

beforeEach(() => { log.length = 0; world(); });

describe("submitPayrollRun", () => {
  it("a draft is submitted: the write is filtered on the run still being a draft, then routed once", async () => {
    expect(await submitPayrollRun(RUN, "co")).toEqual({ error: null });
    expect(updates()).toEqual([SUBMIT]);
    expect(log.filter((c) => c === "rpc:create_initial_approval")).toHaveLength(1);
  });

  it.each(["submitted", "pending_approval", "approved", "rejected", "cancelled"])("an old page on a run that is already %s changes nothing, routes nothing and says where the run stands", async (status) => {
    world({ submitMoves: [], statusNow: status });
    const r = await submitPayrollRun(RUN, "co");
    expect(r.error).toContain(`it is no longer a draft (status: ${status.replace(/_/g, " ")})`);
    expect(r.error).toMatch(/Nothing was changed/);
    expect(updates()).toEqual([SUBMIT]); // the one filtered attempt, which matched no row; no recovery write follows
    expect(log).not.toContain("rpc:create_initial_approval");
  });

  it("a write that matched no row is never success, even when the status cannot be read back", async () => {
    world({ submitMoves: [], statusError: true });
    expect((await submitPayrollRun(RUN, "co")).error).toMatch(/was not submitted, and its current status could not be loaded/);
    world({ submitMoves: null, statusNow: null });
    expect((await submitPayrollRun(RUN, "co")).error).toMatch(/was not submitted/);
    expect(log).not.toContain("rpc:create_initial_approval");
  });

  it("a refusal from the database guard is shown and nothing is routed or reverted", async () => {
    world({ submitError: "This payroll run is no longer a draft (status: approved), so it cannot be submitted again. Reload the page to see where it stands." });
    expect((await submitPayrollRun(RUN, "co")).error).toMatch(/no longer a draft \(status: approved\)/);
    expect(updates()).toEqual([SUBMIT]);
    expect(log).not.toContain("rpc:create_initial_approval");
  });

  it("a real routing failure puts THIS submit back to draft (filtered on still being submitted) and says so", async () => {
    world({ routingError: "No approver could be resolved" });
    const r = await submitPayrollRun(RUN, "co");
    expect(r.error).toMatch(/reverted to draft: No approver could be resolved/);
    expect(updates()).toEqual([SUBMIT, REVERT]);
  });

  it("a late routing failure never claims a revert that did not happen: the run moved on, or is already with an approver", async () => {
    world({ routingError: "timeout", revertMoves: [] }); // another request's submit already succeeded and the run moved on
    let r = await submitPayrollRun(RUN, "co");
    expect(r.error).toMatch(/Could not route this run for approval: timeout\. It was not changed back to draft/);
    expect(r.error).not.toMatch(/reverted to draft/);
    world({ routingError: "timeout", revertError: "This payroll run is already with an approver, so it cannot go back to draft. Reload the page to see where it stands." });
    r = await submitPayrollRun(RUN, "co");
    expect(r.error).toMatch(/It was not changed back to draft/);
    expect(updates().every((u) => u === SUBMIT || u === REVERT)).toBe(true); // never an unfiltered write by id alone
  });
});
