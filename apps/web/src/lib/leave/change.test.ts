import { describe, expect, it } from "vitest";
import { leaveChangeAsk, leaveChangeEffect, leaveChangeOutcome, leaveChangeWaitingLine, leaveChargeLine, mapLeaveChangeError, parseLeaveChange, parseLeaveChangeStates, parseLeaveChangesToActOn } from "./change";

const change = (over: Record<string, unknown> = {}) => ({
  id: "c1", leave_request_id: "r1", employee_id: "e1", kind: "cancel", status: "waiting_manager", reason: null,
  original_start_date: "2099-03-02", original_end_date: "2099-03-04", original_half_day_start: false, original_half_day_end: false, original_days: 3,
  charged_before: 2.5, new_start_date: null, new_end_date: null, new_half_day_start: null, new_half_day_end: null, new_days: null, unused_days: null,
  days_to_return: 2.5, charge_after: 0, days_returned: null, remaining_charge: null,
  approval_id: "a1", approver_id: "u9", approver_name: "Fictional Manager", needs_manager: false,
  requested_at: "2099-01-01T00:00:00Z", manager_decided_at: null, manager_note: null, manager_name: null, closed_at: null, ...over,
});
const state = (over: Record<string, unknown> = {}) => ({
  request_id: "r1", employee_id: "e1", status: "approved", leave_type_code: "annual", start_date: "2099-03-02", end_date: "2099-03-04", total_days: 3,
  local_today: "2098-12-01", started: false, original_days: 3, charged_days: 3, returned_days: 0.5, remaining_charge: 2.5,
  returns: [{ date: "2098-11-30", days: 0.5, source: "leave_day_review" }],
  can_withdraw_now: false, can_ask_cancel: false, can_ask_change: false, can_ask_return: false, open_change: change(), history: [], ...over,
});

describe("leave change reads", () => {
  it("reads a state with its waiting change and its figures", () => {
    const m = parseLeaveChangeStates([state()]);
    const s = m?.get("r1");
    expect(s).toMatchObject({ originalDays: 3, returnedDays: 0.5, remainingCharge: 2.5, started: false });
    expect(s?.openChange).toMatchObject({ kind: "cancel", daysToReturn: 2.5, chargeAfter: 0, approverName: "Fictional Manager" });
    expect(leaveChargeLine(s!)).toBe("Booked 3 days · 0.5 days returned · 2.5 days still charged");
  });

  it("a read it cannot understand is null, never an empty list", () => {
    expect(parseLeaveChangeStates(null)).toBeNull();
    expect(parseLeaveChangeStates({})).toBeNull();
    expect(parseLeaveChangeStates([state({ remaining_charge: null })])).toBeNull();
    expect(parseLeaveChangeStates([state({ can_ask_cancel: "yes" })])).toBeNull();
    expect(parseLeaveChangeStates([state({ open_change: { id: "x" } })])).toBeNull();
    expect(parseLeaveChange(change({ kind: "delete" }))).toBeNull();
    expect(parseLeaveChangesToActOn({ to_decide: [] })).toBeNull();
    expect(parseLeaveChangesToActOn({ to_decide: [], for_hr: [{ change: change(), state: state(), employee_name: "Fictional Person", leave_type_code: "annual", needs: "something_else" }] })).toBeNull();
    expect(parseLeaveChangeStates([])?.size).toBe(0);
  });

  it("reads the Approvals lists", () => {
    const row = { change: change(), state: state(), employee_name: "Fictional Person", leave_type_code: "annual" };
    const out = parseLeaveChangesToActOn({ to_decide: [row], for_hr: [{ ...row, needs: "no_manager" }] });
    expect(out?.toDecide).toHaveLength(1);
    expect(out?.forHr[0]?.needs).toBe("no_manager");
  });
});

