import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The web actions for ending employment, correction and rehire only relay to the database functions of migration 20270126000500 (whose behaviour is proved against a real database in
 * packages/rls-tests/test/hr_employment_exit.rls.test.ts). These tests pin the relay: what is sent, that nothing is sent without a confirmation, that the sign-in block follows only
 * a deactivation the database reported, and that a refusal is shown in the database's own words.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
type Result = { data?: unknown; error?: { code?: string; message: string } | null };
const calls: { name: string; args: Record<string, unknown> }[] = [];
let rpcResults: Record<string, Result> = {};
let employeeRow: Result = { data: null, error: null };
let session: unknown = { userId: "u-hr", grants: [] };
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => session }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown>) => { calls.push({ name, args }); return { data: null, error: null, ...(rpcResults[name] ?? {}) }; },
    from: () => { const q: Record<string, unknown> = {}; q.select = () => q; q.eq = () => q; q.maybeSingle = async () => ({ data: null, error: null, ...employeeRow }); return q; },
  }),
}));
const blockSignIn = vi.fn(async (_id: string) => true);
vi.mock("@/lib/auth/sign-in-block", () => ({ blockSignIn: (id: string) => blockSignIn(id) }));
const trueUp = vi.fn(async (..._a: unknown[]): Promise<string | null> => null);
vi.mock("./polandTermination", () => ({ applyPolandTerminationLeaveTrueUp: (...a: unknown[]) => trueUp(...a) }));

import { applyExitNow, cancelExit, decideExitCorrection, previewExit, rehireEmployee, requestExitCorrection, runPolandLeaveTrueUp, scheduleExit } from "./employmentExit";

const EMP = "11111111-1111-4111-8111-111111111111";
const EXIT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const rpc = (name: string) => calls.filter((c) => c.name === name);
const schedule = (o: Record<string, string> = {}) => scheduleExit({ error: null }, fd({ employeeId: EMP, lastDay: "2027-01-31", cutoffMode: "end_of_last_day", reason: "Resigned", confirmed: "1", ...o }));

beforeEach(() => {
  calls.length = 0; rpcResults = {}; session = { userId: "u-hr", grants: [] };
  employeeRow = { data: { id: EMP, country_code: "AE", hire_date: "2024-01-01", termination_date: null, employment_status: "active" }, error: null };
  blockSignIn.mockClear(); blockSignIn.mockResolvedValue(true); trueUp.mockClear(); trueUp.mockResolvedValue(null);
});

