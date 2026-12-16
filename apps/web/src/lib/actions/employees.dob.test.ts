import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));

// A recorder in place of the Supabase client: every call that reaches the database is appended to `calls` IN ORDER, so the tests can assert both what was written and when.
type Result = { data?: unknown; error?: { code?: string; message: string } | null };
type Call = { kind: "rpc"; name: string; args: Record<string, unknown> } | { kind: "update"; table: string; payload: Record<string, unknown>; eqColumn: string; eqValue: unknown } | { kind: "select"; table: string; columns: string };
const calls: Call[] = [];
let rpcResults: Record<string, Result> = {};
let updateResult: Result = { error: null };
let lookupResult: Result = { data: { country_code: "AE", hire_date: "2024-01-01" }, error: null };

function from(table: string) {
  let pending: { payload: Record<string, unknown> } | null = null;
  const q: Record<string, unknown> = {};
  q.select = (columns: string) => { calls.push({ kind: "select", table, columns }); return q; };
  q.single = async () => lookupResult;
  q.update = (payload: Record<string, unknown>) => { pending = { payload }; return q; };
  q.eq = (column: string, value: unknown) => {
    if (!pending) return q; // the select chain: .select().eq().single()
    calls.push({ kind: "update", table, payload: pending.payload, eqColumn: column, eqValue: value });
    return Promise.resolve(updateResult);
  };
  return q;
}
const rpc = async (name: string, args: Record<string, unknown>): Promise<Result> => {
  calls.push({ kind: "rpc", name, args });
  return rpcResults[name] ?? { data: null, error: null };
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from, rpc }) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "user-1", grants: [], employeeId: null }) }));

import { updateEmployee, updateOwnContactInfo } from "./employees";

const EMP = "22222222-2222-4222-8222-222222222222";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const PRIVATE_ROW = { data: [{ personal_email: null, phone: null, date_of_birth: "1990-01-01" }], error: null };

const updates = () => calls.filter((c): c is Extract<Call, { kind: "update" }> => c.kind === "update");
const rpcs = (name: string) => calls.filter((c) => c.kind === "rpc" && c.name === name);
const order = () => calls.filter((c) => c.kind !== "select").map((c) => (c.kind === "rpc" ? `rpc:${c.name}` : `update:${c.table}`));

beforeEach(() => {
  calls.length = 0;
  rpcResults = { employee_private_fields: PRIVATE_ROW };
  updateResult = { error: null };
  lookupResult = { data: { country_code: "AE", hire_date: "2024-01-01" }, error: null };
});

// Both save paths of updateEmployee: a plain update, and the terminated path (terminate_employee first, then a second ordinary update for the other fields).
const PATHS = [
  { name: "non-terminated update", status: "active", fieldsUpdateIndex: 0, expectedOrderOnSuccess: (dob: boolean) => [...(dob ? ["rpc:employee_private_fields"] : []), "update:employees"] },
  { name: "terminated status path", status: "terminated", fieldsUpdateIndex: 0, expectedOrderOnSuccess: (dob: boolean) => [...(dob ? ["rpc:employee_private_fields"] : []), "rpc:terminate_employee", "update:employees"] },
] as const;

