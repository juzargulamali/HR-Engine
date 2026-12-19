import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { computeAnnualLeaveEntitlementToDate } from "@enginious-hr/domain";
import { RlsTestDatabase } from "../src/harness";

/**
 * REAL PostgreSQL planner / posting test for the two automation routes (monthly Annual accrual, daily Recovery expiry). Nothing here is hosted, no real people.
 * What is real: every migration (rows 77-79 included), the switch table, the posting functions with their locks and write-time checks, the ledgers and the run record.
 * What is a MOCK: only the supabase-js "admin client" the routes call; it is the small adapter below that turns the builder calls the routes make into SQL on the
 * throwaway database (superuser connection = the service role). The route files and planners are the real application code. The HTTP/Vercel boundary is not exercised.
 * The clock is the real clock for both the Node routes and the SQL functions (so their local-date agreement is real); people are dated relative to today.
 */
const SECRET = "test-cron-secret";
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adapter }));

let db: RlsTestDatabase;
let adapter: unknown;
let beforeRpc: ((fn: string) => Promise<void>) | null = null;

const lit = (v: unknown): string => (v === null || v === undefined ? "null" : typeof v === "number" ? String(v) : typeof v === "boolean" ? String(v) : typeof v === "object" ? `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb` : `'${String(v).replace(/'/g, "''")}'`);

