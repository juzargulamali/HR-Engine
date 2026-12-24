import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { buildWorld, confirmAll, cont, FP, readyJob, switchOn, trans, type Job, type Row, type World } from "./fm_qa2_support";

// QA2 (row 92 correction), item E: access evidence. A move or a direct folder shortcut needs CURRENT, COMPLETE evidence for the exact source, destination and affected folders, the owner-approved audience for the job
// folders, and a safe inheritance picture. The database never grants anything and never reads Microsoft: the server supplies the evidence (a fingerprint of each folder's effective audience) and the database decides.
const APPROVED = { container: FP("1"), sales_root: FP("2"), project_root: FP("3") };

describe("QA2 E: no move and no direct shortcut without adequate, current access evidence", () => {
  const db = new RlsTestDatabase();
  let w: World; let J: Job;
  const item = (role: string, itemId: string, o: Row = {}) => ({ role, item_id: itemId, complete: true, inherits: false, inherits_from: null, audience_fp: role === "container" ? APPROVED.container : role === "sales_root" ? APPROVED.sales_root : role === "project_root" ? APPROVED.project_root : FP("7"), ...o });
  const rec = (job: Job, items: Row[], actor = w.U.pm) => w.srv<Row>(`fm1_access_evidence_record('${actor}', '${job.container}', '${JSON.stringify(items)}'::jsonb)`);
  const ids = async (job: Job) => {
    const c = await cont(w, job.container);
    const ws = await w.admin<{ scope_kind: string; root_item_id: string }>(`select scope_kind, root_item_id from file_workspaces where id in ('${job.wsS}', '${job.wsP}')`);
    return { container: c.item_id as string, parent: c.recorded_parent_item_id as string, sales: ws.find((x) => x.scope_kind === "enquiry")!.root_item_id, project: ws.find((x) => x.scope_kind === "project")!.root_item_id };
  };
  /** The full, safe picture for a to_in_progress move (source = the Enquiries year folder, destination = the Projects in Progress branch). */
  const safe = async (job: Job, o: { skip?: string[]; override?: Record<string, Row> } = {}) => {
    const i = await ids(job);
    const all = [item("source_parent", i.parent), item("destination_parent", "BR-PRG"), item("container", i.container), item("sales_root", i.sales), item("project_root", i.project)];
    return all.filter((x) => !(o.skip ?? []).includes(x.role)).map((x) => ({ ...x, ...(o.override?.[x.role] ?? {}) }));
  };
  const planned = async (job: Job) => {
    const p = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${job.container}', 'to_in_progress')`);
    await confirmAll(w, p.id, w.U.pm);
    return p.id as string;
  };
  const begin = (t: string) => w.srv<Row>(`fm1_transition_begin('${w.U.pm}', '${t}', null, '${FP("a")}')`);
  const observedOk = async (job: Job, t: string) => ({ item_id: (await cont(w, job.container)).item_id, parent_item_id: "BR-PRG", name: (await trans(w, t)).to_name, chain_ok: true, perm_readable: true, perm_fp_after: FP("a") });
  const finish = async (job: Job, t: string) => w.srv<Row>(`fm1_transition_finish('${w.U.pm}', '${t}', '${JSON.stringify(await observedOk(job, t))}'::jsonb)`);
  const age = (job: Job, minutes: number) => w.admin(`set session_replication_role = replica; update fm1_access_evidence set captured_at = captured_at - interval '${minutes} minutes' where container_id = '${job.container}'; set session_replication_role = default`);
  const setApproved = async (company = w.CO) => { for (const [r, fp] of Object.entries(APPROVED)) await w.admin(`select fm1_boundary_audience_set('${company}', '${r}', '${fp}', 'approved by the owner (fictional)')`); };

  beforeAll(async () => {
    await db.setup();
    w = await buildWorld(db);
    await switchOn(w);
    J = await readyJob(w, "E");
    await w.win(J.opp);
  }, 180_000);
  afterAll(async () => db.teardown());

  it("E1. no evidence, or no approved audience, means no move: begin refuses and names what is missing; the move stays confirmed and the folder stays ready", async () => {
    const t = await planned(J);
    await expect(begin(t)).rejects.toThrow(/Current access to the folders could not be established.*source_parent: no_evidence/);
    await rec(J, await safe(J));
    await expect(begin(t)).rejects.toThrow(/approved_audience_missing/);                          // evidence alone is not enough: the owner has not approved an audience
    expect((await trans(w, t)).state).toBe("confirmed");
    expect((await cont(w, J.container)).state).toBe("ready");
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${t}', 'test')`);
  });

  it("E2. incomplete, expired and wrong-folder evidence are refused; a 90-day site statement alone never satisfies it", async () => {
    await setApproved();
    const t = await planned(J);
    await rec(J, await safe(J, { override: { destination_parent: { complete: false, audience_fp: null } } }));
    await expect(begin(t)).rejects.toThrow(/destination_parent: incomplete/);
    await rec(J, await safe(J));
    await age(J, 30);
    await expect(begin(t)).rejects.toThrow(/expired/);
    const K = await readyJob(w, "E2k");                                                           // evidence for ANOTHER folder does not count for this one
    await w.win(K.opp);
    const tk = await planned(K);
    await rec(K, await safe(K, { override: { destination_parent: { item_id: "BR-ELSEWHERE" } } }));
    await expect(begin(tk)).rejects.toThrow(/destination_parent: no_evidence/);
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${tk}', 'test')`);
    expect((await w.admin<{ valid: boolean }>(`select fm1_boundary_valid('${w.CO}') valid`))[0]!.valid).toBe(true);
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${t}', 'test')`);
  });

  it("E3. an extra writer or any audience that differs from the owner-approved one is refused for the job folder and for each child", async () => {
    const t = await planned(J);
    for (const role of ["container", "sales_root", "project_root"]) {
      await rec(J, await safe(J, { override: { [role]: { audience_fp: FP("9") } } }));
      await w.admin(`update fm1_job_containers set state = 'ready' where id = '${J.container}'`);        // the drift also flagged the ready folder (E6); this test is about begin's own refusal
      await expect(begin(t)).rejects.toThrow(new RegExp(`${role}: audience_not_approved`));
    }
    await rec(J, await safe(J));
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${t}', 'test')`);
  });

  it("E4. unsafe inheritance: a job folder that inherits is only safe when source and destination parents have the same audience; a child must inherit from the job folder itself", async () => {
    const i = await ids(J);
    await w.admin(`update fm1_job_containers set state = 'ready' where id = '${J.container}'`);
    const t = await planned(J);
    await rec(J, await safe(J, { override: { container: { inherits: true, inherits_from: i.parent }, destination_parent: { audience_fp: FP("8") } } }));
    const ready = () => w.admin(`update fm1_job_containers set state = 'ready' where id = '${J.container}'`);
    await ready();
    await ready();
    await expect(begin(t)).rejects.toThrow(/audience_would_change/);
    await rec(J, await safe(J, { override: { container: { inherits: true, inherits_from: i.parent }, source_parent: { audience_fp: APPROVED.container }, destination_parent: { audience_fp: APPROVED.container } } }));
    // equal parents and equal to the approved audience: the inheriting job folder is safe, but a child inheriting from somewhere else is not
    await rec(J, await safe(J, { override: { container: { inherits: true, inherits_from: i.parent }, source_parent: { audience_fp: APPROVED.container }, destination_parent: { audience_fp: APPROVED.container }, project_root: { inherits: true, inherits_from: "SOME-OTHER-FOLDER" } } }));
    await ready();
    await expect(begin(t)).rejects.toThrow(/project_root: unsafe_inheritance/);
    await rec(J, await safe(J, { override: { container: { inherits: true, inherits_from: i.parent }, source_parent: { audience_fp: APPROVED.container }, destination_parent: { audience_fp: APPROVED.container }, project_root: { inherits: true, inherits_from: i.container, audience_fp: APPROVED.project_root } } }));
    await ready();
    const r = await begin(t);                                                                      // simulated safe success (inheritance equal everywhere)
    expect(r).toMatchObject({ state: "moving" });
    const before = (await trans(w, t)).access_before as Row;
    expect(before).toMatchObject({ container: APPROVED.container, sales_root: APPROVED.sales_root, project_root: APPROVED.project_root });
    // finish with NO evidence after the move: not verified, held for review with the gaps kept
    const f = await finish(J, t);
    expect(f).toMatchObject({ state: "needs_review", reason: "permissions" });
    expect(((await trans(w, t)).observed as Row).access_gaps).toEqual(expect.arrayContaining([{ role: "container", code: "no_evidence" }]));
    expect((await cont(w, J.container)).state).toBe("needs_review");
  });

  it("E5. after the move the same evidence is re-read: an unchanged picture verifies the move; a changed audience or an unreadable one holds it for review; nothing is granted either way", async () => {
    const A = await readyJob(w, "E5a"); const B = await readyJob(w, "E5b"); const C = await readyJob(w, "E5c");
    for (const job of [A, B, C]) await w.win(job.opp);
    const run = async (job: Job, after: (j: Job) => Promise<Row[] | null>) => {
      const t = await planned(job);
      await rec(job, await safe(job));
      await begin(t);
      const a = await after(job);
      if (a) await rec(job, a);
      return { t, f: await finish(job, t) };
    };
    const afterOk = async (job: Job) => [item("destination_parent", "BR-PRG"), ...(await safe(job)).filter((x) => ["container", "sales_root", "project_root"].includes(x.role))];
    const ok = await run(A, afterOk);
    expect(ok.f).toMatchObject({ state: "moved_verified", location: "in_progress" });
    expect((await trans(w, ok.t)).access_after).toMatchObject({ container: APPROVED.container });
    const drift = await run(B, async (job) => (await afterOk(job)).map((x) => (x.role === "sales_root" ? { ...x, audience_fp: FP("6") } : x)));
    expect(drift.f).toMatchObject({ state: "needs_review", reason: "permissions" });
    expect(((await trans(w, drift.t)).observed as Row).access_gaps).toEqual(expect.arrayContaining([{ role: "sales_root", code: "audience_not_approved" }]));
    const unreadable = await run(C, async (job) => (await afterOk(job)).map((x) => (x.role === "container" ? { ...x, complete: false, audience_fp: null } : x)));
    expect(unreadable.f).toMatchObject({ state: "needs_review", reason: "permissions" });
    expect(((await trans(w, unreadable.t)).observed as Row).access_gaps).toEqual(expect.arrayContaining([{ role: "container", code: "incomplete" }]));
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_access_evidence where container_id in ('${A.container}', '${B.container}', '${C.container}')`))[0]!.n).toBeGreaterThan(14);   // evidence kept, never overwritten
  });

  it("E6. recovery: a move found at its destination after a timeout is verified only with fresh evidence; a ready folder whose audience drifts is flagged for review with the evidence preserved", async () => {
    const R = await readyJob(w, "E6");
    await w.win(R.opp);
    const t = await planned(R);
    await rec(R, await safe(R));
    await begin(t);
    const obs = await observedOk(R, t);
    const noEvidence = await w.srv<Row>(`fm1_transition_reconcile('${w.U.pm}', '${t}', '${JSON.stringify({ ...obs, found: true })}'::jsonb)`);
    expect(noEvidence).toMatchObject({ state: "needs_review", reason: "permissions" });           // the destination may be right but access could not be re-read
    // a manager accepts the real state, then evidence is recorded for the ready folder
    await w.srv(`fm1_container_reconcile('${w.U.jz}', '${R.container}', '${JSON.stringify({ item_id: obs.item_id, parent_item_id: "BR-PRG", name: obs.name, chain_ok: true, branch_kind: "in_progress", path: `Projects in Progress/${obs.name}` })}'::jsonb, '{"reviewed": true}'::jsonb)`);
    expect((await cont(w, R.container)).state).toBe("ready");
    const i = await ids(R);
    expect(await rec(R, [item("container", i.container)])).toMatchObject({ recorded: 1, drift: [], flagged: false });
    expect(await rec(R, [item("container", i.container, { audience_fp: FP("5") })])).toMatchObject({ recorded: 1, drift: [{ role: "container" }], flagged: true });
    expect((await cont(w, R.container)).state).toBe("needs_review");
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_access_evidence where container_id = '${R.container}' and scope_role = 'container'`))[0]!.n).toBeGreaterThanOrEqual(2);
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_audit where container_id = '${R.container}' and event = 'container_flagged'`))[0]!.n).toBe(1);
  });

  it("E7. the direct folder shortcut: allowed only with current, complete, approved evidence for the job folder and the folder being opened; each gap is named; a person outside the pilot is told nothing", async () => {
    const S = await readyJob(w, "E7");
    const i = await ids(S);
    const check = (user: string, kind: string) => w.call<Row | null>(user, `fm1_direct_open_check('${S.container}', '${kind}')`);
    expect(await check(w.U.pm, "project")).toMatchObject({ allowed: false });
    expect((await check(w.U.pm, "project"))!.gaps).toEqual(expect.arrayContaining([{ role: "container", code: "no_evidence" }, { role: "project_root", code: "no_evidence" }]));
    await rec(S, [item("container", i.container), item("project_root", i.project)]);
    expect(await check(w.U.pm, "project")).toMatchObject({ allowed: true, gaps: [] });
    expect(await check(w.U.sara, "enquiry")).toMatchObject({ allowed: false });                  // Sales needs ITS folder's evidence
    await rec(S, [item("sales_root", i.sales)]);
    expect(await check(w.U.sara, "enquiry")).toMatchObject({ allowed: true });
    const ready = () => w.admin(`update fm1_job_containers set state = 'ready' where id = '${S.container}'`);
    expect(await rec(S, [item("project_root", i.project, { audience_fp: FP("9") })])).toMatchObject({ flagged: true });        // a ready folder whose audience differs from the approved one is flagged too
    await ready();
    expect((await check(w.U.pm, "project"))!.gaps).toEqual([{ role: "project_root", code: "audience_not_approved" }]);
    await rec(S, [item("project_root", i.project, { complete: false, audience_fp: null })]);
    await ready();
    expect((await check(w.U.pm, "project"))!.gaps).toEqual([{ role: "project_root", code: "incomplete" }]);
    await rec(S, [item("project_root", i.project)]);
    await age(S, 20);
    expect((await check(w.U.pm, "project"))!.gaps).toEqual(expect.arrayContaining([{ role: "project_root", code: "expired" }]));
    await rec(S, [item("container", i.container), item("project_root", i.project)]);
    expect(await check(w.U.pm, "project")).toMatchObject({ allowed: true });
    await w.admin(`update fm1_job_containers set state = 'needs_review' where id = '${S.container}'`);
    expect(await check(w.U.pm, "project")).toMatchObject({ allowed: false, gaps: [{ role: "container", code: "not_ready" }] });
    await w.admin(`update fm1_job_containers set state = 'ready' where id = '${S.container}'`);
    await w.admin(`select fm1_boundary_clear('${w.CO}')`);
    expect(await check(w.U.pm, "project")).toMatchObject({ allowed: false });                    // the owner's statement must stand too
    await w.admin(`select fm1_boundary_attest('${w.CO}', 'Fictional Owner', 'checked')`);
    await w.admin(`update file_pilot_participants set removed_at = now() where user_id = '${w.U.mem}'`);
    expect(await check(w.U.mem, "project")).toBeNull();
    await w.admin(`update file_pilot_participants set removed_at = null where user_id = '${w.U.mem}'`);
    await expect(check(w.U.outsider, "project")).rejects.toThrow(/Not allowed/);
  });

  it("E8. the evidence and the approved audiences are owner/server only, append-only, shape-checked and audited; no application role can read or change them", async () => {
    const S = await readyJob(w, "E8");
    const i = await ids(S);
    await expect(rec(S, [item("container", i.container)], w.U.outsider)).rejects.toThrow(/Not allowed/);
    await expect(rec(S, [item("container", i.container)], w.U.x2)).rejects.toThrow(/Not allowed/);
    await expect(rec(S, [item("nonsense", i.container)])).rejects.toThrow(/role/);
    await expect(rec(S, [item("container", i.container, { audience_fp: "not-a-hash" })])).rejects.toThrow(/fingerprint/);
    await expect(rec(S, [item("container", i.container, { complete: true, audience_fp: null })])).rejects.toThrow(/fingerprint/);
    await expect(rec(S, [item("container", i.container, { inherits: true, inherits_from: null })])).rejects.toThrow(/inherit/);
    await expect(rec(S, Array.from({ length: 11 }, () => item("container", i.container)))).rejects.toThrow(/at most 10/);
    expect(await rec(S, [item("container", i.container)])).toMatchObject({ recorded: 1 });
    await expect(w.admin(`update fm1_access_evidence set complete = false where container_id = '${S.container}'`)).rejects.toThrow(/append-only/);
    await expect(w.admin(`delete from fm1_access_evidence where container_id = '${S.container}'`)).rejects.toThrow(/append-only/);
    await expect(w.call(w.U.pm, `fm1_boundary_audience_set('${w.CO}', 'container', '${FP("1")}', 'x')`)).rejects.toThrow(/permission denied/);
    await expect(w.call(w.U.pm, `fm1_access_evidence_record('${w.U.pm}', '${S.container}', '[]'::jsonb)`)).rejects.toThrow(/permission denied/);
    // no policy and no table privilege (the hosted-defaults rehearsal in fm_privileges_packs proves the privilege): an application session sees nothing of it, with or without the blanket test grant
    expect(await db.asUser(w.U.pm, async (q) => { try { return (await q(`select * from fm1_access_evidence`)).rows.length; } catch (e) { return /permission denied/.test(String(e)) ? 0 : -1; } })).toBe(0);
    await expect(w.admin(`select fm1_boundary_audience_set('${w.CO}', 'container', 'zz', 'x')`)).rejects.toThrow(/fingerprint/);
    await expect(w.admin(`select fm1_boundary_audience_set('${w.CO}', 'branch', '${FP("1")}', 'x')`)).rejects.toThrow(/role/);
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_audit where event in ('boundary_audience_set', 'access_evidence_recorded')`))[0]!.n).toBeGreaterThan(3);
    // the evidence names folder ids and fingerprints only: no principal, e-mail or address is ever stored
    const cols = (await w.admin<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'fm1_access_evidence'`)).map((c) => c.column_name).sort();
    expect(cols).toEqual(["audience_fp", "captured_at", "complete", "company_id", "container_id", "drive_ref", "id", "inherits", "inherits_from", "item_id", "recorded_by", "scope_role"].sort());
  });
});
