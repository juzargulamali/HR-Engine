import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Inventory Phase 1 (migration 20270114000100_inv_phase1_job_flow.sql) and the stock-safety rules of the owner's brief, against a real Postgres built from every
// migration. Fictional data throughout. Real parallel connections where the brief says "concurrent" or "retry".
//   * two concurrent reservations never commit the same unit, and never promise more counted stock than is free for the same period; a different period is fine;
//   * pick: only warehouse staff at that location, only what is reserved and unsent, never a damaged unit; it moves no stock and changes no availability; a retry
//     with the same key records once;
//   * a retried dispatch and a retried return each post exactly ONE movement; a short reservation and a partial dispatch leave the rest unfulfilled;
//   * a partial return updates only what was received; a damaged unit is out of availability until an inspection by warehouse staff at that location clears it;
//   * a request that serves two site runs keeps the unit on the same custody record (one dispatch movement, no return in between) and both runs read its state;
//   * the availability check reaches the people who run the project, and is flagged for review when dates, quantities or the warehouse change;
//   * permissions per company, warehouse and role (Sales, Project Manager, Warehouse, Operations, an outsider), for writes and for direct reads.

const id = () => randomUUID();
const CO = { uae: id(), ksa: id() };
const U = { founder: id(), wh: id(), whOther: id(), viewer: id(), cat: id(), sales: id(), pm: id(), member: id(), ops: id(), opsKsa: id(), projFounder: id(), outsider: id(), ksaFounder: id() };
const SQL_USERS = Object.entries(U).map(([k, v]) => `('${v}', '${k}@inv-b2.ae')`).join(", ");
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const j = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
const arr = (ids: string[]) => `array[${ids.map((x) => `'${x}'`).join(",")}]::uuid[]`;
const manual = (f: string) => readFileSync(path.join(__dirname, "../../../supabase/manual-sql", f), "utf8");
const key = () => `p1-${randomUUID()}`;
const W1 = { dispatch: "2031-06-10 09:00", return_due: "2031-06-20 18:00" };
const W_OVERLAP = { dispatch: "2031-06-15 09:00", return_due: "2031-06-25 18:00" };
const W_LATER = { dispatch: "2031-07-10 09:00", return_due: "2031-07-12 18:00" };