describe("scheduleExit", () => {
  it("sends the last day, the reason and NO cutoff for 'end of the last day' (the database works out local midnight)", async () => {
    rpcResults.hr_schedule_exit = { data: { status: "scheduled", effect_applied: false, access: null, exit: { access_cutoff_at: "2027-01-31T20:00:00+00:00", time_zone: "Asia/Dubai" } } };
    const r = await schedule();
    expect(r.error).toBeNull();
    expect(rpc("hr_schedule_exit")).toEqual([{ name: "hr_schedule_exit", args: { p_employee_id: EMP, p_last_day: "2027-01-31", p_access_cutoff_at: null, p_reason: "Resigned" } }]);
    expect(r.saved).toContain("Employment continues until the end of 31 Jan 2027; nothing changes before then.");
    expect(r.saved).toContain("Access ends on 1 Feb 2027, 00:00 (UAE time)");
    expect(blockSignIn).not.toHaveBeenCalled();
    expect(trueUp).not.toHaveBeenCalled();
  });

  it("a typed cutoff is a clock time in the company's own time zone", async () => {
    await schedule({ cutoffMode: "custom", cutoffDate: "2027-01-20", cutoffTime: "18:00" });
    expect(rpc("hr_schedule_exit")[0]!.args.p_access_cutoff_at).toBe("2027-01-20T14:00:00.000Z");
    calls.length = 0;
    employeeRow = { data: { id: EMP, country_code: "PL", hire_date: "2024-01-01", termination_date: null, employment_status: "active" }, error: null };
    await schedule({ cutoffMode: "custom", cutoffDate: "2027-01-20", cutoffTime: "18:00" });
    expect(rpc("hr_schedule_exit")[0]!.args.p_access_cutoff_at).toBe("2027-01-20T17:00:00.000Z");
  });

  it("nothing is sent without the confirmation, a reason, a real date or a complete typed cutoff", async () => {
    expect((await schedule({ confirmed: "" })).error).toMatch(/Review the impact/);
    expect((await schedule({ reason: "  " })).error).toBe("Give a reason.");
    expect((await schedule({ lastDay: "2027-02-31" })).error).toBe("Enter a real calendar date.");
    expect((await schedule({ cutoffMode: "custom", cutoffDate: "2027-01-20", cutoffTime: "" })).error).toMatch(/date and time access ends/);
    expect(rpc("hr_schedule_exit")).toHaveLength(0);
  });

  it("when the database deactivated the account the sign-in block is placed for exactly that account", async () => {
    rpcResults.hr_schedule_exit = { data: { status: "effective", effect_applied: true, access: "deactivated", exit: { access_user_id: USER } } };
    employeeRow = { data: { id: EMP, country_code: "AE", hire_date: "2024-01-01", termination_date: "2027-01-05", employment_status: "terminated" }, error: null };
    const r = await schedule({ lastDay: "2027-01-05" });
    expect(r.error).toBeNull();
    expect(r.saved).toContain("Employment ended");
    expect(blockSignIn).toHaveBeenCalledWith(USER);
    expect(trueUp).not.toHaveBeenCalled(); // not a Poland employee
  });

  it("a sign-in block that could not be placed, and access the database could not remove, are warnings for HR; the exit is still saved", async () => {
    rpcResults.hr_schedule_exit = { data: { status: "effective", effect_applied: true, access: "deactivated", exit: { access_user_id: USER } } };
    blockSignIn.mockResolvedValue(false);
    const r = await schedule({ lastDay: "2027-01-05" });
    expect(r.error).toBeNull();
    expect(r.warning).toMatch(/sign-in block could not be placed/);
    rpcResults.hr_schedule_exit = { data: { status: "effective", effect_applied: true, access: "blocked", exit: { access_blocker: "they are the only active CEO of Aurora Trading" } } };
    expect((await schedule({ lastDay: "2027-01-05" })).warning).toContain("Access could not be removed: they are the only active CEO of Aurora Trading");
  });

  it("a Poland exit that takes effect at once runs the existing Annual Leave true-up for the recorded last day", async () => {
    rpcResults.hr_schedule_exit = { data: { status: "effective", effect_applied: true, access: "no_account", exit: {} } };
    employeeRow = { data: { id: EMP, country_code: "PL", hire_date: "2024-01-01", termination_date: "2027-01-05", employment_status: "terminated" }, error: null };
    trueUp.mockResolvedValue("The Poland true-up needs a manual review.");
    const r = await schedule({ lastDay: "2027-01-05" });
    expect(trueUp).toHaveBeenCalledTimes(1);
    expect(trueUp.mock.calls[0]!.slice(1)).toEqual([EMP, "2024-01-01", "2027-01-05"]);
    expect(r.warning).toContain("needs a manual review");
  });

  it("a refusal is shown in the database's own words; any other failure is a plain 'could not'", async () => {
    rpcResults.hr_schedule_exit = { data: null, error: { code: "42501", message: "You cannot end your own employment here." } };
    expect((await schedule()).error).toBe("You cannot end your own employment here.");
    rpcResults.hr_schedule_exit = { data: null, error: { code: "XX000", message: "internal" } };
    expect((await schedule()).error).toMatch(/Couldn’t record the end of employment. Nothing was saved/);
  });

  it("a signed-out caller is told to sign in and nothing is sent", async () => {
    session = null;
    expect((await schedule()).error).toBe("Sign in again to continue.");
    expect(calls).toHaveLength(0);
  });
});

describe("previewExit", () => {
  it("an unreadable or failed impact is an error, never an empty impact", async () => {
    rpcResults.hr_exit_impact = { data: { something: "else" } };
    expect(await previewExit(EMP, "2027-01-31")).toEqual({ impact: null, error: expect.stringMatching(/Couldn’t load the impact/) });
    rpcResults.hr_exit_impact = { data: null, error: { code: "42501", message: "You are not allowed to manage the end of employment for this person." } };
    expect((await previewExit(EMP, "2027-01-31")).error).toBe("You are not allowed to manage the end of employment for this person.");
    expect((await previewExit(EMP, "2027-02-30")).error).toMatch(/real calendar date/);
  });
});

