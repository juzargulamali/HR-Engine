import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin } from "@/lib/cron/testing/stubAdmin";

/**
 * Future-hire safeguard for Recovery expiry (DESIGN4): no current Recovery confirmation => the lapse is HELD (`confirmation_pending`), not posted. A person outside
 * the reviewed population (not active) with a proposed expiry is counted separately. Mock admin client; FICTIONAL people.
 */
const SECRET = "test-cron-secret";
const A = "aaaaaaaa-0000-0000-0000-00000000000a";
const e1 = "00000000-0000-0000-0000-000000000001";
const e2 = "00000000-0000-0000-0000-000000000002";
const e3 = "00000000-0000-0000-0000-000000000003";
const led = (o: Record<string, unknown>) => ({ reversal_of_id: null, reference_id: null, txn_date: "2026-01-01", created_at: "2026-01-01T08:00:00Z", ...o });
const lapsed = (employee: string, creditId: string) => led({ id: creditId, employee_id: employee, entry_type: "earned", days: 2, expiry_date: "2026-06-30" });
const employee = (idv: string, o: Record<string, unknown> = {}) => ({ id: idv, company_id: A, country_code: "AE", employment_status: "active", hire_date: "2024-01-01", deleted_at: null, ...o });

function world(employees: unknown[], confirmations: unknown[], ledger: unknown[], batch?: (rows: unknown[]) => unknown[]) {
  return stubAdmin({
    tables: { employees, comp_day_ledger: ledger, leave_balance_confirmations: confirmations },
    rpc: {
      automation_job_enabled: () => ({ data: true, error: null }),
      automation_record_run: () => ({ data: null, error: null }),
      comp_expiry_post_batch: (a) => ({ data: { results: batch ? batch(a.p_rows as unknown[]) : (a.p_rows as unknown[]).map(() => ({ outcome: "posted" })) }, error: null }),
    },
  });
}
const get = (stub: ReturnType<typeof world>, qs = "") => {
  vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
  return GET(new Request(`https://example.test/api/cron/comp-day-expiry${qs}`, { headers: { authorization: `Bearer ${SECRET}` } }));
};
beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-19T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Recovery expiry holds a person without a current Recovery confirmation (confirmation_pending)", () => {
  it("only the confirmed person's lapse is posted; the unconfirmed person's is held and never reaches the posting function", async () => {
    const ledger = [lapsed(e1, "c1"), lapsed(e2, "c2")];
    const confirmations = [{ employee_id: e1 }];
    const preview = await (await get(world([employee(e1), employee(e2)], confirmations, ledger), "?mode=preview")).json();
    expect(preview.postings.map((p: { employeeId: string }) => p.employeeId)).toEqual([e1]);
    expect(preview.heldForReview).toEqual([expect.objectContaining({ employeeId: e2, reasonCode: "confirmation_pending" })]);
    const run = world([employee(e1), employee(e2)], confirmations, ledger);
    const body = await (await get(run)).json();
    expect(body.entriesPosted).toBe(1);
    expect(run.calls.rpcs.filter((r) => r.fn === "comp_expiry_post_batch").flatMap((r) => r.args.p_rows as Array<{ employee_id: string }>).map((r) => r.employee_id)).toEqual([e1]);
  });

  it("a proposed expiry for someone who is not active is held and counted as outside the scope (even when they HAVE a current Recovery confirmation)", async () => {
    const preview = await (await get(world([employee(e1), employee(e3, { employment_status: "terminated" })], [{ employee_id: e1 }], [lapsed(e1, "c1"), lapsed(e3, "c3")]), "?mode=preview")).json();
    expect(preview.postings.map((p: { employeeId: string }) => p.employeeId)).toEqual([e1]);
    expect(preview.outsideScope).toEqual({ people: 1, lots: 1, days: 2, heldForReview: 0 });
    // the same leaver WITH a current confirmation: still never a posting
    const confirmedLeaver = await (await get(world([employee(e1), employee(e3, { employment_status: "terminated" })], [{ employee_id: e1 }, { employee_id: e3 }], [lapsed(e1, "c1"), lapsed(e3, "c3")]), "?mode=preview")).json();
    expect(confirmedLeaver.postings.map((p: { employeeId: string }) => p.employeeId)).toEqual([e1]);
    expect(confirmedLeaver.outsideScope).toEqual({ people: 1, lots: 1, days: 2, heldForReview: 0 });
    const run = world([employee(e1), employee(e3, { employment_status: "terminated" })], [{ employee_id: e1 }, { employee_id: e3 }], [lapsed(e1, "c1"), lapsed(e3, "c3")]);
    await get(run);
    expect(run.calls.rpcs.filter((r) => r.fn === "comp_expiry_post_batch").flatMap((r) => r.args.p_rows as Array<{ employee_id: string }>).map((r) => r.employee_id)).toEqual([e1]);
  });
});

describe("an unreadable confirmations table is a failed read, never 'nobody is confirmed'", () => {
  it("the run stops with 500 and posts nothing (preview too)", async () => {
    const stub = stubAdmin({ tables: { employees: [employee(e1)], comp_day_ledger: [lapsed(e1, "c1")], leave_balance_confirmations: () => ({ error: "confirmations unreadable" }) }, rpc: { automation_job_enabled: () => ({ data: true, error: null }), automation_record_run: () => ({ data: null, error: null }) } });
    const res = await get(stub);
    expect(res.status).toBe(500);
    expect(stub.calls.rpcs.map((r) => r.fn)).not.toContain("comp_expiry_post_batch");
    expect((await get(stub, "?mode=preview")).status).toBe(500);
  });
});

describe("the database's confirmation_pending refusal is a HOLD, not a failure", () => {
  it("HTTP 200, counted as held; another refusal still fails the run", async () => {
    const held = world([employee(e1)], [{ employee_id: e1 }], [lapsed(e1, "c1")], (rows) => rows.map(() => ({ outcome: "refused", reason: "Held.", reason_code: "confirmation_pending" })));
    const res = await get(held);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "completed", entriesPosted: 0, refused: 0, heldByDatabase: 1 });
    const outside = world([employee(e1)], [{ employee_id: e1 }], [lapsed(e1, "c1")], (rows) => rows.map(() => ({ outcome: "refused", reason: "Held: not in scope.", reason_code: "not_in_scope" })));
    const oRes = await get(outside);
    expect(oRes.status).toBe(200);
    expect(await oRes.json()).toMatchObject({ status: "completed", entriesPosted: 0, refused: 0, heldByDatabase: 1 });
    expect((outside.calls.rpcs.find((r) => r.fn === "automation_record_run")!.args.p_counts as { total: Record<string, number> }).total).toMatchObject({ held: 1 });
    const other = world([employee(e1)], [{ employee_id: e1 }], [lapsed(e1, "c1")], (rows) => rows.map(() => ({ outcome: "refused", reason: "No." })));
    expect((await get(other)).status).toBe(500);
  });
});
