import { describe, expect, it } from "vitest";
import { leaveWaitingLines, parseExecutiveLeaveRoute, parseHrWaitingLeaveRequests, parseLeaveWaitingState, parseLeaveWaitingStates } from "./waiting";
import { parseRecoveryLimitCheck } from "./recoveryLimit";

// HR Batch 1 correction (Q13, Q01, Recovery limit). Pure parsing and wording; fictional data.
const base = { request_id: "r1", status: "pending_approval", waiting: true, step: null, advance: null, recovery_exception: null };

describe("where a waiting leave request stands", () => {
  it("an answer that is not the expected shape is null (the screen says it could not load), never 'nothing waiting'", () => {
    expect(parseLeaveWaitingState([])).toBeNull();
    expect(parseLeaveWaitingState({ ...base, waiting: "yes" })).toBeNull();
    expect(parseLeaveWaitingState({ ...base, step: { approval_id: "a1", state: "something_else" } })).toBeNull();
    expect(parseLeaveWaitingState({ ...base, advance: { days: "many", status: "requested" } })).toBeNull();
    expect(parseLeaveWaitingStates({})).toBeNull();
    expect(parseLeaveWaitingStates([base, { nonsense: true }])).toBeNull();
    expect(parseHrWaitingLeaveRequests([{ ...base }])).toBeNull(); // the request's own details are missing
    expect(parseLeaveWaitingStates([])?.size).toBe(0);
  });

  it("an ordinary request waiting with its reviewer adds no line", () => {
    const s = parseLeaveWaitingState({ ...base, step: { approval_id: "a1", state: "with_reviewer", reviewer_name: "Fictional Manager", reason: null } })!;
    expect(leaveWaitingLines(s, "requester")).toEqual([]);
    expect(leaveWaitingLines(s, "reviewer")).toEqual([]);
  });

  it("a step nobody can decide says it waits for reassignment, that HR can arrange it, why, and that the request is kept", () => {
    const s = parseLeaveWaitingState({ ...base, step: { approval_id: "a1", state: "needs_reassignment", reviewer_name: null, reason: "The assigned reviewer has left the company." } })!;
    expect(leaveWaitingLines(s, "requester")).toEqual([{ text: "Waiting for reassignment: HR can arrange it. The assigned reviewer has left the company. Your request is kept.", tone: "warning" }]);
  });

  it("an advance waiting for HR is said to the requester and to the reviewer; a declined advance says the request cannot be approved; a decided request says nothing", () => {
    const requested = parseLeaveWaitingState({ ...base, advance: { days: 1, status: "requested", decision_note: null } })!;
    expect(leaveWaitingLines(requested, "requester")[0]!.text).toBe("Waiting for HR to agree to the advance (1 day of advance Annual Leave). Your manager also decides the request.");
    expect(leaveWaitingLines(requested, "reviewer")[0]!.text).toMatch(/It cannot be approved until an HR Admin has agreed\.$/);
    const declined = parseLeaveWaitingState({ ...base, advance: { days: 2, status: "declined", decision_note: "Fictional reason" } })!;
    expect(leaveWaitingLines(declined, "reviewer")[0]).toEqual({ text: "HR did not agree to the advance: Fictional reason This request cannot be approved. Reject it, or ask the person to cancel and shorten it.", tone: "warning" });
    expect(leaveWaitingLines({ ...requested, waiting: false }, "requester")).toEqual([]);
  });

  it("numbers sent as text are read as numbers, and the HR list carries the people who can be named", () => {
    const rows = parseHrWaitingLeaveRequests([{ ...base, step: { approval_id: "a1", state: "needs_reassignment", reviewer_name: null, reason: "Nobody is assigned to this step." },
      recovery_exception: { status: "requested", reason: "Fictional", recovery_days: "5.00", usual_limit: "3.00", decision_note: null },
      employee_name: "Fictional Employee", leave_type_code: "recovery", start_date: "2026-12-01", end_date: "2026-12-05", total_days: "5.00", reviewer_candidates: [{ employee_id: "e9", name: "Fictional Chief" }] }])!;
    expect(rows[0]!.totalDays).toBe(5);
    expect(rows[0]!.recoveryException).toMatchObject({ recoveryDays: 5, usualLimit: 3 });
    expect(rows[0]!.reviewerCandidates).toEqual([{ employeeId: "e9", name: "Fictional Chief" }]);
  });

  it("an executive's route: null is the ordinary route, an unknown answer is a failed read", () => {
    expect(parseExecutiveLeaveRoute(null)).toBeNull();
    expect(parseExecutiveLeaveRoute([])).toBeUndefined();
    expect(parseExecutiveLeaveRoute({ kind: "other" })).toBeUndefined();
    expect(parseExecutiveLeaveRoute({ kind: "person", name: "Fictional Chief" })).toEqual({ kind: "person", name: "Fictional Chief" });
  });
});

