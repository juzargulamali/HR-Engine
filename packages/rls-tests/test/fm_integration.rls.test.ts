import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { RlsTestDatabase } from "../src/harness";
import { buildWorld, D, S, T, type Row, type World } from "../src/fmFixtures";

/**
 * FM integration (row 92): the REAL server code of FM1 and FM2 (lib/m365/fm1/*, lib/fm2/*, lib/actions/fm2Accountability.ts) against the REAL row 92 database functions, with the in-memory cloud stand-in
 * (FakeDrive) as the only simulated part. Nothing here is hosted, no Microsoft call is made, every person and record is fictional.
 * What is real: every migration, the database functions and their grants (server calls run as service_role, person calls as authenticated with that person's identity), row level security, the app's
 * actionsCore / containerService / moveService / store, the FM2 loaders and server actions.
 * What is a MOCK: the supabase-js client (a small adapter that turns rpc and the few table reads the app makes into SQL on the throwaway database), next/cache, and the cloud (FakeDrive).
 */
const state = vi.hoisted(() => ({ user: "", pool: null as unknown, make: null as null | ((role: string, user: string | null) => unknown), revalidated: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { state.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.make!("authenticated", state.user || null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => state.make!("service_role", null) }));

// The application modules are loaded by file path (as lv_cron_automation does), so this package's type check does not walk the whole web app. They are typed loosely on purpose: the types are the web app's own.
/* eslint-disable @typescript-eslint/no-explicit-any */
const web = (p: string) => path.resolve(import.meta.dirname, "../../../apps/web/src", p);
const load = (p: string): Promise<Record<string, any>> => import(/* @vite-ignore */ web(p));
type Confirmation = { activeEditing: boolean; linkedMedia: boolean; accessBoundary: boolean; documents: boolean; note?: string };
type FakeDrive = any;
let CloudError: any, localTestCloud: any, activationFolders: any, confirmAndRunMoveCore: any, containerBlock: any, jobFolderView: any, linkProject: any, openFolderCore: any, planMoveCore: any, planWinTransition: any, prepareEnquiryContainer: any, reconcileContainerCore: any, retryMoveCore: any;
let audienceFingerprint: any;
let loadFm2Delivery: any, loadFm2Items: any, loadFm2MyWork: any, deliveryText: any, assignItem: any, attachItemFile: any, decideException: any, getReviewerNotice: any, openMarketingHandoff: any, requestException: any, seedRequirements: any, setItemOutcome: any;
async function loadApp() {
  const [types, runtime, core, data, model, acts, access] = await Promise.all([load("lib/m365/types.ts"), load("lib/m365/runtime.ts"), load("lib/m365/fm1/actionsCore.ts"), load("lib/fm2/data.ts"), load("lib/fm2/model.ts"), load("lib/actions/fm2Accountability.ts"), load("lib/m365/fm1/access.ts")]);
  ({ audienceFingerprint } = access);
  ({ CloudError } = types); ({ localTestCloud } = runtime);
  ({ activationFolders, confirmAndRunMoveCore, containerBlock, jobFolderView, linkProject, openFolderCore, planMoveCore, planWinTransition, prepareEnquiryContainer, reconcileContainerCore, retryMoveCore } = core);
  ({ loadFm2Delivery, loadFm2Items, loadFm2MyWork } = data); ({ deliveryText } = model);
  ({ assignItem, attachItemFile, decideException, getReviewerNotice, openMarketingHandoff, requestException, seedRequirements, setItemOutcome } = acts);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// the adapter: supabase-js shaped, SQL underneath
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
import { makeClient, rpcLog } from "./fm_qa2_srv_support";
const YEAR_OF = async (w: World, opp: string) => Number((await w.admin<{ y: string }>(`select extract(year from created_at at time zone 'UTC')::int y from crm_opportunities where id = '${opp}'`))[0]!.y);
const ALL: Confirmation = { activeEditing: true, linkedMedia: true, accessBoundary: true, documents: true };

describe("FM integration: the real server code on the real row 92 database (cloud simulated)", () => {
  const db = new RlsTestDatabase();
  let w: World; let pool: Pool; let drive: FakeDrive; let year = 0;
  const as = (u: string) => makeClient(pool, "authenticated", u) as never;
  const U = () => w.U;
  const reqs = () => drive.requests.length;
  const names = (parent: string) => [...(drive.items as Map<string, { item: { name: string; parentId: string | null; id: string; isFolder: boolean } }>).values()].filter((x) => x.item.parentId === parent).map((x) => x.item.name).sort();
  const child = async (parent: string, name: string) => { let cur: string | null = null; do { const p: any = await drive.listChildren(parent, cur); const f = p.items.find((i: any) => i.name === name); if (f) return f; cur = p.nextCursor; } while (cur); return null; };
  const walk = async (p: string) => { let cur = drive.rootId; for (const seg of p.split("/")) { const c = await child(cur, seg); if (!c) return null; cur = c.id; } return cur; };
  const cont = async (opp: string) => (await w.admin(`select * from fm1_job_containers where opportunity_id = '${opp}'`))[0] as Row | undefined;
  const audit = async (c: string, ev: string) => (await w.admin<{ n: number }>(`select count(*)::int n from fm1_audit where container_id = '${c}' and event = '${ev}'`))[0]!.n;
  const dayOffset = async (n: number) => (await w.admin<{ d: string }>(`select (crm_today_dubai() + ${n})::text d`))[0]!.d;

  /** The owner's step: after reviewing the real audience of a folder, record its approved fingerprint (never a principal list in the database). */
  const approve = (role: string, entries: unknown[]) => w.admin(`select fm1_boundary_audience_set('${w.CO}', '${role}', '${audienceFingerprint({ readable: true, complete: true, entries })}', 'reviewed by the owner')`);
  beforeAll(async () => {
    process.env.M365_LOCAL_TEST_ADAPTER = "1"; process.env.M365_FILES_ENABLED = "1";
    process.env.M365_TENANT_ID = T; process.env.M365_SITE_ID = S; process.env.M365_DRIVE_ID = D; process.env.M365_CLIENT_ID = "client-fictional";
    await loadApp();
    await db.setup();
    pool = new Pool({ connectionString: (() => { const u = new URL(process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres"); u.pathname = `/${db.dbName}`; return u.toString(); })() });
    state.pool = pool; state.make = (role, user) => makeClient(pool, role, user);
    w = await buildWorld(db);
    (globalThis as any).__localFakeDrive = undefined;
    drive = localTestCloud(D);
    // the owner's approved configuration names the stand-in's own roots, then the owner switches the features on and confirms the access boundary (owner-only functions, as in the owner packs)
    await w.admin(`update file_integration_settings set working_root_ref = '${drive.rootId}', protected_root_ref = '${drive.protectedRootId}' where company_id = '${w.CO}';
      select fm1_settings_set('${w.CO}', true, true); select fm1_boundary_attest('${w.CO}', 'Fictional Owner', 'checked'); select fm2_settings_set('${w.CO}', true)`);
    // The owner reviews the real audience of the job folder and of each child and records the approved fingerprint (the owner step of QA2). The stand-in cloud shows every folder with the same, complete, empty audience.
    const fp = audienceFingerprint({ readable: true, complete: true, entries: [] });
    await approve("container", []); void fp;
    year = await YEAR_OF(w, await w.opp("OPP-FM-0000"));
  }, 240_000);
  afterAll(async () => { await pool?.end(); await db.teardown(); });

  // ===== FM1 ========================================================================================================================================================
  let E1 = "", P1 = "", C1: Row | undefined, SALES1 = "", PROJ1 = "";
  // A step that depends on an earlier step fails with a plain SETUP message when that step did not finish, so a missing prerequisite is never read as a product result.
  const needs = (step: string, ...what: [string, unknown][]) => { for (const [n, v] of what) if (!v) throw new Error(`SETUP (not a product result): ${n} was not produced because ${step} did not complete, so this step cannot be assessed`); };

  it("I1. enquiry job container: one folder, the Sales child bound as the enquiry workspace; a repeat does nothing in the cloud and nothing in the database", async () => {
    E1 = await w.opp("OPP-FM-0001");
    const r = await prepareEnquiryContainer(as(U().sara), E1);
    expect(r).toMatchObject({ handled: true, result: { ok: true } });
    C1 = await cont(E1);
    expect(C1).toMatchObject({ state: "ready", location: "enquiries", recorded_path: `Enquiries/${year}/OPP-FM-0001 - Fictional Client - Fictional enquiry` });
    const folder = await walk(C1!.recorded_path);
    expect(folder).toBe(C1!.item_id);
    expect(names(folder!)).toEqual(["Sales"]);
    const ws = (await w.admin(`select * from file_workspaces where scope_kind = 'enquiry' and scope_id = '${E1}'`))[0]!;
    SALES1 = ws.root_item_id; expect(ws.path_key).toBe(`${C1!.recorded_path}/Sales`); expect(SALES1).toBe((await child(folder!, "Sales"))!.id);
    const before = reqs();
    expect(await prepareEnquiryContainer(as(U().sara), E1)).toMatchObject({ handled: true, result: { ok: true, message: "The job folder was already there." } });
    expect(reqs()).toBe(before);                                                              // converged: no cloud call at all
    expect(await w.admin(`select 1 from fm1_job_containers where opportunity_id = '${E1}'`)).toHaveLength(1);
  });

  it("I2. five people saving at the same moment converge on one container, one folder and one workspace", async () => {
    const E = await w.opp("OPP-FM-0002");
    const rs = await Promise.all([1, 2, 3, 4, 5].map((i) => prepareEnquiryContainer(as(i % 2 ? U().sara : U().jz), E)));
    expect(rs.every((r) => r.handled)).toBe(true);
    expect(await w.admin(`select 1 from fm1_job_containers where opportunity_id = '${E}'`)).toHaveLength(1);
    const c = (await cont(E))!; expect(c.state).toBe("ready");
    const y = await walk(`Enquiries/${year}`);
    expect(names(y!).filter((n) => n.startsWith("OPP-FM-0002"))).toHaveLength(1);
    expect(await w.admin(`select 1 from file_workspaces where scope_kind = 'enquiry' and scope_id = '${E}'`)).toHaveLength(1);
  });

  it("I3. an outage is recorded with a backoff and a plain sentence, the save survives; a retry after the wait converges on one folder", async () => {
    const E = await w.opp("OPP-FM-0003");
    drive.failNext({ op: "ensureFolder", kind: "unavailable", times: 1 });
    const r1 = await prepareEnquiryContainer(as(U().sara), E);
    expect(r1.result.ok).toBe(false); expect(r1.result.message).toMatch(/could not|try again|unreachable|not reach/i);
    let c = (await cont(E))!; expect(c).toMatchObject({ state: "pending", attempts: 1, last_error_kind: "unavailable" }); expect(c.next_attempt_after).not.toBeNull();
    const before = reqs();
    const r2 = await prepareEnquiryContainer(as(U().sara), E);                                // backoff not over: said honestly, no cloud work
    expect(r2.result.ok).toBe(false); expect(reqs()).toBe(before);
    await w.admin(`update fm1_job_containers set next_attempt_after = null where id = '${c.id}'`);
    expect((await prepareEnquiryContainer(as(U().sara), E)).result.ok).toBe(true);
    c = (await cont(E))!; expect(c.state).toBe("ready");
  });

  it("I4. a lost reply on folder creation: the folder exists, the next try adopts it (never a second folder)", async () => {
    const E = await w.opp("OPP-FM-0004");
    const orig = drive.ensureFolder.bind(drive); let lost = true;
    drive.ensureFolder = async (p: string, n: string) => { const f = await orig(p, n); if (lost && n.startsWith("OPP-FM-0004")) { lost = false; throw new CloudError("timeout", "reply lost"); } return f; };
    const r1 = await prepareEnquiryContainer(as(U().sara), E);
    drive.ensureFolder = orig;
    expect(r1.result.ok).toBe(false);
    await w.admin(`update fm1_job_containers set next_attempt_after = null where opportunity_id = '${E}'`);
    expect((await prepareEnquiryContainer(as(U().sara), E)).result.ok).toBe(true);
    const y = await walk(`Enquiries/${year}`);
    expect(names(y!).filter((n) => n.startsWith("OPP-FM-0004"))).toHaveLength(1);
  });

  it("I5. two look-alike folders for one reference are refused: nothing is created, nothing adopted, the job is held for review", async () => {
    const E = await w.opp("OPP-FM-0005");
    const y = await walk(`Enquiries/${year}`);
    await drive.ensureFolder(y!, "OPP-FM-0005 - Old A"); await drive.ensureFolder(y!, "OPP-FM-0005 - Old B");
    const before = names(y!).length;
    const r = await prepareEnquiryContainer(as(U().sara), E);
    expect(r.result).toMatchObject({ ok: false, code: "ambiguous" });
    expect(names(y!).length).toBe(before);
    expect((await cont(E))!.state).toBe("needs_review");
    expect(await w.admin(`select 1 from file_workspaces where scope_kind = 'enquiry' and scope_id = '${E}'`)).toHaveLength(0);
  });

  it("I6. win -> plan (no cloud move) -> PM acceptance joins the SAME job (no duplicate, repeat-safe) -> explicit confirmed move by id", async () => {
    needs("I1", ["E1 (the enquiry)", E1], ["its container C1", C1], ["the Sales child SALES1", SALES1]);
    await w.win(E1);
    const before = drive.stop("moveItem");
    await planWinTransition(as(U().sara), E1);
    const planned = await w.admin(`select * from fm1_transitions where container_id = '${C1!.id}'`);
    expect(planned).toHaveLength(1); expect(planned[0]).toMatchObject({ kind: "to_in_progress", state: "planned" });
    expect(drive.stop("moveItem")).toBe(before);                                             // never an unattended move
    expect((await cont(E1))!.location).toBe("enquiries");
    P1 = await w.proj("UAE-FM-0001", E1);
    const l1 = await linkProject(as(U().pm), P1);
    expect(l1).toMatchObject({ handled: true, result: { ok: true } });
    const c = (await cont(E1))!; expect(c.project_id).toBe(P1);
    const folder = c.item_id as string;
    expect(names(folder)).toEqual(["Project", "Sales"]);
    PROJ1 = (await child(folder, "Project"))!.id;
    expect(names(PROJ1)).toHaveLength(11);
    const ws = await w.admin(`select * from file_workspaces where scope_kind = 'project' and scope_id = '${P1}'`);
    expect(ws).toHaveLength(1); expect(ws[0]).toMatchObject({ root_item_id: PROJ1, path_key: `${c.recorded_path}/Project` });
    const n = drive.requests.filter((x: any) => x === "ensureFolder").length;
    expect(await linkProject(as(U().pm), P1)).toMatchObject({ handled: true, result: { ok: true } });
    expect(await w.admin(`select 1 from file_workspaces where scope_kind = 'project' and scope_id = '${P1}'`)).toHaveLength(1);
    expect(await w.admin(`select 1 from fm1_job_containers where opportunity_id = '${E1}'`)).toHaveLength(1);
    void n;
    expect(await walk(`Projects/${year}/UAE-FM-0001`)).toBeNull();                           // no legacy second workspace was created
    // each child has its OWN audience (what the owner set up); the move must not change them
    drive.setPermissions(SALES1, { entries: [{ kind: "group", id: "g-sales", roles: ["read", "write"] }] });
    drive.setPermissions(PROJ1, { entries: [{ kind: "group", id: "g-pm", roles: ["read", "write"] }] });
    await approve("sales_root", [{ kind: "group", id: "g-sales", roles: ["read", "write"] }]); await approve("project_root", [{ kind: "group", id: "g-pm", roles: ["read", "write"] }]);   // the owner reviewed both audiences and recorded them
    const v = await jobFolderView(as(U().pm), "project", P1);
    expect(v).toMatchObject({ mode: "container", state: "ready", winConfirmed: true, canPlan: true, openTransition: { state: "planned" } });   // the open PLAN is shown and the person can still start it (the dialog reads the same plan back: planning twice is one record)
    const plan = await planMoveCore(as(U().pm), c.id, "to_in_progress");
    expect(plan).toMatchObject({ ok: true, plan: { kind: "to_in_progress", toPath: `Projects in Progress/OPP-FM-0001 - Fictional Client - Fictional enquiry` } });
    // a person who is not the owner, a founder or the PM cannot confirm
    expect(await confirmAndRunMoveCore(as(U().eng), plan.plan!.transitionId, ALL)).toMatchObject({ ok: false });
    expect(drive.stop("moveItem")).toBe(before);
    const run = await confirmAndRunMoveCore(as(U().pm), plan.plan!.transitionId, ALL);
    expect(run).toMatchObject({ ok: true, state: "moved" });
    const after = (await cont(E1))!;
    expect(after).toMatchObject({ location: "in_progress", state: "ready", generation: 1, item_id: folder, recorded_path: "Projects in Progress/OPP-FM-0001 - Fictional Client - Fictional enquiry" });
    expect((await drive.getItem(folder))!.parentId).toBe((await walk("Projects in Progress")));
    expect((await w.admin(`select path_key from file_workspaces where scope_kind = 'project' and scope_id = '${P1}'`))[0]!.path_key).toBe("Projects in Progress/OPP-FM-0001 - Fictional Client - Fictional enquiry/Project");
    expect(await w.admin(`select root_item_id from file_workspaces where scope_kind = 'enquiry' and scope_id = '${E1}'`)).toEqual([{ root_item_id: SALES1 }]);
    expect(await audit(after.id, "transition_finished")).toBe(1);
  });

  it("I7. Open folder: each person gets only their own scope's child, on demand, nothing stored; a stranger and another company get nothing", async () => {
    needs("I1 and I6", ["SALES1", SALES1], ["PROJ1", PROJ1], ["P1 (the project)", P1]);
    const sales = await openFolderCore(as(U().sara), "enquiry", E1);
    expect(sales).toMatchObject({ ok: true, webUrl: `https://fake-sharepoint.test/open/${SALES1}` });
    const proj = await openFolderCore(as(U().pm), "project", P1);
    expect(proj).toMatchObject({ ok: true, webUrl: `https://fake-sharepoint.test/open/${PROJ1}` });
    const before = reqs();
    for (const u of [U().x2, U().outsider]) { const r = await openFolderCore(as(u), "enquiry", E1); expect(r.ok).toBe(false); expect(JSON.stringify(r)).not.toContain("fake-sharepoint"); }
    expect(reqs()).toBe(before);                                                             // denied before any cloud work
    await w.admin(`select fm1_boundary_clear('${w.CO}')`);
    expect(await openFolderCore(as(U().pm), "project", P1)).toMatchObject({ ok: false, code: "boundary" });
    await w.admin(`select fm1_boundary_attest('${w.CO}', 'Fictional Owner', 'checked again')`);
  });

  it("I8. two activations create ONLY their relevant folders; repeats create nothing; an unconfirmed activation makes nothing", async () => {
    needs("I6", ["P1 (the project)", P1], ["PROJ1", PROJ1]);
    const pm = U().pm;
    const act = async (key: string, title: string, sections: string[], langs: string[], released = true) => {
      const id = (await w.admin<{ id: string }>(`insert into proj_dp_items (project_id, item_key, title${released ? ", released_at, released_by" : ""}) values ('${P1}', '${key}', '${title}'${released ? `, now(), '${pm}'` : ""}) returning id`))[0]!.id;
      let n = 0; for (const s of sections) await w.admin(`insert into proj_dp_lines (project_id, item_id, line_key, section, description) values ('${P1}', '${id}', 'L${key}${n++}', '${s}', '${s === "content" ? "3D render of the stand" : s} work')`);
      for (const l of langs) await w.admin(`insert into proj_trk_item_langs (item_id, project_id, language, applicable) values ('${id}', '${P1}', '${l}', true)`);
      return id;
    };
    const A1 = await act("A1", "Welcome screen", ["content"], ["en", "ar"]);
    const A2 = await act("A2", "Power cabinet", ["hardware"], []);
    const A3 = await act("A3", "Not yet confirmed", ["hardware"], [], false);
    const r1 = await activationFolders(as(pm), P1, A1);
    expect(r1.ok).toBe(true);
    const acts = (await child(PROJ1, "Activations"))!.id;
    const a1 = (await child(acts, "01 Welcome screen"))!.id;
    expect(names(a1)).toEqual(expect.arrayContaining(["Brief", "Inputs", "3D"]));
    expect(names(a1)).not.toContain("Hardware");
    expect(names((await child(a1, "3D"))!.id)).toEqual(["AR", "EN"]);
    const r2 = await activationFolders(as(pm), P1, A2);
    expect(r2.ok).toBe(true);
    const a2 = (await child(acts, "02 Power cabinet"))!.id;
    expect(names(a2)).toEqual(["Hardware"]);
    const total = names(acts).length;
    const again = await activationFolders(as(pm), P1, A1);
    expect(again).toMatchObject({ ok: true, created: [] }); expect(names(acts).length).toBe(total);
    expect(await activationFolders(as(pm), P1, A3)).toMatchObject({ ok: false, code: "not_allowed" });
    expect(names(acts).length).toBe(total);
    expect(await w.admin(`select 1 from fm1_activation_folders where container_id = '${C1!.id}'`)).toHaveLength(2);
  });

  it("I9. an interrupted move (no reply, nothing done) holds file actions closed, then ONE guarded retry moves it; a lost reply after success is reconciled and never repeated", async () => {
    const E = await w.opp("OPP-FM-0006"); await prepareEnquiryContainer(as(U().sara), E); await w.win(E);
    const c = (await cont(E))!; const P = await w.proj("UAE-FM-0006", E); await linkProject(as(U().pm), P);
    const sales = (await w.admin(`select root_item_id r from file_workspaces where scope_kind = 'enquiry' and scope_id = '${E}'`))[0]!.r as string;
    const proj = (await w.admin(`select root_item_id r from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`))[0]!.r as string;
    drive.setPermissions(sales, { entries: [{ kind: "group", id: "g-sales", roles: ["read", "write"] }] }); drive.setPermissions(proj, { entries: [{ kind: "group", id: "g-pm", roles: ["read", "write"] }] });   // the audience the owner approved for each child
    const plan = await planMoveCore(as(U().pm), c.id, "to_in_progress");
    const m0 = drive.stop("moveItem");
    // the move gets no answer AND the read-back right after it is unreadable: nobody knows where the folder is, so the job is "moving" and file actions fail closed
    const origMove = drive.moveItem.bind(drive), origGet = drive.getItem.bind(drive); let tried = false, unreadable = false;
    drive.moveItem = async () => { tried = true; drive.requests.push("moveItem"); throw new CloudError("timeout", "no reply"); };
    drive.getItem = async (id: string) => { if (tried && !unreadable) { unreadable = true; throw new CloudError("timeout", "unreadable"); } return origGet(id); };
    const r1 = await confirmAndRunMoveCore(as(U().pm), plan.plan!.transitionId, ALL);
    drive.moveItem = origMove; drive.getItem = origGet;
    expect(r1).toMatchObject({ ok: false, state: "retry_later" });
    expect((await cont(E))!.state).toBe("moving");
    const wsId = (await w.admin(`select id from file_workspaces where scope_kind = 'enquiry' and scope_id = '${E}'`))[0]!.id as string;
    expect(await containerBlock(as(U().sara), wsId)).toMatch(/moving|being moved|moved/i);   // file actions fail closed meanwhile
    expect((await drive.getItem(c.item_id))!.parentId).not.toBe(await walk("Projects in Progress"));
    const early = await retryMoveCore(as(U().pm), plan.plan!.transitionId);                  // QA3: a second request inside the two-minute window of an open attempt waits and sends nothing
    expect(early).toMatchObject({ ok: false, state: "retry_later", code: "moving" }); expect(drive.stop("moveItem") - m0).toBe(1);
    await w.admin(`update fm1_transitions set state_at = now() - interval '3 minutes' where id = '${plan.plan!.transitionId}'`);   // nobody finished it for two minutes: the next caller owns the attempt
    const r2 = await retryMoveCore(as(U().pm), plan.plan!.transitionId);
    expect(r2).toMatchObject({ ok: true, state: "moved" });
    expect(drive.stop("moveItem") - m0).toBe(2);                                             // one failed attempt, ONE more move
    expect(await containerBlock(as(U().sara), wsId)).toBeNull();
    const r3 = await retryMoveCore(as(U().pm), plan.plan!.transitionId);
    expect(r3).toMatchObject({ ok: true }); expect(drive.stop("moveItem") - m0).toBe(2);      // retry after success: nothing is moved again
    // lost reply AFTER success, on the way back
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${P}'`);
    const plan2 = await planMoveCore(as(U().pm), c.id, "to_completed");
    expect(plan2.ok).toBe(true);
    // no requirement list exists for this project: the documents are UNCHECKED, so a person must confirm them (the confirmation below says so)
    drive.failNext({ op: "moveItem", kind: "timeout", times: 1, lostSuccess: true });
    const m1 = drive.stop("moveItem");
    expect(await confirmAndRunMoveCore(as(U().pm), plan2.plan!.transitionId, { ...ALL, documents: false })).toMatchObject({ ok: false });
    expect(drive.stop("moveItem")).toBe(m1);
    const r4 = await confirmAndRunMoveCore(as(U().pm), plan2.plan!.transitionId, ALL);
    expect(r4).toMatchObject({ ok: true, state: "moved" });
    expect(drive.stop("moveItem") - m1).toBe(1);
    expect((await cont(E))).toMatchObject({ location: "completed", recorded_path: `Completed Projects/${year}/OPP-FM-0006 - Fictional Client - Fictional enquiry`, generation: 2 });
    // reopen: the SAME folder comes back; identity and audit history are kept
    await w.admin(`update proj_projects set status = 'in_progress', completed_at = null where id = '${P}'`);
    const plan3 = await planMoveCore(as(U().pm), c.id, "return_to_in_progress");
    expect(await confirmAndRunMoveCore(as(U().pm), plan3.plan!.transitionId, ALL)).toMatchObject({ ok: true, state: "moved" });
    expect((await cont(E))).toMatchObject({ location: "in_progress", item_id: c.item_id, generation: 3 });
    expect(await audit(c.id, "transition_finished")).toBe(3);
  });

  it("I10. a lost enquiry (win reopened, no project) returns to Enquiries/<year> by the same id (the year folder is the parent)", async () => {
    const E = await w.opp("OPP-FM-0007"); await prepareEnquiryContainer(as(U().sara), E); await w.win(E);
    const c = (await cont(E))!;
    drive.setPermissions((await w.admin(`select root_item_id r from file_workspaces where scope_kind = 'enquiry' and scope_id = '${E}'`))[0]!.r as string, { entries: [{ kind: "group", id: "g-sales", roles: ["read", "write"] }] });
    const p1 = await planMoveCore(as(U().sara), c.id, "to_in_progress");
    expect(await confirmAndRunMoveCore(as(U().sara), p1.plan!.transitionId, ALL)).toMatchObject({ ok: true, state: "moved" });
    await w.admin(`update crm_closures set reopened_at = now(), reopened_by = '${U().sara}', reopen_reason = 'Client went elsewhere' where opportunity_id = '${E}'`);
    const p2 = await planMoveCore(as(U().sara), c.id, "return_to_enquiries");
    expect(p2).toMatchObject({ ok: true, plan: { toPath: `Enquiries/${year}/OPP-FM-0007 - Fictional Client - Fictional enquiry` } });
    expect(await confirmAndRunMoveCore(as(U().sara), p2.plan!.transitionId, ALL)).toMatchObject({ ok: true, state: "moved" });
    expect((await cont(E))).toMatchObject({ location: "enquiries", item_id: c.item_id, state: "ready" });
    expect((await drive.getItem(c.item_id))!.parentId).toBe(await walk(`Enquiries/${year}`));
  });

  it("I11. an externally renamed folder is held for review (never healed); a manager accepts it where it is, with the old and new evidence kept", async () => {
    const E = await w.opp("OPP-FM-0008"); await prepareEnquiryContainer(as(U().sara), E); await w.win(E);
    const c = (await cont(E))!;
    const items = (drive.items as Map<string, { item: { name: string } }>); items.get(c.item_id)!.item.name = "OPP-FM-0008 - Renamed in Explorer";
    const plan = await planMoveCore(as(U().sara), c.id, "to_in_progress");
    const m = drive.stop("moveItem");
    const r = await confirmAndRunMoveCore(as(U().sara), plan.plan!.transitionId, ALL);
    expect(r).toMatchObject({ ok: false, code: "renamed" }); expect(drive.stop("moveItem")).toBe(m);
    expect((await cont(E))!.state).toBe("needs_review");
    expect(await reconcileContainerCore(as(U().sara), c.id, ALL)).toMatchObject({ ok: false, code: "not_allowed" });   // the owner of the enquiry is not a manager of the job folder
    const ok = await reconcileContainerCore(as(U().jz), c.id, ALL);
    expect(ok.ok).toBe(true);
    expect((await cont(E))).toMatchObject({ state: "ready", recorded_path: `Enquiries/${year}/OPP-FM-0008 - Renamed in Explorer` });
    expect(await audit(c.id, "container_reconciled")).toBe(1);
  });

  it("I12. permission loss and cross-company denial: nothing reaches the cloud; a removed pilot member, a non-manager and another company are all refused", async () => {
    const before = reqs();
    const c = (await cont(E1))!;
    expect(await planMoveCore(as(U().x2), c.id, "to_completed")).toMatchObject({ ok: false, code: "not_allowed" });
    expect(await confirmAndRunMoveCore(as(U().x2), "00000000-0000-4000-8000-000000000001", ALL)).toMatchObject({ ok: false });
    expect(await jobFolderView(as(U().x2), "enquiry", E1)).toMatchObject({ mode: "failed" });          // cannot be read: says so, never "empty"
    expect(await planMoveCore(as(U().mem), c.id, "to_completed")).toMatchObject({ ok: false });
    expect(reqs()).toBe(before);
    await w.admin(`update file_pilot_participants set removed_at = now() where user_id = '${U().sara}'`);
    expect(await prepareEnquiryContainer(as(U().sara), E1)).toMatchObject({ handled: false });
    expect(await jobFolderView(as(U().sara), "enquiry", E1)).toMatchObject({ mode: "off" });
    expect(reqs()).toBe(before);
    await w.admin(`update file_pilot_participants set removed_at = null where user_id = '${U().sara}'`);
  });

  // ===== FM2 ========================================================================================================================================================
  it("I13. FM2 seed: the standard Sales list is backed by the enquiry's own checklist rows; a repeat adds nothing and keeps manual edits", async () => {
    expect((await seedRequirements({ scope: "enquiry", scopeId: E1 })).error).toBeTruthy();   // no signed-in person yet: refused, nothing written
    expect(await w.admin(`select 1 from crm_file_requests where opportunity_id = '${E1}'`)).toHaveLength(0);
    state.user = U().sara;
    const first = await seedRequirements({ scope: "enquiry", scopeId: E1 });
    expect(first).toMatchObject({ error: null, seeded: 7 });
    expect(await w.admin(`select 1 from crm_file_requests where opportunity_id = '${E1}'`)).toHaveLength(7);
    expect(await w.admin(`select 1 from fm2_items where scope_id = '${E1}' and source_kind = 'crm_request' and external`)).toHaveLength(7);
    expect(await seedRequirements({ scope: "enquiry", scopeId: E1 })).toMatchObject({ error: null, seeded: 0 });
    expect(await w.admin(`select 1 from crm_file_requests where opportunity_id = '${E1}'`)).toHaveLength(7);
    const list = await loadFm2Items("enquiry", E1);
    expect(list.kind).toBe("ok");
    if (list.kind !== "ok") return;
    expect(list.total).toBe(7); expect(list.items.every((i: any) => i.status === "awaiting_client" && i.scope === "enquiry")).toBe(true);
    expect(list.counts.no_due_date).toBe(7);                                                 // missing deadlines are surfaced, never invented
  });

  it("I14. assign owner and due date (Dubai calendar day); overdue is derived from the company-local date; a stale screen is refused; a non-manager cannot assign", async () => {
    state.user = U().sara;
    const l0 = await loadFm2Items("enquiry", E1); if (l0.kind !== "ok") throw new Error("list");
    const it = l0.items[0]!;
    const yesterday = await dayOffset(-1), today = await dayOffset(0);
    expect(await assignItem({ scope: "enquiry", scopeId: E1, itemId: it.id, expectedRevision: it.revision, ownerId: U().bob, due: yesterday })).toEqual({ error: null });
    const l1 = await loadFm2Items("enquiry", E1); if (l1.kind !== "ok") throw new Error("list");
    const a = l1.items.find((x: any) => x.id === it.id)!;
    expect(a).toMatchObject({ ownerId: U().bob, due: yesterday, revision: it.revision + 1 }); expect(a.exceptions).toContain("overdue");
    expect(await assignItem({ scope: "enquiry", scopeId: E1, itemId: it.id, expectedRevision: it.revision, due: today })).toMatchObject({ error: expect.stringMatching(/changed by someone else/) });
    expect(await assignItem({ scope: "enquiry", scopeId: E1, itemId: it.id, expectedRevision: a.revision, due: today })).toEqual({ error: null });
    const l2 = await loadFm2Items("enquiry", E1); if (l2.kind !== "ok") throw new Error("list");
    expect(l2.items.find((x: any) => x.id === it.id)!.exceptions).not.toContain("overdue");     // due today is not overdue
    state.user = U().bob;                                                                    // a Sales member who is not the enquiry's owner
    expect(await assignItem({ scope: "enquiry", scopeId: E1, itemId: it.id, expectedRevision: a.revision + 1, due: yesterday })).toMatchObject({ error: expect.any(String) });
    expect((await w.admin(`select due_date::text d from fm2_items where id = '${it.id}'`))[0]!.d).toBe(today);
  });

  it("I15. project items: seed (activation items for the confirmed activations and their languages), assign, attach, outcome; a restricted or foreign file is refused", async () => {
    state.user = U().pm;
    const s = await seedRequirements({ scope: "project", scopeId: P1 });
    expect(s.error).toBeNull(); expect(s.seeded).toBeGreaterThan(3);
    const l = await loadFm2Items("project", P1); if (l.kind !== "ok") throw new Error("list");
    expect(l.items.every((i: any) => i.scope === "project")).toBe(true);
    const langItems = l.items.filter((i: any) => i.language); expect(langItems.map((i: any) => i.language).sort().join()).toMatch(/ar.*en/);
    expect(l.items.some((i: any) => i.activationItemId !== null && i.category === "editable_source" && i.language === "en")).toBe(true);
    expect(await w.admin(`select 1 from fm2_items where scope_id = '${P1}' and category = 'final_export' and language = 'en' and label = 'Final export'`)).toHaveLength(1);
    expect((await seedRequirements({ scope: "project", scopeId: P1 })).seeded).toBe(0);
    const target = l.items.find((i: any) => i.category === "install_evidence")!;
    expect(await assignItem({ scope: "project", scopeId: P1, itemId: target.id, expectedRevision: target.revision, ownerId: U().eng, due: await dayOffset(10), stage: "delivery" })).toEqual({ error: null });
    const file = (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${P1}', 'link', 'Install photos', 'https://example.test/p', '${U().eng}') returning id`))[0]!.id;
    const restricted = (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, restricted, uploaded_by) values ('${P1}', 'link', 'Private', 'https://example.test/r', true, '${U().pm}') returning id`))[0]!.id;
    state.user = U().eng;                                                                    // the assignee attaches their own file
    const cur = (await loadFm2Items("project", P1)); if (cur.kind !== "ok") throw new Error("list");
    const t1 = cur.items.find((i: any) => i.id === target.id)!;
    expect(t1.allowed).toContain("attach"); expect(t1.allowed).not.toContain("assign");
    expect(await attachItemFile({ scope: "project", scopeId: P1, itemId: target.id, expectedRevision: t1.revision, fileId: restricted })).toMatchObject({ error: expect.any(String) });
    expect(await attachItemFile({ scope: "project", scopeId: P1, itemId: target.id, expectedRevision: t1.revision, fileId: file })).toEqual({ error: null });
    const after = (await loadFm2Items("project", P1)); if (after.kind !== "ok") throw new Error("list");
    expect(after.items.find((i: any) => i.id === target.id)).toMatchObject({ status: "received", health: "not_cloud" });
    // the assignee cannot waive their own item
    const other = after.items.find((i: any) => i.category === "completion_evidence")!;
    state.user = U().pm; expect(await assignItem({ scope: "project", scopeId: P1, itemId: other.id, expectedRevision: other.revision, ownerId: U().eng })).toEqual({ error: null });
    state.user = U().eng;
    const o2 = (await loadFm2Items("project", P1)); if (o2.kind !== "ok") throw new Error("list");
    const mine = o2.items.find((i: any) => i.id === other.id)!;
    expect(await setItemOutcome({ scope: "project", scopeId: P1, itemId: other.id, expectedRevision: mine.revision, outcome: "not_applicable", reason: "not needed" })).toMatchObject({ error: expect.any(String) });
  });

  it("I16. exceptions: the owner asks, they cannot decide it, the requester-manager cannot decide it, another manager can; the approved exception makes the item not applicable with its reason", async () => {
    const l = await loadFm2Items("project", P1, undefined, as(U().pm)); if (l.kind !== "ok") throw new Error("list");
    const it = l.items.find((i: any) => i.category === "completion_evidence")!;      // owned by eng
    state.user = U().eng;
    expect(await requestException({ scope: "project", scopeId: P1, itemId: it.id, expectedRevision: it.revision, kind: "not_applicable", reason: "Client signs on paper" })).toEqual({ error: null });
    expect(await decideException({ scope: "project", scopeId: P1, itemId: it.id, approve: true })).toMatchObject({ error: expect.any(String) });      // self-bypass
    state.user = U().jz;
    const seen = (await loadFm2Items("project", P1)); if (seen.kind !== "ok") throw new Error("list");
    expect(seen.items.find((i: any) => i.id === it.id)!.exceptions).toContain("exception_pending_review");
    expect(seen.items.find((i: any) => i.id === it.id)!.allowed).toContain("decide_exception");
    expect(await decideException({ scope: "project", scopeId: P1, itemId: it.id, approve: true })).toEqual({ error: null });
    const done = (await loadFm2Items("project", P1)); if (done.kind !== "ok") throw new Error("list");
    expect(done.items.find((i: any) => i.id === it.id)).toMatchObject({ status: "not_applicable", reason: "Client signs on paper" });
    expect(await w.admin(`select 1 from fm2_audit where item_id = '${it.id}' and event in ('exception_requested', 'exception_decided', 'outcome_set')`)).toHaveLength(3);
    // a manager who asks for an exception cannot decide it either
    const other = done.items.find((i: any) => i.category === "final_export" && !i.language && !i.activationItemId)!;
    state.user = U().pm;
    expect(await requestException({ scope: "project", scopeId: P1, itemId: other.id, expectedRevision: other.revision, kind: "missing_accepted", reason: "Client never sent it" })).toEqual({ error: null });
    expect(await decideException({ scope: "project", scopeId: P1, itemId: other.id, approve: true })).toMatchObject({ error: expect.any(String) });
    state.user = U().jz; expect(await decideException({ scope: "project", scopeId: P1, itemId: other.id, approve: false, reason: "Chase the client first" })).toEqual({ error: null });
  });

  it("I17. a deactivated owner: the item routes to management at once, the person can no longer act, the name stays for attribution, My Work lists it for a manager", async () => {
    const l = await loadFm2Items("project", P1, undefined, as(U().pm)); if (l.kind !== "ok") throw new Error("list");
    const it = l.items.find((i: any) => i.category === "technical_file" && i.activationItemId)!;
    state.user = U().pm;
    expect(await assignItem({ scope: "project", scopeId: P1, itemId: it.id, expectedRevision: it.revision, ownerId: U().mem, due: await dayOffset(5) })).toEqual({ error: null });
    await w.admin(`update proj_project_members set removed_at = now() where project_id = '${P1}' and user_id = '${U().mem}'`);
    const l2 = await loadFm2Items("project", P1, undefined, as(U().pm)); if (l2.kind !== "ok") throw new Error("list");
    const a = l2.items.find((i: any) => i.id === it.id)!;
    expect(a.exceptions).toContain("owner_unavailable"); expect(a.ownerName).toBeTruthy(); expect(a.ownerId).toBe(U().mem);
    const mine = await loadFm2MyWork({ limit: 50 }, as(U().pm)); if (mine.kind !== "ok") throw new Error("my work");
    expect(mine.items.some((i: any) => i.id === it.id)).toBe(true);
    state.user = U().mem;
    expect(await attachItemFile({ scope: "project", scopeId: P1, itemId: it.id, expectedRevision: a.revision, fileId: "00000000-0000-4000-8000-0000000000aa" })).toMatchObject({ error: expect.any(String) });
    const gone = await loadFm2MyWork({ limit: 50 }, as(U().mem));
    expect(gone.kind === "ok" ? gone.items.some((i: any) => i.id === it.id) : true).toBe(false); // whatever it says, it does not offer them work they can no longer do
    await w.admin(`update proj_project_members set removed_at = null where project_id = '${P1}' and user_id = '${U().mem}'`);
  });

  it("I18. completion: blocked while required documents are open (nothing moves), then moves after received or approved exceptions; delivery, documentation and readiness are separate facts", async () => {
    needs("I1 and I6", ["E1", E1], ["P1", P1], ["the container C1", C1]); expect((await cont(E1))!.location, "SETUP (not a product result): I6 should have left the job folder in Projects in Progress").toBe("in_progress");
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${P1}'`);
    const delivery = await loadFm2Delivery(P1, as(U().pm));
    expect(delivery).toMatchObject({ kind: "ok" }); expect(deliveryText(delivery)).toMatch(/deliverable/);
    const c = (await cont(E1))!;
    const plan = await planMoveCore(as(U().pm), c.id, "to_completed");
    expect(plan.ok).toBe(true);
    const m = drive.stop("moveItem");
    const blocked = await confirmAndRunMoveCore(as(U().pm), plan.plan!.transitionId, ALL);
    expect(blocked).toMatchObject({ ok: false, code: "pending_work" }); expect(drive.stop("moveItem")).toBe(m);
    // resolve every delivery/completion item: received file or approved exception
    state.user = U().jz;
    const l = await loadFm2Items("project", P1, undefined, as(U().jz)); if (l.kind !== "ok") throw new Error("list");
    const open = l.items.filter((i: any) => i.category !== "marketing_review" && (["delivery", "completion"].includes(i.stage) || ["editable_source", "approval", "final_export", "install_evidence", "completion_evidence"].includes(i.category)) && ["pending", "awaiting_client", "missing"].includes(i.status));   // QA2: the required evidence is by category as well as by stage
    expect(open.length).toBeGreaterThan(0);
    const f = (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${P1}', 'link', 'Final', 'https://example.test/f', '${U().pm}') returning id`))[0]!.id;
    for (const [n, i] of open.entries()) {
      if (n % 2 === 0) expect(await attachItemFile({ scope: "project", scopeId: P1, itemId: i.id, expectedRevision: i.revision, fileId: f })).toEqual({ error: null });
      else { state.user = U().pm; expect(await requestException({ scope: "project", scopeId: P1, itemId: i.id, expectedRevision: i.revision, kind: "not_applicable", reason: "Not part of this job" })).toEqual({ error: null }); state.user = U().jz; expect(await decideException({ scope: "project", scopeId: P1, itemId: i.id, approve: true })).toEqual({ error: null }); }
    }
    const gate = (await w.admin(`select 1 from fm2_items where scope_id = '${P1}'`)).length;
    expect(gate).toBeGreaterThan(0);
    const ok = await confirmAndRunMoveCore(as(U().pm), plan.plan!.transitionId, ALL);
    expect(ok).toMatchObject({ ok: true, state: "moved" });
    expect(await cont(E1)).toMatchObject({ location: "completed", recorded_path: `Completed Projects/${year}/OPP-FM-0001 - Fictional Client - Fictional enquiry`, item_id: c.item_id });
  });

  it("I19. minimal marketing hand-off: only the named cleared files, to an eligible member; a restricted file is refused and nothing is created for it", async () => {
    const cleared = (await w.admin<{ id: string }>(`select id from proj_files where project_id = '${P1}' and not restricted limit 1`))[0]!.id;
    const restricted = (await w.admin<{ id: string }>(`select id from proj_files where project_id = '${P1}' and restricted limit 1`))[0]!.id;
    state.user = U().pm;
    expect(await openMarketingHandoff({ projectId: P1, fileIds: [restricted], ownerId: U().mkt })).toMatchObject({ error: expect.any(String) });
    expect(await w.admin(`select 1 from fm2_items where scope_id = '${P1}' and category = 'marketing_review'`)).toHaveLength(0);
    expect(await openMarketingHandoff({ projectId: P1, fileIds: [cleared], ownerId: U().mkt })).toEqual({ error: null });
    expect(await openMarketingHandoff({ projectId: P1, fileIds: [cleared], ownerId: U().mkt })).toEqual({ error: null });
    expect(await w.admin(`select 1 from fm2_items where scope_id = '${P1}' and category = 'marketing_review'`)).toHaveLength(1);
    state.user = U().eng; expect(await openMarketingHandoff({ projectId: P1, fileIds: [cleared], ownerId: U().mkt })).toMatchObject({ error: expect.any(String) });
  });

  it("I20. the reviewer notice for an unknown or unreadable submission says it could not be checked (never 'same'); an unknown id is not 'off'", async () => {
    state.user = U().pm;
    expect(await getReviewerNotice("00000000-0000-4000-8000-0000000000bb")).toEqual({ kind: "failed" });
  });

  it("I21. feature OFF regression: switched-off company, absent settings rows and a person without a pilot all behave as before (nothing new shown, zero cloud calls)", async () => {
    const before = reqs();
    await w.admin(`select fm2_settings_set('${w.CO}', false)`);
    expect(await loadFm2Items("project", P1, undefined, as(U().pm))).toEqual({ kind: "off" });
    expect(await loadFm2MyWork({ limit: 10 }, as(U().pm))).toMatchObject({ kind: "off" });
    expect(await loadFm2Delivery(P1, as(U().pm))).toEqual({ kind: "off" });
    await w.admin(`select fm2_settings_set('${w.CO}', true)`);
    await w.admin(`select fm1_settings_set('${w.CO}', false, false)`);
    const E = await w.opp("OPP-FM-0099");
    expect(await prepareEnquiryContainer(as(U().sara), E)).toMatchObject({ handled: false });
    expect(await jobFolderView(as(U().pm), "project", P1)).toMatchObject({ mode: "off" });
    expect(await containerBlock(as(U().pm), (await w.admin(`select id from file_workspaces where scope_kind = 'project' and scope_id = '${P1}'`))[0]!.id as string)).toBeNull();   // an already-bound job workspace is not frozen by the switch
    expect(await w.admin(`select 1 from fm1_job_containers where opportunity_id = '${E}'`)).toHaveLength(0);
    expect(reqs()).toBe(before);
    await w.admin(`select fm1_settings_set('${w.CO}', true, true)`);
   
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Row 92 NOT installed: the database before this migration. Every FM entry point behaves exactly as before (silent off, zero cloud calls, no throw).
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe("FM integration: row 92 absent (database as it is today)", () => {
  const db = new RlsTestDatabase();
  let w: World; let pool: Pool;
  beforeAll(async () => {
    process.env.M365_LOCAL_TEST_ADAPTER = "1"; process.env.M365_FILES_ENABLED = "1";
    process.env.M365_TENANT_ID = T; process.env.M365_SITE_ID = S; process.env.M365_DRIVE_ID = D; process.env.M365_CLIENT_ID = "client-fictional";
    await loadApp();
    await db.setupBefore("20270126000400_microsoft_folder_lifecycle_and_file_accountability.sql");
    const u = new URL(process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres"); u.pathname = `/${db.dbName}`;
    pool = new Pool({ connectionString: u.toString() });
    state.make = (role, user) => makeClient(pool, role, user);
    w = await buildWorld(db);
  }, 240_000);
  afterAll(async () => { await pool?.end(); await db.teardown(); });

  it("J1. without the functions: FM1 is silent (legacy route), FM2 is off, file actions are not frozen, and no cloud call is made", async () => {
    (globalThis as any).__localFakeDrive = undefined;
    const drive = localTestCloud(D);
    await w.admin(`update file_integration_settings set working_root_ref = '${drive.rootId}', protected_root_ref = '${drive.protectedRootId}' where company_id = '${w.CO}'`);
    const E = await w.opp("OPP-OLD-0001"); const P = await w.proj("UAE-OLD-0001", E);
    const me = makeClient(pool, "authenticated", w.U.sara) as never; const pm = makeClient(pool, "authenticated", w.U.pm) as never;
    const before = drive.requests.length;
    // QA4: with no statement that this is a pre-92 database, the very same cache misses are UNCERTAIN: nothing is created and no folder is opened
    delete process.env.FM1_SCHEMA_PRE92;
    expect(await jobFolderView(pm, "project", P)).not.toEqual({ mode: "off" });
    expect(await openFolderCore(pm, "project", P)).toMatchObject({ ok: false }); expect(drive.requests.length).toBe(before);
    process.env.FM1_SCHEMA_PRE92 = "1";                                                                    // the deployment declares the pre-92 schema: legacy as before
    expect(await prepareEnquiryContainer(me, E)).toMatchObject({ handled: false });
    expect(await linkProject(pm, P)).toMatchObject({ handled: false });
    expect(await jobFolderView(pm, "project", P)).toEqual({ mode: "off" });
    expect(await openFolderCore(pm, "project", P)).toMatchObject({ ok: false, legacy: true });
    expect(await loadFm2Items("project", P, undefined, pm)).toEqual({ kind: "off" });
    expect(await loadFm2MyWork({ limit: 5 }, pm)).toEqual({ kind: "off" });
    expect(await loadFm2Delivery(P, pm)).toEqual({ kind: "off" });
    expect(await containerBlock(pm, "00000000-0000-4000-8000-000000000009")).toBeNull();
    expect(drive.requests.length).toBe(before);
    delete process.env.FM1_SCHEMA_PRE92;
  });
});
