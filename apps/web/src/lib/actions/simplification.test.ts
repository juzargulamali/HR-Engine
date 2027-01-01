import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const calls: { fn: string; args: Record<string, unknown> }[] = [];
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return { data: null, error: null }; } }) }));

import * as actions from "./simplification";

// The database refuses a call whose argument names differ from the function's, and the screen can only say it could not complete.
// So every action is held to the signature written in the migrations.
const dir = join(__dirname, "../../../../../supabase/migrations");
const sql = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
function parameters(fn: string): string[] {
  const found = [...sql.matchAll(new RegExp(`create or replace function (?:public\\.)?${fn}\\s*\\(([^)]*)\\)`, "gi"))].at(-1);
  if (!found) throw new Error(`no function ${fn}`);
  return found[1]!.split(",").map((p) => p.trim().split(/\s+/)[0]!).filter(Boolean);
}

const id = "11111111-1111-4111-8111-111111111111";
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const empty = { error: null, done: null };

describe("the actions call the database functions by their real argument names", () => {
  it("every action", async () => {
    const runs: [keyof typeof actions, Record<string, string>][] = [
      ["proposeOwnFinish", { sessionId: id, clockOut: "2027-01-01T10:00:00.000Z", reason: "Forgot" }],
      ["decideOwnFinish", { proposalId: id, revision: "1", decision: "approve" }],
      ["finishOwnFinish", { proposalId: id, revision: "1" }],
      ["verifyAndApprove", { requestId: id, revision: "1", note: "Checked" }],
      ["reconcileAlerts", { companyId: id, expected: "a".repeat(32) }],
      ["decideOverdueLeave", { approvalId: id, decision: "approve", note: "Team cover confirmed" }],
      ["moveToOtherFounder", { approvalId: id, founderId: id, reason: "Manager is away" }],
      ["clearAsManager", { claimId: id, version: "1" }],
      ["reserveDirect", { claimId: id }],
      ["releaseDirect", { claimId: id, reason: "Nothing was paid at all" }],
      ["confirmDirect", { claimId: id, proofId: id }],
      ["reconcileDirect", { claimId: id, proofId: id, outcome: "paid", reason: "Bank statement checked" }],
      ["unsureDirect", { claimId: id, reason: "Transfer shows as cancelled" }],
      ["reviewReversal", { reversalId: id, outcome: "confirm", note: "Statement line checked" }],
      ["repayReversal", { reversalId: id, route: "payroll" }],
    ];
    expect(Object.keys(actions).sort()).toEqual(runs.map(([n]) => n).sort());
    for (const [name, values] of runs) {
      calls.length = 0;
      const result = await (actions[name] as (p: typeof empty, f: FormData) => Promise<{ error: string | null }>)(empty, form(values));
      expect(result.error, name).toBeNull();
      expect(calls, name).toHaveLength(1);
      const known = parameters(calls[0]!.fn);
      expect(Object.keys(calls[0]!.args).filter((a) => !known.includes(a)), `${name} → ${calls[0]!.fn}`).toEqual([]);
    }
  });
});