describe.each(PATHS)("updateEmployee: $name", (path) => {
  const run = (o: Record<string, string>) => updateEmployee({ error: null }, fd({ employeeId: EMP, employmentStatus: path.status, ...o }));
  const written = () => updates()[path.fieldsUpdateIndex]?.payload;

  it("(1) the reader errors: an error is returned, nothing is updated and terminate_employee is never called (the reader is the first and only call)", async () => {
    rpcResults.employee_private_fields = { data: null, error: { code: "42883", message: "function does not exist" } };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03" });
    expect(r.error).toMatch(/nothing was saved/);
    expect(updates()).toHaveLength(0);
    expect(rpcs("terminate_employee")).toHaveLength(0);
    expect(order()).toEqual(["rpc:employee_private_fields"]);
  });

  it("(1b) the reader errors on a clear request too: same refusal, nothing written", async () => {
    rpcResults.employee_private_fields = { data: null, error: { message: "boom" } };
    const r = await run({ dobIncluded: "1", dobClear: "1" });
    expect(r.error).toMatch(/nothing was saved/);
    expect(order()).toEqual(["rpc:employee_private_fields"]);
  });

  it("(2) the reader returns an empty array (not authorised) with dobIncluded=1 and a date: error, no write at all, no termination", async () => {
    rpcResults.employee_private_fields = { data: [], error: null };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03" });
    expect(r.error).toMatch(/nothing was saved/);
    expect(updates()).toHaveLength(0);
    expect(rpcs("terminate_employee")).toHaveLength(0);
    expect(order()).toEqual(["rpc:employee_private_fields"]);
  });

  it("(2b) a null reader result is treated as not authorised as well", async () => {
    rpcResults.employee_private_fields = { data: null, error: null };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03" });
    expect(r.error).toMatch(/nothing was saved/);
    expect(updates()).toHaveLength(0);
  });

  it("(3) dobIncluded missing (a stale form) with a date present: the payload has NO date_of_birth key, and the reader is not even asked", async () => {
    const r = await run({ dateOfBirth: "1991-02-03" });
    expect(r.error).toBeNull();
    expect(written()).toBeDefined();
    expect(written()).not.toHaveProperty("date_of_birth");
    expect(rpcs("employee_private_fields")).toHaveLength(0);
    expect(order()).toEqual(path.expectedOrderOnSuccess(false));
  });

  it("(3b) dobIncluded missing and dobClear=1 (a hand-made post): still no date_of_birth key", async () => {
    await run({ dobClear: "1" });
    expect(written()).not.toHaveProperty("date_of_birth");
  });

  it("(4) dobIncluded=1 with a blank date and no dobClear: no date_of_birth key (a blank alone never erases)", async () => {
    const r = await run({ dobIncluded: "1", dateOfBirth: "" });
    expect(r.error).toBeNull();
    expect(written()).not.toHaveProperty("date_of_birth");
    expect(order()).toEqual(path.expectedOrderOnSuccess(false));
  });

  it("(5) authorised and a valid date: the payload holds exactly that date, after the reader answered", async () => {
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03" });
    expect(r.error).toBeNull();
    expect(written()).toHaveProperty("date_of_birth", "1991-02-03");
    expect(rpcs("employee_private_fields")[0]).toMatchObject({ args: { p_employee_id: EMP } });
    expect(order()).toEqual(path.expectedOrderOnSuccess(true));
  });

  it("(5b) the reader is asked about the posted employee id and the date is trimmed", async () => {
    await run({ dobIncluded: "1", dateOfBirth: " 1991-02-03 " });
    expect(written()).toHaveProperty("date_of_birth", "1991-02-03");
  });

  it("(6) authorised and dobClear=1: date_of_birth is null (and any posted date is ignored)", async () => {
    const r = await run({ dobIncluded: "1", dobClear: "1", dateOfBirth: "1991-02-03" });
    expect(r.error).toBeNull();
    expect(written()).toHaveProperty("date_of_birth", null);
    expect(order()).toEqual(path.expectedOrderOnSuccess(true));
  });

  it("(7) an invalid date string: error, no write, no reader call, no termination", async () => {
    for (const bad of ["not-a-date", "03/02/1991", "1991-2-3", "1991-02-03T00:00:00"]) {
      calls.length = 0;
      const r = await run({ dobIncluded: "1", dateOfBirth: bad });
      expect(r.error, bad).toBe("Enter the date of birth as a valid date.");
      expect(calls.filter((c) => c.kind !== "select"), bad).toHaveLength(0);
    }
  });

  it("(8) an unrelated HR edit (job title only) never carries date_of_birth and never calls the reader", async () => {
    const r = await run({ jobTitle: "Analyst" });
    expect(r.error).toBeNull();
    expect(written()).toMatchObject({ job_title: "Analyst" });
    expect(written()).not.toHaveProperty("date_of_birth");
    expect(rpcs("employee_private_fields")).toHaveLength(0);
    expect(order()).toEqual(path.expectedOrderOnSuccess(false));
  });

  it("the form flag alone never authorises: with dobIncluded=1 and a date the write happens only because the reader answered a row", async () => {
    rpcResults.employee_private_fields = { data: [], error: null };
    await run({ dobIncluded: "1", dateOfBirth: "1991-02-03" });
    expect(updates()).toHaveLength(0);
    calls.length = 0;
    rpcResults.employee_private_fields = PRIVATE_ROW;
    await run({ dobIncluded: "1", dateOfBirth: "1991-02-03" });
    expect(written()).toHaveProperty("date_of_birth", "1991-02-03");
  });
});

