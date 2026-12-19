import { describe, expect, it } from "vitest";
import { classifyLedgerRows, type AnnualLeaveLedgerRow } from "./classifyLedgerRows";

const EMPLOYEE_ID = "11111111-1111-1111-1111-111111111111";
const KEY = `${EMPLOYEE_ID}:annual`;

function row(overrides: Partial<AnnualLeaveLedgerRow> & Pick<AnnualLeaveLedgerRow, "id" | "entry_type">): AnnualLeaveLedgerRow {
  return {
    employee_id: EMPLOYEE_ID,
    leave_type_code: "annual",
    amount_days: 0,
    reference_type: null,
    reversal_of_id: null,
    ...overrides,
  };
}

describe("classifyLedgerRows — Round G/H: a system-generated 'termination_settlement' adjustment must be deterministic, not ambiguous", () => {
  it("includes a POSITIVE termination_settlement adjustment in the grant baseline with its signed amount", () => {
    const rows = [
      row({ id: "a1", entry_type: "accrual", amount_days: 13, reference_type: "policy_run" }),
      row({ id: "t1", entry_type: "adjustment", amount_days: 5, reference_type: "termination_settlement" }),
    ];
    const { grantTotalByKey, ambiguousKeys } = classifyLedgerRows(rows);
    expect(ambiguousKeys.has(KEY)).toBe(false);
    expect(grantTotalByKey.get(KEY)).toBe(18);
  });

  it("includes a NEGATIVE termination_settlement adjustment (a clawback) in the grant baseline with its signed amount", () => {
    // The realistic case: the cron already granted a full 26, the employee
    // left mid-year with a true entitlement of 13, so the true-up posts -13.
    const rows = [
      row({ id: "a1", entry_type: "accrual", amount_days: 26, reference_type: "policy_run" }),
      row({ id: "t1", entry_type: "adjustment", amount_days: -13, reference_type: "termination_settlement" }),
    ];
    const { grantTotalByKey, ambiguousKeys } = classifyLedgerRows(rows);
    expect(ambiguousKeys.has(KEY)).toBe(false);
    expect(grantTotalByKey.get(KEY)).toBe(13);
  });

  it("an arbitrary manual adjustment (not opening_balance or termination_settlement) still flags the key ambiguous", () => {
    // The key still ends up in ambiguousKeys — the caller (the cron,
    // applyPolandTerminationLeaveTrueUp) must check that set BEFORE trusting
    // grantTotalByKey at all; grantTotalByKey itself still accumulates
    // whatever unambiguous rows exist (the accrual here), unaffected by the
    // presence of an unrelated ambiguous row for the same key.
    const rows = [
      row({ id: "a1", entry_type: "accrual", amount_days: 26, reference_type: "policy_run" }),
      row({ id: "m1", entry_type: "adjustment", amount_days: 7, reference_type: "manual_adjustment" }),
    ];
    const { ambiguousKeys } = classifyLedgerRows(rows);
    expect(ambiguousKeys.has(KEY)).toBe(true);
  });

  it("an adjustment with a null reference_type still flags the key ambiguous (never silently treated as deterministic)", () => {
    const rows = [row({ id: "n1", entry_type: "adjustment", amount_days: 3, reference_type: null })];
    const { ambiguousKeys } = classifyLedgerRows(rows);
    expect(ambiguousKeys.has(KEY)).toBe(true);
  });

  it("a reversal of a termination_settlement adjustment nets against it correctly, leaving zero net grant", () => {
    const rows = [
      row({ id: "a1", entry_type: "accrual", amount_days: 26, reference_type: "policy_run" }),
      row({ id: "t1", entry_type: "adjustment", amount_days: -13, reference_type: "termination_settlement" }),
      row({ id: "r1", entry_type: "reversal", amount_days: 13, reference_type: "termination_settlement", reversal_of_id: "t1" }),
    ];
    const { grantTotalByKey, ambiguousKeys } = classifyLedgerRows(rows);
    expect(ambiguousKeys.has(KEY)).toBe(false);
    // 26 (accrual) - 13 (the clawback) + 13 (the clawback reversed) = 26 net.
    expect(grantTotalByKey.get(KEY)).toBe(26);
  });

  it("retrying the termination orchestration after a successful adjustment reaches the database idempotency check — the prior termination_settlement row is never itself reported as ambiguous", () => {
    // Mirrors exactly what applyPolandTerminationLeaveTrueUp() re-reads on a
    // retry: an accrual plus the already-posted termination_settlement
    // adjustment from the first, successful call. Before this correction,
    // that adjustment row (reference_type !== 'opening_balance') would have
    // flagged the key ambiguous, so a RETRY would incorrectly report "an
    // unclassified adjustment exists" instead of ever reaching
    // post_poland_termination_leave_adjustment()'s own idempotency check.
    const rows = [
      row({ id: "a1", entry_type: "accrual", amount_days: 26, reference_type: "policy_run" }),
      row({ id: "t1", entry_type: "adjustment", amount_days: -13, reference_type: "termination_settlement" }),
    ];
    const { ambiguousKeys } = classifyLedgerRows(rows);
    expect(ambiguousKeys.has(KEY)).toBe(false);
  });

  it("the accrual cron's own delta math (entitlement - grantTotal) correctly reflects a termination clawback, so it never re-grants days the true-up removed", () => {
    // If a terminated employee were ever reactivated, the cron's own
    // grantTotalByKey (lifetime, not per-year) must already reflect the
    // clawback so entitlementToDate - grantTotal doesn't re-post the
    // reclaimed days a second time.
    const rows = [
      row({ id: "a1", entry_type: "accrual", amount_days: 26, reference_type: "policy_run" }),
      row({ id: "t1", entry_type: "adjustment", amount_days: -13, reference_type: "termination_settlement" }),
    ];
    const { grantTotalByKey } = classifyLedgerRows(rows);
    const entitlementToDate = 13; // what computeAnnualLeaveEntitlementToDate would say for this same partial year
    const delta = entitlementToDate - (grantTotalByKey.get(KEY) ?? 0);
    expect(delta).toBe(0); // nothing left to (re-)grant
  });
});

