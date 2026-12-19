import { describe, expect, it } from "vitest";
import { makeFacts } from "./leaveBalanceFixtures";
import {
  nextUnresolvedKind, balanceShortcutLabel,
  annualPreview, automationLine, breakdownProblem, mapConfirmError, overallBalanceStatus, parseAutomationStatus, parseFigure, reasonNeeded, recoveryPreview, STALE_MESSAGE,
} from "./leaveBalances";

describe("parseFigure: blank is unconfirmed, 0 is confirmed", () => {
  it("distinguishes blank, zero, numbers and nonsense", () => {
    expect(parseFigure("")).toBeUndefined();
    expect(parseFigure("   ")).toBeUndefined();
    expect(parseFigure("0")).toBe(0);
    expect(parseFigure("12.5")).toBe(12.5);
    expect(parseFigure("-1")).toBeNull();
    expect(parseFigure("abc")).toBeNull();
    expect(parseFigure("1.234")).toBeNull();
  });
});

describe("overallBalanceStatus", () => {
  it("needs review beats pending beats confirmed; confirmed only when both kinds are", () => {
    expect(overallBalanceStatus("confirmed", "confirmed")).toBe("confirmed");
    expect(overallBalanceStatus("confirmed", "pending")).toBe("pending");
    expect(overallBalanceStatus("pending", "needs_review")).toBe("needs_review");
    expect(overallBalanceStatus("needs_review", "confirmed")).toBe("needs_review");
  });
});

describe("annualPreview arithmetic (owner example: hired 1 Jan 2024, HR confirms 18 through 19 Dec 2026, entitlement covered 60)", () => {
  const facts = makeFacts();   // ledger net 16, 2 days already deducted for approved future leave, figure before that leave = 18
  const ok = { ok: true as const, entitlementCovered: 60, grantDue: 0 };
  it("an exact match posts nothing and the already-deducted days are not subtracted again", () => {
    const p = annualPreview(facts, { figure: 18, mode: "imported_balance" }, ok);
    expect(p).toMatchObject({ current: 18, hrFigure: 18, difference: 0, resultingBalance: 16, alreadyDeducted: 2, entitlementCovered: 60 });
  });
  it("a higher figure posts the exact signed difference; a lower figure a negative one", () => {
    expect(annualPreview(facts, { figure: 20, mode: "imported_balance" }, ok)).toMatchObject({ difference: 2, resultingBalance: 18 });
    expect(annualPreview(facts, { figure: 15.5, mode: "imported_balance" }, ok)).toMatchObject({ difference: -2.5, resultingBalance: 13.5 });
  });
  it("a figure below the days already deducted warns that the result is below zero", () => {
    const p = annualPreview(facts, { figure: 1, mode: "imported_balance" }, ok);
    expect(p.resultingBalance).toBe(-1);
    expect(p.notes.join(" ")).toMatch(/below zero/);
  });
  it("fresh start grants the joining-date entitlement on top of the figure; imported balance adds nothing", () => {
    const fresh = makeFacts({ annual: { ledger_net: 0, figure_as_of_date: 0, future_deducted_days: 0, has_ledger_history: false, fresh_start_allowed: true } });
    expect(annualPreview(fresh, { figure: 0, mode: "fresh_start" }, { ok: true, entitlementCovered: 2, grantDue: 2 })).toMatchObject({ grantDue: 2, resultingBalance: 2 });
    expect(annualPreview(fresh, { figure: 2, mode: "imported_balance" }, { ok: true, entitlementCovered: 2, grantDue: 0 })).toMatchObject({ grantDue: null, resultingBalance: 2 });
  });
  it("a basis that cannot be worked out is said in words and leaves the account for review", () => {
    const p = annualPreview(facts, { figure: 18, mode: "imported_balance" }, { ok: false, reason: "no contract covers 2024-01-01" });
    expect(p.entitlementCovered).toBeNull();
    expect(p.basisMissingReason).toBe("no contract covers 2024-01-01");
    expect(p.notes.join(" ")).toMatch(/Needs review/);
  });
});

describe("recoveryPreview", () => {
  it("equal to spendable posts nothing; lower warns about the reduction rules; no worked day is credited", () => {
    const f = makeFacts();
    expect(recoveryPreview(f, { figure: 25, breakdown: [], acknowledgeUnclassified: false })).toMatchObject({ difference: 0, resultingBalance: 25 });
    expect(recoveryPreview(f, { figure: 20, breakdown: [], acknowledgeUnclassified: false }).notes.join(" ")).toMatch(/reduction/);
    expect(recoveryPreview(f, { figure: 25, breakdown: [], acknowledgeUnclassified: false }).notes.join(" ")).toMatch(/No worked day is credited/);
  });
});

