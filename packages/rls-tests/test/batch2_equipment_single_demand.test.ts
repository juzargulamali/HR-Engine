import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Batch 2 (PROJ-01 / PROJ-05): ONE requirement stays one between the handover import and the Tracker release; independent requirements stay separate.
// Release 1, characterisation: the Sales handover import (inv_import_handover_requirements) and the Tracker release (proj_dp_release) both write
// lines onto the SAME draft equipment request. Each test asserts what the database does TODAY. 'DEFECT:' = today's behaviour is wrong (the test fails the day it is fixed);
// 'OK:' = today's behaviour is right. Fictional data, local database only.

const id = () => randomUUID();
const CO = { uae: id() };
const U = { founder: id(), cat: id(), pm: id(), pm2: id(), pm3: id(), pm4: id(), sales: id(), crmFounder: id(), wh: id() };
const SQL_USERS = Object.entries(U).map(([k, v]) => `('${v}', '${k}@b2-eq.ae')`).join(", ");
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const j = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;

describe("Batch 2: single equipment demand", () => {
  const db = new RlsTestDatabase();
  const call = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (query) => (await query(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  /** What the Project Manager reviewed when confirming "Same requirement": the draft's version and quantity, the current link, the target's and the own request line's quantity. */
  const reviewed = async (lineId: string, reqId: string) => {
    const r = (await admin<Row>(`select l.version, l.qty, l.request_line_id, (select qty from inv_request_lines where id = '${reqId}') rq, (select qty from inv_request_lines where id = l.request_line_id) oq from proj_dp_lines l where l.id = '${lineId}'`))[0]!;
    return JSON.stringify({ plan_version: r.version, plan_qty: r.qty, link: r.request_line_id, request_qty: r.rq, own_qty: r.oq });
  };
  const declareSame = async (user: string, lineId: string, reqId: string, seen?: string) =>
    call<Row>(user, `proj_dp_declare_same('${lineId}', '${reqId}', '${seen ?? (await reviewed(lineId, reqId))}'::jsonb)`);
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
  const dpLines = (project: string) => admin<Row>(`select id, version, qty, line_key, inv_item_id, qty::numeric q, request_line_id, released_at from proj_dp_lines where project_id = '${project}' and removed_at is null order by line_key`);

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

  const open = async (project: string, item: string) => (await admin<Row>(`select l.id, l.qty::numeric q, l.status, r.status rstatus, r.source from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.item_id = '${item}' and l.status = 'open' order by l.sort_order, l.created_at`));
  const qtys = async (project: string, item: string) => (await open(project, item)).map((l) => Number(l.q));
  const seed = (pm: string, project: string) => call<Row>(pm, `proj_dp_seed_scope('${project}')`);
  const techItem = async (project: string, name: string) => (await admin<{ id: string }>(`select id from proj_dp_items where project_id = '${project}' and source_key = 'tech:${name.toLowerCase()}' and removed_at is null`))[0]!.id;
  const setup = async (name: string, qty = 6, techQty = 1) => { const hdmi = await newItem(nm("HDMI lead")); await mkTech(name, [{ item: hdmi, qty }]); return hdmi; };

  describe("one shared requirement stays one", () => {
    it("six HDMI units imported from the handover and released in the Tracker from the SAME scope row stay six; releasing again, and a concurrent release, change nothing", async () => {
      const hdmi = await setup("B2 HDMI feed");
      const { project } = await handoverProject(U.pm, [{ name: "B2 HDMI feed", qty: 1 }]);
      expect(await qtys(project, hdmi)).toEqual([6]);
      await seed(U.pm, project);
      const row = await techItem(project, "B2 HDMI feed");
      await saveLine(U.pm, row, { section: "hardware", description: "HDMI leads", qty: 6, inv_item_id: hdmi });
      const r = await release(U.pm, project);
      expect(r, JSON.stringify(r)).toMatchObject({ equipment: 0, linked: 1 });
      expect(await qtys(project, hdmi)).toEqual([6]);
      const imported = (await open(project, hdmi))[0]!;
      expect((await dpLines(project))[0]!.request_line_id).toBe(imported.id);
      expect(await release(U.pm, project)).toMatchObject({ equipment: 0, linked: 0, already: 1 });
      await Promise.all([release(U.pm, project).catch(() => null), release(U.pm, project).catch(() => null), call(U.pm, `inv_import_handover_requirements('${project}')`)]);
      expect(await qtys(project, hdmi)).toEqual([6]);
      expect(await reqs(project)).toHaveLength(1);
    });
    it("a quantity revised in the plan before release reaches the ONE request line (6 becomes 8, never 6 + 8)", async () => {
      const hdmi = await setup("B2 HDMI revised");
      const { project } = await handoverProject(U.pm, [{ name: "B2 HDMI revised", qty: 1 }]);
      await seed(U.pm, project);
      await saveLine(U.pm, await techItem(project, "B2 HDMI revised"), { section: "hardware", description: "HDMI leads", qty: 8, inv_item_id: hdmi });
      await release(U.pm, project);
      expect(await qtys(project, hdmi)).toEqual([8]);
    });
    it("a second INDEPENDENT six of the same item (a different plan row, not from the handover) gives twelve in total, and the shared six stays six", async () => {
      const hdmi = await setup("B2 HDMI two");
      const { project } = await handoverProject(U.pm, [{ name: "B2 HDMI two", qty: 1 }]);
      await seed(U.pm, project);
      await saveLine(U.pm, await techItem(project, "B2 HDMI two"), { section: "hardware", description: "HDMI leads", qty: 6, inv_item_id: hdmi });
      const hallB = await saveItem(U.pm, project, "Hall B screens");
      await saveLine(U.pm, hallB.id, { section: "hardware", description: "HDMI leads for hall B", qty: 6, inv_item_id: hdmi });
      const r = await release(U.pm, project);
      expect(r).toMatchObject({ equipment: 1, linked: 1 });
      expect(await qtys(project, hdmi)).toEqual([6, 6]);
    });
    it("once the warehouse has the imported request (submitted), a lone matching plan line still links, and a different plan quantity is refused with the booked quantity", async () => {
      const hdmi = await setup("B2 HDMI booked");
      const { project } = await handoverProject(U.pm, [{ name: "B2 HDMI booked", qty: 1 }]);
      await call(U.pm, `inv_submit_request('${(await reqs(project))[0]!.id}')`);
      await seed(U.pm, project);
      const row = await techItem(project, "B2 HDMI booked");
      await saveLine(U.pm, row, { section: "hardware", description: "HDMI leads", qty: 8, inv_item_id: hdmi });
      const r = await release(U.pm, project);
      expect(r.linked).toBe(0);
      expect(r.skipped, JSON.stringify(r)).toEqual([expect.objectContaining({ reason: expect.stringMatching(/already requested from the accepted handover.*warehouse has it at 6/) })]);
      expect(await qtys(project, hdmi)).toEqual([6]);                     // the committed six is never changed implicitly
      expect((await dpLines(project))[0]!.request_line_id).toBeNull();     // and the plan line stays unreleased until someone decides
    });
    it("AMBIGUOUS: two plan lines of the same technology and stock item and ONE imported line: nothing is linked, nothing is discarded, both are released as their own requirements and reported; Same requirement then pairs the right one, cancelling (never deleting) the duplicate", async () => {
      const hdmi = await setup("B2 HDMI ambiguous");
      const { project } = await handoverProject(U.pm, [{ name: "B2 HDMI ambiguous", qty: 1 }]);
      await seed(U.pm, project);
      const row = await techItem(project, "B2 HDMI ambiguous");
      const a = await saveLine(U.pm, row, { section: "hardware", description: "HDMI leads", qty: 6, inv_item_id: hdmi });
      await saveLine(U.pm, row, { section: "hardware", description: "Spare HDMI leads", qty: 8, inv_item_id: hdmi });
      const r = await release(U.pm, project);
      expect(r.linked).toBe(0);
      expect(r.ambiguous, JSON.stringify(r)).toHaveLength(2);
      expect(r.equipment).toBe(2);
      expect((await qtys(project, hdmi)).sort()).toEqual([6, 6, 8]);       // the imported six, plus each plan line as its own requirement: nothing discarded, nothing merged
      // the PM says line "a" is the imported six: the duplicate request line (its own) is cancelled and kept as history
      const imported = (await open(project, hdmi)).find((l) => l.source === "sales_handover")!;
      const res = await declareSame(U.pm, a.id, imported.id);
      expect(res).toMatchObject({ linked: true, duplicate_cancelled: true });
      expect((await qtys(project, hdmi)).sort()).toEqual([6, 8]);
      expect(await num(`select count(*) n from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.status = 'cancelled'`)).toBe(1);
    });
    it("AMBIGUOUS (the handover names the same technology twice, so two imported lines of one stock item, and one plan line): the plan line is not linked and neither imported line is discarded", async () => {
      const hdmi = await setup("B2 HDMI listed twice");
      const { project } = await handoverProject(U.pm, [{ name: "B2 HDMI listed twice", qty: 1 }, { name: "B2 HDMI listed twice", qty: 1 }]);
      const imported = await qtys(project, hdmi);
      expect(imported.length).toBeGreaterThanOrEqual(1);
      await seed(U.pm, project);
      const rows = await admin<{ id: string }>(`select id from proj_dp_items where project_id = '${project}' and source_key = 'tech:b2 hdmi listed twice' and removed_at is null`);
      await saveLine(U.pm, rows[0]!.id, { section: "hardware", description: "HDMI leads", qty: 6, inv_item_id: hdmi });
      const r = await release(U.pm, project);
      if (imported.length > 1) {
        expect(r.linked).toBe(0);                                              // two candidates: not provable, so not linked
        expect((await qtys(project, hdmi)).sort()).toEqual([...imported, 6].sort());
      } else {
        expect(r.linked).toBe(1);                                              // the import itself merged them into one line: still one-to-one
        expect(await qtys(project, hdmi)).toEqual(imported);
      }
    });
    it("REVERSE ORDER: Inventory was off at acceptance, the Tracker was released first, then the late import adds nothing the plan already released", async () => {
      const hdmi = await setup("B2 HDMI reverse");
      await admin(`update inv_company_settings set is_enabled = false where company_id = '${CO.uae}'`);
      const { project } = await handoverProject(U.pm, [{ name: "B2 HDMI reverse", qty: 1 }]);
      expect(await reqs(project)).toEqual([]);
      await admin(`update inv_company_settings set is_enabled = true where company_id = '${CO.uae}'`);
      await seed(U.pm, project);
      await saveLine(U.pm, await techItem(project, "B2 HDMI reverse"), { section: "hardware", description: "HDMI leads", qty: 6, inv_item_id: hdmi });
      await release(U.pm, project);
      expect(await qtys(project, hdmi)).toEqual([6]);
      await call(U.pm, `inv_import_handover_requirements('${project}')`);
      expect(await qtys(project, hdmi)).toEqual([6]);
      expect(await num(`select count(*) n from inv_import_log where project_id = '${project}' and detail like '%already released from the Tracker plan%'`)).toBe(1);
    });
  });

  describe("an unprovable relationship stays separate until the Project Manager says otherwise", () => {
    it("same item and quantity under a manual plan row are NOT merged; declare_same links them once, cancels (never deletes) the duplicate, and is safe to repeat", async () => {
      const hdmi = await setup("B2 HDMI manual");
      const { project } = await handoverProject(U.pm, [{ name: "B2 HDMI manual", qty: 1 }]);
      const manual = await saveItem(U.pm, project, "Welcome wall");
      const dl = await saveLine(U.pm, manual.id, { section: "hardware", description: "HDMI leads", qty: 6, inv_item_id: hdmi });
      await release(U.pm, project);
      expect(await qtys(project, hdmi)).toEqual([6, 6]);
      const imported = (await open(project, hdmi)).find((l) => l.source === "sales_handover")!;
      for (const who of [U.sales, U.pm2]) await expect(declareSame(who, dl.id, imported.id)).rejects.toThrow();
      expect(await declareSame(U.pm, dl.id, imported.id)).toMatchObject({ linked: true, changed: true, duplicate_cancelled: true, qty: 6 });
      expect(await qtys(project, hdmi)).toEqual([6]);
      expect((await dpLines(project)).find((d) => d.line_key)!.request_line_id).toBe(imported.id);
      expect(await num(`select count(*) n from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.item_id = '${hdmi}' and l.status = 'cancelled'`)).toBe(1);
      expect(await declareSame(U.pm, dl.id, imported.id, '{}')).toMatchObject({ linked: true, changed: false });          // an exact retry is harmless even with a stale review
      expect(await qtys(project, hdmi)).toEqual([6]);
    });
    it("STALE CONFIRMATION: another editor changes the draft between the review and the confirmation, so a six confirmed on an old view never overwrites the new eight or cancels a different line; the exact retry of a link already made stays harmless", async () => {
      const hdmi = await setup("B2 HDMI stale");
      const { project } = await handoverProject(U.pm, [{ name: "B2 HDMI stale", qty: 1 }]);
      const manual = await saveItem(U.pm, project, "Foyer wall");
      const dl = await saveLine(U.pm, manual.id, { section: "hardware", description: "HDMI leads", qty: 6, inv_item_id: hdmi });
      await release(U.pm, project);
      const imported = (await open(project, hdmi)).find((l) => l.source === "sales_handover")!;
      const seen = await reviewed(dl.id, imported.id);                                   // the first PM's screen: plan six, own request six, imported six
      // a second PM (or the same person in another tab) changes the plan quantity to eight before the first confirms
      await admin(`update proj_dp_lines set qty = 8, version = version + 1 where id = '${dl.id}'`);
      const before = JSON.stringify([await qtys(project, hdmi), (await dpLines(project)).map((d) => [d.id, d.qty, d.request_line_id])]);
      await expect(declareSame(U.pm, dl.id, imported.id, seen)).rejects.toThrow(/changed after you opened this.*Nothing was changed/);
      expect(JSON.stringify([await qtys(project, hdmi), (await dpLines(project)).map((d) => [d.id, d.qty, d.request_line_id])])).toBe(before);   // both lines untouched, nothing cancelled
      // the target changed instead: an old six on screen while the request line is now four
      const seen2 = await reviewed(dl.id, imported.id);
      await admin(`update inv_request_lines set qty = 4, version = version + 1 where id = '${imported.id}'`);
      await expect(declareSame(U.pm, dl.id, imported.id, seen2)).rejects.toThrow(/changed after you opened this/);
      // a missing review is refused too (an old client that sends only the ids)
      await expect(call(U.pm, `proj_dp_declare_same('${dl.id}', '${imported.id}', null)`)).rejects.toThrow(/Review the two lines again/);
      // after a refresh the confirmation goes through and says the quantity actually saved
      const done = await declareSame(U.pm, dl.id, imported.id);
      expect(done).toMatchObject({ linked: true, changed: true, qty: 8 });
      expect(await qtys(project, hdmi)).toEqual([8]);
    });
  });

  describe("two sessions at once: the line being cancelled is protected between review and commit (PROJ-01/05, targeted QA)", () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    /** Session A runs `holdSql` and keeps its transaction OPEN; session B runs the confirmation meanwhile; then A commits. */
    const race = async (aUser: string, holdSql: string, bUser: string, bExpr: string) => {
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      let held!: () => void; const aHolding = new Promise<void>((r) => { held = r; });
      const a = db.asUserCommit(aUser, async (q) => { await q(holdSql); held(); await gate; });
      await aHolding;
      const started = Date.now();
      const b = call<Row>(bUser, bExpr).then((v) => ({ ok: true as const, v }), (e: Error) => ({ ok: false as const, e }));
      await sleep(700); release();                                                       // B has been waiting on whatever A holds
      const [ra, rb] = await Promise.all([a.then(() => "committed", (e: Error) => `A failed: ${e.message}`), b]);
      return { ra, rb, ms: Date.now() - started };
    };
    const prepare = async (label: string) => {
      const hdmi = await setup(label);
      const { project } = await handoverProject(U.pm, [{ name: label, qty: 1 }]);
      const manual = await saveItem(U.pm, project, "Foyer wall");
      const dl = await saveLine(U.pm, manual.id, { section: "hardware", description: "HDMI leads", qty: 6, inv_item_id: hdmi });
      await release(U.pm, project);
      const imported = (await open(project, hdmi)).find((l) => l.source === "sales_handover")!;
      const own = (await dpLines(project)).find((d) => d.id === dl.id)!.request_line_id as string;
      return { hdmi, project, dl, imported, own, seen: await reviewed(dl.id, imported.id) };
    };
    it("a newer quantity saved on the plan line's own request line after the review is never silently cancelled: the confirmation is refused with the refresh message, nothing is cancelled, nobody deadlocks", async () => {
      const s = await prepare("B2 HDMI race qty");
      const r = await race(U.pm, `select inv_update_request_line('${s.own}', 8)`, U.pm, `proj_dp_declare_same('${s.dl.id}', '${s.imported.id}', '${s.seen}'::jsonb)`);
      expect(r.ra).toBe("committed");
      expect(r.rb.ok, "the confirmation must not succeed over a newer quantity").toBe(false);
      expect(String((r.rb as { e: Error }).e.message)).toMatch(/changed after you opened this.*Nothing was changed/);
      expect(r.ms).toBeLessThan(10000);
      const own = (await admin<Row>(`select status, qty::numeric q from inv_request_lines where id = '${s.own}'`))[0]!;
      expect([own.status, Number(own.q)]).toEqual(["open", 8]);                          // the newer eight is still there, not cancelled
      expect((await dpLines(s.project)).find((d) => d.id === s.dl.id)!.request_line_id).toBe(s.own);
    });
    it("a plan line's own request line the warehouse took (submitted) after the review is not cancelled either: refused, one consistent outcome", async () => {
      const s = await prepare("B2 HDMI race submit");
      const req = (await admin<{ request_id: string }>(`select request_id from inv_request_lines where id = '${s.own}'`))[0]!.request_id;
      await admin(`update inv_requests set needed_from = now() + interval '30 days', needed_until = now() + interval '31 days' where id = '${req}'`);
      const r = await race(U.pm, `select inv_submit_request('${req}')`, U.pm, `proj_dp_declare_same('${s.dl.id}', '${s.imported.id}', '${s.seen}'::jsonb)`);
      const own = (await admin<Row>(`select l.status, q.status rstatus from inv_request_lines l join inv_requests q on q.id = l.request_id where l.id = '${s.own}'`))[0]!;
      expect(r.ms).toBeLessThan(10000);
      if (r.ra === "committed" && own.rstatus !== "draft") {
        expect(r.rb.ok, "a submitted request line must not be cancelled by the confirmation").toBe(false);
        expect(own.status).toBe("open");
      } else {
        expect(r.ra, "the submission did not run, so there is nothing to protect").toBe("committed");   // fail loudly instead of passing vacuously
      }
    });
    it("an edit of the TARGET request line (same draft request as the plan line's own line) while the confirmation runs: refused with the refresh message, no deadlock", async () => {
      const s = await prepare("B2 HDMI race target");
      const r = await race(U.pm, `select inv_update_request_line('${s.imported.id}', 4)`, U.pm, `proj_dp_declare_same('${s.dl.id}', '${s.imported.id}', '${s.seen}'::jsonb)`);
      expect(r.ra).toBe("committed"); expect(r.rb.ok).toBe(false);
      expect(String((r.rb as { e: Error }).e.message)).toMatch(/changed after you opened this.*Nothing was changed/);
      expect(r.ms).toBeLessThan(10000);
      expect((await open(s.project, s.hdmi)).map((l) => Number(l.q)).sort()).toEqual([4, 6]);                  // both lines intact
      const own = (await admin<Row>(`select status from inv_request_lines where id = '${s.own}'`))[0]!; expect(own.status).toBe("open");
    });
    it("two confirmations of the same pair at once leave one coherent link and no deadlock; the six and eight and the exact retry stay as before", async () => {
      const s = await prepare("B2 HDMI race twice");
      const [x, y] = await Promise.all([declareSame(U.pm, s.dl.id, s.imported.id, s.seen).then((v) => ({ ok: true, v }), (e: Error) => ({ ok: false, e })), declareSame(U.pm, s.dl.id, s.imported.id, s.seen).then((v) => ({ ok: true, v }), (e: Error) => ({ ok: false, e }))]);
      expect([x.ok, y.ok].filter(Boolean).length).toBeGreaterThanOrEqual(1);
      expect((await dpLines(s.project)).find((d) => d.id === s.dl.id)!.request_line_id).toBe(s.imported.id);
      expect(await qtys(s.project, s.hdmi)).toEqual([6]);
    });
  });

  describe("a retired stock item", () => {
    it("names the exact plan line, releases nothing (no partial release) and keeps the draft plan untouched", async () => {
      const ok = await newItem(nm("Healthy item")), gone = await newItem(nm("Old lead"));
      const { project } = await handoverProject(U.pm, [{ name: "B2 nothing", qty: 1 }]);
      const it = await saveItem(U.pm, project, "Stage");
      const good = await saveLine(U.pm, it.id, { section: "hardware", description: "Fine item", qty: 2, inv_item_id: ok });
      const bad = await saveLine(U.pm, it.id, { section: "hardware", description: "Old lead", qty: 3, inv_item_id: gone });
      await admin(`update inv_items set status = 'retired' where id = '${gone}'`);
      const e = await release(U.pm, project).then(() => null, (x: Error) => x);
      expect(e).not.toBeNull();
      const badKey = (await admin<{ line_key: string }>(`select line_key from proj_dp_lines where project_id = '${project}' and description = 'Old lead'`))[0]!.line_key;
      expect(String(e!.message)).toContain(`Line ${badKey} (Old lead)`);
      expect(String(e!.message)).toMatch(/retired, so nothing was released/);
      expect(await num(`select count(*) n from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.item_id in ('${ok}', '${gone}')`)).toBe(0);
      expect((await dpLines(project)).every((d) => d.released_at === null && d.request_line_id === null)).toBe(true);
      expect(good.id && bad.id).toBeTruthy();
    });
  });
});
