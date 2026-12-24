import { beforeEach, describe, expect, it, vi } from "vitest";

// Session C1 (S-02, second QA round): "Submit for approval" is one database call (submit_payroll_run). The database behaviour
// is proved in packages/rls-tests/test/payroll_run_status_integrity.rls.test.ts; this proves what the action writes and what it says.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/email/leave-notifications", () => ({ notifyAfterLeaveDecision: vi.fn() }));

type Answer = { data?: unknown; error?: { message: string; code?: string } | null };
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
const COULD_NOT_CONFIRM = "We couldn't confirm the change. Refresh to check the status.";
const writes = () => log.filter((c) => /\.(insert|update|delete)\(/.test(c));
const submits = () => log.filter((c) => c === "rpc:submit_payroll_run");
/** A run with no leave encashment (so the hold plays no part), a Finance workflow, and another Finance person as the first approver. */
function world({ answer = { data: "submitted", error: null } as Answer | "throws", statusNow = "draft" as string | null, statusError = false, pendingStep = true as boolean | null | "error" | "throws", otherApprover = "fin-2" as string | null, anyApprover = "fin-2" as string | null } = {}) {
  script = (c) => {
    if (c.startsWith("payroll_export_lines.select")) return { data: [], error: null };
    if (c.startsWith("approval_workflows.select")) return { data: [{ id: "wf" }], error: null };
    if (c.startsWith("approval_workflow_steps.select")) return { data: { approver_type: "role:finance" }, error: null };
    if (c.startsWith("payroll_export_runs.select")) return statusError ? { data: null, error: { message: "down" } } : { data: statusNow ? { status: statusNow } : null, error: null };
    return { data: null, error: null };
  };
  rpc = (fn) => {
    // HR Batch 1: the pre-check asks for the first approver OTHER than the submitter (resolve_approver_for_company_excluding); the earlier resolver is asked only when that finds nobody.
    if (fn === "resolve_approver_for_company_excluding") return otherApprover ? { data: otherApprover, error: null } : { data: null, error: null };
    if (fn === "resolve_approver_for_company") return { data: anyApprover, error: null };
    if (fn === "payroll_run_has_approval_step") {
      if (pendingStep === "throws") throw new TypeError("fetch failed");
      return pendingStep === "error" ? { data: null, error: { message: "Not allowed", code: "42501" } } : { data: pendingStep, error: null };
    }
    if (fn !== "submit_payroll_run") return { data: null, error: null };
    if (answer === "throws") throw new TypeError("fetch failed");
    return answer;
  };
}

beforeEach(() => { log.length = 0; world(); });

describe("submitPayrollRun", () => {
  it("a draft is submitted and routed by ONE database call; the app writes no table and routes nothing itself", async () => {
    expect(await submitPayrollRun(RUN)).toEqual({ error: null });
    expect(submits()).toHaveLength(1);
    expect(writes()).toEqual([]);
    expect(log).not.toContain("rpc:create_initial_approval");
  });

  it("a repeat on a run already waiting (double press, second tab, lost reply) is a success that changes nothing", async () => {
    world({ answer: { data: "already_submitted", error: null } });
    expect(await submitPayrollRun(RUN)).toEqual({ error: null });
    expect(writes()).toEqual([]);
  });

  it.each(["approved", "rejected", "cancelled"])("an old page on a run that is already %s is refused in the database's words; nothing is written or read back", async (status) => {
    world({ answer: { data: null, error: { code: "23514", message: `This payroll run is no longer a draft (status: ${status}), so it cannot be submitted again. Reload the page to see where it stands.` } } });
    const r = await submitPayrollRun(RUN);
    expect(r.error).toContain(`no longer a draft (status: ${status})`);
    expect(writes()).toEqual([]);
    expect(submits()).toHaveLength(1);
  });

  it("records changed since the last check (round 2): the database's own sentence is shown once, as written, and nothing is written or read back", async () => {
    const message = 'This payroll run cannot be submitted yet: the records for 2 people changed after its lines were last checked (for example a leaver, a joiner or a pay change). Use "Re-check for new lines", decide again any case that changed, then submit. Nothing was changed.';
    world({ answer: { data: null, error: { code: "23514", message } } });
    expect(await submitPayrollRun(RUN)).toEqual({ error: message }); // not wrapped, and "Nothing was changed" is not said twice
    expect(writes()).toEqual([]);
    expect(submits()).toHaveLength(1);
  });

  it("a routing failure, the hold or any other database refusal: the run is still a draft and the message says nothing was changed", async () => {
    world({ answer: { data: null, error: { code: "P0001", message: "No approver could be resolved (e.g. no manager assigned, or no one holds the required role). Contact HR Admin." } } });
    expect((await submitPayrollRun(RUN)).error).toMatch(/^No approver could be resolved.*Nothing was changed\.$/);
    world({ answer: { data: null, error: { code: "PGRST202", message: "Could not find the function public.submit_payroll_run(p_run_id) in the schema cache" } } });
    // CHANGED (payroll roles): a technical refusal is never shown raw; the person is told nothing changed and what to do.
    expect((await submitPayrollRun(RUN)).error).toBe("This run could not be submitted to Finance. Nothing was changed. Reload the page and try again.");
    expect(writes()).toEqual([]); // no recovery write: the database rolled the whole call back
    expect(log.filter((c) => c.startsWith("payroll_export_runs.select"))).toEqual([]);
  });

  it.each([
    ["a reply lost after the database saved it", { data: null, error: { message: "TypeError: fetch failed" } } as Answer | "throws", "submitted", null],
    ["a thrown request, run now with the second approver", "throws" as const, "pending_approval", null],
    ["a lost request that never arrived", { data: null, error: { message: "TypeError: fetch failed" } } as Answer | "throws", "draft", COULD_NOT_CONFIRM],
    ["an answer that confirms nothing", { data: null, error: null } as Answer | "throws", "draft", COULD_NOT_CONFIRM],
    ["an unexpected answer on a run that moved on", { data: "something else", error: null } as Answer | "throws", "approved", COULD_NOT_CONFIRM],
  ])("uncertain outcome (%s): one fresh read decides, and the call is never sent again", async (_name, answer, statusNow, expected) => {
    world({ answer, statusNow });
    expect(await submitPayrollRun(RUN)).toEqual({ error: expected });
    expect(submits()).toHaveLength(1); // no automatic resend
    expect(writes()).toEqual([]);
    expect(log.filter((c) => c.startsWith("payroll_export_runs.select"))).toHaveLength(1);
  });

  it("uncertain outcome and the status cannot be read: never 'still a draft', never success", async () => {
    world({ answer: "throws", statusError: true });
    expect(await submitPayrollRun(RUN)).toEqual({ error: COULD_NOT_CONFIRM });
    world({ answer: "throws", statusNow: null });
    expect(await submitPayrollRun(RUN)).toEqual({ error: COULD_NOT_CONFIRM });
  });

  // Recovery round: "submitted" alone is not proof. A run can be marked submitted with no step (the stranded run this retry was for).
  it.each([
    ["no pending step", false],
    ["the helper answers nothing", null],
    ["the helper refuses", "error" as const],
    ["the helper cannot be reached", "throws" as const],
  ])("uncertain outcome on a run marked submitted, %s: never reported as waiting for approval", async (_name, pendingStep) => {
    world({ answer: { data: null, error: { message: "TypeError: fetch failed" } }, statusNow: "submitted", pendingStep });
    expect(await submitPayrollRun(RUN)).toEqual({ error: COULD_NOT_CONFIRM });
    expect(submits()).toHaveLength(1); // never sent again
    expect(writes()).toEqual([]);
  });

  it("uncertain outcome, status submitted AND a real pending step confirmed: success, with exactly one confirmation read of each", async () => {
    world({ answer: "throws", statusNow: "submitted", pendingStep: true });
    expect(await submitPayrollRun(RUN)).toEqual({ error: null });
    expect(submits()).toHaveLength(1);
    expect(log.filter((c) => c === "rpc:payroll_run_has_approval_step")).toHaveLength(1);
  });
  // CHANGED (payroll roles, row 96 B10): HR submits and the DATABASE chooses who gives the Finance check, in the same transaction as the
  // status move. The app no longer resolves or pre-checks an approver, so it cannot disagree with the database about who that is.
  it("the app asks no resolver and reads no workflow: who checks is decided in the database", async () => {
    expect(await submitPayrollRun(RUN)).toEqual({ error: null });
    expect(log.filter((c) => /resolve_approver|approval_workflow/.test(c))).toEqual([]);
    expect(submits()).toHaveLength(1);
  });

  it.each([
    "A payroll run is submitted to Finance by an HR Admin of the company. Nothing was changed.",
    "Nobody holds the Finance role for this company, so this payroll run cannot be submitted. A System Administrator can give that role in People & Access, HR roles. Nothing was changed.",
    "This company's payroll approval route is not set up as Finance, then CEO or CTO, so the run cannot be submitted. Nothing was changed. It needs the administrator.",
  ])("a refusal written for the person is shown exactly as the database wrote it: %s", async (message) => {
    world({ answer: { data: null, error: { code: "42501", message } } });
    expect(await submitPayrollRun(RUN)).toEqual({ error: message });
    expect(writes()).toEqual([]);
    expect(submits()).toHaveLength(1);
  });

  it("a raw policy or constraint text is never shown to the person", async () => {
    for (const message of ['new row violates row-level security policy for table "payroll_export_runs"', "permission denied for function submit_payroll_run", 'new row for relation "approvals" violates check constraint "x"']) {
      world({ answer: { data: null, error: { code: "42501", message } } });
      expect((await submitPayrollRun(RUN)).error).toBe("This run could not be submitted to Finance. Nothing was changed. Reload the page and try again.");
    }
  });
});
