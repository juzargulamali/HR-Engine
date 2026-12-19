import { describe, expect, it } from "vitest";
import { makeFacts } from "./leaveBalanceFixtures";
import { idsWithStatus, readAutomationStatus, readBalanceStatuses, readLeaveBalanceFacts, rowOverall, type BalanceStatusRow, type RpcClient } from "./leaveBalanceData";

// MOCKED: the supabase client's rpc(); the real functions are the database's.
const rpc = (data: unknown, error: { message: string } | null = null, calls: { name: string; args: unknown }[] = []): RpcClient => ({ rpc: async (name, args) => { calls.push({ name, args }); return { data, error }; } });
const row = (id: string, annual: BalanceStatusRow["annual_status"], recovery: BalanceStatusRow["recovery_status"]): BalanceStatusRow => ({ employee_id: id, company_id: "c1", annual_status: annual, annual_reason: null, recovery_status: recovery, recovery_reason: null, annual_confirmed_through: null, recovery_confirmed_through: null, hire_date: "2024-01-01", country_code: "AE" });

describe("readLeaveBalanceFacts", () => {
  it("passes the employee and an optional date to hr_leave_balance_facts", async () => {
    const calls: { name: string; args: unknown }[] = [];
    const r = await readLeaveBalanceFacts(rpc(makeFacts(), null, calls), "e1", "2026-12-01");
    expect(r.facts?.evidence_token).toBe("tok-1");
    expect(calls[0]).toEqual({ name: "hr_leave_balance_facts", args: { p_employee_id: "e1", p_confirmed_through: "2026-12-01" } });
    await readLeaveBalanceFacts(rpc(makeFacts(), null, calls), "e1", "bad");
    expect(calls[1]!.args).toEqual({ p_employee_id: "e1", p_confirmed_through: null });
  });
  it("a failed or malformed read is an error and no facts, never zero", async () => {
    expect(await readLeaveBalanceFacts(rpc(null, { message: "boom" }), "e1")).toEqual({ facts: null, error: "Could not load the leave balances." });
    expect((await readLeaveBalanceFacts(rpc({ employee: {} }), "e1")).facts).toBeNull();
    expect((await readLeaveBalanceFacts({ rpc: async () => { throw new Error("x"); } }, "e1")).facts).toBeNull();
  });
});

describe("readBalanceStatuses / idsWithStatus (the directory filter's source)", () => {
  it("every eligible employee is present, and the filter picks by combined status", async () => {
    const r = await readBalanceStatuses(rpc([row("a", "confirmed", "confirmed"), row("b", "pending", "pending"), row("c", "confirmed", "pending"), row("d", "needs_review", "confirmed")]));
    expect(r.byEmployee!.size).toBe(4);
    expect(idsWithStatus(r.byEmployee!, "confirmed")).toEqual(["a"]);
    expect(idsWithStatus(r.byEmployee!, "pending").sort()).toEqual(["b", "c"]);
    expect(idsWithStatus(r.byEmployee!, "needs_review")).toEqual(["d"]);
    expect(rowOverall(row("x", "pending", "needs_review"))).toBe("needs_review");
  });
  it("an error or an unknown status is a failed read (null map), not an empty list", async () => {
    expect((await readBalanceStatuses(rpc(null, { message: "boom" }))).byEmployee).toBeNull();
    expect((await readBalanceStatuses(rpc([row("a", "weird" as never, "pending")]))).byEmployee).toBeNull();
    expect((await readBalanceStatuses(rpc({ not: "an array" }))).error).toMatch(/Could not load/);
  });
  it("scopes by company when asked", async () => {
    const calls: { name: string; args: unknown }[] = [];
    await readBalanceStatuses(rpc([], null, calls), "c9");
    expect(calls[0]).toEqual({ name: "hr_leave_balance_status", args: { p_company_id: "c9" } });
  });
});

describe("readAutomationStatus", () => {
  it("reads the jobs, or says it could not load", async () => {
    expect((await readAutomationStatus(rpc([{ job_key: "leave_accrual", enabled: false }]))).jobs).toHaveLength(1);
    expect(await readAutomationStatus(rpc(null, { message: "boom" }))).toEqual({ jobs: null, error: "Could not load the automation status." });
  });
});
