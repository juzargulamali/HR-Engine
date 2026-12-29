import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Sales history (migration 20270126001900): which file was on a checklist row (O3) and one timeline record for an approval request withdrawn because the quotation changed (O5).
// Fictional data. The database is built to the state before the migration, populated, then the migration is applied twice (an upgrade over populated data).
const MIGRATION = "20270126001900_sales_file_and_approval_history.sql";
const __dirname = path.dirname(new URL(import.meta.url).pathname);
const pack = (f: string) => readFileSync(path.join(__dirname, "../../../supabase/manual-sql", f), "utf8");
const id = () => randomUUID();
const CO = id(), OTHER = id();
const U = { founder: id(), sara: id(), omar: id(), outsider: id() };
const SEQUENCE = "public.crm_file_request_history_id_seq";
const VERIFIED = [
  [1, "history table exists with row security", "OK"],
  [2, "signed-in users can read it (under row security) and cannot write it; anon has nothing", "OK"],
  [3, "the recording trigger is on the checklist and enabled", "OK"],
  [4, "the recording function cannot be called by a person", "OK"],
  [5, "asking for approval records a withdrawn request on the timeline", "OK"],
  [6, "signed-in users can still ask for approval; anon cannot", "OK"],
  [7, "the history id counter is closed to PUBLIC, anon and signed-in users", "OK"],
];

