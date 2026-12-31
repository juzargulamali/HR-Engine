import { beforeEach, describe, expect, it, vi } from "vitest";

// Session C1 (F-01, F-02): the claim and timesheet actions and the shared decision action. The database rules themselves are proved in
// packages/rls-tests/test/request_cancellation_integrity.rls.test.ts; these prove what the app sends and what it tells the person.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/email/leave-notifications", () => ({ notifyAfterLeaveDecision: vi.fn() }));
vi.mock("@/lib/hr-upload-server", () => ({ discardHrUpload: vi.fn(), readBackHrUpload: vi.fn(), signHrUpload: vi.fn() }));

type Answer = { data?: unknown; error?: { message: string; code?: string } | null; count?: number | null };
const calls: string[] = [];
let rpcAnswers: Record<string, Answer | (() => Answer)> = {};
let tableAnswers: Record<string, Answer | (() => Answer)> = {};
const pick = (m: Record<string, Answer | (() => Answer)>, k: string, fallback: Answer): Answer => { const a = m[k]; return a === undefined ? fallback : typeof a === "function" ? a() : a; };
function table(name: string) {
  let op = "select";
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "in", "order", "limit", "not"]) b[m] = () => b;
  for (const m of ["insert", "update", "delete"]) b[m] = () => { op = m; return b; };
  const run = () => { calls.push(`${name}.${op}`); return Promise.resolve(pick(tableAnswers, name, { data: null, error: null })); };
  b.single = run; b.maybeSingle = run;
  b.then = (res: (v: Answer) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
  return b;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: table,
    rpc: async (fn: string, args: Record<string, unknown>) => { calls.push(`rpc:${fn}(${Object.values(args ?? {}).join(",")})`); return pick(rpcAnswers, fn, { data: null, error: null }); },
    auth: { getUser: async () => ({ data: { user: { id: "u-emp" } } }) },
  }),
}));

import { cancelClaim, submitClaim } from "./reimbursements";
import { cancelTimesheet, submitTimesheet } from "./timesheets";
import { decideApproval } from "./approvals";

const ID = "11111111-1111-4111-8111-111111111111";
const COULD_NOT_CONFIRM = "We couldn't confirm the change. Refresh to check the status.";
const writes = () => calls.filter((c) => /\.(insert|update|delete)$/.test(c));
const rpcs = (name: string) => calls.filter((c) => c.startsWith(`rpc:${name}(`));

beforeEach(() => {
  calls.length = 0;
  tableAnswers = {
    employees: { data: { id: "e-emp", company_id: "co" }, error: null },
    approval_workflows: { data: [{ id: "wf" }], error: null },
    approval_workflow_steps: { data: { approver_type: "manager" }, error: null },
    timesheet_entries: { data: null, error: null, count: 2 },
  };
  rpcAnswers = { i_am_c_level: { data: false, error: null }, resolve_approver: { data: "u-mgr", error: null } };
});

