import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET as accrualRoute } from "@/app/api/cron/leave-accrual/route";
import { GET as expiryRoute } from "@/app/api/cron/comp-day-expiry/route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin } from "@/lib/cron/testing/stubAdmin";
import { parseOwnerState, parseRunCounts } from "./db";
import { rowView } from "./server";
import { rowText } from "./wording";
import { stateJob } from "./fixtures";

/**
 * The counts the REAL routes write (captured from the automation_record_run call each route makes), shown the way the owner's state function returns them (by_company stripped, the nested
 * total kept): posted and held are read back, a partial run says "Partly done", and nothing is shown as 0 that was not read. FICTIONAL people.
 */
const A = "aaaaaaaa-0000-0000-0000-00000000000a";
const POLICY = "22222222-2222-4222-8222-222222222221";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const emp = (n: number, o: Record<string, unknown> = {}) => ({ id: id(n), company_id: A, country_code: "AE", hire_date: "2024-01-01", created_at: "2023-12-20T08:00:00Z", employment_status: "active", deleted_at: null, ...o });
const confirmation = (n: number) => ({ id: `c000000${n}-0000-0000-0000-000000000000`, employee_id: id(n), boundary_at: "2026-12-19T10:00:00Z", entitlement_covered: 0, basis_missing_reason: null });
const SECRET = "test-cron-secret";

function accrualWorld(employees: unknown[], confirmed: number[], batch: (rows: unknown[]) => unknown[]) {
  return stubAdmin({
    tables: {
      policy_versions: [{ id: POLICY, country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
      policy_leave_types: [{ policy_version_id: POLICY, leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
      employees,
      employment_contracts: [],
      leave_balances: [],
      leave_ledger: [],
      leave_balance_confirmations: confirmed.map(confirmation),
    },
    rpc: { automation_job_enabled: () => ({ data: true, error: null }), automation_record_run: () => ({ data: null, error: null }), leave_accrual_post_batch: (a) => ({ data: { results: batch(a.p_rows as unknown[]) }, error: null }) },
  });
}
function expiryWorld(employees: unknown[], confirmed: number[], ledger: unknown[], batch: (rows: unknown[]) => unknown[]) {
  return stubAdmin({
    tables: { employees, comp_day_ledger: ledger, leave_balance_confirmations: confirmed.map((n) => ({ id: `rc-${n}`, employee_id: id(n) })) },
    rpc: { automation_job_enabled: () => ({ data: true, error: null }), automation_record_run: () => ({ data: null, error: null }), comp_expiry_post_batch: (a) => ({ data: { results: batch(a.p_rows as unknown[]) }, error: null }) },
  });
}
const lapsed = (n: number, creditId: string) => ({ id: creditId, employee_id: id(n), entry_type: "earned", days: 2, txn_date: "2026-01-01", expiry_date: "2026-06-30", reference_id: null, reversal_of_id: null, created_at: "2026-01-01T08:00:00Z" });
const call = (route: (r: Request) => Promise<Response>, name: string, stub: ReturnType<typeof accrualWorld>) => {
  vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
  return route(new Request(`https://example.test/api/cron/${name}`, { headers: { authorization: `Bearer ${SECRET}` } }));
};
const written = (stub: ReturnType<typeof accrualWorld>) => stub.calls.rpcs.find((r) => r.fn === "automation_record_run")!.args as { p_outcome: "success" | "partial" | "failed"; p_counts: unknown };
/** What the owner's state function hands the app: by_company removed, everything else kept. */
const asOwnerSees = (counts: unknown) => {
  const { by_company: _stripped, ...rest } = counts as Record<string, unknown>;
  void _stripped;
  return rest;
};
const lastRunOf = (job: "leave_accrual" | "comp_day_expiry", rec: { p_outcome: string; p_counts: unknown }) => {
  const status = rec.p_outcome;
  const state = parseOwnerState({ operator: true, jobs: [stateJob(job, { enabled: true, state: status === "partial" ? "last_partial" : "last_ok", last_run: { status, reason_code: null, at: "2026-12-19T02:30:00Z", counts: asOwnerSees(rec.p_counts) } }), stateJob(job === "leave_accrual" ? "comp_day_expiry" : "leave_accrual")] })!;
  return rowView(job, state[job]).status!;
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

describe("what the owner reads back from the counts the real routes store", () => {
  it("Annual run: 2 posted, 1 held (not confirmed yet) are read back after a reload; the same person is not counted again as 'unconfirmed'", async () => {
    const stub = accrualWorld([emp(1), emp(2), emp(3)], [1, 2], (rows) => rows.map(() => ({ outcome: "posted" })));
    const res = await call(accrualRoute, "leave-accrual", stub);
    expect(res.status).toBe(200);
    const rec = written(stub);
    expect(rec.p_outcome).toBe("success");
    const status = lastRunOf("leave_accrual", rec);
    expect(status.lastRun).toMatchObject({ posted: 2, held: 1 });
    expect(rowText({ job: "leave_accrual", status }, null).line).toBe("Last run: 19 Dec, posted 2 · 1 held");
  });

  it("Annual run with nothing to post: a genuine zero is shown as zero (the stored total is an empty object)", async () => {
    const stub = accrualWorld([], [], (rows) => rows.map(() => ({ outcome: "posted" })));
    await call(accrualRoute, "leave-accrual", stub);
    const status = lastRunOf("leave_accrual", written(stub));
    expect(status.lastRun).toMatchObject({ posted: 0, held: 0 });
  });

  it("Annual PARTIAL run (one row posted, another refused for a real reason): stored as partial, shown as 'Partly done' with what was posted", async () => {
    const stub = accrualWorld([emp(1), emp(2)], [1, 2], (rows) => rows.map((_, i) => (i === 0 ? { outcome: "posted" } : { outcome: "refused", reason: "No." })));
    const res = await call(accrualRoute, "leave-accrual", stub);
    expect(res.status).toBe(500);
    const rec = written(stub);
    expect(rec.p_outcome).toBe("partial");
    const status = lastRunOf("leave_accrual", rec);
    expect(status.lastRun).toMatchObject({ posted: 1, held: 0 });
    expect(rowText({ job: "leave_accrual", status }, null).line).toBe("Partly done on 19 Dec: posted 1 · 0 held");
  });

  it("Recovery run: one posted, one held by the database as not_in_scope, one held for no confirmation: posted 1, held 2, each counted once", async () => {
    const stub = expiryWorld([emp(1), emp(2), emp(3)], [1, 2], [lapsed(1, "c1"), lapsed(2, "c2"), lapsed(3, "c3")], (rows) => rows.map((_, i) => (i === 0 ? { outcome: "posted" } : { outcome: "refused", reason: "Held: not in scope.", reason_code: "not_in_scope" })));
    const res = await call(expiryRoute, "comp-day-expiry", stub);
    expect(res.status).toBe(200);
    const status = lastRunOf("comp_day_expiry", written(stub));
    expect(status.lastRun).toMatchObject({ posted: 1, held: 2 });
  });

  it("a stored result in a shape nobody wrote is 'Result not available', never zero", () => {
    expect(parseRunCounts({ by_company: "x" })).toBeNull();
    expect(parseRunCounts({ total: { posted: -1 } })).toBeNull();
    expect(parseRunCounts({ by_company: { a: { posted: 2, held: 1 }, b: { posted: 1 } } })).toEqual({ posted: 3, held: 1 });
  });
});
