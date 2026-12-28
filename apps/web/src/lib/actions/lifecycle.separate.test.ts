import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The action-to-service boundary of "Separate the earlier balance". The database function has no defaults, so a dropped key is "function not found": a direct database test cannot show that.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const s: { calls: [string, Record<string, unknown>][]; error: { code?: string; message: string } | null } = { calls: [], error: null };
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { s.calls.push([fn, JSON.parse(JSON.stringify(args))]); return { data: null, error: s.error }; } }),
}));

import { lifecycleStep } from "./lifecycle";

const PERIOD = "11111111-1111-4111-8111-111111111111";
const send = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ step: "separate", periodId: PERIOD, note: "Fictional", expectedBalance: "14", annualDays: "", ...fields })) form.set(k, v);
  return lifecycleStep({ error: null }, form);
};

/** The parameter names of the installed function, read from the migration itself. */
const PARAMETERS = (() => {
  const sql = readFileSync(path.resolve(__dirname, "../../../../../supabase/migrations/20270126002200_hr_internship_payroll_leave_and_balance_figure.sql"), "utf8");
  return /create or replace function public\.lc_state_old_balance\(([^)]*)\)/.exec(sql)![1]!.split(",").map((p) => p.trim().split(" ")[0]!).sort();
})();

beforeEach(() => { s.calls = []; s.error = null; });

describe("separate the earlier balance", () => {
  it("always sends every parameter: blank days is null", async () => {
    expect((await send({})).error).toBeNull();
    expect(s.calls).toEqual([["lc_state_old_balance", { p_period_id: PERIOD, p_note: "Fictional", p_annual_days: null, p_expected_balance: 14 }]]);
    expect(Object.keys(s.calls[0]![1]).sort()).toEqual(PARAMETERS);
  });

  it.each([["0", 0], ["1.5", 1.5], ["  ", null]])("days %j is sent as %j", async (typed, sent) => {
    await send({ annualDays: typed, expectedBalance: "0" });
    expect(s.calls[0]![1]).toMatchObject({ p_annual_days: sent, p_expected_balance: 0 });
    expect(Object.keys(s.calls[0]![1]).sort()).toEqual(PARAMETERS);
  });

  it.each([[""], ["   "], ["abc"]])("an unreviewed balance (%j) is refused without calling the database", async (expectedBalance) => {
    expect((await send({ expectedBalance })).error).toMatch(/balance was not loaded.*Refresh/);
    expect(s.calls).toEqual([]);
  });

  it("a form with no balance at all is refused too", async () => {
    const form = new FormData();
    for (const [k, v] of [["step", "separate"], ["periodId", PERIOD], ["note", "Fictional"]] as const) form.set(k, v);
    expect((await lifecycleStep({ error: null }, form)).error).toMatch(/balance was not loaded/);
    expect(s.calls).toEqual([]);
  });

  it("a changed balance asks for a refresh, and a missing function names update 110, not 108", async () => {
    s.error = { code: "55000", message: "The balance changed after you opened this (it is now 3 days). Look again and re-enter." };
    expect((await send({})).error).toBe(`${s.error.message} Refresh the page to see the current balance.`);
    s.error = { code: "PGRST202", message: "Could not find the function" };
    const missing = (await send({})).error;
    expect(missing).toMatch(/database update 110/);
    expect(missing).not.toMatch(/108/);
  });
});
