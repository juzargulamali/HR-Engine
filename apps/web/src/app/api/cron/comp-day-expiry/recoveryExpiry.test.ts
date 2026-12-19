import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin, type RpcHandler } from "@/lib/cron/testing/stubAdmin";

/**
 * Recovery expiry planner / preview / posting through the real route. The admin client is a MOCK (stubAdmin: no database, no SQL); the write-time re-verification and the
 * locks are proven against real PostgreSQL in packages/rls-tests. People and figures are FICTIONAL.
 */
const SECRET = "test-cron-secret";
const A = "aaaaaaaa-0000-0000-0000-00000000000a";
const B = "bbbbbbbb-0000-0000-0000-00000000000b";
const e1 = "00000000-0000-0000-0000-000000000001";
const e2 = "00000000-0000-0000-0000-000000000002";
const e3 = "00000000-0000-0000-0000-000000000003";
const led = (o: Record<string, unknown>) => ({ reversal_of_id: null, reference_id: null, expiry_date: null, txn_date: "2026-01-01", created_at: "2026-01-01T08:00:00Z", ...o });

function world(opts: { employees?: unknown[]; ledger: unknown[]; rpc?: Record<string, RpcHandler>; cap?: number }) {
  return stubAdmin({
    cap: opts.cap,
    tables: { employees: opts.employees ?? [{ id: e1, company_id: A, country_code: "AE" }, { id: e2, company_id: B, country_code: "PL" }, { id: e3, company_id: A, country_code: "SA" }], comp_day_ledger: opts.ledger },
    rpc: {
      automation_job_enabled: () => ({ data: true, error: null }),
      automation_record_run: () => ({ data: null, error: null }),
      comp_expiry_post_batch: (a) => ({ data: { results: (a.p_rows as unknown[]).map(() => ({ outcome: "posted" })) }, error: null }),
      ...(opts.rpc ?? {}),
    },
  });
}
const get = (stub: ReturnType<typeof world>, qs = "") => {
  vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
  return GET(new Request(`https://example.test/api/cron/comp-day-expiry${qs}`, { headers: { authorization: `Bearer ${SECRET}` } }));
};
const wire = (stub: ReturnType<typeof world>) => stub.calls.rpcs.filter((r) => r.fn === "comp_expiry_post_batch").flatMap((r) => r.args.p_rows as Array<Record<string, unknown>>);

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-19T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// e1 (company A, AE): 25 undated opening + an unclassified undated credit + a dated credit of 5 with 2 spent, lapsed => partial expiry of 3.
// e2 (company B, PL): one whole credit that lapsed.
const ledger = [
  led({ id: "open", employee_id: e1, entry_type: "earned", days: 25, expiry_date: null, created_at: "2025-01-01T00:00:00Z" }),
  led({ id: "uncl", employee_id: e1, entry_type: "adjustment", days: 4, created_at: "2025-02-01T00:00:00Z" }),
  led({ id: "c5", employee_id: e1, entry_type: "earned", days: 5, expiry_date: "2026-06-30", created_at: "2026-01-01T08:00:00Z" }),
  led({ id: "s2", employee_id: e1, entry_type: "redeemed", days: -2, created_at: "2026-02-01T08:00:00Z", txn_date: "2026-02-10" }),
  led({ id: "p1", employee_id: e2, entry_type: "earned", days: 1, expiry_date: "2026-11-01", created_at: "2026-05-01T08:00:00Z" }),
  led({ id: "f1", employee_id: e3, entry_type: "earned", days: 2, expiry_date: "2027-03-01", created_at: "2026-09-01T08:00:00Z" }),
];