describe("submitClaim / cancelClaim", () => {
  it("submits through ONE database call and writes no table directly", async () => {
    rpcAnswers.submit_reimbursement_claim = { data: "submitted", error: null };
    expect(await submitClaim(ID)).toEqual({ error: null });
    expect(rpcs("submit_reimbursement_claim")).toEqual([`rpc:submit_reimbursement_claim(${ID})`]);
    expect(writes()).toEqual([]);
    expect(rpcs("create_initial_approval")).toEqual([]); // routing happens inside the same database call
  });
  it("a repeat of a claim already waiting (double press, lost reply) is a success that changes nothing", async () => {
    rpcAnswers.submit_reimbursement_claim = { data: "already_submitted", error: null };
    expect(await submitClaim(ID)).toEqual({ error: null });
    expect(writes()).toEqual([]);
  });
  it("an empty claim is refused in the database's words and nothing else is attempted (no cancel on failure)", async () => {
    rpcAnswers.submit_reimbursement_claim = { data: null, error: { message: "Add an expense before submitting." } };
    expect(await submitClaim(ID)).toEqual({ error: "Add an expense before submitting." });
    expect(writes()).toEqual([]);
    expect(calls.some((c) => /cancel/.test(c))).toBe(false);
  });
  it("a routing failure or a stale submit is reported honestly; an unexpected database error is not shown raw", async () => {
    rpcAnswers.submit_reimbursement_claim = { data: null, error: { message: "No approver could be resolved (e.g. no manager assigned, or no one holds the required role). Contact HR Admin." } };
    expect((await submitClaim(ID)).error).toMatch(/No approver could be resolved/);
    rpcAnswers.submit_reimbursement_claim = { data: null, error: { message: "This claim is no longer a draft (status: cancelled), so it cannot be submitted again." } };
    expect((await submitClaim(ID)).error).toMatch(/^This claim is no longer a draft\. Reload/);
    rpcAnswers.submit_reimbursement_claim = { data: null, error: { code: "42P01", message: 'relation "x" does not exist' } };
    expect(await submitClaim(ID)).toEqual({ error: "The claim was not submitted. It is still a draft: check it and try again." });
    expect(writes()).toEqual([]);
  });
  it("an answer that does not confirm the submit is never reported as success, and never as 'still a draft'", async () => {
    for (const data of [null, undefined, "", "cancelled", {}, []]) {
      rpcAnswers.submit_reimbursement_claim = { data, error: null };
      expect(await submitClaim(ID)).toEqual({ error: COULD_NOT_CONFIRM });
    }
  });
  it("no approver, or the person's own approval, stops before anything is sent", async () => {
    rpcAnswers.resolve_approver = { data: null, error: null };
    expect((await submitClaim(ID)).error).toMatch(/No approver could be resolved/);
    rpcAnswers.resolve_approver = { data: "u-emp", error: null };
    expect((await submitClaim(ID)).error).toMatch(/can't approve your own request/);
    expect(rpcs("submit_reimbursement_claim")).toEqual([]);
  });
  it("cancels through ONE database call; a repeat is fine; a refusal or an unconfirmed answer is never success", async () => {
    rpcAnswers.cancel_reimbursement_claim = { data: "cancelled", error: null };
    expect(await cancelClaim(ID)).toEqual({ error: null });
    rpcAnswers.cancel_reimbursement_claim = { data: "already_cancelled", error: null };
    expect(await cancelClaim(ID)).toEqual({ error: null });
    rpcAnswers.cancel_reimbursement_claim = { data: null, error: { message: "This claim can no longer be cancelled (status: approved)." } };
    expect(await cancelClaim(ID)).toEqual({ error: "This claim can no longer be cancelled (status: approved)." });
    rpcAnswers.cancel_reimbursement_claim = { data: null, error: { message: "This claim is being decided right now. Refresh the page and try again." } };
    expect((await cancelClaim(ID)).error).toMatch(/being decided right now/);
    rpcAnswers.cancel_reimbursement_claim = { data: null, error: { code: "42P01", message: 'relation "x" does not exist' } };
    expect(await cancelClaim(ID)).toEqual({ error: "The claim was not cancelled. Reload the page and check its status." });
    rpcAnswers.cancel_reimbursement_claim = { data: null, error: null };
    expect(await cancelClaim(ID)).toEqual({ error: COULD_NOT_CONFIRM });
    expect(writes()).toEqual([]);
    expect(rpcs("cancel_reimbursement_claim")).toHaveLength(6);
  });
});

// Second QA round, item 4: the database saved the change but its reply never reached the app (or the request never arrived: the app cannot
// tell which). The action reads the record once; a verified status is reported as it is, anything else gets the short "couldn't confirm"
// sentence. It never claims "still a draft" or "not cancelled" on a guess, and it never sends the change a second time.
describe("a lost reply on submit and cancel (claims and timesheets)", () => {
  const LOST: Answer = { data: null, error: { message: "TypeError: fetch failed" } };
  const cases = [
    { name: "submitClaim", act: () => submitClaim(ID), fn: "submit_reimbursement_claim", table: "reimbursement_claims", saved: ["submitted", "pending_approval"], notSaved: ["draft", "cancelled", "approved"] },
    { name: "cancelClaim", act: () => cancelClaim(ID), fn: "cancel_reimbursement_claim", table: "reimbursement_claims", saved: ["cancelled"], notSaved: ["submitted", "pending_approval", "approved", "draft"] },
    { name: "submitTimesheet", act: () => submitTimesheet(ID), fn: "submit_timesheet", table: "timesheets", saved: ["submitted", "pending_approval"], notSaved: ["draft", "cancelled", "approved"] },
    { name: "cancelTimesheet", act: () => cancelTimesheet(ID), fn: "cancel_timesheet", table: "timesheets", saved: ["cancelled"], notSaved: ["submitted", "pending_approval", "rejected", "draft"] },
  ];
  describe.each(cases)("$name", ({ act, fn, table, saved, notSaved }) => {
    it("the change WAS saved: the fresh status confirms it and the person sees success", async () => {
      for (const status of saved) {
        calls.length = 0;
        rpcAnswers[fn] = LOST;
        tableAnswers[table] = { data: { status }, error: null };
        expect(await act()).toEqual({ error: null });
        expect(rpcs(fn)).toHaveLength(1); // never sent again
        expect(calls.filter((c) => c === `${table}.select`)).toHaveLength(1);
        expect(writes()).toEqual([]);
      }
    });
    it("the fresh status does not confirm it: the short message, never 'still a draft' or 'was not cancelled'", async () => {
      for (const status of notSaved) {
        calls.length = 0;
        rpcAnswers[fn] = LOST;
        tableAnswers[table] = { data: { status }, error: null };
        expect(await act()).toEqual({ error: COULD_NOT_CONFIRM });
        expect(rpcs(fn)).toHaveLength(1);
        expect(writes()).toEqual([]);
      }
    });
    it("the record cannot be read back, or the request itself throws: the short message, not success and not a guess", async () => {
      rpcAnswers[fn] = LOST;
      tableAnswers[table] = { data: null, error: { message: "down" } };
      expect(await act()).toEqual({ error: COULD_NOT_CONFIRM });
      tableAnswers[table] = { data: null, error: null };
      expect(await act()).toEqual({ error: COULD_NOT_CONFIRM });
      rpcAnswers[fn] = () => { throw new TypeError("fetch failed"); };
      tableAnswers[table] = { data: { status: saved[0] }, error: null };
      expect(await act()).toEqual({ error: null }); // thrown, but the fresh read confirms it was saved
    });
    it("a known refusal stays in the database's words and is not re-read", async () => {
      const message = table === "timesheets" ? "This timesheet is being decided right now. Refresh the page and try again." : "This claim is being decided right now. Refresh the page and try again.";
      rpcAnswers[fn] = { data: null, error: { code: "55P03", message } };
      expect(await act()).toEqual({ error: message });
      expect(calls.filter((c) => c === `${table}.select`)).toEqual([]);
    });
  });
});

describe("submitTimesheet / cancelTimesheet", () => {
  it("one database call each, repeats are safe, and a timesheet with no entry is stopped first", async () => {
    rpcAnswers.submit_timesheet = { data: "submitted", error: null };
    expect(await submitTimesheet(ID)).toEqual({ error: null });
    rpcAnswers.submit_timesheet = { data: "already_submitted", error: null };
    expect(await submitTimesheet(ID)).toEqual({ error: null });
    rpcAnswers.cancel_timesheet = { data: "cancelled", error: null };
    expect(await cancelTimesheet(ID)).toEqual({ error: null });
    rpcAnswers.cancel_timesheet = { data: "already_cancelled", error: null };
    expect(await cancelTimesheet(ID)).toEqual({ error: null });
    expect(writes()).toEqual([]);
    calls.length = 0;
    tableAnswers.timesheet_entries = { data: null, error: null, count: 0 };
    expect(await submitTimesheet(ID)).toEqual({ error: "Add at least one entry before submitting." });
    expect(rpcs("submit_timesheet")).toEqual([]);
  });
  it("refusals and unconfirmed answers are never success", async () => {
    rpcAnswers.submit_timesheet = { data: null, error: { message: "This timesheet is no longer a draft (status: approved), so it cannot be submitted again." } };
    expect((await submitTimesheet(ID)).error).toMatch(/no longer a draft/);
    rpcAnswers.submit_timesheet = { data: null, error: null };
    expect(await submitTimesheet(ID)).toEqual({ error: COULD_NOT_CONFIRM });
    rpcAnswers.cancel_timesheet = { data: null, error: { message: "This timesheet can no longer be cancelled (status: rejected)." } };
    expect((await cancelTimesheet(ID)).error).toMatch(/can no longer be cancelled/);
    rpcAnswers.cancel_timesheet = { data: "something else", error: null };
    expect(await cancelTimesheet(ID)).toEqual({ error: COULD_NOT_CONFIRM });
    expect(writes()).toEqual([]);
  });
});

describe("decideApproval on a step that is no longer open", () => {
  const decide = () => decideApproval({ approvalId: ID, decision: "approved" });
  it("a normal decision is unchanged", async () => {
    tableAnswers.approvals = { data: { entity_type: "reimbursement_claim", entity_id: "c", approver_id: "u-mgr", decision: "pending" }, error: null };
    expect(await decide()).toEqual({ error: null });
    expect(rpcs("decide_leave_approval")).toHaveLength(1);
  });
  it("withdrawn by the requester: one plain sentence, marked stale so the list reloads; nothing is retried or written", async () => {
    rpcAnswers.decide_leave_approval = { data: null, error: { message: "This approval has already been decided" } };
    tableAnswers.approvals = { data: { entity_type: "reimbursement_claim", entity_id: "c", approver_id: "u-mgr", decision: "cancelled" }, error: null };
    expect(await decide()).toEqual({ error: "This request was cancelled by the person who sent it, so there is nothing to decide. Your list has been updated.", stale: "withdrawn" });
    expect(rpcs("decide_leave_approval")).toHaveLength(1);
    expect(writes()).toEqual([]);
  });
  it("a step left pending on a cancelled request (from before the correction) is recognised from the database's refusal", async () => {
    rpcAnswers.decide_leave_approval = { data: null, error: { message: "This claim was cancelled by the person who sent it, so there is nothing to decide. Refresh the page." } };
    tableAnswers.approvals = { data: { entity_type: "reimbursement_claim", entity_id: "c", approver_id: "u-mgr", decision: "pending" }, error: null };
    expect((await decide()).stale).toBe("withdrawn");
  });
  it("already decided elsewhere (another tab, a second press): says so and marks the list stale", async () => {
    rpcAnswers.decide_leave_approval = { data: null, error: { message: "This approval has already been decided" } };
    tableAnswers.approvals = { data: { entity_type: "timesheet", entity_id: "t", approver_id: "u-mgr", decision: "approved" }, error: null };
    expect(await decide()).toEqual({ error: "This request was already decided or closed, so nothing was changed. Your list has been updated.", stale: "closed" });
  });
  it("any other refusal on a step still open is shown as it is and is not called stale", async () => {
    rpcAnswers.decide_leave_approval = { data: null, error: { message: "Only the assigned approver can decide this approval" } };
    tableAnswers.approvals = { data: { entity_type: "reimbursement_claim", entity_id: "c", approver_id: "u-mgr", decision: "pending" }, error: null };
    expect(await decide()).toEqual({ error: "Only the assigned approver can decide this approval" });
  });
});
