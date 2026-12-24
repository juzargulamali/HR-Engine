import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin, type RpcHandler } from "@/lib/cron/testing/stubAdmin";

/**
 * QA PR #131 (D8b, D3 TS side): Annual policy reads are complete or the run stops; missing policy rows are REPORTED; the local date of each country decides which policy is in force;
 * every posting row carries the evidence the database re-checks (hire date, country, FTE signature, policy version) and a faithful cap. The admin client is a MOCK (stubAdmin);
 * the write-time comparison itself is proven against real PostgreSQL in packages/rls-tests/test/lv_cron_automation.rls.test.ts. FICTIONAL people.
 */
const SECRET = "test-cron-secret";
const CO = "aaaaaaaa-0000-0000-0000-00000000000a";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const pol = (c: string) => `22222222-2222-2222-2222-22222222222${{ AE: 1, SA: 2, PL: 3, US: 4 }[c]}`;
const md5 = (t: string) => createHash("md5").update(t).digest("hex");

type Pol = { id: string; country_code: string; effective_from: string; effective_to: string | null };
type Type = { policy_version_id: string; leave_type_code: string; accrual_method: string; accrual_rate_per_period: null; max_balance_days: number | null; min_service_days_to_accrue: number };
const policy = (c: string, o: Partial<Pol> = {}): Pol => ({ id: pol(c), country_code: c, effective_from: "2020-01-01", effective_to: null, ...o });
const annual = (c: string, o: Partial<Type> = {}): Type => ({ policy_version_id: pol(c), leave_type_code: "annual", accrual_method: c === "PL" ? "annual_grant" : "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0, ...o });
const emp = (n: number, country: string, hire = "2024-01-01") => ({ id: id(n), company_id: CO, country_code: country, hire_date: hire, created_at: `${hire}T07:00:00Z` });

function world(w: { policies: Pol[]; types: Type[]; employees: unknown[]; contracts?: unknown[]; cap?: number; rpc?: Record<string, RpcHandler>; tables?: Record<string, unknown> }) {
  return stubAdmin({
    cap: w.cap,
    tables: {
      policy_versions: w.policies,
      policy_leave_types: w.types,
      employees: w.employees,
      employment_contracts: w.contracts ?? [],
      leave_balances: [],
      leave_ledger: [],
      // These fixtures predate the future-hire safeguard: every employee has a current Annual confirmation whose boundary is long before any fixture row and that covers 0 days,
      // so the confirmed formula equals the old lifetime delta and each test keeps proving the same arithmetic. The safeguard itself is tested in pendingConfirmationHold.test.ts.
      leave_balance_confirmations: (w.employees as Array<{ id: string }>).map((e, n) => ({ id: `c000000${n}-0000-0000-0000-000000000000`, employee_id: e.id, boundary_at: "2000-01-01T00:00:00Z", entitlement_covered: 0, basis_missing_reason: null })),
      ...(w.tables as object),
    } as never,
    rpc: {
      automation_job_enabled: () => ({ data: true, error: null }),
      automation_record_run: () => ({ data: null, error: null }),
      leave_accrual_post_batch: (a) => ({ data: { rows: (a.p_rows as unknown[]).map(() => ({ outcome: "posted" })) }, error: null }),
      ...(w.rpc ?? {}),
    },
  });
}
const get = (stub: ReturnType<typeof world>, qs = "") => {
  vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
  return GET(new Request(`https://example.test/api/cron/leave-accrual${qs}`, { headers: { authorization: `Bearer ${SECRET}` } }));
};
const wire = (stub: ReturnType<typeof world>) => stub.calls.rpcs.filter((r) => r.fn === "leave_accrual_post_batch").flatMap((r) => r.args.p_rows as Array<Record<string, unknown>>);
const posted = (stub: ReturnType<typeof world>) => stub.calls.rpcs.filter((r) => r.fn === "leave_accrual_post_batch").length;

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-19T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Annual policy reads are complete or the run stops (D8b)", () => {
  const all = { policies: [policy("AE"), policy("SA"), policy("PL")], types: [annual("AE"), annual("SA"), annual("PL")], employees: [emp(1, "AE"), emp(2, "SA"), emp(3, "PL", "2025-06-01")], contracts: [{ id: id(903), employee_id: id(3), start_date: "2025-06-01", fte_fraction: 1 }] };

  it("a server row cap of exactly 1 (policy_versions and policy_leave_types return ONE row per request) still reads every policy: all three countries are planned", async () => {
    const stub = world({ ...all, cap: 1 });
    const body = await (await get(stub, "?mode=preview")).json();
    expect(body.postings.map((p: { employeeId: string }) => p.employeeId).sort()).toEqual([id(1), id(2), id(3)]);
  });

  it("a failed read of policy_leave_types is a 500 and writes nothing", async () => {
    const stub = world({ ...all, tables: { policy_leave_types: (() => ({ error: "timeout" })) as never } });
    const res = await get(stub);
    expect(res.status).toBe(500);
    expect(posted(stub)).toBe(0);
  });

  it("a policy read that returns no row count (completeness cannot be proven) is a 500 with zero posting calls", async () => {
    const base = world({ ...all });
    // wrap the client: policy_leave_types answers without a count
    const orig = base.client.from.bind(base.client);
    (base.client as { from: unknown }).from = (table: string) => {
      const b = orig(table) as Record<string, (...a: unknown[]) => unknown>;
      if (table !== "policy_leave_types") return b;
      const sel = b.select!.bind(b);
      b.select = (cols: unknown) => sel(cols); // drops { count: "exact" }
      return b;
    };
    const res = await get(base);
    expect(res.status).toBe(500);
    expect(posted(base)).toBe(0);
    expect(String((await res.json()).error)).toMatch(/policy|leave type/i);
  });

  it("a failed read of policy_versions is a 500 with zero posting calls", async () => {
    const stub = world({ ...all, tables: { policy_versions: (() => ({ error: "timeout" })) as never } });
    const res = await get(stub);
    expect(res.status).toBe(500);
    expect(posted(stub)).toBe(0);
  });

  it("two active policies in force for one country on the same local date is ambiguous: 500, nothing posted", async () => {
    const stub = world({ ...all, policies: [...all.policies, { ...policy("AE"), id: "22222222-2222-2222-2222-2222222222ff" }] });
    const res = await get(stub);
    expect(res.status).toBe(500);
    expect(posted(stub)).toBe(0);
  });

  it("a policy row without an effective_from date is incomplete data: 500, nothing posted", async () => {
    const stub = world({ ...all, policies: [{ ...policy("AE"), effective_from: null as never }, policy("SA"), policy("PL")] });
    const res = await get(stub);
    expect(res.status).toBe(500);
    expect(posted(stub)).toBe(0);
  });
});

