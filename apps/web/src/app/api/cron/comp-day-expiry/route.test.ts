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

// All results here are MOCKED PostgREST responses (no database). The employee read is a paged builder: select(..., {count}).order().range(from, to).
function employeesBuilder(result: (from: number, to: number) => unknown) {
  let range: [number, number] = [0, 0];
  const b: Record<string, unknown> = {
    select: () => b,
    order: () => b,
    range: (from: number, to: number) => {
      range = [from, to];
      return b;
    },
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result(range[0], range[1])).then(resolve),
  };
  return b;
}
/** Employees served with a hard server cap of `cap` rows per response (the truncation PostgREST db-max-rows causes), exact total count. */
function cappedEmployees(all: Array<{ id: string; country_code: string | null }>, cap: number) {
  return employeesBuilder((from, to) => ({ data: all.slice(from, Math.min(to + 1, from + cap)), error: null, count: all.length }));
}

/** MOCK of the Recovery confirmations read: these fixtures predate the future-hire safeguard, so every fixture employee has a current Recovery confirmation. */
function confirmedAll() {
  const rows = ["e", "ae", "pl", "x"].map((id) => ({ id: `rc-${id}`, employee_id: id }));
  const b: Record<string, unknown> = { select: () => b, eq: () => b, order: () => b, range: () => b, then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve) };
  return b;
}

