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

describe("Batch 2: warehouse scope and partial transfer (INVOPS-01, INVOPS-04, NEW-V4)", () => {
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


  const L = (u: string) => j([{ unit_id: u }]);
  const fresh = async (loc = LOC.dxb) => { const it = await newItem("individual"); return { it, u: await newUnit(it, { loc }) }; };
  const state = async (u: string) => (await admin<Row>(`select lifecycle, custody_kind, condition, location_id from inv_units where id = '${u}'`))[0]!;

  describe("warehouse scope (INVOPS-01)", () => {
    it("an operator of another warehouse cannot mark missing or retire a unit by naming their own warehouse, nor name the other warehouse; the unit is untouched", async () => {
      const { u } = await fresh();
      for (const action of ["missing", "retire"]) {
        await expect(call(U.whOther, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${key()}', '${action}', ${L(u)}, 'x')`)).rejects.toThrow(/belongs to another warehouse/);   // names the unit's own warehouse
        await expect(call(U.whOther, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', '${action}', ${L(u)}, 'x')`)).rejects.toThrow(/not set up to work at this location/);
      }
      expect(await state(u)).toMatchObject({ lifecycle: "active", custody_kind: "warehouse", condition: "good", location_id: LOC.dxb });
      await expect(call(U.whOther, `inv_check_condition('${CO.uae}', '${LOC.auh}', '${key()}', ${j([{ unit_id: u, condition: "damaged" }])}, 'x')`)).rejects.toThrow(/different location/);   // already held
      expect((await admin<Row>(`select count(*) n from inv_movements m join inv_movement_lines l on l.movement_id = m.id where l.unit_id = '${u}'`))[0]!.n).toBe("0");
    });
    it("the unit's own warehouse operator and a founder still can, and the second warehouse's own units are theirs to mark", async () => {
      const a = await fresh(); const b = await fresh(LOC.auh); const c = await fresh();
      await call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'missing', ${L(a.u)}, 'Not on the shelf')`);
      await call(U.whOther, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${key()}', 'missing', ${L(b.u)}, 'Not on the shelf')`);
      await call(U.founder, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'retire', ${L(c.u)}, 'Scrapped')`);
      expect([(await state(a.u)).lifecycle, (await state(b.u)).lifecycle, (await state(c.u)).lifecycle]).toEqual(["missing", "missing", "retired"]);
      // a missing unit found at another warehouse of the same company is a legitimate find: the finder's warehouse takes custody
      await call(U.whOther, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${key()}', 'found', ${L(a.u)}, 'Found in the Abu Dhabi van')`);
      expect(await state(a.u)).toMatchObject({ lifecycle: "active", location_id: LOC.auh });
    });
    it("a viewer, an outsider and the other company's founder cannot, and a unit in transit or with a project keeps its warehouse rule", async () => {
      const { u } = await fresh();
      for (const who of [U.viewer, U.outsider, U.ksaFounder]) await expect(call(who, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'missing', ${L(u)}, 'x')`)).rejects.toThrow();
      expect((await state(u)).lifecycle).toBe("active");
      const out = await fresh();
      await call(U.wh, `inv_transfer_dispatch('${CO.uae}', '${LOC.dxb}', '${LOC.auh}', '${key()}', ${L(out.u)})`);
      await expect(call(U.whOther, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${key()}', 'missing', ${L(out.u)}, 'lost on the way')`)).rejects.toThrow(/belongs to another warehouse|in transit/);   // the receiver cannot declare it missing before it arrives
    });
  });

  describe("a project return received at another warehouse of the same company (owner decision)", () => {
    const where = async (u: string) => (await admin<Row>(`select location_id, home_location_id, custody_kind, lifecycle from inv_units where id = '${u}'`))[0]!;
    const counted = (loc: string, item: string) => num(`select count(*) n from inv_units where item_id = '${item}' and custody_kind = 'warehouse' and lifecycle = 'active' and location_id = '${loc}'`);
    const sentOut = async (project: string, o: { counted?: number } = {}) => {
      const item = await newItem("individual"); const u = await newUnit(item); const item2 = await newItem("quantity"); await newBalance(item2, 6);
      const { req, lines } = await mkRequest(project, [{ item, qty: 1 }, { item: item2, qty: o.counted ?? 4 }]);
      await reserve(U.wh, lines[0]!); await reserve(U.wh, lines[1]!);
      await dispatch(U.wh, project, req, [{ item_id: item, unit_id: u }, { item_id: item2, qty: o.counted ?? 4 }]);
      return { item, u, item2, req, lines };
    };
    const backAtAuh = (user: string, project: string, lines: unknown[], k = key()) => call<Row>(user, `inv_return_from_project('${CO.uae}', '${LOC.auh}', '${project}', '${k}', ${j(lines)})`);

    it("an Abu Dhabi operator records a Dubai project return in Abu Dhabi: the unit and the counted stock are counted there once, the unit's home stays Dubai, and the reservation closes once", async () => {
      const P = await proj(`UAE-P-2099-09${String(++seq).padStart(2, "0")}`, "Fictional return project");
      const x = await sentOut(P);
      const k = key();
      const lines = [{ item_id: x.item, unit_id: x.u, condition: "good" }, { item_id: x.item2, qty: 4, condition: "good" }];
      const r = await backAtAuh(U.whOther, P, lines, k);
      expect(await where(x.u)).toMatchObject({ location_id: LOC.auh, home_location_id: LOC.dxb, custody_kind: "warehouse" });
      expect([await counted(LOC.auh, x.item), await counted(LOC.dxb, x.item)]).toEqual([1, 0]);              // once, where it physically is
      expect(await num(`select coalesce(sum(qty), 0) n from inv_balances where item_id = '${x.item2}' and holder_kind = 'warehouse' and location_id = '${LOC.auh}'`)).toBe(4);
      expect(await num(`select coalesce(sum(qty), 0) n from inv_balances where item_id = '${x.item2}' and holder_kind = 'warehouse' and location_id = '${LOC.dxb}'`)).toBe(2);
      expect([await st(x.req), await outstanding(P)]).toEqual(["closed", 0]);
      // repeating the receipt (same key: nothing; a new key: refused, never counted twice)
      expect(await backAtAuh(U.whOther, P, lines, k)).toMatchObject({ movement_id: r.movement_id, code: r.code });                // the same key gives the first answer back
      await expect(backAtAuh(U.whOther, P, [{ item_id: x.item, unit_id: x.u, condition: "good" }])).rejects.toThrow(/was not dispatched to project/);
      expect(await counted(LOC.auh, x.item)).toBe(1);
      expect(await num(`select count(*) n from inv_movement_lines l join inv_movements m on m.id = l.movement_id where l.unit_id = '${x.u}' and m.kind = 'return_project'`)).toBe(1);
    });
    it("the home changes only by a deliberate transfer: sending it back to Dubai clears the displacement, sending it on to a third place makes that the home", async () => {
      const P = await proj(`UAE-P-2099-09${String(++seq).padStart(2, "0")}`, "Fictional return project two");
      const x = await sentOut(P);
      await backAtAuh(U.whOther, P, [{ item_id: x.item, unit_id: x.u, condition: "good" }]);
      expect(await where(x.u)).toMatchObject({ location_id: LOC.auh, home_location_id: LOC.dxb });
      const tr = (await call<Row>(U.whOther, `inv_transfer_dispatch('${CO.uae}', '${LOC.auh}', '${LOC.dxb}', '${key()}', ${L(x.u)})`)).transfer_id as string;
      await call(U.wh, `inv_transfer_receive('${CO.uae}', '${tr}', '${key()}', ${j({ all: true })})`);
      expect(await where(x.u)).toMatchObject({ location_id: LOC.dxb, home_location_id: null });
      // the unit that is home again and is then received by Dubai itself shows no displacement
      const P2b = await proj(`UAE-P-2099-09${String(++seq).padStart(2, "0")}`, "Fictional return project three");
      const y = await sentOut(P2b);
      expect(await where(y.u)).toMatchObject({ location_id: LOC.dxb, home_location_id: null });
      await giveBack(U.wh, P2b, [{ item_id: y.item, unit_id: y.u, condition: "good" }]);
      expect(await where(y.u)).toMatchObject({ location_id: LOC.dxb, home_location_id: null });
    });
    it("closeout (INVOPS-02/04): a Dubai project unit marked missing and found at Abu Dhabi keeps Dubai as home, is counted once at Abu Dhabi, and clears the outstanding record once; an unauthorised finder moves nothing", async () => {
      const P = await proj(`UAE-P-2099-09${String(++seq).padStart(2, "0")}`, "Fictional missing-and-found project");
      const x = await sentOut(P);
      expect(await outstanding(P)).toBeGreaterThan(0);
      await call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'missing', ${L(x.u)}, 'Not on the van')`);       // the unit's own (Dubai) warehouse marks it missing
      expect(await where(x.u)).toMatchObject({ lifecycle: "missing", custody_kind: "project", location_id: LOC.dxb, home_location_id: null });
      const movementsBefore = await num(`select count(*) n from inv_movement_lines where unit_id = '${x.u}'`);
      // refused with no movement: a viewer, an outsider, Dubai's operator naming Abu Dhabi
      for (const who of [U.viewer, U.outsider]) await expect(call(who, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${key()}', 'found', ${L(x.u)}, 'Found')`)).rejects.toThrow();
      await expect(call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${key()}', 'found', ${L(x.u)}, 'Found')`)).rejects.toThrow(/not set up to work at this location/);
      expect(await where(x.u)).toMatchObject({ lifecycle: "missing", custody_kind: "project", location_id: LOC.dxb });
      expect(await num(`select count(*) n from inv_movement_lines where unit_id = '${x.u}'`)).toBe(movementsBefore);
      // found by the Abu Dhabi operator: counted once there, home stays Dubai, the project's outstanding record clears once
      const k = key();
      const r = await call<Row>(U.whOther, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${k}', 'found', ${L(x.u)}, 'Found in the Abu Dhabi van')`);
      expect(await where(x.u)).toMatchObject({ lifecycle: "active", custody_kind: "warehouse", location_id: LOC.auh, home_location_id: LOC.dxb });
      expect([await counted(LOC.auh, x.item), await counted(LOC.dxb, x.item)]).toEqual([1, 0]);
      const left = await outstanding(P);
      expect(await call<Row>(U.whOther, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${k}', 'found', ${L(x.u)}, 'Found in the Abu Dhabi van')`)).toMatchObject({ code: r.code });           // a lost reply replays
      await expect(call(U.whOther, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${key()}', 'found', ${L(x.u)}, 'Found again')`)).rejects.toThrow(/not recorded as missing/);
      expect([await outstanding(P), await counted(LOC.auh, x.item)]).toEqual([left, 1]);
      // a unit found at its own warehouse shows no displacement
      const y = await sentOut(await proj(`UAE-P-2099-09${String(++seq).padStart(2, "0")}`, "Fictional own-warehouse find"));
      await call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'missing', ${L(y.u)}, 'Not on the van')`);
      await call(U.wh, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'found', ${L(y.u)}, 'Back on the shelf')`);
      expect(await where(y.u)).toMatchObject({ location_id: LOC.dxb, home_location_id: null, lifecycle: "active" });
    });
    it("only an operator of the receiving warehouse can record it: Dubai's operator cannot name Abu Dhabi, and an outsider cannot at all; a unit that is missing is not a return", async () => {
      const P = await proj(`UAE-P-2099-09${String(++seq).padStart(2, "0")}`, "Fictional return project four");
      const x = await sentOut(P);
      await expect(backAtAuh(U.wh, P, [{ item_id: x.item, unit_id: x.u, condition: "good" }])).rejects.toThrow(/not set up to work at this location/);
      await expect(backAtAuh(U.outsider, P, [{ item_id: x.item, unit_id: x.u, condition: "good" }])).rejects.toThrow();
      expect(await where(x.u)).toMatchObject({ custody_kind: "project", home_location_id: null });
    });
    it("a unit with no warehouse recorded can be marked missing or retired only by a founder, never by naming your own warehouse", async () => {
      const { u: w } = await fresh();
      await admin(`alter table inv_units disable trigger user`);
      try { await admin(`update inv_units set location_id = null, custody_kind = 'repair', repair_reference = 'R-1' where id = '${w}'`); }
      finally { await admin(`alter table inv_units enable trigger user`); }
      await expect(call(U.whOther, `inv_adjust_stock('${CO.uae}', '${LOC.auh}', '${key()}', 'missing', ${L(w)}, 'x')`)).rejects.toThrow(/no warehouse recorded/);
      await call(U.founder, `inv_adjust_stock('${CO.uae}', '${LOC.dxb}', '${key()}', 'missing', ${L(w)}, 'Lost in repair')`);
      expect((await state(w)).lifecycle).toBe("missing");
    });
  });

  describe("partial transfer receipt (INVOPS-04 / NEW-V4)", () => {
    const send = async (item: string, qty: number, from = LOC.dxb, to = LOC.auh) =>
      (await call<Row>(U.wh, `inv_transfer_dispatch('${CO.uae}', '${from}', '${to}', '${key()}', ${j([{ item_id: item, qty }])})`)).transfer_id as string;
    const recv = (user: string, tr: string, lines: unknown, k = key()) => call<Row>(user, `inv_transfer_receive('${CO.uae}', '${tr}', '${k}', ${lines === undefined ? "null" : j(lines)})`);
    const onShelf = (item: string, loc: string) => num(`select coalesce(sum(qty), 0) n from inv_balances where item_id = '${item}' and holder_kind = 'warehouse' and location_id = '${loc}'`);
    const inTransit = (tr: string) => num(`select coalesce(sum(qty), 0) n from inv_balances where transfer_id = '${tr}' and holder_kind = 'transit'`);

    it("send 5, receive 2: 3 stay in transit on the same open transfer; receiving the rest closes it once; a retry of either receipt changes nothing", async () => {
      const item = await newItem("quantity"); await newBalance(item, 5);
      const tr = await send(item, 5);
      const k1 = key();
      const r1 = await recv(U.whOther, tr, [{ item_id: item, qty: 2 }], k1);
      expect(r1).toMatchObject({ status: "in_transit", still_on_the_way: 1 });
      expect([await onShelf(item, LOC.auh), await inTransit(tr)]).toEqual([2, 3]);
      await recv(U.whOther, tr, [{ item_id: item, qty: 2 }], k1);                           // lost response, same key: the same answer, nothing moves again
      expect([await onShelf(item, LOC.auh), await inTransit(tr)]).toEqual([2, 3]);
      const r2 = await recv(U.whOther, tr, [{ item_id: item, qty: 3 }]);
      expect(r2).toMatchObject({ status: "received", still_on_the_way: 0 });
      expect([await onShelf(item, LOC.auh), await inTransit(tr)]).toEqual([5, 0]);
      await expect(recv(U.whOther, tr, [{ item_id: item, qty: 1 }])).rejects.toThrow(/already received/);   // nothing left to receive twice
      expect(await onShelf(item, LOC.auh)).toBe(5);
    });
    it("closeout (INVOPS-04): a counted line repeated exactly is refused even when enough is on the way for both; different conditions or quantities are separate lines; the reviewed 5 sent / 2 received / 3 left still works", async () => {
      const item = await newItem("quantity"); await newBalance(item, 6);
      const tr = await send(item, 6);
      await expect(recv(U.whOther, tr, [{ item_id: item, qty: 2 }, { item_id: item, qty: 2 }])).rejects.toThrow(/listed twice with the same quantity and condition.*Nothing was received/);
      expect([await onShelf(item, LOC.auh), await inTransit(tr)]).toEqual([0, 6]);                       // nothing moved
      const mixed = await recv(U.whOther, tr, [{ item_id: item, qty: 2, condition: "good" }, { item_id: item, qty: 2, condition: "damaged" }]);          // distinct conditions are legitimate
      expect(mixed).toMatchObject({ status: "in_transit", still_on_the_way: 1 });
      const diffQty = await recv(U.whOther, tr, [{ item_id: item, qty: 1 }, { item_id: item, qty: 1, bin_id: null, note: "second box" }]);                // different note: a separate batch
      expect(diffQty).toMatchObject({ status: "received" });
      const item5 = await newItem("quantity"); await newBalance(item5, 5);
      const tr5 = await send(item5, 5);
      await recv(U.whOther, tr5, [{ item_id: item5, qty: 2 }]);
      expect([await onShelf(item5, LOC.auh), await inTransit(tr5)]).toEqual([2, 3]);
    });
    it("receiving more than is on the way is refused and moves nothing", async () => {
      const item = await newItem("quantity"); await newBalance(item, 5);
      const tr = await send(item, 5);
      await expect(recv(U.whOther, tr, [{ item_id: item, qty: 6 }])).rejects.toThrow();
      expect([await onShelf(item, LOC.auh), await inTransit(tr)]).toEqual([0, 5]);
    });
    it("two operators receiving the same remainder at once receive it once", async () => {
      const item = await newItem("quantity"); await newBalance(item, 5);
      const tr = await send(item, 5);
      await recv(U.whOther, tr, [{ item_id: item, qty: 2 }]);
      const res = await Promise.allSettled([recv(U.whOther, tr, [{ item_id: item, qty: 3 }]), recv(U.founder, tr, [{ item_id: item, qty: 3 }])]);
      expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect([await onShelf(item, LOC.auh), await inTransit(tr)]).toEqual([5, 0]);
    });
    it("a blank, empty or null payload never means everything: it is refused and nothing moves; everything must be asked for explicitly", async () => {
      const item = await newItem("quantity"); await newBalance(item, 5);
      const unitItem = await newItem("individual"); const unit = await newUnit(unitItem);
      const tr = await call<Row>(U.wh, `inv_transfer_dispatch('${CO.uae}', '${LOC.dxb}', '${LOC.auh}', '${key()}', ${j([{ item_id: item, qty: 5 }, { unit_id: unit }])})`).then((r) => r.transfer_id as string);
      for (const bad of [undefined, [], [{}], {}, { all: false }, { all: true, extra: 1 }, "all"]) await expect(recv(U.whOther, tr, bad), JSON.stringify(bad)).rejects.toThrow();
      expect([await onShelf(item, LOC.auh), await inTransit(tr)]).toEqual([0, 5]);
      expect((await state(unit)).custody_kind).toBe("transit");
      expect((await admin<Row>(`select status from inv_transfers where id = '${tr}'`))[0]!.status).toBe("in_transit");
      const done = await recv(U.whOther, tr, { all: true });
      expect(done).toMatchObject({ status: "received", still_on_the_way: 0 });
      expect([await onShelf(item, LOC.auh), (await state(unit)).custody_kind]).toEqual([5, "warehouse"]);
    });
    it("rights to receive survive: the receiving warehouse's operator can, the sender's operator and an outsider cannot", async () => {
      const item = await newItem("quantity"); await newBalance(item, 5);
      const tr = await send(item, 5);
      for (const who of [U.wh, U.viewer, U.outsider]) await expect(recv(who, tr, { all: true })).rejects.toThrow();
      expect(await inTransit(tr)).toBe(5);
    });
  });

  describe("a technician with warehouse authority but no project visibility (PROJ-09)", () => {
    it("cannot see the project, yet finds the outstanding equipment of an archived project through the stock records the Today and Stock lists read, and receives the return", async () => {
      const tech = id();
      await admin(`insert into auth.users (id, email) values ('${tech}', 'tech@inv-b2.ae')`);
      await admin(`insert into inv_company_grants (user_id, company_id, capabilities) values ('${tech}', '${CO.uae}', '{warehouse}')`);
      await admin(`insert into inv_operator_locations (company_id, user_id, location_id) values ('${CO.uae}', '${tech}', '${LOC.dxb}')`);
      const item = await newItem("individual"); const u = await newUnit(item); const item2 = await newItem("quantity"); await newBalance(item2, 5);
      const { req, lines } = await mkRequest(P1, [{ item, qty: 1 }, { item: item2, qty: 3 }]);
      await reserve(U.wh, lines[0]!); await reserve(U.wh, lines[1]!);
      await dispatch(U.wh, P1, req, [{ item_id: item, unit_id: u }, { item_id: item2, qty: 3 }]);
      await admin(`update inv_units set expected_return_at = now() + interval '1 day' where id = '${u}'`);
      await admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${P1}'`);
      await admin(`update proj_projects set status = 'archived', archived_at = now() where id = '${P1}'`);
      const seen = async (who: string, sql: string) => (await read<Row>(who, sql)).length;
      expect(await seen(tech, `select id from proj_projects where id = '${P1}'`)).toBe(0);                                   // restricted: the project itself is hidden
      expect(await seen(tech, `select id from inv_units where project_id = '${P1}' and custody_kind = 'project' and lifecycle = 'active' and expected_return_at is not null`)).toBe(1);   // loadReturnRows
      expect(await seen(tech, `select id from inv_balances where holder_kind = 'project' and project_id = '${P1}' and qty > 0`)).toBe(1);                                          // loadHeld (Stock)
      expect(await seen(tech, `select id from inv_requests where project_id = '${P1}'`)).toBe(1);                                                                              // the request link on the row
      expect(await seen(tech, `select 1 from inv_project_equipment('${P1}')`)).toBe(1);
      await call(tech, `inv_return_from_project('${CO.uae}', '${LOC.dxb}', '${P1}', '${key()}', ${j([{ item_id: item, unit_id: u, condition: "good" }, { item_id: item2, qty: 3, condition: "good" }])})`);
      expect(await state(u)).toMatchObject({ custody_kind: "warehouse", lifecycle: "active" });
      expect([await st(req), await outstanding(P1)]).toEqual(["closed", 0]);
    });
  });
});