describe("leave change wording", () => {
  it("says what was asked and what approving it returns", () => {
    const cancel = parseLeaveChange(change())!;
    expect(leaveChangeAsk(cancel)).toBe("Cancel this leave (2099-03-02 to 2099-03-04).");
    expect(leaveChangeEffect(cancel)).toBe("If approved, 2.5 days come back once and 0 days stay charged.");
    const amend = parseLeaveChange(change({ kind: "amend", new_start_date: "2099-04-06", new_end_date: "2099-04-07", new_days: 2, days_to_return: 0.5, charge_after: 2 }))!;
    expect(leaveChangeAsk(amend)).toBe("Change the dates from 2099-03-02 to 2099-03-04 to 2099-04-06 to 2099-04-07 (2 days).");
    expect(leaveChangeEffect(amend)).toBe("If approved, 0.5 days come back once and 2 days stay charged.");
    const same = parseLeaveChange(change({ kind: "amend", new_start_date: "2099-04-06", new_end_date: "2099-04-08", new_days: 2.5, days_to_return: 0, charge_after: 2.5 }))!;
    expect(leaveChangeEffect(same)).toBe("If approved, no days are returned: 2.5 days stay charged.");
    const unused = parseLeaveChange(change({ kind: "return_unused", unused_days: 1, days_to_return: 1, charge_after: 1.5 }))!;
    expect(leaveChangeAsk(unused)).toBe("Return 1 unused day of this leave.");
    expect(leaveChangeEffect(unused)).toMatch(/Nothing is returned until HR has checked it\.$/);
  });

  it("says where a waiting change stands, and never that it is done", () => {
    expect(leaveChangeWaitingLine(parseLeaveChange(change())!, "requester")).toEqual({ text: "Waiting for Fictional Manager to decide. Your leave stays booked and charged as it is until then.", tone: "info" });
    expect(leaveChangeWaitingLine(parseLeaveChange(change({ approval_id: null, approver_name: null, needs_manager: true }))!, "requester")?.tone).toBe("warning");
    const hr = leaveChangeWaitingLine(parseLeaveChange(change({ kind: "return_unused", status: "waiting_hr", unused_days: 1, days_to_return: 1, charge_after: 1.5, manager_name: "Fictional Manager" }))!, "other");
    expect(hr?.text).toMatch(/Fictional Manager confirmed 1 day as not taken\. HR is checking it.*Nothing has been returned yet\./);
  });

  it("says how a closed change ended", () => {
    expect(leaveChangeOutcome(parseLeaveChange(change({ status: "applied", days_returned: 2.5, remaining_charge: 0, manager_name: "Fictional Manager" }))!)).toBe("Cancellation approved by Fictional Manager: 2.5 days returned, 0 days still charged.");
    expect(leaveChangeOutcome(parseLeaveChange(change({ status: "rejected", manager_name: "Fictional Manager", manager_note: "Needed on site" }))!)).toBe("Cancellation not approved by Fictional Manager: Needed on site The leave was kept exactly as it was.");
    expect(leaveChangeOutcome(parseLeaveChange(change({ kind: "amend", status: "withdrawn" }))!)).toBe("Change of dates withdrawn before it was decided. The leave was kept exactly as it was.");
  });

  it("shows the database's own refusals and never a raw error", () => {
    expect(mapLeaveChangeError({ code: "23514", message: "The new dates must start after today (2099-01-01). Nothing was sent." }, "fallback")).toBe("The new dates must start after today (2099-01-01). Nothing was sent.");
    expect(mapLeaveChangeError({ code: "42501", message: "permission denied for function request_leave_change" }, "fallback")).toBe("fallback");
    expect(mapLeaveChangeError({ code: "23505", message: "duplicate key value violates unique constraint \"x\"" }, "fallback")).toBe("fallback");
    expect(mapLeaveChangeError({ code: "40P01", message: "deadlock detected" }, "fallback")).toMatch(/Someone else changed this at the same moment/);
    expect(mapLeaveChangeError({ message: "fetch failed" }, "fallback")).toBe("fallback");
    expect(mapLeaveChangeError(null, "fallback")).toBe("fallback");
  });
});
