import { describe, expect, it } from "vitest";
import { checksLine, effectLine, excludedLines, JOB_LABEL, rowText, shortDate } from "./wording";
import type { ChecksView, ReviewView, RowView } from "./types";

const checks = (o: Partial<ChecksView> = {}): ChecksView => ({ eligible: 8, confirmed: 6, left: 2, reasons: { leave_accrual: [], comp_day_expiry: [] }, ready: { leave_accrual: false, comp_day_expiry: false }, ...o });
const row = (job: RowView["job"], o: Partial<NonNullable<RowView["status"]>> | null): RowView => ({ job, status: o === null ? null : { enabled: false, paused: false, state: "disabled", stateVersion: 1, since: null, lastRun: null, ...o } });

describe("plain wording for the Leave automation section", () => {
  it("the two jobs are named as the brief names them", () => {
    expect(JOB_LABEL).toEqual({ leave_accrual: "Annual accrual (monthly)", comp_day_expiry: "Recovery expiry (daily)" });
  });
  it("counts are dynamic, never a constant", () => {
    expect(checksLine(checks())).toBe("6 of 8 checked · 2 left");
    expect(checksLine(checks({ eligible: 11, confirmed: 3, left: 8 }))).toBe("3 of 11 checked · 8 left");
    expect(checksLine(checks({ eligible: 5, confirmed: 5, left: 0 }))).toBe("All 5 checked");
    expect(checksLine(checks({ eligible: 0, confirmed: 0, left: 0 }))).toBe("No employees to check yet");
  });
  it("Off, Paused, On: awaiting first run, last ok, partial, failed and unreadable are all different and truthful", () => {
    expect(rowText(row("leave_accrual", {}), checks()).chip).toBe("Off");
    expect(rowText(row("leave_accrual", {}), checks()).line).toContain("2 people left to check");
    expect(rowText(row("leave_accrual", { paused: true }), checks())).toMatchObject({ chip: "Paused" });
    expect(rowText(row("leave_accrual", { enabled: true, state: "enabled_awaiting_first_run" }), checks()).line).toBe("Awaiting first run.");
    expect(rowText(row("leave_accrual", { enabled: true, state: "last_ok", lastRun: { status: "success", at: "2026-12-19T02:30:00Z", posted: 12, held: 2 } }), checks()).line).toBe("Last run: 19 Dec, posted 12 · 2 held");
    expect(rowText(row("leave_accrual", { enabled: true, state: "last_partial", lastRun: { status: "partial", at: "2026-12-19T02:30:00Z", posted: 3, held: 0 } }), checks())).toMatchObject({ tone: "warn", line: "Partly done on 19 Dec: posted 3 · 0 held" });
    expect(rowText(row("comp_day_expiry", { enabled: true, state: "last_failed", lastRun: { status: "failed", at: "2026-12-19T01:20:00Z", posted: 0, held: 0 } }), checks()).line).toBe("Last run failed (19 Dec).");
    expect(rowText(row("comp_day_expiry", { enabled: true, state: "unknown" }), checks()).tone).toBe("unknown");
    expect(rowText(row("comp_day_expiry", null), checks())).toMatchObject({ chip: "Unknown", line: expect.stringContaining("Could not load") });
  });
  it("never invents a next-run time and never calls a schedule a success", () => {
    for (const st of ["disabled", "enabled_awaiting_first_run", "last_ok", "last_partial", "last_failed", "unknown"] as const) {
      const t = rowText(row("leave_accrual", { enabled: st !== "disabled", state: st }), checks());
      expect(`${t.chip} ${t.line}`).not.toMatch(/next run|will run|runs at|scheduled for|healthy|verified/i);
    }
    expect(shortDate("2026-12-31T23:59:00Z")).toBe("31 Dec");
  });
  it("the review sentence uses the job's own unit; exclusions are explained with counts", () => {
    const v = (job: ReviewView["job"], people: number, days: number, extra: Partial<ReviewView["review"]> = {}): ReviewView => ({ job, review: { asOf: "2026-12-19", wouldPost: { people, days }, held: [], heldTotal: 0, needsAttention: 0, excludedUndatedDays: 0, outsideScope: { people: 0, lots: 0, days: 0, heldForReview: 0 }, effectHash: "h", ...extra }, readinessFingerprint: "f", stateVersion: 1, checks: checks(), excluded: [{ reason: "future_hire", count: 1 }, { reason: "not_active", count: 3 }], ready: true, reasons: [], needsSetup: [] });
    expect(effectLine(v("leave_accrual", 5, 12))).toBe("Would add 12 days of Annual leave for 5 people today.");
    expect(effectLine(v("comp_day_expiry", 1, 1))).toBe("Would take off 1 day of expired Recovery leave for 1 person today.");
    expect(effectLine(v("leave_accrual", 0, 0))).toBe("Nothing would change today.");
    expect(excludedLines(v("comp_day_expiry", 0, 0, { excludedUndatedDays: 6, outsideScope: { people: 2, lots: 2, days: 4, heldForReview: 0 } }))).toEqual([
      "1 person starts later and is not counted yet.",
      "3 people are no longer active and are not counted.",
      "6 undated Recovery days are left alone: they never expire.",
      "2 people who are no longer active or have not started have 4 Recovery days that would expire. They are held and nothing is posted for them.",
    ]);
    expect(excludedLines(v("comp_day_expiry", 0, 0, { outsideScope: { people: 1, lots: 1, days: 1, heldForReview: 0 } })).at(-1)).toBe("1 person who is no longer active or has not started has 1 Recovery day that would expire. They are held and nothing is posted for them.");
  });
});