describe("cancel, apply now, correction, rehire", () => {
  it("cancel needs a reason and says when access had already ended", async () => {
    expect((await cancelExit({ error: null }, fd({ employeeId: EMP, exitId: EXIT, reason: "" }))).error).toBe("Give a reason.");
    expect(rpc("hr_cancel_exit")).toHaveLength(0);
    rpcResults.hr_cancel_exit = { data: { status: "cancelled", access_already_removed: true } };
    const r = await cancelExit({ error: null }, fd({ employeeId: EMP, exitId: EXIT, reason: "Withdrew resignation" }));
    expect(rpc("hr_cancel_exit")[0]!.args).toEqual({ p_exit_id: EXIT, p_reason: "Withdrew resignation" });
    expect(r.warning).toMatch(/not restored automatically/);
  });

  it("apply now reports what was applied, or that nothing was due", async () => {
    rpcResults.hr_apply_exit_now = { data: { effect_applied: true, access: "deactivated", exit: { access_user_id: USER } } };
    employeeRow = { data: { id: EMP, country_code: "AE", hire_date: "2024-01-01", termination_date: "2027-01-31", employment_status: "terminated" }, error: null };
    expect((await applyExitNow({ error: null }, fd({ employeeId: EMP, exitId: EXIT }))).saved).toBe("Applied: employment ended and the account was deactivated.");
    expect(blockSignIn).toHaveBeenCalledWith(USER);
    rpcResults.hr_apply_exit_now = { data: { effect_applied: false, access: null } };
    expect((await applyExitNow({ error: null }, fd({ employeeId: EMP, exitId: EXIT }))).saved).toBe("Nothing was due yet, so nothing was changed.");
  });

  it("a correction is only ever sent for review, and says when nobody else can review it", async () => {
    rpcResults.hr_request_exit_correction = { data: { status: "pending", eligible_reviewers: 0 } };
    const r = await requestExitCorrection({ error: null }, fd({ employeeId: EMP, newLastDay: "2027-01-28", reason: "Payroll record shows the 28th", confirmed: "1" }));
    expect(rpc("hr_request_exit_correction")[0]!.args).toEqual({ p_employee_id: EMP, p_new_last_day: "2027-01-28", p_reason: "Payroll record shows the 28th" });
    expect(r.saved).toContain("stays as it is until another HR Admin, the CEO or the CTO approves 28 Jan 2027");
    expect(r.warning).toMatch(/Nobody else can review this/);
  });

  it("rejecting a correction needs a note; the database's refusal of the preparer is shown as written", async () => {
    const CORR = "44444444-4444-4444-8444-444444444444";
    expect((await decideExitCorrection({ error: null }, fd({ employeeId: EMP, correctionId: CORR, decision: "reject", note: "" }))).error).toBe("Say why the correction is rejected.");
    expect(rpc("hr_decide_exit_correction")).toHaveLength(0);
    rpcResults.hr_decide_exit_correction = { data: null, error: { code: "42501", message: "You prepared this correction, so someone else must review it." } };
    expect((await decideExitCorrection({ error: null }, fd({ employeeId: EMP, correctionId: CORR, decision: "approve", note: "" }))).error).toBe("You prepared this correction, so someone else must review it.");
    expect(rpc("hr_decide_exit_correction")[0]!.args).toEqual({ p_correction_id: CORR, p_approve: true, p_note: null });
  });

  it("rehire sends only the start date and reason, and repeats what was NOT done: no balance released, no access restored", async () => {
    rpcResults.hr_rehire_employee = { data: { status: "rehired", annual_balance_status: "payment_not_tracked", access_review_required: true } };
    expect((await rehireEmployee({ error: null }, fd({ employeeId: EMP, startDate: "2027-03-01", reason: "Returning", confirmed: "" }))).error).toMatch(/tick the confirmation/);
    const r = await rehireEmployee({ error: null }, fd({ employeeId: EMP, startDate: "2027-03-01", reason: "Returning", confirmed: "1" }));
    expect(rpc("hr_rehire_employee")).toEqual([{ name: "hr_rehire_employee", args: { p_employee_id: EMP, p_start_date: "2027-03-01", p_reason: "Returning" } }]);
    expect(r.warning).toContain("payment not tracked");
    expect(r.warning).toContain("The account was not reactivated and no earlier access was restored");
    expect(blockSignIn).not.toHaveBeenCalled();
    expect(calls.map((c) => c.name)).toEqual(["hr_rehire_employee"]);
  });

  it("the Poland true-up retry is only for a Poland employee whose employment has ended", async () => {
    expect((await runPolandLeaveTrueUp({ error: null }, fd({ employeeId: EMP }))).error).toMatch(/only for a Poland employee/);
    expect(trueUp).not.toHaveBeenCalled();
    employeeRow = { data: { id: EMP, country_code: "PL", hire_date: "2024-01-01", termination_date: "2027-01-31", employment_status: "terminated" }, error: null };
    expect((await runPolandLeaveTrueUp({ error: null }, fd({ employeeId: EMP }))).saved).toMatch(/true-up was recorded/);
    expect(trueUp).toHaveBeenCalledTimes(1);
  });
});
