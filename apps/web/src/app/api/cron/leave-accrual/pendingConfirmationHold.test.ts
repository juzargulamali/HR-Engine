import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin } from "@/lib/cron/testing/stubAdmin";

/**
 * Future-hire safeguard (DESIGN4): after activation an active employee WITHOUT a current Annual confirmation is held for Annual only, reason `confirmation_pending`,
 * even when the history is clean (a genuine starter, a zero starter). Confirmed employees keep running. Mock admin client; the SQL twin is proven in the RLS tests.
 * People are FICTIONAL.
 */
const SECRET = "test-cron-secret";
const POLICY = "22222222-2222-2222-2222-222222222221";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const emp = (n: number, o: Record<string, unknown> = {}) => ({ id: id(n), company_id: "aaaaaaaa-0000-0000-0000-00000000000a", country_code: "AE", hire_date: "2026-06-01", created_at: "2026-05-20T08:00:00Z", ...o });
const confirmation = (employeeId: string, covered: number) => ({ id: "c0000001-0000-0000-0000-000000000000", employee_id: employeeId, boundary_at: "2026-12-19T10:00:00Z", entitlement_covered: covered, basis_missing_reason: null });

function world(employees: unknown[], confirmations: unknown[], batch?: (rows: unknown[]) => unknown[]) {
  return stubAdmin({
    tables: {
      policy_versions: [{ id: POLICY, country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
      policy_leave_types: [{ policy_version_id: POLICY, leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
      employees,
      employment_contracts: [],
      leave_balances: [],
      leave_ledger: [],
      leave_balance_confirmations: confirmations,
    },
    rpc: {
      automation_job_enabled: () => ({ data: true, error: null }),
      automation_record_run: () => ({ data: null, error: null }),
      leave_accrual_post_batch: (a) => ({ data: { results: batch ? batch(a.p_rows as unknown[]) : (a.p_rows as unknown[]).map(() => ({ outcome: "posted" })) }, error: null }),
    },
  });
}
const get = (stub: ReturnType<typeof world>, qs = "") => {
  vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
  return GET(new Request(`https://example.test/api/cron/leave-accrual${qs}`, { headers: { authorization: `Bearer ${SECRET}` } }));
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

describe("Annual accrual holds an employee without a current confirmation (confirmation_pending)", () => {
  it("a clean-history genuine starter with no confirmation is HELD in the preview and in a real run: nothing is posted", async () => {
    const stub = world([emp(1)], []);
    const preview = await (await get(stub, "?mode=preview")).json();
    expect(preview.wouldPost).toBe(0);
    expect(preview.held_for_hr_reconciliation).toEqual([expect.objectContaining({ employeeId: id(1), reasonCode: "confirmation_pending" })]);
    const run = world([emp(1)], []);
    const body = await (await get(run)).json();
    expect(body.entriesPosted).toBe(0);
    expect(run.calls.rpcs.filter((r) => r.fn === "leave_accrual_post_batch")).toEqual([]);
  });

  it("only the unconfirmed employee is held: a confirmed colleague still accrues in the same run", async () => {
    const stub = world([emp(1), emp(2)], [confirmation(id(2), 0)]);
    const preview = await (await get(stub, "?mode=preview")).json();
    expect(preview.postings.map((p: { employeeId: string }) => p.employeeId)).toEqual([id(2)]);
    expect(preview.held_for_hr_reconciliation.map((h: { employeeId: string }) => h.employeeId)).toEqual([id(1)]);
  });

  it("a future hire is not reported as held and is not even loaded (nothing is due and they are not an eligible employee yet)", async () => {
    const stub = world([emp(3, { hire_date: "2027-02-01", created_at: "2026-12-01T08:00:00Z" })], []);
    const preview = await (await get(stub, "?mode=preview")).json();
    expect(preview.wouldPost).toBe(0);
    expect(preview.held_for_hr_reconciliation).toEqual([]);
  });
});

describe("the database's own confirmation_pending refusal is a HOLD, not a failure (backstop for a race with HR)", () => {
  const refuse = (code: string | null) => (rows: unknown[]) => rows.map(() => ({ outcome: "refused", reason: "Held: no current confirmation.", ...(code ? { reason_code: code } : {}) }));

  it("a row refused with reason_code confirmation_pending: HTTP 200 'completed', counted as held, the run is recorded as a success with the hold", async () => {
    const stub = world([emp(2)], [confirmation(id(2), 0)], refuse("confirmation_pending"));
    const res = await get(stub);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: "completed", entriesPosted: 0, refused: 0, heldByDatabase: 1 });
    const record = stub.calls.rpcs.find((r) => r.fn === "automation_record_run")!;
    expect(record.args).toMatchObject({ p_outcome: "success", p_reason: null });
    expect((record.args.p_counts as { total: Record<string, number> }).total).toMatchObject({ held: 1 });
  });

  it("a row refused with reason_code not_in_scope (left, deleted or not started between planning and posting) is a HOLD too: HTTP 200, counted ONCE as held, recorded as a success", async () => {
    const stub = world([emp(2)], [confirmation(id(2), 0)], refuse("not_in_scope"));
    const res = await get(stub);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "completed", entriesPosted: 0, refused: 0, heldByDatabase: 1 });
    const record = stub.calls.rpcs.find((r) => r.fn === "automation_record_run")!;
    expect(record.args).toMatchObject({ p_outcome: "success", p_reason: null });
    expect((record.args.p_counts as { total: Record<string, number> }).total).toEqual({ held: 1 });
  });

  it("any other refusal is still a failure (HTTP 500, run recorded as failed)", async () => {
    const stub = world([emp(2)], [confirmation(id(2), 0)], refuse(null));
    const res = await get(stub);
    expect(res.status).toBe(500);
    expect(stub.calls.rpcs.find((r) => r.fn === "automation_record_run")!.args).toMatchObject({ p_outcome: "failed" });
  });
});