describe("breakdownProblem", () => {
  const today = "2026-12-19";
  it("must sum exactly to the amount, with a date on every row", () => {
    expect(breakdownProblem([{ days: 2, earned_date: "2026-01-01" }, { days: 3, expiry_date: "2027-01-01" }], 5, today)).toBeNull();
    expect(breakdownProblem([{ days: 2.5, earned_date: "2026-01-01" }, { days: 2.5, earned_date: "2026-02-01" }], 5, today)).toBeNull();
    expect(breakdownProblem([{ days: 2, earned_date: "2026-01-01" }], 5, today)).toMatch(/add up to 2 days but 5 days/);
    expect(breakdownProblem([{ days: 5 }], 5, today)).toMatch(/earned or the documented expiry/);
    expect(breakdownProblem([], 5, today)).toMatch(/at least one row/);
  });
  it("avoids float drift", () => {
    expect(breakdownProblem([{ days: 0.1, earned_date: "2026-01-01" }, { days: 0.2, earned_date: "2026-01-02" }], 0.3, today)).toBeNull();
  });
});

describe("reasonNeeded", () => {
  const f = makeFacts();
  const a = (difference: number) => ({ ...annualPreview(f, { figure: 18 + difference, mode: "imported_balance" }, { ok: true, entitlementCovered: 60, grantDue: 0 }) });
  it("not for an unchanged figure or a first confirmation without history", () => {
    expect(reasonNeeded(f, a(0), null).required).toBe(false);
    const clean = makeFacts({ annual: { has_ledger_history: false, ledger_net: 0, figure_as_of_date: 0 } });
    expect(reasonNeeded(clean, annualPreview(clean, { figure: 5, mode: "imported_balance" }, { ok: true, entitlementCovered: 60, grantDue: 0 }), null).required).toBe(false);
  });
  it("yes for a change to history, or any correction of a current confirmation", () => {
    expect(reasonNeeded(f, a(2), null).required).toBe(true);
    const cur = makeFacts({ annual: { current: { id: "c", confirmed_through: "2026-01-01", hr_figure: 1, posted_delta: 0, resulting_balance: 1, created_at: "x" } } });
    expect(reasonNeeded(cur, a(0), null)).toMatchObject({ required: true });
  });
});

describe("reasonNeeded: Recovery follows the database has_ledger_history rule", () => {
  const rec = (difference: number) => ({ kind: "recovery", difference } as unknown as Parameters<typeof reasonNeeded>[2]);
  it("a fully used (or expired) credit with nothing remaining still counts as history", () => {
    const used = makeFacts({ recovery: { has_ledger_history: true, spendable: 0, credits: [] } });
    expect(reasonNeeded(used, null, rec(2))).toMatchObject({ required: true });
  });
  it("no Recovery ledger row at all: no reason for a first confirmation; no change: no reason", () => {
    const none = makeFacts({ recovery: { has_ledger_history: false, spendable: 0, credits: [] } });
    expect(reasonNeeded(none, null, rec(2)).required).toBe(false);
    const used = makeFacts({ recovery: { has_ledger_history: true, spendable: 0, credits: [] } });
    expect(reasonNeeded(used, null, rec(0)).required).toBe(false);
  });
});

describe("mapConfirmError", () => {
  it("40001 and the stale message are stale, with the database's sentence", () => {
    expect(mapConfirmError({ code: "40001", message: "x" })).toEqual({ message: STALE_MESSAGE, stale: true });
    expect(mapConfirmError({ message: "The balances changed since you opened this. Reload and confirm again." }).stale).toBe(true);
  });
  it("known messages pass through; unknown ones are never echoed", () => {
    expect(mapConfirmError({ message: "A reason is required when changing a confirmed balance." }).message).toBe("A reason is required when changing a confirmed balance.");
    expect(mapConfirmError({ message: "ERROR: relation \"x\" does not exist" }).message).not.toMatch(/relation/);
    expect(mapConfirmError(null).stale).toBe(false);
  });
});

