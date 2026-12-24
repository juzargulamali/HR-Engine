import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const rpc = vi.fn();
// HR Batch 1: the review also reads the manager's confirmation for the day (leave_day_work_confirmations), so the stand-in client answers that read too.
let confirmationRead: { data: unknown; error: { message: string } | null } = { data: null, error: null };
const from = vi.fn(() => {
  const b = { select: () => b, eq: () => b, maybeSingle: async () => confirmationRead };
  return b;
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc, from }) }));
let signedIn = true;
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => (signedIn ? { userId: "u1", grants: [] } : null) }));

import { confirmLeaveDayWork, decideLeaveDayReview, getLeaveDayReview } from "./leaveDayReview";

const REQ = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { rpc.mockReset(); from.mockClear(); revalidatePath.mockReset(); signedIn = true; confirmationRead = { data: null, error: null }; });

describe("getLeaveDayReview", () => {
  it("reads through the user's session with the request and date", async () => {
    rpc.mockResolvedValue({ data: { request_id: REQ }, error: null });
    const r = await getLeaveDayReview({ requestId: REQ, localDate: "2027-01-12" });
    expect(rpc).toHaveBeenCalledWith("hr_get_leave_day_review", { p_request_id: REQ, p_local_date: "2027-01-12" });
    expect(r.error).toBeNull();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it("shows the exact message for a known refusal and 'could not load' for anything else", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "Only HR Admin may review work during approved leave." } });
    expect((await getLeaveDayReview({ requestId: REQ, localDate: "2027-01-12" })).error).toBe("Only HR Admin may review work during approved leave.");
    rpc.mockResolvedValueOnce({ data: null, error: { message: "connection reset" } });
    expect((await getLeaveDayReview({ requestId: REQ, localDate: "2027-01-12" })).error).toMatch(/^Could not load/);
  });
  it("refuses bad input and signed-out callers without calling the database", async () => {
    expect((await getLeaveDayReview({ requestId: "nope", localDate: "2027-01-12" })).error).toBe("Invalid input.");
    signedIn = false;
    expect((await getLeaveDayReview({ requestId: REQ, localDate: "2027-01-12" })).error).toBe("Not signed in.");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("decideLeaveDayReview", () => {
  const ok = { review_id: "r1", local_date: "2027-01-12", decision: "restore_one", restored_days: 1, reason: "Why", decided_at: "2027-01-13T00:00:00Z", replayed: false };
  it("sends one decision with a trimmed reason and revalidates", async () => {
    rpc.mockResolvedValue({ data: ok, error: null });
    const r = await decideLeaveDayReview({ requestId: REQ, localDate: "2027-01-12", decision: "restore_one", reason: "  Why  ", evidenceToken: "tok" });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("hr_decide_leave_day_review", { p_request_id: REQ, p_local_date: "2027-01-12", p_decision: "restore_one", p_reason: "Why", p_evidence_token: "tok" });
    expect(r.result).toEqual(ok);
    expect(revalidatePath).toHaveBeenCalledWith("/attendance");
  });
  it("passes a replayed result through", async () => {
    rpc.mockResolvedValue({ data: { ...ok, replayed: true }, error: null });
    expect((await decideLeaveDayReview({ requestId: REQ, localDate: "2027-01-12", decision: "restore_one", reason: "Why", evidenceToken: "tok" })).result?.replayed).toBe(true);
  });
  it("requires a reason and a valid decision before calling the database", async () => {
    expect((await decideLeaveDayReview({ requestId: REQ, localDate: "2027-01-12", decision: "keep", reason: "   ", evidenceToken: "tok" })).error).toBe("A reason is required for this decision.");
    expect((await decideLeaveDayReview({ requestId: REQ, localDate: "2027-01-12", decision: "refund" as never, reason: "x", evidenceToken: "tok" })).error).toBeTruthy();
    expect((await decideLeaveDayReview({ requestId: REQ, localDate: "2027-01-12", decision: "keep", reason: "x".repeat(501), evidenceToken: "tok" })).error).toBe("The reason must be 500 characters or fewer.");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("shows known database refusals exactly and hides unknown ones", async () => {
    for (const m of ["This day can only be reviewed, not changed: mixed_funding", "This day has already been reviewed (decision: keep). A decision cannot be changed.", "Not enough charge is left on this day to restore that much."]) {
      rpc.mockResolvedValueOnce({ data: null, error: { message: m } });
      expect((await decideLeaveDayReview({ requestId: REQ, localDate: "2027-01-12", decision: "keep", reason: "x", evidenceToken: "tok" })).error).toBe(m);
    }
    rpc.mockResolvedValueOnce({ data: null, error: { message: "deadlock detected" } });
    const r = await decideLeaveDayReview({ requestId: REQ, localDate: "2027-01-12", decision: "keep", reason: "x", evidenceToken: "tok" });
    expect(r.error).toMatch(/^Could not save/);
    expect(r.error).not.toMatch(/deadlock/);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("requires the evidence token and maps its two database refusals", async () => {
    expect((await decideLeaveDayReview({ requestId: REQ, localDate: "2027-01-12", decision: "keep", reason: "x", evidenceToken: "" })).error).toBe("Reload this day before deciding.");
    for (const m of ["The evidence for this day has changed since you opened it. Reload it and review again.", "Reload this day before deciding: the evidence reference is missing."]) {
      rpc.mockResolvedValueOnce({ data: null, error: { message: m } });
      expect((await decideLeaveDayReview({ requestId: REQ, localDate: "2027-01-12", decision: "keep", reason: "x", evidenceToken: "tok" })).error).toBe(m);
    }
  });
});

describe("the manager's confirmation of work on a leave day (HR Batch 1, Q20)", () => {
  it("HR's review carries the confirmation when there is one, null when there is none, and says so when it could not be read", async () => {
    rpc.mockResolvedValue({ data: { request_id: REQ }, error: null });
    expect(await getLeaveDayReview({ requestId: REQ, localDate: "2027-01-12" })).toMatchObject({ error: null, confirmation: null, confirmationFailed: false });
    expect(from).toHaveBeenCalledWith("leave_day_work_confirmations");
    confirmationRead = { data: { confirmed_days: "0.5", note: "Fictional note", confirmed_at: "2027-01-13T08:00:00Z" }, error: null };
    expect((await getLeaveDayReview({ requestId: REQ, localDate: "2027-01-12" })).confirmation).toEqual({ confirmed_days: 0.5, note: "Fictional note", confirmed_at: "2027-01-13T08:00:00Z" });
    confirmationRead = { data: null, error: { message: "connection reset" } };
    expect(await getLeaveDayReview({ requestId: REQ, localDate: "2027-01-12" })).toMatchObject({ error: null, confirmation: null, confirmationFailed: true });
  });
  it("the manager's confirmation is sent once with a trimmed note; only none, half a day or the whole day is accepted", async () => {
    rpc.mockResolvedValue({ data: { confirmed_days: 0.5, replayed: false }, error: null });
    expect(await confirmLeaveDayWork({ requestId: REQ, localDate: "2027-01-12", confirmedDays: 0.5, note: "  Fictional: morning handover  " })).toEqual({ error: null, confirmedDays: 0.5 });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("manager_confirm_leave_day_work", { p_request_id: REQ, p_local_date: "2027-01-12", p_confirmed_days: 0.5, p_note: "Fictional: morning handover" });
    expect(revalidatePath).toHaveBeenCalledWith("/approvals");
    rpc.mockClear();
    expect((await confirmLeaveDayWork({ requestId: REQ, localDate: "2027-01-12", confirmedDays: 0.25 as never, note: "x" })).error).not.toBeNull();
    expect((await confirmLeaveDayWork({ requestId: REQ, localDate: "2027-01-12", confirmedDays: 1, note: "   " })).error).toBe("Say what you are confirming.");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a refusal from the database is shown as written; any other failure is generic and nothing is reported as saved", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "Only the employee's manager may confirm work on a leave day." } });
    expect(await confirmLeaveDayWork({ requestId: REQ, localDate: "2027-01-12", confirmedDays: 1, note: "x" })).toEqual({ error: "Only the employee's manager may confirm work on a leave day.", confirmedDays: null });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "connection reset" } });
    expect((await confirmLeaveDayWork({ requestId: REQ, localDate: "2027-01-12", confirmedDays: 1, note: "x" })).error).toMatch(/^Could not save the confirmation/);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
