import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { evidenceSql, buildWorld, confirmAll, cont, FP, id, readyJob, session, switchOn, trans, type Job, type Row, type World } from "./fm_qa2_support";

// QA2 (row 92 correction), items A and B: transfer evidence (a started, unfinished direct upload) and the completion gate. Fictional data, disposable database.
describe("QA2 A: a started, unfinished direct transfer is recorded as metadata and blocks completion and return", () => {
  const db = new RlsTestDatabase();
  let w: World; let J: Job;
  const start = (actor: string, key: string, kind = "task_file", scope: [string, string] = ["project", J?.proj], ref = "task-1", exp = "now() + interval '1 hour'") =>
    w.srv<Row>(`fm1_transfer_start('${actor}', '${scope[0]}', '${scope[1]}', '${kind}', '${ref}', '${key}', ${exp})`);
  const open = (actor: string) => w.call<Row>(actor, `fm1_open_file_work('${J.container}')`);
  const finish = (actor: string, t: string) => w.srv<Row>(`fm1_transfer_finish('${actor}', '${t}')`);
  const cancel = (actor: string, t: string, why = "closed the tab") => w.srv<Row>(`fm1_transfer_cancel('${actor}', '${t}', '${why}')`);

  beforeAll(async () => {
    await db.setup();
    w = await buildWorld(db);
    await switchOn(w);
    J = await readyJob(w, "A");
  }, 180_000);
  afterAll(async () => db.teardown());

  it("A1. with FM1 off nothing is stored and the server is told the transfer is untracked (behaviour as before)", async () => {
    await w.admin(`select fm1_settings_set('${w.CO}', false, false)`);
    const r = await start(w.U.eng, "k-off");
    expect(r).toMatchObject({ tracked: false, id: null });
    expect(await w.admin(`select 1 from fm1_transfer_attempts`)).toHaveLength(0);
    await switchOn(w);
  });

  it("A2. a started transfer is counted for ANY window of anyone who may read the job, and blocks the completion plan and the move start (re-checked inside begin)", async () => {
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${J.proj}'`);
    const t = await start(w.U.eng, "k-1");
    expect(t).toMatchObject({ tracked: true, state: "started" });
    expect(await open(w.U.pm)).toMatchObject({ transfers: 1, total: 1 });            // a second window / another person
    expect(await open(w.U.eng)).toMatchObject({ transfers: 1, total: 1 });
    await w.win(J.opp);
    const p1 = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_in_progress')`);
    expect(p1.checks.warnings).toContain("open_file_work");                          // the handover itself stays possible (existing rule), the risk is shown
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${p1.id}', 'test')`);
    await finish(w.U.eng, t.id as string);
    expect(await open(w.U.pm)).toMatchObject({ transfers: 0, total: 0 });
  });

  it("A3. completion: a started transfer blocks the plan AND begin even when it started after confirmation; finishing clears it; a second window sees the same", async () => {
    // move the container to in_progress for real so a completion move applies
    const p1 = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_in_progress')`);
    await confirmAll(w, p1.id, w.U.pm);
    await w.admin(evidenceSql(p1.id, null));
    await w.srv(`fm1_transition_begin('${w.U.pm}', '${p1.id}', null, '${FP("a")}')`);
    await w.admin(evidenceSql(p1.id, null));
    await w.srv(`fm1_transition_finish('${w.U.pm}', '${p1.id}', '${JSON.stringify({ item_id: (await cont(w, J.container)).item_id, parent_item_id: "BR-PRG", name: (await trans(w, p1.id)).to_name, chain_ok: true, perm_readable: true, perm_fp_after: FP("a") })}'::jsonb)`);
    const p = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_completed')`);
    expect(p.checks.blocking).not.toContain("open_file_work");
    await confirmAll(w, p.id, w.U.pm);
    const t = await start(w.U.eng, "k-2");                                            // started AFTER the confirmation, BEFORE begin
    expect(await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_completed')`)).toMatchObject({ existing: true, checks: { blocking: ["open_file_work"] } });
    await expect(w.srv(`fm1_transition_begin('${w.U.pm}', '${p.id}', 'YEAR-CMP', '${FP("a")}')`)).rejects.toThrow(/blocked: open_file_work/);
    expect(await open(w.U.eng)).toMatchObject({ transfers: 1 });
    await finish(w.U.eng, t.id as string);
    expect((await trans(w, p.id)).state).toBe("confirmed");
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${p.id}', 'test')`);
  });

  it("A4. the same start repeated after a lost reply is the same transfer (one row); a different key is a second transfer; Sales and project starts both count", async () => {
    const a = await start(w.U.eng, "k-lost"); const b = await start(w.U.eng, "k-lost");
    expect(b).toMatchObject({ id: a.id, reused: true });
    const s = await w.srv<Row>(`fm1_transfer_start('${w.U.sara}', 'enquiry', '${J.opp}', 'sales_request', 'req-1', 'k-sales', now() + interval '1 hour')`);
    expect(s.tracked).toBe(true);
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_transfer_attempts where state = 'started'`))[0]!.n).toBe(2);
    expect(await open(w.U.pm)).toMatchObject({ transfers: 2 });
    await finish(w.U.eng, a.id as string); await finish(w.U.sara, s.id as string);
  });

  it("A5. finish and cancel are idempotent; cancel clears; a finished transfer cannot be un-finished; only the starter or someone who manages the record may close one; strangers and other companies are refused", async () => {
    const t = await start(w.U.eng, "k-c");
    await expect(cancel(w.U.outsider, t.id as string)).rejects.toThrow(/Not allowed/);
    await expect(cancel(w.U.mem, t.id as string)).rejects.toThrow(/Not allowed/);        // another member who did not start it and does not manage
    expect(await cancel(w.U.pm, t.id as string)).toMatchObject({ state: "cancelled" });    // the project manager clears a stuck one
    expect(await cancel(w.U.eng, t.id as string)).toMatchObject({ state: "cancelled" });
    expect(await open(w.U.pm)).toMatchObject({ transfers: 0 });
    const u = await start(w.U.eng, "k-f");
    expect(await finish(w.U.eng, u.id as string)).toMatchObject({ state: "finished" });
    expect(await finish(w.U.eng, u.id as string)).toMatchObject({ state: "finished" });
    expect(await cancel(w.U.eng, u.id as string)).toMatchObject({ state: "finished" });       // finished stays finished
    await expect(w.srv(`fm1_transfer_finish('${w.U.x2}', '${u.id}')`)).rejects.toThrow(/Not allowed/);
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_audit where event in ('transfer_started', 'transfer_finished', 'transfer_cancelled')`))[0]!.n).toBeGreaterThan(3);
  });

  it("A6. expiry: an expired transfer stops blocking (its session is dead) but is still shown, with a warning, until someone resolves it", async () => {
    const t = await start(w.U.eng, "k-exp", "task_file", ["project", J.proj], "task-1", "now() + interval '2 seconds'");
    expect(await open(w.U.pm)).toMatchObject({ transfers: 1, transfers_expired: 0 });
    await w.admin(`select pg_sleep(2.2)`);
    expect(await open(w.U.pm)).toMatchObject({ transfers: 0, transfers_expired: 1, total: 0 });
    const plan = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_completed')`);
    expect(plan.checks.blocking).not.toContain("open_file_work");
    expect(plan.checks.warnings).toContain("transfer_expired");
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${plan.id}', 'test')`);
    expect(await finish(w.U.eng, t.id as string)).toMatchObject({ state: "finished" });     // a late registration still closes it
    expect(await open(w.U.pm)).toMatchObject({ transfers_expired: 0 });
    // an expiry in the past, or absurdly far away, is bounded
    await expect(start(w.U.eng, "k-past", "task_file", ["project", J.proj], "t", "now() - interval '1 minute'")).rejects.toThrow(/expiry/);
    const far = await start(w.U.eng, "k-far", "task_file", ["project", J.proj], "t", "now() + interval '400 days'");
    expect(new Date(far.expires_at as string).getTime() - Date.now()).toBeLessThan(8 * 24 * 3600 * 1000);
    await cancel(w.U.eng, far.id as string);
    const none = await start(w.U.eng, "k-null", "task_file", ["project", J.proj], "t", "null");
    expect(new Date(none.expires_at as string).getTime()).toBeGreaterThan(Date.now());
    await cancel(w.U.eng, none.id as string);
  });

  it("A7. only metadata is stored: no address, token or bytes column exists and a URL or oversized reference is refused", async () => {
    const cols = (await w.admin<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'fm1_transfer_attempts'`)).map((c) => c.column_name);
    expect(cols.sort()).toEqual(["actor_id", "company_id", "expires_at", "expiry_known", "id", "item_kind", "item_ref", "scope_id", "scope_kind", "start_key", "started_at", "state", "state_at"].sort());
    await expect(start(w.U.eng, "k-url", "task_file", ["project", J.proj], "https://tenant.sharepoint.example/upload?tempauth=abc")).rejects.toThrow(/reference/);
    await expect(start(w.U.eng, "k-long", "task_file", ["project", J.proj], "x".repeat(70))).rejects.toThrow(/reference/);
    await expect(start(w.U.eng, "k-kind", "weird_kind")).rejects.toThrow(/kind/);
    await expect(start(w.U.outsider, "k-out")).rejects.toThrow(/Not allowed/);
    await expect(start(w.U.x2, "k-x2")).rejects.toThrow(/Not allowed/);
    const dump = JSON.stringify(await w.admin(`select * from fm1_transfer_attempts`));
    expect(dump).not.toMatch(/https?:|tempauth|sharepoint/i);
  });

  it("A8. a start is refused while a move is in progress; a start racing a begin ends up either counted by begin or refused, never lost (two sessions)", async () => {
    const p = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_completed')`);
    await confirmAll(w, p.id, w.U.pm);
    // session 1 begins (holds the container lock until it commits), session 2 tries to start a transfer meanwhile
    const s1 = await session(db); const s2 = await session(db);
    try {
      await w.admin(evidenceSql(p.id, "YEAR-CMP"));
      await s1.query("begin");
      await s1.query(`select fm1_transition_begin('${w.U.pm}', '${p.id}', 'YEAR-CMP', '${FP("a")}')`);
      const racing = s2.query(`select fm1_transfer_start('${w.U.eng}', 'project', '${J.proj}', 'task_file', 'task-9', 'k-race', now() + interval '1 hour') as v`).then((r) => ({ ok: r.rows[0].v }), (e: Error) => ({ err: e.message }));
      await new Promise((r) => setTimeout(r, 400));
      await s1.query("commit");
      const res = await racing;
      expect("err" in res ? res.err : "started").toMatch(/being moved|moved/);
    } finally { await s1.end(); await s2.end(); }
    expect((await cont(w, J.container)).state).toBe("moving");
    await expect(start(w.U.eng, "k-during")).rejects.toThrow(/being moved/);
    expect((await w.admin<{ n: number }>(`select count(*)::int n from fm1_transfer_attempts where start_key = 'k-race'`))[0]!.n).toBe(0);
  });
});

