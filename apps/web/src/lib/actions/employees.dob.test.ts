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
let lookupResult: Result = { data: { employment_status: "active" }, error: null };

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

// NOTE: a mocked success here proves the ORDER of the calls and the PAYLOADS only. It does NOT prove transaction safety: the real save is two separate database steps (the birth date
// through employee_set_date_of_birth, then the rest), and the real database behaviour is proved by packages/rls-tests/test/employee_dob_hr_only.rls.test.ts and the API checks.

const EMP = "22222222-2222-4222-8222-222222222222";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };

const updates = () => calls.filter((c): c is Extract<Call, { kind: "update" }> => c.kind === "update");
const rpcs = (name: string) => calls.filter((c): c is Extract<Call, { kind: "rpc" }> => c.kind === "rpc" && c.name === name);
const order = () => calls.filter((c) => c.kind !== "select").map((c) => (c.kind === "rpc" ? `rpc:${c.name}` : `update:${c.table}`));
const sideEffects = () => calls.filter((c) => c.kind !== "select");
const NOTE = "The date of birth was saved, but the rest of the edit was not: ";
const DOB = "employee_set_date_of_birth";

beforeEach(() => {
  calls.length = 0;
  rpcResults = { [DOB]: { data: "updated", error: null } };
  updateResult = { error: null };
  lookupResult = { data: { employment_status: "active" }, error: null };
});

// The second path was "status terminated → terminate_employee" before HR Batch 1 (the PEOPLE-01 defect: every save of a leaver's profile called it). Ending employment is now its own step,
// so the two paths are a person still employed and a person who has already left (whose form posts no status); neither may ever call terminate_employee.
const PATHS = [
  { name: "non-terminated update", status: "active", stored: "active", after: [] as string[], tail: ["update:employees"] },
  { name: "a person who has already left", status: "", stored: "terminated", after: [] as string[], tail: ["update:employees"] },
] as const;

