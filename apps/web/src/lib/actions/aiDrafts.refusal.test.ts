import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// REAL authorizeAiDraft / rejectAiDraft / postLeaveLedgerAdjustment against a recording stand-in for the Supabase client that answers what the DATABASE returns
// (packages/rls-tests/test/r2_surviving_session.rls.test.ts proves those answers: a deactivated System Administrator / dual-role inactive caller gets 0 rows from ai_drafts after
// the surviving-session fix; an unresolved employee link is refused by the ledger layer). Not a query engine. Checks: a refusal leaves the draft pending (no status write that sticks)
// and NO leave_ledger call is made.
type Answer = { data?: unknown; error?: { message: string } | null };
const log: string[] = [];
let script: (call: string) => Answer = () => ({ data: null, error: null });
function builder(table: string) {
  const parts: string[] = [];
  let op = "select";
  const run = () => { const call = `${table}.${op}(${parts.join(",")})`; log.push(call); return Promise.resolve(script(call)); };
  const b: Record<string, unknown> = {};
  for (const m of ["insert", "update", "delete"]) b[m] = (v: unknown) => { op = m; parts.push(JSON.stringify(v)); return b; };
  for (const m of ["eq", "is", "in", "select"]) b[m] = (...a: unknown[]) => { parts.push(`${m}:${a.join(":")}`); return b; };
  b.maybeSingle = () => run();
  b.single = () => run();
  b.then = (res: (v: Answer) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
  return b;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: builder, auth: { getUser: async () => ({ data: { user: { id: "caller-user" } } }) } }),
}));

import { authorizeAiDraft, rejectAiDraft } from "./aiDrafts";

const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const EMP = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const draftRow = (employee_id: unknown) => ({ entity_type: "leave_ledger", proposed_action: "adjust_balance", status: "draft", proposed_payload: { employee_id, leave_type_code: "annual", amount_days: 2 } });
const calls = (prefix: string) => log.filter((c) => c.startsWith(prefix));
const ledgerCalls = () => calls("leave_ledger.");
/** updates to ai_drafts that would leave a status other than "draft" behind (claim or reject) */
const stickyDecisions = () => calls("ai_drafts.update(").filter((c) => /"status":"(authorized|rejected)"/.test(c));