describe("Recovery expiry preview and posting (mock admin client)", () => {
  it("preview: partial expiry (5 credit, 2 spent => 3 lapse), the whole lapsed credit, undated and unclassified days never expire, a not-yet-due credit stays; nothing is written and no switch is read", async () => {
    const stub = world({ ledger });
    const res = await get(stub, "?mode=preview");
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.mode).toBe("preview");
    expect(body.postings).toEqual(expect.arrayContaining([expect.objectContaining({ creditId: "c5", days: 3, partial: true, creditSize: 5 }), expect.objectContaining({ creditId: "p1", days: 1, partial: false })]));
    expect(body.wouldPost).toBe(2);
    expect(body.wouldExpireDays).toBe(4);
    expect(body.undatedDaysNeverExpire).toBe(29);
    expect(stub.calls.rpcs).toEqual([]);
  });

  it("posting posts exactly the preview rows through comp_expiry_post_batch (parity), with positive lapsed days and the legacy idempotency key", async () => {
    const preview = await (await get(world({ ledger }), "?mode=preview")).json();
    const stub = world({ ledger });
    const res = await get(stub);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: "completed", entriesPosted: 2, stale: 0, refused: 0 });
    expect(wire(stub).map((r) => [r.employee_id, r.credit_id, r.days])).toEqual(preview.postings.map((p: { employeeId: string; creditId: string; days: number }) => [p.employeeId, p.creditId, p.days]));
    expect(wire(stub)[0]).toMatchObject({ entry_type: "expired", reference_type: "comp_day_expiry_sweep", idempotency_key: expect.stringMatching(/^expiry:/) });
  });

  it("switch OFF: 200 'disabled' before any data is read (no preview body), no posting call, no run recorded; unreadable switch: 500 and nothing read", async () => {
    const off = world({ ledger, rpc: { automation_job_enabled: () => ({ data: false, error: null }) } });
    const body = await (await get(off)).json();
    expect(body).toMatchObject({ status: "disabled", entriesPosted: 0 });
    expect(body.wouldPost).toBeUndefined();
    expect(off.calls.reads).toEqual([]); // cheap: no employee or ledger data was read, nothing was planned
    expect(off.calls.rpcs.map((r) => r.fn)).toEqual(["automation_job_enabled"]);
    const bad = world({ ledger, rpc: { automation_job_enabled: () => ({ data: null, error: { message: "boom" } }) } });
    const res = await get(bad);
    expect(res.status).toBe(500);
    expect(bad.calls.reads).toEqual([]);
    expect(bad.calls.rpcs.map((r) => r.fn)).toEqual(["automation_job_enabled"]);
  });

  it("incomplete country data: 500, nothing posted, in preview and in a real run (which records a failed run)", async () => {
    const employees = [{ id: e1, company_id: A, country_code: "AE" }]; // e2 and e3 have ledger rows but no employee row
    const prev = await get(world({ employees, ledger }), "?mode=preview");
    expect(prev.status).toBe(500);
    const stub = world({ employees, ledger });
    const res = await get(stub);
    expect(res.status).toBe(500);
    expect(wire(stub)).toEqual([]);
    expect(stub.calls.rpcs.map((r) => r.fn)).toEqual(["automation_job_enabled", "automation_record_run"]);
    const reason = String(stub.calls.rpcs[1]!.args.p_reason);
    expect(reason).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/); // no ids in what HR can read
  });

  it("paged reads: a server row cap of 1 still reads everything and produces the same plan", async () => {
    const body = await (await get(world({ ledger, cap: 1 }), "?mode=preview")).json();
    expect(body.wouldPost).toBe(2);
  });

  it("a failed ledger read is a 500 and writes nothing", async () => {
    const stub = stubAdmin({ tables: { employees: [{ id: e1, company_id: A, country_code: "AE" }], comp_day_ledger: () => ({ error: "ledger boom" }) }, rpc: { automation_job_enabled: () => ({ data: true, error: null }), automation_record_run: () => ({ data: null, error: null }) } });
    vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
    const res = await GET(new Request("https://example.test/api/cron/comp-day-expiry", { headers: { authorization: `Bearer ${SECRET}` } }));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("Could not load the Recovery Leave ledger");
  });

  it("records per-company aggregate counts only; a stale row is skipped, a refused row fails the run", async () => {
    const stub = world({ ledger });
    await get(stub);
    const counts = stub.calls.rpcs.find((r) => r.fn === "automation_record_run")!.args.p_counts as { by_company: Record<string, Record<string, number>> };
    expect(counts.by_company[A]).toEqual({ posted: 1 });
    expect(counts.by_company[B]).toEqual({ posted: 1 });
    expect(JSON.stringify(stub.calls.rpcs.find((r) => r.fn === "automation_record_run"))).not.toContain(e1);

    const stale = world({ ledger, rpc: { comp_expiry_post_batch: (a) => ({ data: (a.p_rows as unknown[]).map(() => ({ outcome: "stale" })), error: null }) } });
    const r1 = await get(stale);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ stale: 2, entriesPosted: 0 });
    const refused = world({ ledger, rpc: { comp_expiry_post_batch: (a) => ({ data: (a.p_rows as unknown[]).map(() => ({ outcome: "refused", reason: "lapsed remainder changed" })), error: null }) } });
    const r2 = await get(refused);
    expect(r2.status).toBe(500);
    expect((await r2.json()).error).toContain("lapsed remainder changed");
  });

  it("repeated and concurrent runs post no duplicates (shared idempotency store in the mock)", async () => {
    const committed = new Set<string>();
    const handler: RpcHandler = (a) => ({ data: { results: (a.p_rows as Array<{ idempotency_key: string }>).map((r) => ({ outcome: committed.has(r.idempotency_key) ? "duplicate" : (committed.add(r.idempotency_key), "posted") })) }, error: null });
    const runs = await Promise.all([1, 2, 3].map(async () => (await get(world({ ledger, rpc: { comp_expiry_post_batch: handler } }))).json()));
    expect(runs.reduce((n, b) => n + b.entriesPosted, 0)).toBe(2);
    expect(committed.size).toBe(2);
  });

  it("a credit already expired by an earlier sweep posts nothing again", async () => {
    const swept = [...ledger, led({ id: "x1", employee_id: e1, entry_type: "expired", days: -3, reference_id: "c5", created_at: "2026-07-01T08:00:00Z", txn_date: "2026-07-01" }), led({ id: "x2", employee_id: e2, entry_type: "expired", days: -1, reference_id: "p1", created_at: "2026-11-02T08:00:00Z", txn_date: "2026-11-02" })];
    const body = await (await get(world({ ledger: swept }), "?mode=preview")).json();
    expect(body.wouldPost).toBe(0);
  });
});
