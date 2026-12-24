import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { buildWorld, id, D, S, T, WR, PR, type Row, type World } from "../src/fmFixtures";
import { evidenceSql } from "./fm_qa2_support";

// FM1 (migration 20270126000400, row 92): the job container, its two child workspaces, the move records, the boundary attestation. Fictional data, disposable database, trusted server simulated by the admin connection.
const FP = (c: string) => c.repeat(64);
const NOT_ON = /not switched on for this company/;

describe("FM1: one continuous job folder (database rules)", () => {
  const db = new RlsTestDatabase();
  let w: World; let E1 = "", E2 = "", E3 = "", EX = "", P1 = "", C1 = "", C3 = "", WS_S = "", WS_P = "", YEAR = 0, PATH1 = "";
  const jz = () => w.U.jz;
  const branch = (kind: string, name: string, item: string) => w.srv<string>(`fm1_branch_record('${w.U.sara}', '${w.CO}', '${kind}', '${item}', '${name}', '${WR}', '${D}')`);
  const begin = (opp: string, actor = w.U.sara, name = "Fictional Stand") => w.srv<Row>(`fm1_container_begin('${actor}', '${opp}', ${YEAR}, '${name}')`);
  const confirm = (c: string, item: string, path: string, actor = w.U.sara) => w.srv<string>(`fm1_container_confirm('${actor}', '${c}', '${item}', 'YEAR-FOLDER', '${path}', '${T}', '${S}', '${D}')`);
  const cont = async (c: string) => (await w.admin(`select * from fm1_job_containers where id = '${c}'`))[0]!;
  const trans = async (t: string) => (await w.admin(`select * from fm1_transitions where id = '${t}'`))[0]!;
  const audit = async (sql: string) => (await w.admin<{ n: number }>(`select count(*)::int n from fm1_audit where ${sql}`))[0]!.n;
  const plan = (c: string, kind: string, actor = w.U.sara) => w.srv<Row>(`fm1_transition_plan('${actor}', '${c}', '${kind}')`);
  const OK = JSON.stringify({ access_boundary: true, active_editing: true, linked_media: true, documents: true });
  const confirmT = (t: string, actor = w.U.sara, body = OK) => w.srv<Row>(`fm1_transition_confirm('${actor}', '${t}', '${body}'::jsonb)`);
  const beginT = async (t: string, actor = w.U.sara, parent: string | null = null, fp: string | null = FP("a")) => { await w.admin(evidenceSql(t, parent)); return beginRaw(t, actor, parent, fp); };
  const beginRaw = (t: string, actor = w.U.sara, parent: string | null = null, fp: string | null = FP("a")) => w.srv<Row>(`fm1_transition_begin('${actor}', '${t}', ${parent ? `'${parent}'` : "null"}, ${fp ? `'${fp}'` : "null"})`);
  const observed = (o: Row) => `'${JSON.stringify(o)}'::jsonb`;
  const finish = async (t: string, o: Row, actor = w.U.sara) => { await w.admin(evidenceSql(t)); return w.srv<Row>(`fm1_transition_finish('${actor}', '${t}', ${observed(o)})`); };
  const finishRaw = (t: string, o: Row, actor = w.U.sara) => w.srv<Row>(`fm1_transition_finish('${actor}', '${t}', ${observed(o)})`);
  const reconcile = async (t: string, o: Row, actor = w.U.sara) => { await w.admin(evidenceSql(t)); return w.srv<Row>(`fm1_transition_reconcile('${actor}', '${t}', ${observed(o)}, true)`); };   // QA3: these tests play the caller that took ownership of the attempt (a young open attempt is otherwise left alone; see fm_qa3_core)
  const reconcileRaw = (t: string, o: Row, actor = w.U.sara) => w.srv<Row>(`fm1_transition_reconcile('${actor}', '${t}', ${observed(o)}, true)`);
  const att = () => w.admin(`select fm1_settings_set('${w.CO}', true, true); select fm1_boundary_attest('${w.CO}', 'Fictional Owner', 'checked')`);

  beforeAll(async () => {
    await db.setup();
    w = await buildWorld(db);
    E1 = await w.opp("OPP-FM-0001"); E2 = await w.opp("OPP-FM-0002"); E3 = await w.opp("OPP-FM-0003"); EX = id();
    YEAR = Number((await w.admin<{ y: string }>(`select extract(year from created_at at time zone 'UTC')::int y from crm_opportunities where id = '${E1}'`))[0]!.y);
  }, 180_000);
  afterAll(async () => db.teardown());

  it("A1. OFF by default: no row of either settings table, flags answer false, nothing is written, the container refuses with a plain sentence", async () => {
    expect(await w.admin(`select 1 from fm1_settings union all select 1 from fm2_settings`)).toHaveLength(0);
    expect(await w.call<Row>(w.U.sara, "fm1_flags()")).toEqual({ fm1: false, moves: false, boundary_valid: false });
    await expect(begin(E1)).rejects.toThrow(NOT_ON);
    await expect(branch("enquiries", "Enquiries", "BR-ENQ")).rejects.toThrow(NOT_ON);
    expect(await w.admin(`select 1 from fm1_job_containers`)).toHaveLength(0);
    expect(await w.call(w.U.sara, `fm1_container_view('enquiry', '${E1}')`)).toBeNull();      // a legacy scope has no view
  });

  it("A2. switched on: a person who may not act on the enquiry, another company and an anonymous caller are refused; a non-pilot record writes nothing", async () => {
    await w.admin(`select fm1_settings_set('${w.CO}', true, false)`);
    expect(await w.call<Row>(w.U.sara, "fm1_flags()")).toEqual({ fm1: true, moves: false, boundary_valid: false });
    expect(await w.call<Row>(w.U.outsider, "fm1_flags()")).toEqual({ fm1: false, moves: false, boundary_valid: false });
    await expect(begin(E1, w.U.bob)).rejects.toThrow(/Not allowed/);                  // a Sales member who is not the owner
    await expect(begin(E1, w.U.x2)).rejects.toThrow(/Not allowed/);                   // another company's founder
    await expect(w.srv(`fm1_container_begin('${w.U.sara}', '${E1}', ${YEAR + 1}, 'Fictional Stand')`)).rejects.toThrow(/year/);
    await expect(begin(E1, w.U.sara, "Bad/Name")).rejects.toThrow(/safe folder name/);
    await w.admin(`update file_pilot_participants set removed_at = now() where user_id = '${w.U.sara}'`);
    await expect(begin(E1)).rejects.toThrow(/switched off for this person or this record/);
    await w.admin(`update file_pilot_participants set removed_at = null where user_id = '${w.U.sara}'`);
    expect(await w.admin(`select 1 from fm1_job_containers`)).toHaveLength(0);
    await expect(w.call(w.U.sara, `fm1_container_view('project', '${E1}')`)).rejects.toThrow();   // a wrong scope kind id is refused, never answered empty
  });

  it("B1. begin writes the intent BEFORE any cloud work; repeated saves, concurrent users and a lost reply converge on one row", async () => {
    const first = await begin(E1);
    expect(first).toMatchObject({ state: "pending", item_id: null, intended_name: "OPP-FM-0001 - Fictional Stand", intended_parent: `Enquiries/${YEAR}`, attempts_due: true, created: true });
    C1 = first.id as string;
    const [a, b, c] = await Promise.all([begin(E1), begin(E1, w.U.jz), begin(E1, w.U.sara, "A Different Name")]);
    expect([a.id, b.id, c.id]).toEqual([C1, C1, C1]);
    expect(c.intended_name).toBe("OPP-FM-0001 - Fictional Stand");                    // a second save never renames the intent
    expect((await w.admin(`select count(*)::int n from fm1_job_containers where opportunity_id = '${E1}'`))[0]!.n).toBe(1);
    PATH1 = (await cont(C1)).intended_path;
    expect(PATH1).toBe(`Enquiries/${YEAR}/OPP-FM-0001 - Fictional Stand`);
  });

  it("B2. attempts: a transient failure backs off (1, 5, 15 minutes) and stays pending; an ambiguous result needs review; unknown kinds are refused", async () => {
    await w.srv(`fm1_container_mark_attempt('${w.U.sara}', '${C1}', 'timeout')`);
    let c = await cont(C1);
    expect(c).toMatchObject({ state: "pending", attempts: 1, last_error_kind: "timeout" });
    expect((await begin(E1)).attempts_due).toBe(false);                                // not due yet: no retry loop
    await w.srv(`fm1_container_mark_attempt('${w.U.sara}', '${C1}', 'throttled')`);
    await w.srv(`fm1_container_mark_attempt('${w.U.sara}', '${C1}', 'unavailable')`);
    c = await cont(C1);
    expect(c.attempts).toBe(3);
    await w.admin(`update fm1_job_containers set next_attempt_after = now() - interval '1 second' where id = '${C1}'`);
    expect((await begin(E1)).attempts_due).toBe(true);
    await expect(w.srv(`fm1_container_mark_attempt('${w.U.sara}', '${C1}', 'bogus')`)).rejects.toThrow(/Unknown failure/);
    await w.srv(`fm1_container_mark_attempt('${w.U.sara}', '${C1}', 'ambiguous')`);
    expect((await cont(C1)).state).toBe("needs_review");
  });

  it("B3. confirm: only the intended path, only the configured library, never a root, a branch or an existing workspace root; the same item again is the same answer; a different item is refused", async () => {
    await expect(confirm(C1, "ITEM-1", "Enquiries/1999/x")).rejects.toThrow(/not the one for this record/);
    await expect(w.srv(`fm1_container_confirm('${w.U.sara}', '${C1}', 'ITEM-1', 'YEAR-FOLDER', '${PATH1}', '${T}', '${S}', 'other-drive')`)).rejects.toThrow(/not the ones the owner approved/);
    await expect(confirm(C1, WR, PATH1)).rejects.toThrow(/cannot be a job folder/);
    await expect(confirm(C1, PR, PATH1)).rejects.toThrow(/cannot be a job folder/);
    await expect(confirm(C1, "ITEM-1", PATH1, w.U.bob)).rejects.toThrow(/Not allowed/);
    expect(await confirm(C1, "ITEM-1", PATH1)).toBe(C1);                                // from needs_review (ambiguity resolved by a person) or pending
    expect(await confirm(C1, "ITEM-1", PATH1)).toBe(C1);                                // lost reply: same answer
    await expect(confirm(C1, "ITEM-OTHER", PATH1)).rejects.toThrow(/already has a job folder/);
    expect(await cont(C1)).toMatchObject({ state: "ready", item_id: "ITEM-1", recorded_path: PATH1, last_error_kind: null });
    await w.srv(`fm1_container_mark_attempt('${w.U.sara}', '${C1}', 'timeout')`);   // a stale retry never makes a confirmed container pending again
    expect((await cont(C1)).state).toBe("ready");
  });

  it("B4. two enquiries can never share one folder; a legacy workspace root can never become a job folder", async () => {
    const c3 = await begin(E3); C3 = c3.id as string;
    await expect(confirm(C3, "ITEM-1", (await cont(C3)).intended_path)).rejects.toThrow(/duplicate key|already/);
    await w.admin(`insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by) values ('${w.CO}', 'enquiry', '${E2}', '${T}', '${S}', '${D}', 'LEGACY-ROOT', 'Sales/${YEAR}/OPP-FM-0002', '${w.U.sara}')`);
    await expect(confirm(C3, "LEGACY-ROOT", (await cont(C3)).intended_path)).rejects.toThrow(/cannot be a job folder/);
  });

  it("C1. branches: recorded once as direct children of the approved working root; a different item or a wrong name is refused", async () => {
    await expect(w.srv(`fm1_branch_record('${w.U.sara}', '${w.CO}', 'enquiries', 'BR-ENQ', 'Enquiries', 'SOMEWHERE-ELSE', '${D}')`)).rejects.toThrow(/directly under the approved working root/);
    await expect(w.srv(`fm1_branch_record('${w.U.sara}', '${w.CO}', 'enquiries', 'BR-ENQ', 'Sales', '${WR}', '${D}')`)).rejects.toThrow(/not an approved job folder branch/);
    await expect(w.srv(`fm1_branch_record('${w.U.x2}', '${w.CO}', 'enquiries', 'BR-ENQ', 'Enquiries', '${WR}', '${D}')`)).rejects.toThrow(/Not allowed/);
    const b = await branch("enquiries", "Enquiries", "BR-ENQ");
    expect(await branch("enquiries", "Enquiries", "BR-ENQ")).toBe(b);
    await expect(branch("enquiries", "Enquiries", "BR-ENQ-2")).rejects.toThrow(/already has a different/);
    await branch("in_progress", "Projects in Progress", "BR-PRG");
    await branch("completed", "Completed Projects", "BR-CMP");
  });

  it("D1. the Sales child binds as the enquiry's workspace at C/Sales; again is the same workspace; a different root, the container itself or a used root is refused; the legacy bind refuses a container path", async () => {
    await expect(w.srv(`fm1_workspace_bind('${w.U.sara}', '${C1}', 'enquiry', 'SALES-1', '${PATH1}')`)).rejects.toThrow(/not the one for this record/);
    WS_S = await w.srv<string>(`fm1_workspace_bind('${w.U.sara}', '${C1}', 'enquiry', 'SALES-1', '${PATH1}/Sales')`);
    expect(await w.srv<string>(`fm1_workspace_bind('${w.U.sara}', '${C1}', 'enquiry', 'SALES-1', '${PATH1}/Sales')`)).toBe(WS_S);
    await expect(w.srv(`fm1_workspace_bind('${w.U.sara}', '${C1}', 'enquiry', 'SALES-2', '${PATH1}/Sales')`)).rejects.toThrow(/already has a workspace in another location/);
    await expect(w.srv(`fm1_workspace_bind('${w.U.sara}', '${C1}', 'enquiry', 'ITEM-1', '${PATH1}/Sales')`)).rejects.toThrow();
    await expect(w.srv(`fm1_workspace_bind('${w.U.bob}', '${C1}', 'enquiry', 'SALES-1', '${PATH1}/Sales')`)).rejects.toThrow(/Not allowed/);
    await expect(w.srv(`fm1_workspace_bind('${w.U.sara}', '${C1}', 'project', 'PROJ-1', '${PATH1}/Project')`)).rejects.toThrow(/no project yet/);
    // the legacy functions are not changed and still refuse any path but the canonical one
    await expect(w.srv(`file_workspace_bind('${w.U.sara}', 'enquiry', '${E3}', '${T}', '${S}', '${D}', 'X-ROOT', '${PATH1}/Sales')`)).rejects.toThrow(/not the one for this record/);
    expect((await w.admin(`select count(*)::int n from file_workspaces where drive_ref = '${D}' and root_item_id = 'SALES-1'`))[0]!.n).toBe(1);
    expect((await cont(C1)).sales_workspace_id).toBe(WS_S);
  });

  it("D2. PM acceptance links the actual project to the SAME container; repeated, mismatched and unrelated projects behave; the project child binds at C/Project", async () => {
    P1 = await w.proj("UAE-P-2027-0901", E1);
    const standalone = await w.proj("UAE-P-2027-0902", null);
    expect(await w.srv(`fm1_container_link_project('${w.U.pm}', '${standalone}')`)).toBeNull();     // no enquiry: nothing to link
    await expect(w.srv(`fm1_container_link_project('${w.U.bob}', '${P1}')`)).rejects.toThrow(/Not allowed/);
    const linked = await w.srv<Row>(`fm1_container_link_project('${w.U.pm}', '${P1}')`);
    expect(linked).toMatchObject({ container_id: C1, state: "ready", item_id: "ITEM-1", path: PATH1, project_workspace_id: null });
    expect(await w.srv(`fm1_container_link_project('${w.U.pm}', '${P1}')`)).toEqual(linked);          // a retry of the same acceptance
    expect((await cont(C1)).project_id).toBe(P1);
    await expect(w.proj("UAE-P-2027-0903", E1)).rejects.toThrow(/uq_proj_projects_opportunity/);     // one project per enquiry (existing rule): a second project can never reach the container
    WS_P = await w.srv<string>(`fm1_workspace_bind('${w.U.pm}', '${C1}', 'project', 'PROJ-1', '${PATH1}/Project')`);
    expect(await w.srv<string>(`fm1_workspace_bind('${w.U.pm}', '${C1}', 'project', 'PROJ-1', '${PATH1}/Project')`)).toBe(WS_P);
    await expect(w.srv(`fm1_workspace_bind('${w.U.pm}', '${C1}', 'project', 'SALES-1', '${PATH1}/Project')`)).rejects.toThrow();   // already the other scope's root
    expect(await cont(C1)).toMatchObject({ project_workspace_id: WS_P, sales_workspace_id: WS_S });
    const ws = await w.admin(`select scope_kind, root_item_id, path_key from file_workspaces where id in ('${WS_S}', '${WS_P}') order by scope_kind`);
    expect(ws).toEqual([{ scope_kind: "enquiry", root_item_id: "SALES-1", path_key: `${PATH1}/Sales` }, { scope_kind: "project", root_item_id: "PROJ-1", path_key: `${PATH1}/Project` }]);
  });

  it("D3. views: a Sales reader never receives the project workspace, a project reader never the Sales workspace; a stranger is refused; the gate state names legacy and ready", async () => {
    const s = await w.call<Row>(w.U.sara, `fm1_container_view('enquiry', '${E1}')`);
    expect(s).toMatchObject({ id: C1, state: "ready", location: "enquiries", sales_workspace_id: WS_S, project_workspace_id: null, item_id_present: true, win_confirmed: false });
    const p = await w.call<Row>(w.U.pm, `fm1_container_view('project', '${P1}')`);
    expect(p).toMatchObject({ id: C1, sales_workspace_id: null, project_workspace_id: WS_P });
    expect(JSON.stringify(p)).not.toContain("ITEM-1");                                  // no Microsoft item id leaves the database
    expect(JSON.stringify(s)).not.toContain("ITEM-1");
    await expect(w.call(w.U.outsider, `fm1_container_view('enquiry', '${E1}')`)).rejects.toThrow(/Not allowed/);
    await expect(w.call(w.U.x2, `fm1_container_view('project', '${P1}')`)).rejects.toThrow(/Not allowed/);
    expect(await w.call(w.U.sara, `fm1_container_state('${WS_S}')`)).toBe("ready");
    expect(await w.call(w.U.sara, `fm1_container_state('${(await w.admin<{ id: string }>(`select id from file_workspaces where root_item_id = 'LEGACY-ROOT'`))[0]!.id}')`)).toBe("legacy");
    await expect(w.call(w.U.outsider, `fm1_container_state('${WS_S}')`)).rejects.toThrow(/Not allowed/);
    expect(await w.call(w.U.sara, `fm1_container_view('enquiry', '${E2}')`)).toBeNull();
  });

  it("E1. moves are off until the owner switches them on AND attests the access boundary; the attestation dies when the approved site changes; plans for any other state are refused", async () => {
    await expect(plan(C1, "to_in_progress")).rejects.toThrow(/Moving job folders is not switched on/);
    await w.admin(`select fm1_settings_set('${w.CO}', true, true)`);
    await expect(plan(C1, "to_in_progress")).rejects.toThrow(/has not been confirmed by the owner/);
    await w.admin(`select fm1_boundary_attest('${w.CO}', 'Fictional Owner', 'checked')`);
    expect(await w.call<Row>(w.U.sara, "fm1_flags()")).toEqual({ fm1: true, moves: true, boundary_valid: true });
    await w.admin(`update file_integration_settings set working_root_ref = 'NEW-ROOT' where company_id = '${w.CO}'`);
    expect((await w.call<Row>(w.U.sara, "fm1_flags()")).boundary_valid).toBe(false);
    await expect(plan(C1, "to_in_progress")).rejects.toThrow(/has not been confirmed by the owner/);
    await w.admin(`update file_integration_settings set working_root_ref = '${WR}' where company_id = '${w.CO}'`);
    expect((await w.call<Row>(w.U.sara, "fm1_flags()")).boundary_valid).toBe(true);
    await w.admin(`update fm1_settings set boundary_attested_at = now() - interval '91 days' where company_id = '${w.CO}'`);
    expect((await w.call<Row>(w.U.sara, "fm1_flags()")).boundary_valid).toBe(false);   // expires
    await w.admin(`select fm1_boundary_attest('${w.CO}', 'Fictional Owner', 'again')`);
    await expect(plan(C1, "to_completed")).rejects.toThrow(/does not fit where the job folder is now/);
    await expect(plan(C1, "nonsense")).rejects.toThrow(/Unknown move/);
    await expect(plan(C1, "to_in_progress", w.U.bob)).rejects.toThrow(/Not allowed/);
  });

  it("E2. a move to Projects in Progress needs the REAL confirmed win; the plan shows the destination and risks; planning twice is the same record", async () => {
    const p = await plan(C1, "to_in_progress");
    expect(p).toMatchObject({ kind: "to_in_progress", state: "planned", to_branch_kind: "in_progress", to_path_intended: "Projects in Progress/OPP-FM-0001 - Fictional Stand", existing: false, branch_ready: true });
    expect(p.checks.blocking).toEqual(["win_not_confirmed"]);
    const got = await w.call<Row>(w.U.sara, `fm1_transition_get('${p.id}')`);
    expect(got.risks).toContainEqual({ code: "win_not_confirmed", text: "The win has not been confirmed yet" });     // plain sentences (the folder view's own), never 'This move is blocked: win not confirmed'
    const again = await plan(C1, "to_in_progress");
    expect(again).toMatchObject({ id: p.id, existing: true });
    await expect(plan(C1, "return_to_enquiries")).rejects.toThrow(/Another move of this job folder is still open/);
    await confirmT(p.id);                                                              // a person may confirm early; begin re-checks every gate
    await expect(beginT(p.id)).rejects.toThrow(/blocked: win_not_confirmed/);
    await w.win(E1);
    expect(await w.call<Row>(w.U.sara, `fm1_container_view('enquiry', '${E1}')`)).toMatchObject({ win_confirmed: true, planned_kind: "to_in_progress", destination: "Projects in Progress" });
  });

  it("E2b. read-by-id and flag: the move actions can start from an id; Microsoft ids reach only a person who may act; a ready container found wrong is held for review, never healed", async () => {
    const t = (await w.admin(`select id from fm1_transitions where container_id = '${C1}' and state in ('planned','confirmed')`))[0]!.id as string;
    const g = await w.call<Row>(w.U.pm, `fm1_container_get('${C1}')`);
    expect(g).toMatchObject({ id: C1, opportunity_id: E1, item_id: "ITEM-1", state: "ready" });
    const gs = await w.call<Row>(w.U.sara, `fm1_container_get('${C1}')`);
    expect(gs).toMatchObject({ id: C1, opportunity_id: E1 });
    await expect(w.call(w.U.outsider, `fm1_container_get('${C1}')`)).rejects.toThrow(/Not allowed/);
    const tg = await w.call<Row>(w.U.sara, `fm1_transition_get('${t}')`);
    expect(tg).toMatchObject({ id: t, container_id: C1, kind: "to_in_progress", to_branch_kind: "in_progress", confirmed: true, requires: ["access_boundary"], container_item_id: "ITEM-1" });
    expect(Array.isArray(tg.risks)).toBe(true);
    await expect(w.call(w.U.outsider, `fm1_transition_get('${t}')`)).rejects.toThrow(/Not allowed/);
    await expect(w.srv(`fm1_container_flag('${w.U.bob}', '${C1}', 'missing')`)).rejects.toThrow(/Not allowed/);
    await expect(w.srv(`fm1_container_flag('${w.U.sara}', '${C1}', 'nonsense')`)).rejects.toThrow(/Unknown reason/);
    await w.srv(`fm1_container_flag('${w.U.sara}', '${C1}', 'renamed')`);
    expect((await cont(C1)).state).toBe("needs_review");
    await w.srv(`fm1_container_flag('${w.U.sara}', '${C1}', 'renamed')`);               // repeat is a no-op
    expect((await w.admin(`select count(*)::int n from fm1_audit where container_id = '${C1}' and event = 'container_flagged'`))[0]!.n).toBe(1);
    await w.admin(`update fm1_job_containers set state = 'ready' where id = '${C1}'`);   // test-only restore so the later cases run on the ready container
  });

  it("E3. confirmation is a recorded human attestation (every required check true); begin needs a readable permission fingerprint; begin is idempotent while moving", async () => {
    const t = (await w.admin(`select id from fm1_transitions where container_id = '${C1}' and state = 'confirmed'`))[0]!.id as string;
    await expect(beginT(t, w.U.sara, null, null)).rejects.toThrow(/permissions could not be read/);
    await expect(beginT(t, w.U.sara, null, "not-a-hash")).rejects.toThrow(/permissions could not be read/);
    await expect(beginT(t, w.U.bob)).rejects.toThrow(/Not allowed/);
    const b = await beginT(t);
    expect(b).toMatchObject({ state: "moving", item_id: "ITEM-1", to_parent_item_id: "BR-PRG", to_name: "OPP-FM-0001 - Fictional Stand", resumed: false });
    expect(await beginT(t)).toMatchObject({ state: "moving", resumed: true });                  // a lost reply: the same move, attempts unchanged
    expect((await trans(t)).attempts).toBe(1);
    expect((await cont(C1)).state).toBe("moving");
    expect(await w.call(w.U.sara, `fm1_container_state('${WS_S}')`)).toBe("moving");            // the gate refuses file operations during the move
    expect(await audit(`event = 'transition_begun' and container_id = '${C1}'`)).toBe(1);
    // finish with a displaced observation: needs review, never "verified"
    const bad = await finish(t, { item_id: "ITEM-1", parent_item_id: "SOMEWHERE", name: "OPP-FM-0001 - Fictional Stand", chain_ok: true, perm_readable: true, perm_fp_after: FP("a") });
    expect(bad).toMatchObject({ state: "needs_review", reason: "displaced" });
    expect((await cont(C1)).state).toBe("needs_review");
    expect(await w.call(w.U.sara, `fm1_container_state('${WS_S}')`)).toBe("needs_review");
  });

  it("E4. needs-review reconcile by a founder or the manager: the real location under an approved branch is accepted with a confirmation; both old and new evidence are audited; paths of both children follow", async () => {
    await expect(w.srv(`fm1_container_reconcile('${w.U.bob}', '${C1}', '{}'::jsonb, '{"reviewed": true}'::jsonb)`)).rejects.toThrow(/Only a founder or the project manager/);
    await expect(w.srv(`fm1_container_reconcile('${w.U.jz}', '${C1}', ${observed({ item_id: "ITEM-1", parent_item_id: "BR-PRG", name: "x", chain_ok: true, branch_kind: "in_progress", path: "Projects in Progress/OPP-FM-0001 - Fictional Stand" })}, '{}'::jsonb)`)).rejects.toThrow(/must confirm the review/);
    await expect(w.srv(`fm1_container_reconcile('${w.U.jz}', '${C1}', ${observed({ item_id: "ITEM-1", parent_item_id: "BR-PRG", name: "x", chain_ok: false, branch_kind: "in_progress", path: "Projects in Progress/x" })}, '{"reviewed": true}'::jsonb)`)).rejects.toThrow(/could not be proven/);
    await expect(w.srv(`fm1_container_reconcile('${w.U.jz}', '${C1}', ${observed({ item_id: "ITEM-1", parent_item_id: "ELSEWHERE", name: "x", chain_ok: true, branch_kind: "in_progress", path: "Sales/x" })}, '{"reviewed": true}'::jsonb)`)).rejects.toThrow(/not under an approved branch/);
    await expect(w.srv(`fm1_container_reconcile('${w.U.jz}', '${C1}', ${observed({ item_id: "OTHER", parent_item_id: "BR-PRG", name: "x", chain_ok: true, branch_kind: "in_progress", path: "Projects in Progress/x" })}, '{"reviewed": true}'::jsonb)`)).rejects.toThrow(/different folder/);
    const r = await w.srv<Row>(`fm1_container_reconcile('${w.U.jz}', '${C1}', ${observed({ item_id: "ITEM-1", parent_item_id: "BR-ENQ", name: "x", chain_ok: true, branch_kind: "enquiries", path: PATH1 })}, '{"reviewed": true, "note": "still in Enquiries"}'::jsonb)`);
    expect(r).toMatchObject({ state: "ready", location: "enquiries", path: PATH1 });
    expect((await w.admin(`select state from fm1_transitions where container_id = '${C1}'`))[0]!.state).toBe("cancelled");
    expect(await audit(`event = 'container_reconciled' and container_id = '${C1}'`)).toBe(1);
    expect((await w.admin(`select old_value, new_value from fm1_audit where event = 'container_reconciled'`))[0]).toMatchObject({ old_value: { path: PATH1 }, new_value: { path: PATH1 } });
  });

  it("F1. a full verified move: plan, confirm, begin, finish. Same container id and item id; both child workspaces follow in one transaction; generation grows; a replay after success is the same answer", async () => {
    const p = await plan(C1, "to_in_progress");
    expect(p.generation).toBe(0);
    const t = p.id as string;
    await confirmT(t); await beginT(t);
    const obs = { item_id: "ITEM-1", parent_item_id: "BR-PRG", name: "OPP-FM-0001 - Fictional Stand", chain_ok: true, perm_readable: true, perm_fp_after: FP("a") };
    const f = await finish(t, obs);
    expect(f).toMatchObject({ state: "moved_verified", path: "Projects in Progress/OPP-FM-0001 - Fictional Stand", location: "in_progress", generation: 1 });
    expect(await finish(t, obs)).toMatchObject({ state: "moved_verified", replay: true });         // retry after success
    expect(await reconcile(t, obs)).toMatchObject({ state: "moved_verified", replay: true });
    expect(await cont(C1)).toMatchObject({ item_id: "ITEM-1", state: "ready", location: "in_progress", generation: 1, recorded_parent_item_id: "BR-PRG" });
    expect((await w.admin(`select path_key from file_workspaces where id in ('${WS_S}', '${WS_P}') order by scope_kind`)).map((r) => r.path_key)).toEqual(["Projects in Progress/OPP-FM-0001 - Fictional Stand/Sales", "Projects in Progress/OPP-FM-0001 - Fictional Stand/Project"]);
    expect((await w.admin(`select root_item_id from file_workspaces where id in ('${WS_S}', '${WS_P}') order by scope_kind`)).map((r) => r.root_item_id)).toEqual(["SALES-1", "PROJ-1"]);   // ids never change
    expect(await trans(t)).toMatchObject({ state: "moved_verified", from_path: PATH1 });
    expect(await audit(`event = 'transition_finished' and container_id = '${C1}'`)).toBe(1);
  });

  it("F2. interrupted moves reconcile by the real location: still at origin allows exactly one more move; already at destination finishes without a second move; transient errors keep moving; forbidden or missing need review", async () => {
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${P1}'`);
    const p = await plan(C1, "to_completed", w.U.pm);
    expect(p.checks.blocking).toEqual([]);
    expect(p.to_year).toBe(Number((await w.admin<{ y: string }>(`select extract(year from (now() at time zone 'Asia/Dubai'))::int y`))[0]!.y));
    const t = p.id as string;
    await expect(confirmT(t, w.U.pm, JSON.stringify({ access_boundary: true }))).rejects.toThrow(/Every required check must be confirmed/);
    await expect(confirmT(t, w.U.pm, JSON.stringify({ access_boundary: true, active_editing: true, linked_media: true }))).rejects.toThrow(/Every required check/);   // documentation unchecked (FM2 off) needs a person too
    await confirmT(t, w.U.pm);
    await expect(beginT(t, w.U.pm)).rejects.toThrow(/destination folder is not prepared/);              // the year folder is not recorded yet
    await beginT(t, w.U.pm, "YEAR-FOLDER-2027");
    const name = "OPP-FM-0001 - Fictional Stand";
    const base = { item_id: "ITEM-1", name, chain_ok: true, perm_readable: true, perm_fp_after: FP("a"), found: true };
    expect(await reconcile(t, { found: false, error_kind: "timeout" }, w.U.pm)).toMatchObject({ state: "moving", guidance: "retry" });
    expect(await reconcile(t, { found: false, error_kind: "throttled" }, w.U.pm)).toMatchObject({ state: "moving", guidance: "retry" });
    expect((await cont(C1)).state).toBe("moving");
    expect(await reconcile(t, { ...base, parent_item_id: "BR-PRG" }, w.U.pm)).toMatchObject({ state: "confirmed", reason: "still_at_origin" });
    expect((await cont(C1)).state).toBe("ready");
    expect(await reconcile(t, { ...base, parent_item_id: "BR-PRG" }, w.U.pm)).toMatchObject({ state: "confirmed", reason: "still_at_origin" });   // a second look at a row already reconciled back is the same answer, never "displaced"
    expect((await w.admin(`select state from fm1_transitions where id = '${t}'`))[0]!.state).toBe("confirmed");
    expect((await w.admin(`select recorded_path from fm1_job_containers where id = '${C1}'`))[0]!.recorded_path).toBe("Projects in Progress/OPP-FM-0001 - Fictional Stand");
    expect((await beginT(t, w.U.pm, "YEAR-FOLDER-2027")).attempts).toBe(2);                               // exactly one more attempt
    // the move had in fact happened (lost reply): the observation is at the destination
    const done = await reconcile(t, { ...base, parent_item_id: "YEAR-FOLDER-2027" }, w.U.pm);
    expect(done).toMatchObject({ state: "moved_verified", location: "completed", generation: 2 });
    expect((await w.admin(`select path_key from file_workspaces where id = '${WS_P}'`))[0]!.path_key).toMatch(/^Completed Projects\/\d{4}\/OPP-FM-0001 - Fictional Stand\/Project$/);
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_transitions where container_id = '${C1}' and state = 'moved_verified'`))[0]!.n).toBe(2);
  });

  it("F3. reopening returns the SAME container (same identity, audit history kept) and a later move of the same kind is a new generation, never a duplicate record", async () => {
    await expect(plan(C1, "return_to_in_progress", w.U.pm)).resolves.toMatchObject({ checks: { blocking: ["project_still_completed"] } });
    await w.admin(`update proj_projects set status = 'in_progress', completed_at = null where id = '${P1}'`);
    const p = await plan(C1, "return_to_in_progress", w.U.pm);
    expect(p).toMatchObject({ kind: "return_to_in_progress", generation: 2, to_branch_kind: "in_progress" });
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_transitions where container_id = '${C1}' and kind = 'return_to_in_progress'`))[0]!.n).toBe(1);
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${p.id}', 'changed my mind')`);
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${p.id}', 'repeat')`);                      // idempotent
    const again = await plan(C1, "return_to_in_progress", w.U.pm);
    expect(again.id).toBe(p.id);                                                                 // the cancelled record of this kind and generation is reopened, never duplicated
    await confirmT(again.id as string, w.U.pm);
    await beginT(again.id as string, w.U.pm);
    await expect(w.srv(`fm1_transition_cancel('${w.U.pm}', '${again.id}', 'too late')`)).rejects.toThrow(/has started/);
    const f = await finish(again.id as string, { item_id: "ITEM-1", parent_item_id: "BR-PRG", name: "OPP-FM-0001 - Fictional Stand", chain_ok: true, perm_readable: true, perm_fp_after: FP("a") }, w.U.pm);
    expect(f).toMatchObject({ state: "moved_verified", location: "in_progress", generation: 3 });
    expect((await cont(C1)).id).toBe(C1);
    expect(await audit(`container_id = '${C1}'`)).toBeGreaterThan(15);
  });

  it("F4. a changed permission picture, a renamed or missing folder, an unreadable permission view or a forbidden answer never completes a move: needs review, file operations stay closed", async () => {
    const name = "OPP-FM-0001 - Fictional Stand";
    const cases: [string, Row, string][] = [
      ["fingerprint changed", { item_id: "ITEM-1", parent_item_id: "BR-ENQ", name, chain_ok: true, perm_readable: true, perm_fp_after: FP("b") }, "permissions"],
      ["unreadable permissions", { item_id: "ITEM-1", parent_item_id: "BR-ENQ", name, chain_ok: true, perm_readable: false }, "permissions"],
      ["renamed", { item_id: "ITEM-1", parent_item_id: "BR-ENQ", name: "Other name", chain_ok: true, perm_readable: true, perm_fp_after: FP("a") }, "renamed"],
      ["chain not proven", { item_id: "ITEM-1", parent_item_id: "BR-ENQ", name, chain_ok: false, perm_readable: true, perm_fp_after: FP("a") }, "displaced"],
      ["another item", { item_id: "ITEM-X", parent_item_id: "BR-ENQ", name, chain_ok: true, perm_readable: true, perm_fp_after: FP("a") }, "displaced"],
    ];
    await w.admin(`update proj_projects set status = 'in_progress', completed_at = null where id = '${P1}'`);
    const back = await plan(C1, "return_to_enquiries", w.U.sara);
    expect(back.checks.blocking).toEqual(["project_exists", "win_confirmed"]);                    // a won job with a project can never return to Enquiries
    await w.srv(`fm1_transition_cancel('${w.U.sara}', '${back.id}', 'not allowed anyway')`);
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${P1}'`);
    for (const [label, obs, reason] of cases) {
      const p = await plan(C1, "to_completed", w.U.pm);
      await confirmT(p.id as string, w.U.pm); await beginT(p.id as string, w.U.pm, "YEAR-FOLDER-2027");
      const r = await finish(p.id as string, { ...obs, parent_item_id: obs.parent_item_id === "BR-ENQ" ? "YEAR-FOLDER-2027" : obs.parent_item_id }, w.U.pm);
      expect(r, label).toMatchObject({ state: "needs_review", reason });
      expect((await cont(C1)).state, label).toBe("needs_review");
      await w.srv(`fm1_container_reconcile('${w.U.jz}', '${C1}', ${observed({ item_id: "ITEM-1", parent_item_id: "BR-PRG", name, chain_ok: true, branch_kind: "in_progress", path: `Projects in Progress/${name}` })}, '{"reviewed": true}'::jsonb)`);
    }
    for (const kind of ["forbidden", "not_found"]) {
      const p = await plan(C1, "to_completed", w.U.pm);
      await confirmT(p.id as string, w.U.pm); await beginT(p.id as string, w.U.pm, "YEAR-FOLDER-2027");
      expect(await reconcile(p.id as string, { found: false, error_kind: kind }, w.U.pm)).toMatchObject({ state: "needs_review", reason: kind });
      await w.srv(`fm1_container_reconcile('${w.U.jz}', '${C1}', ${observed({ item_id: "ITEM-1", parent_item_id: "BR-PRG", name, chain_ok: true, branch_kind: "in_progress", path: `Projects in Progress/${name}` })}, '{"reviewed": true}'::jsonb)`);
    }
  });

  it("F5. open uploads, copies and submissions block a completion move; a missing required document blocks it when FM2 is on; neither is bypassed by confirmation", async () => {
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${P1}'`);
    const ts = await w.admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P1}', 'Fictional video', '${w.U.eng}', '${w.U.pm}') returning id`);
    await w.admin(`insert into proj_pilot_submission_claims (task_id, client_key, workspace_id, source_sha256, source_item_id, source_version_id, language, claimed_by) values ('${ts[0]!.id}', 'ck-1', '${WS_P}', '${"a".repeat(64)}', 'it', 'v1', 'en', '${w.U.eng}')`);
    const p = await plan(C1, "to_completed", w.U.pm);
    expect(p.checks.blocking).toEqual(["open_file_work"]);
    await confirmT(p.id as string, w.U.pm);
    await expect(beginT(p.id as string, w.U.pm, "YEAR-FOLDER-2027")).rejects.toThrow(/blocked: open_file_work/);
    expect(await w.call<Row>(w.U.pm, `fm1_open_file_work('${C1}')`)).toMatchObject({ submission_claims: 1, total: 1 });
    await expect(w.call(w.U.outsider, `fm1_open_file_work('${C1}')`)).rejects.toThrow(/Not allowed/);
    await w.admin(`update proj_pilot_submission_claims set state = 'done' where client_key = 'ck-1'`);
    // FM2 on with an unresolved delivery document blocks
    await w.admin(`select fm2_settings_set('${w.CO}', true)`);
    await w.admin(`insert into fm2_items (company_id, scope_kind, scope_id, category, label, stage, created_by) values ('${w.CO}', 'project', '${P1}', 'final_export', 'Final video export', 'delivery', '${w.U.pm}')`);
    const p2 = await plan(C1, "to_completed", w.U.pm);
    expect(p2.checks.blocking).toEqual(["documents_unresolved"]);
    await expect(beginT(p2.id as string, w.U.pm, "YEAR-FOLDER-2027")).rejects.toThrow(/blocked: documents_unresolved/);
    await w.admin(`delete from fm2_items where scope_id = '${P1}'`);
    await w.admin(`select fm2_settings_set('${w.CO}', false)`);
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${p2.id}', 'test')`);
  });

  it("G1. activation folders: only confirmed activations of THIS project, recorded by id; repeats converge; a different folder id is flagged, never overwritten", async () => {
    await w.admin(`update proj_projects set status = 'in_progress', completed_at = null where id = '${P1}'`);
    const item = (await w.admin<{ id: string }>(`insert into proj_dp_items (project_id, item_key, title, released_at, released_by) values ('${P1}', 'A1', 'Screen 1', now(), '${w.U.pm}') returning id`))[0]!.id;
    const unreleased = (await w.admin<{ id: string }>(`insert into proj_dp_items (project_id, item_key, title) values ('${P1}', 'A2', 'Screen 2') returning id`))[0]!.id;
    const rec = (it: string, f: string, ch = "[]", a = w.U.pm) => w.srv<Row>(`fm1_activation_folder_record('${a}', '${C1}', '${it}', '${f}', '01 Screen 1', '${ch}'::jsonb)`);
    await expect(rec(unreleased, "F-2")).rejects.toThrow(/confirmed activation/);
    await expect(rec(item, "F-1", "[]", w.U.bob)).rejects.toThrow(/Not allowed/);
    expect(await rec(item, "F-1", '["Brief","Inputs"]')).toMatchObject({ state: "ready", folder_item_id: "F-1", children: ["Brief", "Inputs"] });
    expect((await rec(item, "F-1", '["Inputs","Drafts"]')).children.sort()).toEqual(["Brief", "Drafts", "Inputs"]);
    expect(await rec(item, "F-OTHER")).toMatchObject({ state: "needs_review", reason: "different_folder" });
    expect((await w.call<Row[]>(w.U.eng, `fm1_activation_folders_list('${C1}')`)).map((r) => r.folder_item_id)).toEqual(["F-1"]);
    await expect(w.call(w.U.sara, `fm1_activation_folders_list('${C1}')`)).rejects.toThrow(/Not allowed/);       // Sales readers have no project folders
  });

  it("G2. concurrent users and lost replies converge: two begins are one move, three simultaneous finish or reconcile calls verify it once (generation grows by one), a second plan is the same record", async () => {
    const name = "OPP-FM-0001 - Fictional Stand";
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${P1}'`);
    const g0 = (await cont(C1)).generation as number;
    const [pa, pb] = await Promise.all([plan(C1, "to_completed", w.U.pm), plan(C1, "to_completed", w.U.jz)]);
    expect(pa.id).toBe(pb.id);
    const t = pa.id as string;
    await confirmT(t, w.U.pm);
    const [b1, b2] = await Promise.all([beginT(t, w.U.pm, "YEAR-FOLDER-2027"), beginT(t, w.U.jz, "YEAR-FOLDER-2027")]);
    expect([b1.resumed, b2.resumed].sort()).toEqual([false, true]);
    expect((await trans(t)).attempts).toBe(1);
    const obs = { item_id: "ITEM-1", parent_item_id: "YEAR-FOLDER-2027", name, chain_ok: true, perm_readable: true, perm_fp_after: FP("a") };
    const res = await Promise.all([finish(t, obs, w.U.pm), finish(t, obs, w.U.jz), reconcile(t, { ...obs, found: true }, w.U.pm)]);
    expect(res.every((r) => r.state === "moved_verified")).toBe(true);
    expect((await cont(C1)).generation).toBe(g0 + 1);
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_audit where transition_id = '${t}' and event = 'transition_finished'`))[0]!.n).toBe(1);
    // and back, so the later tests start from a known place
    await w.admin(`update proj_projects set status = 'in_progress', completed_at = null where id = '${P1}'`);
    const back = await plan(C1, "return_to_in_progress", w.U.pm);
    await confirmT(back.id as string, w.U.pm); await beginT(back.id as string, w.U.pm);
    await finish(back.id as string, { item_id: "ITEM-1", parent_item_id: "BR-PRG", name, chain_ok: true, perm_readable: true, perm_fp_after: FP("a") }, w.U.pm);
    expect(await cont(C1)).toMatchObject({ location: "in_progress", state: "ready" });
  });

  it("H1. the audit is append-only and no application role can touch any fm1 table directly", async () => {
    await expect(w.admin(`update fm1_audit set reason = 'x'`)).rejects.toThrow(/append-only/);
    await expect(w.admin(`delete from fm1_audit`)).rejects.toThrow(/append-only/);
    // (this database carries the harness's blanket test grant; table PRIVILEGES are proven in fm_privileges.rls.test.ts. Here RLS alone must already hide and refuse.)
    expect((await db.asUser(w.U.pm, async (q) => q(`select * from fm1_job_containers`))).rows).toHaveLength(0);
    expect((await db.asUser(w.U.jz, async (q) => q(`select * from fm1_audit`))).rows).toHaveLength(0);
    await expect(db.asUser(w.U.pm, async (q) => q(`insert into fm1_job_containers (company_id, opportunity_id, tenant_ref, site_ref, drive_ref, created_year, display_name, intended_path, created_by) values ('${w.CO}', '${E3}', 't', 's', 'd', 2027, 'x', 'y', '${w.U.pm}')`))).rejects.toThrow(/row-level security/);
    await expect(db.asUser(w.U.pm, async (q) => q(`select fm1_container_begin('${w.U.pm}', '${E1}', 2027, 'x')`))).rejects.toThrow(/permission denied/);
    await expect(db.asUser(null, async (q) => q(`select fm1_flags()`))).rejects.toThrow(/permission denied/);
  });
});
