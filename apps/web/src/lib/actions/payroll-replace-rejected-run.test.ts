import { beforeEach, describe, expect, it, vi } from "vitest";

// HR Batch 1 remaining corrections (payroll retry). "Prepare a replacement run" asks the database for the ONE replacement draft of a
// rejected run. The database says whether this request created it (payroll_replace_rejected_run, 20270126000800, decided under the
// period lock; proved in packages/rls-tests/test/hr_payroll_claims_r96b_changes.rls.test.ts). This file proves what the action does with
// that answer: only the creating request generates the draft's lines; opening an existing draft is read-only.
vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
const redirect = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("next/navigation", () => ({ redirect: (p: string) => redirect(p) }));
vi.mock("@/lib/email/leave-notifications", () => ({ notifyAfterLeaveDecision: vi.fn() }));

type Answer = { data?: unknown; error?: { message: string; code?: string } | null };
const log: string[] = [];
let rpc: (fn: string, args: Record<string, unknown>) => Answer | Promise<Answer> = () => ({ data: null, error: null });
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    // Any table access at all is recorded: the action must not look the draft up, or write anything, itself.
    from: (table: string) => { log.push(`from:${table}`); throw new Error(`unexpected table access: ${table}`); },
    rpc: async (fn: string, args: Record<string, unknown>) => { log.push(`rpc:${fn}:${JSON.stringify(args)}`); return rpc(fn, args); },
    auth: { getUser: async () => ({ data: { user: { id: "fin" } } }) },
  }),
}));

import { regenerateLines, replaceRejectedRun } from "./payroll";

const REJECTED = "11111111-1111-4111-8111-111111111111";
const DRAFT = "22222222-2222-4222-8222-222222222222";
const generations = () => log.filter((c) => c.startsWith("rpc:generate_payroll_export_lines"));
const replaces = () => log.filter((c) => c.startsWith("rpc:payroll_replace_rejected_run"));

/** A stand-in for the database's own rule: the first request creates the draft, every later one is told it already exists. */
function database({ generation = "ok" as "ok" | "fails" | "throws" } = {}) {
  let draft: string | null = null;
  const state = { generated: 0 };
  rpc = (fn) => {
    if (fn === "payroll_replace_rejected_run") {
      const created = draft === null;
      draft = DRAFT;
      return { data: { run_id: DRAFT, created }, error: null };
    }
    if (fn === "generate_payroll_export_lines") {
      if (generation === "throws") throw new Error("connection lost");
      if (generation === "fails") return { data: null, error: { message: "a pay record could not be read" } };
      state.generated += 1;
      return { data: [], error: null };
    }
    return { data: null, error: null };
  };
  return state;
}

beforeEach(() => { log.length = 0; revalidatePath.mockClear(); redirect.mockClear(); });

describe("replaceRejectedRun: only the request that created the draft initialises it", () => {
  it("creation: the creating request generates the draft's lines once, then opens the draft", async () => {
    const db = database();
    await replaceRejectedRun(REJECTED);
    expect(log).toEqual([`rpc:payroll_replace_rejected_run:{"p_run_id":"${REJECTED}"}`, `rpc:generate_payroll_export_lines:{"p_run_id":"${DRAFT}"}`]);
    expect(db.generated).toBe(1);
    expect(redirect).toHaveBeenCalledExactlyOnceWith(`/payroll/${DRAFT}`);
  });

  it("retry from a stale tab: the existing draft is opened read-only (no generation, no table access, no other call)", async () => {
    const db = database();
    await replaceRejectedRun(REJECTED); // the first tab
    log.length = 0; redirect.mockClear();
    await replaceRejectedRun(REJECTED); // the stale tab, still showing the button
    await replaceRejectedRun(REJECTED); // and a double click
    expect(log).toEqual([`rpc:payroll_replace_rejected_run:{"p_run_id":"${REJECTED}"}`, `rpc:payroll_replace_rejected_run:{"p_run_id":"${REJECTED}"}`]);
    expect(db.generated).toBe(1);
    expect(redirect.mock.calls).toEqual([[`/payroll/${DRAFT}`], [`/payroll/${DRAFT}`]]);
  });

  it("two competing attempts: one draft, at most one initial generation", async () => {
    const db = database();
    await Promise.all([replaceRejectedRun(REJECTED), replaceRejectedRun(REJECTED)]);
    expect(replaces()).toHaveLength(2);
    expect(generations()).toEqual([`rpc:generate_payroll_export_lines:{"p_run_id":"${DRAFT}"}`]);
    expect(db.generated).toBe(1);
    expect(redirect.mock.calls).toEqual([[`/payroll/${DRAFT}`], [`/payroll/${DRAFT}`]]);
  });

  it("generation fails for the creating request: the draft still opens (it shows as not checked), and a retry does NOT generate it behind the person's back", async () => {
    const db = database({ generation: "fails" });
    const result = await replaceRejectedRun(REJECTED);
    expect(result).toBeUndefined(); // no error to show in place of the draft: the page itself says "Not checked yet"
    expect(redirect).toHaveBeenCalledExactlyOnceWith(`/payroll/${DRAFT}`);
    expect(generations()).toHaveLength(1);
    await replaceRejectedRun(REJECTED); // the person goes back and presses the button again
    expect(generations()).toHaveLength(1);
    expect(db.generated).toBe(0); // still unchecked: only the explicit Re-check below can change that
  });

  it("the explicit Re-check is the one other way a draft is generated, and it reports its own failure", async () => {
    const db = database({ generation: "fails" });
    await replaceRejectedRun(REJECTED);
    expect(await regenerateLines(DRAFT)).toEqual({ error: "That couldn’t be completed. Reload and check before trying again." });
    database(); // the cause is fixed
    log.length = 0;
    expect(await regenerateLines(DRAFT)).toEqual({ error: null });
    expect(log).toEqual([`rpc:generate_payroll_export_lines:{"p_run_id":"${DRAFT}"}`]);
    expect(db.generated).toBe(0);
  });

  it("refusal: the database's own sentence is shown, nothing is generated and nobody is sent anywhere", async () => {
    for (const message of ["Payroll run not found, or it is not yours to replace.", "Only a rejected payroll run can be replaced (this one is draft). Nothing was changed.", "Sign in to continue."]) {
      log.length = 0; redirect.mockClear();
      rpc = () => ({ data: null, error: { message } });
      expect(await replaceRejectedRun(REJECTED)).toEqual({ error: message });
      expect(generations()).toHaveLength(0);
      expect(redirect).not.toHaveBeenCalled();
    }
  });

  it("an unreadable answer is never treated as a draft: an unknown error, a bare id (the earlier form), or no 'created' flag all stop with one safe sentence", async () => {
    const SAFE = { error: "The replacement run could not be prepared. Nothing was changed. Try again." };
    for (const answer of [{ data: null, error: { message: "internal: relation xyz" } }, { data: DRAFT, error: null }, { data: { run_id: DRAFT }, error: null }, { data: { run_id: DRAFT, created: "yes" }, error: null }, { data: null, error: null }] as Answer[]) {
      log.length = 0; redirect.mockClear();
      rpc = () => answer;
      expect(await replaceRejectedRun(REJECTED)).toEqual(SAFE);
      expect(generations()).toHaveLength(0);
      expect(redirect).not.toHaveBeenCalled();
    }
  });
});
