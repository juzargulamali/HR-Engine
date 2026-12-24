import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const rpc = vi.fn();
let employeeRow: Record<string, unknown> | null;
let compRow: Record<string, unknown> | null;
let employeeError: { message: string } | null;
let compError: { message: string } | null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc,
    from: (table: string) => ({
      select: () => ({
        eq: (_c: string, _v: unknown) => ({
          maybeSingle: async () => (table === "employees" ? { data: employeeRow, error: employeeError } : { data: null, error: null }),
          eq: () => ({ maybeSingle: async () => ({ data: compRow, error: compError }) }),
        }),
      }),
    }),
  }),
}));
let grants: { role: string; companyId: string | null; countryCode: string | null }[] = [];
let sessionEmployeeId: string | null = null;   // HR Batch 1: set to the employee id to test a person acting on their OWN record
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", email: null, fullName: null, grants, employeeId: sessionEmployeeId }) }));

import { cancelScheduledChange, decidePayChange, recordEmploymentChange, withdrawPayChange } from "./employmentChanges";

const EMP = "11111111-1111-4111-8111-111111111111";
const CO = "22222222-2222-4222-8222-222222222222";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const hr = [{ role: "hr_admin", companyId: CO, countryCode: null }];
const finance = [{ role: "finance", companyId: CO, countryCode: null }];

const changeCalls = () => rpc.mock.calls.filter((c) => c[0] === "record_employment_change");
const DB_TODAY = day(0);   // the database's answer for the employee's own calendar day (a fixed stand-in: the real function reads the employee's country clock)
/** Answers by function name: the date helper says the employee's own day; the change says what it did. */
const answer = (change: unknown = { status: "applied", business_date: DB_TODAY }, error: { code?: string; message: string } | null = null) => (name: string) =>
  Promise.resolve(name === "hr_business_today" ? { data: DB_TODAY, error: null } : { data: error ? null : change, error });

beforeEach(() => {
  rpc.mockReset().mockImplementation(answer());
  employeeRow = { id: EMP, company_id: CO, country_code: "AE", job_title: "Technician", deleted_at: null };
  compRow = { base_salary: "5000", allowances: { other: 500 } };
  employeeError = null; compError = null; grants = hr; sessionEmployeeId = null;
});

describe("recordEmploymentChange", () => {
  it("a change dated today goes to the one database function, with today in the employee's country, and says it is in force", async () => {
    const r = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Lead", newBasicSalary: "6000", newOtherAllowance: "", note: "Review" }));
    expect(r.error).toBeNull();
    expect(r.saved).toMatchObject({ status: "applied" });
    expect(r.saved!.message).toMatch(/job title and pay are in force from today/);
    const [name, args] = rpc.mock.calls.find((c) => c[0] === "record_employment_change")!;
    expect(name).toBe("record_employment_change");
    expect(args).toMatchObject({ p_employee_id: EMP, p_job_title: "Lead", p_basic: 6000, p_other: null, p_note: "Review" });
    // The caller sends no "today": the database decides the cutoff from the employee's own country.
    expect(Object.keys(args).sort()).toEqual(["p_basic", "p_effective_date", "p_employee_id", "p_job_title", "p_note", "p_other"]);
  });

  it("asks the database for today in the employee's own country, and words the answer from what the database says it did, not from the browser's or server's clock", async () => {
    // Dated the database's today: said to be in force from today, whatever this machine's UTC day is.
    const r = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: DB_TODAY, newBasicSalary: "5200", note: "Annual review" }));
    expect(rpc).toHaveBeenCalledWith("hr_business_today", { p_country_code: "AE" });
    expect(r.saved).toMatchObject({ status: "applied" });
    expect(r.saved!.message).toMatch(/from today/);
    // If the database scheduled it, it is scheduled, even where the app's own pre-check had expected it to apply.
    rpc.mockImplementation(answer({ status: "scheduled", business_date: DB_TODAY }));
    const s = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: DB_TODAY, newBasicSalary: "5300", note: "Annual review" }));
    expect(s.saved).toMatchObject({ status: "scheduled" });
    expect(s.saved!.message).toMatch(/Scheduled/);
  });

  it("does not guess today when the database cannot say: nothing is saved", async () => {
    rpc.mockImplementation((name: string) => Promise.resolve(name === "hr_business_today" ? { data: null, error: { message: "down" } } : { data: { status: "applied" }, error: null }));
    const r = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Lead" }));
    expect(r.error).toMatch(/Nothing was saved/);
    expect(rpc.mock.calls.some((c) => c[0] === "record_employment_change")).toBe(false);
  });

  it("a later date is reported as scheduled: nothing changes until it", async () => {
    rpc.mockImplementation(answer({ status: "scheduled", business_date: DB_TODAY }));
    const r = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(40), newBasicSalary: "6500", note: "Annual review" }));
    expect(r.saved).toMatchObject({ status: "scheduled" });
    expect(r.saved!.message).toMatch(/Scheduled.*nothing changes until then/);
  });

  it("says in words, without calling the database, that nothing changed or the date is missing", async () => {
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Technician" }))).error).toMatch(/Nothing changed/);
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: "", newJobTitle: "Lead" }))).error).toMatch(/date/);
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: "nope", effectiveDate: day(0), newJobTitle: "Lead" }))).error).toBeTruthy();
    expect(rpc.mock.calls.some((c) => c[0] === "record_employment_change")).toBe(false);
  });

  it("Finance may change pay dated today, but not the title and not a later date", async () => {
    grants = finance;
    // CHANGED (HR Batch 1 round 2, Q24). Before: Finance's pay change carried no note (p_note was always null for Finance). Now a pay change
    // carries its reason for the second person who approves it, whoever prepares it.
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newBasicSalary: "5200", note: "Agreed in the April review" }))).error).toBeNull();
    expect(changeCalls()[0]![1]).toMatchObject({ p_note: "Agreed in the April review" });
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Boss" }))).error).toMatch(/Only an HR Admin can change the job title/);
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(9), newBasicSalary: "5300", note: "Agreed in the April review" }))).error).toMatch(/Only an HR Admin can schedule/);
    expect(changeCalls()).toHaveLength(1);
  });

  it("refuses someone with no role for this company before asking the database", async () => {
    grants = [{ role: "hr_admin", companyId: "33333333-3333-4333-8333-333333333333", countryCode: null }];
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Lead" }))).error).toMatch(/not allowed/);
    expect(changeCalls()).toHaveLength(0);
  });

  it("an employee that cannot be read says nothing was saved and does not write; a failed pay read withholds the change", async () => {
    employeeRow = null;
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Lead" }))).error).toMatch(/cannot see/);
    employeeRow = { id: EMP, company_id: CO, country_code: "AE", job_title: "Technician", deleted_at: null };
    compError = { message: "down" };
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Lead" }))).error).toMatch(/Nothing was saved/);
    expect(changeCalls()).toHaveLength(0);
  });

  it("shows the database's own sentence for a refusal, never a raw error, and says all-or-nothing on an unexpected failure", async () => {
    rpc.mockImplementation(answer(null, { code: "22023", message: "The change cannot take effect before the hire date (2024-01-01)." }));
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(-5), newJobTitle: "Lead" }))).error).toMatch(/hire date/);
    rpc.mockImplementation(answer(null, { code: "XX000", message: "relation \"compensation_details\" blew up" }));
    const r = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Lead" }));
    expect(r.error).toMatch(/saved together or not at all/);
    expect(r.error).not.toMatch(/blew up/);
    expect(r.saved).toBeUndefined();
    rpc.mockImplementation(answer(null, { code: "PGRST202", message: "no function" }));
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Lead" }))).error).toMatch(/not installed/);
  });
});

