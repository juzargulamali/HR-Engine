import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Release 1, characterisation (not a fix): invalid Tracker hardware line in release (C), partial dispatch / completion / return / remainder (B), and a return on an archived
// project (D). Each test asserts what the database does TODAY. 'DEFECT:' = today's behaviour is wrong (the test fails the day it is fixed); 'OK:' = right.
// Fictional data, local database only.

const id = () => randomUUID();
const CO = { uae: id(), ksa: id() };
const U = { founder: id(), wh: id(), whKsa: id(), pm: id(), pm2: id(), outsider: id() };
const SQL_USERS = Object.entries(U).map(([k, v]) => `('${v}', '${k}@r1-eq2.ae')`).join(", ");
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const j = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
const W = { dispatch: "2031-06-10 09:00", return_due: "2031-06-20 18:00" };

describe("R1 equipment: release with an invalid line, partial dispatch and completion, archived return", () => {
  const db = new RlsTestDatabase();
  const call = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (query) => (await query(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const num = async (sql: string) => Number((await admin<{ n: string }>(sql))[0]!.n);
  const fails = async (p: Promise<unknown>) => { try { await p; return "no error"; } catch (e) { return (e as Error).message; } };
  let seq = 0;
  const nm = (p: string) => `${p} ${++seq}`;
  const LOC = { dxb: id(), ruh: id() };

  const newItem = async () => (await admin<{ id: string }>(`insert into inv_items (company_id, name, tracking, quantity_scale, status) values ('${CO.uae}', '${nm("R1 item")}', 'quantity', 0, 'active') returning id`))[0]!.id;
  const stock = async (item: string, qty: number) => admin(`insert into inv_balances (company_id, item_id, holder_kind, location_id, condition, qty) values ('${CO.uae}', '${item}', 'warehouse', '${LOC.dxb}', 'good', ${qty})`);
  const proj = async (pm: string, status = "in_progress") => {
    const p = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO.uae}', 'UAE-P-2099-${String(++seq).padStart(4, "0")}', '${nm("R1 job")}', 'internal', '${status}', '${pm}', '${pm}') returning id`))[0]!.id;
    await admin(`insert into proj_project_details (project_id, location, site_timezone, technologies) values ('${p}', 'Hall', 'Asia/Dubai', '[]'::jsonb) on conflict (project_id) do nothing`);
    await admin(`insert into proj_project_members (project_id, user_id, role) values ('${p}', '${pm}', 'pm') on conflict do nothing`);
    return p;
  };
  const saveItem = (pm: string, project: string, title: string) => call<Row>(pm, `proj_dp_save_item('${project}', null, ${j({ zone: "Hall", title })})`);
  const saveLine = (pm: string, itemId: string, fields: Row) => call<Row>(pm, `proj_dp_save_line('${itemId}', null, ${j(fields)})`);
  const release = (pm: string, project: string) => call<Row>(pm, `proj_dp_release('${project}')`);
  const reqLines = (project: string) => admin<Row>(`select l.id, l.item_id, l.qty::numeric q, l.status from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' order by l.sort_order`);
  const reqCount = (project: string) => num(`select count(*) n from inv_requests where project_id = '${project}'`);

  /** A submitted request of `qty` of one item, fully reserved at Dubai (balance stocked with `have`). */
  const submitted = async (pm: string, lines: { item: string; qty: number }[]) => {
    const project = await proj(pm);
    const req = await call<string>(pm, `inv_create_request('project', '${project}', null, 'R1 job', ${j(W)}, 'Asia/Dubai')`);
    const ids: string[] = [];
    for (const l of lines) ids.push(await call<string>(pm, `inv_add_request_line('${req}', '${l.item}', ${l.qty})`));
    await call(pm, `inv_submit_request('${req}')`);
    for (const l of ids) await call(U.wh, `inv_reserve('${l}', '${LOC.dxb}')`);
    return { project, req, lines: ids };
  };
  const dispatch = (project: string, req: string, item: string, qty: number) =>
    call<Row>(U.wh, `inv_dispatch_to_project('${CO.uae}', '${LOC.dxb}', '${project}', '${id()}', ${j([{ item_id: item, qty }])}, '${req}')`);
  const giveBack = (user: string, project: string, item: string, qty: number, company = CO.uae, loc = LOC.dxb) =>
    call<Row>(user, `inv_return_from_project('${company}', '${loc}', '${project}', '${id()}', ${j([{ item_id: item, qty, condition: "good" }])})`);
  const state = async (req: string) => {
    const r = (await admin<Row>(`select status from inv_requests where id = '${req}'`))[0]!;
    const ls = await admin<Row>(`select l.status, l.qty::numeric q,
        coalesce((select sum(x.qty) from inv_reservations x where x.request_line_id = l.id and x.status in ('active', 'completed')), 0)::numeric reserved,
        coalesce((select sum(x.dispatched_qty) from inv_reservations x where x.request_line_id = l.id and x.status in ('active', 'completed')), 0)::numeric dispatched,
        coalesce((select sum(x.returned_qty) from inv_reservations x where x.request_line_id = l.id and x.status in ('active', 'completed')), 0)::numeric returned
      from inv_request_lines l where l.request_id = '${req}' order by l.sort_order`);
    return { request: r.status as string, lines: ls.map((l) => `${l.status} qty=${Number(l.q)} reserved=${Number(l.reserved)} out=${Number(l.dispatched)} back=${Number(l.returned)}`) };
  };
  const completeProject = (project: string) => admin(`update proj_projects set status = 'completed' where id = '${project}'`);
  const held = async (item: string) => (await admin<Row>(`select (select coalesce(sum(qty), 0) from inv_balances where item_id = '${item}' and holder_kind = 'warehouse')::numeric wh,
      (select coalesce(sum(qty), 0) from inv_balances where item_id = '${item}' and holder_kind = 'project')::numeric onproj`))[0]!;
  const movements = () => num(`select count(*) n from inv_movements where company_id = '${CO.uae}'`);

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('SA', 'Saudi Arabia', 'SAR') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.uae}', 'Fictional R1 LLC', 'AE', 'AED'), ('${CO.ksa}', 'Fictional R1 Arabia', 'SA', 'SAR');
      insert into auth.users (id, email) values ${SQL_USERS};
      insert into inv_company_settings (company_id, reference_code) values ('${CO.uae}', 'UAE'), ('${CO.ksa}', 'KSA');
      insert into proj_company_settings (company_id, reference_code) values ('${CO.uae}', 'UAE'), ('${CO.ksa}', 'KSA') on conflict (company_id) do nothing;
      insert into inv_locations (id, company_id, code, name, timezone) values ('${LOC.dxb}', '${CO.uae}', 'DXB', 'Dubai warehouse', 'Asia/Dubai'), ('${LOC.ruh}', '${CO.ksa}', 'RUH', 'Riyadh warehouse', 'Asia/Riyadh');
      insert into inv_company_grants (user_id, company_id, capabilities) values ('${U.founder}', '${CO.uae}', '{founder}'), ('${U.wh}', '${CO.uae}', '{warehouse}'), ('${U.whKsa}', '${CO.ksa}', '{warehouse}');
      insert into inv_operator_locations (company_id, user_id, location_id) values ('${CO.uae}', '${U.wh}', '${LOC.dxb}'), ('${CO.ksa}', '${U.whKsa}', '${LOC.ruh}');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO.uae}', '{}'), ('${U.pm2}', '${CO.uae}', '{}'), ('${U.outsider}', '${CO.uae}', '{}');
    `);
  });
  afterAll(async () => { await db.teardown(); });

  describe("B: partial dispatch, project completion, return, and the request status", () => {
    it("OK: project completion trims the unused reservation but never marks equipment returned or lost (no movement, units stay on the project)", async () => {
      const a = await newItem(); await stock(a, 20);
      const r = await submitted(U.pm, [{ item: a, qty: 10 }]);
      expect(await state(r.req)).toEqual({ request: "in_progress", lines: ["open qty=10 reserved=10 out=0 back=0"] });   // reserving already moves the request to in_progress
      await dispatch(r.project, r.req, a, 4);
      expect(await state(r.req)).toEqual({ request: "in_progress", lines: ["open qty=10 reserved=10 out=4 back=0"] });
      const before = await movements();
      await completeProject(r.project);
      expect(await movements()).toBe(before);                                       // completion posts no movement: nothing returned, nothing written off
      expect(await held(a)).toMatchObject({ onproj: "4.000" });                      // the 4 dispatched units are still on the project
      expect(await state(r.req)).toEqual({ request: "in_progress", lines: ["open qty=10 reserved=4 out=4 back=0"] });   // unused 6 released, 4 outstanding
    });

    it("DEFECT: after the 4 come back, a line of 10 that was partly dispatched and trimmed keeps the request in_progress for ever (nothing in the data says it is finished)", async () => {
      const a = await newItem(); await stock(a, 20);
      const r = await submitted(U.pm, [{ item: a, qty: 10 }]);
      await dispatch(r.project, r.req, a, 4);
      await completeProject(r.project);
      await giveBack(U.wh, r.project, a, 4);
      expect(await held(a)).toMatchObject({ onproj: "0.000" });                      // everything that went out is back
      expect(await state(r.req)).toEqual({ request: "in_progress", lines: ["open qty=10 reserved=4 out=4 back=4"] });
      expect(await num(`select count(*) n from inv_reservations where request_line_id = '${r.lines[0]}' and status = 'active'`)).toBe(0);   // no live reservation, no outstanding unit
      // the refresh function (stock functions, inv_refresh_request_status) counts the line as unfilled because dispatched 4 < qty 10
      expect((await admin<Row>(`select inv_refresh_request_status('${r.req}') v`))[0]!.v).toBe("in_progress");   // (run as the database owner: the function is closed to clients)
    });

    it("OK: reducing the line to what was sent (an existing authorised step, allowed even after project completion) lets the request close", async () => {
      const a = await newItem(); await stock(a, 20);
      const r = await submitted(U.pm, [{ item: a, qty: 10 }]);
      await dispatch(r.project, r.req, a, 4);
      await completeProject(r.project);
      await call(U.pm, `inv_update_request_line('${r.lines[0]}', 4)`);
      expect(await state(r.req)).toEqual({ request: "in_progress", lines: ["open qty=4 reserved=4 out=4 back=0"] });   // updating alone does not refresh the status
      await giveBack(U.wh, r.project, a, 4);
      expect(await state(r.req)).toEqual({ request: "closed", lines: ["open qty=4 reserved=4 out=4 back=4"] });
    });

    it("OK: releasing the unused reservation then reducing the line works before completion too; the request closes on the return", async () => {
      const a = await newItem(); await stock(a, 20);
      const r = await submitted(U.pm, [{ item: a, qty: 10 }]);
      await dispatch(r.project, r.req, a, 4);
      const rid = (await admin<Row>(`select id from inv_reservations where request_line_id = '${r.lines[0]}' and status = 'active'`))[0]!.id;
      await call(U.pm, `inv_release_reservation('${rid}', 'rest not needed')`);
      expect(await state(r.req)).toEqual({ request: "in_progress", lines: ["open qty=10 reserved=4 out=4 back=0"] });
      await call(U.pm, `inv_update_request_line('${r.lines[0]}', 4)`);
      await giveBack(U.wh, r.project, a, 4);
      expect((await state(r.req)).request).toBe("closed");
    });

    it("OK: with another fully returned line on the request, cancelling the partial line closes the request", async () => {
      const a = await newItem(), c = await newItem(); await stock(a, 20); await stock(c, 20);
      const r = await submitted(U.pm, [{ item: a, qty: 5 }, { item: c, qty: 10 }]);
      await dispatch(r.project, r.req, a, 5);
      await dispatch(r.project, r.req, c, 4);
      await completeProject(r.project);
      await giveBack(U.wh, r.project, a, 5); await giveBack(U.wh, r.project, c, 4);
      expect((await state(r.req)).request).toBe("in_progress");                      // stuck until the remainder is resolved
      await call(U.pm, `inv_cancel_request_line('${r.lines[1]}', 'rest not needed')`);
      expect(await state(r.req)).toEqual({ request: "closed", lines: ["open qty=5 reserved=5 out=5 back=5", "cancelled qty=10 reserved=4 out=4 back=4"] });
    });

    it("DEFECT: cancelling the ONLY (partly dispatched, fully returned) line leaves the request in_progress with every line cancelled (the refresh returns early when no live line is left)", async () => {
      const a = await newItem(); await stock(a, 20);
      const r = await submitted(U.pm, [{ item: a, qty: 10 }]);
      await dispatch(r.project, r.req, a, 4);
      await completeProject(r.project);
      await giveBack(U.wh, r.project, a, 4);
      await call(U.pm, `inv_cancel_request_line('${r.lines[0]}', 'rest not needed')`);
      expect(await state(r.req)).toEqual({ request: "in_progress", lines: ["cancelled qty=10 reserved=4 out=4 back=4"] });
      // the only way out left is cancelling the whole request: it ends 'cancelled', never 'closed', although everything came back
      await call(U.pm, `inv_cancel_request('${r.req}', 'finished')`);
      expect((await state(r.req)).request).toBe("cancelled");
    });

    it("OK: no function named inv_complete_request exists; the closing paths are the return, the line cancel / qty change, and the request cancel", async () => {
      expect(await num(`select count(*) n from pg_proc where proname = 'inv_complete_request'`)).toBe(0);
    });
  });

  describe("C: a Tracker hardware line the request cannot take (retired stock item)", () => {
    it("DEFECT: the whole release fails and rolls back (no request, no line released); the error names the item but not the plan line; removing the bad line and retrying adds no duplicate", async () => {
      const p = await proj(U.pm2);
      const x = await newItem(), y = await newItem(), z = await newItem();
      const it = await saveItem(U.pm2, p, "Wall");
      await saveLine(U.pm2, it.id, { section: "hardware", description: "line x", qty: 1, inv_item_id: x });
      const bad = await saveLine(U.pm2, it.id, { section: "hardware", description: "line y retired", qty: 2, inv_item_id: y });
      await saveLine(U.pm2, it.id, { section: "hardware", description: "line z", qty: 3, inv_item_id: z });
      await admin(`update inv_items set status = 'retired' where id = '${y}'`);
      const yName = (await admin<Row>(`select name from inv_items where id = '${y}'`))[0]!.name;
      const msg = await fails(release(U.pm2, p));
      expect(msg).toBe(`${yName} is retired and cannot be requested`);            // names the stock item, not "L0002" or the deliverable; it is an error, not an entry in "skipped"
      expect(msg).not.toMatch(/L000\d/);
      expect(await reqCount(p)).toBe(0);                                              // all-or-nothing: even the draft request and the good line x are rolled back
      expect(await reqLines(p)).toHaveLength(0);
      expect(await admin(`select 1 from proj_dp_lines where project_id = '${p}' and (released_at is not null or request_line_id is not null)`)).toHaveLength(0);
      expect(await fails(release(U.pm2, p))).toBe(msg);                               // a plain retry fails the same way
      await call(U.pm2, `proj_dp_remove_line('${bad.id}')`);
      expect(await release(U.pm2, p)).toMatchObject({ equipment: 2, already: 0, skipped: [] });
      expect((await reqLines(p)).map((l) => Number(l.q))).toEqual([1, 3]);
      expect(await release(U.pm2, p)).toMatchObject({ equipment: 0, already: 2 });
      expect((await reqLines(p)).map((l) => Number(l.q))).toEqual([1, 3]);          // no duplicates after the retry or a second release
      expect(await reqCount(p)).toBe(1);
    });
  });

  describe("D: returning equipment after the project is archived", () => {
    it("AMBIGUOUS: the warehouse can still book the return on an archived project (inv_get_project(.., false)); the request then closes. A wrong-company or non-warehouse user is refused", async () => {
      const a = await newItem(); await stock(a, 20);
      const r = await submitted(U.pm, [{ item: a, qty: 3 }]);
      await dispatch(r.project, r.req, a, 3);
      await admin(`update proj_projects set status = 'archived' where id = '${r.project}'`);
      expect((await state(r.req)).request).toBe("fulfilled");
      // refused: the other company's warehouse (by company, and by location), an outsider, the PM (not a warehouse operator)
      expect(await fails(giveBack(U.whKsa, r.project, a, 1, CO.ksa, LOC.ruh))).toMatch(/belongs to another company/);
      expect(await fails(giveBack(U.whKsa, r.project, a, 1))).toMatch(/not set up to work at this location/);
      expect(await fails(giveBack(U.outsider, r.project, a, 1))).toMatch(/not set up to work at this location/);
      expect(await fails(giveBack(U.pm, r.project, a, 1))).toMatch(/not set up to work at this location/);
      expect(await held(a)).toMatchObject({ onproj: "3.000" });
      // the warehouse is allowed
      await giveBack(U.wh, r.project, a, 3);
      expect(await held(a)).toMatchObject({ onproj: "0.000" });
      expect(await state(r.req)).toEqual({ request: "closed", lines: ["open qty=3 reserved=3 out=3 back=3"] });
      // new equipment is still refused on an archived project
      const b = await newItem(); await stock(b, 5);
      expect(await fails(call<Row>(U.wh, `inv_dispatch_to_project('${CO.uae}', '${LOC.dxb}', '${r.project}', '${id()}', ${j([{ item_id: b, qty: 1 }])}, null, '2031-07-01 00:00+00')`))).toMatch(/archived and cannot receive equipment/);
    });
  });
});
