import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET as accrual } from "./leave-accrual/route";
import { GET as expiry } from "./comp-day-expiry/route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin } from "@/lib/cron/testing/stubAdmin";

/**
 * QA PR #131 item D8a. An explicit `mode` that is not exactly a supported one must NEVER post: 400, no reads, no rpc, no writes, even with the owner's switch ON.
 * The admin client is a MOCK (stubAdmin, records every read, write and rpc); the real-PostgreSQL version (row counts before/after) is in packages/rls-tests/test/lv_cron_automation.rls.test.ts.
 * Fictional data.
 */
const SECRET = "test-cron-secret";
const E1 = "00000000-0000-0000-0000-000000000001";
const POLICY = "22222222-2222-2222-2222-222222222221";

function world() {
  return stubAdmin({
    tables: {
      policy_versions: [{ id: POLICY, country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
      policy_leave_types: [{ policy_version_id: POLICY, leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
      employees: [{ id: E1, company_id: "aaaaaaaa-0000-0000-0000-00000000000a", country_code: "AE", hire_date: "2024-01-01", created_at: "2024-01-01T07:00:00Z" }],
      employment_contracts: [],
      leave_balances: [],
      leave_ledger: [],
      // The employee is confirmed for both kinds (the future-hire safeguard would otherwise hold them): Annual boundary long ago covering 0, Recovery any current row.
      leave_balance_confirmations: (f) => [{ id: "c0000001-0000-0000-0000-000000000000", employee_id: E1, boundary_at: "2000-01-01T00:00:00Z", entitlement_covered: f.eq.some(([c, v]) => c === "leave_kind" && v === "annual") ? 0 : null, basis_missing_reason: null }],
      comp_day_ledger: [{ id: "c1", employee_id: E1, entry_type: "earned", days: 3, txn_date: "2026-01-01", expiry_date: "2026-06-30", reference_id: null, reversal_of_id: null, created_at: "2026-01-01T08:00:00Z" }],
    },
    rpc: {
      automation_job_enabled: () => ({ data: true, error: null }), // the owner's switch is ON
      automation_record_run: () => ({ data: null, error: null }),
      leave_accrual_post_batch: (a) => ({ data: { rows: (a.p_rows as unknown[]).map(() => ({ outcome: "posted" })) }, error: null }),
      comp_expiry_post_batch: (a) => ({ data: { rows: (a.p_rows as unknown[]).map(() => ({ outcome: "posted" })) }, error: null }),
    },
  });
}
type Handler = (request: Request) => Promise<Response>;
const call = (route: Handler, name: string, qs: string) => {
  const stub = world();
  vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
  return route(new Request(`https://example.test/api/cron/${name}${qs}`, { headers: { authorization: `Bearer ${SECRET}` } })).then((res) => ({ res, stub }));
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

const BAD = ["?mode=prevew", "?mode=", "?mode=POST", "?mode=Preview", "?mode=PREVIEW", "?mode=Preflight", "?mode=run", "?mode=post", "?mode=%20preview", "?mode=preview%20", "?mode=preview&mode=run", "?mode=run&mode=preview", "?mode=null", "?mode=0", "?mode"];
const routes: Array<[string, Handler]> = [
  ["leave-accrual", accrual],
  ["comp-day-expiry", expiry],
];

describe.each(routes)("%s: an explicit malformed, unknown, empty or wrong-case mode never posts (switch ON)", (name, route) => {
  it.each(BAD)("%s -> 400, zero reads, zero rpc calls, zero writes", async (qs) => {
    const { res, stub } = await call(route, name, qs);
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(String(body.error)).toMatch(/mode/i);
    expect(stub.calls.rpcs).toEqual([]);
    expect(stub.calls.reads).toEqual([]);
    expect(stub.calls.inserts).toEqual([]);
    expect(stub.calls.upserts).toEqual([]);
  });

  it("no mode at all is still the authorised posting run (switch ON): it asks the switch and posts through the batch function", async () => {
    const { res, stub } = await call(route, name, "");
    expect(res.status).toBe(200);
    expect(stub.calls.rpcs.map((r) => r.fn)).toContain(name === "leave-accrual" ? "leave_accrual_post_batch" : "comp_expiry_post_batch");
  });

  it.each(["?mode=preview", "?mode=preflight"])("%s stays read-only: no rpc at all (not even the switch), no writes", async (qs) => {
    const { res, stub } = await call(route, name, qs);
    expect(res.status).toBe(200);
    expect(stub.calls.rpcs).toEqual([]);
    expect(stub.calls.inserts).toEqual([]);
    expect(stub.calls.upserts).toEqual([]);
  });

  it("a wrong secret is still 401 before the mode is even looked at", async () => {
    const stub = world();
    vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
    const res = await route(new Request(`https://example.test/api/cron/${name}?mode=prevew`, { headers: { authorization: "Bearer nope" } }));
    expect(res.status).toBe(401);
    expect(stub.calls.rpcs).toEqual([]);
  });
});
