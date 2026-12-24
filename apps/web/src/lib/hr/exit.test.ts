import { describe, expect, it } from "vitest";
import { correctionImpactLines, exitActionError, exitImpactLines, exitTiming, formatInZone, parseExitImpact, wallTimeToInstant, zonedParts, type CorrectionImpact, type ExitImpact } from "./exit";

const impact = (over: Partial<ExitImpact> = {}): ExitImpact => ({
  employee: { id: "e1", status: "active", hire_date: "2024-01-01", termination_date: null, country_code: "AE" },
  time_zone: "Asia/Dubai", local_today: "2027-01-10", last_day: "2027-01-31", takes_effect_on: "2027-02-01", takes_effect_now: false,
  default_access_cutoff_at: "2027-01-31T20:00:00+00:00", open_exit: null, recovery_days_to_forfeit: 0, annual_leave_balance: 4, leave_after_last_day: [], assets_outstanding: [],
  equipment_held: 0, account: { linked: true, status: "active", active: true }, access_blockers: [], roles: [], pending_approvals: 0, direct_reports: 0, scheduled_changes: 0, ...over,
});
const text = (i: ExitImpact, cutoff: string | null = null) => exitImpactLines(i, cutoff).map((l) => l.text).join("\n");

describe("clock times in the company's time zone", () => {
  it("a typed date and time becomes the right instant in each company zone, including across a clock change", () => {
    expect(wallTimeToInstant("2027-01-31", "18:00", "Asia/Dubai")).toBe("2027-01-31T14:00:00.000Z");
    expect(wallTimeToInstant("2027-01-31", "18:00", "Asia/Riyadh")).toBe("2027-01-31T15:00:00.000Z");
    expect(wallTimeToInstant("2027-01-31", "18:00", "Europe/Warsaw")).toBe("2027-01-31T17:00:00.000Z"); // winter, UTC+1
    expect(wallTimeToInstant("2027-07-31", "18:00", "Europe/Warsaw")).toBe("2027-07-31T16:00:00.000Z"); // summer, UTC+2
    expect(wallTimeToInstant("2027-02-01", "00:00", "Europe/Warsaw")).toBe("2027-01-31T23:00:00.000Z");
  });

  it("an impossible date or time is refused, never rolled forward", () => {
    for (const [d, t] of [["2027-02-31", "10:00"], ["2027-13-01", "10:00"], ["2027-01-31", "24:00"], ["", "10:00"], ["2027-01-31", ""], ["31/01/2027", "10:00"]] as const) {
      expect(wallTimeToInstant(d, t, "Asia/Dubai"), `${d} ${t}`).toBeNull();
    }
  });

  it("an instant reads back as the same local date and time, with the zone named", () => {
    expect(zonedParts("2027-01-31T20:00:00Z", "Asia/Dubai")).toEqual({ date: "2027-02-01", time: "00:00" });
    expect(formatInZone("2027-01-31T14:00:00Z", "Asia/Dubai")).toBe("31 Jan 2027, 18:00 (UAE time)");
    expect(formatInZone("not a time", "Asia/Dubai")).toBe("an unreadable time");
  });
});

describe("what is outstanding on an exit", () => {
  const x = { status: "scheduled" as const, last_day: "2027-01-31", access_cutoff_at: "2027-01-31T20:00:00Z", access_applied_at: null, access_blocker: null, closed_by_rehire_at: null };

  it("nothing is due on the last day; the effect is due from the next calendar day; the cutoff from its instant", () => {
    expect(exitTiming(x, "2027-01-31", "2027-01-31T19:59:00Z")).toEqual({ effectDue: false, accessDue: false, accessBlocked: false, daysLate: null });
    expect(exitTiming(x, "2027-02-01", "2027-01-31T20:00:00Z")).toEqual({ effectDue: true, accessDue: true, accessBlocked: false, daysLate: 0 });
    expect(exitTiming(x, "2027-02-04", "2027-02-04T08:00:00Z").daysLate).toBe(3);
  });

  it("an earlier access cutoff is due while employment continues", () => {
    expect(exitTiming({ ...x, access_cutoff_at: "2027-01-20T14:00:00Z" }, "2027-01-21", "2027-01-21T06:00:00Z")).toMatchObject({ effectDue: false, accessDue: true });
  });

  it("applied, cancelled and closed-by-rehire exits have nothing outstanding; a recorded blocker is said", () => {
    expect(exitTiming({ ...x, status: "effective", access_applied_at: "2027-02-01T00:45:00Z" }, "2027-02-05", "2027-02-05T00:00:00Z")).toMatchObject({ effectDue: false, accessDue: false });
    expect(exitTiming({ ...x, status: "cancelled" }, "2027-02-05", "2027-02-05T00:00:00Z")).toMatchObject({ effectDue: false, accessDue: false });
    expect(exitTiming({ ...x, status: "effective", closed_by_rehire_at: "2027-03-01T00:00:00Z" }, "2027-03-05", "2027-03-05T00:00:00Z")).toMatchObject({ effectDue: false, accessDue: false });
    expect(exitTiming({ ...x, status: "effective", access_blocker: "the only active CEO" }, "2027-02-05", "2027-02-05T00:00:00Z")).toMatchObject({ accessDue: true, accessBlocked: true });
  });
});

