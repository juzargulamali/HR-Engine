import { describe, expect, it } from "vitest";
import { parseRecoveryUsable, recoveryUsableNotice, waitingParts } from "./recoveryUsable";

// HR Batch 1 round 2: the usable Recovery Leave figure and the days waiting for HR (recovery_credit_summary). The database side is proven in
// packages/rls-tests/test/hr_recovery_credit_review.rls.test.ts. Fictional figures only.
const raw = { spendable: 2.5, usable: 1, on_hold: 2, undated: 1.5, waiting_for_hr: 3.5, pending: 0, usable_for_new_request: 1, review_blocks_use: true };

describe("usable Recovery Leave and what waits for HR", () => {
  it("reads the database's figures; anything it cannot understand is not read as nothing waiting", () => {
    expect(parseRecoveryUsable(raw)).toEqual({ usable: 1, usableForNewRequest: 1, onHold: 2, undated: 1.5, waitingForHr: 3.5 });
    expect(parseRecoveryUsable({ ...raw, usable: "1", on_hold: "2" })?.onHold).toBe(2);
    expect(parseRecoveryUsable(null)).toBeNull();
    expect(parseRecoveryUsable([])).toBeNull();
    expect(parseRecoveryUsable({ ...raw, waiting_for_hr: undefined })).toBeNull();
  });

  it("says what is waiting in words", () => {
    expect(waitingParts({ onHold: 2, undated: 1.5 })).toBe("2 days on hold and 1.5 days with no date recorded");
    expect(waitingParts({ onHold: 1, undated: 0 })).toBe("1 day on hold");
    expect(waitingParts({ onHold: 0, undated: 0 })).toBe("");
  });

  it("nothing waiting: nothing is said and nothing is blocked", () => {
    expect(recoveryUsableNotice(parseRecoveryUsable({ ...raw, on_hold: 0, undated: 0, waiting_for_hr: 0, usable: 3, usable_for_new_request: 3 })!, 5)).toBeNull();
  });

  it("a request within what can be used is told what waits for HR and is not blocked", () => {
    const n = recoveryUsableNotice(parseRecoveryUsable(raw)!, 1)!;
    expect(n.blocked).toBe(false);
    expect(n.text).toBe("You can use 1 day of Recovery Leave for a new request now. 2 days on hold and 1.5 days with no date recorded are waiting for HR to review and cannot be used until HR has reviewed them. They are not lost and will not expire while they wait.");
  });

  it("a larger request is blocked with a sentence that names HR and says what would go through", () => {
    const n = recoveryUsableNotice(parseRecoveryUsable(raw)!, 2)!;
    expect(n.blocked).toBe(true);
    expect(n.text).toContain("This request needs 2 days, so it cannot be sent yet. Shorten it to 1 day or fewer, or ask HR to review your credits.");
    const none = recoveryUsableNotice(parseRecoveryUsable({ ...raw, usable: 0, usable_for_new_request: 0 })!, 1)!;
    expect(none.text).toContain("You can use 0 days of Recovery Leave for a new request now.");
    expect(none.text).toContain("Ask HR to review your credits, then send it again.");
  });
});