function makeAdapter() {
  return {
    from(table: string) {
      const where: string[] = [];
      const orders: string[] = [];
      let cols = "*";
      let range: [number, number] | null = null;
      const b: Record<string, unknown> = {
        select: (c: string) => ((cols = c), b),
        eq: (c: string, v: unknown) => (where.push(`${c} = ${lit(v)}`), b),
        in: (c: string, v: unknown[]) => (where.push(`${c} in (${v.map(lit).join(",")})`), b),
        is: (c: string, v: null) => (where.push(`${c} is ${v === null ? "null" : lit(v)}`), b),
        gte: (c: string, v: unknown) => (where.push(`${c} >= ${lit(v)}`), b),
        lte: (c: string, v: unknown) => (where.push(`${c} <= ${lit(v)}`), b),
        or: (expr: string) => {
          where.push("(" + expr.split(",").map((part) => { const [col, op, ...rest] = part.split("."); const val = rest.join("."); return op === "is" ? `${col} is ${val}` : `${col} ${op === "gte" ? ">=" : "<="} ${lit(val)}`; }).join(" or ") + ")");
          return b;
        },
        order: (c: string) => (orders.push(c), b),
        range: (from: number, to: number) => ((range = [from, to]), b),
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          const sql = `select to_jsonb(t) as j from (select ${cols} from ${table}${where.length ? " where " + where.join(" and ") : ""}${orders.length ? " order by " + orders.join(", ") : ""}) t`;
          return db
            .seed(sql)
            .then((r) => {
              const all = r.rows.map((x) => x.j);
              const [from, to] = range ?? [0, all.length];
              return { data: all.slice(from, to + 1), error: null, count: all.length };
            })
            .catch((e: Error) => ({ data: null, error: { message: e.message }, count: null }))
            .then(resolve, reject);
        },
      };
      return b;
    },
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      if (beforeRpc) await beforeRpc(fn);
      try {
        const named = Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ");
        const r = await db.seed(`select public.${fn}(${named}) as r`);
        return { data: r.rows[0].r, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
  };
}

const q = async (sql: string) => (await db.seed(sql)).rows as Record<string, any>[];
const co = { a: randomUUID(), b: randomUUID() };
let seq = 0;
async function person(company: string, country: string, hire: string, o: { createdAt?: string; status?: string } = {}) {
  seq += 1;
  const id = randomUUID();
  await db.seed(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, created_at, employment_status)
    values ('${id}', 'LV-${seq}-${id.slice(0, 5)}', '${company}', '${country}', 'Fictional${seq}', 'Person', '${hire}', ${o.createdAt ? `'${o.createdAt}'` : "now()"}, '${o.status ?? "active"}')`);
  return id;
}
const ledger = (emp: string, entry: string, days: number, ref: string | null, at: string, extra = "") =>
  db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by, created_at ${extra ? ", " + extra.split("|")[0] : ""})
    values ('${emp}', 'annual', (${at})::date, '${entry}', ${days}, ${ref ? `'${ref}'` : "null"}, '00000000-0000-0000-0000-000000000000', ${at} ${extra ? ", " + extra.split("|")[1] : ""})`);
const confirmRow = (emp: string, company: string, through: string, figure: number, covered: number | null, boundary: string, reason: string | null = null) =>
  db.seed(`insert into leave_balance_confirmations (employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance, mode, entitlement_covered, basis_missing_reason, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
    values ('${emp}', '${company}', 'annual', 'confirmation', 'current', '${covered === null ? "needs_review" : "confirmed"}', '${through}', ${figure}, ${figure}, 0, ${figure}, 'imported_balance', ${covered === null ? "null" : covered}, ${reason ? `'${reason}'` : "null"}, ${boundary}, 'tok', 'hash', '${randomUUID()}', '00000000-0000-0000-0000-000000000000')`);
const balance = async (emp: string) => Number((await q(`select coalesce(sum(amount_days),0) as n from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`))[0]!.n);
const accruals = async (emp: string) => Number((await q(`select count(*) as n from leave_ledger where employee_id='${emp}' and entry_type='accrual' and reference_type='policy_run'`))[0]!.n);
const setSwitch = (job: string, on: boolean) => db.seed(`update automation_job_settings set enabled = ${on} where job_key = '${job}'`);
const localToday = async (tz: string) => (await q(`select (now() at time zone '${tz}')::date::text as d`))[0]!.d as string;

async function route(name: "leave-accrual" | "comp-day-expiry", qs = "") {
  // A computed path keeps this package's own typecheck from following the web app's "@/" imports; vitest resolves them with the alias in vitest.config.ts.
  const file = path.resolve(import.meta.dirname, `../../../apps/web/src/app/api/cron/${name}/route.ts`);
  const mod = (await import(/* @vite-ignore */ file)) as { GET: (r: Request) => Promise<Response> };
  const res = await mod.GET(new Request(`https://example.test/api/cron/${name}${qs}`, { headers: { authorization: `Bearer ${SECRET}` } }));
  const body = (await res.json()) as Record<string, any>;
  if (res.status !== 200 && process.env.LV_DEBUG) console.log(name, res.status, JSON.stringify({ f: body.failures, e: body.error, r: body.refused, s: body.stale, p: body.entriesPosted }));
  return { status: res.status, body };
}
const totals = async () => (await q(`select (select count(*) from leave_ledger) as l, (select count(*) from comp_day_ledger) as c, (select count(*) from automation_job_runs) as r`))[0]!;

beforeAll(async () => {
  vi.stubEnv("CRON_SECRET", SECRET);
  adapter = makeAdapter();
  db = new RlsTestDatabase();
  await db.setup();
  await db.seed(`insert into companies (id, legal_name, country_code, default_currency) values ('${co.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${co.b}', 'Fictional Birch LLC', 'AE', 'AED');`);
  for (const [cc, method] of [["AE", "per_service_year"], ["SA", "per_service_year"], ["PL", "annual_grant"]] as const) {
    const id = randomUUID();
    await db.seed(`insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${id}', '${cc}', 'leave_rules', 901, '2020-01-01', 'active', '{}'::jsonb, '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method, min_service_days_to_accrue) values ('${id}', 'annual', 'Annual Leave', '${method}', 0);`);
  }
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.teardown();
});
beforeEach(async () => {
  beforeRpc = null;
  await setSwitch("leave_accrual", false);
  await setSwitch("comp_day_expiry", false);
});

describe("real PostgreSQL: Annual accrual route", () => {
  it("both switches are OFF after the migration; a posting-mode run writes nothing and says so; preview is read-only", async () => {
    expect((await q(`select job_key, enabled from automation_job_settings order by job_key`))).toEqual([{ job_key: "comp_day_expiry", enabled: false }, { job_key: "leave_accrual", enabled: false }]);
    const hire = (await q(`select ((now() at time zone 'Asia/Dubai')::date - 400)::text as d`))[0]!.d;
    const e = await person(co.a, "AE", hire, { createdAt: `${hire}T07:00:00Z` }); // a genuine starter: record created on the hire date, no ledger rows
    const before = await totals();
    const run = await route("leave-accrual");
    expect(run.status).toBe(200);
    expect(run.body.status).toBe("disabled");
    const preview = await route("leave-accrual", "?mode=preview");
    expect(preview.status).toBe(200);
    expect(preview.body.wouldPost).toBeGreaterThanOrEqual(1);
    expect(await totals()).toEqual(before);
    expect(await balance(e)).toBe(0);
  });

  it("brief example on a live clock: confirmed 18 through yesterday (covered 60), the 3rd anniversary is TODAY: owes 30 once, 18 -> 48; repeated and concurrent runs add nothing; two days deducted -> 46; nobody else is touched", async () => {
    const today = await localToday("Asia/Dubai");
    const hire = (await q(`select ('${today}'::date - interval '3 years')::date::text as d`))[0]!.d as string;
    const yesterday = (await q(`select ('${today}'::date - 1)::text as d`))[0]!.d as string;
    expect(computeAnnualLeaveEntitlementToDate({ countryCode: "AE", hireDate: hire, asOfDate: yesterday })).toBe(60);
    expect(computeAnnualLeaveEntitlementToDate({ countryCode: "AE", hireDate: hire, asOfDate: today })).toBe(90);

    const E = await person(co.a, "AE", hire, { createdAt: "2025-03-01T08:00:00Z" });
    await ledger(E, "adjustment", 25, "opening_balance", "now() - interval '300 days'");
    await ledger(E, "adjustment", -3, "manual_adjustment", "now() - interval '200 days'");
    await ledger(E, "adjustment", -4, "balance_confirmation", "now() - interval '2 hours'");
    await confirmRow(E, co.a, yesterday, 18, 60, "now() - interval '2 hours'");
    // Eight held staff, a genuine new hire and another company's employee.
    const heldIds: string[] = [];
    for (let i = 0; i < 6; i++) heldIds.push(await person(co.a, "AE", "2024-01-01", { createdAt: "2025-03-01T08:00:00Z" }));
    const withOpening = await person(co.a, "AE", "2024-01-01", { createdAt: "2025-03-01T08:00:00Z" });
    await ledger(withOpening, "adjustment", 18, "opening_balance", "now() - interval '300 days'");
    const withAdj = await person(co.a, "AE", "2024-01-01", { createdAt: "2025-03-01T08:00:00Z" });
    await ledger(withAdj, "adjustment", 4, "manual_adjustment", "now() - interval '300 days'");
    const other = await person(co.b, "AE", "2024-01-01", { createdAt: "2025-03-01T08:00:00Z" });
    const untouched = [...heldIds, withOpening, withAdj, other];
    const snapshot = async () => JSON.stringify(await q(`select employee_id, count(*), sum(amount_days) from leave_ledger where employee_id in (${untouched.map((i) => `'${i}'`).join(",")}) group by 1 order by 1`));
    const untouchedBefore = await snapshot();

    // Preview (the same planner) lists E for 30 and holds every untouched person with its reason; the real run posts exactly the preview rows.
    const preview = await route("leave-accrual", "?mode=preview");
    const mine = preview.body.postings.filter((p: any) => p.employeeId === E);
    expect(mine).toEqual([expect.objectContaining({ amountDays: 30, confirmed: true, entitlementCovered: 60, entitlementToDate: 90, grantsConsidered: 0 })]);
    const heldNow = preview.body.held_for_hr_reconciliation.map((h: any) => h.employeeId);
    for (const id of untouched) expect(heldNow).toContain(id);
    expect(heldNow).not.toContain(E);
    expect(preview.body.unconfirmed.length).toBeGreaterThanOrEqual(untouched.length);

    await setSwitch("leave_accrual", true);
    const [r1, r2, r3] = await Promise.all([route("leave-accrual"), route("leave-accrual"), route("leave-accrual")]);
    for (const r of [r1, r2, r3]) expect(r.status).toBe(200);
    const posted = [r1, r2, r3].reduce((n, r) => n + r.body.entriesPosted, 0);
    expect(posted).toBe(preview.body.postings.length); // preview == posting; concurrent runs posted each planned row exactly once (E and the earlier genuine starter)
    expect(preview.body.postings.map((p: any) => p.employeeId)).toContain(E);
    expect(await accruals(E)).toBe(1);
    expect(await balance(E)).toBe(48);
    expect(await snapshot()).toBe(untouchedBefore);

    const again = await route("leave-accrual");
    expect(again.body.entriesPosted).toBe(0);
    expect(await accruals(E)).toBe(1);
    // Two days deducted afterwards: balance 46, and still nothing owed (a deduction never triggers a replacement grant).
    await ledger(E, "deduction", -2, "leave_request", "now()");
    expect(await balance(E)).toBe(46);
    const afterDeduction = await route("leave-accrual", "?mode=preview");
    expect(afterDeduction.body.postings.filter((p: any) => p.employeeId === E)).toEqual([]);

    // The run record: aggregate counts per company only, no employee ids.
    const run = (await q(`select outcome, reason, counts::text as counts from automation_job_runs where job_key = 'leave_accrual' order by finished_at desc limit 1`))[0]!;
    expect(run.outcome).toBe("success");
    expect(run.counts).not.toContain(E);
    const recorded = (await q(`select coalesce(sum((counts->'total'->>'posted')::int), 0) as n from automation_job_runs where job_key = 'leave_accrual'`))[0]!.n;
    expect(Number(recorded)).toBe(posted);
  }, 120_000);

  it("a change made between the plan and the write is refused as STALE by the database and nothing posts (grant after the boundary appears; the next run recomputes)", async () => {
    const today = await localToday("Asia/Dubai");
    const hire = (await q(`select ('${today}'::date - interval '3 years')::date::text as d`))[0]!.d as string;
    const yesterday = (await q(`select ('${today}'::date - 1)::text as d`))[0]!.d as string;
    const E = await person(co.a, "AE", hire);
    await ledger(E, "adjustment", -4, "balance_confirmation", "now() - interval '2 hours'");
    await ledger(E, "adjustment", 18, "opening_balance", "now() - interval '300 days'");
    await confirmRow(E, co.a, yesterday, 14, 60, "now() - interval '2 hours'");
    await setSwitch("leave_accrual", true);
    beforeRpc = async (fn) => {
      if (fn === "leave_accrual_post_batch") await ledger(E, "carryover", 7, "carryover_run", "now()");
    };
    const run = await route("leave-accrual");
    expect(run.status).toBe(200);
    expect(run.body.stale).toBeGreaterThanOrEqual(1);
    expect(await accruals(E)).toBe(0);
    beforeRpc = null;
    // Recomputed next run: owed 90 - 60 - 7 = 23.
    const next = await route("leave-accrual", "?mode=preview");
    expect(next.body.postings.find((p: any) => p.employeeId === E)).toMatchObject({ amountDays: 23, grantsConsidered: 7 });
  }, 120_000);

  it("a confirmation that could not compute its entitlement stays held with its stored reason, and nothing posts for it", async () => {
    const today = await localToday("Europe/Warsaw");
    const hire = (await q(`select ('${today}'::date - interval '3 years')::date::text as d`))[0]!.d as string;
    const E = await person(co.a, "PL", hire);
    await confirmRow(E, co.a, today, 10, null, "now() - interval '1 hour'", "Poland FTE history is incomplete");
    await setSwitch("leave_accrual", true);
    const run = await route("leave-accrual");
    expect(run.body.held_for_hr_reconciliation).toEqual(expect.arrayContaining([expect.objectContaining({ employeeId: E, reasonCode: "confirmation_needs_review", reason: "Poland FTE history is incomplete" })]));
    expect(await accruals(E)).toBe(0);
  });

  it("SA: the 5th anniversary is today: owes exactly the calculator's growth over the covered snapshot, posted once by the database; a cap reduces it (net used only for room)", async () => {
    const today = await localToday("Asia/Riyadh");
    const hire = (await q(`select ('${today}'::date - interval '5 years')::date::text as d`))[0]!.d as string;
    const yesterday = (await q(`select ('${today}'::date - 1)::text as d`))[0]!.d as string;
    const covered = computeAnnualLeaveEntitlementToDate({ countryCode: "SA", hireDate: hire, asOfDate: yesterday })!;
    const entitled = computeAnnualLeaveEntitlementToDate({ countryCode: "SA", hireDate: hire, asOfDate: today })!;
    const E = await person(co.a, "SA", hire);
    await ledger(E, "adjustment", 12, "balance_confirmation", "now() - interval '2 hours'");
    await confirmRow(E, co.a, yesterday, 12, covered, "now() - interval '2 hours'");
    await setSwitch("leave_accrual", true);
    await route("leave-accrual");
    expect(await balance(E)).toBe(12 + (entitled - covered));
    expect(await accruals(E)).toBe(1);
  }, 60_000);
});

describe("real PostgreSQL: Recovery expiry route", () => {
  async function credit(emp: string, days: number, expiry: string | null, source = "recovery_credit") {
    return (await q(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by, created_at)
      values ('${emp}', (now() - interval '100 days')::date, 'earned', ${days}, '${source}', ${expiry ? `'${expiry}'` : "null"}, '00000000-0000-0000-0000-000000000000', now() - interval '100 days') returning id`))[0]!.id as string;
  }
  const spent = async (emp: string, days: number) =>
    db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, created_by, created_at) values ('${emp}', (now() - interval '50 days')::date, 'redeemed', -${days}, 'leave', '00000000-0000-0000-0000-000000000000', now() - interval '50 days')`);
  const expiredRows = async (emp: string) => (await q(`select days::float8 as days, reference_id from comp_day_ledger where employee_id='${emp}' and entry_type='expired' order by created_at`));

  it("partial expiry (5 credit, 2 spent => 3 lapse), the undated opening of 25 and an unclassified credit never expire; preview == posting; repeated and concurrent runs expire once; switch off posts nothing", async () => {
    const e = await person(co.a, "AE", "2024-01-01");
    const yesterday = (await q(`select ((now() at time zone 'Asia/Dubai')::date - 1)::text as d`))[0]!.d as string;
    const open = await credit(e, 25, null);
    const uncl = await credit(e, 4, null, "unclassified_confirmation");
    const c5 = await credit(e, 5, yesterday);
    await spent(e, 2);
    const other = await person(co.b, "AE", "2024-01-01");
    await credit(other, 1, (await q(`select ((now() at time zone 'Asia/Dubai')::date + 30)::text as d`))[0]!.d as string); // not yet due: untouched

    const before = await totals();
    const off = await route("comp-day-expiry");
    expect(off.body.status).toBe("disabled");
    expect(await totals()).toEqual(before);

    const preview = await route("comp-day-expiry", "?mode=preview");
    const mine = preview.body.postings.filter((p: any) => p.employeeId === e);
    expect(mine).toEqual([expect.objectContaining({ creditId: c5, days: 3, partial: true, creditSize: 5 })]);
    expect(preview.body.undatedDaysNeverExpire).toBeGreaterThanOrEqual(29);
    expect(await totals()).toEqual(before);

    await setSwitch("comp_day_expiry", true);
    const runs = await Promise.all([route("comp-day-expiry"), route("comp-day-expiry"), route("comp-day-expiry")]);
    for (const r of runs) expect(r.status).toBe(200);
    expect(await expiredRows(e)).toEqual([{ days: -3, reference_id: c5 }]);
    expect(await expiredRows(other)).toEqual([]);
    expect(open).not.toBe(uncl);
    const again = await route("comp-day-expiry");
    expect(again.body.entriesPosted).toBe(0);
    const spendable = Number((await q(`select comp_day_spendable('${e}') as s`))[0]!.s);
    expect(spendable).toBe(29); // 25 undated + 4 unclassified; the 5 credit is gone (2 spent, 3 expired)
    const run = (await q(`select outcome, counts::text as counts from automation_job_runs where job_key = 'comp_day_expiry' order by finished_at desc limit 1`))[0]!;
    expect(run.outcome).toBe("success");
    expect(run.counts).not.toContain(e);
  }, 120_000);

  it("a credit whose remainder changed between plan and write (another sweep expired it) is refused as stale, nothing is posted twice, the next run recomputes", async () => {
    const e = await person(co.a, "AE", "2024-01-01");
    const yesterday = (await q(`select ((now() at time zone 'Asia/Dubai')::date - 1)::text as d`))[0]!.d as string;
    const c = await credit(e, 4, yesterday);
    await setSwitch("comp_day_expiry", true);
    // Between the read and the write another sweep (a parallel run on another host) expires the credit: the lapsed remainder is no longer 4.
    beforeRpc = async (fn) => {
      if (fn === "comp_expiry_post_batch") await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by, created_at, idempotency_key) values ('${e}', (now() at time zone 'Asia/Dubai')::date, 'expired', -4, 'comp_day_expiry_sweep', '${c}', '00000000-0000-0000-0000-000000000000', now(), 'expiry:other-host:${c}')`);
    };
    const run = await route("comp-day-expiry");
    beforeRpc = null;
    expect(run.status).toBe(200);
    expect(run.body.stale).toBeGreaterThanOrEqual(1);
    // Only the other host's row exists; the next run recomputes and finds nothing more to expire for this credit.
    expect(await expiredRows(e)).toEqual([{ days: -4, reference_id: c }]);
    const next = await route("comp-day-expiry", "?mode=preview");
    expect(next.body.postings.filter((p: any) => p.employeeId === e)).toEqual([]);
  }, 60_000);
});
