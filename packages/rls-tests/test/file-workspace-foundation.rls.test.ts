import { readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// File workspace foundation (migration 20270124000500): switch off by default, identity binding, one entry per item, server-attested, write-once protected copy that gates approval. Fictional data. Every refusal and success below is observed as the signed-in person under the
// normal app role; a privileged connection only builds the fixtures. The case: a salesperson (sara) holds a client brief, a drawing, and a priced PO on one enquiry.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const id = () => randomUUID();
const CO = id();
const U = { jz: id(), rf: id(), sara: id(), omar: id(), pm: id(), eng: id(), crew: id(), outsider: id() };
const M3 = "20270124000300_proj_file_reference_guard.sql";

const SHA = "a".repeat(64);
describe("File workspaces: off by default, bound by identity, write-once evidence", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = unknown>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  let OPP = "", P = "", TASK = "", WS = "", V1 = "", V2 = "", V4 = "";
  // binding is SERVER-ONLY: the trusted connection acts FOR the person it authenticated, and the database decides what that person may do; the canonical path comes from the record itself
  const canon = async (kind: string, scope: string) => (await admin<{ p: string }>(`select file_canonical_path('${kind}', '${scope}') as p`))[0]!.p;
  const ws = async (user: string, kind: string, scope: string, drive = "drive-1", root = "root-1", pathKey?: string) => (await admin<{ v: string }>(`select file_workspace_bind('${user}', '${kind}', '${scope}', 'tenant-1', 'site-1', '${drive}', '${root}', '${pathKey ?? await canon(kind, scope)}') as v`))[0]!.v;

  beforeAll(async () => {
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Files LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@file-ws.test')`).join(", ")};`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M3).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.rf}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.crew}', '${CO}', '{}'), ('${U.sara}', '${CO}', '{}');`);
    for (const f of [M3, "20270124000400_handover_inputs.sql", "20270124000500_file_integration_foundation.sql"]) await db.applyMigration(f);
    const org = (await db.asUserCommit(U.jz, async (q) => (await q(`select crm_create_organisation_profile(p_name => 'Fictional Expo Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    OPP = (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, currency) values ('${CO}', 'OPP-FW-0001', 'Fictional enquiry', 'qualified', 'direct_client', '${org}', '${U.sara}', '${U.sara}', 'AED') returning id`))[0]!.id;
    P = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', 'UAE-P-2027-0001', 'Fictional Files Project', 'internal', 'in_progress', '${U.pm}', '${U.pm}') returning id`))[0]!.id;
    await admin(`
      insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${P}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values ('${P}', '${U.pm}', 'pm'), ('${P}', '${U.eng}', 'member');`);
    TASK = (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P}', 'Fictional video', '${U.eng}', '${U.pm}') returning id`))[0]!.id;
    const f = async (n: string) => (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P}', 'file', '${n}', '${n}.pdf', '${P}/${id()}/${id()}-${n}.pdf', 'application/pdf', 10, '${U.eng}') returning id`))[0]!.id;
    V1 = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', 1, '${await f("v1")}', '${U.eng}') returning id`))[0]!.id;
  });
  afterAll(async () => db.teardown());

  it("is OFF by default: nothing can be bound or recorded and the state reads false", async () => {
    expect(await call(U.pm, `file_integration_enabled('${CO}')`)).toBe(false);
    await expect(ws(U.pm, "project", P)).rejects.toThrow(/switched off/);
    expect(await admin(`select 1 from file_workspaces`)).toHaveLength(0);
  });

  it("the switch needs the site and library to be configured, and is not writable by any staff role", async () => {
    await expect(admin(`insert into file_integration_settings (company_id, microsoft_enabled) values ('${CO}', true)`)).rejects.toThrow(/file_integration_configured/);
    await expect(db.asUserCommit(U.jz, async (q) => q(`update file_integration_settings set microsoft_enabled = true`))).rejects.toThrow(/permission denied/);
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref) values ('${CO}', true, 'tenant-1', 'site-1', 'drive-1')`);
    expect(await call(U.pm, `file_integration_enabled('${CO}')`)).toBe(true);
    expect(await call(U.outsider, `file_integration_enabled('${CO}')`)).toBe(false);
  });

  it("binding is idempotent, checked against the configured site, and never silently rebound", async () => {
    WS = await ws(U.pm, "project", P);
    expect(await ws(U.pm, "project", P)).toBe(WS);
    await expect(ws(U.pm, "project", P, "drive-1", "root-OTHER")).rejects.toThrow(/another location/);
    await expect(ws(U.pm, "project", P, "drive-FOREIGN")).rejects.toThrow(/not the configured/);
    await expect(ws(U.eng, "project", P)).rejects.toThrow(/Not allowed/);
    expect(await admin(`select 1 from file_workspaces`)).toHaveLength(1);
  });

  it("who may create folders is decided in the database first: the manager provisions, the assignee opens only their own task, a peer or outsider gets nothing, and an off switch gives nothing to anyone", async () => {
    const auth = (u: string, kind: string, scope: string, task: string | null = null) => call<string | null>(u, `file_folder_authority('${kind}', '${scope}', ${task ? `'${task}'` : "null"})`);
    expect(await auth(U.pm, "project", P)).toBe("provision");
    expect(await auth(U.eng, "project", P, TASK)).toBe("task");                               // the assignee, for THEIR task only
    expect(await auth(U.eng, "project", P)).not.toBe("provision");
    expect(await auth(U.crew, "project", P, TASK)).not.toBe("task");                         // another member is not the task's assignee
    expect(await auth(U.outsider, "project", P, TASK)).toBeNull();
    expect(await auth(U.sara, "enquiry", OPP)).toBe("provision");                             // the enquiry owner
    expect(await auth(U.omar, "enquiry", OPP)).toBe("read");                                  // a Sales peer reads, never provisions
    expect(await auth(U.pm, "enquiry", OPP)).toBeNull();
    await admin(`update file_integration_settings set microsoft_enabled = false`);
    for (const [u, k, sc] of [[U.pm, "project", P], [U.eng, "project", P], [U.sara, "enquiry", OPP]] as const) expect(await auth(u, k, sc, TASK), `${u} while off`).toBeNull();
    await admin(`update file_integration_settings set microsoft_enabled = true`);
  });

  it("an enquiry workspace: every Sales member of the company READS it; only the owner or a founder manages it; the PM is refused", async () => {
    await expect(ws(U.pm, "enquiry", OPP)).rejects.toThrow(/Not allowed/);
    await expect(ws(U.omar, "enquiry", OPP)).rejects.toThrow(/Not allowed/);                 // a peer reads, but binding is an action
    expect(await ws(U.sara, "enquiry", OPP, "drive-1", "root-enq")).toBeTruthy();
    expect(await call(U.rf, `file_workspace_get('enquiry', '${OPP}')`)).toMatchObject({ root_item_id: "root-enq" });
    expect(await call(U.omar, `file_workspace_get('enquiry', '${OPP}')`)).toMatchObject({ root_item_id: "root-enq" });
    await expect(call(U.pm, `file_workspace_get('enquiry', '${OPP}')`)).rejects.toThrow(/Not allowed/);
    const recA = (actor: string, ws_: string, item: string, purpose: string, task: string | null, lang: string | null) => admin(`select file_item_ref_record('${actor}', '${ws_}', '${item}', '${purpose}', ${task ? `'${task}'` : "null"}, ${lang ? `'${lang}'` : "null"}, 'x.pdf', null, null, 1, 'matched')`);
    const enqWs = (await admin<{ id: string }>(`select id from file_workspaces where scope_kind = 'enquiry'`))[0]!.id;
    await recA(U.omar, enqWs, "enq-item-1", "enquiry_file", null, null);                         // a PEER pressing Check now records what the cloud shows: a read right is enough, no write right is granted
    await expect(recA(U.pm, enqWs, "enq-item-2", "enquiry_file", null, null)).rejects.toThrow(/Not allowed/);      // the PM cannot read the commercial enquiry
    await expect(recA(U.omar, enqWs, "enq-item-3", "working_file", null, null)).rejects.toThrow(/does not belong/);   // a project item in an enquiry workspace is refused
    expect(await admin(`select 1 from crm_opportunities where id = '${OPP}' and owner_id = '${U.sara}'`)).toHaveLength(1);   // reading changed nothing and gave nobody a write
    await expect(call(U.omar, `file_item_ref_record('${U.omar}', '${enqWs}', 'x', 'enquiry_file', null, null, 'x.pdf', null, null, 1, 'matched')`)).rejects.toThrow(/permission denied/);   // a signed-in client cannot call it at all
    await expect(call(U.sara, `file_workspace_bind('${U.sara}', 'enquiry', '${OPP}', 'tenant-1', 'site-1', 'drive-1', 'forged-root', 'Sales/2027/X')`)).rejects.toThrow(/permission denied/);
    await expect(ws(U.sara, "enquiry", OPP, "drive-1", "root-enq", "Sales/2027/ANOTHER")).rejects.toThrow(/not the one for this record/);   // a forged path is refused
  });

  it("the same cloud item seen twice (Explorer sync and web) is ONE entry; a task and language stick once set", async () => {
    const rec = async (user: string, name: string, lang: string | null) => (await admin<{ v: string }>(`select file_item_ref_record('${user}', '${WS}', 'item-77', 'working_file', '${TASK}', ${lang ? `'${lang}'` : "null"}, '${name}', 'etag-1', 'v3', 100, 'matched') as v`))[0]!.v;
    const a = await rec(U.eng, "video-en.mp4", "en");
    const b = await rec(U.eng, "video-en (renamed).mp4", "en");
    expect(b).toBe(a);   // the same item seen again, renamed: one entry
    await expect(rec(U.eng, "video-en (moved).mp4", "ar")).rejects.toThrow(/another task or language/);   // the item turned up in the other language's folder: refused, never re-labelled
    const row = (await admin<{ observed_name: string; language: string }>(`select observed_name, language from file_item_refs where drive_item_id = 'item-77'`))[0]!;
    expect(row).toMatchObject({ observed_name: "video-en (renamed).mp4", language: "en" });
    await expect(admin(`select file_item_ref_record('${U.crew}', '${WS}', 'item-78', 'working_file', '${TASK}', 'en', 'x.mp4', null, null, 1, 'matched')`)).rejects.toThrow(/Not allowed/);   // a crew member of another task
    await expect(admin(`select file_item_ref_record('${U.eng}', '${WS}', 'item-79', 'working_file', '${TASK}', 'fr', 'x.mp4', null, null, 1, 'matched')`)).rejects.toThrow(/one language/);
  });

  const begin = (v: string, actor: string) => admin(`select proj_pilot_submission_begin('${v}', '${WS}', '${actor}')`);
  const SRC = "b".repeat(64);
  // The evidence must match what the SUBMISSION itself recorded: its digest, source item and revision, and the stored file's size (10 for the fixture files, 100 for newVersionFile).
  const attest = (v: string, item: string, ver: string, o: { sha?: string; src?: string; srcVer?: string; size?: number } = {}) => admin<{ id: string }>(`select proj_protected_copy_attest('${v}', '${o.src ?? "work-1"}', '${o.srcVer ?? "w-v4"}', '${item}', '${ver}', '${o.sha ?? SRC}', ${o.size ?? 10}) as id`).then((r) => r[0]!.id);
  const seedSubmission = (v: string, by: string) => admin(`insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by, source_sha256, source_item_id, source_version_id, language) values ('${v}', '${WS}', '${by}', '${SRC}', 'work-1', 'w-v4', 'en')`);

  it("ordinary clients cannot begin or attest evidence: only the trusted server path can", async () => {
    await expect(call(U.eng, `proj_pilot_submission_begin('${V1}', '${WS}', '${U.eng}')`)).rejects.toThrow(/permission denied/);
    await expect(call(U.pm, `proj_protected_copy_attest('${V1}', 'a', 'b', 'c', 'd', '${SHA}', 1)`)).rejects.toThrow(/permission denied/);
    await expect(call(U.pm, `proj_protected_copy_mark('${V1}', 'withdrawn')`)).rejects.toThrow(/permission denied/);
    await expect(db.asUserCommit(U.eng, async (q) => q(`insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by) values ('${V1}', '${WS}', '${U.eng}')`))).rejects.toThrow(/permission denied/);
  });

  it("a pilot submission cannot be begun for someone else's task; evidence is pending, then verified, bound once; no fallback to latest", async () => {
    await expect(begin(V1, U.crew)).rejects.toThrow(/Not allowed/);
    expect(await call(U.pm, `proj_pilot_evidence_state('${V1}')`)).toBe("none");
    await seedSubmission(V1, U.eng);
    expect(await call(U.pm, `proj_pilot_evidence_state('${V1}')`)).toBe("pending");
    expect(await call(U.pm, `proj_protected_copy_get('${V1}')`)).toBeNull();
    const a = await attest(V1, "prot-1", "p-v1");
    expect(await attest(V1, "prot-1", "p-v1")).toBe(a);                                        // harmless retry
    await expect(attest(V1, "prot-2", "p-v1")).rejects.toThrow(/already has a protected copy/);
    await expect(attest(V1, "prot-1", "p-v1", { sha: "z".repeat(64) })).rejects.toThrow();
    expect(await call(U.pm, `proj_pilot_evidence_state('${V1}')`)).toBe("verified");
    expect(await call(U.pm, `proj_protected_copy_get('${V1}')`)).toMatchObject({ protected_item_id: "prot-1", protected_version_id: "p-v1", sha256: SRC, state: "verified" });
    await expect(call(U.outsider, `proj_protected_copy_get('${V1}')`)).rejects.toThrow(/Not allowed/);
  });

  it("approval is blocked while evidence is missing, changed or withdrawn, and allowed once verified; non-pilot versions are untouched", async () => {
    const f2 = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P}', 'file', 'v2', 'v2.pdf', '${P}/${id()}/${id()}-v2.pdf', 'application/pdf', 10, '${U.eng}') returning id`))[0]!.id;
    V2 = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', 2, '${f2}', '${U.eng}') returning id`))[0]!.id;
    expect(await call(U.pm, `proj_protected_copy_get('${V2}')`)).toBeNull();                      // nothing carries over from v1
    const approve = (v: string) => admin(`update proj_task_output_versions set status = 'approved', decided_by = '${U.pm}', decided_at = now(), approved_by = '${U.pm}', approved_at = now() where id = '${v}'`);
    await seedSubmission(V2, U.eng);
    await expect(approve(V2)).rejects.toThrow(/not verified \(pending\)/);                    // missing
    await attest(V2, "prot-9", "p-v9");
    await admin(`select proj_protected_copy_mark('${V2}', 'changed')`);
    await expect(approve(V2)).rejects.toThrow(/not verified \(changed\)/);
    expect(await call(U.pm, `proj_pilot_evidence_state('${V2}')`)).toBe("changed");
    await admin(`select proj_protected_copy_mark('${V1}', 'withdrawn')`);
    await expect(approve(V1)).rejects.toThrow(/not verified \(withdrawn\)/);
    await admin(`update proj_output_protected_copies set state = 'verified' where version_id = '${V1}'`);   // restored only by an operator in this fixture
    await expect(approve(V1)).rejects.toThrow(/not freshly checked/);                           // verified evidence alone is not enough: a fresh server check is needed too
    const plain = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', 3, '${f2}', '${U.eng}') returning id`))[0]!.id;
    await approve(plain);                                                                       // not a pilot submission: existing path unchanged
  });

  // ---- atomic submission, fresh checks bound to the decision, concurrency (real PostgreSQL connections)
  const newVersionFile = async (name: string) => (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P}', 'file', '${name}', '${name}.pdf', '${P}/${id()}/${id()}-${name}.pdf', 'application/pdf', 100, '${U.eng}') returning id`))[0]!.id;
  // the ONLY way a pilot approval happens: one service-only transaction (the server passes what it has just verified)
  const decideA = (v: string, actor: string, protectedVer: string, sha = SRC) => admin(`select proj_pilot_decide_approved('${actor}', '${v}', '${protectedVer}', '${sha}', 'ok') as r`);
  const openChecks = async (v: string) => (await admin(`select 1 from proj_output_approval_checks where version_id = '${v}' and consumed_at is null`)).length;
  const submit = async (user: string, f: string, key: string, sha = SRC) => {
    const c = await call<{ state: string }>(user, `proj_pilot_submission_claim('${TASK}', '${key}', '${WS}', '${sha}', 'work-1', 'w-v4', 'en')`);
    if (c.state !== "claimed" && c.state !== "done") return c;
    return call<{ id: string; version_no: number }>(user, `proj_pilot_submit_task_output('${TASK}', '${f}', 1, null, '${key}', null, '${WS}', '${sha}')`);
  };
  const decide = (user: string, v: string) => call<{ id: string }>(user, `proj_decide_task_output('${v}', 'approved', 'ok')`);

  it("ONE transaction creates the version and its pending marker: a pilot version is never an ordinary approvable one; a retry returns the same version; a wrong workspace creates nothing", async () => {
    await call(U.pm, `proj_set_task_output('${TASK}', 'Fictional video', 1, true, null)`);
    const f = await newVersionFile("atomic");
    const before = (await admin(`select 1 from proj_task_output_versions where task_id = '${TASK}'`)).length;
    await expect(submit(U.crew, f, "atomic-key-0001")).rejects.toThrow(/Not allowed/);
    await expect(call(U.eng, `proj_pilot_submission_claim('${TASK}', 'atomic-key-0001', '${id()}', '${SRC}', 'work-1', 'w-v4', 'en')`)).rejects.toThrow(/does not belong to this project/);
    await expect(call(U.eng, `proj_pilot_submit_task_output('${TASK}', '${f}', 1, null, 'atomic-key-0001', null, '${WS}', '${SRC}')`)).rejects.toThrow(/not started here/);   // no claim, no version
    expect((await admin(`select 1 from proj_task_output_versions where task_id = '${TASK}'`)).length).toBe(before);   // nothing was created by the refusals
    const r1 = await submit(U.eng, f, "atomic-key-0001") as { id: string; version_no: number };
    const r2 = await submit(U.eng, f, "atomic-key-0001") as { id: string };
    expect(r2.id).toBe(r1.id);                                                                                     // retry, double click: the same version
    expect((await admin(`select 1 from proj_task_output_versions where task_id = '${TASK}'`)).length).toBe(before + 1);
    expect(await admin(`select 1 from proj_output_pilot_submissions where version_id = '${r1.id}'`)).toHaveLength(1);
    expect(await call(U.pm, `proj_pilot_evidence_state('${r1.id}')`)).toBe("pending");
    await expect(decide(U.pm, r1.id)).rejects.toThrow(/not verified \(pending\)/);                                // the reviewer's own decision is blocked straight away
    V4 = r1.id;
  });

  it("approval is ONE service-only transaction: a signed-in user cannot call it, a direct decision has no check, a wrong or foreign attempt leaves no check, success consumes it", async () => {
    await attest(V4, "prot-4", "p-v4", { size: 100 });
    await expect(decide(U.pm, V4)).rejects.toThrow(/not freshly checked/);                                          // verified evidence alone is not enough
    await expect(call(U.pm, `proj_pilot_decide_approved('${U.pm}', '${V4}', 'p-v4', '${SRC}', 'x')`)).rejects.toThrow(/permission denied/);
    await expect(decideA(V4, U.pm, "p-other")).rejects.toThrow(/does not match/);
    await expect(decideA(V4, U.pm, "p-v4", "a".repeat(64))).rejects.toThrow(/does not match/);
    await expect(decideA(V4, U.eng, "p-v4")).rejects.toThrow();                                                     // the assignee is not the reviewer: the decision function refuses
    expect(await openChecks(V4)).toBe(0);                                                                           // every refusal rolled back its check
    expect(await admin(`select 1 from proj_task_output_versions where id = '${V4}' and status = 'approved'`)).toHaveLength(0);
    await decideA(V4, U.pm, "p-v4");
    expect(await admin(`select 1 from proj_task_output_versions where id = '${V4}' and status = 'approved'`)).toHaveLength(1);
    expect(await admin(`select 1 from proj_output_approval_checks where version_id = '${V4}' and consumed_at is not null`)).toHaveLength(1);
    expect(await openChecks(V4)).toBe(0);
    expect(await decide(U.pm, V4)).toMatchObject({ unchanged: true });                                              // a second approve changes nothing
  });

  it("an interruption AFTER a successful verification and BEFORE commit leaves no usable approval; another decision needs fresh verification; overlapping attempts approve once", async () => {
    const f = await newVersionFile("interrupt");
    const r = await submit(U.eng, f, "interrupt-key-01") as { id: string };
    await attest(r.id, "prot-i", "p-vi", { size: 100 });
    // the server verified, called the decision, and the process/connection died before COMMIT: the whole transaction is rolled back
    await expect(db.asUser(U.pm, async (q) => { await q("reset role"); await q(`select proj_pilot_decide_approved('${U.pm}', '${r.id}', 'p-vi', '${SRC}', 'ok')`); throw new Error("connection lost before commit"); })).rejects.toThrow(/connection lost/);
    expect(await admin(`select 1 from proj_task_output_versions where id = '${r.id}' and status = 'approved'`)).toHaveLength(0);
    expect(await openChecks(r.id)).toBe(0);
    await expect(decide(U.pm, r.id)).rejects.toThrow(/not freshly checked/);                                        // another decision without a fresh verification is refused
    // overlapping attempts for the same version: exactly one approval, nothing reusable left
    const both = await Promise.allSettled([decideA(r.id, U.pm, "p-vi"), decideA(r.id, U.pm, "p-vi")]);
    expect(both.filter((x) => x.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect(await admin(`select 1 from proj_task_output_versions where id = '${r.id}' and status = 'approved'`)).toHaveLength(1);
    expect(await admin(`select 1 from proj_output_approval_checks where version_id = '${r.id}' and consumed_at is not null`)).toHaveLength(1);
    expect(await openChecks(r.id)).toBe(0);
  });

  it("concurrent connections: evidence that becomes changed while a decision is in flight is refused; nothing is approved on stale evidence", async () => {
    const f = await newVersionFile("race");
    const r = await submit(U.eng, f, "race-key-00001") as { id: string };
    await attest(r.id, "prot-5", "p-v5", { size: 100 });
    let release!: () => void; const hold = new Promise<void>((res) => { release = res; });
    let marked!: () => void; const markedP = new Promise<void>((res) => { marked = res; });
    const writer = db.asUserCommit(U.pm, async (q) => { await q("reset role"); await q(`select proj_protected_copy_mark('${r.id}', 'changed')`); marked(); await hold; });   // a second connection, uncommitted
    await markedP;
    let settled = false;
    const reviewer = decideA(r.id, U.pm, "p-v5").then(() => { settled = true; return "approved"; }, (e: Error) => { settled = true; return e.message; });
    await new Promise((res) => setTimeout(res, 400));
    expect(settled).toBe(false);                                                                                    // the decision waits for the evidence change; it does not race past it
    release(); await writer;
    expect(await reviewer).toMatch(/not verified/);
    expect(await admin(`select 1 from proj_task_output_versions where id = '${r.id}' and status = 'approved'`)).toHaveLength(0);
    expect(await openChecks(r.id)).toBe(0);
  });

  it("attestation must match the submission itself: the persisted digest, source item and revision, the stored file's size; a mismatch fails closed, a genuine match succeeds, a retry keeps it intact", async () => {
    const f = await newVersionFile("attest-genuine");
    const r = await submit(U.eng, f, "attest-key-0001") as { id: string };                                          // the submission recorded digest SRC for item work-1 revision w-v4, language en
    const sub = await admin<{ source_sha256: string; source_item_id: string; source_version_id: string; language: string }>(`select source_sha256, source_item_id, source_version_id, language from proj_output_pilot_submissions where version_id = '${r.id}'`);
    expect(sub[0]).toMatchObject({ source_sha256: SRC, source_item_id: "work-1", source_version_id: "w-v4", language: "en" });
    await expect(attest(r.id, "prot-x", "p-x", { sha: "a".repeat(64), size: 100 })).rejects.toThrow(/digest does not match/);   // the old 64 a's versus the persisted 64 b's: refused, never inserted
    await expect(attest(r.id, "prot-x", "p-x", { src: "other-item", size: 100 })).rejects.toThrow(/not for the file and revision/);
    await expect(attest(r.id, "prot-x", "p-x", { srcVer: "w-other", size: 100 })).rejects.toThrow(/not for the file and revision/);
    await expect(attest(r.id, "prot-x", "p-x", { size: 999 })).rejects.toThrow(/not for the stored copy/);               // a different stored file
    await expect(attest(r.id, "work-1", "p-x", { size: 100 })).rejects.toThrow(/different item/);
    expect(await admin(`select 1 from proj_output_protected_copies where version_id = '${r.id}'`)).toHaveLength(0);       // every refusal inserted nothing
    const ok = await attest(r.id, "prot-g", "p-g", { size: 100 });                                                       // the genuine match
    expect(await attest(r.id, "prot-g", "p-g", { size: 100 })).toBe(ok);                                                 // retry: intact
    await expect(attest(r.id, "prot-g", "p-g", { sha: "a".repeat(64), size: 100 })).rejects.toThrow(/digest does not match/);   // a mismatched retry never reuses it
    await expect(attest(r.id, "prot-h", "p-h", { size: 100 })).rejects.toThrow(/already has a protected copy/);
    await admin(`select proj_protected_copy_mark('${r.id}', 'changed')`);
    expect(await attest(r.id, "prot-g", "p-g", { size: 100 })).toBe(ok);                                                 // a changed copy is never made verified again by a retry
    expect(await call(U.pm, `proj_pilot_evidence_state('${r.id}')`)).toBe("changed");
    const nosha = await newVersionFile("attest-nosha");
    const old = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', (select coalesce(max(version_no), 0) + 1 from proj_task_output_versions where task_id = '${TASK}'), '${nosha}', '${U.eng}') returning id`))[0]!.id;
    await begin(old, U.eng);                                                                                             // a submission with no recorded digest can carry no evidence
    await expect(attest(old, "prot-n", "p-n", { size: 100 })).rejects.toThrow(/no source digest/);
  });

  it("the settings, workspaces, items and copies are closed to direct reads and writes", async () => {
    for (const t of ["file_integration_settings", "file_workspaces", "file_item_refs", "proj_output_protected_copies", "proj_output_pilot_submissions"]) {
      await expect(db.asUser(U.jz, async (q) => q(`select * from ${t}`))).rejects.toThrow(/permission denied/);
    }
  });

  it("one submission, one claim: simultaneous requests on real connections make exactly one version; a retry returns it; a different digest on retry is refused; an abandoned claim can be taken over", async () => {
    const key = "claim-key-0001", f = await newVersionFile("claimed");
    const before = (await admin(`select 1 from proj_task_output_versions where task_id = '${TASK}'`)).length;
    const claims = await Promise.all([1, 2, 3, 4].map(() => call<{ state: string }>(U.eng, `proj_pilot_submission_claim('${TASK}', '${key}', '${WS}', '${SRC}', 'work-1', 'w-v4', 'en')`)));
    expect(claims.filter((c) => c.state === "claimed")).toHaveLength(1);                         // exactly one caller may store anything
    expect(claims.filter((c) => c.state === "busy")).toHaveLength(3);
    const won = await call<{ id: string }>(U.eng, `proj_pilot_submit_task_output('${TASK}', '${f}', 1, null, '${key}', null, '${WS}', '${SRC}')`);
    expect((await call<{ state: string; version_id: string }>(U.eng, `proj_pilot_submission_claim('${TASK}', '${key}', '${WS}', '${SRC}', 'work-1', 'w-v4', 'en')`))).toMatchObject({ state: "done", version_id: won.id });   // lost reply: the retry finds it
    expect((await call<{ state: string }>(U.eng, `proj_pilot_submission_claim('${TASK}', '${key}', '${WS}', '${"c".repeat(64)}', 'work-1', 'w-v4', 'en')`))).toMatchObject({ state: "mismatch" });   // different bytes on retry
    expect((await admin(`select 1 from proj_task_output_versions where task_id = '${TASK}'`)).length).toBe(before + 1);
    expect(await admin(`select 1 from proj_output_pilot_submissions where version_id = '${won.id}' and source_sha256 = '${SRC}'`)).toHaveLength(1);   // the digest is part of the durable record
    // a released claim lets a later attempt start; a stale open claim is taken over
    const k2 = "claim-key-0002";
    expect((await call<{ state: string }>(U.eng, `proj_pilot_submission_claim('${TASK}', '${k2}', '${WS}', '${SRC}', 'work-1', 'w-v4', 'en')`)).state).toBe("claimed");
    await call(U.eng, `proj_pilot_submission_release('${TASK}', '${k2}')`);
    expect((await call<{ state: string }>(U.eng, `proj_pilot_submission_claim('${TASK}', '${k2}', '${WS}', '${SRC}', 'work-1', 'w-v4', 'en')`)).state).toBe("claimed");
    await admin(`update proj_pilot_submission_claims set claimed_at = now() - interval '10 minutes' where client_key = '${k2}'`);
    expect((await call<{ state: string }>(U.pm, `proj_pilot_submission_claim('${TASK}', '${k2}', '${WS}', '${SRC}', 'work-1', 'w-v4', 'en')`)).state).toBe("claimed");
    await expect(call(U.eng, `proj_pilot_submit_task_output('${TASK}', '${f}', 1, null, '${k2}', null, '${WS}', '${SRC}')`)).rejects.toThrow(/someone else/);
  });

  it("the switch turned off, or the evidence changed, blocks approval at commit and leaves no check", async () => {
    const f = await newVersionFile("decide");
    const r = await submit(U.eng, f, "decide-key-0001") as { id: string };
    await attest(r.id, "prot-d", "p-vd", { size: 100 });
    await admin(`update file_integration_settings set microsoft_enabled = false`);
    await expect(decideA(r.id, U.pm, "p-vd")).rejects.toThrow(/switched off/);                  // revalidated at commit
    await admin(`update file_integration_settings set microsoft_enabled = true`);
    await admin(`select proj_protected_copy_mark('${r.id}', 'changed')`);
    await expect(decideA(r.id, U.pm, "p-vd")).rejects.toThrow(/not verified/);                  // evidence changed after the check
    expect(await admin(`select 1 from proj_task_output_versions where id = '${r.id}' and status = 'approved'`)).toHaveLength(0);
    expect(await openChecks(r.id)).toBe(0);
    await admin(`update proj_output_protected_copies set state = 'verified' where version_id = '${r.id}'`);
    await decideA(r.id, U.pm, "p-vd");
    expect(await openChecks(r.id)).toBe(0);
  });

});