describe("automation status (database shape)", () => {
  it("reads { jobs: [...] } as hr_leave_automation_status returns it, and passes P0001 messages through", () => {
    const jobs = parseAutomationStatus({ jobs: [{ job_key: "leave_accrual", enabled: false, last_run: null }], confirmations: { eligible: 3 } })!;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.job).toBe("leave_accrual");
    expect(mapConfirmError({ code: "P0001", message: "The Annual figure is not valid." }).message).toBe("The Annual figure is not valid.");
    expect(mapConfirmError({ code: "XX000", message: "internal secret detail" }).message).not.toContain("secret");
  });
});

describe("automation status", () => {
  it("parses an array or an object keyed by job; says off plainly; never needs secrets", () => {
    const jobs = parseAutomationStatus([{ job_key: "leave_accrual", enabled: false }, { job_key: "comp_day_expiry", enabled: true, last_run: { finished_at: "2026-12-18T01:00:00Z", outcome: "completed", reason: null, counts: { held: 3 } } }])!;
    expect(automationLine(jobs[0]!)).toBe("Annual Leave accrual: off. Nothing is posted automatically until the owner switches it on.");
    expect(automationLine(jobs[1]!)).toBe("Recovery expiry: on, last run 2026-12-18 (completed), 3 held for review.");
    expect(parseAutomationStatus({ leave_accrual: { enabled: true } })![0]).toMatchObject({ job: "leave_accrual", enabled: true, lastRunAt: null });
    expect(automationLine(parseAutomationStatus({ leave_accrual: { enabled: true } })![0]!)).toMatch(/no run recorded yet/);
  });
  it("an unreadable shape is null (the screen says it could not load)", () => {
    expect(parseAutomationStatus(null)).toBeNull();
    expect(parseAutomationStatus("x")).toBeNull();
    expect(parseAutomationStatus([])).toBeNull();
  });
});

describe("QA pass: limits, Annual basis arithmetic and reduction wording", () => {
  it("figures are limited to 400, the database's limit", () => {
    expect(parseFigure("400")).toBe(400);
    expect(parseFigure("400.01")).toBeNull();
    expect(parseFigure("1000")).toBeNull();
  });
  it("30 earned through today, 5 reserved for future approved leave, 25 available: confirming 30 posts zero and keeps 25 available", () => {
    const f = makeFacts({ annual: { ledger_net: 25, future_deducted_days: 5, figure_as_of_date: 30 } });
    const p = annualPreview(f, { figure: 30, mode: "imported_balance" }, { ok: true, entitlementCovered: 48, grantDue: 0 });
    expect(p).toMatchObject({ current: 30, difference: 0, resultingBalance: 25, alreadyDeducted: 5 });
  });
  it("a stale or expired basis message from the database becomes the plain preview-again sentence", () => {
    const m = mapConfirmError({ code: "40001", message: "The entitlement basis has expired. Preview again." });
    expect(m).toEqual({ message: "The entitlement figures changed or expired since the preview. Preview again before confirming.", stale: true });
  });
  it("Recovery part and credit messages written for HR are passed through", () => {
    expect(mapConfirmError({ code: "P0001", message: "Part 2 expired on 2026-06-01. It would not be spendable." }).message).toMatch(/^Part 2 expired/);
  });
});

describe("balance shortcut helpers (Employees list, Leave tab card)", () => {
  it("nextUnresolvedKind: needs review first, then pending, Annual before Recovery, null when both confirmed", () => {
    expect(nextUnresolvedKind("confirmed", "confirmed")).toBeNull();
    expect(nextUnresolvedKind("confirmed", "pending")).toBe("recovery");
    expect(nextUnresolvedKind("pending", "confirmed")).toBe("annual");
    expect(nextUnresolvedKind("pending", "pending")).toBe("annual");
    expect(nextUnresolvedKind("pending", "needs_review")).toBe("recovery");
  });
  it("balanceShortcutLabel names the person and the kind, and starts with the visible status word", () => {
    expect(balanceShortcutLabel("Riya Rigger", "confirmed", "pending")).toBe("Pending. Open leave balances for Riya Rigger: Recovery Leave needs confirming.");
    expect(balanceShortcutLabel("Riya Rigger", "pending", "needs_review")).toBe("Needs review. Open leave balances for Riya Rigger: Recovery Leave needs review.");
    expect(balanceShortcutLabel("Riya Rigger", "confirmed", "confirmed")).toMatch(/^Confirmed\. Open leave balances for Riya Rigger/);
  });
});
