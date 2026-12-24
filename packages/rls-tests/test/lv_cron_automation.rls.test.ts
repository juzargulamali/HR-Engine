import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { computeAnnualLeaveEntitlementToDate } from "@enginious-hr/domain";
import { RlsTestDatabase } from "../src/harness";
import { stageSecondReview } from "../src/leaveReviewFixtures";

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
/** Every rpc the routes made (function names), so a test can prove that a refused request made NONE. */
const rpcLog: string[] = [];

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
      rpcLog.push(fn);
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
/**
 * FUTURE-HIRE SAFEGUARD (row 81): nobody posts without a current confirmation of THAT kind. These fixtures confirm the people they expect to post: Annual with a boundary at the hire date covering 0
 * (the confirmed formula then equals the lifetime figure, so the old arithmetic is proven for a confirmed person), Recovery with a plain current confirmation.
 */
const confirmAnnualFromHire = (emp: string, company: string, hire: string) => confirmRow(emp, company, hire, 0, 0, `'${hire}T00:00:00Z'`);
const confirmRecovery = (emp: string, company: string) =>
  db.seed(`insert into leave_balance_confirmations (employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
    values ('${emp}', '${company}', 'recovery', 'confirmation', 'current', 'confirmed', (now() at time zone 'Asia/Dubai')::date, 0, 0, 0, 0, now(), 'tok', 'hash', '${randomUUID()}', '00000000-0000-0000-0000-000000000000')`);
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
    await confirmAnnualFromHire(e, co.a, hire);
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
    // Still HELD after a different employee's confirmation and a posting run: nothing released them (six without a baseline, one opening balance, one manual adjustment, and the other company's employee).
    const heldAfter = (await route("leave-accrual", "?mode=preview")).body.held_for_hr_reconciliation.map((h: any) => h.employeeId);
    for (const id of untouched) expect(heldAfter).toContain(id);
    expect(heldAfter).not.toContain(E);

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
    await confirmRecovery(e, co.a);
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
    await confirmRecovery(e, co.a);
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

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// PR #133 corrections: ONE scope rule (active, not deleted, hire date reached on the country's local date), proven through the real routes and the real posting functions.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe("real PostgreSQL: the scope rule (a leaver, a deleted person and a future starter are never posted for, even with a current confirmation)", () => {
  const dubaiYesterday = async () => (await q(`select ((now() at time zone 'Asia/Dubai')::date - 1)::text as d`))[0]!.d as string;
  async function lapsed(emp: string, days = 3) {
    const y = await dubaiYesterday();
    return (await q(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by, created_at)
      values ('${emp}', (now() - interval '100 days')::date, 'earned', ${days}, 'recovery_credit', '${y}', '00000000-0000-0000-0000-000000000000', now() - interval '100 days') returning id`))[0]!.id as string;
  }
  const expired = async (emp: string) => Number((await q(`select count(*) as n from comp_day_ledger where employee_id='${emp}' and entry_type='expired'`))[0]!.n);
  const lastRunCounts = async (job: string) => (await q(`select outcome, counts from automation_job_runs where job_key = '${job}' order by finished_at desc limit 1`))[0]!;
  const parseRunCounts = async (raw: unknown) => {
    const mod = (await import(/* @vite-ignore */ path.resolve(import.meta.dirname, "../../../apps/web/src/lib/leaveAutomation/db.ts"))) as { parseRunCounts: (r: unknown) => { posted: number; held: number } | null };
    return mod.parseRunCounts(raw);
  };

  it("Recovery: the CONFIRMED leaver, the deleted person and the future starter are not planned, not posted and are counted as outside the scope; the active control still expires", async () => {
    const control = await person(co.a, "AE", "2024-01-01");
    const leaver = await person(co.a, "AE", "2024-01-01", { status: "terminated" });
    const deleted = await person(co.a, "AE", "2024-01-01");
    await db.seed(`update employees set deleted_at = now() where id = '${deleted}'`);
    const tomorrow = (await q(`select ((now() at time zone 'Asia/Dubai')::date + 1)::text as d`))[0]!.d as string;
    const future = await person(co.a, "AE", tomorrow);
    for (const e of [control, leaver, deleted, future]) {
      await confirmRecovery(e, co.a);
      await lapsed(e);
    }
    const preview = await route("comp-day-expiry", "?mode=preview");
    expect(preview.body.postings.map((p: any) => p.employeeId)).toEqual(expect.arrayContaining([control]));
    for (const e of [leaver, deleted, future]) expect(preview.body.postings.map((p: any) => p.employeeId)).not.toContain(e);
    expect(preview.body.outsideScope.people).toBeGreaterThanOrEqual(3);
    await setSwitch("comp_day_expiry", true);
    const run = await route("comp-day-expiry");
    expect(run.status).toBe(200);
    expect(await expired(control)).toBe(1);
    for (const e of [leaver, deleted, future]) expect(await expired(e)).toBe(0);
    const rec = await lastRunCounts("comp_day_expiry");
    expect(rec.outcome).toBe("success");
    const read = await parseRunCounts(rec.counts); // the stored { by_company, total } is read, not shown as zeros
    expect(read?.posted).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it("Annual: a confirmed leaver and a confirmed future starter are not planned or posted; the active confirmed control still accrues; the stored counts read back", async () => {
    const today = await localToday("Asia/Dubai");
    const hire = (await q(`select ('${today}'::date - 400)::text as d`))[0]!.d as string;
    const control = await person(co.a, "AE", hire, { createdAt: `${hire}T07:00:00Z` });
    const leaver = await person(co.a, "AE", hire, { createdAt: `${hire}T07:00:00Z`, status: "terminated" });
    const tomorrow = (await q(`select ('${today}'::date + 1)::text as d`))[0]!.d as string;
    const future = await person(co.a, "AE", tomorrow, { createdAt: `${today}T07:00:00Z` });
    await confirmAnnualFromHire(control, co.a, hire);
    await confirmAnnualFromHire(leaver, co.a, hire);
    await confirmAnnualFromHire(future, co.a, tomorrow);
    const preview = await route("leave-accrual", "?mode=preview");
    const ids = preview.body.postings.map((p: any) => p.employeeId);
    expect(ids).toContain(control);
    expect(ids).not.toContain(leaver);
    expect(ids).not.toContain(future);
    expect(JSON.stringify(preview.body.unconfirmed ?? []) + JSON.stringify(preview.body.confirmed ?? [])).not.toContain(leaver);
    await setSwitch("leave_accrual", true);
    const run = await route("leave-accrual");
    expect(run.status).toBe(200);
    expect(await accruals(control)).toBe(1);
    expect(await accruals(leaver)).toBe(0);
    expect(await accruals(future)).toBe(0);
    const rec = await lastRunCounts("leave_accrual");
    const read = await parseRunCounts(rec.counts);
    expect(read?.posted).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it("eligibility changes BETWEEN planning and posting (the person leaves, or is deleted, after the planner read): the database refuses the row as not_in_scope, which is a HOLD (HTTP 200, counted once as held), and nothing posts", async () => {
    const control = await person(co.a, "AE", "2024-01-01");
    const leaving = await person(co.a, "AE", "2024-01-01");
    for (const e of [control, leaving]) {
      await confirmRecovery(e, co.a);
      await lapsed(e);
    }
    await setSwitch("comp_day_expiry", true);
    beforeRpc = async (fn) => {
      if (fn === "comp_expiry_post_batch") await db.seed(`update employees set employment_status = 'terminated' where id = '${leaving}'`);
    };
    const run = await route("comp-day-expiry");
    beforeRpc = null;
    expect(run.status).toBe(200);
    expect(run.body.refused).toBe(0);
    expect(run.body.heldByDatabase).toBeGreaterThanOrEqual(1);
    expect(await expired(leaving)).toBe(0);
    expect(await expired(control)).toBe(1);
    const read = await parseRunCounts((await lastRunCounts("comp_day_expiry")).counts);
    expect(read?.held).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it("the same for Annual: a person deleted after the planner read is held by the database (not_in_scope), HTTP 200, nothing posted", async () => {
    const today = await localToday("Asia/Dubai");
    const hire = (await q(`select ('${today}'::date - 400)::text as d`))[0]!.d as string;
    const leaving = await person(co.a, "AE", hire, { createdAt: `${hire}T07:00:00Z` });
    await confirmAnnualFromHire(leaving, co.a, hire);
    await setSwitch("leave_accrual", true);
    beforeRpc = async (fn) => {
      if (fn === "leave_accrual_post_batch") await db.seed(`update employees set deleted_at = now() where id = '${leaving}'`);
    };
    const run = await route("leave-accrual");
    beforeRpc = null;
    expect(run.status).toBe(200);
    expect(run.body.refused).toBe(0);
    expect(run.body.heldByDatabase).toBeGreaterThanOrEqual(1);
    expect(await accruals(leaving)).toBe(0);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// QA PR #131 (W-C): explicit modes, FTE signature parity, evidence that changes between the plan and the post, expiry country.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe("real PostgreSQL: an explicit malformed mode never posts (switch ON)", () => {
  const BAD = ["?mode=prevew", "?mode=", "?mode=POST", "?mode=Preview", "?mode=run", "?mode=preview&mode=run", "?mode"];
  it("both routes answer 400 for every malformed, unknown, empty or wrong-case mode with the owner's switch ON: no ledger row, no run record, no rpc at all; no mode still posts; preview and preflight stay read-only", async () => {
    // Somebody who WOULD be posted by an Annual run (a genuine starter) and a credit that WOULD be expired by the sweep.
    const hire = (await q(`select ((now() at time zone 'Asia/Dubai')::date - 400)::text as d`))[0]!.d as string;
    const starter = await person(co.a, "AE", hire, { createdAt: `${hire}T07:00:00Z` });
    await confirmAnnualFromHire(starter, co.a, hire);
    const lapsed = await person(co.a, "AE", "2024-01-01");
    await confirmRecovery(lapsed, co.a);
    const yesterday = (await q(`select ((now() at time zone 'Asia/Dubai')::date - 1)::text as d`))[0]!.d as string;
    const creditId = (await q(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by, created_at) values ('${lapsed}', (now() - interval '100 days')::date, 'earned', 4, 'recovery_credit', '${yesterday}', '00000000-0000-0000-0000-000000000000', now() - interval '100 days') returning id`))[0]!.id as string;
    await setSwitch("leave_accrual", true);
    await setSwitch("comp_day_expiry", true);

    const before = await totals();
    rpcLog.length = 0;
    for (const name of ["leave-accrual", "comp-day-expiry"] as const) {
      for (const qs of BAD) {
        const r = await route(name, qs);
        expect(r.status, `${name}${qs}`).toBe(400);
        expect(String(r.body.error)).toMatch(/mode/i);
      }
    }
    expect(await totals()).toEqual(before);
    expect(rpcLog).toEqual([]);

    // Read-only aliases: no write, and not even the switch is read.
    for (const name of ["leave-accrual", "comp-day-expiry"] as const) for (const qs of ["?mode=preview", "?mode=preflight"]) expect((await route(name, qs)).status).toBe(200);
    expect(await totals()).toEqual(before);
    expect(rpcLog).toEqual([]);

    // Control: no mode at all is the authorised posting run and DOES post for the same people.
    const a = await route("leave-accrual");
    const c = await route("comp-day-expiry");
    expect(a.status).toBe(200);
    expect(a.body.entriesPosted).toBeGreaterThanOrEqual(1);
    expect(await accruals(starter)).toBe(1);
    expect(c.body.entriesPosted).toBeGreaterThanOrEqual(1);
    expect((await q(`select count(*)::int as n from comp_day_ledger where reference_id='${creditId}' and entry_type='expired'`))[0]!.n).toBe(1);
    expect(rpcLog).toContain("leave_accrual_post_batch");
  }, 120_000);

  it("the switches stay OFF by default (the first state of a fresh database is off) and a no-mode run with them off writes nothing", async () => {
    await setSwitch("leave_accrual", false);
    await setSwitch("comp_day_expiry", false);
    const before = await totals();
    rpcLog.length = 0;
    expect((await route("leave-accrual")).body.status).toBe("disabled");
    expect((await route("comp-day-expiry")).body.status).toBe("disabled");
    expect(await totals()).toEqual(before);
    // CHEAP: a disabled scheduled call asks the switch and nothing else (no posting function, no run record), and answers before reading any employee or ledger data.
    expect(rpcLog).toEqual(["automation_job_enabled", "automation_job_enabled"]);
    expect((await q(`select column_default from information_schema.columns where table_name='automation_job_settings' and column_name='enabled'`))[0]!.column_default).toBe("false");
  });
});

