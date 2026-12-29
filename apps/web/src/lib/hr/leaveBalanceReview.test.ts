import { describe, expect, it } from "vitest";
import type { KindPreview } from "./leaveBalances";
import { describeReview, mapReviewError, parseReview, parseReviews, readBalanceChangeReviews, reviewNeed, reviewNextStep, reviewRefusal, typedChange, type BalanceChangeReview } from "./leaveBalanceReview";

// HR Batch 1 (Q27, Session A F3, LEAVE-13): the second-reviewer step on the Leave card. Pure functions over what hr_leave_balance_change_reviews returns. Fictional data only.

const raw = (o: Record<string, unknown> = {}) => ({
  id: "rv-1", employee_id: "e-1", source: "confirmation", leave_kind: "annual", leave_type_code: "annual", effective_date: "2027-01-10", mode: "imported_balance",
  current_figure: 18, proposed_figure: 20, difference: 2, request: null, leave_request_id: null, reason: "Fictional reason", reference: "Fictional leave card 12", status: "waiting",
  prepared_by: "u-1", prepared_at: "2027-01-10T08:00:00Z", prepared_by_name: "Fictional Preparer", decided_by: null, decided_at: null, decided_by_name: null, decision_note: null,
  viewer_is_preparer: false, viewer_is_employee: false, advance_outstanding: null, ...o,
});
const review = (o: Record<string, unknown> = {}) => parseReview(raw(o)) as BalanceChangeReview;
const kind = (o: Partial<KindPreview> = {}): KindPreview => ({
  kind: "annual", title: "Annual Leave", current: 18, hrFigure: 20, difference: 2, effectiveDate: "2027-01-10", resultingBalance: 18, alreadyDeducted: 2, grantDue: null,
  entitlementCovered: 60, basisMissingReason: null, mode: "imported_balance", notes: [], automationNext: "", ...o,
});
const pv = (annual: KindPreview | null, recovery: KindPreview | null = null) => ({ annual, recovery, confirmedThrough: "2027-01-10" });

describe("reading the reviews: a failed or unreadable answer is an error, never an empty list", () => {
  it("reads waiting and recent rows", () => {
    const r = parseReviews({ waiting: [raw()], recent: [raw({ id: "rv-0", status: "rejected", decision_note: "Fictional: wrong card" })], other_reviewer_exists: true })!;
    expect(r.waiting[0]).toMatchObject({ id: "rv-1", proposedFigure: 20, difference: 2, preparedByName: "Fictional Preparer", viewerIsPreparer: false });
    expect(r.recent[0]!.decisionNote).toBe("Fictional: wrong card");
    expect(r.otherReviewerExists).toBe(true);
  });
  it.each([null, {}, { waiting: [], recent: [] }, { waiting: [{ id: "x" }], recent: [], other_reviewer_exists: true }, { waiting: [raw({ status: "odd" })], recent: [], other_reviewer_exists: false }])("rejects %j", (d) => {
    expect(parseReviews(d)).toBeNull();
  });
  it("the read says it could not load when the call fails, throws or answers something else", async () => {
    const failed = { reviews: null, error: "Could not load the balance changes waiting for review." };
    expect(await readBalanceChangeReviews({ rpc: async () => ({ data: null, error: { message: "boom" } }) }, "e-1")).toEqual(failed);
    expect(await readBalanceChangeReviews({ rpc: async () => { throw new Error("network"); } }, "e-1")).toEqual(failed);
    expect(await readBalanceChangeReviews({ rpc: async () => ({ data: { waiting: "none" }, error: null }) }, "e-1")).toEqual(failed);
    const ok = await readBalanceChangeReviews({ rpc: async () => ({ data: { waiting: [], recent: [], other_reviewer_exists: false }, error: null }) }, "e-1");
    expect(ok).toEqual({ reviews: { waiting: [], recent: [], otherReviewerExists: false, secondReviewerRequired: true }, error: null });
  });
});