describe.each(PATHS)("updateEmployee: $name", (path) => {
  beforeEach(() => { lookupResult = { data: { employment_status: path.stored }, error: null }; });
  const run = (o: Record<string, string>) => updateEmployee({ error: null }, fd({ employeeId: EMP, ...(path.status ? { employmentStatus: path.status } : {}), ...o }));
  const written = () => updates()[0]?.payload;
  const okOrder = (dob: boolean) => [...(dob ? [`rpc:${DOB}`] : []), ...path.after, ...path.tail];

  it("impossible dates are rejected BEFORE any side effect (no rpc, no update, so no termination can start)", async () => {
    for (const bad of ["2027-02-29", "2026-04-31", "2026-13-01", "2026-02-30", "1991-00-10", "not-a-date", "03/02/1991", "1991-2-3", "1991-02-03T00:00:00"]) {
      calls.length = 0;
      const r = await run({ dobIncluded: "1", dateOfBirth: bad, dobExpected: "1990-05-17" });
      expect(r.error, bad).toBe("Enter the date of birth as a real calendar date.");
      expect(sideEffects(), bad).toHaveLength(0);
      expect(rpcs("terminate_employee"), bad).toHaveLength(0);
    }
  });

  it("an impossible dobExpected is rejected before any side effect", async () => {
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "2027-02-29" });
    expect(r.error).toMatch(/Reload the page/);
    expect(sideEffects()).toHaveLength(0);
  });

  it("a valid leap day reaches the compare-and-set rpc, and the ordinary update follows it", async () => {
    const r = await run({ dobIncluded: "1", dateOfBirth: "2028-02-29", dobExpected: "1990-05-17" });
    expect(r.error).toBeNull();
    expect(rpcs(DOB)[0]).toEqual({ kind: "rpc", name: DOB, args: { p_employee_id: EMP, p_expected: "1990-05-17", p_new: "2028-02-29" } });
    expect(order()).toEqual(okOrder(true));
  });

  it("a blank date without dobClear: no rpc, and the update payload never contains date_of_birth", async () => {
    const r = await run({ dobIncluded: "1", dateOfBirth: "", dobExpected: "1990-05-17" });
    expect(r.error).toBeNull();
    expect(rpcs(DOB)).toHaveLength(0);
    expect(written()).not.toHaveProperty("date_of_birth");
    expect(order()).toEqual(okOrder(false));
  });

  it("a prefilled unchanged value (date equals dobExpected) with an unrelated job-title change: no rpc, no date_of_birth in the payload (a stale prefilled form keeps a newer correction)", async () => {
    const r = await run({ dobIncluded: "1", dateOfBirth: "1990-05-17", dobExpected: "1990-05-17", jobTitle: "Analyst" });
    expect(r.error).toBeNull();
    expect(rpcs(DOB)).toHaveLength(0);
    expect(written()).toMatchObject({ job_title: "Analyst" });
    expect(written()).not.toHaveProperty("date_of_birth");
    expect(order()).toEqual(okOrder(false));
  });

  it("an explicit edit with dobExpected present: the rpc gets p_expected and p_new exactly (trimmed), never a date_of_birth in the update payload", async () => {
    const r = await run({ dobIncluded: "1", dateOfBirth: " 1991-02-03 ", dobExpected: "1990-05-17" });
    expect(r.error).toBeNull();
    expect(rpcs(DOB)).toEqual([{ kind: "rpc", name: DOB, args: { p_employee_id: EMP, p_expected: "1990-05-17", p_new: "1991-02-03" } }]);
    expect(written()).not.toHaveProperty("date_of_birth");
    expect(order()).toEqual(okOrder(true));
  });

  it("setting a date where none was stored (dobExpected present but blank): p_expected is null", async () => {
    await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "" });
    expect(rpcs(DOB)[0]!.args).toEqual({ p_employee_id: EMP, p_expected: null, p_new: "1991-02-03" });
  });

  it("an explicit edit from a form WITHOUT the dobExpected key: 'out of date', no side effects", async () => {
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03" });
    expect(r.error).toMatch(/out of date/);
    expect(sideEffects()).toHaveLength(0);
  });

  it("dobIncluded missing (a form that could not show the date) with a date or dobClear: never any rpc or date_of_birth key", async () => {
    await run({ dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(rpcs(DOB)).toHaveLength(0);
    expect(written()).not.toHaveProperty("date_of_birth");
    calls.length = 0;
    await run({ dobClear: "1", dobExpected: "1990-05-17" });
    expect(rpcs(DOB)).toHaveLength(0);
    expect(written()).not.toHaveProperty("date_of_birth");
  });

  it("dobClear=1: the rpc is called with p_new null (a posted date is ignored)", async () => {
    const r = await run({ dobIncluded: "1", dobClear: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r.error).toBeNull();
    expect(rpcs(DOB)[0]!.args).toEqual({ p_employee_id: EMP, p_expected: "1990-05-17", p_new: null });
    expect(written()).not.toHaveProperty("date_of_birth");
    expect(order()).toEqual(okOrder(true));
  });

  it("rpc 'conflict': error says someone else changed it, nothing else is written and terminate_employee is NOT called", async () => {
    rpcResults[DOB] = { data: "conflict", error: null };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r.error).toMatch(/changed by someone else/);
    expect(r.error).not.toContain(NOTE);
    expect(updates()).toHaveLength(0);
    expect(rpcs("terminate_employee")).toHaveLength(0);
    expect(order()).toEqual([`rpc:${DOB}`]);
  });

  it("rpc 'denied': error 'Only active HR...', no terminate call, no update", async () => {
    rpcResults[DOB] = { data: "denied", error: null };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r.error).toMatch(/^Only active HR/);
    expect(updates()).toHaveLength(0);
    expect(rpcs("terminate_employee")).toHaveLength(0);
    expect(order()).toEqual([`rpc:${DOB}`]);
  });

  it("an unknown rpc answer is treated as a refusal, not a success", async () => {
    rpcResults[DOB] = { data: null, error: null };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r.error).toMatch(/^Only active HR/);
    expect(updates()).toHaveLength(0);
  });

  it("rpc error: an error is returned and nothing else happens", async () => {
    rpcResults[DOB] = { data: null, error: { code: "42883", message: "function does not exist" } };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r.error).toMatch(/nothing was saved/);
    expect(r.error).not.toContain("function does not exist");
    expect(updates()).toHaveLength(0);
    expect(rpcs("terminate_employee")).toHaveLength(0);
    expect(order()).toEqual([`rpc:${DOB}`]);
  });

  it.each(["updated", "unchanged"])("rpc '%s' proceeds with the rest of the save", async (answer) => {
    rpcResults[DOB] = { data: answer, error: null };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r.error).toBeNull();
    expect(order()).toEqual(okOrder(true));
  });

  it("an update failure AFTER a saved date of birth starts with the note (the two-step risk is visible)", async () => {
    updateResult = { error: { message: "update refused" } };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r.error).toBe(NOTE + "That couldn’t be completed. Reload and check before trying again.");
  });

  it("an update failure with NO date change carries no such note", async () => {
    updateResult = { error: { message: "update refused" } };
    const r = await run({ jobTitle: "Analyst" });
    expect(r.error).toBe("That couldn’t be completed. Reload and check before trying again.");
  });

  it("an update failure after an UNCHANGED answer (date saved by nobody this time) still counts as a saved step: the rpc answered, the note is shown", async () => {
    rpcResults[DOB] = { data: "unchanged", error: null };
    updateResult = { error: { message: "update refused" } };
    const r = await run({ dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r.error).toBe(NOTE + "That couldn’t be completed. Reload and check before trying again.");
  });
});

