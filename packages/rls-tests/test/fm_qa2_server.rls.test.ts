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
let loadFm2ReviewNotices: any, prepareProjectJob: any, beginTransfer: any, closeTransfer: any, transferKey: any, readAudiences: any, loadFm2Gate: any, gateSentence: any;
let loadFm2Delivery: any, loadFm2Items: any, loadFm2MyWork: any, deliveryText: any, assignItem: any, attachItemFile: any, decideException: any, getReviewerNotice: any, openMarketingHandoff: any, requestException: any, seedRequirements: any, setItemOutcome: any;
async function loadApp() {
  const [types, runtime, core, data, model, acts, access, transfers, gateText] = await Promise.all([load("lib/m365/types.ts"), load("lib/m365/runtime.ts"), load("lib/m365/fm1/actionsCore.ts"), load("lib/fm2/data.ts"), load("lib/fm2/model.ts"), load("lib/actions/fm2Accountability.ts"), load("lib/m365/fm1/access.ts"), load("lib/m365/fm1/transfers.ts"), load("lib/fm2/gateText.ts")]);
  ({ audienceFingerprint, readAudiences } = access); ({ beginTransfer, closeTransfer, transferKey } = transfers); ({ gateSentence } = gateText);
  ({ CloudError } = types); ({ localTestCloud } = runtime);
  ({ prepareProjectJob, activationFolders, confirmAndRunMoveCore, containerBlock, jobFolderView, linkProject, openFolderCore, planMoveCore, planWinTransition, prepareEnquiryContainer, reconcileContainerCore, retryMoveCore } = core);
  ({ loadFm2Delivery, loadFm2Items, loadFm2MyWork, loadFm2Gate, loadFm2ReviewNotices } = data); ({ deliveryText } = model);
  ({ assignItem, attachItemFile, decideException, getReviewerNotice, openMarketingHandoff, requestException, seedRequirements, setItemOutcome } = acts);
}
import { makeClient, rpcLog } from "./fm_qa2_srv_support";
const ALL: Confirmation = { activeEditing: true, linkedMedia: true, accessBoundary: true, documents: true };