describe("updateEmployee: terminated path details", () => {
  const run = (o: Record<string, string>) => updateEmployee({ error: null }, fd({ employeeId: EMP, employmentStatus: "terminated", ...o }));

  it("calls terminate_employee with the employee and the posted termination date, only after the reader succeeded", async () => {
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", terminationDate: "2026-12-31" });
    expect(r.error).toBeNull();
    expect(rpcs("terminate_employee")).toEqual([{ kind: "rpc", name: "terminate_employee", args: { p_employee_id: EMP, p_termination_date: "2026-12-31" } }]);
    expect(order()).toEqual(["rpc:employee_private_fields", "rpc:terminate_employee", "update:employees"]);
  });

  it("defaults the termination date to the employee's own business-local day when left blank", async () => {
    await run({});
    const [t] = rpcs("terminate_employee");
    expect(t).toMatchObject({ args: { p_employee_id: EMP } });
    expect(String((t as Extract<Call, { kind: "rpc" }>).args.p_termination_date)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("a failed termination stops before the second update, so the birth date is not written either", async () => {
    rpcResults.terminate_employee = { data: null, error: { message: "cannot terminate" } };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03" });
    expect(r.error).toBe("cannot terminate");
    expect(updates()).toHaveLength(0);
    expect(order()).toEqual(["rpc:employee_private_fields", "rpc:terminate_employee"]);
  });

  it("an employee lookup failure stops before terminate_employee", async () => {
    lookupResult = { data: null, error: { message: "lookup failed" } };
    const r = await run({});
    expect(r.error).toBe("lookup failed");
    expect(rpcs("terminate_employee")).toHaveLength(0);
    expect(updates()).toHaveLength(0);
  });
});

describe("updateOwnContactInfo", () => {
  const run = (o: Record<string, string>) => updateOwnContactInfo({ error: null }, fd({ employeeId: EMP, ...o }));
  const payload = () => updates()[0]?.payload;

  it("a field that was not submitted (no phone in the form) is left out of the payload", async () => {
    const r = await run({ personalEmail: "person@example.invalid" });
    expect(r.error).toBeNull();
    expect(payload()).toEqual({ personal_email: "person@example.invalid" });
    expect(payload()).not.toHaveProperty("phone");
  });

  it("a field that was not submitted (no personalEmail in the form) is left out of the payload", async () => {
    await run({ phone: "+000 000 0001" });
    expect(payload()).toEqual({ phone: "+000 000 0001" });
  });

  it("a submitted blank is the person clearing it: null", async () => {
    await run({ phone: "", personalEmail: "" });
    expect(payload()).toEqual({ personal_email: null, phone: null });
  });

  it("a submitted blank phone with an e-mail present clears only the phone", async () => {
    await run({ phone: "", personalEmail: "person@example.invalid" });
    expect(payload()).toEqual({ personal_email: "person@example.invalid", phone: null });
  });

  it("both present: both written, and never a date_of_birth, and no reader call", async () => {
    await run({ phone: "+000 000 0001", personalEmail: "person@example.invalid", dateOfBirth: "1991-02-03", dobIncluded: "1" });
    expect(payload()).toEqual({ personal_email: "person@example.invalid", phone: "+000 000 0001" });
    expect(rpcs("employee_private_fields")).toHaveLength(0);
    expect(updates()[0]).toMatchObject({ table: "employees", eqColumn: "id", eqValue: EMP });
  });

  it("neither submitted: an empty payload is sent (the database decides), never a null", async () => {
    await run({});
    expect(payload()).toEqual({});
  });

  it("an invalid e-mail is refused before any write", async () => {
    const r = await run({ personalEmail: "not-an-email" });
    expect(r.error).toBeTruthy();
    expect(updates()).toHaveLength(0);
  });

  it("a database refusal is reported as is", async () => {
    updateResult = { error: { message: "permission denied" } };
    expect((await run({ phone: "1" })).error).toBe("permission denied");
  });
});