describe("cancelScheduledChange", () => {
  const EVENT = "44444444-4444-4444-8444-444444444444";
  it("sends only the event to the database function, whose own check is the boundary, and shows its sentence for a refusal", async () => {
    const ok = await cancelScheduledChange({ error: null }, fd({ eventId: EVENT, employeeId: EMP }));
    expect(ok.error).toBeNull();
    expect(rpc).toHaveBeenCalledWith("dismiss_employment_change", { p_event_id: EVENT });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "You are not allowed to cancel this change." } });
    expect((await cancelScheduledChange({ error: null }, fd({ eventId: EVENT, employeeId: EMP }))).error).toMatch(/not allowed to cancel/);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "This change is already in force, so it cannot be cancelled. Record a new change instead." } });
    expect((await cancelScheduledChange({ error: null }, fd({ eventId: EVENT, employeeId: EMP }))).error).toMatch(/already in force/);
  });
  it("never shows a raw error, says nothing was changed, and refuses a malformed id without calling the database", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "boom internal" } });
    const r = await cancelScheduledChange({ error: null }, fd({ eventId: EVENT, employeeId: EMP }));
    expect(r.error).toMatch(/Nothing was changed/);
    expect(r.error).not.toMatch(/boom/);
    rpc.mockClear();
    expect((await cancelScheduledChange({ error: null }, fd({ eventId: "nope", employeeId: EMP }))).error).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("a person's own record (HR Batch 1)", () => {
  it("an HR Admin, a Finance holder and a person with both are refused on their own record before any database call, with the same sentence", async () => {
    sessionEmployeeId = EMP;
    for (const g of [hr, finance, [...hr, ...finance]]) {
      grants = g;
      const r = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "", newBasicSalary: "9000", newOtherAllowance: "", note: "" }));
      expect(r.error).toMatch(/You cannot change your own job or pay/);
      expect(r.error).toMatch(/ask for a correction from your own record/);
      expect(r.saved ?? null).toBeNull();
    }
    expect(changeCalls()).toHaveLength(0);
  });

  it("when the database refuses (a path the pre-check did not see), its sentence is shown and nothing is reported as saved", async () => {
    rpc.mockImplementation(answer(null, { code: "42501", message: "You cannot record, schedule or cancel a job or pay change on your own record. Another authorised person must do it. You can ask for a correction from your own record." }));
    const r = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "", newBasicSalary: "9000", newOtherAllowance: "", note: "Annual review" }));
    expect(r.error).toMatch(/on your own record/);
    expect(r.saved ?? null).toBeNull();
    const c = await cancelScheduledChange({ error: null }, fd({ eventId: "44444444-4444-4444-8444-444444444444", employeeId: EMP }));
    expect(c.error).toMatch(/on your own record/);
  });
});