describe("missing policy rows are REPORTED, not silently 'nothing due' (D8b)", () => {
  it("a country with employees but no active policy, and a country whose policy has no Annual row, are listed in policyGaps (preview and run), with employee counts", async () => {
    const stub = world({
      policies: [policy("AE"), policy("SA")],
      types: [annual("AE"), { ...annual("SA"), leave_type_code: "sick" }],
      employees: [emp(1, "AE"), emp(2, "SA"), emp(3, "SA"), emp(4, "PL"), emp(5, "US")],
    });
    const preview = await (await get(stub, "?mode=preview")).json();
    expect(preview.policyGaps).toEqual(
      expect.arrayContaining([
        { countryCode: "SA", reason: "no_annual_leave_type", employees: 2 },
        { countryCode: "PL", reason: "no_active_policy", employees: 1 },
        { countryCode: "US", reason: "no_active_policy", employees: 1 },
      ]),
    );
    expect(preview.policyGaps).toHaveLength(3);
    expect(preview.postings.map((p: { employeeId: string }) => p.employeeId)).toEqual([id(1)]);
    const run = await (await get(stub)).json();
    expect(run.policyGaps).toEqual(preview.policyGaps);
  });

  it("no gaps when every employee country has an Annual row", async () => {
    const stub = world({ policies: [policy("AE")], types: [annual("AE")], employees: [emp(1, "AE")] });
    expect((await (await get(stub, "?mode=preview")).json()).policyGaps).toEqual([]);
  });

  it("no active policy anywhere: the note stays, every employee country is reported as a gap, nothing is posted", async () => {
    const stub = world({ policies: [], types: [], employees: [emp(1, "AE")] });
    const body = await (await get(stub)).json();
    expect(body.note).toMatch(/No active leave_rules policy/);
    expect(body.policyGaps).toEqual([{ countryCode: "AE", reason: "no_active_policy", employees: 1 }]);
    expect(posted(stub)).toBe(0);
  });
});

