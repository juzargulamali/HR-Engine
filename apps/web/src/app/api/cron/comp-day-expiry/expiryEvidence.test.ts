import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin } from "@/lib/cron/testing/stubAdmin";

/** QA PR #131 (D3, D8): Recovery expiry rows carry expected_country; stale outcomes are counted and reported, never retried in-run. MOCK admin client; fictional people. */
const SECRET = "test-cron-secret";
const e1 = "00000000-0000-0000-0000-000000000001";
const e2 = "00000000-0000-0000-0000-000000000002";
const led = (o: Record<string, unknown>) => ({ reversal_of_id: null, reference_id: null, expiry_date: null, txn_date: "2026-01-01", created_at: "2026-01-01T08:00:00Z", ...o });

function world(rpc: (rows: unknown[]) => unknown) {
  return stubAdmin({
    tables: {
      employees: [{ id: e1, company_id: "aaaaaaaa-0000-0000-0000-00000000000a", country_code: "AE" }, { id: e2, company_id: "aaaaaaaa-0000-0000-0000-00000000000a", country_code: "PL" }],
      comp_day_ledger: [led({ id: "c1", employee_id: e1, entry_type: "earned", days: 3, expiry_date: "2026-06-30" }), led({ id: "c2", employee_id: e2, entry_type: "earned", days: 2, expiry_date: "2026-06-30" })],
    },
    rpc: {
      automation_job_enabled: () => ({ data: true, error: null }),
      automation_record_run: () => ({ data: null, error: null }),
      comp_expiry_post_batch: (a) => ({ data: { rows: rpc(a.p_rows as unknown[]) }, error: null }),
    },
  });
}
const get = (stub: ReturnType<typeof world>) => {
  vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
  return GET(new Request("https://example.test/api/cron/comp-day-expiry", { headers: { authorization: `Bearer ${SECRET}` } }));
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

describe("Recovery expiry evidence (mock admin client)", () => {
  it("every expiry row carries the employee's country (the time zone the plan used)", async () => {
    const stub = world((rows) => rows.map(() => ({ outcome: "posted" })));
    await get(stub);
    const rows = stub.calls.rpcs.filter((r) => r.fn === "comp_expiry_post_batch").flatMap((r) => r.args.p_rows as Array<Record<string, unknown>>);
    expect(rows.map((r) => [r.employee_id, r.expected_country]).sort()).toEqual([[e1, "AE"], [e2, "PL"]]);
  });

  it("a stale row is counted and reported by reason (ids stripped), is not a failure, and the posting function is called once (never retried in this run)", async () => {
    const stub = world((rows) => rows.map((_, i) => (i === 0 ? { outcome: "stale", reason: `The employee's country changed since the plan was made (${e1}).` } : { outcome: "posted" })));
    const res = await get(stub);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.stale).toBe(1);
    expect(body.entriesPosted).toBe(1);
    expect(body.staleReasons).toEqual({ "The employee's country changed since the plan was made ([id]).": 1 });
    expect(stub.calls.rpcs.filter((r) => r.fn === "comp_expiry_post_batch")).toHaveLength(1);
    expect(JSON.stringify(stub.calls.rpcs.find((r) => r.fn === "automation_record_run")!.args)).not.toContain(e1);
  });
});