describe("classifyLedgerRows — opening balance is remaining entitlement, never a grant", () => {
  it("does not count an opening_balance row as a grant and holds the key with a reason code", () => {
    const rows = [row({ id: "o1", entry_type: "adjustment", amount_days: 5, reference_type: "opening_balance" })];
    const { grantTotalByKey, ambiguousKeys, heldReasonByKey } = classifyLedgerRows(rows);
    expect(grantTotalByKey.has(KEY)).toBe(false);
    expect(ambiguousKeys.has(KEY)).toBe(true);
    expect(heldReasonByKey.get(KEY)).toBe("opening_balance_unconfirmed");
  });

  it("an untagged adjustment and an orphan reversal carry their own reason codes", () => {
    expect(classifyLedgerRows([row({ id: "m", entry_type: "adjustment", amount_days: 2, reference_type: "manual_adjustment" })]).heldReasonByKey.get(KEY)).toBe("untagged_adjustment");
    expect(classifyLedgerRows([row({ id: "r", entry_type: "reversal", amount_days: 1, reversal_of_id: "missing" })]).heldReasonByKey.get(KEY)).toBe("orphan_reversal");
  });

  it("a reversal of an opening_balance row also holds the key", () => {
    const rows = [
      row({ id: "o1", entry_type: "adjustment", amount_days: 5, reference_type: "opening_balance" }),
      row({ id: "r1", entry_type: "reversal", amount_days: -5, reversal_of_id: "o1" }),
    ];
    expect(classifyLedgerRows(rows).ambiguousKeys.has(KEY)).toBe(true);
  });
});