describe("local date boundaries per country (D8b)", () => {
  // 2026-12-18 21:30 UTC = 19 Dec 01:30 in Dubai, 00:30 19 Dec in Riyadh, but still 22:30 on 18 Dec in Warsaw.
  const nearMidnight = "2026-12-18T21:30:00Z";

  it("a Poland policy that starts on the 19th is NOT yet in force in Warsaw (still the 18th) although the 19th has begun in Dubai; the AE policy that starts on the 19th is", async () => {
    vi.setSystemTime(new Date(nearMidnight));
    const stub = world({
      policies: [policy("AE", { effective_from: "2026-12-19" }), policy("PL", { effective_from: "2026-12-19" })],
      types: [annual("AE"), annual("PL")],
      employees: [emp(1, "AE"), emp(2, "PL", "2025-06-01")],
      contracts: [{ id: id(902), employee_id: id(2), start_date: "2025-06-01", fte_fraction: 1 }],
    });
    const body = await (await get(stub, "?mode=preview")).json();
    expect(body.postings.map((p: { employeeId: string }) => p.employeeId)).toEqual([id(1)]);
    expect(body.policyGaps).toEqual([{ countryCode: "PL", reason: "no_active_policy", employees: 1 }]);
  });

  it("a Poland policy that ended on the 18th is STILL in force in Warsaw at that instant (the last day), although the 19th has begun in Dubai", async () => {
    vi.setSystemTime(new Date(nearMidnight));
    const stub = world({
      policies: [policy("PL", { effective_to: "2026-12-18" })],
      types: [annual("PL")],
      employees: [emp(2, "PL", "2025-06-01")],
      contracts: [{ id: id(902), employee_id: id(2), start_date: "2025-06-01", fte_fraction: 1 }],
    });
    const body = await (await get(stub, "?mode=preview")).json();
    expect(body.postings.map((p: { employeeId: string }) => p.employeeId)).toEqual([id(2)]);
    expect(body.postings[0].txnDate).toBe("2026-12-18");
  });

  it("an AE policy that ended on the 18th is over in Dubai on the 19th: nothing accrues, reported as a gap", async () => {
    vi.setSystemTime(new Date(nearMidnight));
    const stub = world({ policies: [policy("AE", { effective_to: "2026-12-18" })], types: [annual("AE")], employees: [emp(1, "AE")] });
    const body = await (await get(stub, "?mode=preview")).json();
    expect(body.postings).toEqual([]);
    expect(body.policyGaps).toEqual([{ countryCode: "AE", reason: "no_active_policy", employees: 1 }]);
  });

  it("the database-side filter is only a coarse OUTER bound: it covers every time zone (from <= latest local date, to >= earliest local date), so the per-country check above always sees the rows it needs", async () => {
    vi.setSystemTime(new Date(nearMidnight));
    const seen: Array<{ lte: unknown; gte: unknown; or: string[] }> = [];
    const stub = world({ policies: [policy("AE")], types: [annual("AE")], employees: [emp(1, "AE")], tables: { policy_versions: ((f: { lte: [string, unknown][]; gte: [string, unknown][]; or: string[] }) => (seen.push({ lte: f.lte, gte: f.gte, or: f.or }), [policy("AE")])) as never } });
    await get(stub, "?mode=preview");
    expect(seen[0]!.lte).toEqual([["effective_from", "2026-12-19"]]); // latest local date anywhere
    expect(seen[0]!.or).toEqual(["effective_to.is.null,effective_to.gte.2026-12-18"]); // earliest local date anywhere
  });
});

