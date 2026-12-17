import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Release 1, characterisation (not a fix): the Sales handover import (inv_import_handover_requirements) and the Tracker release (proj_dp_release) both write
// lines onto the SAME draft equipment request. Each test asserts what the database does TODAY. 'DEFECT:' = today's behaviour is wrong (the test fails the day it is fixed);
// 'OK:' = today's behaviour is right. Fictional data, local database only.

const id = () => randomUUID();
const CO = { uae: id() };
const U = { founder: id(), cat: id(), pm: id(), pm2: id(), pm3: id(), pm4: id(), sales: id(), crmFounder: id(), wh: id() };
const SQL_USERS = Object.entries(U).map(([k, v]) => `('${v}', '${k}@r1-eq.ae')`).join(", ");
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const j = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;

describe("R1 equipment: handover import and Tracker release onto the same draft request", () => {
  const db = new RlsTestDatabase();
  const call = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (query) => (await query(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const num = async (sql: string) => Number((await admin<{ n: string }>(sql))[0]!.n);
  let seq = 0;
  const nm = (p: string) => `${p} ${++seq}`;
  let agency = "", client = "";
  const LOC = id();

  const newItem = async (name = nm("R1 item")) => (await admin<{ id: string }>(`insert into inv_items (company_id, name, tracking, quantity_scale, status) values ('${CO.uae}', '${name}', 'quantity', 0, 'active') returning id`))[0]!.id;
  const mkTech = async (name: string, comps: { item: string; qty: number }[]) => {
    const t = await call<string>(U.cat, `inv_save_technology('${CO.uae}', null, '${name}', 'recipe')`);
    await call(U.cat, `inv_save_technology_components('${t}', ${j(comps.map((c, i) => ({ item_id: c.item, qty: c.qty, alt_group: null, is_optional: false, note: null, sort_order: (i + 1) * 10 })))})`);
    await call(U.cat, `inv_set_technology_status('${t}', 'complete')`);
    return t;
  };
  /** A real won opportunity, a real handover accepted by `pm`: the import runs from the accept trigger. */
  const handoverProject = async (pm: string, techs: { name: string; qty: number }[]) => {
    const opp = await call<string>(U.sales, `crm_create_opportunity(p_company_id => '${CO.uae}', p_title => '${nm("R1 opp")}', p_source => 'agency_call', p_next_title => 'Call', p_next_due => now() + interval '2 days', p_agency_org_id => '${agency}', p_client_org_id => '${client}')`);
    await admin(`update crm_opportunities set technologies = ${j(techs)}, install_start = '2031-09-08', event_start = '2031-09-10', event_end = '2031-09-12', location = 'Hall 9', scope = 'LED floor', value = 100000 where id = '${opp}'`);
    await call(U.sales, `crm_mark_won('${opp}', 'purchase_order', 'PO-R1', current_date)`);
    const h = await call<string>(U.sales, `proj_save_handover('${opp}', '{}'::jsonb)`);
    await call(U.sales, `proj_submit_handover('${h}')`);
    await call(U.crmFounder, `proj_assign_handover_pm('${h}', '${pm}')`);
    const project = await call<string>(pm, `proj_accept_handover('${h}')`);
    return { opp, project };
  };
  const saveItem = (pm: string, project: string, title: string) => call<Row>(pm, `proj_dp_save_item('${project}', null, ${j({ zone: "Hall", title })})`);
  const saveLine = (pm: string, itemId: string, fields: Row) => call<Row>(pm, `proj_dp_save_line('${itemId}', null, ${j(fields)})`);
  const release = (pm: string, project: string) => call<Row>(pm, `proj_dp_release('${project}')`);
  const reqs = (project: string) => admin<Row>(`select id, status, source, source_ref, code from inv_requests where project_id = '${project}' order by created_at`);
  const lines = (project: string) => admin<Row>(`select l.id, l.item_id, l.qty::numeric q, l.status, l.technology_snapshot->>'name' tech, l.note, r.source, r.source_ref
      from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' order by l.sort_order, l.created_at`);
  const perItem = async (project: string, item: string) => (await lines(project)).filter((l) => l.item_id === item).map((l) => Number(l.q));
  const dpLines = (project: string) => admin<Row>(`select line_key, inv_item_id, qty::numeric q, request_line_id, released_at from proj_dp_lines where project_id = '${project}' and removed_at is null order by line_key`);

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.uae}', 'Fictional R1 LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${SQL_USERS};
      insert into inv_company_settings (company_id, reference_code) values ('${CO.uae}', 'UAE');
      insert into proj_company_settings (company_id, reference_code) values ('${CO.uae}', 'UAE') on conflict (company_id) do nothing;
      insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${CO.uae}', 'UAE', 'AED') on conflict (company_id) do nothing;
      insert into inv_locations (id, company_id, code, name, timezone) values ('${LOC}', '${CO.uae}', 'DXB', 'Dubai warehouse', 'Asia/Dubai');
      insert into inv_company_grants (user_id, company_id, capabilities) values ('${U.founder}', '${CO.uae}', '{founder}'), ('${U.cat}', '${CO.uae}', '{manage_catalogue}'), ('${U.wh}', '${CO.uae}', '{warehouse}');
      insert into inv_operator_locations (company_id, user_id, location_id) values ('${CO.uae}', '${U.wh}', '${LOC}');
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.sales}', '${CO.uae}', '{}'), ('${U.crmFounder}', '${CO.uae}', '{founder}');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.crmFounder}', '${CO.uae}', '{founder}'),
        ('${U.pm}', '${CO.uae}', '{}'), ('${U.pm2}', '${CO.uae}', '{}'), ('${U.pm3}', '${CO.uae}', '{}'), ('${U.pm4}', '${CO.uae}', '{}');
    `);
    agency = await call<string>(U.sales, `crm_create_organisation('Fictional Agency LLC', 'agency', 'Dubai')`);
    client = await call<string>(U.sales, `crm_create_organisation('Fictional Client Co', 'client', 'Dubai')`);
  });
  afterAll(async () => { await db.teardown(); });

  // ------------------------------------------------------------------------------------------------------------------------------------------
  describe("A1: the same stock item is imported from the handover AND released as a Tracker hardware line", () => {
    it("DEFECT: both sets land on the one draft request as separate lines (demand doubles) with no link or flag between them", async () => {
      const panel = await newItem(), frame = await newItem();
      await mkTech("R1 wall A1", [{ item: panel, qty: 10 }, { item: frame, qty: 2 }]);
      const { opp, project } = await handoverProject(U.pm, [{ name: "R1 wall A1", qty: 3 }]);
      // after the import alone
      expect(await reqs(project)).toEqual([expect.objectContaining({ status: "draft", source: "sales_handover", source_ref: opp })]);
      expect(await perItem(project, panel)).toEqual([30]);
      expect(await perItem(project, frame)).toEqual([6]);
      // the Tracker plan asks for 30 of the SAME panel again (the PM planned the same wall in the Tracker)
      const it = await saveItem(U.pm, project, "Welcome wall");
      await saveLine(U.pm, it.id, { section: "hardware", description: "LED panels (same wall)", qty: 30, inv_item_id: panel });
      const r = await release(U.pm, project);
      expect(r).toMatchObject({ equipment: 1, already: 0, external: 0, skipped: [] });
      // ONE request, source still 'sales_handover'; the Tracker line was added next to the imported one
      const rs = await reqs(project);
      expect(rs).toHaveLength(1);
      expect(r.request_id).toBe(rs[0]!.id);
      expect(rs[0]).toMatchObject({ source: "sales_handover", source_ref: opp });
      expect(await perItem(project, panel)).toEqual([30, 30]);               // total 60 where the project needs 30: demand doubled
      expect(await perItem(project, frame)).toEqual([6]);
      const all = await lines(project);
      const tracker = all.find((l) => l.item_id === panel && l.tech === null)!;
      const imported = all.find((l) => l.item_id === panel && l.tech === "R1 wall A1")!;
      expect(tracker && imported).toBeTruthy();
      // the only link is Tracker -> its own request line; nothing connects it to the imported line, and the request line has no origin column
      const dp = await dpLines(project);
      expect(dp).toEqual([expect.objectContaining({ inv_item_id: panel, request_line_id: tracker.id })]);
      expect(dp.some((d) => d.request_line_id === imported.id)).toBe(false);
      const cols = (await admin<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'inv_request_lines'`)).map((c) => c.column_name);
      expect(cols.filter((c) => /dp_|plan|tracker|^origin$|source/.test(c))).toEqual([]);
      expect(tracker.note).toMatch(/Welcome wall/);                            // the only trace is free text in the note
      // nothing was reserved, no flag raised
      expect(await num(`select count(*) n from inv_reservations r join inv_request_lines l on l.id = r.request_line_id join inv_requests q on q.id = l.request_id where q.project_id = '${project}'`)).toBe(0);
    });
  });

  describe("A2: two legitimate separate Tracker requirements for the same item", () => {
    it("OK: both are kept as separate request lines, each linked to its own Tracker line (30 + 5 = 35)", async () => {
      const cable = await newItem();
      const { project } = await handoverProject(U.pm2, []);                    // a handover with no technologies: no import request, nothing to overlap with
      expect(await reqs(project)).toHaveLength(0);
      const a = await saveItem(U.pm2, project, "Stage left"), b = await saveItem(U.pm2, project, "Stage right");
      await saveLine(U.pm2, a.id, { section: "hardware", description: "Cables left", qty: 30, inv_item_id: cable });
      await saveLine(U.pm2, b.id, { section: "hardware", description: "Cables right", qty: 5, inv_item_id: cable });
      const r = await release(U.pm2, project);
      expect(r).toMatchObject({ equipment: 2 });
      expect(await perItem(project, cable)).toEqual([30, 5]);
      const dp = await dpLines(project);
      expect(dp.map((d) => Number(d.q)).sort((x, y) => x - y)).toEqual([5, 30]);
      expect(new Set(dp.map((d) => d.request_line_id)).size).toBe(2);
      expect(dp.every((d) => d.request_line_id !== null)).toBe(true);
      const rs = await reqs(project);
      expect(rs).toEqual([expect.objectContaining({ status: "draft", source: "manual" })]);   // a Tracker-only request is source manual
    });
  });

  describe("A3: release called twice", () => {
    it("OK: the second release adds nothing (already = 1, same request line count, same quantities)", async () => {
      const cable = await newItem();
      const { project } = await handoverProject(U.pm3, []);
      const a = await saveItem(U.pm3, project, "Stage");
      await saveLine(U.pm3, a.id, { section: "hardware", description: "Cables", qty: 7, inv_item_id: cable });
      expect(await release(U.pm3, project)).toMatchObject({ equipment: 1, already: 0 });
      const before = await lines(project);
      const again = await release(U.pm3, project);
      expect(again).toMatchObject({ equipment: 0, already: 1, skipped: [] });
      expect(again.request_id).toBeNull();                                     // a no-op does not even look up the request
      expect((await lines(project)).map((l) => l.id)).toEqual(before.map((l) => l.id));
      expect(await perItem(project, cable)).toEqual([7]);
      expect(await reqs(project)).toHaveLength(1);
    });
  });

  describe("A4: import called twice", () => {
    it("OK: the second import returns the same request and adds no request and no line, also after a Tracker release put its own line on it", async () => {
      const panel = await newItem();
      await mkTech("R1 wall A4", [{ item: panel, qty: 4 }]);
      const { opp, project } = await handoverProject(U.pm4, [{ name: "R1 wall A4", qty: 2 }]);
      const first = (await reqs(project))[0]!;
      expect(await perItem(project, panel)).toEqual([8]);
      expect(await call<string>(U.pm4, `inv_import_handover_requirements('${project}')`)).toBe(first.id);
      const it = await saveItem(U.pm4, project, "Wall");
      await saveLine(U.pm4, it.id, { section: "hardware", description: "Extra panels", qty: 1, inv_item_id: panel });
      await release(U.pm4, project);
      expect(await perItem(project, panel)).toEqual([8, 1]);
      expect(await call<string>(U.pm4, `inv_import_handover_requirements('${project}')`)).toBe(first.id);
      expect(await perItem(project, panel)).toEqual([8, 1]);
      expect(await reqs(project)).toEqual([expect.objectContaining({ id: first.id, source: "sales_handover", source_ref: opp })]);
      expect(await num(`select count(*) n from inv_import_log where project_id = '${project}' and outcome = 'imported'`)).toBe(1);
    });
    it("AMBIGUOUS: once the draft is submitted, a Tracker release opens a SECOND, second request (source manual) instead of joining the first, and the same demand is counted twice", async () => {
      const panel = await newItem();
      await mkTech("R1 wall A4b", [{ item: panel, qty: 4 }]);
      const { project } = await handoverProject(U.pm4, [{ name: "R1 wall A4b", qty: 1 }]);
      const first = (await reqs(project))[0]!;
      await call(U.pm4, `inv_submit_request('${first.id}')`);
      const it = await saveItem(U.pm4, project, "Wall b");
      await saveLine(U.pm4, it.id, { section: "hardware", description: "Panels b", qty: 4, inv_item_id: panel });
      await release(U.pm4, project);
      const rs = await reqs(project);
      expect(rs.map((r) => [r.status, r.source])).toEqual([["submitted", "sales_handover"], ["draft", "manual"]]);
      expect(await perItem(project, panel)).toEqual([4, 4]);
    });
  });
});