describe("classifyLedgerRows with an HR confirmation (pure; fictional rows)", () => {
  const BOUNDARY = "2026-12-19T10:00:00Z";
  const conf = { id: "c1", employeeId: EMPLOYEE_ID, boundaryAt: BOUNDARY, entitlementCovered: 60 };
  const at = (iso: string) => ({ created_at: iso });

  it("covered rows (old opening, old adjustment, the confirmation's own adjustment at the boundary, earlier accrual) neither hold nor count as grants", () => {
    const rows = [
      row({ id: "o1", entry_type: "adjustment", amount_days: 18, reference_type: "opening_balance", ...at("2025-03-01T00:00:00Z") }),
      row({ id: "m1", entry_type: "adjustment", amount_days: 4, reference_type: "manual_adjustment", ...at("2025-06-01T00:00:00Z") }),
      row({ id: "a0", entry_type: "accrual", amount_days: 30, reference_type: "policy_run", ...at("2026-01-31T00:00:00Z") }),
      row({ id: "cf", entry_type: "adjustment", amount_days: -2, reference_type: "balance_confirmation", ...at(BOUNDARY) }),
    ];
    const r = classifyLedgerRows(rows, [conf]);
    expect(r.ambiguousKeys.has(KEY)).toBe(false);
    expect(r.grantTotalByKey.get(KEY) ?? 0).toBe(0);
    expect(r.confirmedKeys.get(KEY)).toEqual({ confirmationId: "c1", entitlementCovered: 60 });
  });

  it("post-boundary grants count (accrual, carryover, termination_settlement and their reversals) and post-boundary manual adjustments and deductions are valid corrections", () => {
    const rows = [
      row({ id: "a1", entry_type: "accrual", amount_days: 30, reference_type: "policy_run", ...at("2027-01-01T05:00:00Z") }),
      row({ id: "r1", entry_type: "reversal", amount_days: -5, reversal_of_id: "a1", ...at("2027-01-02T05:00:00Z") }),
      row({ id: "t1", entry_type: "adjustment", amount_days: 2, reference_type: "termination_settlement", ...at("2027-01-03T05:00:00Z") }),
      row({ id: "m2", entry_type: "adjustment", amount_days: 3, reference_type: "manual_adjustment", ...at("2027-01-04T05:00:00Z") }),
      row({ id: "o2", entry_type: "adjustment", amount_days: 1, reference_type: "opening_balance", ...at("2027-01-05T05:00:00Z") }),
      row({ id: "d1", entry_type: "deduction", amount_days: -2, reference_type: "leave_request", ...at("2027-01-06T05:00:00Z") }),
      row({ id: "rd", entry_type: "reversal", amount_days: 2, reversal_of_id: "d1", ...at("2027-01-07T05:00:00Z") }),
    ];
    const r = classifyLedgerRows(rows, [conf]);
    expect(r.ambiguousKeys.has(KEY)).toBe(false);
    expect(r.grantTotalByKey.get(KEY)).toBe(27); // 30 - 5 + 2
  });

  it("an orphan reversal still holds a confirmed employee; a reversal AFTER the boundary of a grant the confirmation covered holds with its own reason", () => {
    const orphan = classifyLedgerRows([row({ id: "r", entry_type: "reversal", amount_days: 3, reversal_of_id: "gone", ...at("2027-02-01T00:00:00Z") })], [conf]);
    expect(orphan.heldReasonByKey.get(KEY)).toBe("orphan_reversal");
    const covered = classifyLedgerRows(
      [row({ id: "a0", entry_type: "accrual", amount_days: 30, ...at("2026-01-31T00:00:00Z") }), row({ id: "r", entry_type: "reversal", amount_days: -30, reversal_of_id: "a0", ...at("2027-02-01T00:00:00Z") })],
      [conf],
    );
    expect(covered.heldReasonByKey.get(KEY)).toBe("reversal_of_covered_grant");
  });

  it("a confirmation without a computed entitlement holds with its stored reason; Annual and another employee are unaffected", () => {
    const other = "22222222-2222-2222-2222-222222222222";
    const r = classifyLedgerRows([row({ id: "x", entry_type: "adjustment", amount_days: 5, reference_type: "manual_adjustment", employee_id: other })], [{ ...conf, entitlementCovered: null, basisMissingReason: "Poland FTE history is incomplete" }]);
    expect(r.heldReasonByKey.get(KEY)).toBe("confirmation_needs_review");
    expect(r.heldDetailByKey.get(KEY)).toBe("Poland FTE history is incomplete");
    expect(r.ambiguousKeys.has(`${other}:annual`)).toBe(true); // unconfirmed: the old rule, untouched
    expect(r.heldReasonByKey.get(`${other}:annual`)).toBe("untagged_adjustment");
  });

  it("with no confirmations the result is the unconfirmed behaviour exactly", () => {
    const rows = [row({ id: "o", entry_type: "adjustment", amount_days: 5, reference_type: "opening_balance", ...at("2025-01-01T00:00:00Z") })];
    expect(classifyLedgerRows(rows).heldReasonByKey.get(KEY)).toBe("opening_balance_unconfirmed");
    expect(classifyLedgerRows(rows, []).heldReasonByKey.get(KEY)).toBe("opening_balance_unconfirmed");
  });

  it("a row with no timestamp counts as after the boundary (never adds to what is owed)", () => {
    const r = classifyLedgerRows([row({ id: "a", entry_type: "accrual", amount_days: 7 })], [conf]);
    expect(r.grantTotalByKey.get(KEY)).toBe(7);
  });
});
