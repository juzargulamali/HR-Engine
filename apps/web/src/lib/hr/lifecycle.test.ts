// Employment cases, early return and contract terms (fictional data): the wording names the next actor, nothing is defaulted into looking
// agreed, and the action shapes exactly what was typed.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { z } from "zod";
import { NOT_INSTALLED, caseNextStep, caseStatusLabel, notInstalled, plainError, probationEnd, type EmploymentCase } from "./lifecycle";
import { contractTermColumns, contractTermSchema } from "./contractTerms";

const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));

const caseOf = (over: Partial<EmploymentCase>): EmploymentCase => ({
  id: "c1", employee_id: "e1", employee_name: "Fictional Person", kind: "resignation", status: "open", rev: 1, notice_date: "2027-03-01", time_zone: "Asia/Dubai",
  version_no: 0, communicated_at: null, employee_response: null, response_current: false, viewer: { full: true, subject: false, manager: false, hr: true, can_decide: false }, ...over,
});

describe("probation end by calendar months", () => {
  it("ends the day before the same date, months on, including month ends and leap years", () => {
    expect(probationEnd("2027-03-01", 4)).toBe("2027-06-30");
    expect(probationEnd("2027-01-31", 1)).toBe("2027-02-27");
    expect(probationEnd("2027-10-31", 4)).toBe("2028-02-28");
    expect(probationEnd("not a date", 3)).toBeNull();
  });
});

describe("contract terms are written only when entered", () => {
  const schema = z.object(contractTermSchema);
  it("blank notice and probation write nothing, so neither is taken as agreed", () => {
    expect(contractTermColumns(schema.parse({ noticePeriodDays: "", probationChoice: "", probationEndDate: "" }))).toEqual({});
  });
  it("zero days typed is a confirmed notice of zero; a custom probation keeps its date", () => {
    expect(contractTermColumns(schema.parse({ noticePeriodDays: "0", probationChoice: "custom", probationEndDate: "2027-05-15" })))
      .toEqual({ notice_period_days: 0, notice_confirmed: true, probation_choice: "custom", probation_end_date: "2027-05-15" });
  });
});

describe("case wording", () => {
  it("names who acts next and never a finished step", () => {
    expect(caseNextStep(caseOf({}))).toContain("HR confirms the arrangements");
    expect(caseNextStep(caseOf({ kind: "termination", status: "awaiting_approval", approver_available: false }))).toContain("private and pending");
    expect(caseNextStep(caseOf({ status: "withdrawn" }))).toBe("Nothing more to do.");
    expect(caseStatusLabel(caseOf({ withdrawal_requested: true }))).toBe("Withdrawal requested");
  });
  it("a resignation waits for acceptance even on the proposed day; written agreement counts only for the current terms", () => {
    const terms = { version_no: 1, notice_start: "2027-03-01", last_day_worked: "2027-03-31", last_day_employed: "2027-03-31", access_cutoff_at: null, contract_notice_days: 30, contract_notice_confirmed: true, applied_notice_days: 30, instructions: null, handover: [] };
    const c = { version_no: 1, proposed_last_day: "2027-03-31", terms };
    expect(caseNextStep(caseOf(c))).toContain("The employee accepts");
    expect(caseNextStep(caseOf({ ...c, employee_response: "accepted", response_current: false }))).toContain("The employee accepts");
    expect(caseNextStep(caseOf({ ...c, employee_response: "accepted_externally", response_current: true }))).toBe("HR schedules the end of employment.");
  });
  it("a non-renewal names HR's steps and stops at a changed contract", () => {
    const c = { kind: "non_renewal" as const, version_no: 1 };
    expect(caseNextStep(caseOf(c))).toContain("records how the non-renewal was communicated");
    expect(caseNextStep(caseOf({ ...c, status: "communicated" }))).toContain("on the record");
    expect(caseNextStep(caseOf({ ...c, contract_changed: true }))).toContain("The contract changed");
  });
});

describe("refusals", () => {
  it("a database without row 108 is said plainly; an internal error is never shown", () => {
    expect(notInstalled({ code: "PGRST202" })).toBe(true);
    expect(plainError({ code: "42883", message: "function does not exist" }, "x")).toBe(NOT_INSTALLED);
    expect(plainError({ code: "42501", message: "permission denied for table employment_cases" }, "Nothing was saved.")).toBe("Nothing was saved.");
    expect(plainError({ code: "23514", message: "Enter the first day actually worked again." }, "x")).toBe("Enter the first day actually worked again.");
  });
});

describe("the lifecycle action", () => {
  beforeEach(() => { rpc.mockReset(); revalidatePath.mockReset(); });
  const run = async (fields: Record<string, string>) => {
    const { lifecycleStep } = await import("@/lib/actions/lifecycle");
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return lifecycleStep({ error: null }, form);
  };
  const id = "3f0c8f0e-6f4a-4f0e-9a55-1d2b7c9a0001";

  it("sends a half-day return exactly as typed", async () => {
    rpc.mockResolvedValue({ error: null });
    const out = await run({ step: "reportReturn", requestId: id, firstDay: "2027-03-04", half: "1", note: "Back at the site" });
    expect(rpc).toHaveBeenCalledWith("lc_report_return", { p_request_id: id, p_first_day_back: "2027-03-04", p_half: true, p_note: "Back at the site" });
    expect(out.error).toBeNull();
    expect(revalidatePath).toHaveBeenCalledWith("/leave");
  });

  it("a button with no note field (Accept & confirm) still sends the answer", async () => {
    rpc.mockResolvedValue({ error: null });
    const out = await run({ step: "answer", caseId: id, rev: "3", answer: "accepted" });
    expect(out.error).toBeNull();
    expect(rpc).toHaveBeenCalledWith("lc_employee_answer", { p_case_id: id, p_expected_rev: 3, p_answer: "accepted", p_note: null });
  });

  it("a refusal keeps what was typed, says why and re-reads nothing", async () => {
    rpc.mockResolvedValue({ error: { code: "55000", message: "This changed since the page was opened. Reload it." } });
    const out = await run({ step: "withdraw", caseId: id, rev: "2", note: "I have changed my mind" });
    expect(out.error).toBe("This changed since the page was opened. Reload it.");
    expect(out.values?.note).toBe("I have changed my mind");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("an unknown step or a missing answer reaches no database function", async () => {
    expect((await run({ step: "nothing" })).error).toBeTruthy();
    expect((await run({ step: "decide", caseId: id, rev: "1", approve: "" })).error).toBe("Choose confirm or decline.");
    expect(rpc).not.toHaveBeenCalled();
  });
});