// PEOPLE-01 / PEOPLE-04 (HR Batch 1). These replace the earlier "terminated path details" tests, which asserted the defect: that every save with status "terminated" called
// terminate_employee (defaulting the date to today). The real database behaviour is proved by packages/rls-tests/test/hr_employment_exit.rls.test.ts.
describe("updateEmployee: ending employment is not part of the profile save", () => {
  const run = (o: Record<string, string>) => updateEmployee({ error: null }, fd({ employeeId: EMP, ...o }));

  it("saving an unrelated field TWICE on a person who has left never calls terminate_employee and never writes a status or a last day", async () => {
    lookupResult = { data: { employment_status: "terminated" }, error: null };
    for (const title of ["Analyst", "Senior Analyst"]) {
      // what the old form posted for a leaver: the preselected status and a blank termination date
      const r = await run({ employmentStatus: "terminated", terminationDate: "", jobTitle: title, managerId: "" });
      expect(r.error).toBeNull();
    }
    expect(rpcs("terminate_employee")).toHaveLength(0);
    expect(order()).toEqual(["update:employees", "update:employees"]);
    for (const u of updates()) {
      expect(u.payload).not.toHaveProperty("employment_status");
      expect(u.payload).not.toHaveProperty("termination_date");
      expect(Object.keys(u.payload).sort()).toEqual(["is_first_ever_employment", "job_title", "manager_id", "recognised_prior_service_years"]);
    }
    expect(updates().map((u) => u.payload.job_title)).toEqual(["Analyst", "Senior Analyst"]);
  });

  it("a leaver's form that posts no status at all is saved the same way", async () => {
    lookupResult = { data: { employment_status: "terminated" }, error: null };
    expect((await run({ jobTitle: "Analyst" })).error).toBeNull();
    expect(updates()[0]!.payload).not.toHaveProperty("employment_status");
  });

  it("a posted termination date is ignored (it is not a field of this save any more)", async () => {
    lookupResult = { data: { employment_status: "terminated" }, error: null };
    await run({ terminationDate: "2026-12-31", jobTitle: "Analyst" });
    expect(JSON.stringify(calls)).not.toContain("2026-12-31");
  });

  it("status 'terminated' for someone still employed is refused with the right next step, and nothing is written", async () => {
    lookupResult = { data: { employment_status: "active" }, error: null };
    const r = await run({ employmentStatus: "terminated", terminationDate: "2026-12-31", jobTitle: "Analyst" });
    expect(r.error).toMatch(/End employment/);
    expect(sideEffects()).toHaveLength(0);
  });

  it("the same refusal after a saved date of birth says the date was saved", async () => {
    const r = await run({ employmentStatus: "terminated", dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r.error!.startsWith(NOTE)).toBe(true);
    expect(order()).toEqual([`rpc:${DOB}`]);
  });

  it("the other statuses still save for someone still employed", async () => {
    for (const status of ["active", "on_leave", "suspended"]) {
      calls.length = 0;
      expect((await run({ employmentStatus: status })).error).toBeNull();
      expect(updates()[0]!.payload).toMatchObject({ employment_status: status });
    }
  });

  it("a missing status for someone still employed is refused", async () => {
    expect((await run({ jobTitle: "Analyst" })).error).toBe("Choose a status.");
    expect(updates()).toHaveLength(0);
  });

  it("when the stored status cannot be read nothing is saved (never a guess)", async () => {
    lookupResult = { data: null, error: { message: "lookup failed" } };
    const r = await run({ employmentStatus: "active", jobTitle: "Analyst" });
    expect(r.error).toMatch(/Could not read this person's current status/);
    expect(r.error).not.toContain("lookup failed");
    expect(sideEffects()).toHaveLength(0);
    calls.length = 0;
    const r2 = await run({ employmentStatus: "active", dobIncluded: "1", dateOfBirth: "1991-02-03", dobExpected: "1990-05-17" });
    expect(r2.error!.startsWith(NOTE)).toBe(true);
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

  it("both present: both written, and never a date_of_birth, and no date-of-birth rpc", async () => {
    await run({ phone: "+000 000 0001", personalEmail: "person@example.invalid", dateOfBirth: "1991-02-03", dobIncluded: "1" });
    expect(payload()).toEqual({ personal_email: "person@example.invalid", phone: "+000 000 0001" });
    expect(rpcs(DOB)).toHaveLength(0);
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
    expect((await run({ phone: "1" })).error).toBe("You don’t have permission to do that.");
  });
});

// HR Batch 1 (reporting lines). The database refuses a self-manager, a circle and a change to your own manager on every path; this covers what the edit form's action adds and shows.
describe.each(PATHS)("updateEmployee, reporting line: $name", (path) => {
  beforeEach(() => { lookupResult = { data: { employment_status: path.stored }, error: null }; });
  const OTHER = "33333333-3333-4333-8333-333333333333";
  it("a person named as their own manager is refused before any side effect (so no termination can start)", async () => {
    const r = await updateEmployee({ error: null }, fd({ employeeId: EMP, employmentStatus: path.status, managerId: EMP }));
    expect(r.error).toBe("A person cannot be their own manager.");
    expect(sideEffects()).toEqual([]);
  });
  it("the database's refusal of a reporting circle, or of a change to your own manager, is shown in its own words", async () => {
    for (const message of ["That would make a reporting circle: the chosen manager already reports, directly or not, to this person.", "You cannot change your own reporting manager. Another HR Admin must make the change."]) {
      calls.length = 0;
      updateResult = { error: { code: "23514", message } };
      const r = await updateEmployee({ error: null }, fd({ employeeId: EMP, employmentStatus: path.status, managerId: OTHER }));
      expect(r.error).toBe(message);
    }
  });
});
