import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";

const SECRET = "test-cron-secret";
const req = (auth = `Bearer ${SECRET}`) => new Request("https://example.test/api/cron/employment-changes", { headers: auth ? { authorization: auth } : {} });

type Result = { data?: unknown; error?: { message: string } | null };
const EXITS_OK: Result = { data: { ran_at: "2026-11-17T00:45:00Z", effects_applied: 0, access_removed: 0, deactivated_user_ids: [], access_blocked: [], failed: 0, failures: [] } };
/** `result` answers the job and pay applier; `exits` answers the exit run (HR Batch 1), healthy and empty unless a test says otherwise. */
function admin(result: Result, exits: Result = EXITS_OK, ban: { error: { message: string } | null } | (() => never) = { error: null }) {
  const rpc = vi.fn(async (name: string, _args?: Record<string, unknown>) => ({ data: null, error: null, ...(name === "ic_process_due" ? { data: { conversions_applied: 0, expired_notified: 0, failures: [] } } : name === "hr_process_due_exits" ? exits : result) }));
  const from = vi.fn();
  const updateUserById = vi.fn(async (_id: string, _attrs: Record<string, unknown>) => (typeof ban === "function" ? ban() : ban));
  vi.mocked(createAdminClient).mockReturnValue({ rpc, from, auth: { admin: { updateUserById } } } as never);
  return { rpc, from, updateUserById };
}

