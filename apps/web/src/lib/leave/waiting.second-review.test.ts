import { describe, expect, it } from "vitest";
import { leaveWaitingLines, parseLeaveSecondReviewsToDecide, parseLeaveWaitingState } from "./waiting";

// HR Batch 1 remaining corrections (Q11, Q12): the second reviews of a waiting leave request, as the screens read and word them.
// The database side is proved in packages/rls-tests/test/hr_leave_second_review.rls.test.ts. Fictional data only.
const base = { request_id: "r1", status: "submitted", waiting: true, step: null, advance: null, recovery_exception: null };
const review = (kind: string, status: string, role = "hr_admin", label = "the leave starts inside the probation period") => ({ kind, label, reviewer_role: role, status });

describe("the waiting state carries the second reviews", () => {
  it("an older installation that does not report them reads as none; a malformed list is a failed read, never 'none'", () => {
    expect(parseLeaveWaitingState(base)!.reviews).toEqual([]);
    expect(parseLeaveWaitingState({ ...base, reviews: [] })!.reviews).toEqual([]);
    expect(parseLeaveWaitingState({ ...base, reviews: "x" })).toBeNull();
    expect(parseLeaveWaitingState({ ...base, reviews: [{ kind: "something_else", label: "x", reviewer_role: "hr_admin", status: "requested" }] })).toBeNull();
    expect(parseLeaveWaitingState({ ...base, reviews: [review("probation", "maybe")] })).toBeNull();
  });

  it("tells the requester and the reviewer that the reviewer alone is not enough, and who else is needed", () => {
    const s = parseLeaveWaitingState({ ...base, reviews: [review("probation", "requested"), review("closed_period", "requested", "finance", "the leave falls in a month whose payroll has already been submitted")] })!;
    expect(leaveWaitingLines(s, "requester").map((l) => l.text)).toEqual([
      "Next: HR must agree before your reviewer can approve this (the leave starts inside the probation period). There is nothing you need to do.",
      "Next: Finance must agree before your reviewer can approve this (the leave falls in a month whose payroll has already been submitted). There is nothing you need to do.",
    ]);
    expect(leaveWaitingLines(s, "reviewer").map((l) => l.text)).toEqual([
      "Next: HR must agree before you can approve this (the leave starts inside the probation period). You can still reject it.",
      "Next: Finance must agree before you can approve this (the leave falls in a month whose payroll has already been submitted). You can still reject it.",
    ]);
  });

  it("a declined review is not worded as a rejection, and gives no note to anyone here", () => {
    const s = parseLeaveWaitingState({ ...base, reviews: [{ ...review("older_than_seven_days", "declined", "hr_admin", "the leave started more than seven days before it was requested"), decision_note: "PRIVATE" }] })!;
    const all = [...leaveWaitingLines(s, "requester"), ...leaveWaitingLines(s, "reviewer")];
    expect(all.map((l) => l.tone)).toEqual(["warning", "warning"]);
    expect(all[0]!.text).toMatch(/HR did not agree .* cannot be approved as it is\. HR can tell you why; you can cancel it\./);
    expect(all[1]!.text).toMatch(/Reject it, or ask the person to cancel it\./);
    expect(JSON.stringify([s, all])).not.toContain("PRIVATE");
  });

  it("a half-day in Poland says plainly that nothing is charged and why, whether waiting or declined", () => {
    for (const status of ["requested", "declined"]) {
      const s = parseLeaveWaitingState({ ...base, reviews: [review("pl_part_day", status, "hr_admin", "a half-day in Poland, where leave is counted by scheduled hours")] })!;
      expect(leaveWaitingLines(s, "requester")[0]!.text).toMatch(/cannot be approved yet\. In Poland leave is counted by scheduled hours.*Nothing is taken from your balance.*send whole days instead/);
      expect(leaveWaitingLines(s, "reviewer")[0]!.text).toMatch(/cannot be approved or charged/);
    }
  });

  it("an agreed review is said to the reviewer only", () => {
    const s = parseLeaveWaitingState({ ...base, reviews: [review("probation", "agreed")] })!;
    expect(leaveWaitingLines(s, "requester")).toEqual([]);
    expect(leaveWaitingLines(s, "reviewer").map((l) => l.text)).toEqual(["HR agreed (the leave starts inside the probation period)."]);
  });
});