describe("which step the preview offers", () => {
  it("a figure that matches the ledger needs no second reviewer", () => {
    expect(reviewNeed(pv(kind({ hrFigure: 18, difference: 0 })), [])).toEqual({ kind: "none" });
    expect(typedChange(kind({ hrFigure: 18 }))).toBe(0);
    expect(typedChange(null)).toBe(0);
  });
  it("a fresh start whose only posting is the computed joining-date grant is not a typed change", () => {
    expect(reviewNeed(pv(kind({ current: 0, hrFigure: 0, difference: 2.5, grantDue: 2.5, mode: "fresh_start" })), [])).toEqual({ kind: "none" });
  });
  const loss = () => kind({ hrFigure: 16, difference: -2 });
  it("an increase with nothing waiting needs no second person (database update 114)", () => {
    expect(reviewNeed(pv(kind()), [])).toEqual({ kind: "none" });
  });
  it("a figure that takes days away, with nothing waiting, is sent for the employee's review", () => {
    const n = reviewNeed(pv(loss()), []);
    expect(n.kind).toBe("send");
    expect(n.kind === "send" && n.changed.map((p) => p.kind)).toEqual(["annual"]);
  });
  it("the same figures prepared by someone else: confirming approves them", () => {
    const n = reviewNeed(pv(kind()), [review()]);
    expect(n.kind).toBe("approve");
  });
  it("the preparer may confirm their own change once the database says they may post it", () => {
    expect(reviewNeed(pv(kind()), [review({ viewer_is_preparer: true, preparer_may_post: true })]).kind).toBe("approve");
  });
  it("the viewer's own prepared change cannot be confirmed by the viewer while it waits", () => {
    expect(reviewNeed(pv(kind()), [review({ viewer_is_preparer: true })]).kind).toBe("own");
  });
  it.each([
    ["another figure", { proposed_figure: 21, difference: 3 }],
    ["another date", { effective_date: "2027-01-09" }],
    ["another mode", { mode: "fresh_start" }],
    ["a balance that moved since it was prepared", { current_figure: 17, difference: 3 }],
  ])("someone else's waiting change with %s is not approved by this preview", (_label, o) => {
    expect(reviewNeed(pv(kind()), [review(o)]).kind).toBe("different");
  });
  it("only confirmation reviews of the same kind count; an adjustment waiting for review does not approve a confirmation", () => {
    expect(reviewNeed(pv(loss()), [review({ source: "adjustment" })]).kind).toBe("send");
    expect(reviewNeed(pv(loss()), [review({ leave_kind: "recovery", leave_type_code: "recovery" })]).kind).toBe("send");
  });
  it("when the owner has switched the second-reviewer rule off (forward recovery) the plain Confirm button is offered again", () => {
    expect(parseReviews({ waiting: [], recent: [], other_reviewer_exists: false, second_reviewer_required: false })!.secondReviewerRequired).toBe(false);
    expect(parseReviews({ waiting: [], recent: [], other_reviewer_exists: false })!.secondReviewerRequired).toBe(true);
    expect(reviewNeed(pv(kind()), [], false)).toEqual({ kind: "none" });
  });
  it("two kinds: one already prepared by someone else, the other new: the new one is sent first", () => {
    const rec = kind({ kind: "recovery", title: "Recovery Leave", current: 2, hrFigure: 1, difference: -1, mode: null });
    const n = reviewNeed(pv(kind(), rec), [review()]);
    expect(n.kind === "send" && n.changed.map((p) => p.kind)).toEqual(["recovery"]);
  });
});

describe("the words on the card", () => {
  it("says what would change, in days", () => {
    expect(describeReview(review())).toBe("Annual Leave balance confirmed at 20 days: 18 to 20 days (+2 days).");
    expect(describeReview(review({ source: "adjustment", current_figure: 5, proposed_figure: 4, difference: -1 }))).toBe("Annual Leave adjustment of −1 day: 5 to 4 days (−1 day).");
    expect(describeReview(review({ source: "leave_return", current_figure: 15, proposed_figure: 18, difference: 3 }))).toBe("Return 3 days of unused Annual Leave to the balance: 15 to 18 days (+3 days).");
  });
  it("a balance below zero is named as advance leave outstanding, not as a zero balance", () => {
    expect(describeReview(review({ current_figure: -4, proposed_figure: 0, difference: 4, advance_outstanding: 4 }))).toMatch(/The balance before this change is 4 days of advance leave outstanding, not a zero balance\.$/);
  });
  it("the next step depends on who is looking", () => {
    const loss = { current_figure: 18, proposed_figure: 16, difference: -2 };
    expect(reviewNextStep(review({ ...loss, viewer_is_preparer: true }), true)).toMatch(/^This takes days away, so it waits for the employee to confirm it\..*another HR Admin reviews it.*Nothing has been posted/);
    expect(reviewNextStep(review({ ...loss, viewer_is_preparer: true }), false)).toMatch(/you can refer it to a CEO or CTO/);
    expect(reviewNextStep(review({ viewer_is_preparer: true, preparer_may_post: true }), true)).toMatch(/^You can post this now/);
    expect(reviewNextStep(review(), true)).toMatch(/^You can review this\. To approve, check the figure against the record named in the reference, then enter the same figure below/);
    expect(reviewNextStep(review({ source: "adjustment" }), true)).toMatch(/then approve or reject it\. Approving posts it once/);
    expect(reviewNextStep(review({ viewer_is_employee: true }), true)).toBe("This is your own balance, so another HR Admin of your company must decide it.");
  });
});

describe("refusals", () => {
  it("the review rules' own messages are shown as written, whatever error code they carry", () => {
    for (const m of [
      "This changes the Annual balance by 2 day(s), so a second reviewer must approve it first. Send it for review. Nothing was saved.",
      "You prepared this change, so a different HR Admin must review and confirm it. Nothing was saved.",
      "You cannot confirm or change your own leave balance. Another HR Admin of your company must do it.",
      "Only 2 day(s) of this leave are still charged (the rest was already returned), so 3 cannot be returned.",
      "The balance changed since this was prepared (it was 0, it is now 1). Reject it and ask for it to be prepared again. Nothing was posted.",
    ]) {
      expect(reviewRefusal({ message: m })).toBe(m);
      expect(mapReviewError({ message: m, code: "42501" }, "fallback")).toBe(m);
    }
  });
  it("anything else: permission and stale cases in plain words, an unknown error never echoed", () => {
    expect(reviewRefusal({ message: 'permission denied for table "leave_ledger"' })).toBeNull();
    expect(mapReviewError({ message: "Only HR Admin of this employee's company may change leave balances.", code: "42501" }, "fallback")).toBe("Only an active HR Admin of this employee's company can do this.");
    expect(mapReviewError({ message: "could not serialize access", code: "40001" }, "fallback")).toMatch(/^The balance changed while you were working/);
    expect(mapReviewError({ message: 'relation "x" does not exist', code: "42P01" }, "fallback")).toBe("fallback");
    expect(mapReviewError(null, "fallback")).toBe("fallback");
  });
});