beforeEach(() => vi.stubEnv("CRON_SECRET", SECRET));
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("GET /api/cron/employment-changes", () => {
  it("refuses a request without the cron secret and touches nothing", async () => {
    const a = admin({});
    expect((await GET(req(""))).status).toBe(401);
    expect((await GET(req("Bearer wrong"))).status).toBe(401);
    expect(a.rpc).not.toHaveBeenCalled();
  });

  // Before HR Batch 1 this asserted exactly one database call. The same run now also processes due exits, so it is one call to EACH applier, still with no country and no date.
  it("makes ONE call to each database applier and sends neither a country nor a date: each employee's own calendar day is decided there", async () => {
    const a = admin({ data: { ran_at: "2026-11-17T00:45:00Z", applied: 3, skipped: 1, conflicts: 0, failed: 0, held: [], failures: [] } });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(a.rpc).toHaveBeenCalledTimes(3);
    expect(a.rpc.mock.calls).toEqual([["apply_due_employment_changes"], ["hr_process_due_exits"], ["ic_process_due"]]);
    expect(a.updateUserById).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ applied: 3, skipped: 1, conflicts: 0, failed: 0, errors: [] });
  });

  it("a failed application is a FAILURE of the run (500) that names the failed event, and the applications that succeeded in the same run are still reported", async () => {
    admin({ data: { applied: 2, skipped: 0, conflicts: 0, failed: 1, held: [], failures: [{ event_id: "ev-2", employee_id: "e-2", sqlstate: "23505", message: "duplicate key value" }] } });
    const res = await GET(req());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({ applied: 2, failed: 1 });
    expect(body.failures).toEqual([{ event_id: "ev-2", employee_id: "e-2", sqlstate: "23505", message: "duplicate key value" }]);
  });

  it("an event held for HR review is reported with its employee but is not a failure: the run is still 200", async () => {
    admin({ data: { applied: 1, skipped: 0, conflicts: 1, failed: 0, held: [{ event_id: "ev-9", employee_id: "e-9" }], failures: [] } });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ applied: 1, conflicts: 1, failed: 0, held: [{ event_id: "ev-9", employee_id: "e-9" }] });
  });

  it("when the database call itself fails (not installed, unreachable) nothing ran and that is a 500 too, with the reason", async () => {
    admin({ data: null, error: { message: "Could not find the function public.apply_due_employment_changes" } });
    const res = await GET(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ applied: 0, failed: 0, errors: ["Could not find the function public.apply_due_employment_changes"] });
  });

  // Row 109: the job's own result names are conversions_applied, expired_notified and failures.
  it("reports the true internship counts for a mixed run as a failure, without the database's wording", async () => {
    const a = admin({ data: { applied: 0, skipped: 0, conflicts: 0, failed: 0, held: [], failures: [] } });
    const answers = a.rpc.getMockImplementation()!;
    a.rpc.mockImplementation(async (name: string) => (name === "ic_process_due"
      ? { data: { conversions_applied: 1, expired_notified: 2, failures: [{ case_id: "c-1", sqlstate: "23514", message: "secret detail" }] }, error: null }
      : answers(name)));
    const res = await GET(req());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.interns).toEqual({ converted: 1, failed: 1, failures: [{ caseId: "c-1" }], expiredNotified: 2, errors: [] });
    expect(JSON.stringify(body)).not.toContain("secret detail");
  });

  it("an internship run that cannot complete says so plainly, and a database without update 109 is not a failure", async () => {
    for (const [error, status, errors] of [[{ message: "secret detail", code: "XX000" }, 500, ["The internship run did not complete."]], [{ message: "missing", code: "PGRST202" }, 200, []]] as const) {
      const a = admin({ data: { applied: 0, skipped: 0, conflicts: 0, failed: 0, held: [], failures: [] } });
      const answers = a.rpc.getMockImplementation()!;
      a.rpc.mockImplementation(async (name: string) => (name === "ic_process_due" ? ({ data: null, error } as never) : answers(name)));
      const res = await GET(req());
      expect(res.status).toBe(status);
      expect((await res.json()).interns).toEqual({ errors });
    }
  });

  // HR Batch 1, row 93: due employment exits ride on the same run.
  describe("employment exits", () => {
    const CHANGES_OK: Result = { data: { applied: 0, skipped: 0, conflicts: 0, failed: 0, held: [], failures: [] } };
    const U1 = "00000000-0000-4000-8000-0000000000a1";
    const U2 = "00000000-0000-4000-8000-0000000000a2";

    it("reports what the exit run did and places the sign-in block for every account the database deactivated", async () => {
      const a = admin(CHANGES_OK, { data: { effects_applied: 2, access_removed: 2, deactivated_user_ids: [U1, U2], access_blocked: [], failed: 0, failures: [] } });
      const res = await GET(req());
      expect(res.status).toBe(200);
      expect((await res.json()).exits).toMatchObject({ ran: true, effectsApplied: 2, accessRemoved: 2, accessBlocked: [], failed: 0, signInBlockFailed: [] });
      expect(a.updateUserById.mock.calls).toEqual([[U1, { ban_duration: "876600h" }], [U2, { ban_duration: "876600h" }]]);
    });

    it("a sign-in block that could not be placed makes the run a 500 and names the account; the others are still blocked", async () => {
      let n = 0;
      const a = admin(CHANGES_OK, { data: { effects_applied: 0, access_removed: 2, deactivated_user_ids: [U1, U2], access_blocked: [], failed: 0, failures: [] } });
      a.updateUserById.mockImplementation(async () => (++n === 1 ? { error: { message: "auth service unavailable" } } : { error: null }));
      const res = await GET(req());
      expect(res.status).toBe(500);
      expect((await res.json()).exits.signInBlockFailed).toEqual([U1]);
      expect(a.updateUserById).toHaveBeenCalledTimes(2);
    });

    it("a failed exit is a failure of the run (500) that names it, and the job and pay changes of the same run are still reported", async () => {
      admin({ data: { applied: 4, skipped: 0, conflicts: 0, failed: 0, held: [], failures: [] } }, { data: { effects_applied: 1, access_removed: 0, deactivated_user_ids: [], access_blocked: [], failed: 1, failures: [{ exit_id: "x-1", employee_id: "e-1", sqlstate: "40001", message: "could not serialize" }] } });
      const res = await GET(req());
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body).toMatchObject({ applied: 4, failed: 0 });
      expect(body.exits).toMatchObject({ effectsApplied: 1, failed: 1, failures: [{ exit_id: "x-1" }] });
    });

    it("an account that could not be deactivated is reported but is not a failure of the run: it waits for a person", async () => {
      const a = admin(CHANGES_OK, { data: { effects_applied: 1, access_removed: 0, deactivated_user_ids: [], access_blocked: [{ exit_id: "x-2", employee_id: "e-2", reason: "they are the only active CEO of Aurora Trading" }], failed: 0, failures: [] } });
      const res = await GET(req());
      expect(res.status).toBe(200);
      expect((await res.json()).exits.accessBlocked).toEqual([{ exit_id: "x-2", employee_id: "e-2", reason: "they are the only active CEO of Aurora Trading" }]);
      expect(a.updateUserById).not.toHaveBeenCalled();
    });

    it("when the exit run itself cannot be called it is a 500 with the reason, and the job and pay changes still ran", async () => {
      admin({ data: { applied: 1, skipped: 0, conflicts: 0, failed: 0, held: [], failures: [] } }, { data: null, error: { message: "Could not find the function public.hr_process_due_exits" } });
      const res = await GET(req());
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.applied).toBe(1);
      expect(body.exits).toMatchObject({ ran: false, errors: ["Could not find the function public.hr_process_due_exits"] });
    });

    it("when the job and pay applier cannot be called the exits are still processed", async () => {
      const a = admin({ data: null, error: { message: "unreachable" } }, { data: { effects_applied: 1, access_removed: 1, deactivated_user_ids: [U1], access_blocked: [], failed: 0, failures: [] } });
      const res = await GET(req());
      expect(res.status).toBe(500);
      expect((await res.json()).exits).toMatchObject({ ran: true, effectsApplied: 1 });
      expect(a.updateUserById).toHaveBeenCalledTimes(1);
    });
  });
});
