import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
let signedIn = true;
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => (signedIn ? { userId: "u1", email: null, fullName: null, grants: [], employeeId: "emp-1" } : null) }));

import { decidePersonalCorrection, markPersonalCorrectionApplied, reassignPersonalCorrection, requestPersonalCorrection, withdrawPersonalCorrection } from "./personalCorrections";

// HR Batch 1: an HR or Finance person's request to correct their own record. The database functions decide who may do what; these tests
// cover what the actions add: nothing is sent when the form is incomplete, the request key travels with the request, the database's own
// sentences are shown for a refusal, and anything else is never shown raw. Fictional data.
const ID = "11111111-1111-4111-8111-111111111111";
const EMP = "22222222-2222-4222-8222-222222222222";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const good = { category: "attendance", subject: "Attendance on 14 March", currentValue: "Clock-out 14:00", proposedValue: "Clock-out 18:00", difference: "+4 hours", effectiveDate: "2026-03-14", reason: "The punch was missed.", requestKey: "pcr-12345678" };

beforeEach(() => { rpc.mockReset().mockResolvedValue({ data: { next_step: "Waiting for Fictional Manager to decide." }, error: null }); revalidatePath.mockReset(); signedIn = true; });

describe("requestPersonalCorrection", () => {
  it("sends what was recorded, what is proposed, the difference, the date, the reason and the request key; it sends no employee id of its own", async () => {
    const r = await requestPersonalCorrection({ error: null }, fd(good));
    expect(r).toEqual({ error: null, saved: "Sent. Waiting for Fictional Manager to decide." });
    expect(rpc).toHaveBeenCalledTimes(1);
    const [name, args] = rpc.mock.calls[0]!;
    expect(name).toBe("request_personal_correction");
    expect(args).toEqual({ p_category: "attendance", p_subject: "Attendance on 14 March", p_current_value: "Clock-out 14:00", p_proposed_value: "Clock-out 18:00", p_difference: "+4 hours", p_effective_date: "2026-03-14", p_reason: "The punch was missed.", p_request_key: "pcr-12345678" });
    expect(revalidatePath).toHaveBeenCalledWith("/approvals");
    expect(revalidatePath).toHaveBeenCalledWith("/employees/emp-1");
  });

  it("an incomplete form sends nothing and says what is missing", async () => {
    for (const [patch, words] of [
      [{ category: "" }, /what the correction is about/], [{ subject: "x" }, /which record/i], [{ currentValue: "" }, /recorded now/], [{ proposedValue: "" }, /should be/],
      [{ effectiveDate: "" }, /date the correction takes effect/], [{ reason: "no" }, /reason/], [{ proposedValue: "Clock-out 14:00" }, /same as what is recorded now/],
    ] as const) {
      const r = await requestPersonalCorrection({ error: null }, fd({ ...good, ...patch }));
      expect(r.error, JSON.stringify(patch)).toMatch(words);
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a refusal in the database's words is shown; an unexpected failure is not shown raw and says nothing was saved; a signed-out person is told to sign in", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "This request is for HR and Finance staff, who cannot post their own corrections. Use the usual request on the record itself." } });
    expect((await requestPersonalCorrection({ error: null }, fd(good))).error).toMatch(/for HR and Finance staff/);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "relation pg_internal does not exist" } });
    const r = await requestPersonalCorrection({ error: null }, fd(good));
    expect(r.error).toBe("Couldn’t send the request. Nothing was saved. Try again.");
    expect(r.saved ?? null).toBeNull();
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "function not found" } });
    expect((await requestPersonalCorrection({ error: null }, fd(good))).error).toMatch(/not installed in this environment yet/);
    signedIn = false; rpc.mockClear();
    expect((await requestPersonalCorrection({ error: null }, fd(good))).error).toMatch(/Sign in again/);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("deciding, naming a reviewer, linking and withdrawing", () => {
  it("a decision goes to the database function, which reads who decides at that moment; declining needs a reason before anything is sent", async () => {
    expect((await decidePersonalCorrection({ error: null }, fd({ requestId: ID, decision: "declined", note: "" }))).error).toMatch(/reason for declining/);
    expect(rpc).not.toHaveBeenCalled();
    expect((await decidePersonalCorrection({ error: null }, fd({ requestId: ID, decision: "approved", note: "" }))).saved).toMatch(/Approved/);
    expect(rpc).toHaveBeenLastCalledWith("decide_personal_correction", { p_request_id: ID, p_decision: "approved", p_note: null });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "You are not the person who decides this request." } });
    expect((await decidePersonalCorrection({ error: null }, fd({ requestId: ID, decision: "approved", note: "" }))).error).toBe("You are not the person who decides this request.");
  });

  it("naming a reviewer needs a person and a reason, and the answer says the reviewer decides, not the person who named them", async () => {
    expect((await reassignPersonalCorrection({ error: null }, fd({ requestId: ID, reviewerEmployeeId: "", note: "No manager is set" }))).error).toMatch(/Choose a reviewer/);
    expect((await reassignPersonalCorrection({ error: null }, fd({ requestId: ID, reviewerEmployeeId: EMP, note: "" }))).error).toMatch(/why a reviewer is being named/);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { handler_name: "Fictional Manager" }, error: null });
    const r = await reassignPersonalCorrection({ error: null }, fd({ requestId: ID, reviewerEmployeeId: EMP, note: "No manager is set" }));
    expect(r.saved).toBe("Reviewer named: Fictional Manager. They decide the request; you do not.");
    expect(rpc).toHaveBeenLastCalledWith("reassign_personal_correction", { p_request_id: ID, p_reviewer_employee_id: EMP, p_note: "No manager is set" });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "You cannot name yourself: arranging a reviewer gives no right to decide. Choose someone else." } });
    expect((await reassignPersonalCorrection({ error: null }, fd({ requestId: ID, reviewerEmployeeId: EMP, note: "No manager is set" }))).error).toMatch(/cannot name yourself/);
  });

  // CHANGED (HR Batch 1 round 2; Q24, Q27). Before: a typed reference ("Pay record April") was sent as p_reference and closed the request.
  // Now the person chooses a recorded change the database offered, its kind and id are sent, and typed words are refused before any call.
  it("linking the correction needs a recorded change, never typed words; withdrawing names the request; refusals are shown in the database's words", async () => {
    const CHANGE = "66666666-6666-4666-8666-666666666666";
    expect((await markPersonalCorrectionApplied({ error: null }, fd({ requestId: ID }))).error).toMatch(/Choose the recorded change.*A note is not enough/);
    expect((await markPersonalCorrectionApplied({ error: null }, fd({ requestId: ID, reference: "Pay record April" }))).error).toMatch(/Choose the recorded change/);
    expect((await markPersonalCorrectionApplied({ error: null }, fd({ requestId: ID, change: "Pay record April" }))).error).toMatch(/Choose the recorded change/);
    expect((await markPersonalCorrectionApplied({ error: null }, fd({ requestId: ID, change: `typed_note:${CHANGE}` }))).error).toMatch(/Choose the recorded change/);
    expect(rpc).not.toHaveBeenCalled();
    expect((await markPersonalCorrectionApplied({ error: null }, fd({ requestId: ID, change: `pay_change:${CHANGE}` }))).saved).toMatch(/Linked to the recorded change/);
    expect(rpc).toHaveBeenLastCalledWith("mark_personal_correction_applied", { p_request_id: ID, p_change_kind: "pay_change", p_change_id: CHANGE });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "You are not allowed to mark this request as corrected." } });
    expect((await markPersonalCorrectionApplied({ error: null }, fd({ requestId: ID, change: `pay_change:${CHANGE}` }))).error).toMatch(/not allowed to mark/);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "That change is already linked to another request. Each recorded change closes one request. Nothing was marked." } });
    expect((await markPersonalCorrectionApplied({ error: null }, fd({ requestId: ID, change: `pay_change:${CHANGE}` }))).error).toMatch(/already linked to another request/);
    expect((await withdrawPersonalCorrection({ error: null }, fd({ requestId: "nope" }))).error).toMatch(/which request to withdraw/);
    expect((await withdrawPersonalCorrection({ error: null }, fd({ requestId: ID }))).saved).toBe("Withdrawn.");
    expect(rpc).toHaveBeenLastCalledWith("withdraw_personal_correction", { p_request_id: ID });
  });
});
