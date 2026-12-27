import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { RlsTestDatabase } from "../src/harness";
import { buildWorld, D, S, T, type Row, type World } from "../src/fmFixtures";

/**
 * QA3 CORE (row 92, still unpublished): the real server code of FM1 and FM2 against the real row 92 functions, cloud simulated (FakeDrive), fictional data only. Nothing hosted, no Microsoft call.
 *   1. a broken dependency, a partial installation or an unreadable state is never the old route (FM-150, FM-151)
 *   2. the move uses the CURRENT documentation evidence; one caller owns the attempt; a transfer is never ended by the default timer (FM-121 to FM-124, FM-149, FM-151, FM-154)
 *   3. a check that could not read the folder stays visible all the way to readiness (FM-153, FM-154)
 * Nested and top-level function failures are simulated by replacing the function body with the error the database itself raises for an undefined function (same OID, same grants), and restored afterwards.
 */
const state = vi.hoisted(() => ({ user: "", pool: null as unknown, make: null as null | ((role: string, user: string | null) => unknown), revalidated: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { state.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.make!("authenticated", state.user || null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => state.make!("service_role", null) }));

/* eslint-disable @typescript-eslint/no-explicit-any */
const web = (p: string) => path.resolve(import.meta.dirname, "../../../apps/web/src", p);
const load = (p: string): Promise<Record<string, any>> => import(/* @vite-ignore */ web(p));
type Confirmation = { activeEditing: boolean; linkedMedia: boolean; accessBoundary: boolean; documents: boolean; note?: string };
let CloudError: any, localTestCloud: any, confirmAndRunMoveCore: any, linkProject: any, planMoveCore: any, prepareEnquiryContainer: any, retryMoveCore: any, workspaceRoute: any, containerBlock: any, routeOpenWorkspace: any;
let audienceFingerprint: any, beginTransfer: any, closeTransfer: any, trackTransfer: any, transferKey: any;
let openWorkspace: any, checkWorkspaceNow: any, startEnquiryUpload: any, selectEnquiryFileReference: any, selectEnquiryMicrosoftFile: any, loadFm2Gate: any;
async function loadApp() {
  const [types, runtime, core, access, transfers, fw, crm, data] = await Promise.all([load("lib/m365/types.ts"), load("lib/m365/runtime.ts"), load("lib/m365/fm1/actionsCore.ts"), load("lib/m365/fm1/access.ts"), load("lib/m365/fm1/transfers.ts"), load("lib/actions/fileWorkspace.ts"), load("lib/actions/crmCloudFiles.ts"), load("lib/fm2/data.ts")]);
  ({ audienceFingerprint } = access); ({ beginTransfer, closeTransfer, trackTransfer, transferKey } = transfers); ({ CloudError } = types); ({ localTestCloud } = runtime);
  ({ confirmAndRunMoveCore, linkProject, planMoveCore, prepareEnquiryContainer, retryMoveCore, workspaceRoute, containerBlock, routeOpenWorkspace } = core);
  ({ openWorkspace, checkWorkspaceNow } = fw); ({ startEnquiryUpload, selectEnquiryFileReference, selectEnquiryMicrosoftFile } = crm); ({ loadFm2Gate } = data);
}
import { makeClient, rpcLog } from "./fm_qa2_srv_support";
const ALL: Confirmation = { activeEditing: true, linkedMedia: true, accessBoundary: true, documents: true };

describe("QA3 CORE: stop on a broken dependency, use current evidence at the move, keep failed checks visible", () => {
  const db = new RlsTestDatabase();
  let w: World; let pool: Pool; let drive: any;
  const as = (u: string) => makeClient(pool, "authenticated", u) as never;
  const U = () => w.U;
  const G = (id: string, roles = ["read", "write"]) => ({ kind: "group", id, roles });
  const approve = (role: string, entries: unknown[]) => w.admin(`select fm1_boundary_audience_set('${w.CO}', '${role}', '${audienceFingerprint({ readable: true, complete: true, entries })}', 'reviewed by the owner')`);
  const cont = async (opp: string) => (await w.admin(`select * from fm1_job_containers where opportunity_id = '${opp}'`))[0] as Row | undefined;
  const wsOf = async (kind: string, id: string) => (await w.admin(`select * from file_workspaces where scope_kind = '${kind}' and scope_id = '${id}'`))[0] as Row | undefined;
  const n = async (sql: string) => Number((await w.admin<{ n: string }>(sql))[0]!.n);

  let seq = 0;
  async function ready(tag: string) {
    const E = await w.opp(`OPP-Q3-${tag}-${++seq}`); await prepareEnquiryContainer(as(U().sara), E); await w.win(E);
    const P = await w.proj(`UAE-Q3-${tag}-${seq}`, E); await linkProject(as(U().pm), P);
    const c = (await cont(E))!; const sales = (await wsOf("enquiry", E))!.root_item_id as string; const proj = (await wsOf("project", P))!.root_item_id as string;
    drive.setPermissions(sales, { entries: [G("g-sales")] }); drive.setPermissions(proj, { entries: [G("g-pm")] });
    const plan = await planMoveCore(as(U().pm), c.id, "to_in_progress");
    return { E, P, c, sales, proj, plan, run: () => confirmAndRunMoveCore(as(U().pm), plan.plan.transitionId, ALL) };
  }
  async function atCompletion(tag: string) {
    const m = await ready(tag); expect(await m.run()).toMatchObject({ ok: true, state: "moved" });
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${m.P}'`);
    const plan = await planMoveCore(as(U().pm), m.c.id, "to_completed"); expect(plan.ok).toBe(true);
    return { ...m, plan, tid: plan.plan.transitionId as string, run: (c: Confirmation = ALL) => confirmAndRunMoveCore(as(U().pm), plan.plan.transitionId, c) };
  }

  /** Replace a function's body with the error the database raises for an undefined function (same OID, same grants); returns the restore. */
  async function breakFn(sig: string, missing: string): Promise<() => Promise<void>> {
    const def = (await w.admin<{ d: string }>(`select pg_get_functiondef('${sig}'::regprocedure) d`))[0]!.d;
    const args = (await w.admin<{ a: string }>(`select pg_get_function_arguments('${sig}'::regprocedure) a`))[0]!.a;
    const ret = (await w.admin<{ r: string }>(`select pg_get_function_result('${sig}'::regprocedure) r`))[0]!.r;
    const name = sig.slice(0, sig.indexOf("("));
    await w.admin(`create or replace function ${name}(${args}) returns ${ret} language plpgsql security definer set search_path = public, pg_temp as $f$ begin raise exception 'function ${missing} does not exist' using errcode = '42883'; end; $f$`);
    return async () => { await w.admin(def); };
  }
  const COUNTS = async () => ({ ws: await n(`select count(*) n from file_workspaces`), containers: await n(`select count(*) n from fm1_job_containers`), transfers: await n(`select count(*) n from fm1_transfer_attempts`) });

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

  // ===== 1. FM-150 / FM-151 ==========================================================================================================================================
  it("N1. a missing NESTED function inside the preparation gate is uncertain: no old workspace, no container, no cloud call", async () => {
    const E = await w.opp("OPP-Q3-N1ONLY"); state.user = U().sara;
    const before = await COUNTS(); const reqs = drive.requests.length;
    const restore = await breakFn("public.fm1_company_on(uuid)", "fm1_scope_flag_nested(uuid)");
    try {
      expect(await routeOpenWorkspace(as(U().sara), "enquiry", E)).toMatchObject({ ok: false });       // not null: the caller must NOT take the old route
      expect(await openWorkspace("enquiry", E)).toMatchObject({ ok: false });
      expect(await prepareEnquiryContainer(as(U().sara), E)).toMatchObject({ result: { ok: false } });
    } finally { await restore(); }
    expect(await COUNTS()).toEqual(before); expect(drive.requests.length).toBe(reqs);
    expect(await wsOf("enquiry", E)).toBeUndefined();
  });

  it("N2. a missing NESTED function inside fm1_container_state: the route is unavailable, the upload is refused: zero upload sessions, zero transfer rows, zero folder links", async () => {
    const m = await ready("NEST"); state.user = U().sara;
    const wsId = (await wsOf("enquiry", m.E))!.id as string;
    expect(await workspaceRoute(as(U().sara), wsId)).toEqual({ kind: "fm1", state: "ready" });
    const sessions = drive.stop("createUploadSession"); const tr = await n(`select count(*) n from fm1_transfer_attempts`); const reqs = drive.requests.length;
    const restore = await breakFn("public.fm1_pilot_ok(fm1_job_containers)", "fm1_pilot_ok_nested(fm1_job_containers)");
    try {
      expect(await workspaceRoute(as(U().sara), wsId)).toMatchObject({ kind: "unavailable" });
      expect(await containerBlock(as(U().sara), wsId)).toMatch(/could not be checked/);
      const r = await startEnquiryUpload({ opportunityId: m.E, name: "brief.pdf", sizeBytes: 10, purpose: "brief" });
      expect(r.ok).toBe(false);
      expect((await beginTransfer(as(U().sara), { scopeKind: "enquiry", scopeId: m.E, workspaceId: wsId }, "sales_file", "q3-nest", null)).ok).toBe(false);
    } finally { await restore(); }
    expect(drive.stop("createUploadSession")).toBe(sessions); expect(await n(`select count(*) n from fm1_transfer_attempts`)).toBe(tr);
    expect(await n(`select count(*) n from file_workspaces where scope_id = '${m.E}'`)).toBe(1);       // the one job-folder workspace; no second, old-style one
    void reqs;
    // and it works again once the dependency is back
    expect(await workspaceRoute(as(U().sara), wsId)).toEqual({ kind: "fm1", state: "ready" });
  });

  it("N3. a PARTIAL installation (the state function missing, the rest present) is unavailable; an ESTABLISHED old schema (every row 92 entry point absent) keeps the old route", async () => {
    const m = await ready("PART"); state.user = U().sara;
    const wsId = (await wsOf("enquiry", m.E))!.id as string;
    const r1 = await breakFn("public.fm1_container_state(uuid)", "public.fm1_container_state(p_workspace => uuid)");
    try {
      expect(await workspaceRoute(as(U().sara), wsId)).toMatchObject({ kind: "unavailable" });
      const sessions = drive.stop("createUploadSession");
      expect((await startEnquiryUpload({ opportunityId: m.E, name: "p.pdf", sizeBytes: 10, purpose: "brief" })).ok).toBe(false);
      expect(drive.stop("createUploadSession")).toBe(sessions);
      const r2 = await breakFn("public.fm1_flags()", "public.fm1_flags()"); const r3 = await breakFn("public.fm2_flags()", "public.fm2_flags()");
      try {
        // QA4: every marker named absent is STILL the same answer a stale function cache gives: without the deployment's declaration it is unavailable (zero legacy creation, links or upload sessions)
        delete process.env.FM1_SCHEMA_PRE92;
        expect(await workspaceRoute(as(U().sara), wsId)).toMatchObject({ kind: "unavailable" });
        expect(await containerBlock(as(U().sara), wsId)).toMatch(/could not be checked/i);
        const s2 = drive.stop("createUploadSession"); expect((await startEnquiryUpload({ opportunityId: m.E, name: "q.pdf", sizeBytes: 10, purpose: "brief" })).ok).toBe(false); expect(drive.stop("createUploadSession")).toBe(s2);
        process.env.FM1_SCHEMA_PRE92 = "1";                                                               // the declared pre-92 schema: the valid legacy control
        expect(await workspaceRoute(as(U().sara), wsId)).toEqual({ kind: "legacy" });                 // every marker is absent by name AND the deployment says so
        expect(await containerBlock(as(U().sara), wsId)).toBeNull();
      } finally { delete process.env.FM1_SCHEMA_PRE92; await r3(); await r2(); }
    } finally { await r1(); }
    expect(await workspaceRoute(as(U().sara), wsId)).toEqual({ kind: "fm1", state: "ready" });
  });

  // ===== 2a. documentation re-confirmation ===========================================================================================================================
  const reqItem = async (P: string, cat: string, label: string, stage = "delivery", outcome = "") =>
    (await w.admin<{ id: string }>(`insert into fm2_items (company_id, scope_kind, scope_id, category, label, stage, created_by${outcome ? ", outcome, outcome_reason" : ""}) values ('${w.CO}', 'project', '${P}', '${cat}', '${label}', '${stage}', '${U().pm}'${outcome ? `, '${outcome}', 'none for this job'` : ""}) returning id`))[0]!.id;
  const cloudAttach = async (P: string, item: string, driveItem: string, rev: string, name = "f.mp4") => {
    const wsP = (await wsOf("project", P))!.id as string;
    const f = await w.srv<string>(`proj_cloud_file_record('${U().eng}', '${wsP}', '${driveItem}', '${rev}', 'etag', '${name}', 1000, 'video/mp4', 'selected')`);
    await w.admin(`update fm2_items set proj_file_id = '${f}' where id = '${item}'`);
    return { wsP, f };
  };
  const observe = (wsP: string, driveItem: string, version: string | null, state = "matched", at = "now() - interval '1 minute'") => w.admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by, observed_at) values ('${wsP}', '${driveItem}', 'working_file', 'v.mp4', ${version ? `'${version}'` : "null"}, '${state}', '${U().eng}', ${at})
      on conflict (workspace_id, drive_item_id) do update set observed_version = excluded.observed_version, state = excluded.state, observed_at = excluded.observed_at`);
  const gate = (P: string) => w.call<Row>(U().pm, `fm2_completion_gate('${P}')`);

  it("R1. confirmed while the documents were clear, then a file becomes unchecked: the retry reaches no move; the same dialog confirms again and only then the folder moves once", async () => {
    const m = await atCompletion("RC"); state.user = U().pm;
    await reqItem(m.P, "editable_source", "Editable source", "design", "not_applicable");
    expect(await gate(m.P)).toMatchObject({ state: "clear" });
    // confirmed by a person while the documentation was clear (the documents tick was not required), and no move yet
    await w.srv(`fm1_transition_confirm('${U().pm}', '${m.tid}', '${JSON.stringify({ access_boundary: true, active_editing: true, linked_media: true })}'::jsonb)`);
    expect((await w.admin(`select state from fm1_transitions where id = '${m.tid}'`))[0]!.state).toBe("confirmed");
    // a delivered file with no observation now makes the documentation unchecked
    const exp = await reqItem(m.P, "final_export", "Final export"); await cloudAttach(m.P, exp, "cloud-r1", "r1");
    expect(await gate(m.P)).toMatchObject({ state: "unchecked", unchecked: 1 });
    const moves = drive.stop("moveItem");
    const retry = await retryMoveCore(as(U().pm), m.tid);
    expect(retry).toMatchObject({ ok: false, code: "reconfirm" }); expect(drive.stop("moveItem")).toBe(moves);
    expect((await w.admin(`select state from fm1_transitions where id = '${m.tid}'`))[0]!.state).toBe("confirmed");   // nothing began
    // the move dialog confirms again with the documents tick; the folder moves exactly once
    expect(await m.run({ ...ALL, documents: false })).toMatchObject({ ok: false });             // the tick is required, in the server and in the database
    expect(drive.stop("moveItem")).toBe(moves);
    expect(await m.run()).toMatchObject({ ok: true, state: "moved" }); expect(drive.stop("moveItem")).toBe(moves + 1);
  });

  it("R2. a documentation confirmation covers THAT evidence: more unchecked files need confirming again; a new blocking item always stops; clear again needs nothing more", async () => {
    const m = await atCompletion("RD"); state.user = U().pm;
    const a = await reqItem(m.P, "final_export", "Export A"); await cloudAttach(m.P, a, "cloud-r2a", "r1", "a.mp4");
    expect(await gate(m.P)).toMatchObject({ state: "unchecked", unchecked: 1 });
    await w.srv(`fm1_transition_confirm('${U().pm}', '${m.tid}', '${JSON.stringify(ALL.documents ? { access_boundary: true, active_editing: true, linked_media: true, documents: true } : {})}'::jsonb)`);
    const moves = drive.stop("moveItem");
    // a second unchecked file after the confirmation: the confirmation no longer covers the evidence
    const b = await reqItem(m.P, "final_export", "Export B"); await cloudAttach(m.P, b, "cloud-r2b", "r1", "b.mp4");
    expect(await retryMoveCore(as(U().pm), m.tid)).toMatchObject({ ok: false, code: "reconfirm" }); expect(drive.stop("moveItem")).toBe(moves);
    // a missing required file is blocking: it stops, whatever was confirmed
    const wsP = (await wsOf("project", m.P))!.id as string;
    await observe(wsP, "cloud-r2a", null, "missing");
    expect(await gate(m.P)).toMatchObject({ state: "blocked" });
    expect(await retryMoveCore(as(U().pm), m.tid)).toMatchObject({ ok: false }); expect(drive.stop("moveItem")).toBe(moves);
    // everything observed and current: the gate is clear and the earlier confirmation is enough
    await observe(wsP, "cloud-r2a", "r1"); await observe(wsP, "cloud-r2b", "r1");
    expect(await gate(m.P)).toMatchObject({ state: "clear" });
    expect(await retryMoveCore(as(U().pm), m.tid)).toMatchObject({ ok: true, state: "moved" }); expect(drive.stop("moveItem")).toBe(moves + 1);
  });

  const CONF = { access_boundary: true, active_editing: true, linked_media: true, documents: true };
  const confirmNow = (tid: string) => w.srv(`fm1_transition_confirm('${U().pm}', '${tid}', '${JSON.stringify(CONF)}'::jsonb)`);

  it("R3 (QA4). replacing the attached file on the SAME requirement with a different unchecked file needs a fresh review before any move; unchanged evidence proceeds once", async () => {
    const m = await atCompletion("RF"); state.user = U().pm;
    const a = await reqItem(m.P, "final_export", "Export A"); await cloudAttach(m.P, a, "cloud-r3a", "r1", "a.mp4");
    expect(await gate(m.P)).toMatchObject({ state: "unchecked", unchecked: 1 });
    await confirmNow(m.tid); const moves = drive.stop("moveItem");
    await cloudAttach(m.P, a, "cloud-r3b", "r1", "b.mp4");                                        // another file, still unchecked: every count and the shown list are identical
    expect(await gate(m.P)).toMatchObject({ state: "unchecked", unchecked: 1 });
    expect(await retryMoveCore(as(U().pm), m.tid)).toMatchObject({ ok: false, code: "reconfirm" }); expect(drive.stop("moveItem")).toBe(moves);
    expect((await w.admin(`select state from fm1_transitions where id = '${m.tid}'`))[0]!.state).toBe("confirmed");
    expect(await m.run()).toMatchObject({ ok: true, state: "moved" }); expect(drive.stop("moveItem")).toBe(moves + 1);                 // the dialog confirmed again: ONE move
    expect(await retryMoveCore(as(U().pm), m.tid)).toMatchObject({ ok: true }); expect(drive.stop("moveItem")).toBe(moves + 1);          // already moved: read-only recovery, nothing sent again
  });

  it("R4 (QA4). 22 unchecked requirements: swapping one that is NOT among the 20 shown, with every total unchanged, needs a fresh review; the shown list stays bounded", async () => {
    const m = await atCompletion("RG"); state.user = U().pm;
    const ids: string[] = [];
    for (let i = 0; i < 22; i++) { const it = await reqItem(m.P, "final_export", `Export ${String(i).padStart(2, "0")}`); ids.push(it); await cloudAttach(m.P, it, `cloud-r4-${i}`, "r1", `e${i}.mp4`); }
    const g0 = await gate(m.P) as any;
    expect(g0).toMatchObject({ state: "unchecked", unchecked: 22 }); expect(g0.unchecked_items.length).toBe(20);                // bounded
    const hidden = ids.find((x) => !g0.unchecked_items.includes(x))!;
    await confirmNow(m.tid); const moves = drive.stop("moveItem");
    await cloudAttach(m.P, hidden, "cloud-r4-swapped", "r1", "swapped.mp4");
    const g1 = await gate(m.P) as any;
    expect(g1).toMatchObject({ state: "unchecked", unchecked: 22 }); expect(g1.unchecked_items).toEqual(g0.unchecked_items);   // what the old comparison used: identical
    expect(await retryMoveCore(as(U().pm), m.tid)).toMatchObject({ ok: false, code: "reconfirm" }); expect(drive.stop("moveItem")).toBe(moves);
  });

  it("R5 (QA4). unchanged evidence needs no second confirmation: the retry goes ahead once; an optional or verified change in between is immaterial", async () => {
    const m = await atCompletion("RH"); state.user = U().pm;
    const a = await reqItem(m.P, "final_export", "Export A"); await cloudAttach(m.P, a, "cloud-r5a", "r1", "a.mp4");
    await confirmNow(m.tid); const moves = drive.stop("moveItem");
    await reqItem(m.P, "other", "Optional note", "collect");                                       // optional work: does not take part
    expect(await retryMoveCore(as(U().pm), m.tid)).toMatchObject({ ok: true, state: "moved" }); expect(drive.stop("moveItem")).toBe(moves + 1);
  });

  // ===== 2b. one owner of the attempt ===============================================================================================================================
  it("O1. two concurrent callers: exactly ONE simulated move is sent; both end with the folder moved and verified", async () => {
    const m = await ready("OWN"); const moves = drive.stop("moveItem");
    const [a, b] = await Promise.all([confirmAndRunMoveCore(as(U().pm), m.plan.plan.transitionId, ALL), confirmAndRunMoveCore(as(U().jz), m.plan.plan.transitionId, ALL)]);
    expect(drive.stop("moveItem")).toBe(moves + 1);
    expect([a, b].filter((r) => r.ok && r.state === "moved").length).toBeGreaterThanOrEqual(1);
    expect((await w.admin(`select state from fm1_transitions where id = '${m.plan.plan.transitionId}'`))[0]!.state).toBe("moved_verified");
    expect((await cont(m.E))!.state).toBe("ready");
  });

  it("O2. a lost reply and a second window: the move happened, the first reply was lost; the retry finishes WITHOUT sending again", async () => {
    const m = await ready("LOST"); const moves = drive.stop("moveItem");
    drive.failNext({ op: "moveItem", kind: "timeout", times: 1, lostSuccess: true });
    const first = await m.run();                                                                    // the owner re-reads by id, sees the folder at the destination and finishes it
    expect(first).toMatchObject({ ok: true, state: "moved" }); expect(drive.stop("moveItem")).toBe(moves + 1);
    expect(await retryMoveCore(as(U().jz), m.plan.plan.transitionId)).toMatchObject({ ok: true, state: "moved" }); expect(drive.stop("moveItem")).toBe(moves + 1);
  });

  it("O3. an owner that is still sending: a second window waits and sends nothing; an attempt nobody finished is handed to the next caller after two minutes, who sends once", async () => {
    const m = await ready("DIED"); const tid = m.plan.plan.transitionId as string; const moves = drive.stop("moveItem");
    let release!: () => void; const hold = new Promise<void>((r) => { release = r; });
    const real = drive.moveItem.bind(drive); let calls = 0;
    drive.moveItem = async (...a: any[]) => { if (calls++ === 0) { await hold; throw new CloudError("timeout", "the first sender never answered"); } return real(...a); };
    const owner = m.run();                                                                         // takes ownership (confirmed to moving) and is now "sending"
    for (let i = 0; i < 100 && (await w.admin(`select state from fm1_transitions where id = '${tid}'`))[0]!.state !== "moving"; i++) await new Promise((r) => setTimeout(r, 50));
    expect((await w.admin(`select state, attempts from fm1_transitions where id = '${tid}'`))[0]).toMatchObject({ state: "moving", attempts: 1 });
    // a second window while the attempt is young: it waits, sends nothing and resets nothing
    const young = await retryMoveCore(as(U().jz), tid);
    expect(young).toMatchObject({ ok: false, state: "retry_later" }); expect(drive.stop("moveItem")).toBe(moves);
    expect((await w.admin(`select state, attempts from fm1_transitions where id = '${tid}'`))[0]).toMatchObject({ state: "moving", attempts: 1 });
    // nobody finished it for two minutes: the next caller takes ownership and sends exactly one move
    await w.admin(`update fm1_transitions set state_at = now() - interval '3 minutes' where id = '${tid}'`);
    const old = await retryMoveCore(as(U().jz), tid);
    expect(old).toMatchObject({ ok: true, state: "moved" }); expect(drive.stop("moveItem")).toBe(moves + 1);
    release(); await owner.catch(() => undefined); drive.moveItem = real;
    expect((await w.admin(`select state from fm1_transitions where id = '${tid}'`))[0]!.state).toBe("moved_verified");
    expect(drive.stop("moveItem")).toBe(moves + 1);                                                   // the late first sender found the folder already moved and sent nothing more
  });

  // ===== 2b-2. two callers, one move: stale reads and a delayed review write (deterministic barriers, no sleeps) =====================================================
  // The REAL orchestration (runTransition, verifyPlan, diagnoseContainer, the store) runs against the REAL row 92 functions. The only thing added is a barrier around one store call of one caller: the call
  // reaches its barrier, says so, and waits until the test releases it. Nothing is mocked, nothing decides the database result, and nothing retries until green.
  type Gate = { method: string; when: "before" | "after"; reached: Promise<void>; release: () => void; seen: unknown[] };
  const gateAt = (method: string, when: "before" | "after", onReached?: (real: any) => Promise<unknown>): Gate & { _fire: Promise<void>; _hold: Promise<void>; _arrive: () => void; _onReached?: (real: any) => Promise<unknown> } => {
    let arrive!: () => void; let release!: () => void;
    const reached = new Promise<void>((r) => { arrive = r; }); const hold = new Promise<void>((r) => { release = r; });
    return { method, when, reached, release, seen: [], _fire: reached, _hold: hold, _arrive: arrive, _onReached: onReached };
  };
  /** An EnvFactory whose acting-person store waits at the named gates (each gate holds the FIRST matching call only). The first store (no person yet) is untouched. */
  const withGates = (gates: ReturnType<typeof gateAt>[]) => ({
    fm: (client: any, actorId: string) => {
      const real = (storeMod.createFm1Store as any)({ db: client, admin: actorId ? state.make!("service_role", null) : null, actorId });
      if (!actorId) return real;
      const used = new Set<ReturnType<typeof gateAt>>();
      return new Proxy(real, { get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (typeof prop !== "string" || typeof v !== "function") return v;
        return async (...args: unknown[]) => {
          const mine = gates.filter((g) => g.method === prop && !used.has(g));
          const hit = async (when: "before" | "after") => { for (const g of mine.filter((x) => x.when === when)) { if (used.has(g)) continue; used.add(g); if (g._onReached) g.seen.push(await g._onReached(real)); g._arrive(); await g._hold; } };
          await hit("before"); const out = await v.apply(target, args); await hit("after"); return out;
        };
      } });
    },
  });
  let storeMod: Record<string, any>;
  const auditMark = async () => Number((await w.admin<{ m: string }>(`select coalesce(max(id), 0) m from fm1_audit`))[0]!.m);
  async function snapshot(m: { E: string; sales: string; proj: string }, tid: string, mark: number) {
    const c = (await cont(m.E))!;
    const t = (await w.admin(`select state, attempts, from_parent_item_id, to_parent_item_id from fm1_transitions where id = '${tid}'`))[0]!;
    const ws = await w.admin<{ scope_kind: string; path_key: string }>(`select scope_kind, path_key from file_workspaces where id in ('${c.sales_workspace_id}', '${c.project_workspace_id}') order by scope_kind`);
    const audit = await w.admin<{ event: string; reason: string | null }>(`select event, coalesce(new_value->>'reason', old_value->>'reason') reason from fm1_audit where container_id = '${c.id}' and id > ${mark} order by id`);
    const item = await drive.getItem(c.item_id as string);
    return { container: { state: c.state as string, generation: Number(c.generation), location: c.location as string, itemId: c.item_id as string, recordedParent: c.recorded_parent_item_id as string }, transition: t as Row, workspaces: ws, audit, cloud: { parent: item!.parentId as string, name: item!.name as string } };
  }
  type Evidence = { a: any; b: any; moves: number; g0: number; from: string; snap: Awaited<ReturnType<typeof snapshot>>; recheck?: unknown };
  const evidence: Record<string, Evidence> = {};
  const harnessChecks = (ev: Evidence) => {
    expect(ev.a, "A (the legitimate mover) must have completed the one move").toMatchObject({ ok: true, state: "moved" });
    expect(ev.moves, "exactly one simulated move is ever sent").toBe(1);
    expect(ev.snap.transition.state).toBe("moved_verified");
    expect(ev.snap.cloud.parent).toBe(ev.snap.transition.to_parent_item_id); expect(ev.snap.cloud.parent).not.toBe(ev.from);
    expect(ev.snap.container.itemId).toBeTruthy(); expect(ev.snap.audit.filter((x) => x.event === "transition_finished").length, "one finish").toBe(1);
  };
  /** What a valid completed move must look like whatever the second caller did. */
  const requiredOutcome = (ev: Evidence) => {
    expect(ev.snap.container.state, "a valid completed move stays ready").toBe("ready");
    expect(ev.snap.container.generation, "one generation advance").toBe(ev.g0 + 1);
    expect(ev.snap.container.location).toBe("in_progress"); expect(ev.snap.container.recordedParent).toBe(ev.snap.cloud.parent);
    expect(ev.snap.audit.filter((x) => x.event === "container_flagged"), "no stale review flag on a valid move").toEqual([]);
    for (const x of ev.snap.workspaces) expect(x.path_key.startsWith("Projects in Progress/")).toBe(true);
    expect(ev.b, "the second caller must not report a review for a folder that is fine").not.toMatchObject({ state: "needs_review" });
    expect(ev.b.ok === true || ev.b.state === "retry_later", "the second caller either agrees the move is done or waits").toBe(true);
  };

  it("O1w1. WINDOW 1 (harness): B read the transition before any move had started and paused; A completed the one legitimate move; B resumed with the OLD parent", async () => {
    storeMod = await load("lib/m365/fm1/store.ts");
    const m = await ready("W1"); const tid = m.plan.plan.transitionId as string; const c0 = (await cont(m.E))!; const g0 = Number(c0.generation);
    const from = (await drive.getItem(c0.item_id as string))!.parentId as string; const moves0 = drive.stop("moveItem"); const mark = await auditMark();
    const stale = gateAt("getTransition", "after");
    const pb = confirmAndRunMoveCore(as(U().jz), tid, ALL, withGates([stale]) as never);        // B: reads the transition (confirmed), then waits
    await stale.reached;
    expect((await w.admin(`select state from fm1_transitions where id = '${tid}'`))[0]!.state, "B's read is the old, not-yet-started transition").toBe("planned");
    const a = await confirmAndRunMoveCore(as(U().pm), tid, ALL);                                  // A: the whole legitimate move, committed
    stale.release(); const b = await pb;                                                           // B: continues with what it read before A started
    const ev: Evidence = { a, b, moves: drive.stop("moveItem") - moves0, g0, from, snap: await snapshot(m, tid, mark) };
    evidence.w1 = ev; harnessChecks(ev);
  });
  it.fails("O1w1. OPEN DEFECT (O1): after window 1 the valid move stays moved_verified and ready, with no review flag (currently B flags the container: 'displaced')", () => { requiredOutcome(evidence.w1!); });

  it("O1w2. WINDOW 2 (harness): B sees the parent change while A moves; B's review write is held until A has committed the verified move, and a recheck made just before that write still sees an unfinished move", async () => {
    storeMod = await load("lib/m365/fm1/store.ts");
    const m = await ready("W2"); const tid = m.plan.plan.transitionId as string; const c0 = (await cont(m.E))!; const g0 = Number(c0.generation);
    const from = (await drive.getItem(c0.item_id as string))!.parentId as string; const moves0 = drive.stop("moveItem"); const mark = await auditMark();
    const bRead = gateAt("getTransition", "after");
    const aFinish = gateAt("transitionFinish", "before");
    // the proposed "read once more" recheck, taken exactly where it would be: right before B's review write
    const bFlag = gateAt("flag", "before", async (real) => (await real.getTransition(tid))?.state);
    const pb = confirmAndRunMoveCore(as(U().jz), tid, ALL, withGates([bRead, bFlag]) as never);
    await bRead.reached;                                                                           // B holds the old (confirmed) transition
    const pa = confirmAndRunMoveCore(as(U().pm), tid, ALL, withGates([aFinish]) as never);
    await aFinish.reached;                                                                         // A: begun, the cloud move done and re-read; the database finish is NOT written yet
    expect((await w.admin(`select state from fm1_transitions where id = '${tid}'`))[0]!.state).toBe("moving");
    bRead.release();                                                                               // B now sees the folder at the NEW parent and goes to flag it
    await bFlag.reached;
    const recheck = bFlag.seen[0];                                                                 // what a recheck right before the write would have shown
    aFinish.release(); const a = await pa;                                                         // A commits the verified move
    bFlag.release(); const b = await pb;                                                           // B's stale review write lands now
    const ev: Evidence = { a, b, moves: drive.stop("moveItem") - moves0, g0, from, snap: await snapshot(m, tid, mark), recheck };
    evidence.w2 = ev; harnessChecks(ev);
    expect(recheck, "the recheck would have seen an unfinished move, so it could not have stopped the write").toBe("moving");
  });
  it.fails("O1w2. OPEN DEFECT (O1): after window 2 the valid move stays moved_verified and ready, with no review flag (currently the delayed write flags the container: 'displaced')", () => { requiredOutcome(evidence.w2!); });

  it("O1c. CONTROLS: ordinary repeat, genuine external displacement / rename / missing folder, access drift and an unauthorised caller all behave as before", async () => {
    // ordinary repeat after a completed move: no second send, no new generation, no flag
    const r = await ready("CR"); const tidR = r.plan.plan.transitionId as string; expect(await r.run()).toMatchObject({ ok: true, state: "moved" });
    const gR = Number((await cont(r.E))!.generation); const mR = drive.stop("moveItem");
    expect(await confirmAndRunMoveCore(as(U().pm), tidR, ALL)).toMatchObject({ ok: true, state: "moved" });
    expect(await retryMoveCore(as(U().jz), tidR)).toMatchObject({ ok: true, state: "moved" });
    expect(drive.stop("moveItem")).toBe(mR); expect(Number((await cont(r.E))!.generation)).toBe(gR); expect((await cont(r.E))!.state).toBe("ready");
    // genuine external displacement BEFORE the move: held for review, nothing sent
    const d = await ready("CD"); const itemD = (await cont(d.E))!.item_id as string; const other = (await drive.ensureFolder(drive.rootId, "elsewhere-d")).id;
    drive.move(itemD, other); let mv = drive.stop("moveItem");
    expect(await d.run()).toMatchObject({ ok: false, code: "displaced" }); expect(drive.stop("moveItem")).toBe(mv); expect((await cont(d.E))!.state).toBe("needs_review");
    // genuine external rename BEFORE the move
    const n1 = await ready("CN"); const itemN = (await cont(n1.E))!.item_id as string; drive.rename(itemN, "renamed outside"); mv = drive.stop("moveItem");
    expect(await n1.run()).toMatchObject({ ok: false, code: "renamed" }); expect(drive.stop("moveItem")).toBe(mv); expect((await cont(n1.E))!.state).toBe("needs_review");
    // the folder is gone
    const g = await ready("CM"); drive.remove((await cont(g.E))!.item_id as string); mv = drive.stop("moveItem");
    expect(await g.run()).toMatchObject({ ok: false, code: "missing" }); expect(drive.stop("moveItem")).toBe(mv); expect((await cont(g.E))!.state).toBe("needs_review");
    // access drift: who can open the Sales folder changed after approval: nothing is sent
    const a = await ready("CA"); drive.setPermissions(a.sales, { entries: [G("g-somebody-else")] }); mv = drive.stop("moveItem");
    expect(await a.run()).toMatchObject({ ok: false }); expect(drive.stop("moveItem")).toBe(mv); expect((await w.admin(`select state from fm1_transitions where id = '${a.plan.plan.transitionId}'`))[0]!.state).not.toBe("moved_verified");
    // an unauthorised caller: refused, nothing sent, nothing flagged
    const u = await ready("CU"); mv = drive.stop("moveItem"); const marker = await auditMark();
    expect(await confirmAndRunMoveCore(as(U().outsider), u.plan.plan.transitionId, ALL)).toMatchObject({ ok: false }); expect(drive.stop("moveItem")).toBe(mv);
    expect((await cont(u.E))!.state).toBe("ready"); expect(await n(`select count(*) n from fm1_audit where container_id = '${(await cont(u.E))!.id}' and id > ${marker}`)).toBe(0);
  });

  // ===== 2c. transfers ===============================================================================================================================================
  const open = (user: string, c: string) => w.call<Row>(user, `fm1_open_file_work('${c}')`);
  it("X1. a transfer reserved before the session exists keeps counting beyond six hours; the session's own expiry decides; a missing expiry stays unresolved; finish and cancel clear", async () => {
    const m = await ready("XFER"); const scope = { scopeKind: "enquiry", scopeId: m.E, workspaceId: (await wsOf("enquiry", m.E))!.id };
    const key = transferKey(U().sara, `enq:${m.E}`, "a.pdf", 10, 11_000);
    const t = await beginTransfer(as(U().sara), scope, "sales_file", key, null); expect(t.ok).toBe(true);
    const row = async () => (await w.admin<Row>(`select * from fm1_transfer_attempts where id = '${t.ticket.id}'`))[0]!;
    expect((await row()).expiry_known).toBe(false);
    // seven hours later by the reservation timer alone: it is NOT dead
    await w.admin(`update fm1_transfer_attempts set started_at = now() - interval '7 hours', expires_at = now() - interval '1 hour' where id = '${t.ticket.id}'`);
    expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 1, transfers_expired: 0 });
    // a missing expiry from the server is unresolved: still counting
    await trackTransfer(as(U().sara), t.ticket, null);
    expect((await row()).expiry_known).toBe(false); expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 1, transfers_expired: 0 });
    // the session's own expiry, twenty hours away: counts
    await trackTransfer(as(U().sara), t.ticket, new Date(Date.now() + 20 * 3600_000).toISOString());
    expect((await row()).expiry_known).toBe(true); expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 1, transfers_expired: 0 });
    // an authoritative expiry that has passed is the verified signal: no longer counting, shown as expired
    await trackTransfer(as(U().sara), t.ticket, new Date(Date.now() - 1000).toISOString());
    expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 0, transfers_expired: 1 });
    // retry safety: the same start key is the same transfer; closing is final and a later report never reopens it
    const again = await beginTransfer(as(U().sara), scope, "sales_file", key, null); expect(again.ticket.id).toBe(t.ticket.id);
    await closeTransfer(as(U().sara), scope, "sales_file", key, "finish");
    expect((await row()).state).toBe("finished");
    await trackTransfer(as(U().sara), t.ticket, new Date(Date.now() + 3600_000).toISOString());
    expect((await row()).state).toBe("finished"); expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 0, transfers_expired: 0 });
    // a cancelled one is cleared too
    const k2 = transferKey(U().sara, `enq:${m.E}`, "b.pdf", 10, 12_000); const t2 = await beginTransfer(as(U().sara), scope, "sales_file", k2, null);
    expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 1 }); await closeTransfer(as(U().sara), scope, "sales_file", k2, "cancel", "abandoned");
    expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 0 }); void t2;
    // only the person who started it (or a manager of the record) may report on it; the upload address is never a parameter
    const t3 = await beginTransfer(as(U().sara), scope, "sales_file", transferKey(U().sara, `enq:${m.E}`, "c.pdf", 10, 13_000), null);
    await expect(w.srv(`fm1_transfer_track('${U().outsider}', '${t3.ticket.id}', now() + interval '1 hour')`)).rejects.toThrow(/Not allowed/);
    await closeTransfer(as(U().sara), scope, "sales_file", transferKey(U().sara, `enq:${m.E}`, "c.pdf", 10, 13_000), "cancel");
  });

  it("X2. the real upload start reports the session's own expiry (valid beyond six hours still blocks; no expiry given stays unresolved); the explicit choice of the uploaded file closes it only when attributable", async () => {
    const m = await ready("XACT"); state.user = U().sara;
    const rows = async () => w.admin<Row>(`select * from fm1_transfer_attempts where scope_id = '${m.E}' order by started_at`);
    drive.sessionTtlMs = 20 * 3600_000;
    const r1 = await startEnquiryUpload({ opportunityId: m.E, name: "long.pdf", sizeBytes: 10, purpose: "other" }); expect(r1.ok).toBe(true);
    let t = (await rows())[0]!; expect(t.expiry_known).toBe(true); expect(new Date(t.expires_at).getTime() - Date.now()).toBeGreaterThan(7 * 3600_000);
    expect(JSON.stringify(t)).not.toMatch(/fake-upload|sharepoint|https?:/i);                      // never the address
    // reserved long ago by the default timer, session still valid: still blocks a move
    await w.admin(`update fm1_transfer_attempts set started_at = now() - interval '8 hours' where id = '${t.id}'`);
    expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 1 });
    // the browser's reply was lost; the person chooses the file that really is in the folder: the signed attempt, name, size and creation time all agree, so the transfer is finished
    const root = (await wsOf("enquiry", m.E))!.root_item_id as string;
    const bytes = new Uint8Array(10); const it = drive.put(root, "long.pdf", bytes);
    const bad = await selectEnquiryFileReference({ opportunityId: m.E, itemId: it.id, versionId: it.versionId, purpose: "other", upload: { name: "other.pdf", sizeBytes: 10, attempt: (r1 as any).attempt } });
    expect(bad.ok).toBe(true); expect((await rows())[0]!.state).toBe("started");                    // a wrong name in the claim: recorded as chosen, but the transfer is NOT closed
    const good = await selectEnquiryFileReference({ opportunityId: m.E, itemId: it.id, versionId: it.versionId, purpose: "other", upload: { name: "long.pdf", sizeBytes: 10, attempt: (r1 as any).attempt } });
    expect(good.ok).toBe(true); expect((await rows())[0]!.state).toBe("finished");
    expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 0 });
    // Microsoft gives no expiry: the reservation stays unresolved and keeps counting
    const real = drive.createUploadSession.bind(drive);
    drive.createUploadSession = async (...a: any[]) => ({ ...(await real(...a)), expiresAt: null });
    const r2 = await startEnquiryUpload({ opportunityId: m.E, name: "noexp.pdf", sizeBytes: 11, purpose: "other" }); expect(r2.ok).toBe(true);
    drive.createUploadSession = real;
    t = (await rows())[1]!; expect(t.expiry_known).toBe(false);
    await w.admin(`update fm1_transfer_attempts set started_at = now() - interval '9 hours', expires_at = now() - interval '3 hours' where id = '${t.id}'`);
    expect(await open(U().pm, m.c.id)).toMatchObject({ transfers: 1, transfers_expired: 0 });
    void selectEnquiryMicrosoftFile; drive.sessionTtlMs = 3600_000;
  });

  // ===== 3. failed checks stay visible to readiness ===================================================================================================================
  it("C1. root denial, listing denial, transient failure and a partial read are recorded with their own type, a required cloud file after 100 ordinary rows is covered, known missing and changed evidence is kept, and a later verified check restores the status", async () => {
    const m = await ready("CHK"); state.user = U().pm;
    const wsP = (await wsOf("project", m.P))!; const task = (await w.admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${m.P}', 'Fictional video', '${U().eng}', '${U().pm}') returning id`))[0]!.id;
    const work = await drive.ensureFolder(wsP.root_item_id, "Work"); const tf = await drive.ensureFolder(work.id, task); const lf = await drive.ensureFolder(tf.id, "en");
    const file = drive.put(lf.id, "final.mp4", new Uint8Array(1000));
    // 105 ordinary pending rows sort before the one received file: the first 100 rows never reach it
    await w.admin(`insert into fm2_items (company_id, scope_kind, scope_id, category, label, stage, created_by) select '${w.CO}', 'project', '${m.P}', 'other', 'Ordinary ' || lpad(g::text, 3, '0'), 'collect', '${U().pm}' from generate_series(1, 105) g`);
    const exp = await reqItem(m.P, "final_export", "Final export"); await cloudAttach(m.P, exp, file.id, file.versionId, "final.mp4");
    expect(await gate(m.P)).toMatchObject({ state: "unchecked", unchecked: 1 });
    expect(await checkWorkspaceNow("project", m.P)).toMatchObject({ ok: true });
    expect(await gate(m.P)).toMatchObject({ state: "clear" });                                       // a verified observation clears it
    const log0 = rpcLog.length;
    const realGet = drive.getItem.bind(drive), realList = drive.listChildren.bind(drive);
    try {
    const deny = () => new CloudError("forbidden", "refused");
    // root denied
    drive.getItem = async () => { throw deny(); };
    const r1 = await checkWorkspaceNow("project", m.P);
    expect(r1).toMatchObject({ ok: false, failure: "denied" }); expect(r1.message).toMatch(/refused/);
    expect(await gate(m.P)).toMatchObject({ state: "unchecked", denied: 1, failed_read: 0 });
    drive.getItem = realGet;
    expect(await checkWorkspaceNow("project", m.P)).toMatchObject({ ok: true });
    expect(await gate(m.P)).toMatchObject({ state: "clear", denied: 0 });                             // restored by a verified observation
    // listing denied (the root itself is readable)
    drive.listChildren = async () => { throw deny(); };
    expect(await checkWorkspaceNow("project", m.P)).toMatchObject({ ok: false, failure: "denied" });
    expect(await gate(m.P)).toMatchObject({ state: "unchecked", denied: 1 });
    drive.listChildren = realList;
    expect(await checkWorkspaceNow("project", m.P)).toMatchObject({ ok: true }); expect(await gate(m.P)).toMatchObject({ state: "clear" });
    // transient (timeout): a retry sentence, recorded as could-not-read
    drive.failNext({ op: "listChildren", kind: "timeout", times: 50 });
    const r3 = await checkWorkspaceNow("project", m.P);
    expect(r3).toMatchObject({ ok: false, failure: "transient" }); expect(r3.message).toMatch(/temporary|Try again/);
    expect(await gate(m.P)).toMatchObject({ state: "unchecked", failed_read: 1, denied: 0 });
    drive.failures.length = 0;
    expect(await checkWorkspaceNow("project", m.P)).toMatchObject({ ok: true }); expect(await gate(m.P)).toMatchObject({ state: "clear", failed_read: 0 });
    // one statement per failed check, never one per item
    const calls = rpcLog.slice(log0);
    expect(calls.filter((c) => c === "service_role:fm2_file_check_record_scope").length).toBe(3); expect(calls.filter((c) => c === "service_role:fm2_file_check_record").length).toBe(0);
    // changed evidence is kept: a failed check never turns "changed" into "could not be checked"
    drive.edit(file.id, new Uint8Array(1200));
    expect(await checkWorkspaceNow("project", m.P)).toMatchObject({ ok: true });
    expect(await gate(m.P)).toMatchObject({ state: "blocked", changed: 1 });
    drive.listChildren = async () => { throw deny(); };
    await checkWorkspaceNow("project", m.P); drive.listChildren = realList;
    expect(await gate(m.P)).toMatchObject({ state: "blocked", changed: 1, denied: 0 });
    // missing evidence is kept the same way
    (drive.items as Map<string, unknown>).delete(file.id);
    expect(await checkWorkspaceNow("project", m.P)).toMatchObject({ ok: true });
    expect(await gate(m.P)).toMatchObject({ state: "blocked", missing: 1 });
    drive.failNext({ op: "listChildren", kind: "timeout", times: 50 });
    await checkWorkspaceNow("project", m.P); drive.failures.length = 0;
    expect(await gate(m.P)).toMatchObject({ state: "blocked", missing: 1, failed_read: 0 });
    } finally { drive.getItem = realGet; drive.listChildren = realList; drive.failures.length = 0; }
  });

  it("C2. the scope-level record is bounded, server-only and honest: it covers only received files, leaves a file observed AFTER the cut-off alone, and refuses a person who cannot read the record", async () => {
    const m = await ready("SCOPE");
    const a = await reqItem(m.P, "final_export", "Export A"); const b = await reqItem(m.P, "final_export", "Export B");
    const x = await cloudAttach(m.P, a, "cloud-s-a", "r1", "sa.mp4"); await cloudAttach(m.P, b, "cloud-s-b", "r1", "sb.mp4");
    await observe(x.wsP, "cloud-s-a", "r1", "matched", "now() - interval '10 minutes'"); await observe(x.wsP, "cloud-s-b", "r1", "matched", "now() - interval '10 minutes'");
    expect(await gate(m.P)).toMatchObject({ state: "clear" });
    await observe(x.wsP, "cloud-s-b", "r1", "matched", "now() + interval '2 minutes'");               // b was observed by the (partial) check itself
    const covered = await w.srv<number>(`fm2_file_check_record_scope('${U().pm}', 'project', '${m.P}', 'failed_read', now() + interval '1 minute')`);
    expect(covered).toBe(1);
    expect(await gate(m.P)).toMatchObject({ state: "unchecked", failed_read: 1 });
    await expect(w.srv(`fm2_file_check_record_scope('${U().outsider}', 'project', '${m.P}', 'denied', null)`)).rejects.toThrow(/Not allowed/);
    await expect(w.srv(`fm2_file_check_record_scope('${U().pm}', 'project', '${m.P}', 'verified', null)`)).rejects.toThrow(/result/);
    await expect(w.call(U().pm, `fm2_file_check_record_scope('${U().pm}', 'project', '${m.P}', 'denied', null)`)).rejects.toThrow(/permission denied/);
  });
  it("C3 (QA4). a PARTIAL listing: when recording it fails, the action reports a retryable failure (no success, no observed time); when it is recorded the unseen file shows unchecked; a complete read restores it", async () => {
    const m = await ready("PARTW"); state.user = U().pm;
    const wsP = (await wsOf("project", m.P))!; const task = (await w.admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${m.P}', 'Fictional video', '${U().eng}', '${U().pm}') returning id`))[0]!.id;
    const work = await drive.ensureFolder(wsP.root_item_id, "Work"); const tf = await drive.ensureFolder(work.id, task); const lf = await drive.ensureFolder(tf.id, "en");
    const file = drive.put(lf.id, "final.mp4", new Uint8Array(1000));
    const exp = await reqItem(m.P, "final_export", "Final export"); await cloudAttach(m.P, exp, file.id, file.versionId, "final.mp4");
    expect(await checkWorkspaceNow("project", m.P)).toMatchObject({ ok: true }); expect(await gate(m.P)).toMatchObject({ state: "clear" });   // an existing clear file
    const realList = drive.listChildren.bind(drive); const realMake = state.make!;
    let failWrite = true;
    state.make = (role, user) => { const c = realMake(role, user) as any; return role !== "service_role" ? c : new Proxy(c, { get: (t, k) => k === "rpc" ? (fn: string, a?: unknown) => (failWrite && fn === "fm2_file_check_record_scope" ? Promise.resolve({ data: null, error: { message: "simulated write failure" } }) : t.rpc(fn, a)) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }); };
    drive.listChildren = async () => ({ items: [], nextCursor: "again" } as never);                    // a listing that never ends: only part of the folder is read
    try {
      const r1 = await checkWorkspaceNow("project", m.P);
      expect(r1).toMatchObject({ ok: false, incomplete: true, failure: "failed_read" }); expect(r1.observedAt).toBeUndefined();
      expect(r1.message).toMatch(/could not be updated/); expect(r1.message).toMatch(/Try .*again/);
      expect(await gate(m.P)).toMatchObject({ state: "clear" });                                       // nothing was written: the earlier status may remain, and the action said so (it was not offered as fresh clearance)
      failWrite = false;
      const r2 = await checkWorkspaceNow("project", m.P);
      expect(r2).toMatchObject({ ok: true, incomplete: true }); expect(r2.message).toMatch(/not reached|not checked/i);
      expect(await gate(m.P)).toMatchObject({ state: "unchecked", failed_read: 1 });                   // recorded: the unseen file is unchecked
    } finally { drive.listChildren = realList; state.make = realMake; }
    expect(await checkWorkspaceNow("project", m.P)).toMatchObject({ ok: true }); expect(await gate(m.P)).toMatchObject({ state: "clear", failed_read: 0 });   // a complete verified read restores it
  });
});