describe("real PostgreSQL: the FTE signature of the route equals the database's lbc_fte_signature", () => {
  it("empty, one, several same-day and out-of-order contracts with 3-decimal fractions: TS md5 == SQL md5", async () => {
    const { fteSignature } = (await import(/* @vite-ignore */ path.resolve(import.meta.dirname, "../../../apps/web/src/lib/cron/fteSignature.ts"))) as { fteSignature: (rows: Array<{ id: string; start_date: string; fte_fraction: number | string }>) => string };
    const cases: Array<Array<[string, number]>> = [[], [["2025-03-01", 1]], [["2025-03-01", 1], ["2025-03-01", 0.625], ["2024-01-15", 0.8], ["2026-06-30", 0.5]], [["2025-03-01", 0.001], ["2025-03-01", 0.999]]];
    for (const contracts of cases) {
      const e = await person(co.a, "PL", "2024-01-01");
      for (const [start, fte] of contracts) {
        await db.seed(`insert into employment_contracts (employee_id, contract_type, start_date, version_no, fte_fraction, created_by) values ('${e}', 'permanent', '${start}', 1, ${fte}, '00000000-0000-0000-0000-000000000000')`);
      }
      const rows = await q(`select id, start_date::text as start_date, fte_fraction from employment_contracts where employee_id = '${e}'`);
      const sql = (await q(`select public.lbc_fte_signature('${e}') as s`))[0]!.s as string;
      expect(fteSignature(rows.map((r) => ({ id: r.id, start_date: r.start_date, fte_fraction: r.fte_fraction })))).toBe(sql);
    }
  });
});