describe("the Recovery Leave limit before a request is sent", () => {
  const check = { break_start: "2026-12-01", break_end: "2026-12-05", joined_to_annual: false, usual_limit: 3, recovery_days: 5, this_request_recovery_days: 5, over_limit: true, exception_needed: true };
  it("over the limit: the days in the break and the usual limit are said, in the database's figures", () => {
    expect(parseRecoveryLimitCheck(check)?.message).toBe("This break would include 5 days of Recovery Leave on its own. The usual limit is 3 days.");
    expect(parseRecoveryLimitCheck({ ...check, joined_to_annual: true, usual_limit: 10, recovery_days: 11 })?.message).toBe("This break would include 11 days of Recovery Leave joined to Annual Leave. The usual limit is 10 days.");
  });
  it("within the limit, or already covered by an approved exception, says nothing; an unreadable answer is a failed check, never 'within the limit'", () => {
    expect(parseRecoveryLimitCheck({ ...check, over_limit: false, exception_needed: false })).toBeNull();
    expect(parseRecoveryLimitCheck({ ...check, exception_needed: false })).toBeNull();
    expect(parseRecoveryLimitCheck(null)).toBeUndefined();
    expect(parseRecoveryLimitCheck({ over_limit: "yes" })).toBeUndefined();
    expect(parseRecoveryLimitCheck({ over_limit: true, exception_needed: true })).toBeUndefined();
  });
});

// HR Batch 1 round 2 (Q13): the current owner and the next action of a waiting request, in the words the database gives.
describe("who holds a waiting leave request now, and what happens next", () => {
  const step = (o: Record<string, unknown>) => parseLeaveWaitingState({ ...base, step: { approval_id: "a1", state: "with_reviewer", reviewer_name: "Fictional Manager", reason: null, ...o } })!;

  it("with a reviewer: the requester is told who has it; the reviewer needs no line about themselves", () => {
    const s = step({ owner: "reviewer", reviewer_rule: "line_or_executive", can_be_named: false, next_action: "Fictional Manager decides this request." });
    expect(s.step).toMatchObject({ owner: "reviewer", reviewerRule: "line_or_executive", canBeNamed: false, nextAction: "Fictional Manager decides this request." });
    expect(leaveWaitingLines(s, "requester")).toEqual([{ text: "Now with Fictional Manager, who decides it.", tone: "info" }]);
    expect(leaveWaitingLines(s, "reviewer")).toEqual([]);
  });

  it("kept for HR: says it is with HR, why (once), and what happens next", () => {
    const s = step({ state: "needs_reassignment", reviewer_name: null, owner: "hr", reviewer_rule: "line_or_executive", can_be_named: true,
      reason: "This person's manager cannot decide it: the manager has no active account. An HR Admin of the company can name a reviewer.",
      next_action: "An HR Admin of the company names a reviewer. The request is kept." });
    expect(leaveWaitingLines(s, "requester")).toEqual([{ text: "Your request is with HR now, not with a reviewer. This person's manager cannot decide it: the manager has no active account. An HR Admin of the company names a reviewer. The request is kept.", tone: "warning" }]);
    expect(leaveWaitingLines(s, "reviewer")[0]!.text).toMatch(/^This request is with HR now, not with a reviewer\./);
  });

  it("an executive's own leave with no CEO or CTO for all companies: kept with HR, and it says no one else can decide it", () => {
    const s = step({ state: "needs_reassignment", reviewer_name: null, owner: "hr", reviewer_rule: "global_executive", can_be_named: false, reason: null,
      next_action: "Nobody can decide it yet: an executive's own leave needs a different, active CEO or CTO for all companies, and there is none. The request is kept with HR until one is available." });
    expect(s.step).toMatchObject({ reviewerRule: "global_executive", canBeNamed: false });
    expect(leaveWaitingLines(s, "requester")[0]!.text).toBe("Your request is with HR now, not with a reviewer. Nobody can decide it yet: an executive's own leave needs a different, active CEO or CTO for all companies, and there is none. The request is kept with HR until one is available.");
  });

  it("values the database did not send, or sent in an unknown form, are null and never guessed", () => {
    expect(step({ owner: "someone", reviewer_rule: 7, can_be_named: "yes" }).step).toMatchObject({ owner: null, reviewerRule: null, canBeNamed: null, nextAction: null });
  });
});