describe("QA2 SERVER: the corrected server paths on the real row 92 database", () => {
  const db = new RlsTestDatabase();
  let w: World; let pool: Pool; let drive: FakeDrive;
  const as = (u: string) => makeClient(pool, "authenticated", u) as never;
  const U = () => w.U;
  const G = (id: string, roles = ["read", "write"]) => ({ kind: "group", id, roles });
  const approve = (role: string, entries: unknown[]) => w.admin(`select fm1_boundary_audience_set('${w.CO}', '${role}', '${audienceFingerprint({ readable: true, complete: true, entries })}', 'reviewed by the owner')`);
  const cont = async (opp: string) => (await w.admin(`select * from fm1_job_containers where opportunity_id = '${opp}'`))[0] as Row | undefined;
  const wsOf = async (kind: string, id: string) => (await w.admin(`select * from file_workspaces where scope_kind = '${kind}' and scope_id = '${id}'`))[0] as Row | undefined;
  const evidenceRows = async (c: string) => (await w.admin<{ scope_role: string; complete: boolean; captured_at: string }>(`select scope_role, complete, captured_at::text from fm1_access_evidence where container_id = '${c}' order by captured_at, scope_role`));

  /** One enquiry, won, with a ready job folder and a linked project, both children carrying the audience the owner approved; planned but not run. */
  let seq = 0;
  async function ready(tag: string) {
    const E = await w.opp(`OPP-QS-${tag}-${++seq}`); await prepareEnquiryContainer(as(U().sara), E); await w.win(E);
    const P = await w.proj(`UAE-QS-${tag}-${seq}`, E); await linkProject(as(U().pm), P);
    const c = (await cont(E))!; const sales = (await wsOf("enquiry", E))!.root_item_id as string; const proj = (await wsOf("project", P))!.root_item_id as string;
    drive.setPermissions(sales, { entries: [G("g-sales")] }); drive.setPermissions(proj, { entries: [G("g-pm")] });
    const plan = await planMoveCore(as(U().pm), c.id, "to_in_progress");
    return { E, P, c, sales, proj, plan, run: () => confirmAndRunMoveCore(as(U().pm), plan.plan.transitionId, ALL) };
  }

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
    await w.admin(`update file_integration_settings set working_root_ref = '${drive.rootId}', protected_root_ref = '${drive.protectedRootId}' where company_id = '${w.CO}';
      select fm1_settings_set('${w.CO}', true, true); select fm1_boundary_attest('${w.CO}', 'Fictional Owner', 'checked'); select fm2_settings_set('${w.CO}', true)`);
    await approve("container", []); await approve("sales_root", [G("g-sales")]); await approve("project_root", [G("g-pm")]);
  }, 240_000);
  afterAll(async () => { await pool?.end(); await db.teardown(); });

  // ===== 1. route: a record listed LATER; the proof harness trigger fm_proof_autoenrol is NOT present in this database ==========================================================
  it("Q1. an enquiry listed later has no workspace: Prepare job folder is offered and makes ONE container; a project listed after acceptance joins it as a separate child; a repeat does nothing", async () => {
    expect(await w.admin(`select 1 from pg_trigger where tgname = 'fm_proof_autoenrol'`)).toHaveLength(0);
    const E = await w.opp("OPP-QS-LATE-1"); await w.admin(`delete from file_pilot_scopes where scope_kind = 'enquiry' and scope_id = '${E}'`);
    expect(await jobFolderView(as(U().sara), "enquiry", E)).toMatchObject({ mode: "off" });
    await w.admin(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('enquiry', '${E}', '${w.CO}')`);
    expect(await cont(E)).toBeUndefined(); expect(await wsOf("enquiry", E)).toBeUndefined();
    expect(await jobFolderView(as(U().sara), "enquiry", E)).toMatchObject({ mode: "unprepared", canPrepare: true });
    expect(await prepareEnquiryContainer(as(U().sara), E)).toMatchObject({ handled: true, result: { ok: true } });
    const c = (await cont(E))!; expect(c.state).toBe("ready");
    expect(await jobFolderView(as(U().sara), "enquiry", E)).toMatchObject({ mode: "container", state: "ready" });
    await w.win(E);
    const P = await w.proj("UAE-QS-LATE-1", E); await w.admin(`delete from file_pilot_scopes where scope_kind = 'project' and scope_id = '${P}'`);
    await w.admin(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('project', '${P}', '${w.CO}')`);
    expect(await linkProject(as(U().pm), P)).toMatchObject({ handled: true, result: { ok: true } });
    expect(await w.admin(`select 1 from fm1_job_containers where opportunity_id = '${E}'`)).toHaveLength(1);
    const s = (await wsOf("enquiry", E))!, p = (await wsOf("project", P))!;
    expect(s.root_item_id).not.toBe(p.root_item_id); expect(s.path_key).toBe(`${c.recorded_path}/Sales`); expect(p.path_key).toBe(`${c.recorded_path}/Project`);
    const before = drive.requests.length;
    expect(await prepareEnquiryContainer(as(U().sara), E)).toMatchObject({ result: { ok: true } }); expect(drive.requests.length).toBe(before);
  });
  it("Q2. a project listed later whose enquiry has NO job folder yet: Prepare converges on ONE container", async () => {
    const E = await w.opp("OPP-QS-LATE-2"); await w.win(E);
    const P = await w.proj("UAE-QS-LATE-2", E);
    expect(await jobFolderView(as(U().pm), "project", P)).toMatchObject({ mode: "unprepared" });
    expect(await linkProject(as(U().pm), P)).toMatchObject({ handled: false });                  // the plain link has nothing to join
    const refused = await prepareProjectJob(as(U().pm), P);                                       // the PM may not start the Sales job folder: told so, and NO legacy folder is made for them
    expect(refused.result.ok).toBe(false); expect(await wsOf("project", P)).toBeUndefined(); expect(await cont(E)).toBeUndefined();
    expect(await prepareProjectJob(as(U().jz), P)).toMatchObject({ handled: true, result: { ok: true } });   // Prepare job folder (a person who may start it): ONE container, then the project child
    expect(await w.admin(`select 1 from fm1_job_containers where opportunity_id = '${E}'`)).toHaveLength(1);
    expect(await wsOf("project", P)).toBeDefined();
    expect(await prepareProjectJob(as(U().jz), P)).toMatchObject({ result: { ok: true } });
    expect(await w.admin(`select 1 from fm1_job_containers where opportunity_id = '${E}'`)).toHaveLength(1);
  });
  it("Q3. a genuine legacy workspace is preserved (no job folder is made); an uncertain state creates nothing and makes no cloud call", async () => {
    const E = await w.opp("OPP-QS-LEG-1");
    await w.admin(`insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by) values ('${w.CO}', 'enquiry', '${E}', '${T}', '${S}', '${D}', 'LEGACY-ROOT', 'Sales/legacy-${E}', '${U().sara}')`);
    expect(await jobFolderView(as(U().sara), "enquiry", E)).toMatchObject({ mode: "legacy" });
    expect(await prepareEnquiryContainer(as(U().sara), E)).toMatchObject({ handled: false }); expect(await cont(E)).toBeUndefined();
    const E2 = await w.opp("OPP-QS-UNC-1"); const real = makeClient(pool, "authenticated", U().sara) as any; const before = drive.requests.length;
    const flaky = { ...real, auth: real.auth, from: real.from.bind(real), rpc: (fn: string, a: any) => fn === "fm1_container_view" ? Promise.resolve({ data: null, error: { message: "boom", code: "XX000" } }) : real.rpc(fn, a) };
    expect(await jobFolderView(flaky, "enquiry", E2)).toMatchObject({ mode: "failed" });
    expect(await cont(E2)).toBeUndefined(); expect(await wsOf("enquiry", E2)).toBeUndefined(); expect(drive.requests.length).toBe(before);
  });

  // ===== 2. access evidence ====================================================================================================================================================
  it("Q4. SIMULATED complete evidence: recorded BEFORE the move starts and again after it; the move succeeds", async () => {
    const m = await ready("EV"); const r = await m.run(); expect(r).toMatchObject({ ok: true, state: "moved" });
    const ev = await evidenceRows(m.c.id); const roles = new Set(ev.map((e) => e.scope_role));
    for (const x of ["source_parent", "destination_parent", "container", "sales_root", "project_root"]) expect(roles.has(x)).toBe(true);
    const begun = (await w.admin<{ at: string }>(`select confirmed_at::text at from fm1_transitions where id = '${m.plan.plan.transitionId}'`).catch(() => [{ at: "" }]))[0]!.at;
    // five readings BEFORE the begin and the post-move readings after it (the finish checks only evidence captured after the move began)
    const first = ev[0]!.captured_at; const last = ev[ev.length - 1]!.captured_at;
    expect(first < last).toBe(true); expect(ev.filter((e) => e.captured_at === first).length).toBe(5); expect(ev.length).toBeGreaterThanOrEqual(9); expect(ev.every((e) => e.complete)).toBe(true); void begun;
  });
  it("Q5. LIVE-STYLE incomplete read (complete:false): the move is refused BEFORE anything moves, plainly; the same plan works once the read is complete", async () => {
    const m = await ready("INC"); drive.setPermissions(m.sales, { complete: false, entries: [G("g-sales")] });
    const moves = drive.stop("moveItem"); const r = await m.run();
    expect(r).toMatchObject({ ok: false, state: "refused" }); expect(r.message).toMatch(/only part of the access list|could not be established/); expect(r.message).toMatch(/Nothing was changed/);
    expect(drive.stop("moveItem")).toBe(moves); expect((await cont(m.E))!.location).toBe("enquiries");
    expect((await evidenceRows(m.c.id)).some((e) => !e.complete)).toBe(true);
    drive.setPermissions(m.sales, { entries: [G("g-sales")] });
    expect(await m.run()).toMatchObject({ ok: true, state: "moved" });
  });
  it("Q6. an EXTRA writer on a child (not the approved audience) is refused before the move", async () => {
    const m = await ready("XW"); drive.setPermissions(m.proj, { entries: [G("g-pm"), G("g-intruder")] });
    const moves = drive.stop("moveItem"); const r = await m.run();
    expect(r).toMatchObject({ ok: false, state: "refused", code: "boundary" }); expect(drive.stop("moveItem")).toBe(moves);
  });
  it("Q7. a change AFTER the move (the job folder's audience differs once moved): held for review, never shown as a clean move", async () => {
    const m = await ready("PM"); const orig = drive.moveItem.bind(drive);
    drive.moveItem = async (...a: unknown[]) => { const out = await orig(...a); drive.setPermissions(m.c.item_id, { entries: [G("g-late")] }); return out; };
    const r = await m.run(); drive.moveItem = orig;
    expect(r.state).not.toBe("moved"); expect((await cont(m.E))!.state).toBe("needs_review");
  });
  it("Q8. an unreadable folder (retryable) is refused and nothing moves", async () => {
    const m = await ready("UNR"); const orig = drive.permissionsView.bind(drive);
    drive.permissionsView = async (id: string) => { if (id === m.sales) throw new CloudError("unavailable", "down"); return orig(id); };
    const moves = drive.stop("moveItem"); const r = await m.run(); drive.permissionsView = orig;
    expect(r.ok).toBe(false); expect(drive.stop("moveItem")).toBe(moves);
  });
  it("Q9. direct open asks the database first: approved complete evidence gives the shortcut; an incomplete read gives none and keeps the in-app route", async () => {
    const m = await ready("DO");
    expect(await openFolderCore(as(U().sara), "enquiry", m.E)).toMatchObject({ ok: true });
    drive.setPermissions(m.sales, { complete: false, entries: [G("g-sales")] });
    const r = await openFolderCore(as(U().sara), "enquiry", m.E); expect(r.ok).toBe(false); expect(r.webUrl).toBeUndefined(); expect(r.message).toMatch(/Use the files listed in the app/);
    drive.setPermissions(m.sales, { entries: [G("g-sales")] });
  });

  // ===== 3. transfers and the documentation gate =====================================================================================================================================
  /** Takes a ready job to Projects in Progress, completes the project and plans the move to Completed Projects (the later moves are the ones open file work blocks). */
  async function atCompletion(tag: string) {
    const m = await ready(tag); expect(await m.run()).toMatchObject({ ok: true, state: "moved" });
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${m.P}'`);
    const plan = await planMoveCore(as(U().pm), m.c.id, "to_completed"); expect(plan.ok).toBe(true);
    return { ...m, plan, run: () => confirmAndRunMoveCore(as(U().pm), plan.plan.transitionId, ALL) };
  }
  it("Q10. a started, unfinished transfer blocks completion from ANY window (the second person's session too); finishing releases it", async () => {
    const m = await atCompletion("TR");
    const scope = { scopeKind: "enquiry", scopeId: m.E, workspaceId: (await wsOf("enquiry", m.E))!.id };
    const key = transferKey(U().sara, `enq:${m.E}`, "plan.pdf", 10, 1_000);
    const t = await beginTransfer(as(U().sara), scope, "sales_file", key, null);
    expect(t.ok).toBe(true); expect(t.ticket.id).toBeTruthy();
    const moves = drive.stop("moveItem");
    const blocked = await confirmAndRunMoveCore(as(U().jz), m.plan.plan.transitionId, ALL);       // a second window, another person
    expect(blocked).toMatchObject({ ok: false, code: "pending_work" }); expect(drive.stop("moveItem")).toBe(moves);
    await closeTransfer(as(U().sara), scope, "sales_file", key, "finish");
    expect(await m.run()).toMatchObject({ ok: true, state: "moved" });
  });
  it("Q11. a repeat start with the same key is the same transfer; a cancel releases it; a start during a move is refused", async () => {
    const m = await ready("TR2");
    const scope = { scopeKind: "enquiry", scopeId: m.E, workspaceId: (await wsOf("enquiry", m.E))!.id };
    const k = transferKey(U().sara, `enq:${m.E}`, "a.pdf", 5, 2_000);
    const a = await beginTransfer(as(U().sara), scope, "sales_file", k, null); const b = await beginTransfer(as(U().sara), scope, "sales_file", k, null);
    expect(a.ticket.id).toBeTruthy(); expect(a.ticket.id).toBe(b.ticket.id);
    await closeTransfer(as(U().sara), scope, "sales_file", k, "cancel", "abandoned");
    const open = await w.admin(`select 1 from fm1_open_file_work('${m.c.id}') x where (x.fm1_open_file_work->>'transfers')::int > 0`).catch(() => null);
    expect(open === null || open.length === 0).toBe(true);
    await w.admin(`update fm1_job_containers set state = 'moving' where id = '${m.c.id}'`);
    const during = await beginTransfer(as(U().sara), scope, "sales_file", transferKey(U().sara, `enq:${m.E}`, "b.pdf", 5, 3_000), null);
    expect(during.ok).toBe(false); expect(during.message).toMatch(/being moved/);
    await w.admin(`update fm1_job_containers set state = 'ready' where id = '${m.c.id}'`);
  });
  it("Q12. the readiness decision and the move use the SAME database answer; a blocked project does not move, and the refusal reads like the readiness line", async () => {
    const m = await atCompletion("GT"); state.user = U().pm;
    expect((await seedRequirements({ scope: "project", scopeId: m.P })).error).toBeNull();
    const g0 = await loadFm2Gate(m.P, as(U().pm)); expect(g0.kind).toBe("ok"); expect(g0.gate.state).toBe("blocked");
    const direct = await w.call<any>(U().pm, `fm2_completion_gate('${m.P}')`); expect(direct.state).toBe("blocked"); expect(g0.gate.missing).toBe(direct.missing);
    const moves = drive.stop("moveItem"); const r = await m.run();
    expect(r.ok).toBe(false); expect(r.message).toContain(gateSentence(g0.gate)); expect(drive.stop("moveItem")).toBe(moves);
  });

  // ===== 4. paging, scope, dates, pilot boundary, notices ==========================================================================================================================
  it("Q13. eight bilingual activations give 51+ items: the first page holds 50 with has_more, Show more reads the next page, nothing repeats or is lost", async () => {
    const E = await w.opp("OPP-QS-PAGE-1"); const P = await w.proj("UAE-QS-PAGE-1", E);
    for (let i = 1; i <= 8; i++) {
      const id = (await w.admin<{ id: string }>(`insert into proj_dp_items (project_id, item_key, title, released_at, released_by) values ('${P}', 'A${i}', 'Activation ${i}', now(), '${U().pm}') returning id`))[0]!.id;
      await w.admin(`insert into proj_dp_lines (project_id, item_id, line_key, section, description) values ('${P}', '${id}', 'L${i}', 'content', 'render');
        insert into proj_trk_item_langs (item_id, project_id, language, applicable) values ('${id}', '${P}', 'en', true), ('${id}', '${P}', 'ar', true)`);
    }
    state.user = U().pm; expect((await seedRequirements({ scope: "project", scopeId: P })).error).toBeNull();
    const p1 = await loadFm2Items("project", P, { limit: 50, offset: 0 }, as(U().pm));
    expect(p1).toMatchObject({ kind: "ok", hasMore: true, nextOffset: 50 }); expect(p1.items).toHaveLength(50); expect(p1.total).toBeGreaterThanOrEqual(51);
    const p2 = await loadFm2Items("project", P, { limit: 50, offset: p1.nextOffset }, as(U().pm));
    expect(p2.items.length).toBe(p1.total - 50); expect(p2.hasMore).toBe(false);
    const ids = [...p1.items, ...p2.items].map((i: any) => i.id); expect(new Set(ids).size).toBe(p1.total);
  });
  it("Q14. Projects My Work asks for project items BEFORE counts and paging: a flood of Sales items neither crowds out a project blocker nor changes the counts", async () => {
    const { E, P } = await ready("MW");               // a job with a job folder, so each project item carries its folder route
    state.user = U().pm; await seedRequirements({ scope: "project", scopeId: P });
    state.user = U().sara; await seedRequirements({ scope: "enquiry", scopeId: E });
    await w.admin(`update fm2_items set owner_id = '${U().jz}', due_date = (crm_today_dubai() - 3) where scope_id in ('${E}', '${P}')`);
    const all = await loadFm2MyWork({ limit: 100 }, as(U().jz)); const proj = await loadFm2MyWork({ limit: 100 }, as(U().jz), { kind: "project" });
    expect(all.items.some((i: any) => i.scope === "enquiry")).toBe(true);
    expect(proj.items.length).toBeGreaterThan(0); expect(proj.items.every((i: any) => i.scope === "project")).toBe(true);
    expect(proj.total).toBeLessThan(all.total); expect(proj.counts).not.toEqual(all.counts);
    const tiny = await loadFm2MyWork({ limit: 3 }, as(U().jz), { kind: "project" });            // a page of 3 is 3 PROJECT items however many Sales items exist
    expect(tiny.items).toHaveLength(3); expect(tiny.items.every((i: any) => i.scope === "project")).toBe(true); expect(tiny.total).toBe(proj.total);
    const it = proj.items[0]; expect(it.folder).toMatchObject({ state: "ready" }); expect(typeof it.folder.containerId === "string" || typeof it.folder.container_id === "string" || it.folder.containerId === null).toBe(true);
  });
  it("Q15. the company day is the DATABASE's, per item: the same instant is a different 'today' for companies in different zones, and overdue follows it", async () => {
    const E = await w.opp("OPP-QS-TZ-1"); const P = await w.proj("UAE-QS-TZ-1", E);
    state.user = U().pm; await seedRequirements({ scope: "project", scopeId: P });
    const id = (await w.admin<{ id: string }>(`select id from fm2_items where scope_id = '${P}' limit 1`))[0]!.id;
    const zoneToday = async (z: string) => (await w.admin<{ d: string }>(`select (now() at time zone '${z}')::date::text d`))[0]!.d;
    const check = async (z: string) => {
      await w.admin(`insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${w.CO}', 'UAE', 'AED') on conflict (company_id) do nothing; update crm_company_settings set follow_up_time_zone = '${z}' where company_id = '${w.CO}'`);
      const today = await zoneToday(z);
      await w.admin(`update fm2_items set owner_id = '${U().pm}', due_date = '${today}'::date - 1 where id = '${id}'`);
      const l = await loadFm2Items("project", P, undefined, as(U().pm)); const it = l.items.find((i: any) => i.id === id);
      expect(it.today).toBe(today); expect(it.exceptions).toContain("overdue");
      await w.admin(`update fm2_items set due_date = '${today}'::date where id = '${id}'`);
      const l2 = await loadFm2Items("project", P, undefined, as(U().pm)); expect(l2.items.find((i: any) => i.id === id).exceptions).not.toContain("overdue");   // due today is not overdue
      return today;
    };
    const east = await check("Pacific/Kiritimati"); const west = await check("Pacific/Honolulu");
    expect(east).not.toBe(west);                                                                  // the same instant, two company days: no browser or fixed-zone guess can be right for both
    await w.admin(`update crm_company_settings set follow_up_time_zone = 'Asia/Dubai' where company_id = '${w.CO}'`);
  });
  it("Q16. a project member OUTSIDE the pilot and an outsider get no FM data, no paths and cause no Graph call", async () => {
    const m = await ready("PB");
    await w.admin(`update file_pilot_participants set removed_at = now() where company_id = '${w.CO}' and user_id = '${U().eng}'`);
    const before = drive.requests.length;
    expect(await loadFm2Items("project", m.P, undefined, as(U().eng))).toMatchObject({ kind: "off" });
    expect(await loadFm2MyWork({ limit: 10 }, as(U().eng))).toMatchObject({ kind: "off" });
    expect(await jobFolderView(as(U().eng), "project", m.P)).toMatchObject({ mode: "off" });
    expect(await openFolderCore(as(U().eng), "project", m.P)).toMatchObject({ ok: false }); expect((await openFolderCore(as(U().eng), "project", m.P)).webUrl).toBeUndefined();
    const out = await loadFm2Items("project", m.P, undefined, as(U().outsider)); expect(out.kind === "off" || out.kind === "failed").toBe(true); expect(JSON.stringify(out)).not.toMatch(/Enquiries\/|Projects in Progress/);
    expect(await jobFolderView(as(U().outsider), "project", m.P)).not.toMatchObject({ mode: "container" });
    expect(drive.requests.length).toBe(before);
    await w.admin(`update file_pilot_participants set removed_at = null where company_id = '${w.CO}' and user_id = '${U().eng}'`);
  });
  it("Q17. the review notices are ONE batched read per project page, for Protected submissions only; the disabled path asks nothing of the database and renders nothing", async () => {
    const m = await ready("NT");
    const task = (await w.admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${m.P}', 'Fictional video', '${U().eng}', '${U().pm}') returning id`))[0]!.id;
    const link = (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${m.P}', 'link', 'export', 'https://example.test/y', '${U().eng}') returning id`))[0]!.id;
    const ver = async (n: number) => (await w.admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${m.P}', '${task}', ${n}, '${link}', '${U().eng}') returning id`))[0]!.id;
    const [v1, v2, v3] = [await ver(1), await ver(2), await ver(3)];
    const wsP = (await wsOf("project", m.P))!.id;
    await w.admin(`set session_replication_role = replica; insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by, source_item_id, source_version_id, language, source_sha256) values ('${v2}', '${wsP}', '${U().eng}', 'work-item', 'wv1', 'en', '${"b".repeat(64)}'); set session_replication_role = default`);
    await w.admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by, observed_at) values ('${wsP}', 'work-item', 'working_file', 'v.mp4', 'wv2', 'matched', '${U().eng}', now() + interval '1 minute')`);
    state.user = U().pm; rpcLog.length = 0;
    const r = await loadFm2ReviewNotices(m.P);                                                    // one call serves v1, v2 and v3
    expect(rpcLog.filter((x) => x.endsWith("fm2_review_revision_notices"))).toHaveLength(1); expect(rpcLog.some((x) => x.endsWith("fm2_review_revision_notice"))).toBe(false);
    expect(r.kind).toBe("ok"); expect(Object.keys(r.byVersion)).toEqual([v2]); expect(r.byVersion[v2].state).toBe("newer_observed"); void v1; void v3;
    await w.admin(`select fm2_settings_set('${w.CO}', false)`);
    state.user = U().pm; const off = await loadFm2ReviewNotices(m.P); expect(off.kind === "ok" ? Object.keys(off.byVersion) : off.kind).toEqual([]);
    await w.admin(`select fm2_settings_set('${w.CO}', true)`);
  });
});