describe("GET /api/cron/comp-day-expiry", () => {
  it("returns HTTP 500 and never reads or posts any expiry row when the employees id/country_code lookup fails", async () => {
    // Before the fix, a failed query here silently fell through to an empty
    // map, so resolveCountryTimeZone's unrecognised-country fallback quietly
    // treated EVERY employee as Dubai for expiry purposes instead of their
    // own country. The fix must fail loudly and stop before touching
    // comp_day_ledger at all.
    const fromCalls: string[] = [];
    const admin = {
      rpc: (fn: string) => Promise.resolve({ data: fn === "automation_job_enabled" ? true : null, error: null }),
      from(table: string) {
        fromCalls.push(table);
        if (table === "employees") return employeesBuilder(() => ({ data: null, error: { message: "employees lookup failed" }, count: null }));
        throw new Error(`unexpected query against "${table}" — the route must return before reaching this point`);
      },
    };
    vi.mocked(createAdminClient).mockReturnValue(admin as unknown as ReturnType<typeof createAdminClient>);

    const response = await GET(authorizedRequest());
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ error: "Could not load employee countries: employees lookup failed" });
    // Exactly one query was made, and it was the one that failed — nothing
    // in comp_day_ledger was ever read or written.
    expect(fromCalls).toEqual(["employees"]);
  });

  function ledgerAdmin(pages: unknown[], inserted: Array<Record<string, unknown>>) {
    let page = 0;
    return {
      // MOCK service rpc surface: switch on, run record accepted, the posting function captures the wire rows into `inserted` and answers 'posted' for each.
      rpc(fn: string, args: { p_rows?: Array<Record<string, unknown>> } = {}) {
        if (fn === "automation_job_enabled") return Promise.resolve({ data: true, error: null });
        if (fn === "automation_record_run") return Promise.resolve({ data: null, error: null });
        inserted.push(...(args.p_rows ?? []));
        return Promise.resolve({ data: { results: (args.p_rows ?? []).map(() => ({ outcome: "posted" })) }, error: null });
      },
      from(table: string) {
        if (table === "employees") return cappedEmployees([{ id: "e", country_code: "AE" }], 1000);
        if (table === "leave_balance_confirmations") return confirmedAll();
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
    expect(inserted).toEqual([expect.objectContaining({ days: 1, reference_id: "g", idempotency_key: "expiry:g" })]);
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
    expect(inserted).toEqual([expect.objectContaining({ days: 1, idempotency_key: "expiry:g:1" })]);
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
    expect(inserted).toEqual([expect.objectContaining({ days: 1, reference_id: "lapsed", idempotency_key: "expiry:lapsed" })]);
  });

  it("returns 500 and posts nothing when the ledger read is truncated", async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const pages = [{ data: [{ id: "g", employee_id: "e", entry_type: "earned", days: 1, txn_date: "2020-01-01", expiry_date: "2020-02-01", reversal_of_id: null, created_at: "2020-01-01T08:00:00Z", reference_id: null }], error: null, count: 9 }, { data: [], error: null, count: 9 }];
    vi.mocked(createAdminClient).mockReturnValue(ledgerAdmin(pages, inserted) as never);
    const response = await GET(authorizedRequest());
    expect(response.status).toBe(500);
    expect(inserted).toEqual([]);
  });

  describe("employee country lookup completeness (mocked PostgREST results, real business-time code)", () => {
    // Warsaw is UTC+1 in December: 2026-12-17T20:30Z is 21:30 Warsaw on the 17th but 00:30 on the 18th in Dubai.
    const polishCredit = { id: "pl-g", employee_id: "pl", entry_type: "earned", days: 1, txn_date: "2026-06-20", expiry_date: "2026-12-18", reference_id: null, reversal_of_id: null, created_at: "2026-06-20T08:00:00Z" };
    const aeCredit = { id: "ae-g", employee_id: "ae", entry_type: "earned", days: 1, txn_date: "2026-06-20", expiry_date: "2026-12-17", reference_id: null, reversal_of_id: null, created_at: "2026-06-20T08:00:00Z" };
    const bothEmployees = [{ id: "ae", country_code: "AE" }, { id: "pl", country_code: "PL" }];
    function admin(employees: unknown, inserted: Array<Record<string, unknown>>, ledger: unknown[] = [polishCredit, aeCredit]) {
      let ledgerPage = 0;
      return {
        rpc(fn: string, args: { p_rows?: Array<Record<string, unknown>> } = {}) {
          if (fn === "automation_job_enabled") return Promise.resolve({ data: true, error: null });
          if (fn === "automation_record_run") return Promise.resolve({ data: null, error: null });
          inserted.push(...(args.p_rows ?? []));
        return Promise.resolve({ data: { results: (args.p_rows ?? []).map(() => ({ outcome: "posted" })) }, error: null });
        },
        from(table: string) {
          if (table === "employees") return employees;
          if (table === "leave_balance_confirmations") return confirmedAll();
          const b: Record<string, unknown> = {
            select: () => b,
            order: () => b,
            range: () => b,
            upsert: (rows: Array<Record<string, unknown>>) => {
              inserted.push(...rows);
              return Promise.resolve({ error: null, count: rows.length });
            },
            then: (resolve: (v: unknown) => unknown) => Promise.resolve(ledgerPage++ === 0 ? { data: ledger, error: null, count: ledger.length } : { data: [], error: null, count: ledger.length }).then(resolve),
          };
          return b;
        },
      };
    }
    afterEach(() => vi.useRealTimers());
    const at = (iso: string) => vi.useFakeTimers({ now: new Date(iso), toFake: ["Date"] });

    it("a capped employee response (one row per page) pages to the end: Poland is not treated as Dubai, no premature debit", async () => {
      at("2026-12-17T20:30:00Z");
      const inserted: Array<Record<string, unknown>> = [];
      vi.mocked(createAdminClient).mockReturnValue(admin(cappedEmployees(bothEmployees, 1), inserted) as never);
      const response = await GET(authorizedRequest());
      expect(response.status).toBe(200);
      // The AE credit (expiry 17 Dec) has lapsed (18 Dec in Dubai); the Polish credit (expiry 18 Dec) is not yet due at 21:30 Warsaw on the 17th.
      expect(inserted.map((r) => r.reference_id)).toEqual(["ae-g"]);
    });

    it("posts the Polish debit at Warsaw midnight on 18 Dec (2026-12-17T23:00Z, the credit's expiry date is the first lapsed day), not before", async () => {
      for (const [iso, expected] of [["2026-12-17T20:30:00Z", []], ["2026-12-17T22:59:00Z", []], ["2026-12-17T23:00:00Z", ["pl-g"]], ["2026-12-18T09:00:00Z", ["pl-g"]]] as const) {
        at(iso);
        const inserted: Array<Record<string, unknown>> = [];
        vi.mocked(createAdminClient).mockReturnValue(admin(cappedEmployees(bothEmployees, 1), inserted, [polishCredit]) as never);
        const response = await GET(authorizedRequest());
        expect(response.status).toBe(200);
        expect(inserted.map((r) => r.reference_id)).toEqual(expected);
        vi.useRealTimers();
      }
    });

    it("a successful but truncated employee read that omits an employee with ledger rows writes nothing and returns 500", async () => {
      at("2026-12-17T20:30:00Z");
      const inserted: Array<Record<string, unknown>> = [];
      // count says 1 row, the response has 1 row (the AE employee): internally consistent, but the Polish employee is absent.
      vi.mocked(createAdminClient).mockReturnValue(admin(cappedEmployees([{ id: "ae", country_code: "AE" }], 1), inserted) as never);
      const response = await GET(authorizedRequest());
      expect(response.status).toBe(500);
      expect((await response.json()).error).toMatch(/pl/);
      expect(inserted).toEqual([]);
    });

    it("a failed continuation page writes nothing and returns the could-not-load error", async () => {
      at("2026-12-17T20:30:00Z");
      const inserted: Array<Record<string, unknown>> = [];
      const flaky = employeesBuilder((from) => (from === 0 ? { data: [bothEmployees[0]], error: null, count: 2 } : { data: null, error: { message: "page 2 failed" }, count: null }));
      vi.mocked(createAdminClient).mockReturnValue(admin(flaky, inserted) as never);
      const response = await GET(authorizedRequest());
      expect(response.status).toBe(500);
      expect((await response.json()).error).toContain("Could not load employee countries");
      expect(inserted).toEqual([]);
    });

    it("an employee with no country, or an unrecognised one, is never defaulted to Dubai: no writes", async () => {
      at("2026-12-17T20:30:00Z");
      for (const country of [null, "XX"]) {
        const inserted: Array<Record<string, unknown>> = [];
        vi.mocked(createAdminClient).mockReturnValue(admin(cappedEmployees([{ id: "ae", country_code: "AE" }, { id: "pl", country_code: country }], 1000), inserted) as never);
        const response = await GET(authorizedRequest());
        expect(response.status).toBe(500);
        expect(inserted).toEqual([]);
      }
    });

    it("AE behaviour is unchanged: a UAE-only ledger still expires on the Dubai date", async () => {
      at("2026-12-17T20:30:00Z");
      const inserted: Array<Record<string, unknown>> = [];
      vi.mocked(createAdminClient).mockReturnValue(admin(cappedEmployees([{ id: "ae", country_code: "AE" }], 1000), inserted, [aeCredit]) as never);
      const response = await GET(authorizedRequest());
      expect(response.status).toBe(200);
      expect(inserted).toEqual([expect.objectContaining({ days: 1, reference_id: "ae-g", txn_date: "2026-12-18", idempotency_key: "expiry:ae-g" })]);
    });
  });
});