// HR Batch 1 round 2 (Q24): a pay change is prepared by one authorised person and approved by another.
describe("a pay change waits for a second authorised person", () => {
  const APPROVAL = "55555555-5555-4555-8555-555555555555";

  it("a pay change needs its reason before the database is asked; a title-only change and a first salary do not", async () => {
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newBasicSalary: "5200" }))).error).toMatch(/Enter the reason for the pay change/);
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newBasicSalary: "5200", note: "ok" }))).error).toMatch(/Enter the reason for the pay change/);
    expect(changeCalls()).toHaveLength(0);
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newJobTitle: "Lead" }))).error).toBeNull();
    compRow = null;
    expect((await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newBasicSalary: "4000" }))).error).toBeNull();
    expect(changeCalls()).toHaveLength(2);
  });

  it("says it was sent for approval, that nothing has changed, and who can approve it", async () => {
    rpc.mockImplementation(answer({ status: "awaiting_approval", business_date: DB_TODAY, approvers: ["Fictional Finance", "Fictional Second HR"], resolvers: ["Fictional Admin"] }));
    const r = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newBasicSalary: "5200", note: "Annual review" }));
    expect(r.error).toBeNull();
    expect(r.saved!.status).toBe("awaiting_approval");
    expect(r.saved!.message).toMatch(/^Sent for approval\. Nothing has changed yet/);
    expect(r.saved!.message).toContain("Fictional Finance, Fictional Second HR");
    expect(r.saved!.message).not.toMatch(/in force/);
  });

  it("with nobody else able to approve, says so and names who can resolve it", async () => {
    rpc.mockImplementation(answer({ status: "awaiting_approval", business_date: DB_TODAY, approvers: [], resolvers: ["Fictional Admin"] }));
    const r = await recordEmploymentChange({ error: null }, fd({ employeeId: EMP, effectiveDate: day(0), newBasicSalary: "5200", note: "Annual review" }));
    expect(r.saved!.message).toMatch(/nobody else can approve it for this company yet, so nothing has changed/);
    expect(r.saved!.message).toContain("A System Administrator (Fictional Admin) can give the HR Admin or Finance role for this company to a named alternate in People & Access, HR roles.");
  });

  it("the second person approves or declines through the one database function; declining needs a reason; a refusal is shown in the database's words", async () => {
    expect((await decidePayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP, decision: "declined", note: "" }))).error).toMatch(/reason for declining/);
    expect((await decidePayChange({ error: null }, fd({ approvalId: "nope", employeeId: EMP, decision: "approved" }))).error).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { result: "approved_in_force" }, error: null });
    expect((await decidePayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP, decision: "approved", note: "" }))).saved).toBe("Approved. The change is now in force.");
    expect(rpc).toHaveBeenLastCalledWith("decide_pay_change", { p_approval_id: APPROVAL, p_decision: "approved", p_note: null });
    rpc.mockResolvedValueOnce({ data: { result: "approved_scheduled" }, error: null });
    expect((await decidePayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP, decision: "approved" }))).saved).toMatch(/stays scheduled/);
    rpc.mockResolvedValueOnce({ data: { result: "already_decided" }, error: null });
    expect((await decidePayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP, decision: "approved" }))).saved).toMatch(/already decided/);
    rpc.mockResolvedValueOnce({ data: { result: "declined" }, error: null });
    expect((await decidePayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP, decision: "declined", note: "The letter says 5,100." }))).saved).toMatch(/^Declined\. Nothing was changed/);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "You prepared this pay change, so you cannot approve or decline it. A second authorised person must. You can withdraw it." } });
    const refused = await decidePayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP, decision: "approved" }));
    expect(refused.error).toMatch(/You prepared this pay change/);
    expect(refused.saved ?? null).toBeNull();
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "relation pay_change_approvals" } });
    expect((await decidePayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP, decision: "approved" }))).error).toBe("Couldn’t save the decision. Nothing was changed. Try again.");
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "not found" } });
    expect((await decidePayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP, decision: "approved" }))).error).toMatch(/not installed in this environment yet/);
  });

  it("the preparer withdraws through the one database function, and a refusal is shown", async () => {
    expect((await withdrawPayChange({ error: null }, fd({ approvalId: "nope", employeeId: EMP }))).error).toMatch(/which pay change to withdraw/);
    rpc.mockResolvedValueOnce({ data: { result: "withdrawn" }, error: null });
    expect((await withdrawPayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP }))).saved).toBe("Withdrawn. Nothing was changed.");
    expect(rpc).toHaveBeenLastCalledWith("withdraw_pay_change", { p_approval_id: APPROVAL });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "You can only withdraw a pay change you prepared." } });
    expect((await withdrawPayChange({ error: null }, fd({ approvalId: APPROVAL, employeeId: EMP }))).error).toMatch(/only withdraw a pay change you prepared/);
  });
});
