import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// This route is marked "server-only" so an accidental Client Component
// import fails at build time — vitest's Node environment isn't a Next.js
// build, so it throws on the bare import unless stubbed out here (same
// pattern as the leave-accrual cron route test).
vi.mock("server-only", () => ({}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(),
}));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";

const CRON_SECRET = "test-cron-secret";

function authorizedRequest(): Request {
  return new Request("https://example.test/api/cron/comp-day-expiry", {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
}

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", CRON_SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("GET /api/cron/comp-day-expiry", () => {
  it("returns HTTP 500 and never reads or posts any expiry row when the employees id/country_code lookup fails", async () => {
    // Before the fix, a failed query here silently fell through to an empty
    // map, so resolveCountryTimeZone's unrecognised-country fallback quietly
    // treated EVERY employee as Dubai for expiry purposes instead of their
    // own country. The fix must fail loudly and stop before touching
    // comp_day_ledger at all.
    const fromCalls: string[] = [];
    const admin = {
      from(table: string) {
        fromCalls.push(table);
        if (table === "employees") {
          return { select: () => Promise.resolve({ data: null, error: { message: "employees lookup failed" } }) };
        }
        throw new Error(`unexpected query against "${table}" — the route must return before reaching this point`);
      },
    };
    vi.mocked(createAdminClient).mockReturnValue(admin as unknown as ReturnType<typeof createAdminClient>);

    const response = await GET(authorizedRequest());
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ error: "employees lookup failed" });
    // Exactly one query was made, and it was the one that failed — nothing
    // in comp_day_ledger was ever read or written.
    expect(fromCalls).toEqual(["employees"]);
  });

  function ledgerAdmin(pages: unknown[], inserted: Array<Record<string, unknown>>) {
    let page = 0;
    return {
      from(table: string) {
        if (table === "employees") return { select: () => Promise.resolve({ data: [{ id: "e", country_code: "AE" }], error: null }) };
        const b: Record<string, unknown> = {
          select: () => b,
          order: () => b,
          range: () => b,
          upsert: (rows: Array<Record<string, unknown>>) => {
            inserted.push(...rows);
            return Promise.resolve({ error: null, count: rows.length });
          },
          then: (resolve: (v: unknown) => unknown) => Promise.resolve(pages[page++]).then(resolve),
        };
        return b;
      },
    };
  }

  it("a restored credit keeps its original expiry: the cancelled redemption no longer consumes it, so the sweep expires it", async () => {
    const rows = [
      { id: "g", employee_id: "e", entry_type: "earned", days: 1, txn_date: "2020-01-01", expiry_date: "2020-06-29", reversal_of_id: null, created_at: "2020-01-01T08:00:00Z", reference_id: null },
      { id: "r", employee_id: "e", entry_type: "redeemed", days: -1, txn_date: "2020-02-01", expiry_date: null, reversal_of_id: null, created_at: "2020-02-01T08:00:00Z", reference_id: null },
      { id: "v", employee_id: "e", entry_type: "reversal", days: 1, txn_date: "2020-02-02", expiry_date: null, reversal_of_id: "r", created_at: "2020-02-02T08:00:00Z", reference_id: null },
    ];
    const inserted: Array<Record<string, unknown>> = [];
    vi.mocked(createAdminClient).mockReturnValue(ledgerAdmin([{ data: rows, error: null, count: 3 }], inserted) as never);
    const response = await GET(authorizedRequest());
    expect(response.status).toBe(200);
    expect(inserted).toEqual([expect.objectContaining({ days: -1, reference_id: "g", idempotency_key: "expiry:g" })]);
  });

  it("a second expiry for the same earned entry (partial expiry, then a late cancellation) gets a distinct idempotency key", async () => {
    const rows = [
      { id: "g", employee_id: "e", entry_type: "earned", days: 2, txn_date: "2020-01-01", expiry_date: "2020-06-29", reversal_of_id: null, created_at: "2020-01-01T08:00:00Z", reference_id: null },
      { id: "r", employee_id: "e", entry_type: "redeemed", days: -1, txn_date: "2020-02-01", expiry_date: null, reversal_of_id: null, created_at: "2020-02-01T08:00:00Z", reference_id: null },
      { id: "x", employee_id: "e", entry_type: "expired", days: -1, txn_date: "2020-06-30", expiry_date: null, reversal_of_id: null, created_at: "2020-06-30T08:00:00Z", reference_id: "g" },
      { id: "v", employee_id: "e", entry_type: "reversal", days: 1, txn_date: "2020-07-05", expiry_date: null, reversal_of_id: "r", created_at: "2020-07-05T08:00:00Z", reference_id: null },
    ];
    const inserted: Array<Record<string, unknown>> = [];
    vi.mocked(createAdminClient).mockReturnValue(ledgerAdmin([{ data: rows, error: null, count: 4 }], inserted) as never);
    await GET(authorizedRequest());
    expect(inserted).toEqual([expect.objectContaining({ days: -1, idempotency_key: "expiry:g:1" })]);
  });

  it("QA item 1: a day that expired before the spend was decided is scheduled for expiry; the spend consumed the valid day", async () => {
    const rows = [
      { id: "lapsed", employee_id: "e", entry_type: "earned", days: 1, txn_date: "2020-01-01", expiry_date: "2020-06-29", reference_id: null, reversal_of_id: null, created_at: "2020-01-01T08:00:00Z" },
      { id: "valid", employee_id: "e", entry_type: "earned", days: 1, txn_date: "2020-01-02", expiry_date: "2099-01-01", reference_id: null, reversal_of_id: null, created_at: "2020-01-02T08:00:00Z" },
      // approved on 2020-07-01 (after the first day expired); the leave itself starts much later, which must not change which credit it consumed
      { id: "spend", employee_id: "e", entry_type: "redeemed", days: -1, txn_date: "2020-09-01", expiry_date: null, reference_id: null, reversal_of_id: null, created_at: "2020-07-01T08:00:00Z" },
    ];
    const inserted: Array<Record<string, unknown>> = [];
    vi.mocked(createAdminClient).mockReturnValue(ledgerAdmin([{ data: rows, error: null, count: 3 }], inserted) as never);
    await GET(authorizedRequest());
    expect(inserted).toEqual([expect.objectContaining({ days: -1, reference_id: "lapsed", idempotency_key: "expiry:lapsed" })]);
  });

  it("returns 500 and posts nothing when the ledger read is truncated", async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const pages = [{ data: [{ id: "g", employee_id: "e", entry_type: "earned", days: 1, txn_date: "2020-01-01", expiry_date: "2020-02-01", reversal_of_id: null, created_at: "2020-01-01T08:00:00Z", reference_id: null }], error: null, count: 9 }, { data: [], error: null, count: 9 }];
    vi.mocked(createAdminClient).mockReturnValue(ledgerAdmin(pages, inserted) as never);
    const response = await GET(authorizedRequest());
    expect(response.status).toBe(500);
    expect(inserted).toEqual([]);
  });
});
