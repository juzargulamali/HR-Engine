import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/email/leave-notifications", () => ({ notifyLeaveSubmitted: vi.fn() }));
vi.mock("./approvals", () => ({ resolveInitialApprover: vi.fn(async () => ({})) }));

let tables: Record<string, FakeResult | (() => FakeResult)> = {};
const rpc = vi.fn(async (..._a: unknown[]) => ({ data: "lr-1", error: null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...fakeSupabase(tables), rpc: (...a: unknown[]) => rpc(...a) }) }));

import { submitLeaveRequest } from "./leave";

const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.append(k, v);
  return f;
};
const form = { leaveTypeCode: "annual", startDate: "2026-12-01", endDate: "2026-12-02" };

// The clock is fixed (HR Batch 1 round 2, Q12): a request for dates that have already begun now needs a reason, so "today" must not drift past the fixture dates.
afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-20T08:00:00Z"));
  rpc.mockClear();
  tables = {
    employees: row({ id: "e1", company_id: "c1", country_code: "AE", manager_id: null, first_name: "A", last_name: "K" }),
    countries: row({ week_start_day: 1, working_weekdays: [1, 2, 3, 4, 5] }),
    policy_versions: rows([{ id: "v1", status: "active", effective_from: "2020-01-01", effective_to: null, version_no: 1, payload: null }]),
    policy_leave_types: rows([{ leave_type_code: "annual" }]),
    leave_requests: rows([]),
    public_holidays: rows([]),
  };
});

describe("submitLeaveRequest reads", () => {
  it("a failed policy read says it could not be checked, not that HR has not activated a policy", async () => {
    tables = { ...tables, policy_versions: failing() };
    const r = await submitLeaveRequest({ error: null }, fd(form));
    expect(r.error).toBe("Could not check your leave policy, try again.");
    expect(r.error).not.toMatch(/HR Admin/);
  });
  it("a successful read with no active policy still names HR", async () => {
    tables = { ...tables, policy_versions: rows([]) };
    expect((await submitLeaveRequest({ error: null }, fd(form))).error).toMatch(/ask HR Admin to activate one/);
  });
  it("a failed leave-type, overlap or holiday read stops the submit with a plain reason", async () => {
    tables = { ...tables, policy_leave_types: failing() };
    expect((await submitLeaveRequest({ error: null }, fd(form))).error).toMatch(/Could not check your leave policy/);
    tables = { ...tables, policy_leave_types: rows([{ leave_type_code: "annual" }]), leave_requests: failing() };
    expect((await submitLeaveRequest({ error: null }, fd(form))).error).toMatch(/Could not check your existing leave requests/);
    tables = { ...tables, leave_requests: rows([]), public_holidays: failing() };
    expect((await submitLeaveRequest({ error: null }, fd(form))).error).toMatch(/Could not check the public holidays/);
  });
  it("a failed employee read is not 'no employee record'", async () => {
    tables = { ...tables, employees: failing() };
    expect((await submitLeaveRequest({ error: null }, fd(form))).error).toMatch(/Could not check your employee record/);
  });
});

// HR Batch 1 round 2 (owner answer Q12): "Allow short, same-day and urgent requests. Allow a reasoned correction up to seven calendar days back. HR handles older requests."
describe("submitLeaveRequest and dates that have already begun (Q12)", () => {
  const sent = () => rpc.mock.calls.filter((c) => c[0] === "submit_leave_request");
  // A holiday calendar exists for the year (a fictional date outside the requests), so the day count is not what stops these.
  beforeEach(() => { tables = { ...tables, public_holidays: { data: [], error: null, count: 1 } }; });
  it("a request starting today, with no reason, is sent: an urgent request is never held back", async () => {
    await submitLeaveRequest({ error: null }, fd({ leaveTypeCode: "annual", startDate: "2026-11-20", endDate: "2026-11-20" }));
    expect(sent()).toHaveLength(1);
  });
  it("yesterday with no reason: refused with the reason for it, and nothing reaches the database", async () => {
    const r = await submitLeaveRequest({ error: null }, fd({ leaveTypeCode: "annual", startDate: "2026-11-19", endDate: "2026-11-19" }));
    expect(r.error).toBe("These dates have already begun, so the request needs a reason. Add the reason, then send it again. Nothing was sent.");
    expect(rpc).not.toHaveBeenCalled();
    const blank = await submitLeaveRequest({ error: null }, fd({ leaveTypeCode: "annual", startDate: "2026-11-19", endDate: "2026-11-19", reason: "   " }));
    expect(blank.error).toMatch(/needs a reason/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("seven days back with a reason is sent as an ordinary request, with the reason", async () => {
    await submitLeaveRequest({ error: null }, fd({ leaveTypeCode: "annual", startDate: "2026-11-13", endDate: "2026-11-13", reason: "Was unwell and could not ask" }));
    expect(sent()).toHaveLength(1);
    expect(sent()[0]![1]).toMatchObject({ p_start_date: "2026-11-13", p_reason: "Was unwell and could not ask" });
  });
  it("more than seven days back is NOT refused: with a reason it is recorded like any request (the HR work list picks it up); without one it asks for the reason", async () => {
    expect((await submitLeaveRequest({ error: null }, fd({ leaveTypeCode: "annual", startDate: "2026-11-02", endDate: "2026-11-02" }))).error).toMatch(/needs a reason/);
    expect(rpc).not.toHaveBeenCalled();
    await submitLeaveRequest({ error: null }, fd({ leaveTypeCode: "annual", startDate: "2026-11-02", endDate: "2026-11-02", reason: "Travel delay, agreed by phone" }));
    expect(sent()).toHaveLength(1);
    expect(sent()[0]![1]).toMatchObject({ p_start_date: "2026-11-02", p_reason: "Travel delay, agreed by phone" });
  });
  it("the day is the person's own calendar day: late evening UTC is already tomorrow in the UAE", async () => {
    vi.setSystemTime(new Date("2026-11-20T21:30:00Z")); // 01:30 on 21 Nov in Dubai
    expect((await submitLeaveRequest({ error: null }, fd({ leaveTypeCode: "annual", startDate: "2026-11-20", endDate: "2026-11-20" }))).error).toMatch(/needs a reason/);
    expect(rpc).not.toHaveBeenCalled();
  });
});

// OPEN WORK, stated rather than built (HR Batch 1 round 2): one request cannot yet carry both an advance of Annual Leave and a Recovery Leave exception.
describe("submitLeaveRequest: an advance and a Recovery Leave exception on one request", () => {
  it("is refused in plain words before anything reaches the database, and says what the person can do", async () => {
    tables = { ...tables, public_holidays: { data: [], error: null, count: 1 } };
    const r = await submitLeaveRequest({ error: null }, fd({ leaveTypeCode: "annual", startDate: "2026-12-01", endDate: "2026-12-02", confirmAdvance: "true", exceptionReason: "Fictional project close" }));
    expect(r.error).toBe("This request asks for both an advance of Annual Leave and a Recovery Leave exception, and one request cannot carry both. Nothing was sent. Shorten it, or split the dates into two requests, or speak to HR.");
    expect(rpc).not.toHaveBeenCalled();
  });
});
