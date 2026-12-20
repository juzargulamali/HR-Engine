import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("./approvals", () => ({ resolveInitialApprover: async () => ({ approverId: "x" }) }));

type Answer = { data?: unknown; error?: { message: string } | null };
const log: string[] = [];
let script: (call: string) => Answer = () => ({ data: null, error: null });
function builder(table: string) {
  const parts: string[] = [];
  let op = "select";
  const run = () => { const call = `${table}.${op}(${parts.join(",")})`; log.push(call); return Promise.resolve(script(call)); };
  const b: Record<string, unknown> = {};
  for (const m of ["insert", "update", "delete"]) b[m] = (v: unknown) => { op = m; parts.push(m === "update" ? Object.keys(v as object).join("+") : JSON.stringify(v)); return b; };
  for (const m of ["eq", "is", "in", "select"]) b[m] = (...a: unknown[]) => { parts.push(`${m}:${a.join(":")}`); return b; };
  b.maybeSingle = () => run();
  b.single = () => run();
  b.then = (res: (v: Answer) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
  return b;
}
const rpc = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: builder, rpc, auth: { getUser: async () => ({ data: { user: { id: "fin" } } }) } }) }));

import { deletePayrollLine, markPayrollSent, submitPayrollRun, updatePayrollLineAmount } from "./payroll";
import { checkEncashmentHold, ENCASHMENT_LINE_KEPT, ENCASHMENT_QUANTITY_FIXED, HOLD_COULD_NOT_CHECK, HOLD_ERROR, isAffectedRun } from "./payroll-encashment-hold";

const RUN = "11111111-1111-4111-8111-111111111111";
const writes = () => log.filter((c) => /\.(update|insert|delete)\(/.test(c));
const linesAre = (lines: unknown[] | null, error: string | null = null, run: unknown = { status: "approved", sent_at: null }) =>
  (script = (c) => c.startsWith("payroll_export_lines.select") ? { data: lines, error: error ? { message: error } : null }
    : c.startsWith("payroll_export_runs.update") ? { data: [{ id: RUN }], error: null } : { data: run, error: null });
beforeEach(() => { log.length = 0; rpc.mockClear(); script = () => ({ data: null, error: null }); });

describe("encashment hold in the actions", () => {
  it("marker: component or leave-ledger source; a genuine monetary line does not match", () => {
    expect(isAffectedRun([{ component_code: "leave_encashment" }])).toBe(true);
    expect(isAffectedRun([{ component_code: "bonus", source_reference_type: "leave_ledger" }])).toBe(true);
    expect(isAffectedRun([{ component_code: "bonus", source_reference_type: null }, { component_code: "reimbursement", source_reference_type: "reimbursement_claim" }])).toBe(false);
  });
  it("submit is refused for an affected run: no status write, no approval created", async () => {
    linesAre([{ component_code: "leave_encashment", source_reference_type: "leave_ledger" }]);
    expect(await submitPayrollRun(RUN, "co")).toEqual({ error: HOLD_ERROR });
    expect(writes()).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("submit is refused with 'could not check' when the lines cannot be read", async () => {
    linesAre(null, "boom");
    expect(await submitPayrollRun(RUN, "co")).toEqual({ error: HOLD_COULD_NOT_CHECK });
    expect(writes()).toEqual([]);
  });
  it("submit of an unaffected run (genuine monetary 3) goes ahead", async () => {
    linesAre([{ component_code: "bonus", source_reference_type: null }]);
    // Since the Session C1 second QA round the submit is one database call (submit_payroll_run), not a status write followed by a routing call.
    rpc.mockResolvedValueOnce({ data: "submitted", error: null } as never);
    expect(await submitPayrollRun(RUN, "co")).toEqual({ error: null });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("submit_payroll_run", { p_run_id: RUN });
    expect(writes()).toEqual([]);
  });
  it("an already approved, unsent affected run cannot be marked sent", async () => {
    linesAre([{ component_code: "leave_encashment", source_reference_type: "leave_ledger" }]);
    expect(await markPayrollSent(RUN)).toEqual({ error: HOLD_ERROR });
    expect(writes()).toEqual([]);
  });
  it("mark sent says could not check on a failed read and writes nothing", async () => {
    linesAre(null, "boom");
    expect(await markPayrollSent(RUN)).toEqual({ error: HOLD_COULD_NOT_CHECK });
    expect(writes()).toEqual([]);
  });
  it("mark sent still works for an unaffected approved run", async () => {
    linesAre([{ component_code: "basic_salary", source_reference_type: null }]);
    expect(await markPayrollSent(RUN)).toEqual({ error: null });
  });
  it("checkEncashmentHold distinguishes unknown from not affected", async () => {
    linesAre([]);
    expect(await checkEncashmentHold({ from: builder }, RUN)).toEqual({ state: "ok", affected: false });
    linesAre(null, "x");
    expect(await checkEncashmentHold({ from: builder }, RUN)).toEqual({ state: "unknown" });
  });
});

describe("deleting a payroll line", () => {
  const LINE = "22222222-2222-4222-8222-222222222222";
  it("a stale action on the automatic encashment line is refused in words, with no delete attempted", async () => {
    script = (c) => c.startsWith("payroll_export_lines.select") ? { data: { component_code: "leave_encashment", source_reference_type: "leave_ledger" }, error: null } : { data: null, error: null };
    expect(await deletePayrollLine(LINE, RUN)).toEqual({ error: ENCASHMENT_LINE_KEPT });
    expect(writes()).toEqual([]);
  });
  it("a line that cannot be read is not deleted: it says so", async () => {
    script = (c) => c.startsWith("payroll_export_lines.select") ? { data: null, error: { message: "down" } } : { data: null, error: null };
    expect(await deletePayrollLine(LINE, RUN)).toEqual({ error: expect.stringMatching(/Could not check this line/) });
    expect(writes()).toEqual([]);
  });
  it("an ordinary line is deleted as before; a database refusal is reported, not hidden", async () => {
    script = (c) => c.startsWith("payroll_export_lines.select") ? { data: { component_code: "bonus", source_reference_type: null }, error: null } : { data: null, error: null };
    expect(await deletePayrollLine(LINE, RUN)).toEqual({ error: null });
    expect(writes()).toHaveLength(1);
    log.length = 0;
    script = (c) => c.startsWith("payroll_export_lines.select") ? { data: { component_code: "bonus", source_reference_type: null }, error: null } : { data: null, error: { message: "This automatic leave-encashment line cannot be removed" } };
    expect(await deletePayrollLine(LINE, RUN)).toEqual({ error: expect.stringContaining("cannot be removed") });
  });
});

describe("editing a payroll line amount", () => {
  const LINE = "22222222-2222-4222-8222-222222222222";
  it("a stale edit of an automatic encashment line is refused in words; nothing is written", async () => {
    script = (c) => c.startsWith("payroll_export_lines.select") ? { data: { component_code: "leave_encashment", source_reference_type: "leave_ledger" }, error: null } : { data: null, error: null };
    expect(await updatePayrollLineAmount(LINE, RUN, 250)).toEqual({ error: ENCASHMENT_QUANTITY_FIXED });
    expect(writes()).toEqual([]);
  });
  it("an ordinary manual line is edited as before", async () => {
    script = (c) => c.startsWith("payroll_export_lines.select") ? { data: { component_code: "bonus", source_reference_type: null }, error: null } : { data: null, error: null };
    expect(await updatePayrollLineAmount(LINE, RUN, 4)).toEqual({ error: null });
    expect(writes()).toHaveLength(1);
  });
});
