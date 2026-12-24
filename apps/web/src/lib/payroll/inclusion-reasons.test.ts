import { describe, expect, it } from "vitest";
import { basisLines, changedCaseWords, reasonWords, REASON_WORDS, type ChangedCase } from "./inclusion-reasons";

// Plain words for what the database stores with a payroll run. Fictional data. Nothing here computes pay.
const base: ChangedCase = { employee_id: "e1", employee_number: "F-1", employee_name: "Fictional One", change_kind: "facts_changed", material: true,
  recorded_outcome: "included", recorded_reasons: ["in_force_whole_period"], current_outcome: "needs_review", current_reasons: ["left_during_period"] };

describe("payroll reasons in plain words", () => {
  it("every reason the database can store has words (round 2 added four)", () => {
    for (const code of ["in_force_whole_period", "record_removed", "left_before_period", "not_yet_joined", "no_pay_record", "no_pay_record_for_period", "joined_during_period", "left_during_period",
      "left_after_period", "termination_date_missing", "on_leave", "suspended", "pay_changed_during_period", "pay_history_unclear", "basic_pay_not_positive",
      "exit_scheduled_during_period", "exit_scheduled_before_period", "pay_change_scheduled_not_applied", "hand_entered_pay_before_pay_change"]) {
      expect(REASON_WORDS[code], code).toBeTruthy();
      expect(reasonWords([code])).not.toContain("_");
    }
  });
  it("the basis of the new reasons is said as dates and full monthly figures, never a part-month amount", () => {
    expect(basisLines({ scheduled_last_day: "2031-05-12", scheduled_pay_change_from: "2031-05-20", pay_when_entered_by_hand: { basic_salary: 5000, currency: "AED" } })).toEqual([
      "Recorded last day: 2031-05-12 (the exit has not taken effect yet)",
      "A pay change dated 2031-05-20 is recorded and not in force yet",
      "Monthly pay on record when the line was entered by hand: AED 5000.00",
    ]);
  });
  it("a changed case says what the last check recorded and what the records say now", () => {
    expect(changedCaseWords(base)).toBe("At the last check: Included (Employed and paid on one pay record for the whole period). Now: Finance review (Left during this period)");
    expect(changedCaseWords({ ...base, change_kind: "not_on_the_last_check", recorded_outcome: null, recorded_reasons: null, current_reasons: ["joined_during_period"] }))
      .toBe("Not on the last check. Now: Finance review (Joined during this period)");
    expect(changedCaseWords({ ...base, change_kind: "no_longer_with_this_company", current_outcome: null, current_reasons: null }))
      .toBe("No longer with this company. At the last check: Included (Employed and paid on one pay record for the whole period)");
    // Same case, different figures behind it (a corrected pay record): no "was X, now X".
    expect(changedCaseWords({ ...base, current_outcome: "included", current_reasons: ["in_force_whole_period"] }))
      .toBe("The dates or pay figures behind this case changed. Now: Included (Employed and paid on one pay record for the whole period)");
  });
});