describe("each posting row carries the evidence the database re-checks (D3 TS side)", () => {
  it("expected_hire_date, expected_country, expected_policy_version_id and expected_fte_signature (md5 of the ordered 'start:fte(4dp)' list joined by '|') are on every row; no contracts hashes the empty string", async () => {
    const stub = world({
      policies: [policy("AE"), policy("PL")],
      types: [annual("AE"), annual("PL")],
      employees: [emp(1, "AE", "2024-01-01"), emp(2, "PL", "2024-03-01")],
      // deliberately out of order, one with 3-decimal and one whole fraction
      contracts: [
        { id: id(902), employee_id: id(2), start_date: "2025-01-01", fte_fraction: 0.5 },
        { id: id(901), employee_id: id(2), start_date: "2024-03-01", fte_fraction: "1.000" },
      ],
    });
    await get(stub);
    const rows = wire(stub);
    const ae = rows.find((r) => r.employee_id === id(1))!;
    const pl = rows.find((r) => r.employee_id === id(2));
    expect(ae).toMatchObject({ expected_hire_date: "2024-01-01", expected_country: "AE", expected_policy_version_id: pol("AE"), expected_fte_signature: md5("") });
    expect(md5("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    // Poland with an FTE change (1.000 from 2024-03-01, 0.5 from 2025-01-01), contracts read out of order: the signature sorts by start date.
    expect(pl).toMatchObject({ expected_country: "PL", expected_hire_date: "2024-03-01", expected_fte_signature: md5("2024-03-01:1.0000|2025-01-01:0.5000") });
  });

  it("a constant-FTE Polish employee: signature = md5('2025-06-01:1.0000|2025-06-01:1.0000') for two same-day contracts ordered by id, and the policy id of the in-force PL policy", async () => {
    const stub = world({
      policies: [policy("PL")],
      types: [annual("PL")],
      employees: [emp(2, "PL", "2025-06-01")],
      contracts: [
        { id: id(902), employee_id: id(2), start_date: "2025-06-01", fte_fraction: 1 },
        { id: id(901), employee_id: id(2), start_date: "2025-06-01", fte_fraction: "1.000" },
      ],
    });
    await get(stub);
    const [row] = wire(stub);
    expect(row).toMatchObject({ expected_country: "PL", expected_hire_date: "2025-06-01", expected_policy_version_id: pol("PL"), expected_fte_signature: md5("2025-06-01:1.0000|2025-06-01:1.0000") });
  });

  // HR Batch 1 (Q02, F8, LEAVE-06): the first half of this test used to assert that a maximum of 0 planned nothing. The policy maximum no longer reduces the Annual
  // entitlement that is due, so the entitlement is planned; what must still hold is that the wire row carries the policy's maximum faithfully (0 stays 0, never "none").
  it("a cap of 0 is sent as 0, never as 'no cap', and does not withhold the entitlement due; the wire row sends the policy cap faithfully (null only when the policy has none)", async () => {
    const zero = world({ policies: [policy("AE")], types: [annual("AE", { max_balance_days: 0 })], employees: [emp(1, "AE")] });
    const zbody = await (await get(zero, "?mode=preview")).json();
    expect(zbody.postings).toHaveLength(1);
    expect(zbody.postings[0].maxBalanceDays).toBe(0);
    const capped = world({ policies: [policy("AE")], types: [annual("AE", { max_balance_days: 40 })], employees: [emp(1, "AE")] });
    await get(capped);
    expect(wire(capped)[0]).toMatchObject({ max_balance_days: 40 });
    const none = world({ policies: [policy("AE")], types: [annual("AE")], employees: [emp(1, "AE")] });
    await get(none);
    expect(wire(none)[0]).toMatchObject({ max_balance_days: null });
  });

  it("stale outcomes are counted and REPORTED (by reason, no ids), the database is called once per batch (never retried in-run) and the run is not a failure", async () => {
    const stub = world({
      policies: [policy("AE")],
      types: [annual("AE")],
      employees: [emp(1, "AE"), emp(2, "AE")],
      rpc: { leave_accrual_post_batch: (a) => ({ data: { rows: (a.p_rows as unknown[]).map((_, i) => (i === 0 ? { outcome: "stale", reason: `The employee's hire date changed since the plan was made (${id(1)}).` } : { outcome: "posted" })) }, error: null }) },
    });
    const res = await get(stub);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.stale).toBe(1);
    expect(body.entriesPosted).toBe(1);
    expect(body.staleReasons).toEqual({ "The employee's hire date changed since the plan was made ([id]).": 1 });
    expect(posted(stub)).toBe(1);
    const record = stub.calls.rpcs.find((r) => r.fn === "automation_record_run")!;
    expect(JSON.stringify(record.args)).not.toContain(id(1));
  });
});
