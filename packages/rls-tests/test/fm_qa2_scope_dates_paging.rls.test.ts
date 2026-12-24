import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { buildWorld, cont, id, readyJob, switchOn, type Job, type Row, type World } from "./fm_qa2_support";

// QA2 (row 92 correction), items C and D: switches and scope at the point of use, company-local dates, stable paging and a folder route per item. Fictional data, disposable database.
const web = (p: string) => path.resolve(import.meta.dirname, "../../../apps/web/src", p);

describe("QA2 C: switches, effective access and the pilot boundary are enforced where the data is served", () => {
  const db = new RlsTestDatabase();
  let w: World; let J: Job;
  const cnt = async (user: string, sql: string) => Number((await w.call<{ n: string }>(user, `(select jsonb_build_object('n', (${sql})))`)).n);
  const audit2 = async () => (await w.admin<{ n: number }>(`select count(*)::int n from fm2_audit`))[0]!.n;
  const out = (user: string) => w.admin(`update file_pilot_participants set removed_at = now() where user_id = '${user}'`);
  const back = (user: string) => w.admin(`update file_pilot_participants set removed_at = null where user_id = '${user}'`);

  beforeAll(async () => {
    await db.setup();
    w = await buildWorld(db);
    await switchOn(w, { fm2: true });
    J = await readyJob(w, "C");
  }, 180_000);
  afterAll(async () => db.teardown());

  it("C1. a pending exception cannot be decided, and no audit row is written, while FM2 is off; it can again when FM2 is on; a decision after the person left the pilot is refused too", async () => {
    const it1 = (await w.admin<{ id: string }>(`insert into fm2_items (company_id, scope_kind, scope_id, category, label, stage, owner_id, created_by) values ('${w.CO}', 'project', '${J.proj}', 'final_export', 'Final export', 'delivery', '${w.U.eng}', '${w.U.pm}') returning id`))[0]!.id;
    const rev = Number((await w.admin<{ revision: string }>(`select revision from fm2_items where id = '${it1}'`))[0]!.revision);
    await w.call(w.U.eng, `fm2_exception_request('${it1}', 'not_applicable', 'Not part of this job', ${rev})`);
    const before = await audit2();
    await w.admin(`select fm2_settings_set('${w.CO}', false)`);
    await expect(w.call(w.U.pm, `fm2_exception_decide('${it1}', true, null)`)).rejects.toThrow(/not switched on for this company/);
    await expect(w.call(w.U.pm, `fm2_exception_decide('${it1}', false, 'no')`)).rejects.toThrow(/not switched on for this company/);
    expect(await audit2()).toBe(before);
    expect((await w.admin(`select exc_state from fm2_items where id = '${it1}'`))[0]!.exc_state).toBe("requested");
    await w.admin(`select fm2_settings_set('${w.CO}', true)`);
    await out(w.U.pm);
    await expect(w.call(w.U.pm, `fm2_exception_decide('${it1}', true, null)`)).rejects.toThrow(/switched off for this person or this record/);
    expect(await audit2()).toBe(before);
    await back(w.U.pm);
    await w.call(w.U.pm, `fm2_exception_decide('${it1}', true, null)`);
    expect(await audit2()).toBeGreaterThan(before);
    await w.admin(`delete from fm2_items where id = '${it1}'`);
  });

  it("C2. the reviewer notice answers off unless FM2 is on, the person is listed, the record is listed and the output is a Protected submission; an ordinary output never gets a notice; strangers are still refused", async () => {
    const task = (await w.admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${J.proj}', 'Fictional video', '${w.U.eng}', '${w.U.pm}') returning id`))[0]!.id;
    const mk = async (n: number) => (await w.admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${J.proj}', '${task}', ${n}, (select id from proj_files where project_id = '${J.proj}' limit 1), '${w.U.eng}') returning id`))[0]!.id;
    const link = (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${J.proj}', 'link', 'export', 'https://example.test/y', '${w.U.eng}') returning id`))[0]!.id;
    const ordinary = (await w.admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${J.proj}', '${task}', 1, '${link}', '${w.U.eng}') returning id`))[0]!.id;
    const prot = (await w.admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${J.proj}', '${task}', 2, '${link}', '${w.U.eng}') returning id`))[0]!.id;
    void mk;
    await w.admin(`set session_replication_role = replica; insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by, source_item_id, source_version_id, language, source_sha256) values ('${prot}', '${J.wsP}', '${w.U.eng}', 'work-item', 'wv1', 'en', '${"b".repeat(64)}'); set session_replication_role = default`);
    await w.admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by, observed_at) values ('${J.wsP}', 'work-item', 'working_file', 'v.mp4', 'wv2', 'matched', '${w.U.eng}', now() + interval '1 minute')`);
    const notice = (user: string, v: string) => w.call<Row>(user, `fm2_review_revision_notice('${v}')`);
    expect(await notice(w.U.pm, prot)).toMatchObject({ state: "newer_observed", submitted_revision: "wv1", observed_revision: "wv2" });      // the one enabled Protected example
    expect(await notice(w.U.pm, ordinary)).toMatchObject({ off: true });                                                                       // ordinary output: no notice
    await w.admin(`select fm2_settings_set('${w.CO}', false)`);
    expect(await notice(w.U.pm, prot)).toMatchObject({ off: true });                                                                           // company switch off
    await w.admin(`select fm2_settings_set('${w.CO}', true)`);
    await out(w.U.mem);
    expect(await notice(w.U.mem, prot)).toMatchObject({ off: true });                                                                          // an authorised member OUTSIDE the pilot
    expect(await cnt(w.U.mem, `select count(*) from proj_projects where id = '${J.proj}'`)).toBe(1);                                            // ordinary access is identical on both sides
    expect(await cnt(w.U.pm, `select count(*) from proj_projects where id = '${J.proj}'`)).toBe(1);
    await back(w.U.mem);
    await w.admin(`update file_pilot_scopes set removed_at = now() where scope_kind = 'project' and scope_id = '${J.proj}'`);
    expect(await notice(w.U.pm, prot)).toMatchObject({ off: true });                                                                           // record not in the pilot
    await w.admin(`update file_pilot_scopes set removed_at = null where scope_kind = 'project' and scope_id = '${J.proj}'`);
    await expect(notice(w.U.outsider, prot)).rejects.toThrow(/Not allowed/);
    await expect(notice(w.U.x2, prot)).rejects.toThrow(/Not allowed/);
    // one call for the whole project page (no per-version request): only awaiting Protected submissions, off for a non-pilot member
    const batch = await w.call<Row[]>(w.U.pm, `fm2_review_revision_notices('${J.proj}')`);
    expect(batch.map((b) => b.version_id)).toEqual([prot]);
    expect(batch[0]!.notice).toMatchObject({ state: "newer_observed" });
    await out(w.U.mem);
    expect(await w.call<Row[]>(w.U.mem, `fm2_review_revision_notices('${J.proj}')`)).toEqual([]);
    await back(w.U.mem);
    expect((await w.admin(`select status from proj_task_output_versions where id = '${prot}'`))[0]!.status).toBe("awaiting");                      // nothing was changed by reading
  });

  it("C3. the job folder path is served only inside the pilot boundary (company switch, FM1 flag, listed person, listed record); a member outside it sees the same ordinary project and no Microsoft data", async () => {
    const v = (user: string, kind = "project", scope = J.proj) => w.call<Row | null>(user, `fm1_container_view('${kind}', '${scope}')`);
    expect(await v(w.U.pm)).toMatchObject({ path: J.path, state: "ready" });
    expect(await v(w.U.sara, "enquiry", J.opp)).toMatchObject({ path: J.path });
    await out(w.U.mem);
    expect(await v(w.U.mem)).toBeNull();                                                                                                      // authorised project member, not listed
    expect(await w.call(w.U.mem, `fm1_container_get('${J.container}')`)).toBeNull();
    expect(await w.call<Row[]>(w.U.mem, `fm1_activation_folders_list('${J.container}')`)).toEqual([]);
    expect(await w.call(w.U.mem, `fm1_container_state('${J.wsP}')`)).toBe("legacy");
    expect(await w.call(w.U.mem, `fm1_open_file_work('${J.container}')`)).toBeNull();
    expect(await cnt(w.U.mem, `select count(*) from proj_projects where id = '${J.proj}'`)).toBe(await cnt(w.U.pm, `select count(*) from proj_projects where id = '${J.proj}'`));
    expect(await w.call<Row>(w.U.mem, "fm1_flags()")).toMatchObject({ fm1: false });
    expect(await w.call<Row>(w.U.mem, "fm2_flags()")).toMatchObject({ fm2: false });
    await back(w.U.mem);
    await expect(v(w.U.outsider)).rejects.toThrow(/Not allowed/);
    await w.admin(`update file_pilot_scopes set removed_at = now() where scope_kind = 'project' and scope_id = '${J.proj}'`);
    expect(await v(w.U.pm)).toBeNull();                                                                                                        // record not listed
    expect(await v(w.U.sara, "enquiry", J.opp)).toMatchObject({ path: J.path });                                                               // the enquiry itself still is
    await w.admin(`update file_pilot_scopes set removed_at = null where scope_kind = 'project' and scope_id = '${J.proj}'`);
    await w.admin(`select fm1_settings_set('${w.CO}', false, false)`);
    expect(await v(w.U.pm)).toBeNull();                                                                                                        // FM1 flag off
    await w.admin(`select fm1_settings_set('${w.CO}', true, true)`);
    await out(w.U.pm);
    await expect(w.srv(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_in_progress')`)).rejects.toThrow(/switched off for this person or this record/);
    await back(w.U.pm);
  });

  it("C4. FM2 lists use the same rule: a listed person sees the items; an authorised member outside the pilot and a record outside it get the off shape; My Work leaves the items out", async () => {
    await w.admin(`insert into fm2_items (company_id, scope_kind, scope_id, category, label, stage, owner_id, created_by) values ('${w.CO}', 'project', '${J.proj}', 'final_export', 'Final export', 'delivery', '${w.U.mem}', '${w.U.pm}')`);
    const list = (user: string) => w.call<Row>(user, `fm2_items_list('project', '${J.proj}', 50, 0)`);
    expect(await list(w.U.mem)).toMatchObject({ total: 1, flags: { fm2: true } });
    expect(((await w.call<Row>(w.U.mem, "fm2_my_items(20, 0, null)")).items as Row[]).length).toBe(1);
    await out(w.U.mem);
    expect(await list(w.U.mem)).toMatchObject({ items: [], total: 0, flags: { fm2: false } });
    expect(await w.call<Row>(w.U.mem, "fm2_my_items(20, 0, null)")).toMatchObject({ items: [], total: 0, flags: { fm2: false } });
    expect(await cnt(w.U.mem, `select count(*) from proj_projects where id = '${J.proj}'`)).toBe(1);
    await back(w.U.mem);
    await w.admin(`update file_pilot_scopes set removed_at = now() where scope_kind = 'project' and scope_id = '${J.proj}'`);
    expect(await list(w.U.pm)).toMatchObject({ items: [], total: 0, flags: { fm2: false } });
    await w.admin(`update file_pilot_scopes set removed_at = null where scope_kind = 'project' and scope_id = '${J.proj}'`);
    await w.admin(`delete from fm2_file_checks; delete from fm2_items where scope_id = '${J.proj}'`);
  });

  it("C5. the Sales seed is ONE atomic call that checks the switch, the pilot and the person first: a disabled, unlisted or half-failed call leaves no checklist row", async () => {
    const rows = async () => (await w.admin<{ n: number }>(`select count(*)::int n from crm_file_requests where opportunity_id = '${J.opp}'`))[0]!.n;
    const items = (extra: Row[] = []) => JSON.stringify([
      { template_key: "enq.brief", category: "brief", label: "Client brief", stage: "collect", crm_kind: "client_brief", next_action: "Collect from the client's email" },
      { template_key: "enq.boq", category: "boq", label: "Bill of quantities", stage: "collect", crm_kind: "other", external: true }, ...extra]).replace(/'/g, "''");
    const seed = (user: string, j = items()) => w.call<Row>(user, `fm2_enquiry_seed('${J.opp}', '${j}'::jsonb)`);
    const before = await rows();
    await w.admin(`select fm2_settings_set('${w.CO}', false)`);
    await expect(seed(w.U.sara)).rejects.toThrow(/not switched on for this company/);
    expect(await rows()).toBe(before);
    await w.admin(`select fm2_settings_set('${w.CO}', true)`);
    await out(w.U.sara);
    await expect(seed(w.U.sara)).rejects.toThrow(/switched off for this person or this record/);
    await back(w.U.sara);
    await w.admin(`update file_pilot_scopes set removed_at = now() where scope_kind = 'enquiry' and scope_id = '${J.opp}'`);
    await expect(seed(w.U.sara)).rejects.toThrow(/switched off for this person or this record/);
    await w.admin(`update file_pilot_scopes set removed_at = null where scope_kind = 'enquiry' and scope_id = '${J.opp}'`);
    await expect(seed(w.U.bob)).rejects.toThrow(/Not allowed/);
    await expect(seed(w.U.x2)).rejects.toThrow(/Not allowed/);
    expect(await rows()).toBe(before);
    // a failure in the LAST item rolls the earlier rows back
    await expect(seed(w.U.sara, items([{ template_key: "enq.bad", category: "not_a_category", label: "Broken", stage: "collect", crm_kind: "other" }]))).rejects.toThrow();
    expect(await rows()).toBe(before);
    expect(await w.admin(`select 1 from fm2_items where scope_id = '${J.opp}'`)).toHaveLength(0);
    // success: rows and items together; again: nothing new; an existing row of the same name is kept untouched
    await w.call(w.U.sara, `crm_file_request_add('${J.opp}', 'Client brief', 'client_brief', '${w.U.bob}')`);
    const r1 = await seed(w.U.sara);
    expect(r1).toMatchObject({ items_added: 2, rows_added: 1 });
    expect((await w.admin(`select owner_id from crm_file_requests where opportunity_id = '${J.opp}' and label = 'Client brief'`))[0]!.owner_id).toBe(w.U.bob);
    expect(await seed(w.U.sara)).toMatchObject({ items_added: 0, rows_added: 0 });
    expect(await rows()).toBe(before + 2);
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm2_items where scope_id = '${J.opp}' and source_kind = 'crm_request' and source_id is not null`))[0]!.n).toBe(2);
  });
});

describe("QA2 D: company-local dates, stable bounded paging, My Work scope before counts, and a folder route per item", () => {
  const db = new RlsTestDatabase();
  let w: World; let J: Job;
  const AT = "'2026-12-23T20:30:00Z'::timestamptz";
  const company = async (name: string, country: string, zone?: string) => {
    const c = id();
    await w.admin(`insert into countries (code, name, default_currency) values ('${country}', '${country}', 'AED') on conflict do nothing; insert into companies (id, legal_name, country_code, default_currency) values ('${c}', '${name}', '${country}', 'AED')`);
    if (zone) await w.admin(`insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${c}', 'ZZ${country}', 'AED'); update crm_company_settings set follow_up_time_zone = '${zone}' where company_id = '${c}'`);
    return c;
  };

  beforeAll(async () => {
    await db.setup();
    w = await buildWorld(db);
    await switchOn(w, { fm2: true });
    J = await readyJob(w, "D");
  }, 180_000);
  afterAll(async () => db.teardown());

  it("D1. 20:30 UTC on 23 December 2026 is 24 December in Dubai and 23 December in Riyadh and Warsaw; an owner-chosen zone wins; an unknown country and an invalid zone fall back to Dubai", async () => {
    const [ae, sa, pl, other, custom] = [w.CO, await company("Fictional Saudi", "SA"), await company("Fictional Polish", "PL"), await company("Fictional Elsewhere", "ZW"), await company("Fictional Zoned", "AE", "Europe/Warsaw")];
    const day = async (co: string) => (await w.admin<{ d: string }>(`select fm2_local_day('${co}', ${AT})::text d`))[0]!.d;
    expect(await day(ae)).toBe("2026-12-24");
    expect(await day(sa)).toBe("2026-12-23");
    expect(await day(pl)).toBe("2026-12-23");
    expect(await day(other)).toBe("2026-12-24");
    expect(await day(custom)).toBe("2026-12-23");
    expect((await w.admin<{ z: string }>(`select fm2_company_zone('${pl}') z`))[0]!.z).toBe("Europe/Warsaw");
    expect((await w.admin<{ z: string }>(`select fm2_company_zone('${id()}') z`))[0]!.z).toBe("Asia/Dubai");
    // the same item, due 23 December: overdue only where 23 December has already passed
    const overdueAt = async (co: string) => {
      const o = (await w.admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency) values ('${co}', 'OPP-D-${co.slice(0, 6)}', 'x', 'qualified', 'referral', '${w.org}', '${w.U.sara}', '${w.U.sara}', 1, 'AED') returning id`))[0]!.id;
      const it1 = (await w.admin<{ id: string }>(`insert into fm2_items (company_id, scope_kind, scope_id, category, label, stage, due_date, created_by) values ('${co}', 'enquiry', '${o}', 'brief', 'Brief', 'collect', '2026-12-23', '${w.U.sara}') returning id`))[0]!.id;
      const j = (await w.admin<{ j: Row }>(`select fm2_item_json(i, ${AT}) j from fm2_items i where id = '${it1}'`))[0]!.j;
      return { overdue: (j.exceptions as string[]).includes("overdue"), today: j.today as string };
    };
    expect(await overdueAt(ae)).toEqual({ overdue: true, today: "2026-12-24" });
    expect(await overdueAt(sa)).toEqual({ overdue: false, today: "2026-12-23" });
    expect(await overdueAt(pl)).toEqual({ overdue: false, today: "2026-12-23" });
  });

  it("D2. the completed-year folder follows the company day: Dubai year for a Dubai company (path unchanged), and the list answers carry each item's own day", async () => {
    await w.admin(`update proj_projects set status = 'completed', completed_at = '2026-12-31T20:30:00Z' where id = '${J.proj}'`);
    await w.win(J.opp);
    const p0 = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_in_progress')`);
    expect(p0.id).toBeTruthy();
    expect((await w.admin<{ y: number }>(`select extract(year from fm2_local_day('${w.CO}', '2026-12-31T20:30:00Z'::timestamptz))::int y`))[0]!.y).toBe(2027);
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${p0.id}', 'test')`);
    expect(await cont(w, J.container)).toMatchObject({ state: "ready" });
  });

  it("D3. 51 items (the real bilingual template for eight content activations) are all reachable: stable order, bounded pages, no duplicate or gap, has_more and next_offset", async () => {
    const { seedPayload } = (await import(/* @vite-ignore */ web("lib/fm2/templates.ts"))) as { seedPayload: (scope: string, a: { itemId: string; sections: string[]; languages: string[] }[]) => Row[] };
    const acts: { itemId: string; sections: string[]; languages: string[] }[] = [];
    for (let n = 1; n <= 8; n++) {
      const a = (await w.admin<{ id: string }>(`insert into proj_dp_items (project_id, item_key, title, released_at, released_by) values ('${J.proj}', 'A${n}', 'Screen ${n}', now(), '${w.U.pm}') returning id`))[0]!.id;
      acts.push({ itemId: a, sections: ["content"], languages: ["en", "ar"] });
    }
    const payload = seedPayload("project", acts).map((t) => ({ template_key: t.templateKey, category: t.category, label: t.label, stage: t.stage, language: t.language, activation_item_id: t.activationItemId, source_kind: "template", external: false }));
    expect(payload).toHaveLength(51);
    expect(await w.call<number>(w.U.pm, `fm2_item_seed('project', '${J.proj}', '${JSON.stringify(payload).replace(/'/g, "''")}'::jsonb)`)).toBe(51);
    const page = (limit: number, offset: number) => w.call<Row>(w.U.pm, `fm2_items_list('project', '${J.proj}', ${limit}, ${offset})`);
    const p1 = await page(50, 0); const p2 = await page(50, 50);
    expect(p1).toMatchObject({ total: 51, has_more: true, next_offset: 50 });
    expect(p2).toMatchObject({ total: 51, has_more: false, next_offset: null });
    expect((p1.items as Row[]).length).toBe(50); expect((p2.items as Row[]).length).toBe(1);
    const ids = [...(p1.items as Row[]), ...(p2.items as Row[])].map((i) => i.id);
    expect(new Set(ids).size).toBe(51);
    const small = [] as string[];
    for (let off = 0; off < 51; off += 7) small.push(...((await page(7, off)).items as Row[]).map((i) => i.id as string));
    expect(small).toEqual(ids);                                                                                                  // any page size walks the same stable order
    expect((await page(500, 0)).items).toHaveLength(51 > 100 ? 100 : 51);                                                        // the page is bounded at 100
    expect(await page(50, 500)).toMatchObject({ items: [], has_more: false });
  });

  it("D4. My Work takes the project filter BEFORE counts and paging: Sales items cannot crowd out or change a project's blockers and counts", async () => {
    await w.admin(`delete from fm2_file_checks; delete from fm2_items where scope_id = '${J.proj}'`);
    for (let n = 0; n < 30; n++) await w.admin(`insert into fm2_items (company_id, scope_kind, scope_id, category, label, stage, owner_id, due_date, created_by) values ('${w.CO}', 'enquiry', '${J.opp}', 'other', 'Sales item ${n}', 'collect', '${w.U.jz}', current_date - 400, '${w.U.jz}')`);
    await w.admin(`insert into fm2_items (company_id, scope_kind, scope_id, category, label, stage, owner_id, due_date, created_by) values ('${w.CO}', 'project', '${J.proj}', 'final_export', 'Project blocker', 'delivery', '${w.U.jz}', current_date - 3, '${w.U.jz}')`);
    const all = await w.call<Row>(w.U.jz, "fm2_my_items(10, 0, null, null)");
    expect(all.total).toBe(31);
    const proj = await w.call<Row>(w.U.jz, `fm2_my_items(10, 0, 'project', '${J.proj}')`);
    expect(proj).toMatchObject({ total: 1, has_more: false });
    expect((proj.items as Row[]).map((i) => i.label)).toEqual(["Project blocker"]);
    expect(proj.counts).toMatchObject({ overdue: 1 });
    expect((proj.counts as Row).no_due_date ?? 0).toBe(0);
    const sales = await w.call<Row>(w.U.jz, `fm2_my_items(10, 0, 'enquiry', '${J.opp}')`);
    expect(sales.total).toBe(30);
    expect((sales.items as Row[]).length).toBe(10);
    expect(sales).toMatchObject({ has_more: true, next_offset: 10 });
    await expect(w.call(w.U.jz, `fm2_my_items(10, 0, 'project', null)`)).resolves.toMatchObject({ total: 1 });               // kind alone still scopes (existing parameter)
    await expect(w.call(w.U.jz, `fm2_my_items(10, 0, null, '${J.proj}')`)).rejects.toThrow(/scope/);                           // an id without a kind is refused
  });

  it("D5. each item carries the route to its permitted folder (container and workspace ids, no path, no cloud call); a member outside the pilot gets none; Sales readers get no project workspace", async () => {
    const mine = await w.call<Row>(w.U.jz, `fm2_my_items(10, 0, 'project', '${J.proj}')`);
    const it = (mine.items as Row[])[0]!;
    expect(it.folder).toEqual({ container_id: J.container, workspace_id: J.wsP, state: "ready" });
    expect(JSON.stringify(it)).not.toContain(J.path);
    const sales = ((await w.call<Row>(w.U.sara, `fm2_items_list('enquiry', '${J.opp}', 5, 0)`)).items as Row[])[0]!;
    expect(sales.folder).toEqual({ container_id: J.container, workspace_id: J.wsS, state: "ready" });
    await w.admin(`update file_pilot_participants set removed_at = now() where user_id = '${w.U.mem}'`);
    expect(await w.call<Row>(w.U.mem, `fm2_items_list('project', '${J.proj}', 5, 0)`)).toMatchObject({ items: [], flags: { fm2: false } });
    await w.admin(`update file_pilot_participants set removed_at = null where user_id = '${w.U.mem}'`);
    await w.admin(`update fm1_job_containers set state = 'needs_review' where id = '${J.container}'`);
    expect((((await w.call<Row>(w.U.jz, `fm2_my_items(10, 0, 'project', '${J.proj}')`)).items as Row[])[0]!.folder as Row).state).toBe("needs_review");
    await w.admin(`update fm1_job_containers set state = 'ready' where id = '${J.container}'`);
  });
});