describe("Sales file and approval history", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const commit = <T = Record<string, unknown>>(user: string, sql: string) => db.asUserCommit(user, async (q) => (await q(sql, [])).rows as T[]);
  const as = <T = Record<string, unknown>>(user: string, sql: string) => db.asUser(user, async (q) => (await q(sql, [])).rows as T[]);
  let OPP = "", quote = "", section = "", line = "";
  let fileA = "", fileB = "", before = "", preexisting = "";
  const row = async (label: string) => (await admin<{ id: string; revision: string; file_id: string | null }>(`select id, revision, file_id from crm_file_requests where label = '${label}'`))[0]!;
  const save = async (label: string, state: string, file: string | null, who = U.sara) => { const r = await row(label); return commit(who, `select crm_file_request_save('${r.id}', ${r.revision}, '${state}', null, ${file ? `'${file}'` : "null"})`); };
  const history = (label: string) => admin<{ action: string; file_id: string | null; previous_file_id: string | null; actor_id: string; state_after: string }>(`select action, file_id, previous_file_id, actor_id, state_after from crm_file_request_history where request_label = '${label}' order by id`);
  const add = (label: string) => commit(U.sara, `select crm_file_request_add('${OPP}', '${label}', 'technical_drawing', null)`);
  const file = async (name: string) => (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${OPP}', '${CO}', 'file', '${name}', '${name}', '${CO}/${OPP}/${id()}-${name}', 'application/pdf', 2048, 'other', '${U.sara}') returning id`))[0]!.id;
  const supersededEvents = () => admin<{ actor_id: string; reason: string }>(`select actor_id, reason from crm_opportunity_events where kind = 'approval' and to_value = 'superseded' order by created_at`);
  const approvals = () => admin<{ state: string }>(`select state from crm_approvals order by requested_at`);
  const price = (p: string) => commit(U.sara, `select crm_quote_save_line('${quote}', '${line}', '${section}', '{"description":"Stage deck","unit":"m2","quantity":"3","unit_price":"${p}"}'::jsonb)`);
  const requestApproval = () => commit(U.sara, `select crm_quote_request_approval('${quote}')`);

  beforeAll(async () => {
    await db.setupBefore(MIGRATION);
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional History LLC', 'AE', 'AED'), ('${OTHER}', 'Fictional Other LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@history.test')`).join(", ")};
      insert into crm_company_settings (company_id, reference_code, default_quote_currency, approval_policy) values ('${CO}', 'UAE', 'AED', 'required'), ('${OTHER}', 'OTH', 'AED', 'required') on conflict (company_id) do update set approval_policy = 'required';
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.founder}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}'), ('${U.outsider}', '${OTHER}', '{founder}');
    `);
    const client = (await commit<{ id: string }>(U.founder, `select crm_create_organisation_profile(p_name => 'Fictional History Client', p_roles => '{client}', p_country_code => 'AE') as id`))[0]!.id;
    OPP = (await commit<{ id: string }>(U.sara, `select crm_create_opportunity(p_company_id => '${CO}', p_title => 'Fictional history enquiry', p_source => 'direct_client', p_next_title => 'Call', p_next_due => now() + interval '2 days', p_client_org_id => '${client}') as id`))[0]!.id;
    fileA = await file("drawing-a.pdf"); fileB = await file("drawing-b.pdf");
    // Before the migration: a row that already holds a file (its past is not known) and a waiting approval request.
    await add("Old row"); await save("Old row", "received", fileA);
    quote = (await commit<{ id: string }>(U.sara, `select crm_quote_create('${OPP}') as id`))[0]!.id;
    const vat = (await admin<{ id: string }>(`select id from crm_quote_vat_choices where company_id = '${CO}' and label = '5%'`))[0]!.id;
    await commit(U.sara, `select crm_quote_save_header('${quote}', '{"currency":"AED","vat_choice_id":"${vat}","bill_to_org_id":"${client}","terms_label":"estimate-format:2","terms":[]}'::jsonb)`);
    section = (await commit<{ id: string }>(U.sara, `select crm_quote_save_section('${quote}', null, 'Fabrication') as id`))[0]!.id;
    line = (await commit<{ id: string }>(U.sara, `select crm_quote_save_line('${quote}', null, '${section}', '{"description":"Stage deck","unit":"m2","quantity":"3","unit_price":"100"}'::jsonb) as id`))[0]!.id;
    await requestApproval();
    before = (await admin<{ h: string }>(`select md5((select string_agg(r::text, ',' order by r.id) from crm_file_requests r) || (select string_agg(a::text, ',' order by a.id) from crm_approvals a) || (select count(*) from crm_opportunity_events)::text) h`))[0]!.h;
    const pre = (await db.seed(pack("saleshist_00_preflight_readonly.sql"))).rows as { row_no: number; result: string }[];
    preexisting = pre.map((r) => r.result).join("|");
    // A hosted project's default privileges give every new sequence to these roles (simulated here; tables and functions keep the fixtures' own rights).
    await db.seed(`alter default privileges in schema public grant all on sequences to anon, authenticated, service_role`);
    await db.applyMigration(MIGRATION);
    await db.applyMigration(MIGRATION);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  const verify = async () => ((await db.seed(pack("saleshist_20_verify_readonly.sql"))).rows as { row_no: number; check_name: string; result: string }[]).map((r) => [r.row_no, r.check_name, r.result]);
  /** Effective rights on the history counter; PUBLIC's own count towards every role. */
  const counterRights = () => admin<{ r: string; usage: boolean; read: boolean; write: boolean }>(`select r, has_sequence_privilege(r, '${SEQUENCE}', 'usage') as usage, has_sequence_privilege(r, '${SEQUENCE}', 'select') as read, has_sequence_privilege(r, '${SEQUENCE}', 'update') as write from unnest(array['public', 'anon', 'authenticated']) as t(r) order by 1`);
  const CLOSED = ["anon", "authenticated", "public"].map((r) => ({ r, usage: false, read: false, write: false }));

  it("upgrades populated data without rewriting or inventing anything, and the owner pack verifies", async () => {
    expect(preexisting).toBe("OK|false|1|1");
    expect((await admin<{ h: string }>(`select md5((select string_agg(r::text, ',' order by r.id) from crm_file_requests r) || (select string_agg(a::text, ',' order by a.id) from crm_approvals a) || (select count(*) from crm_opportunity_events)::text) h`))[0]!.h).toBe(before);
    expect(await admin(`select 1 from crm_file_request_history`)).toEqual([]);
    expect(await verify()).toEqual(VERIFIED);
  });

  it("O3: link, Needs revision, replacement and removal keep the earlier file, who and when; a repeat or a refusal adds nothing", async () => {
    await add("Drawing");
    expect(await history("Drawing")).toEqual([]);
    const seen = await row("Drawing");
    await save("Drawing", "received", fileA);
    await commit(U.sara, `select crm_file_request_save('${seen.id}', ${seen.revision}, 'received', null, '${fileA}')`);   // the same save retried after a lost reply
    await save("Drawing", "received", fileA);                                                                              // the same file again on the latest version
    expect(await history("Drawing")).toEqual([{ action: "linked", file_id: fileA, previous_file_id: null, actor_id: U.sara, state_after: "received" }]);
    await save("Drawing", "needs_revision", null, U.founder);
    await expect(commit(U.sara, `select crm_file_request_save('${seen.id}', ${seen.revision}, 'not_needed')`)).rejects.toThrow(/changed by someone else/);
    await save("Drawing", "received", fileB);
    await save("Drawing", "received", fileA);
    const r = await row("Drawing");
    await commit(U.sara, `select crm_file_request_remove('${r.id}', ${r.revision})`);
    expect((await history("Drawing")).map((h) => [h.action, h.previous_file_id, h.file_id, h.actor_id, h.state_after])).toEqual([
      ["linked", null, fileA, U.sara, "received"],
      ["unlinked", fileA, null, U.founder, "needs_revision"],
      ["linked", null, fileB, U.sara, "received"],
      ["replaced", fileB, fileA, U.sara, "received"],
      ["unlinked", fileA, null, U.sara, "removed"],
    ]);
  });

  it("O3: the company's Sales people read it; nobody else does, and nobody can write it", async () => {
    for (const who of [U.sara, U.omar, U.founder]) expect((await as(who, `select id from crm_file_request_history`)).length, who).toBeGreaterThan(0);
    expect(await as(U.outsider, `select id from crm_file_request_history`)).toEqual([]);
    for (const sql of [`insert into crm_file_request_history (request_id, opportunity_id, company_id, request_label, action, state_after) values ('${id()}', '${OPP}', '${CO}', 'x', 'linked', 'received')`, `update crm_file_request_history set actor_id = '${U.omar}'`, `delete from crm_file_request_history`]) {
      await expect(commit(U.founder, sql)).rejects.toThrow(/permission denied/);
    }
  });

  it("O5: a withdrawn request is recorded once, with the person, the request and the reason; a retry adds nothing", async () => {
    await price("110");
    expect(await supersededEvents()).toEqual([]);              // editing alone changes no request
    await requestApproval();
    const events = await supersededEvents();
    expect(events).toHaveLength(1);
    expect(events[0]!.actor_id).toBe(U.sara);
    expect(events[0]!.reason).toMatch(/^Request for \S+ revision 1, asked for by .+ on \d{2} \w{3} \d{4} \d{2}:\d{2} \(Dubai\), withdrawn automatically because the quotation changed/);
    expect((await approvals()).map((a) => a.state)).toEqual(["changes_requested", "pending"]);
    await expect(requestApproval()).rejects.toThrow(/already waiting/);            // the retry after a lost reply
    expect(await supersededEvents()).toHaveLength(1);
  });

  it("O5: two people asking again at the same moment leave one withdrawal, one record and one waiting request", async () => {
    await price("120");
    const results = await Promise.allSettled([requestApproval(), commit(U.founder, `select crm_quote_request_approval('${quote}')`)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await supersededEvents()).toHaveLength(2);
    expect((await approvals()).filter((a) => a.state === "pending")).toHaveLength(1);
  });

  it("recovery stops the recording, keeps what was recorded, is safe twice, and re-applying records again", async () => {
    const count = async () => (await admin<{ c: string }>(`select count(*)::text c from crm_file_request_history`))[0]!.c;
    const kept = await count();
    await db.seed(pack("saleshist_90_rollback.sql")); await db.seed(pack("saleshist_90_rollback.sql"));
    await save("Old row", "needs_revision", null);
    expect(await count()).toBe(kept);
    await price("130"); await requestApproval();
    expect(await supersededEvents()).toHaveLength(2);
    await db.applyMigration(MIGRATION);
    await save("Old row", "received", fileB);
    expect(Number(await count())).toBe(Number(kept) + 1);
  });

  it("the history counter is closed; an authorised change still records once; the verifier tells the open state apart and reapplying closes it without touching rows or numbering", async () => {
    const entries = () => admin<{ id: string; line: string }>(`select id::text, h::text as line from crm_file_request_history h order by id`);
    const position = async () => (await admin<{ v: string }>(`select last_value::text as v from ${SEQUENCE}`))[0]!.v;
    expect(await counterRights()).toEqual(CLOSED);
    await add("Counter");
    const seen = await row("Counter");
    await save("Counter", "received", fileA);
    await commit(U.sara, `select crm_file_request_save('${seen.id}', ${seen.revision}, 'received', null, '${fileA}')`); // retried after a lost reply
    const recorded = [{ action: "linked", file_id: fileA, previous_file_id: null, actor_id: U.sara, state_after: "received" }];
    expect(await history("Counter")).toEqual(recorded);
    expect((await as(U.omar, `select id from crm_file_request_history where request_label = 'Counter'`)).length).toBe(1);
    await expect(commit(U.founder, `delete from crm_file_request_history`)).rejects.toThrow(/permission denied/);
    await expect(as(U.sara, `select nextval('${SEQUENCE}')`)).rejects.toThrow(/permission denied/);

    const rows = await entries(); const at = await position();
    await db.seed(`grant all on sequence ${SEQUENCE} to anon, authenticated`); // as it was before the restriction
    expect(await verify()).toEqual([...VERIFIED.slice(0, 6), [7, VERIFIED[6]![1], "WRONG PRIVILEGES"]]);
    expect(await position()).toBe(at); // the check reads nothing from the counter
    await db.applyMigration(MIGRATION);
    expect(await counterRights()).toEqual(CLOSED);
    expect(await verify()).toEqual(VERIFIED);
    expect(await entries()).toEqual(rows);
    expect(await position()).toBe(at);

    await db.seed(pack("saleshist_90_rollback.sql"));
    expect(await counterRights()).toEqual(CLOSED);
    expect(await entries()).toEqual(rows);
    await db.applyMigration(MIGRATION);
    await save("Counter", "needs_revision", null, U.founder);
    const after = await entries();
    expect(after.slice(0, rows.length)).toEqual(rows);
    expect(after).toHaveLength(rows.length + 1);
    expect(Number(after.at(-1)!.id)).toBeGreaterThan(Number(rows.at(-1)!.id));
    expect(await counterRights()).toEqual(CLOSED);
  });
});