describe("QA2 B: the completion gate counts required evidence, never clears on an unknown or denied check, and keeps missing apart from unchecked", () => {
  const db = new RlsTestDatabase();
  let w: World; let J: Job; let P = ""; let E = ""; let WSP = "";
  const gate = () => w.call<Row>(w.U.pm, `fm2_completion_gate('${P}')`);
  const item = async (cat: string, stage: string, label: string, extra = "") => (await w.admin<{ id: string }>(`insert into fm2_items (company_id, scope_kind, scope_id, category, label, stage, created_by${extra ? ", " + extra.split("|")[0] : ""}) values ('${w.CO}', 'project', '${P}', '${cat}', '${label}', '${stage}', '${w.U.pm}'${extra ? ", " + extra.split("|")[1] : ""}) returning id`))[0]!.id;
  const clean = () => w.admin(`delete from fm2_file_checks where item_id in (select id from fm2_items where scope_id = '${P}'); delete from fm2_items where scope_id = '${P}'`);
  // D8: attached BEFORE completion (the project is opened for this one step and completed again); a completed project takes no new file.
  const cloudFile = async (itemId: string, rev = "r1") => {
    const P = (await w.admin(`select w.scope_id as p from file_workspaces w where w.id = '${WSP}' and w.scope_kind = 'project'`))[0]?.p as string | undefined;
    const was = P ? ((await w.admin(`select status from proj_projects where id = '${P}'`))[0]?.status as string) : "";
    if (P && was === "completed") await w.admin(`update proj_projects set status = 'in_progress' where id = '${P}'`);
    const f = await w.srv<string>(`proj_cloud_file_record('${w.U.eng}', '${WSP}', '${itemId}', '${rev}', 'etag', 'f-${itemId}.mp4', 1000, 'video/mp4', 'selected')`);
    if (P && was === "completed") await w.admin(`update proj_projects set status = 'completed' where id = '${P}'`);
    return f;
  };
  const attach = async (it: string, file: string) => w.admin(`update fm2_items set proj_file_id = '${file}' where id = '${it}'`);
  const observe = (itemId: string, version: string | null, state = "matched", at = "now() + interval '1 minute'") => w.admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by, observed_at) values ('${WSP}', '${itemId}', 'working_file', 'v.mp4', ${version ? `'${version}'` : "null"}, '${state}', '${w.U.eng}', ${at})
      on conflict (workspace_id, drive_item_id) do update set observed_version = excluded.observed_version, state = excluded.state, observed_at = excluded.observed_at`);

  beforeAll(async () => {
    await db.setup();
    w = await buildWorld(db);
    await switchOn(w, { fm2: true });
    J = await readyJob(w, "B"); P = J.proj; E = J.opp; WSP = J.wsP;
  }, 180_000);
  afterAll(async () => db.teardown());

  it("B1. required editable sources and approvals (design and review stages) count; optional work does not; a project with none of the required kinds is unchecked, never clear", async () => {
    expect(await gate()).toMatchObject({ state: "unchecked", reason: "no_requirements" });
    const src = await item("editable_source", "design", "Editable source");
    expect(await gate()).toMatchObject({ state: "blocked", unresolved: 1 });
    await w.admin(`update fm2_items set outcome = 'not_applicable', outcome_reason = 'none for this job' where id = '${src}'`);
    const appr = await item("approval", "review", "Client approval");
    expect(await gate()).toMatchObject({ state: "blocked", by_category: { approval: 1 } });
    await w.admin(`update fm2_items set outcome = 'not_applicable', outcome_reason = 'none for this job' where id = '${appr}'`);
    await item("technical_file", "design", "Build notes"); await item("other", "collect", "Extra");
    const g = await gate();
    expect(g).toMatchObject({ state: "clear", unresolved: 0, optional_open: 2 });                      // optional work is reported, never blocking
    await clean();
  });

  it("B2. a received Microsoft item with unknown health (no observation) does NOT clear: the gate is unchecked and says why; a current observation clears; changed and missing block, separately", async () => {
    const it1 = await item("final_export", "delivery", "Final export");
    const f = await cloudFile("cloud-b2");
    await attach(it1, f);
    const g1 = await gate();
    expect(g1).toMatchObject({ state: "unchecked", unresolved: 0 });
    expect(g1.unchecked).toBe(1);
    await observe("cloud-b2", "r1");
    expect(await gate()).toMatchObject({ state: "clear", unchecked: 0 });
    await observe("cloud-b2", "r2", "matched", "now() + interval '2 minutes'");
    expect(await gate()).toMatchObject({ state: "blocked", changed: 1, missing: 0 });
    await observe("cloud-b2", null, "missing", "now() + interval '3 minutes'");
    expect(await gate()).toMatchObject({ state: "blocked", changed: 0, missing: 1 });
    await w.admin(`delete from file_item_refs where drive_item_id = 'cloud-b2'`);
    expect(await gate()).toMatchObject({ state: "unchecked", missing: 0, unchecked: 1 });             // absent observation is unchecked, not missing and not clear
    await clean();
  });

  it("B3. denied and inconclusive checks never clear; a newer successful observation supersedes them; a legacy (non-Microsoft) file needs no observation", async () => {
    const it1 = await item("final_export", "delivery", "Final export");
    const f = await cloudFile("cloud-b3");
    await attach(it1, f);
    await observe("cloud-b3", "r1", "matched", "now() - interval '1 minute'");
    expect(await gate()).toMatchObject({ state: "clear" });
    await w.srv(`fm2_file_check_record('${w.U.pm}', '${it1}', 'denied')`);
    const g = await gate();
    expect(g).toMatchObject({ state: "unchecked", denied: 1, missing: 0 });
    expect(((await w.call<Row>(w.U.pm, `fm2_items_list('project', '${P}', 50, 0)`)).items as Row[])[0]).toMatchObject({ health: "denied" });
    await w.srv(`fm2_file_check_record('${w.U.pm}', '${it1}', 'failed_read')`);
    expect(await gate()).toMatchObject({ state: "unchecked", failed_read: 1, denied: 0 });
    await expect(w.srv(`fm2_file_check_record('${w.U.pm}', '${it1}', 'verified')`)).rejects.toThrow(/result/);
    await expect(w.srv(`fm2_file_check_record('${w.U.outsider}', '${it1}', 'denied')`)).rejects.toThrow(/Not allowed/);
    await observe("cloud-b3", "r1", "matched", "now() + interval '1 minute'");                           // a fresh successful observation after the failed read
    expect(await gate()).toMatchObject({ state: "clear" });
    await clean();
    const it2 = await item("final_export", "delivery", "Legacy export");
    const link = (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${P}', 'link', 'link', 'https://example.test/q', '${w.U.pm}') returning id`))[0]!.id;
    await attach(it2, link);
    expect(await gate()).toMatchObject({ state: "clear" });
    await clean();
  });

  it("B4. the Sales branch: an absent observation of a received Microsoft file is unknown, not missing; a missing one is missing", async () => {
    const wsE = J.wsS;
    const req = (await w.admin<{ id: string }>(`insert into crm_file_requests (opportunity_id, company_id, label, kind, state, owner_id, updated_by) values ('${E}', '${w.CO}', 'Brief doc', 'client_brief', 'awaiting_client', '${w.U.sara}', '${w.U.sara}') returning id`))[0]!.id;
    const file = (await w.admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, url, purpose, uploaded_by) values ('${E}', '${w.CO}', 'link', 'brief', 'https://example.test/b', 'brief', '${w.U.sara}') returning id`))[0]!.id;
    await w.admin(`insert into crm_file_cloud_items (file_id, workspace_id, drive_item_id, version_id, size_bytes, recorded_by) values ('${file}', '${wsE}', 'sales-cloud-1', 'v1', 10, '${w.U.sara}')`);
    await w.admin(`update crm_file_requests set state = 'received', file_id = '${file}' where id = '${req}'`);
    const it1 = (await w.admin<{ id: string }>(`insert into fm2_items (company_id, scope_kind, scope_id, source_kind, source_id, category, label, stage, created_by) values ('${w.CO}', 'enquiry', '${E}', 'crm_request', '${req}', 'brief', 'Brief doc', 'collect', '${w.U.sara}') returning id`))[0]!.id;
    const get = async () => ((await w.call<Row>(w.U.sara, `fm2_items_list('enquiry', '${E}', 50, 0)`)).items as Row[]).find((i) => i.id === it1)!;
    expect(await get()).toMatchObject({ status: "received", health: "unknown" });
    await w.admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by) values ('${wsE}', 'sales-cloud-1', 'enquiry_file', 'b.pdf', null, 'missing', '${w.U.sara}')`);
    expect(await get()).toMatchObject({ health: "missing" });
    await w.admin(`delete from fm2_items where id = '${it1}'`);
  });

  it("B5. a Marketing review item is never proof of delivered documentation, whatever file it carries; a pending one never blocks", async () => {
    const file = (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${P}', 'link', 'Cleared export', 'https://example.test/m', '${w.U.pm}') returning id`))[0]!.id;
    expect(await w.call<number>(w.U.pm, `fm2_marketing_handoff_open('${P}', array['${file}']::uuid[], '${w.U.mkt}')`)).toBe(1);
    expect(await gate()).toMatchObject({ state: "unchecked", reason: "no_requirements" });                // alone: not clear
    await item("final_export", "delivery", "Final export");
    expect(await gate()).toMatchObject({ state: "blocked", unresolved: 1 });                              // the review item's file does not satisfy the missing export
    await clean();
  });

  it("B6. an approved missing_accepted stays visibly Missing and keeps blocking; the effect is explained BEFORE the decision (view and helper), and no waiver or access is created", async () => {
    const it1 = await item("final_export", "delivery", "Final export", "owner_id|'" + w.U.eng + "'");
    expect(await w.call<string>(w.U.pm, `fm2_exception_explain('missing_accepted')`)).toMatch(/stays Missing and still blocks/);
    expect(await w.call<string>(w.U.pm, `fm2_exception_explain('not_applicable')`)).toMatch(/not applicable/i);
    const rev = Number((await w.admin<{ revision: string }>(`select revision from fm2_items where id = '${it1}'`))[0]!.revision);
    await w.call(w.U.eng, `fm2_exception_request('${it1}', 'missing_accepted', 'Client never sent it', ${rev})`);
    const pending = ((await w.call<Row>(w.U.pm, `fm2_items_list('project', '${P}', 50, 0)`)).items as Row[])[0]!;
    expect(pending.exc_effect).toMatch(/stays Missing and still blocks/);
    expect(pending.exc_effect).toMatch(/owner policy/i);
    expect(await gate()).toMatchObject({ state: "blocked", exceptions_pending: 1 });
    await w.call(w.U.pm, `fm2_exception_decide('${it1}', true, null)`);
    const approved = ((await w.call<Row>(w.U.pm, `fm2_items_list('project', '${P}', 50, 0)`)).items as Row[])[0]!;
    expect(approved).toMatchObject({ status: "missing", exc_state: "approved" });
    expect(approved.exc_effect).toMatch(/stays Missing and still blocks/);
    expect(await gate()).toMatchObject({ state: "blocked", missing: 1 });
    await clean();
  });

  it("B7. the move enforces the SAME decision: begin refuses a required source that is open, accepts an unchecked item only with the recorded human check (kept with a snapshot), and refuses once the file changed", async () => {
    await w.admin(`update proj_projects set status = 'completed', completed_at = now() where id = '${P}'`);
    await w.win(E);
    const p0 = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_in_progress')`);
    await confirmAll(w, p0.id, w.U.pm);
    await w.admin(evidenceSql(p0.id, null));
    await w.srv(`fm1_transition_begin('${w.U.pm}', '${p0.id}', null, '${FP("a")}')`);
    await w.admin(evidenceSql(p0.id, null));
    await w.srv(`fm1_transition_finish('${w.U.pm}', '${p0.id}', '${JSON.stringify({ item_id: (await cont(w, J.container)).item_id, parent_item_id: "BR-PRG", name: (await trans(w, p0.id)).to_name, chain_ok: true, perm_readable: true, perm_fp_after: FP("a") })}'::jsonb)`);
    const src = await item("editable_source", "design", "Editable source");
    const plan = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_completed')`);
    expect(plan.checks.blocking).toContain("documents_unresolved");
    await expect(confirmAll(w, plan.id, w.U.pm)).resolves.toBeTruthy();                                // confirmation is possible; begin is the gate
    await expect(w.srv(`fm1_transition_begin('${w.U.pm}', '${plan.id}', 'YEAR-CMP', '${FP("a")}')`)).rejects.toThrow(/blocked: documents_unresolved/);
    const f = await cloudFile("cloud-b7");
    await attach(src, f);                                                                              // received, health unknown
    const t = await w.srv<Row>(`fm1_transition_get('${plan.id}')`).catch(() => null);
    expect(t).toBeNull();                                                                              // (service role has no session: the reader function is for people)
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${plan.id}', 'replan')`);
    const plan2 = await w.srv<Row>(`fm1_transition_plan('${w.U.pm}', '${J.container}', 'to_completed')`);
    expect(plan2.checks).toMatchObject({ documents: "unchecked", blocking: [] });
    await expect(confirmAll(w, plan2.id, w.U.pm, JSON.stringify({ access_boundary: true, active_editing: true, linked_media: true }))).rejects.toThrow(/Every required check/);
    expect((await w.call<Row>(w.U.pm, `fm1_transition_get('${plan2.id}')`)).requires).toContain("documents");
    await confirmAll(w, plan2.id, w.U.pm);
    const kept = (await trans(w, plan2.id)).confirmation as Row;
    expect(kept.documents).toBe(true);
    expect(kept.documents_snapshot).toMatchObject({ state: "unchecked", unchecked: 1 });                 // the evidence behind the human check is kept
    await observe("cloud-b7", "r1", "matched", "now() - interval '1 minute'");
    await observe("cloud-b7", "r2", "matched", "now() + interval '1 minute'");                           // changed after the confirmation
    await expect(w.srv(`fm1_transition_begin('${w.U.pm}', '${plan2.id}', 'YEAR-CMP', '${FP("a")}')`)).rejects.toThrow(/blocked: documents_unresolved/);
    await w.srv(`fm1_transition_cancel('${w.U.pm}', '${plan2.id}', 'test')`);
    expect(id()).toBeTruthy();
  });
});