describe("the impact shown before confirming", () => {
  it("a future last day says employment continues and nothing changes before the day after", () => {
    const t = text(impact());
    expect(t).toContain("Employment continues until the end of 31 Jan 2027");
    expect(t).toContain("Nothing changes before 1 Feb 2027 (UAE time)");
    expect(t).toContain("Access to the system ends on 1 Feb 2027, 00:00 (UAE time)");
    expect(t).toContain("No unused Recovery Leave to forfeit.");
    expect(t).toContain("Annual Leave balance today: 4 days. It is not changed here");
  });

  it("a last day already past says it ends on confirmation; a typed cutoff replaces the default", () => {
    expect(text(impact({ takes_effect_now: true, last_day: "2027-01-05" }))).toContain("has already passed, so employment ends as soon as you confirm");
    expect(text(impact(), "2099-01-20T14:00:00.000Z")).toContain("Access to the system ends on 20 Jan 2099, 18:00 (UAE time)");
  });

  it("Recovery to forfeit, leave past the last day, assets, roles, approvals, reports and scheduled changes are each named", () => {
    const t = text(impact({
      recovery_days_to_forfeit: 2.5,
      leave_after_last_day: [{ id: "l1", leave_type_code: "annual", start_date: "2027-02-10", end_date: "2027-02-12", total_days: 3, status: "approved" }, { id: "l2", leave_type_code: "sick", start_date: "2027-02-20", end_date: "2027-02-20", total_days: 1, status: "pending_approval" }],
      assets_outstanding: [{ asset_tag: "LT-0042", category: "laptop", issued_date: "2025-03-01" }], equipment_held: 2,
      roles: [{ role: "hr_admin", company: "Aurora Trading" }, { role: "sys_admin", company: null }], pending_approvals: 3, direct_reports: 1, scheduled_changes: 1,
    }));
    expect(t).toContain("2.5 days of unused Recovery Leave will be forfeited when employment ends. This cannot be undone.");
    expect(t).toContain("2 leave requests run past the last day and are not cancelled automatically: Annual Leave, 10 Feb 2027 to 12 Feb 2027 (3 days, approved); sick leave, 20 Feb 2027 to 20 Feb 2027 (1 day, waiting for approval)");
    expect(t).toContain("1 item from the asset register still to return: LT-0042 (laptop).");
    expect(t).toContain("2 pieces of equipment issued through Inventory");
    expect(t).toContain("Roles still held: hr admin (Aurora Trading), sys admin (all companies). They are not removed automatically");
    expect(t).toContain("3 requests waiting for this person's approval");
    expect(t).toContain("1 person reports to this person and will need a new manager.");
    expect(t).toContain("1 scheduled job or pay change will not be applied");
  });

  it("an Inventory count that could not be made is said, never shown as none; no account and a blocked account are said", () => {
    expect(text(impact({ equipment_held: null }))).toContain("Equipment issued through Inventory could not be counted here");
    expect(text(impact({ equipment_held: null }))).not.toContain("Nothing outstanding");
    expect(text(impact({ account: { linked: false } }))).toContain("No sign-in account is linked");
    expect(text(impact({ access_blockers: ["they are the only active CEO of Aurora Trading"] }))).toContain("the account cannot be deactivated yet: they are the only active CEO of Aurora Trading");
  });

  it("an answer that is not the expected shape is not an impact (the screen then says it could not load)", () => {
    expect(parseExitImpact(null)).toBeNull();
    expect(parseExitImpact([])).toBeNull();
    expect(parseExitImpact({ employee: {}, last_day: "2027-01-31" })).toBeNull();
    expect(parseExitImpact(impact())).not.toBeNull();
  });
});

describe("the impact of a correction", () => {
  const c = (over: Partial<CorrectionImpact> = {}): CorrectionImpact => ({ current_last_day: "2027-01-31", proposed_last_day: "2027-01-28", difference_days: -3, local_today: "2027-02-10", hire_date: "2024-01-01", country_code: "AE", recovery_forfeited_days: 2, leave_in_changed_days: [], poland_true_up_recorded_for: null, pending: null, eligible_reviewers: 1, ...over });
  const t = (i: CorrectionImpact) => correctionImpactLines(i).map((l) => l.text).join("\n");

  it("states both dates, the independent review, the settlement effect and that forfeiture is neither repeated nor reversed", () => {
    const s = t(c());
    expect(s).toContain("Recorded last day: 31 Jan 2027. Proposed: 28 Jan 2027 (3 days earlier).");
    expect(s).toContain("Nothing changes until a different authorised person approves it");
    expect(s).toContain("You cannot approve your own correction");
    expect(s).toContain("A settlement already prepared must be reviewed again");
    expect(s).toContain("2 days of Recovery Leave were forfeited when employment ended. The correction neither repeats nor reverses that.");
  });

  it("says when nobody else can review, and names the Poland true-up that must be reconciled", () => {
    expect(t(c({ eligible_reviewers: 0 }))).toContain("Nobody else can review this at the moment");
    expect(t(c({ country_code: "PL", poland_true_up_recorded_for: "2027-01-31" }))).toContain("The Poland Annual Leave true-up was worked out for 31 Jan 2027");
    expect(t(c({ country_code: "PL" }))).toContain("has not been recorded yet");
  });
});

describe("what a refused action says", () => {
  it("the database's own sentence is shown for a refusal; anything else is replaced; a missing function says not installed", () => {
    expect(exitActionError({ code: "42501", message: "You are not allowed to manage the end of employment for this person." }, "fallback")).toBe("You are not allowed to manage the end of employment for this person.");
    expect(exitActionError({ code: "XX000", message: "internal detail" }, "fallback")).toBe("fallback");
    expect(exitActionError({ code: "PGRST202", message: "no function" }, "fallback")).toContain("not installed");
    expect(exitActionError(null, "fallback")).toBe("fallback");
    expect(exitActionError({ code: "42501", message: "permission denied for function hr_rehire_employee" }, "fallback")).toBe("This step is switched off at the moment. Nothing was saved.");
  });
});