describe("real PostgreSQL: a post can never use stale hire, FTE, cap, policy or country evidence", () => {
  /** A confirmed Dubai employee as in the brief: hire = 3 years ago today, confirmed 18 through yesterday (covered 60), owes 30 today. */
  async function confirmed() {
    const today = await localToday("Asia/Dubai");
    const hire = (await q(`select ('${today}'::date - interval '3 years')::date::text as d`))[0]!.d as string;
    const yesterday = (await q(`select ('${today}'::date - 1)::text as d`))[0]!.d as string;
    const E = await person(co.a, "AE", hire, { createdAt: "2025-03-01T08:00:00Z" });
    await ledger(E, "adjustment", 18, "balance_confirmation", "now() - interval '2 hours'");
    await confirmRow(E, co.a, yesterday, 18, 60, "now() - interval '2 hours'");
    return { E, today, hire, yesterday };
  }
  const posting = (body: any, E: string) => body.postings.find((p: any) => p.employeeId === E);
  const aePolicy = async () => (await q(`select id from policy_versions where country_code='AE' and policy_type='leave_rules' and status='active' order by effective_from desc limit 1`))[0]!.id as string;

  it("the hire date changes between the planner's read and the post: stale, nothing posted, the next run recomputes from the new hire date", async () => {
    const { E, today, hire } = await confirmed();
    const newHire = (await q(`select ('${hire}'::date + interval '1 year')::date::text as d`))[0]!.d as string;
    await setSwitch("leave_accrual", true);
    beforeRpc = async (fn) => {
      if (fn === "leave_accrual_post_batch") await db.seed(`update employees set hire_date = '${newHire}' where id = '${E}'`);
    };
    const run = await route("leave-accrual");
    beforeRpc = null;
    expect(run.status).toBe(200);
    expect(run.body.stale).toBeGreaterThanOrEqual(1);
    expect(Object.keys(run.body.staleReasons).join(" ")).toMatch(/hire/i);
    expect(await accruals(E)).toBe(0);
    expect(await balance(E)).toBe(18);
    const owed = (computeAnnualLeaveEntitlementToDate({ countryCode: "AE", hireDate: newHire, asOfDate: today }) ?? 0) - 60;
    const next = await route("leave-accrual");
    if (owed > 0) expect(await balance(E)).toBe(18 + owed);
    else expect(await accruals(E)).toBe(0);
    expect(next.status).toBe(200);
  }, 120_000);

  // HR Batch 1 (20270126000600: Q02, Session A F8, LEAVE-06): the last step of this test used to assert that the next run posted only the room under the new
  // maximum (18 + 2 = 20). The maximum no longer reduces the entitlement due, so the next run posts all 30 days owed (18 + 30 = 48). The stale check is unchanged.
  it("the cap changes between the read and the post: stale, nothing posted; the next run plans against the new cap and posts the full entitlement due", async () => {
    const { E } = await confirmed();
    await setSwitch("leave_accrual", true);
    const pv = await aePolicy();
    beforeRpc = async (fn) => {
      if (fn === "leave_accrual_post_batch") await db.seed(`update policy_leave_types set max_balance_days = 20 where policy_version_id = '${pv}' and leave_type_code = 'annual'`);
    };
    try {
      const run = await route("leave-accrual");
      beforeRpc = null;
      expect(run.status).toBe(200);
      expect(run.body.stale).toBeGreaterThanOrEqual(1);
      expect(await accruals(E)).toBe(0);
      const next = await route("leave-accrual");
      expect(next.status).toBe(200);
      expect(await balance(E)).toBe(48); // 18 + the 30 days due: the maximum of 20 does not withhold entitlement
      expect(await accruals(E)).toBe(1);
    } finally {
      beforeRpc = null;
      await db.seed(`update policy_leave_types set max_balance_days = null where policy_version_id = '${pv}' and leave_type_code = 'annual'`);
    }
  }, 120_000);

  it("the FTE history changes between the read and the post (a Polish employee's fraction is edited): stale, nothing posted; the next run recomputes with the new FTE", async () => {
    const today = await localToday("Europe/Warsaw");
    const hire = (await q(`select ('${today}'::date - 400)::text as d`))[0]!.d as string;
    const E = await person(co.a, "PL", hire, { createdAt: `${hire}T07:00:00Z` });
    await confirmAnnualFromHire(E, co.a, hire);
    await db.seed(`insert into employment_contracts (employee_id, contract_type, start_date, version_no, fte_fraction, created_by) values ('${E}', 'permanent', '${hire}', 1, 1, '00000000-0000-0000-0000-000000000000')`);
    const planned = computeAnnualLeaveEntitlementToDate({ countryCode: "PL", hireDate: hire, asOfDate: today, fteFractionHistory: [{ effectiveFrom: hire, fteFraction: 1 }] })!;
    const half = computeAnnualLeaveEntitlementToDate({ countryCode: "PL", hireDate: hire, asOfDate: today, fteFractionHistory: [{ effectiveFrom: hire, fteFraction: 0.5 }] })!;
    expect(half).toBeLessThan(planned);
    await setSwitch("leave_accrual", true);
    beforeRpc = async (fn) => {
      if (fn === "leave_accrual_post_batch") await db.seed(`update employment_contracts set fte_fraction = 0.5 where employee_id = '${E}'`);
    };
    const run = await route("leave-accrual");
    beforeRpc = null;
    expect(run.status).toBe(200);
    expect(run.body.stale).toBeGreaterThanOrEqual(1);
    expect(await accruals(E)).toBe(0);
    await route("leave-accrual");
    expect(await balance(E)).toBe(half); // never the stale full-time figure
  }, 120_000);

  it("the active policy version changes between the read and the post (superseded by a new one): stale, nothing posted; the next run uses the new policy", async () => {
    const { E } = await confirmed();
    await setSwitch("leave_accrual", true);
    const oldId = await aePolicy();
    const newId = randomUUID();
    const dubaiToday = await localToday("Asia/Dubai");
    beforeRpc = async (fn) => {
      if (fn !== "leave_accrual_post_batch") return;
      await db.seed(`alter table policy_versions disable trigger policy_versions_guard_update;
        update policy_versions set effective_to = '${dubaiToday}'::date - 1 where id = '${oldId}';
        alter table policy_versions enable trigger policy_versions_guard_update;
        insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
          values ('${newId}', 'AE', 'leave_rules', 902, '${dubaiToday}', 'active', '{}'::jsonb, '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', now());
        insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method, min_service_days_to_accrue) values ('${newId}', 'annual', 'Annual Leave', 'per_service_year', 0);`);
    };
    try {
      const run = await route("leave-accrual");
      beforeRpc = null;
      expect(run.status).toBe(200);
      expect(run.body.stale).toBeGreaterThanOrEqual(1);
      expect(await accruals(E)).toBe(0);
      const preview = await route("leave-accrual", "?mode=preview");
      expect(posting(preview.body, E)).toMatchObject({ amountDays: 30 });
      const next = await route("leave-accrual");
      expect(next.status).toBe(200);
      expect(await balance(E)).toBe(48);
    } finally {
      beforeRpc = null;
      await db.seed(`delete from policy_leave_types where policy_version_id = '${newId}'; delete from policy_versions where id = '${newId}';
        alter table policy_versions disable trigger policy_versions_guard_update;
        update policy_versions set effective_to = null where id = '${oldId}';
        alter table policy_versions enable trigger policy_versions_guard_update;`);
    }
  }, 120_000);

  it("Recovery expiry: the employee's country changes between the read and the post: stale, nothing expired; the next run recomputes", async () => {
    const e = await person(co.a, "AE", "2024-01-01");
    await confirmRecovery(e, co.a);
    const yesterday = (await q(`select ((now() at time zone 'Asia/Dubai')::date - 1)::text as d`))[0]!.d as string;
    const c = (await q(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by, created_at) values ('${e}', (now() - interval '100 days')::date, 'earned', 3, 'recovery_credit', '${yesterday}', '00000000-0000-0000-0000-000000000000', now() - interval '100 days') returning id`))[0]!.id as string;
    await setSwitch("comp_day_expiry", true);
    beforeRpc = async (fn) => {
      if (fn === "comp_expiry_post_batch") await db.seed(`update employees set country_code = 'SA' where id = '${e}'`);
    };
    try {
      const run = await route("comp-day-expiry");
      beforeRpc = null;
      expect(run.status).toBe(200);
      expect(run.body.stale).toBeGreaterThanOrEqual(1);
      expect(Object.keys(run.body.staleReasons).join(" ")).toMatch(/country/i);
      expect((await q(`select count(*)::int as n from comp_day_ledger where reference_id='${c}' and entry_type='expired'`))[0]!.n).toBe(0);
      // Next run recomputes with the new country (Riyadh): the credit lapsed yesterday (Dubai date) is lapsed in Riyadh too unless Riyadh is still on the earlier date.
      const next = await route("comp-day-expiry");
      expect(next.status).toBe(200);
    } finally {
      beforeRpc = null;
      await db.seed(`update employees set country_code = 'AE' where id = '${e}'`);
    }
  }, 120_000);
});

describe("real PostgreSQL: a correction never restarts accrual that a confirmation already covers (closeout A1)", () => {
  const hr = randomUUID();
  const fig = (n: number) => Math.round(n * 100) / 100;
  const posting = (body: any, E: string) => body.postings.find((p: any) => p.employeeId === E);
  async function confirmAs(emp: string, through: string, figure: number, key: string, reason: string | null) {
    const f = await db.asUser(hr, async (c) => (await c("select hr_leave_balance_facts($1, $2) as v", [emp, through])).rows[0].v as Record<string, any>);
    const b = (await db.seed(`select (lbc_issue_entitlement_basis('${hr}', '${emp}', '${through}', 'imported_balance', round(lbc_entitlement_to_date('${emp}', '${through}'), 2), 0, '{}'::jsonb, null))->>'basis_id' as id`)).rows[0]!.id as string;
    await stageSecondReview(db, emp, through, { figure, mode: "imported_balance" }, null); // HR Batch 1: a changed figure needs a second reviewer (fixture stands in for the preparer)
    return db.asUserCommit(hr, async (c) => (await c("select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $4, $5, $6) as v", [emp, through, JSON.stringify({ figure, mode: "imported_balance", basis_id: b }), reason, f.evidence_token, key])).rows[0].v as Record<string, any>);
  }
  it("confirmed today, then an EARLIER correction is refused and the next accrual preview owes nothing (before the fix the correction saved and the preview re-granted the entitlement already covered)", async () => {
    await db.seed(`insert into auth.users (id, email) values ('${hr}', 'hr-closeout@example.invalid'); insert into user_roles (user_id, role, company_id) values ('${hr}', 'hr_admin', '${co.a}')`);
    const today = await localToday("Asia/Dubai");
    const hire = (await q(`select ('${today}'::date - interval '3 years')::date::text as d`))[0]!.d as string;
    const d1 = (await q(`select ('${today}'::date - 120)::text as d`))[0]!.d as string;
    const entToday = computeAnnualLeaveEntitlementToDate({ countryCode: "AE", hireDate: hire, asOfDate: today })!;
    const entD1 = computeAnnualLeaveEntitlementToDate({ countryCode: "AE", hireDate: hire, asOfDate: d1 })!;
    expect(fig(entToday - entD1)).toBeGreaterThan(0); // fixture: the entitlement earned between the two dates is real
    // control: a person confirmed through the EARLIER date only (no later confirmation) is genuinely owed what was earned since
    const P = await person(co.a, "AE", hire, { createdAt: "2025-03-01T08:00:00Z" });
    await ledger(P, "accrual", 30, "policy_run", "'2025-03-15T00:00:00Z'::timestamptz");
    await confirmAs(P, d1, 30, randomUUID(), null);
    const control = await route("leave-accrual", "?mode=preview");
    expect(posting(control.body, P)).toMatchObject({ amountDays: fig(entToday - entD1) });
    // the case: confirmed through TODAY (covers the entitlement through today), then someone asks to correct an EARLIER date
    const E = await person(co.a, "AE", hire, { createdAt: "2025-03-01T08:00:00Z" });
    await ledger(E, "accrual", 30, "policy_run", "'2025-03-15T00:00:00Z'::timestamp with time zone");
    await confirmAs(E, today, 30, randomUUID(), null);
    expect(posting((await route("leave-accrual", "?mode=preview")).body, E)).toBeUndefined();
    const attempt = await confirmAs(E, d1, 28, randomUUID(), "Earlier date").then(() => "saved", (e: Error) => e.message);
    const after = await route("leave-accrual", "?mode=preview");
    expect(posting(after.body, E)).toBeUndefined(); // no duplicated entitlement (before the fix: amountDays = entitlement(today) - entitlement(d1))
    expect(attempt).toMatch(/later confirmation/i);
    expect(await balance(E)).toBe(30);
    // a same-day correction (the supported one) posts its difference only, and the next preview still owes nothing
    const fix = await confirmAs(E, today, 31, randomUUID(), "One more day found");
    expect(Number(fix.annual.posted_delta)).toBe(1);
    expect(posting((await route("leave-accrual", "?mode=preview")).body, E)).toBeUndefined();
    expect(await balance(E)).toBe(31);
  }, 120_000);
});
