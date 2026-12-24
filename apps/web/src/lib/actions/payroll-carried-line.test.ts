import { beforeEach, describe, expect, it, vi } from "vitest";

// Late leave payroll corrections (24 December 2026). QA's reproduction with a mocked database: the Edit action sent AED -900 with the
// manual flag set for a carried AED 300 recovery, and Delete attempted its removal. Both actions now stop before any write, for a
// recovery and for money owed to staff alike, and say where the correction is made. The database refuses the same writes itself
// (packages/rls-tests/test/payroll_carried_corrections.rls.test.ts); this proves what the two actions send and say.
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
  for (const m of ["insert", "update", "delete"]) b[m] = (v: unknown) => { op = m; parts.push(m === "update" ? JSON.stringify(v) : JSON.stringify(v ?? null)); return b; };
  for (const m of ["eq", "is", "in", "select"]) b[m] = (...a: unknown[]) => { parts.push(`${m}:${a.join(":")}`); return b; };
  b.maybeSingle = () => run();
  b.single = () => run();
  b.then = (res: (v: Answer) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
  return b;
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: builder, rpc: vi.fn(), auth: { getUser: async () => ({ data: { user: { id: "fin" } } }) } }) }));

import { deletePayrollLine, updatePayrollLineAmount } from "./payroll";
import { CARRIED_LINE_LOCKED, carriedDirectionWords, isCarriedCorrectionLine, leavePayHoldWords } from "@/lib/payroll/carried-correction";

const RUN = "11111111-1111-4111-8111-111111111111";
const LINE = "22222222-2222-4222-8222-222222222222";
const writes = () => log.filter((c) => /\.(update|insert|delete)\(/.test(c));
const lineIs = (line: unknown) => (script = (c) => (c.startsWith("payroll_export_lines.select") ? { data: line, error: null } : { data: null, error: null }));
beforeEach(() => { log.length = 0; script = () => ({ data: null, error: null }); });

describe("a carried leave pay correction in the two line actions", () => {
  for (const [name, line] of [["a recovery (deduction)", { component_code: "deduction", source_reference_type: "leave_pay_adjustment" }], ["money owed to staff", { component_code: "other_allowance", source_reference_type: "leave_pay_adjustment" }]] as const) {
    it(`${name}: Edit writes nothing (no -900, no manual flag) and says where it is corrected`, async () => {
      lineIs(line);
      expect(await updatePayrollLineAmount(LINE, RUN, 900)).toEqual({ error: CARRIED_LINE_LOCKED });
      expect(writes()).toEqual([]);
    });
    it(`${name}: Delete removes nothing and says where it is corrected`, async () => {
      lineIs(line);
      expect(await deletePayrollLine(LINE, RUN)).toEqual({ error: CARRIED_LINE_LOCKED });
      expect(writes()).toEqual([]);
    });
  }

  it("an ordinary deduction entered by hand is still edited (stored negative, marked manual) and removed as before", async () => {
    lineIs({ component_code: "deduction", source_reference_type: null });
    expect(await updatePayrollLineAmount(LINE, RUN, 900)).toEqual({ error: null });
    expect(writes()).toEqual([`payroll_export_lines.update({"amount":-900,"is_manual":true},eq:id:${LINE})`]);
    log.length = 0;
    expect(await deletePayrollLine(LINE, RUN)).toEqual({ error: null });
    expect(writes()).toEqual([`payroll_export_lines.delete(null,eq:id:${LINE})`]);
  });

  it("when the line cannot be read nothing is removed and the action says it could not check", async () => {
    script = () => ({ data: null, error: { message: "boom" } });
    expect((await deletePayrollLine(LINE, RUN)).error).toMatch(/Could not check this line, so nothing was removed/);
    expect(writes()).toEqual([]);
  });

  it("the words: the lock names the route; the direction follows the stored sign; the hold count is said plainly", () => {
    expect(CARRIED_LINE_LOCKED).toMatch(/cannot be changed or removed here.*withdraws it with a reason in Approvals, under "Leave pay differences"\. Nothing was changed\.$/);
    expect(isCarriedCorrectionLine({ source_reference_type: "leave_pay_adjustment" })).toBe(true);
    expect(isCarriedCorrectionLine({ source_reference_type: "leave_ledger" })).toBe(false);
    expect(isCarriedCorrectionLine({})).toBe(false);
    expect(carriedDirectionWords("-300.00")).toBe("Recovery from pay");
    expect(carriedDirectionWords(210.5)).toBe("Owed to the employee");
    expect(leavePayHoldWords(1)).toBe("Finance recorded a leave pay difference for this month that is not settled.");
    expect(leavePayHoldWords(3)).toBe("Finance recorded 3 leave pay differences for this month that are not settled.");
  });
});