describe("authorizeAiDraft / rejectAiDraft refusals (real actions, DB answers scripted)", () => {
  beforeEach(() => { log.length = 0; script = () => ({ data: null, error: null }); });

  it("DEACTIVATED System Administrator or dual-role inactive caller: the draft is hidden (RLS returns no row) -> 'Draft not found', no claim, no ledger call", async () => {
    script = (c) => (c.startsWith("ai_drafts.select(") ? { data: null, error: null } : { data: [{ id: D }], error: null });
    expect(await authorizeAiDraft(D)).toEqual({ error: "Draft not found." });
    expect(stickyDecisions()).toHaveLength(0);
    expect(calls("ai_drafts.update(")).toHaveLength(0);
    expect(ledgerCalls()).toHaveLength(0);
  });

  it("the draft is readable but the claim is refused (0 rows, e.g. a guard or a policy on the update) -> nothing is posted and the draft is not marked authorized", async () => {
    script = (c) => (c.startsWith("ai_drafts.select(") ? { data: draftRow(EMP), error: null } : { data: null, error: null });
    const r = await authorizeAiDraft(D);
    expect(r.error).toMatch(/already been decided/);
    expect(ledgerCalls()).toHaveLength(0);
    expect(calls("ai_drafts.update(")).toHaveLength(1);       // only the failed claim; no reference stamp
    expect(calls("ai_drafts.update(")[0]).toContain("eq:status:draft");
  });

  it("claim succeeded but the ledger refuses (inactive session guard / company-only ledger policy): the claim is undone (draft back to pending) and the error is returned", async () => {
    script = (c) => {
      if (c.startsWith("ai_drafts.select(")) return { data: draftRow(EMP), error: null };
      if (c.startsWith("ai_drafts.update(") && c.includes('"status":"authorized"')) return { data: { id: D }, error: null };
      if (c.startsWith("leave_ledger.insert(")) return { data: null, error: { message: "This account is not active, so it cannot change this record." } };
      return { data: null, error: null };
    };
    const r = await authorizeAiDraft(D);
    expect(r.error).toMatch(/not active/);
    expect(ledgerCalls()).toHaveLength(1);
    const updates = calls("ai_drafts.update(");
    expect(updates).toHaveLength(2);
    expect(updates[1]).toContain('"status":"draft"');                       // undo: pending again
    expect(updates.some((u) => u.includes("reference_id"))).toBe(false);   // never stamped
  });

  it("malformed employee links never reach the ledger insert: null id, non-uuid and non-string are refused by the action's own validation (claimed then undone, pending)", async () => {
    for (const bad of [null, "not-a-uuid", 12345, undefined, { id: EMP }]) {
      log.length = 0;
      script = (c) => {
        if (c.startsWith("ai_drafts.select(")) return { data: draftRow(bad), error: null };
        if (c.startsWith("ai_drafts.update(") && c.includes('"status":"authorized"')) return { data: { id: D }, error: null };
        return { data: null, error: null };
      };
      const r = await authorizeAiDraft(D);
      expect(r.error, JSON.stringify(bad)).toBeTruthy();
      expect(ledgerCalls(), JSON.stringify(bad)).toHaveLength(0);          // NO leave_ledger call: no balance change
      const updates = calls("ai_drafts.update(");
      expect(updates[updates.length - 1]).toContain('"status":"draft"');    // left pending
      expect(updates.some((u) => u.includes("reference_id"))).toBe(false);
    }
  });

  it("an unknown (well-formed) employee id reaches the ledger insert, which the database refuses (foreign key / no ledger policy match): claim undone, no reference stored", async () => {
    script = (c) => {
      if (c.startsWith("ai_drafts.select(")) return { data: draftRow("ffffffff-ffff-4fff-8fff-ffffffffffff"), error: null };
      if (c.startsWith("ai_drafts.update(") && c.includes('"status":"authorized"')) return { data: { id: D }, error: null };
      if (c.startsWith("leave_ledger.insert(")) return { data: null, error: { message: 'insert or update on table "leave_ledger" violates foreign key constraint' } };
      return { data: null, error: null };
    };
    const r = await authorizeAiDraft(D);
    expect(r.error).toMatch(/foreign key/);
    const updates = calls("ai_drafts.update(");
    expect(updates[updates.length - 1]).toContain('"status":"draft"');
    expect(updates.some((u) => u.includes("reference_id"))).toBe(false);
  });

  it("control: an ACTIVE permitted caller (visible draft, claim succeeds, ledger insert returns an id) posts exactly one ledger entry and stamps the reference", async () => {
    script = (c) => {
      if (c.startsWith("ai_drafts.select(")) return { data: draftRow(EMP), error: null };
      if (c.startsWith("ai_drafts.update(") && c.includes('"status":"authorized"')) return { data: { id: D }, error: null };
      if (c.startsWith("leave_ledger.insert(")) return { data: { id: "11111111-1111-4111-8111-111111111111" }, error: null };
      return { data: null, error: null };
    };
    expect(await authorizeAiDraft(D)).toEqual({ error: null });
    expect(ledgerCalls()).toHaveLength(1);
    expect(calls("ai_drafts.update(").some((u) => u.includes('"reference_id":"11111111-1111-4111-8111-111111111111"'))).toBe(true);
  });

  it("rejectAiDraft: a deactivated caller's update matches no row -> an error, not a success; the active control succeeds with exactly one row", async () => {
    script = () => ({ data: [], error: null });
    expect((await rejectAiDraft(D)).error).toMatch(/Could not reject/);
    expect(ledgerCalls()).toHaveLength(0);
    script = () => ({ data: [{ id: D }], error: null });
    expect(await rejectAiDraft(D)).toEqual({ error: null });
  });
});