describe("the work list of HR Admin and Finance", () => {
  const item = { request_id: "r1", kind: "older_than_seven_days", label: "the leave started more than seven days before it was requested", reviewer_role: "hr_admin", basis: { days_back: 8, sent_on: "2026-12-01" }, can_agree: true,
    employee_name: "Fictional Person", leave_type_code: "sick", start_date: "2026-11-23", end_date: "2026-11-23", total_days: 1, requested_at: "2026-12-01T08:00:00Z" };

  it("reads each row with its recorded facts in words", () => {
    expect(parseLeaveSecondReviewsToDecide([item])).toEqual([expect.objectContaining({ requestId: "r1", kind: "older_than_seven_days", canAgree: true, basis: "Sent 8 days after its first day.", status: "requested" })]);
    expect(parseLeaveSecondReviewsToDecide([{ ...item, kind: "probation", basis: { probation_end_date: "2027-02-01" } }])![0]!.basis).toBe("Probation ends on 2027-02-01.");
    expect(parseLeaveSecondReviewsToDecide([{ ...item, kind: "closed_period", reviewer_role: "finance", basis: { months: ["2026-11"] } }])![0]!.basis).toBe("Month: 2026-11.");
    // CHANGED (payroll and late leave, Q12): the key, the months with where their payroll stands, and the months already agreed.
    const closed = parseLeaveSecondReviewsToDecide([{ ...item, kind: "closed_period", reviewer_role: "finance",
      basis: { months: ["2031-03", "2031-04"], states: { "2031-03": "sent", "2031-04": "approved_unsent" }, runs: { "2031-03": "x", "2031-04": "y" }, key: "0123456789abcdef0123456789abcdef", agreed_months: ["2031-02"] } }])![0]!;
    expect(closed).toMatchObject({ basisKey: "0123456789abcdef0123456789abcdef", months: [{ month: "2031-03", state: "sent" }, { month: "2031-04", state: "approved_unsent" }], agreedMonths: ["2031-02"],
      basis: "Months to review: 2031-03 (payroll already sent), 2031-04 (payroll approved, not yet sent)." });
    expect(parseLeaveSecondReviewsToDecide([item])![0]).toMatchObject({ basisKey: null, months: [], agreedMonths: [] }); // no key sent: the form will not offer a decision
    // a month whose payroll state is not one this page knows is not shown as something else
    expect(parseLeaveSecondReviewsToDecide([{ ...item, kind: "closed_period", reviewer_role: "finance", basis: { months: ["2031-03"], states: { "2031-03": "paid" }, key: "0123456789abcdef0123456789abcdef" } }])![0]).toMatchObject({ months: [], basis: "Month: 2031-03." });
    expect(parseLeaveSecondReviewsToDecide([{ ...item, kind: "pl_part_day", can_agree: false, basis: { validated_hours: false } }])![0]).toMatchObject({ canAgree: false, basis: null });
  });

  it("an empty list is nothing to do; anything unreadable is a failed read", () => {
    expect(parseLeaveSecondReviewsToDecide([])).toEqual([]);
    for (const bad of [null, {}, "x", [{ ...item, can_agree: "yes" }], [{ ...item, employee_name: "" }], [{ ...item, kind: "other" }]]) expect(parseLeaveSecondReviewsToDecide(bad)).toBeNull();
  });
});

describe("one next actor", () => {
  const state = parseLeaveWaitingState({
    request_id: "r-1", waiting: true,
    step: { approval_id: "a-1", state: "with_reviewer", owner: "reviewer", reviewer_name: "Fictional Manager", role: "Manager" },
    reviews: [{ kind: "closed_period", label: "payroll already submitted", reviewer_role: "finance", status: "requested" }],
  })!;

  it("an outstanding second review is the only thing the requester is told to wait for", () => {
    expect(leaveWaitingLines(state, "requester").map((l) => l.text)).toEqual([
      "Next: Finance must agree before Fictional Manager can approve this (payroll already submitted). There is nothing you need to do.",
    ]);
  });
});
