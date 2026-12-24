import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { buildWorld, id, D, S, T, type Row, type World } from "../src/fmFixtures";

// FM2 (migration 20270126000400, row 92): accountability overlay. Fictional data; observed as the signed-in person; the trusted server is the admin connection.
const STALE = /changed by someone else/;

describe("FM2: every required file has an owner and an outcome (database rules)", () => {
  const db = new RlsTestDatabase();
  let w: World; let E1 = "", EO = "", P1 = "", WSE = "", WSP = "", ITEM = "", INPUT = "";
  let rowReq: Record<string, string> = {};
  const seed = (user: string, kind: string, scope: string, items: Row[]) => w.call<number>(user, `fm2_item_seed('${kind}', '${scope}', '${JSON.stringify(items).replace(/'/g, "''")}'::jsonb)`);
  const list = (user: string, kind: string, scope: string, limit = 50, offset = 0) => w.call<Row>(user, `fm2_items_list('${kind}', '${scope}', ${limit}, ${offset})`);
  const one = async (user: string, kind: string, scope: string, label: string) => ((await list(user, kind, scope, 100)).items as Row[]).find((i) => i.label === label)!;
  const rev = async (item: string) => Number((await w.admin<{ revision: string }>(`select revision from fm2_items where id = '${item}'`))[0]!.revision);
  const dbItem = async (label: string) => (await w.admin(`select * from fm2_items where label = '${label}'`))[0]!;
  const addReq = (label: string, kind = "other", owner: string | null = null) => w.call<string>(w.U.sara, `crm_file_request_add('${E1}', '${label}', '${kind}', ${owner ? `'${owner}'` : "null"})`);
  const day = async (offset: number) => (await w.admin<{ d: string }>(`select (crm_today_dubai() + ${offset})::text d`))[0]!.d;
  const audit = async (item: string, event: string) => (await w.admin<{ n: number }>(`select count(*)::int n from fm2_audit where item_id = '${item}' and event = '${event}'`))[0]!.n;

  beforeAll(async () => {
    await db.setup();
    w = await buildWorld(db);
    E1 = await w.opp("OPP-F2-0001"); P1 = await w.proj("UAE-P-2027-0801", E1);
    EO = await w.oppIn(w.CO2, "OPP-F2-0002", w.U.x2);
  }, 180_000);
  afterAll(async () => db.teardown());

  it("A1. OFF by default: flags false, the list answers the off shape (not an error, not data), seeding refuses with a plain sentence, no row appears", async () => {
    expect(await w.call<Row>(w.U.sara, "fm2_flags()")).toEqual({ fm2: false });
    expect(await list(w.U.sara, "enquiry", E1)).toMatchObject({ items: [], total: 0, flags: { fm2: false } });
    await expect(seed(w.U.sara, "enquiry", E1, [])).rejects.toThrow(/not switched on for this company/);
    expect(await w.admin(`select 1 from fm2_items`)).toHaveLength(0);
    await w.admin(`select fm2_settings_set('${w.CO}', true); select fm2_settings_set('${w.CO2}', true)`);
    expect(await w.call<Row>(w.U.sara, "fm2_flags()")).toEqual({ fm2: true });
    expect(await w.call<Row>(w.U.outsider, "fm2_flags()")).toEqual({ fm2: false });
  });

  it("B1. seeding the enquiry checklist: rows are backed by the existing checklist rows; a second seed inserts nothing; a changed template adds only what is new and never touches evidence or edits", async () => {
    const r1 = await addReq("Client brief", "client_brief"), r2 = await addReq("Stand design", "other"), r3 = await addReq("Photos from WhatsApp", "site_photos");
    rowReq = { brief: r1, design: r2, photos: r3 };
    const tpl = (extra: Row[] = []) => [
      { template_key: "enq.brief", category: "brief", label: "Client brief", stage: "collect", source_kind: "crm_request", source_id: r1 },
      { template_key: "enq.design", category: "stand_design", label: "Stand design", stage: "design", source_kind: "crm_request", source_id: r2 },
      { template_key: "enq.photos", category: "reference_image", label: "Photos from WhatsApp", stage: "collect", source_kind: "crm_request", source_id: r3, external: true, next_action: "Collect from the client's WhatsApp" }, ...extra];
    await expect(seed(w.U.bob, "enquiry", E1, tpl())).rejects.toThrow(/Not allowed/);        // a Sales member who is not the owner
    await expect(seed(w.U.x2, "enquiry", E1, tpl())).rejects.toThrow(/Not allowed/);         // another company
    await expect(seed(w.U.sara, "enquiry", E1, [{ ...tpl()[0], source_id: id() }])).rejects.toThrow(/not on this enquiry/);
    await expect(seed(w.U.sara, "enquiry", E1, [{ ...tpl()[0], owner_id: w.U.outsider }])).rejects.toThrow(/cannot be responsible/);
    expect(await seed(w.U.sara, "enquiry", E1, tpl())).toBe(3);
    expect(await seed(w.U.sara, "enquiry", E1, tpl())).toBe(0);
    await w.call(w.U.sara, `fm2_item_assign('${(await dbItem("Stand design")).id}', null, '${await day(5)}', null, 'Draft the renders', 1)`);
    expect(await seed(w.U.sara, "enquiry", E1, tpl([{ template_key: "enq.boq", category: "boq", label: "BOQ", stage: "design", source_kind: "template" }]))).toBe(1);   // template changed: one addition
    expect(await seed(w.U.sara, "enquiry", E1, tpl().slice(0, 1))).toBe(0);                  // a template that dropped rows deletes nothing
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm2_items where scope_id = '${E1}'`))[0]!.n).toBe(4);
    expect(await one(w.U.sara, "enquiry", E1, "Stand design")).toMatchObject({ due: await day(5), next_action: "Draft the renders" });   // the manual adjustment survived
    expect(await audit((await dbItem("Client brief")).id, "created")).toBe(1);
  });

  it("B2. derived values: owner from the checklist row, no due date surfaced to management (never invented), awaiting_client for an external item, observed health null with no file", async () => {
    const brief = await one(w.U.sara, "enquiry", E1, "Client brief");
    expect(brief).toMatchObject({ owner_id: w.U.sara, due: null, status: "awaiting_client", health: null, stage: "collect" });
    expect(brief.exceptions).toEqual(["no_due_date"]);
    expect(brief.allowed).toEqual(expect.arrayContaining(["attach", "assign", "set_due", "request_exception", "mark_outcome"].filter((x) => x !== "mark_outcome")));
    expect(await one(w.U.sara, "enquiry", E1, "Photos from WhatsApp")).toMatchObject({ status: "awaiting_client", external: true, next_action: "Collect from the client's WhatsApp" });
    const boq = await one(w.U.sara, "enquiry", E1, "BOQ");
    expect(boq).toMatchObject({ owner_id: null, status: "pending" });
    expect(boq.exceptions).toEqual(expect.arrayContaining(["no_owner", "no_due_date"]));
    expect(JSON.stringify(brief)).not.toMatch(/value_at_close|client_org|quotation/);          // no commercial field leaves through the overlay
  });

  it("B3. overdue uses the company-local (Dubai) date: yesterday is overdue, today and tomorrow are not; the answer carries the date it used", async () => {
    const l = await list(w.U.sara, "enquiry", E1);
    expect(l.today).toBe(await w.today());
    expect(l.today).toBe((await w.admin<{ d: string }>(`select (now() at time zone 'Asia/Dubai')::date::text d`))[0]!.d);
    const id1 = (await dbItem("Client brief")).id as string;
    for (const [off, over] of [[-1, true], [0, false], [1, false]] as const) {
      await w.call(w.U.sara, `fm2_item_assign('${id1}', null, '${await day(off)}', null, null, ${await rev(id1)})`);
      const it = await one(w.U.sara, "enquiry", E1, "Client brief");
      expect(it.due, String(off)).toBe(await day(off));
      expect((it.exceptions as string[]).includes("overdue"), String(off)).toBe(over);
    }
    expect((await one(w.U.sara, "enquiry", E1, "Client brief")).exceptions).toEqual([]);
  });

  it("C1. assignment: only the manager; the person must be active with access; reassignment delegates to the checklist's own owner and is audited; stale revisions and repeated calls are safe", async () => {
    const a = (await dbItem("BOQ")).id as string;
    await expect(w.call(w.U.bob, `fm2_item_assign('${a}', '${w.U.bob}', null, null, null, 1)`)).rejects.toThrow(/Only the owner of the enquiry/);
    await expect(w.call(w.U.sara, `fm2_item_assign('${a}', '${w.U.outsider}', null, null, null, 1)`)).rejects.toThrow(/cannot be responsible/);
    await expect(w.call(w.U.sara, `fm2_item_assign('${a}', '${w.U.bob}', null, 'nonsense', null, 1)`)).rejects.toThrow(/Unknown stage/);
    await expect(w.call(w.U.sara, `fm2_item_assign('${a}', '${w.U.bob}', null, null, null, 99)`)).rejects.toThrow(STALE);
    const r1 = Number(await w.call<string>(w.U.sara, `fm2_item_assign('${a}', '${w.U.bob}', '${await day(3)}', 'review', 'Price the BOQ', 1)`));
    expect(r1).toBe(2);
    expect(Number(await w.call<string>(w.U.sara, `fm2_item_assign('${a}', '${w.U.bob}', '${await day(3)}', 'review', 'Price the BOQ', 2)`))).toBe(2);   // the same call again changes nothing
    expect(await audit(a, "assigned")).toBe(1); expect(await audit(a, "due_changed")).toBe(1); expect(await audit(a, "stage_changed")).toBe(1); expect(await audit(a, "next_action_changed")).toBe(1);
    // a checklist-backed item changes its owner through crm_file_request_set_owner (single source of truth)
    const brief = (await dbItem("Client brief")).id as string;
    await w.call(w.U.sara, `fm2_item_assign('${brief}', '${w.U.bob}', null, null, null, ${await rev(brief)})`);
    expect((await w.admin(`select owner_id from crm_file_requests where id = '${rowReq.brief}'`))[0]!.owner_id).toBe(w.U.bob);
    expect(await audit(brief, "reassigned")).toBe(1);
    expect((await one(w.U.bob, "enquiry", E1, "Client brief")).owner_id).toBe(w.U.bob);
  });

  it("C2. a deactivated owner: the item shows owner_unavailable and routes to management at once; the owner can no longer act; replacement is audited with the routing event", async () => {
    const brief = (await dbItem("Client brief")).id as string;
    await w.admin(`update profiles set is_active = false where id = '${w.U.bob}'`);
    const it = await one(w.U.sara, "enquiry", E1, "Client brief");
    expect(it.exceptions).toContain("owner_unavailable");
    const mine = await w.call<Row>(w.U.sara, `fm2_my_items(20, 0, 'enquiry')`);
    expect((mine.items as Row[]).map((x) => x.label)).toEqual(expect.arrayContaining(["Client brief"]));          // routed to the authorised manager
    await expect(w.call(w.U.bob, `fm2_items_list('enquiry', '${E1}', 10, 0)`)).rejects.toThrow(/Not allowed/);       // an inactive profile has no Sales access at all
    await w.admin(`update profiles set is_active = true where id = '${w.U.bob}'`);
    await w.admin(`update crm_company_grants set revoked_at = now() where user_id = '${w.U.bob}'`);               // access lost, profile still active
    expect((await one(w.U.sara, "enquiry", E1, "Client brief")).exceptions).toContain("owner_unavailable");
    await expect(w.call(w.U.bob, `fm2_item_attach_file('${brief}', '${id()}', ${await rev(brief)})`)).rejects.toThrow(/Not allowed/);
    await w.call(w.U.sara, `fm2_item_assign('${brief}', '${w.U.sara}', null, null, null, ${await rev(brief)})`);
    expect(await audit(brief, "owner_unavailable_routed")).toBe(1);
    expect((await one(w.U.sara, "enquiry", E1, "Client brief")).exceptions).not.toContain("owner_unavailable");
    await w.admin(`update crm_company_grants set revoked_at = null where user_id = '${w.U.bob}'`);
  });

  it("D1. exceptions: no self-bypass. The responsible person cannot waive an item or decide their own request; a manager other than the requester and owner decides; the same decision again is the same answer", async () => {
    const a = (await dbItem("Photos from WhatsApp")).id as string;
    const R = async () => await rev(a);
    await expect(w.call(w.U.sara, `fm2_item_set_status('${a}', 'not_applicable', 'we do not need it', ${await R()})`)).rejects.toThrow(/cannot waive it themselves/);   // sara owns the item
    await expect(w.call(w.U.bob, `fm2_exception_request('${a}', 'not_applicable', 'client has no photos', ${await R()})`)).rejects.toThrow(/Not allowed/);         // not owner, not manager
    await expect(w.call(w.U.sara, `fm2_exception_request('${a}', 'bogus', 'x', ${await R()})`)).rejects.toThrow(/not supported/);
    await expect(w.call(w.U.sara, `fm2_exception_request('${a}', 'not_applicable', 'x', ${await R()})`)).rejects.toThrow(/reason is required/);
    const r = await w.call<string>(w.U.sara, `fm2_exception_request('${a}', 'not_applicable', 'client has no photos', ${await R()})`);
    expect(await w.call<string>(w.U.sara, `fm2_exception_request('${a}', 'not_applicable', 'client has no photos', 1)`)).toBe(r);    // lost reply: same request, no stale error
    await expect(w.call(w.U.sara, `fm2_exception_request('${a}', 'missing_accepted', 'other', ${await R()})`)).rejects.toThrow(/already waiting/);
    expect((await one(w.U.sara, "enquiry", E1, "Photos from WhatsApp")).exceptions).toContain("exception_pending_review");
    await expect(w.call(w.U.sara, `fm2_exception_decide('${a}', true, 'ok')`)).rejects.toThrow(/cannot decide an exception you asked for/);
    await expect(w.call(w.U.bob, `fm2_exception_decide('${a}', true, 'ok')`)).rejects.toThrow(/Only the owner of the enquiry/);
    await expect(w.call(w.U.jz, `fm2_exception_decide('${a}', false, '')`)).rejects.toThrow(/reason is required to decline/);
    expect((await one(w.U.jz, "enquiry", E1, "Photos from WhatsApp")).allowed).toContain("decide_exception");
    expect((await one(w.U.sara, "enquiry", E1, "Photos from WhatsApp")).allowed).not.toContain("decide_exception");
    const d = await w.call<string>(w.U.jz, `fm2_exception_decide('${a}', true, 'agreed')`);
    expect(await w.call<string>(w.U.jz, `fm2_exception_decide('${a}', true, 'agreed')`)).toBe(d);
    await expect(w.call(w.U.jz, `fm2_exception_decide('${a}', false, 'changed my mind')`)).rejects.toThrow(/already been decided/);
    const it = await one(w.U.sara, "enquiry", E1, "Photos from WhatsApp");
    expect(it).toMatchObject({ status: "not_applicable", reason: "client has no photos" });
    expect(it.exceptions).toEqual([]);
    expect(await audit(a, "exception_requested")).toBe(1); expect(await audit(a, "exception_decided")).toBe(1); expect(await audit(a, "outcome_set")).toBe(1);
    // a manager who is not the owner may also set the outcome directly, with a reason, audited
    const b = (await dbItem("BOQ")).id as string;
    await expect(w.call(w.U.jz, `fm2_item_set_status('${b}', 'missing_confirmed', '', ${await rev(b)})`)).rejects.toThrow(/reason is required/);
    await w.call(w.U.jz, `fm2_item_set_status('${b}', 'missing_confirmed', 'client confirmed they will not send it', ${await rev(b)})`);
    expect(await one(w.U.jz, "enquiry", E1, "BOQ")).toMatchObject({ status: "missing" });
    await w.call(w.U.jz, `fm2_item_set_status('${b}', 'open', null, ${await rev(b)})`);
    expect((await one(w.U.jz, "enquiry", E1, "BOQ")).status).toBe("pending");
  });

  it("D2. when nobody else can decide the request stays pending review; nothing approves itself; a deadline extension needs a real new date and changes only the due date when approved", async () => {
    // QA2 (intended change): the other company is only inside the pilot boundary when it, its person and its record are listed
    await w.admin(`insert into file_integration_settings (company_id, microsoft_enabled, cloud_files_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${w.CO2}', true, true, 't2', 's2', 'd2', 'wr2', 'pr2') on conflict do nothing;
      insert into file_pilot_participants (company_id, user_id) values ('${w.CO2}', '${w.U.x2}') on conflict (company_id, user_id) do update set removed_at = null;
      insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('enquiry', '${EO}', '${w.CO2}') on conflict do nothing`);
    const oc = await w.call<string>(w.U.x2, `crm_file_request_add('${EO}', 'Drawing', 'technical_drawing', null)`);
    await w.call(w.U.x2, `fm2_item_seed('enquiry', '${EO}', '${JSON.stringify([{ template_key: "t", category: "technical_file", label: "Drawing", stage: "collect", source_kind: "crm_request", source_id: oc }])}'::jsonb)`);
    const it = (await w.admin(`select id from fm2_items where scope_id = '${EO}'`))[0]!.id as string;
    await w.call(w.U.x2, `fm2_exception_request('${it}', 'missing_accepted', 'client lost it', 1)`);
    await expect(w.call(w.U.x2, `fm2_exception_decide('${it}', true, 'ok')`)).rejects.toThrow(/cannot decide an exception you asked for/);
    const v = await one(w.U.x2, "enquiry", EO, "Drawing");
    expect(v).toMatchObject({ status: "awaiting_client", exc_state: "requested", can_decide: false });
    expect(v.exceptions).toContain("exception_pending_review");
    await expect(w.call(w.U.jz, `fm2_exception_decide('${it}', true, 'x')`)).rejects.toThrow(/Not allowed/);        // another company's founder
    // extension on E1
    const a = (await dbItem("Stand design")).id as string;
    await expect(w.call(w.U.sara, `fm2_exception_request('${a}', 'deadline_extended', 'more time', ${await rev(a)}, null)`)).rejects.toThrow(/new due date/);
    await expect(w.call(w.U.sara, `fm2_exception_request('${a}', 'deadline_extended', 'more time', ${await rev(a)}, '${await day(-2)}')`)).rejects.toThrow(/new due date/);
    await w.call(w.U.sara, `fm2_exception_request('${a}', 'deadline_extended', 'more time', ${await rev(a)}, '${await day(20)}')`);
    expect((await one(w.U.sara, "enquiry", E1, "Stand design")).due).toBe(await day(5));       // not changed until decided
    await w.call(w.U.jz, `fm2_exception_decide('${a}', true, 'fine')`);
    expect((await one(w.U.sara, "enquiry", E1, "Stand design")).due).toBe(await day(20));
    expect(await audit(a, "due_changed")).toBe(2);
  });

  it("E1. attach (Sales): the checklist row becomes received through its own rule; the item shows received with health 'not_cloud'; replacing is audited as a replacement; a stale screen is refused", async () => {
    const brief = (await dbItem("Client brief")).id as string;
    const f1 = (await w.admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${E1}', '${w.CO}', 'file', 'brief', 'brief.pdf', '${w.CO}/${E1}/${id()}-brief.pdf', 'application/pdf', 2048, 'brief', '${w.U.sara}') returning id`))[0]!.id;
    await expect(w.call(w.U.sara, `fm2_item_attach_file('${brief}', '${f1}', 999)`)).rejects.toThrow(STALE);
    const r = await w.call<string>(w.U.sara, `fm2_item_attach_file('${brief}', '${f1}', ${await rev(brief)})`);
    expect(await w.call<string>(w.U.sara, `fm2_item_attach_file('${brief}', '${f1}', 1)`)).toBe(r);   // again: no change
    expect(await one(w.U.sara, "enquiry", E1, "Client brief")).toMatchObject({ status: "received", health: "not_cloud", file_id: f1 });
    expect(await audit(brief, "file_attached")).toBe(1);
    const f2 = (await w.admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${E1}', '${w.CO}', 'file', 'brief v2', 'brief2.pdf', '${w.CO}/${E1}/${id()}-brief2.pdf', 'application/pdf', 2048, 'brief', '${w.U.sara}') returning id`))[0]!.id;
    await w.call(w.U.sara, `fm2_item_attach_file('${brief}', '${f2}', ${await rev(brief)})`);
    expect(await audit(brief, "file_replaced")).toBe(1);
    await expect(w.call(w.U.sara, `fm2_item_attach_file('${(await dbItem("Photos from WhatsApp")).id}', '${f2}', 1)`)).rejects.toThrow(/marked not applicable/);
    await expect(w.call(w.U.x2, `fm2_item_attach_file('${brief}', '${f2}', 1)`)).rejects.toThrow(/Not allowed/);
  });

  describe("project scope", () => {
    let TASK = "";
    it("P1. tracker inputs seed as items: owner and deadline from the input, awaiting_client for a client input, milestone dates only when valid (a cancelled milestone is surfaced, never replaced by a made-up date)", async () => {
      ITEM = ((await w.call<Row>(w.U.pm, `proj_dp_save_item('${P1}', null, '{"title":"Screen 1","needed_by":"2027-06-01"}'::jsonb)`))).id;
      INPUT = ((await w.call<Row>(w.U.pm, `proj_dp_save_input('${P1}', null, '{"title":"Final artwork","responsible_kind":"client","deadline":"2020-01-01"}'::jsonb, null, null)`))).id;
      const ms = (await w.admin<{ id: string }>(`insert into proj_milestones (project_id, title, due_date) values ('${P1}', 'Show open', '${await day(30)}') returning id`))[0]!.id;
      const ms2 = (await w.admin<{ id: string }>(`insert into proj_milestones (project_id, title, due_date, status) values ('${P1}', 'Dropped', '${await day(30)}', 'cancelled') returning id`))[0]!.id;
      const items = [
        { template_key: "trk.input", category: "brand_asset", label: "Final artwork", stage: "collect", source_kind: "trk_input", source_id: INPUT },
        { template_key: "prj.export", category: "final_export", label: "Final video export", stage: "delivery", activation_item_id: ITEM, language: "en", due_milestone_id: ms, due_offset_days: -2, owner_id: w.U.eng },
        { template_key: "prj.export.ar", category: "final_export", label: "Final video export", stage: "delivery", activation_item_id: ITEM, language: "ar", due_milestone_id: ms2, owner_id: w.U.eng },
        { template_key: "prj.photos", category: "install_evidence", label: "Install photos", stage: "completion" }];
      await expect(seed(w.U.eng, "project", P1, items)).rejects.toThrow(/Not allowed/);            // a member who does not manage
      await expect(seed(w.U.pm, "project", P1, [{ ...items[0], source_id: id() }])).rejects.toThrow(/not on this project/);
      await expect(seed(w.U.pm, "project", P1, [{ ...items[1], owner_id: w.U.outsider }])).rejects.toThrow(/cannot be responsible/);
      await expect(seed(w.U.pm, "project", P1, [{ ...items[1], activation_item_id: id() }])).rejects.toThrow(/not on this project/);
      expect(await seed(w.U.pm, "project", P1, items)).toBe(4);
      const l = (await list(w.U.pm, "project", P1)).items as Row[];
      const art = l.find((i) => i.label === "Final artwork")!;
      expect(art).toMatchObject({ status: "awaiting_client", due: "2020-01-01", due_source: "source", owner_id: null });
      expect(art.exceptions).toEqual(expect.arrayContaining(["overdue", "no_owner"]));
      const en = l.find((i) => i.label === "Final video export" && i.language === "en")!;
      expect(en).toMatchObject({ due: await day(28), due_source: "milestone", owner_id: w.U.eng });
      const ar = l.find((i) => i.label === "Final video export" && i.language === "ar")!;
      expect(ar.due).toBeNull(); expect(ar.exceptions).toContain("due_unavailable");
      expect(l.find((i) => i.label === "Install photos")!.exceptions).toEqual(expect.arrayContaining(["no_owner", "no_due_date"]));
      expect(JSON.stringify(l)).not.toMatch(/value|quotation|client_org|crm_/);                    // no commercial field in a project view
    });

    it("P2. a project member without management sees the project items; an outsider and another company see nothing; the PM assigns an owner (must be an active member); a removed member is unavailable at once", async () => {
      expect(((await list(w.U.eng, "project", P1)).items as Row[]).length).toBe(4);
      await expect(list(w.U.outsider, "project", P1)).rejects.toThrow(/Not allowed/);
      await expect(list(w.U.x2, "project", P1)).rejects.toThrow(/Not allowed/);
      const photos = (await dbItem("Install photos")).id as string;
      await expect(w.call(w.U.pm, `fm2_item_assign('${photos}', '${w.U.gone}', null, null, null, 1)`)).rejects.toThrow(/cannot be responsible/);   // has a Projects grant but is not a member
      await expect(w.call(w.U.eng, `fm2_item_assign('${photos}', '${w.U.eng}', null, null, null, 1)`)).rejects.toThrow(/Only the owner of the enquiry, a founder or the project manager/);
      await w.call(w.U.pm, `fm2_item_assign('${photos}', '${w.U.mem}', '${await day(10)}', null, 'Send photos after install', 1)`);
      expect(await one(w.U.pm, "project", P1, "Install photos")).toMatchObject({ owner_id: w.U.mem, due: await day(10), next_action: "Send photos after install" });
      await w.admin(`update proj_project_members set removed_at = now() where project_id = '${P1}' and user_id = '${w.U.mem}'`);
      await expect(list(w.U.mem, "project", P1)).rejects.toThrow(/Not allowed/);                      // denied immediately on loss of access
      expect((await one(w.U.pm, "project", P1, "Install photos")).exceptions).toContain("owner_unavailable");
      const pm = await w.call<Row>(w.U.pm, `fm2_my_items(20, 0, 'project')`);
      expect((pm.items as Row[]).map((i) => i.label)).toContain("Install photos");                      // routed to the PM
      await expect(w.call(w.U.mem, `fm2_item_attach_file('${photos}', '${id()}', 2)`)).rejects.toThrow(/Not allowed/);
      await w.admin(`update proj_project_members set removed_at = null where project_id = '${P1}' and user_id = '${w.U.mem}'`);
    });

    it("P3. project attach: an eligible owner attaches a usable file of THIS project; another project's file, a restricted file and a removed file are refused; replaced files are audited", async () => {
      const exp = (await dbItem("Final video export")).id as string;
      const items = await w.admin<{ id: string; language: string }>(`select id, language from fm2_items where label = 'Final video export' order by language`);
      const en = items.find((i) => i.language === "en")!.id;
      const file = async (project: string, restricted = false) => (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, restricted, uploaded_by) values ('${project}', 'link', 'Export link', 'https://example.test/x', ${restricted}, '${w.U.pm}') returning id`))[0]!.id;
      const other = await w.proj("UAE-P-2027-0802", null);
      const f1 = await file(P1), fOther = await file(other), fRes = await file(P1, true);
      await expect(w.call(w.U.eng, `fm2_item_attach_file('${en}', '${fOther}', ${await rev(en)})`)).rejects.toThrow(/cannot be used here/);
      await expect(w.call(w.U.eng, `fm2_item_attach_file('${en}', '${fRes}', ${await rev(en)})`)).rejects.toThrow(/cannot be used here/);
      await expect(w.call(w.U.mkt, `fm2_item_attach_file('${en}', '${f1}', ${await rev(en)})`)).rejects.toThrow(/Not allowed/);     // not the owner, not the manager
      await w.call(w.U.eng, `fm2_item_attach_file('${en}', '${f1}', ${await rev(en)})`);
      expect((await one(w.U.pm, "project", P1, "Final video export")).label).toBe("Final video export");
      const got = ((await list(w.U.pm, "project", P1)).items as Row[]).find((i) => i.id === en)!;
      expect(got).toMatchObject({ status: "received", health: "not_cloud", file_id: f1 });
      await w.admin(`update proj_files set deleted_at = now() where id = '${f1}'`);
      expect(((await list(w.U.pm, "project", P1)).items as Row[]).find((i) => i.id === en)!.status).toBe("pending");   // a removed file does not count as received
      const f2 = await file(P1);
      await w.call(w.U.eng, `fm2_item_attach_file('${en}', '${f2}', ${await rev(en)})`);
      expect(await audit(en, "file_attached")).toBe(1); expect(await audit(en, "file_replaced")).toBe(1);
      expect(exp).toBeTruthy();
    });

    it("P4. observed health stays separate from status for Microsoft files: changed and missing are flagged on a received item; unknown is never shown as changed or missing", async () => {
      await w.admin(`update file_integration_settings set cloud_files_enabled = true where company_id = '${w.CO}'`);
      const canon = async (k: string, s: string) => (await w.admin<{ p: string }>(`select file_canonical_path('${k}', '${s}') as p`))[0]!.p;
      const bindL = async (u: string, k: string, s: string, root: string) => w.srv<string>(`file_workspace_bind('${u}', '${k}', '${s}', '${T}', '${S}', '${D}', '${root}', '${await canon(k, s)}')`);
      WSE = await bindL(w.U.sara, "enquiry", E1, "legacy-enq-root"); WSP = await bindL(w.U.pm, "project", P1, "legacy-proj-root");
      const cf = await w.srv<string>(`proj_cloud_file_record('${w.U.eng}', '${WSP}', 'cloud-item-1', 'r1', 'etag-r1', 'export.mp4', 1000, 'video/mp4', 'selected')`);
      await w.admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by) values ('${WSP}', 'cloud-item-1', 'working_file', 'export.mp4', 'r1', 'matched', '${w.U.eng}') on conflict (workspace_id, drive_item_id) do update set observed_version = 'r1', state = 'matched', observed_at = now()`);
      const items = await w.admin<{ id: string }>(`select id from fm2_items where label = 'Install photos'`);
      const it = items[0]!.id;
      await w.call(w.U.pm, `fm2_item_assign('${it}', '${w.U.eng}', null, null, null, ${await rev(it)})`);
      await w.call(w.U.eng, `fm2_item_attach_file('${it}', '${cf}', ${await rev(it)})`);
      const get = async () => ((await list(w.U.pm, "project", P1)).items as Row[]).find((i) => i.id === it)!;
      expect(await get()).toMatchObject({ status: "received", health: "current" });
      await w.admin(`update file_item_refs set observed_version = 'r2', observed_at = now() + interval '1 second' where workspace_id = '${WSP}' and drive_item_id = 'cloud-item-1'`);
      expect(await get()).toMatchObject({ status: "received", health: "changed" });
      expect((await get()).exceptions).toContain("file_changed");
      await w.admin(`update file_item_refs set state = 'missing', observed_version = null where workspace_id = '${WSP}' and drive_item_id = 'cloud-item-1'`);
      expect(await get()).toMatchObject({ status: "received", health: "missing" });
      expect((await get()).exceptions).toContain("file_unavailable");
      await w.admin(`delete from file_item_refs where workspace_id = '${WSP}' and drive_item_id = 'cloud-item-1'`);
      expect(await get()).toMatchObject({ status: "received", health: "unknown" });
      expect((await get()).exceptions).not.toEqual(expect.arrayContaining(["file_changed", "file_unavailable"]));
      await w.admin(`update file_integration_settings set cloud_files_enabled = false where company_id = '${w.CO}'`);
      expect((await get()).health).toBe("unknown");                                              // cloud switched off: not shown as changed or missing
      await w.admin(`update file_integration_settings set cloud_files_enabled = true where company_id = '${w.CO}'`);
    });

    it("P5. reviewer notice: same, newer observed, unknown, unavailable; the submitted snapshot and decision are never touched", async () => {
      TASK = (await w.admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P1}', 'Fictional video', '${w.U.eng}', '${w.U.pm}') returning id`))[0]!.id;
      const link = (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${P1}', 'link', 'export', 'https://example.test/y', '${w.U.eng}') returning id`))[0]!.id;
      const v = (await w.admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P1}', '${TASK}', 1, '${link}', '${w.U.eng}') returning id`))[0]!.id;
      expect(await w.call<Row>(w.U.pm, `fm2_review_revision_notice('${v}')`)).toMatchObject({ off: true, reason: "not_protected" });      // QA2 (intended change): an ordinary link submission has no notice at all (it was "unavailable")
      await w.admin(`set session_replication_role = replica; insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by, source_item_id, source_version_id, language, source_sha256) values ('${v}', '${WSP}', '${w.U.eng}', 'work-item', 'wv1', 'en', '${"b".repeat(64)}'); set session_replication_role = default`);
      expect(await w.call<Row>(w.U.pm, `fm2_review_revision_notice('${v}')`)).toMatchObject({ state: "unknown", submitted_revision: "wv1" });
      const obs = (version: string | null, state = "matched", at = "now() + interval '1 minute'") => w.admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by, observed_at) values ('${WSP}', 'work-item', 'working_file', 'v.mp4', ${version ? `'${version}'` : "null"}, '${state}', '${w.U.eng}', ${at})
         on conflict (workspace_id, drive_item_id) do update set observed_version = excluded.observed_version, state = excluded.state, observed_at = excluded.observed_at`);
      await obs("wv1");
      expect(await w.call<Row>(w.U.pm, `fm2_review_revision_notice('${v}')`)).toMatchObject({ state: "same" });
      await obs("wv2");
      expect(await w.call<Row>(w.U.pm, `fm2_review_revision_notice('${v}')`)).toMatchObject({ state: "newer_observed", submitted_revision: "wv1", observed_revision: "wv2" });
      await obs("wv3", "matched", "now() - interval '1 day'");
      expect(await w.call<Row>(w.U.pm, `fm2_review_revision_notice('${v}')`)).toMatchObject({ state: "unknown" });                   // an observation older than the submission proves nothing
      await obs("wv2", "missing");
      expect(await w.call<Row>(w.U.pm, `fm2_review_revision_notice('${v}')`)).toMatchObject({ state: "unavailable", observed_state: "missing" });
      await expect(w.call(w.U.outsider, `fm2_review_revision_notice('${v}')`)).rejects.toThrow(/Not allowed/);
      await expect(w.call(w.U.x2, `fm2_review_revision_notice('${v}')`)).rejects.toThrow(/Not allowed/);
      expect((await w.admin(`select status from proj_task_output_versions where id = '${v}'`))[0]!.status).toBe("awaiting");           // the read changed nothing
    });

    it("P6. completion gate and delivery view: unresolved delivery or completion items block; an approved exception resolves; delivery, documentation and readiness are three separate facts", async () => {
      expect(await w.call<Row>(w.U.pm, `fm2_completion_gate('${P1}')`)).toMatchObject({ state: "blocked" });
      const view1 = await w.call<Row>(w.U.pm, `fm2_delivery_view('${P1}')`);
      expect(Object.keys(view1).sort()).toEqual(["delivery", "documentation", "readiness"]);
      expect(view1.readiness.state).toBe("unchecked");                                               // no job folder
      for (const lbl of ["Final video export", "Install photos"]) for (const it of await w.admin<{ id: string }>(`select id from fm2_items where label = '${lbl}'`)) {
        await w.admin(`update fm2_items set outcome = 'not_applicable', outcome_reason = 'not needed here' where id = '${it.id}'`);
      }
      expect(await w.call<Row>(w.U.pm, `fm2_completion_gate('${P1}')`)).toMatchObject({ state: "clear", unresolved: 0 });
      await w.admin(`select fm2_settings_set('${w.CO}', false)`);
      expect(await w.call<Row>(w.U.pm, `fm2_completion_gate('${P1}')`)).toMatchObject({ state: "unchecked", reason: "off" });
      await w.admin(`select fm2_settings_set('${w.CO}', true)`);
      await expect(w.call(w.U.outsider, `fm2_completion_gate('${P1}')`)).rejects.toThrow(/Not allowed/);
    });

    it("P7. marketing hand-off: only the PM, only an eligible named member, only selected unrestricted files of this project; repeats converge; no one else is notified or granted anything", async () => {
      const f = async (restricted = false) => (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, restricted, uploaded_by) values ('${P1}', 'link', 'Cleared export', 'https://example.test/z', ${restricted}, '${w.U.pm}') returning id`))[0]!.id;
      const a = await f(), r = await f(true);
      await expect(w.call(w.U.eng, `fm2_marketing_handoff_open('${P1}', array['${a}']::uuid[], '${w.U.mkt}')`)).rejects.toThrow(/Not allowed/);
      await expect(w.call(w.U.pm, `fm2_marketing_handoff_open('${P1}', array['${r}']::uuid[], '${w.U.mkt}')`)).rejects.toThrow(/cleared project files/);
      await expect(w.call(w.U.pm, `fm2_marketing_handoff_open('${P1}', array['${a}']::uuid[], '${w.U.outsider}')`)).rejects.toThrow(/active member/);
      await expect(w.call(w.U.pm, `fm2_marketing_handoff_open('${P1}', array[]::uuid[], '${w.U.mkt}')`)).rejects.toThrow(/between 1 and 20/);
      expect(await w.call<number>(w.U.pm, `fm2_marketing_handoff_open('${P1}', array['${a}']::uuid[], '${w.U.mkt}')`)).toBe(1);
      expect(await w.call<number>(w.U.pm, `fm2_marketing_handoff_open('${P1}', array['${a}']::uuid[], '${w.U.mkt}')`)).toBe(0);
      const it = ((await list(w.U.mkt, "project", P1)).items as Row[]).find((i) => i.category === "marketing_review")!;
      expect(it).toMatchObject({ owner_id: w.U.mkt, status: "received", stage: "delivery" });
      expect((await w.admin<{ n: number }>(`select count(*)::int n from notifications`).catch(() => [{ n: 0 }]))[0]!.n).toBe(0);
    });
  });

  it("Z1. pagination and counts: pages are stable and bounded; counts cover the whole scope, not the page; my items is paged and scope-filtered", async () => {
    const p1 = await list(w.U.pm, "project", P1, 2, 0), p2 = await list(w.U.pm, "project", P1, 2, 2);
    expect((p1.items as Row[]).length).toBe(2); expect(p1.total).toBeGreaterThan(2);
    expect(new Set([...(p1.items as Row[]), ...(p2.items as Row[])].map((i) => i.id)).size).toBe((p1.items as Row[]).length + (p2.items as Row[]).length);
    expect(Object.values(p1.counts as Record<string, number>).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(((await list(w.U.pm, "project", P1, 1000, 0)).items as Row[]).length).toBeLessThanOrEqual(100);      // the page size is capped
    expect(((await w.call<Row>(w.U.pm, `fm2_my_items(1, 0, null)`)).items as Row[]).length).toBeLessThanOrEqual(1);
    await expect(w.call(w.U.pm, `fm2_my_items(5, 0, 'bogus')`)).rejects.toThrow(/Unknown scope/);
    expect(((await w.call<Row>(w.U.outsider, `fm2_my_items(20, 0, null)`)).items as Row[])).toHaveLength(0);
  });

  it("Z2. the audit is append-only and no application role can read or change an fm2 table directly; cross-company reads of items are impossible", async () => {
    await expect(w.admin(`update fm2_audit set reason = 'x'`)).rejects.toThrow(/append-only/);
    await expect(w.admin(`delete from fm2_audit`)).rejects.toThrow(/append-only/);
    expect((await db.asUser(w.U.pm, async (q) => q(`select * from fm2_items`))).rows).toHaveLength(0);
    expect((await db.asUser(w.U.x2, async (q) => q(`select * from fm2_audit`))).rows).toHaveLength(0);
    await expect(db.asUser(w.U.pm, async (q) => q(`update fm2_items set owner_id = null`))).resolves.toMatchObject({ rowCount: 0 });
    await expect(list(w.U.x2, "enquiry", E1)).rejects.toThrow(/Not allowed/);
  });
});