describe("Batch 2: project equipment lifecycle (partial, cancel, missing and found, archive)", () => {
  const db = new RlsTestDatabase();
  const call = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (query) => (await query(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const read = async <T = Row>(user: string | null, sql: string) => db.asUser(user, async (query) => (await query(sql)).rows as T[]);
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const num = async (sql: string) => Number((await admin<{ n: string }>(sql))[0]!.n);
  const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); } };

  const LOC = { dxb: id(), auh: id(), ruh: id() };
  let seq = 0;
  const nm = (p: string) => `${p} ${++seq}`;
  const newItem = async (tracking: string, name = nm("Fictional item")) =>
    (await admin<{ id: string }>(`insert into inv_items (company_id, name, tracking, quantity_scale, status) values ('${CO.uae}', '${name}', '${tracking}', 0, 'active') returning id`))[0]!.id;
  const newUnit = async (item: string, o: { loc?: string; cond?: string; code?: string } = {}) =>
    (await admin<{ id: string }>(`insert into inv_units (company_id, item_id, code, lifecycle, condition, custody_kind, location_id)
       values ('${CO.uae}', '${item}', '${o.code ?? nm("UAE-E-P1")}', 'active', '${o.cond ?? "good"}', 'warehouse', '${o.loc ?? LOC.dxb}') returning id`))[0]!.id;
  const newBalance = async (item: string, qty: number, loc = LOC.dxb) =>
    (await admin<{ id: string }>(`insert into inv_balances (company_id, item_id, holder_kind, location_id, condition, qty) values ('${CO.uae}', '${item}', 'warehouse', '${loc}', 'good', ${qty}) returning id`))[0]!.id;
  const proj = async (ref: string, name: string, o: { opp?: string; pm?: string } = {}) => {
    const pm = o.pm ?? U.pm;
    const p = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by, crm_opportunity_id)
      values ('${CO.uae}', '${ref}', '${name}', '${o.opp ? "client" : "internal"}', 'in_progress', '${pm}', '${pm}', ${o.opp ? `'${o.opp}'` : "null"}) returning id`))[0]!.id;
    await admin(`insert into proj_project_details (project_id, location, site_timezone, technologies) values ('${p}', 'Fictional Hall', 'Asia/Dubai', '[]'::jsonb) on conflict (project_id) do nothing`);
    await admin(`insert into proj_project_members (project_id, user_id, role) values ('${p}', '${pm}', 'pm') on conflict do nothing`);
    return p;
  };
  const run = async (p: string, title: string, d1: string, d2: string, kind = "show") =>
    (await admin<{ id: string }>(`insert into proj_plan_items (project_id, plan, title, activity_kind, run_label, status, start_date, end_date, created_by)
       values ('${p}', 'site', '${title}', '${kind}', '${title}', 'planned', '${d1}', '${d2}', '${U.pm}') returning id`))[0]!.id;
  const mkRequest = async (project: string, lines: { item: string; qty: number }[], o: { plan?: Record<string, string>; pm?: string; submit?: boolean } = {}) => {
    const pm = o.pm ?? U.pm;
    const req = await call<string>(pm, `inv_create_request('project', '${project}', null, 'Fictional job', ${j(o.plan ?? W1)}, 'Asia/Dubai')`);
    const ids: string[] = [];
    for (const l of lines) ids.push(await call<string>(pm, `inv_add_request_line('${req}', '${l.item}', ${l.qty})`));
    if (o.submit !== false) await call(pm, `inv_submit_request('${req}')`);
    return { req, lines: ids };
  };
  const reserve = (user: string, line: string, extra = "") => call<Row>(user, `inv_reserve('${line}', '${LOC.dxb}'${extra})`);
  const pick = (user: string, req: string, lines: unknown[], k = key(), loc = LOC.dxb, company = CO.uae) => call<Row>(user, `inv_pick_for_request('${company}', '${loc}', '${req}', '${k}', ${j(lines)})`);
  const dispatch = (user: string, project: string, req: string, lines: unknown[], k = key()) =>
    call<Row>(user, `inv_dispatch_to_project('${CO.uae}', '${LOC.dxb}', '${project}', '${k}', ${j(lines)}, '${req}')`);
  const giveBack = (user: string, project: string, lines: unknown[], k = key()) => call<Row>(user, `inv_return_from_project('${CO.uae}', '${LOC.dxb}', '${project}', '${k}', ${j(lines)})`);
  const free = (item: string, from = "2031-06-10 05:00+00", until = "2031-06-20 14:00+00") => num(`select inv_free_count('${item}', '${LOC.dxb}', '${from}', '${until}') n`);

  let P1 = "", P2 = "", PC = "", OPP = "", agencyId = "", clientId = "";

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('SA', 'Saudi Arabia', 'SAR') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.uae}', 'Fictional Enginious LLC', 'AE', 'AED'), ('${CO.ksa}', 'Fictional Enginious Arabia', 'SA', 'SAR');
      insert into auth.users (id, email) values ${SQL_USERS};
      insert into inv_company_settings (company_id, reference_code) values ('${CO.uae}', 'UAE'), ('${CO.ksa}', 'KSA') on conflict (company_id) do nothing;
      insert into proj_company_settings (company_id, reference_code) values ('${CO.uae}', 'UAE'), ('${CO.ksa}', 'KSA') on conflict (company_id) do nothing;
      insert into inv_locations (id, company_id, code, name, timezone) values
        ('${LOC.dxb}', '${CO.uae}', 'DXB', 'Dubai warehouse', 'Asia/Dubai'), ('${LOC.auh}', '${CO.uae}', 'AUH', 'Abu Dhabi store', 'Asia/Dubai'),
        ('${LOC.ruh}', '${CO.ksa}', 'RUH', 'Riyadh warehouse', 'Asia/Riyadh');
      insert into inv_company_grants (user_id, company_id, capabilities) values
        ('${U.founder}', '${CO.uae}', '{founder}'), ('${U.wh}', '${CO.uae}', '{warehouse}'), ('${U.whOther}', '${CO.uae}', '{warehouse}'),
        ('${U.viewer}', '${CO.uae}', '{view_stock}'), ('${U.cat}', '${CO.uae}', '{manage_catalogue}'), ('${U.ksaFounder}', '${CO.ksa}', '{founder}');
      insert into inv_operator_locations (company_id, user_id, location_id) values ('${CO.uae}', '${U.wh}', '${LOC.dxb}'), ('${CO.uae}', '${U.whOther}', '${LOC.auh}');
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.sales}', '${CO.uae}', '{}');
      insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${CO.uae}', 'UAE', 'AED') on conflict (company_id) do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values
        ('${U.projFounder}', '${CO.uae}', '{founder}'), ('${U.pm}', '${CO.uae}', '{}'), ('${U.member}', '${CO.uae}', '{}'), ('${U.ops}', '${CO.uae}', '{operations}'),
        ('${U.opsKsa}', '${CO.ksa}', '{operations}');
    `);
    agencyId = await call<string>(U.sales, `crm_create_organisation('Fictional Agency LLC', 'agency', 'Dubai')`);
    clientId = await call<string>(U.sales, `crm_create_organisation('Fictional Client Co', 'client', 'Dubai')`);
    P1 = await proj("UAE-P-2099-0801", "Fictional Roadshow");
    P2 = await proj("UAE-P-2099-0802", "Fictional Gala");
    await admin(`insert into proj_project_members (project_id, user_id, role) values ('${P1}', '${U.member}', 'member')`);
  });
  afterAll(async () => { await db.teardown(); });
  const st = async (req: string) => (await admin<Row>(`select status from inv_requests where id = '${req}'`))[0]!.status as string;
  const outstanding = async (project: string) => num(`select coalesce(sum(r.dispatched_qty - r.returned_qty), 0) n from inv_reservations r join inv_request_lines l on l.id = r.request_line_id join inv_requests q on q.id = l.request_id where q.project_id = '${project}' and r.status in ('active', 'completed')`);
  const unitState = async (u: string) => (await admin<Row>(`select lifecycle, custody_kind from inv_units where id = '${u}'`))[0]!;
  const resState = (line: string) => admin<Row>(`select status, qty::numeric q, dispatched_qty::numeric d, returned_qty::numeric r from inv_reservations where request_line_id = '${line}'`);
  const heldByProject = (project: string, item: string) => num(`select coalesce(sum(qty), 0) n from inv_balances where holder_kind = 'project' and project_id = '${project}' and item_id = '${item}'`);
  const sent = (project: string, item: string) => num(`select coalesce(sum(r.dispatched_qty - r.returned_qty), 0) n from inv_reservations r join inv_request_lines l on l.id = r.request_line_id join inv_requests q on q.id = l.request_id where q.project_id = '${project}' and r.item_id = '${item}' and r.status in ('active', 'completed')`);
  const openUnsent = (req: string) => num(`select count(*) n from inv_request_lines ln where ln.request_id = '${req}' and ln.status = 'open' and coalesce((select sum(dispatched_qty) from inv_reservations x where x.request_line_id = ln.id and x.status in ('active','completed')), 0) < ln.qty`);

  describe("partial dispatch, return and cancel (PROJ-04)", () => {
    it("dispatch 3 of 5, return all 3: still in progress (2 are still needed, nothing is out); cancelling the last line then closes the request", async () => {
      const item = await newItem("quantity"); await newBalance(item, 10);
      const { req, lines } = await mkRequest(P1, [{ item, qty: 5 }]);
      await reserve(U.wh, lines[0]!);
      await dispatch(U.wh, P1, req, [{ item_id: item, qty: 3 }]);
      expect(await st(req)).toBe("in_progress");
      await giveBack(U.wh, P1, [{ item_id: item, qty: 3, condition: "good" }]);
      expect([await st(req), await outstanding(P1)]).toEqual(["in_progress", 0]);          // unsent demand is legitimate: not complete, not cancelled
      await call(U.pm, `inv_cancel_request_line('${lines[0]}', 'not needed')`);
      expect([await st(req), await outstanding(P1)]).toEqual(["closed", 0]);
    });
    it("cancelling the last line while 3 are out keeps the request open for the return, and the return closes it", async () => {
      const item = await newItem("quantity"); await newBalance(item, 10);
      const { req, lines } = await mkRequest(P2, [{ item, qty: 5 }]);
      await reserve(U.wh, lines[0]!);
      await dispatch(U.wh, P2, req, [{ item_id: item, qty: 3 }]);
      await call(U.pm, `inv_cancel_request_line('${lines[0]}', 'not needed')`);
      expect([await st(req), await outstanding(P2)]).toEqual(["in_progress", 3]);
      await giveBack(U.wh, P2, [{ item_id: item, qty: 3, condition: "good" }]);
      expect([await st(req), await outstanding(P2)]).toEqual(["closed", 0]);
    });
    it("a request whose every line is cancelled before anything was sent is cancelled, and nothing can be reserved on it", async () => {
      const item = await newItem("quantity"); await newBalance(item, 10);
      const { req, lines } = await mkRequest(P1, [{ item, qty: 2 }]);
      await reserve(U.wh, lines[0]!);
      await call(U.pm, `inv_cancel_request_line('${lines[0]}', 'changed our mind')`);
      expect((await admin<Row>(`select status, cancelled_at is not null as stamped from inv_requests where id = '${req}'`))[0]).toEqual({ status: "cancelled", stamped: true });
      expect(await code(reserve(U.wh, lines[0]!))).toBe("23514");
    });
    it("no false completion: a finished line plus a cancelled line that still has equipment out is NOT closed until that equipment is back", async () => {
      const a = await newItem("quantity"), b = await newItem("quantity"); await newBalance(a, 10); await newBalance(b, 10);
      const { req, lines } = await mkRequest(P1, [{ item: a, qty: 2 }, { item: b, qty: 4 }]);
      await reserve(U.wh, lines[0]!); await reserve(U.wh, lines[1]!);
      await dispatch(U.wh, P1, req, [{ item_id: a, qty: 2 }, { item_id: b, qty: 2 }]);
      await giveBack(U.wh, P1, [{ item_id: a, qty: 2, condition: "good" }]);
      await call(U.pm, `inv_cancel_request_line('${lines[1]}', 'rest not needed')`);
      expect([await st(req), await sent(P1, b)]).toEqual(["fulfilled", 2]);          // everything still needed was sent; two are out on the cancelled line, so NOT closed
      await giveBack(U.wh, P1, [{ item_id: b, qty: 2, condition: "good" }]);
      expect(await st(req)).toBe("closed");
    });
  });

  describe("missing, found and returned (INVOPS-02/03)", () => {
    it("a unit sent to a project, marked missing and then FOUND in the warehouse closes its reservation once: custody, reservation, project count and request agree; a retry changes nothing", async () => {
      const item = await newItem("individual"); const u1 = await newUnit(item); const u2 = await newUnit(item);
      const { req, lines } = await mkRequest(P1, [{ item, qty: 2 }]);
      await reserve(U.wh, lines[0]!);
      await dispatch(U.wh, P1, req, [{ item_id: item, unit_id: u1 }, { item_id: item, unit_id: u2 }]);
      await call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'missing', ${j([{ unit_id: u1 }])}, 'Not back')`);
      expect(await unitState(u1)).toEqual({ lifecycle: "missing", custody_kind: "project" });
      expect(await sent(P1, item)).toBe(2);                                              // a missing unit is still out until it is found or returned
      const k = key();
      await call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${k}', 'found', ${j([{ unit_id: u1 }])}, 'Found in the van')`);
      await call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${k}', 'found', ${j([{ unit_id: u1 }])}, 'Found in the van')`);   // lost response, retried
      expect(await unitState(u1)).toEqual({ lifecycle: "active", custody_kind: "warehouse" });
      expect(await sent(P1, item)).toBe(1);
      expect((await resState(lines[0]!)).map((r) => [r.status, Number(r.d), Number(r.r)]).sort()).toEqual([["active", 1, 0], ["completed", 1, 1]]);
      await expect(call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'found', ${j([{ unit_id: u1 }])}, 'again')`)).rejects.toThrow(/not recorded as missing/);
      expect(await sent(P1, item)).toBe(1);
      await giveBack(U.wh, P1, [{ item_id: item, unit_id: u2, condition: "good" }]);
      expect([await st(req), await sent(P1, item)]).toEqual(["closed", 0]);
    });
    it("a missing unit that is RETURNED is active again in the warehouse (not left marked missing), and the request closes", async () => {
      const item = await newItem("individual"); const u1 = await newUnit(item);
      const { req, lines } = await mkRequest(P2, [{ item, qty: 1 }]);
      await reserve(U.wh, lines[0]!);
      await dispatch(U.wh, P2, req, [{ item_id: item, unit_id: u1 }]);
      await call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'missing', ${j([{ unit_id: u1 }])}, 'Not back')`);
      await giveBack(U.wh, P2, [{ item_id: item, unit_id: u1, condition: "good" }]);
      expect(await unitState(u1)).toEqual({ lifecycle: "active", custody_kind: "warehouse" });
      expect([await st(req), await sent(P2, item)]).toEqual(["closed", 0]);
    });
  });

  describe("archive with equipment reserved but not sent (PROJ-04 / INVOPS-03)", () => {
    const finish = async (p: string) => { await admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${p}'`); await admin(`update proj_projects set status = 'archived', archived_at = now() where id = '${p}'`); };
    it("releases the unused reservation, closes the unsent lines, refuses re-reserving and dispatching, keeps what was sent returnable, and the request settles after the return", async () => {
      const PA = await proj("UAE-P-2099-0899", "Fictional Archive");
      const item = await newItem("quantity"); await newBalance(item, 10);
      const item2 = await newItem("quantity"); await newBalance(item2, 10);
      const { req, lines } = await mkRequest(PA, [{ item, qty: 5 }, { item: item2, qty: 2 }]);
      await reserve(U.wh, lines[0]!); await reserve(U.wh, lines[1]!);
      await dispatch(U.wh, PA, req, [{ item_id: item, qty: 3 }]);
      await finish(PA);
      expect(await openUnsent(req)).toBe(0);                                              // nothing left to Prepare or Dispatch
      expect(await num(`select count(*) n from inv_reservations where request_line_id in ('${lines[0]}', '${lines[1]}') and status = 'active' and dispatched_qty = 0`)).toBe(0);
      expect(await code(reserve(U.wh, lines[0]!))).toBe("23514");
      expect(await code(reserve(U.wh, lines[1]!))).toBe("23514");
      expect(await code(dispatch(U.wh, PA, req, [{ item_id: item, qty: 2 }]))).toBe("23514");
      expect([await st(req), await sent(PA, item), await heldByProject(PA, item)]).toEqual(["in_progress", 3, 3]);
      await giveBack(U.wh, PA, [{ item_id: item, qty: 3, condition: "good" }]);
      expect([await st(req), await sent(PA, item), await heldByProject(PA, item)]).toEqual(["closed", 0, 0]);
      expect(await free(item2, "2031-06-10 05:00+00", "2031-06-20 14:00+00")).toBeGreaterThanOrEqual(10);
    });
    it("a FORCED failure of the archive clean-up changes nothing half-way: no new reservation can be made, no sent equipment is lost, and the warehouse can finish the release afterwards", async () => {
      const PF = await proj("UAE-P-2099-0898", "Fictional Forced Failure");
      const item = await newItem("quantity"); await newBalance(item, 10);
      const item2 = await newItem("quantity"); await newBalance(item2, 10);
      const { req, lines } = await mkRequest(PF, [{ item, qty: 5 }, { item: item2, qty: 2 }]);
      await reserve(U.wh, lines[0]!); await reserve(U.wh, lines[1]!);
      await dispatch(U.wh, PF, req, [{ item_id: item, qty: 3 }]);
      const lineStates = () => admin(`select string_agg(l.status || ':' || coalesce((select sum(r.qty)::int from inv_reservations r where r.request_line_id = l.id and r.status = 'active'), 0), ',' order by l.created_at, l.id) s from inv_request_lines l where l.request_id = '${req}'`).then((r) => (r as unknown as Array<{ s: string }>)[0]!.s);
      await admin(`create function public.b2_forced_release_failure() returns trigger language plpgsql as $$ begin raise exception 'forced failure of the release (test)'; end $$`);
      await admin(`create trigger b2_forced_release_failure before update on inv_reservations for each row execute function public.b2_forced_release_failure()`);
      try {
        const before = await lineStates();
        await admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${PF}'`);
        await admin(`update proj_projects set status = 'archived', archived_at = now() where id = '${PF}'`);
        expect(await num(`select count(*) n from proj_projects where id = '${PF}' and status = 'archived'`)).toBe(1);   // the project still finished: the clean-up never blocks it
        expect(await num(`select count(*) n from inv_import_log where project_id = '${PF}' and outcome = 'failed' and detail like 'Releasing equipment at project%forced failure%'`)).toBeGreaterThan(0);   // and the failure is recorded, not hidden
        expect(await lineStates(), "the failed clean-up rolled back as a whole: no line closed without its reservation released").toBe(before);
        expect(await num(`select inv_project_release_pending('${PF}')::int n`)).toBe(1);                                  // Today / readiness still say a release is pending
        expect(await code(reserve(U.wh, lines[0]!)), "no new reservation on a finished project").toBe("23514");
        expect(await code(reserve(U.wh, lines[1]!))).toBe("23514");
        expect(await code(dispatch(U.wh, PF, req, [{ item_id: item2, qty: 1 }])), "and nothing more can be sent").toBe("23514");
        expect([await sent(PF, item), await heldByProject(PF, item)]).toEqual([3, 3]);                                      // what was sent is still recorded as out
      } finally {
        await admin(`drop trigger b2_forced_release_failure on inv_reservations`); await admin(`drop function public.b2_forced_release_failure()`);
      }
      await giveBack(U.wh, PF, [{ item_id: item, qty: 3, condition: "good" }]);                                             // the return is not lost
      expect([await sent(PF, item), await heldByProject(PF, item)]).toEqual([0, 0]);
      await call(U.wh, `inv_cancel_request_line('${lines[1]}', 'Project finished')`);                                      // the warehouse finishes the release by hand
      expect(await num(`select count(*) n from inv_reservations where request_line_id = '${lines[1]}' and status = 'active' and dispatched_qty < qty`)).toBe(0);
      expect(await free(item2, "2031-06-10 05:00+00", "2031-06-20 14:00+00")).toBeGreaterThanOrEqual(10);
    });
    it("racing the archive with a dispatch ends in one coherent state: stock, reservation, request and queue agree", async () => {
      for (let i = 0; i < 4; i++) {
        const PR = await proj(`UAE-P-2099-09${10 + i}`, `Fictional Race ${i}`);
        const item = await newItem("quantity"); await newBalance(item, 10);
        const { req, lines } = await mkRequest(PR, [{ item, qty: 4 }]);
        await reserve(U.wh, lines[0]!);
        await admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${PR}'`).catch(() => null);
        const [d] = await Promise.allSettled([dispatch(U.wh, PR, req, [{ item_id: item, qty: 2 }]), admin(`update proj_projects set status = 'archived', archived_at = now() where id = '${PR}'`)]);
        const out = await sent(PR, item);
        expect(await heldByProject(PR, item), `round ${i}`).toBe(out);                  // custody matches the reservation
        expect(out).toBe(d.status === "fulfilled" ? 2 : 0);
        expect(await openUnsent(req), `round ${i}: Today would still offer an action`).toBe(0);
        expect(await num(`select count(*) n from inv_reservations where request_line_id = '${lines[0]}' and status = 'active' and dispatched_qty < qty`)).toBe(0);   // no stray unused reservation
      }
    });
  });

  describe("double click and lost-response retries on the equipment writes (PROJ-08)", () => {
    it("the plain create and add-line calls duplicate on an identical retry (the defect), the keyed ones never do, also when two arrive at once", async () => {
      const item = await newItem("quantity"); await newBalance(item, 50);
      const mk = () => call<string>(U.pm, `inv_create_request('project', '${P1}', null, 'Retry check', ${j(W1)}, 'Asia/Dubai')`);
      const before = await num(`select count(*) n from inv_requests where project_id = '${P1}' and title = 'Retry check'`);
      await mk(); await mk();
      expect(await num(`select count(*) n from inv_requests where project_id = '${P1}' and title = 'Retry check'`)).toBe(before + 2);   // the unkeyed call: two requests

      const k = `rq-${randomUUID()}`;
      const once = () => call<string>(U.pm, `inv_create_request_once('${k}', 'project', '${P1}', null, 'Keyed check', ${j(W1)}, 'Asia/Dubai')`);
      const [a, b, c] = await Promise.all([once(), once(), once()]);
      expect(new Set([a, b, c]).size).toBe(1);
      expect(await once()).toBe(a);
      expect(await num(`select count(*) n from inv_requests where project_id = '${P1}' and title = 'Keyed check'`)).toBe(1);
      for (const who of [U.member, U.sales]) await expect(call(who, `inv_create_request_once('${k}', 'project', '${P1}', null, 'Keyed check', ${j(W1)}, 'Asia/Dubai')`)).rejects.toThrow();

      const lk = `ln-${randomUUID()}`;
      const add = () => call<string>(U.pm, `inv_add_request_line_once('${lk}', '${a}', '${item}', 4)`);
      const lines = await Promise.all([add(), add(), add()]);
      expect(new Set(lines).size).toBe(1);
      expect(await add()).toBe(lines[0]);
      expect(await num(`select coalesce(sum(qty), 0) n from inv_request_lines where request_id = '${a}' and item_id = '${item}'`)).toBe(4);
      const second = await call<string>(U.pm, `inv_add_request_line_once('ln-${randomUUID()}', '${a}', '${item}', 4)`);   // a DIFFERENT key is a different, deliberate line
      expect(second).not.toBe(lines[0]);
      expect(await num(`select coalesce(sum(qty), 0) n from inv_request_lines where request_id = '${a}' and item_id = '${item}'`)).toBe(8);
      await expect(call(U.sales, `inv_add_request_line_once('${lk}', '${a}', '${item}', 4)`)).rejects.toThrow();     // the same key is no way to learn a line exists
    });
  });

  describe("a reused key never reports a different change as saved (PROJ-08, Round 2)", () => {
    it("closeout: two authorised editors using the SAME line key: the second is never told the first's line is theirs, and no second line is added", async () => {
      const item = await newItem("quantity"); await newBalance(item, 50);
      const rq = await call<string>(U.pm, `inv_create_request('project', '${P1}', null, 'Two editors', ${j(W1)}, 'Asia/Dubai')`);
      const k = `ln-${randomUUID()}`;
      const mine = await call<string>(U.pm, `inv_add_request_line_once('${k}', '${rq}', '${item}', 4)`);
      await expect(call(U.projFounder, `inv_add_request_line_once('${k}', '${rq}', '${item}', 4)`)).rejects.toThrow(/Another person already saved a line with this key/);
      expect(await num(`select count(*) n from inv_request_lines where request_id = '${rq}'`)).toBe(1);
      expect(await call<string>(U.pm, `inv_add_request_line_once('${k}', '${rq}', '${item}', 4)`)).toBe(mine);       // the owner's own retry still replays
    });
    it("same key + changed request, or changed item or quantity: refused, nothing changed; identical retry still returns the first result once; access is re-checked", async () => {
      const item = await newItem("quantity"); await newBalance(item, 50); const other = await newItem("quantity"); await newBalance(other, 50);
      const k = `rq-${randomUUID()}`;
      const first = await call<string>(U.pm, `inv_create_request_once('${k}', 'project', '${P1}', null, 'Changed-input check', ${j(W1)}, 'Asia/Dubai')`);
      await expect(call(U.pm, `inv_create_request_once('${k}', 'project', '${P1}', null, 'A different title', ${j(W1)}, 'Asia/Dubai')`)).rejects.toThrow(/different request from the one saved/);
      expect(await call<string>(U.pm, `inv_create_request_once('${k}', 'project', '${P1}', null, 'Changed-input check', ${j(W1)}, 'Asia/Dubai')`)).toBe(first);
      expect(await num(`select count(*) n from inv_requests where project_id = '${P1}' and title in ('Changed-input check', 'A different title')`)).toBe(1);
      const lk = `ln-${randomUUID()}`;
      const line = await call<string>(U.pm, `inv_add_request_line_once('${lk}', '${first}', '${item}', 4)`);
      await expect(call(U.pm, `inv_add_request_line_once('${lk}', '${first}', '${item}', 9)`)).rejects.toThrow(/different item or quantity/);
      await expect(call(U.pm, `inv_add_request_line_once('${lk}', '${first}', '${other}', 4)`)).rejects.toThrow(/different item or quantity/);
      expect(await call<string>(U.pm, `inv_add_request_line_once('${lk}', '${first}', '${item}', 4)`)).toBe(line);
      expect(await num(`select coalesce(sum(qty), 0) n from inv_request_lines where request_id = '${first}'`)).toBe(4);
      // the person edits the line later: an identical retry of the ORIGINAL ask is still recognised (the fingerprint is of what was asked, not of the current row)
      await call(U.pm, `inv_update_request_line('${line}', 5)`);
      expect(await call<string>(U.pm, `inv_add_request_line_once('${lk}', '${first}', '${item}', 4)`)).toBe(line);
      // a reused key re-checks current access by the app's own visibility rule (inv_can_see_request: a requester always sees their own request); another person is refused (see the test above)
      expect(await num(`select count(*) n from inv_requests where project_id = '${P1}' and title = 'Changed-input check'`)).toBe(1);
    });
  });

  describe("concurrent saves from two screens (PROJ-06)", () => {
    it("two people saving from the same page version: one wins, the other is told it changed (40001, with the plain message) and nothing is silently overwritten; a retry from the fresh version succeeds", async () => {
      const P = await proj("UAE-P-2099-0950", "Fictional Concurrent");
      const v0 = Number((await admin<Row>(`select version from proj_projects where id = '${P}'`))[0]!.version);
      const a = call(U.pm, `proj_set_status('${P}', 'on_hold', 'Waiting for the client', '2031-09-01', ${v0})`);
      const b = call(U.projFounder, `proj_set_status('${P}', 'on_hold', 'Client asked to wait', '2031-09-02', ${v0})`);
      const res = await Promise.allSettled([a, b]);
      expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const lost = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect((lost.reason as { code?: string; message?: string }).code).toBe("40001");
      expect((lost.reason as Error).message).toMatch(/changed by someone else\. Reload and try again/);
      const after = (await admin<Row>(`select status, version from proj_projects where id = '${P}'`))[0]!;
      expect(after.status).toBe("on_hold");
      expect(Number(after.version)).toBe(v0 + 1);                                           // one change recorded, not two
      await call(U.pm, `proj_set_status('${P}', 'in_progress', 'Back on', null, ${Number(after.version)})`);
      expect((await admin<Row>(`select status from proj_projects where id = '${P}'`))[0]!.status).toBe("in_progress");
    });
  });
});
