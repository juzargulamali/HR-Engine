import { beforeEach, describe, expect, it, vi } from "vitest";

// Row 97: the two actions for the exception to send an approved run. The database decides who may and checks the basis
// (payroll_release_exception_request / _decide); this proves what is sent and what the person is told. Fictional ids only.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const calls: { fn: string; args: Record<string, unknown> }[] = [];
let answer: { data?: unknown; error?: { message: string; code?: string; hint?: string } | null } = { data: {}, error: null };
let user: { id: string } | null = { id: "u1" };
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user } }) }, rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return answer; } }) }));

import { decidePayrollReleaseException, requestPayrollReleaseException } from "./payrollReleaseException";

const RUN = "11111111-1111-4111-8111-111111111111";
const EX = "22222222-2222-4222-8222-222222222222";
beforeEach(() => { calls.length = 0; answer = { data: {}, error: null }; user = { id: "u1" }; });

describe("requestPayrollReleaseException", () => {
  it("needs a reason; sends only the run and the reason", async () => {
    expect((await requestPayrollReleaseException({ runId: RUN, reason: " " })).error).toBe("Give the reason (at least 3 characters).");
    expect(calls).toEqual([]);
    answer = { data: { exception_id: EX, status: "requested", basis_key: "k", replayed: false }, error: null };
    expect(await requestPayrollReleaseException({ runId: RUN, reason: "Fictional: pay date fixed" })).toEqual({ error: null, already: false });
    expect(calls).toEqual([{ fn: "payroll_release_exception_request", args: { p_run_id: RUN, p_reason: "Fictional: pay date fixed" } }]);
    answer = { data: { replayed: true }, error: null };
    expect((await requestPayrollReleaseException({ runId: RUN, reason: "Fictional: pay date fixed" })).already).toBe(true);
  });
  it("a refusal is passed on in the database's own words; an internal error says only that nothing changed; a lost reply does not claim a result", async () => {
    answer = { data: null, error: { code: "42501", message: "Only Finance of this company can request this. Nothing was saved." } };
    expect((await requestPayrollReleaseException({ runId: RUN, reason: "Fictional" })).error).toBe("Only Finance of this company can request this. Nothing was saved.");
    answer = { data: null, error: { code: "XX000", message: 'relation "secret" does not exist' } };
    expect((await requestPayrollReleaseException({ runId: RUN, reason: "Fictional" })).error).toBe("The request was not saved. Nothing was changed. Reload the page and try again.");
    answer = { data: null, error: { message: "" } };
    expect((await requestPayrollReleaseException({ runId: RUN, reason: "Fictional" })).error).toMatch(/couldn't confirm/);
  });
});

describe("decidePayrollReleaseException", () => {
  const input = { runId: RUN, exceptionId: EX, decision: "approved" as const, basisKey: "basis-1" };
  it("sends the basis key the screen showed; one press approves", async () => {
    answer = { data: { status: "approved", replayed: false }, error: null };
    expect(await decidePayrollReleaseException(input)).toEqual({ error: null });
    expect(calls).toEqual([{ fn: "payroll_release_exception_decide", args: { p_exception_id: EX, p_decision: "approved", p_note: null, p_basis_key: "basis-1" } }]);
  });
  it("declining needs a reason", async () => {
    expect((await decidePayrollReleaseException({ ...input, decision: "declined" })).error).toBe("Give the reason for declining. Finance reads it.");
    expect(calls).toEqual([]);
    await decidePayrollReleaseException({ ...input, decision: "declined", note: "Settle first" });
    expect(calls[0]!.args).toMatchObject({ p_decision: "declined", p_note: "Settle first" });
  });
  it("a changed basis says refresh and read again; a second approver gets 'already decided' as a plain note, not an error", async () => {
    answer = { data: null, error: { code: "P0001", message: "internal text", hint: "exception_basis_changed" } };
    expect(await decidePayrollReleaseException(input)).toMatchObject({ stale: true, error: expect.stringMatching(/Nothing was saved\. Refresh this page and read it again/) });
    answer = { data: null, error: { code: "P0001", message: "This exception was already approved by someone else." } };
    expect(await decidePayrollReleaseException(input)).toEqual({ error: null, already: true, stale: true, notice: "This exception was already decided. Nothing new was saved. Refresh to read the decision." });
    answer = { data: { status: "approved", replayed: true }, error: null };
    expect(await decidePayrollReleaseException(input)).toMatchObject({ error: null, already: true });
  });
  it("not allowed and not in a state are said without raw text", async () => {
    answer = { data: null, error: { code: "42501", message: "permission denied for function" } };
    expect((await decidePayrollReleaseException(input)).error).toBe("The decision was not saved. Nothing was changed. Reload the page and try again.");
    answer = { data: null, error: { code: "23514", message: "This run is not waiting for an exception. Nothing was saved." } };
    expect(await decidePayrollReleaseException(input)).toMatchObject({ stale: true, error: "This run is not waiting for an exception. Nothing was saved." });
  });
});
