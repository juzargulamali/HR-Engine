import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
let signedIn = true;
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => (signedIn ? { userId: "u1", grants: [] } : null) }));

import { decideLeaveDayReview, getLeaveDayReview } from "./leaveDayReview";

const REQ = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { rpc.mockReset(); revalidatePath.mockReset(); signedIn = true; });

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
