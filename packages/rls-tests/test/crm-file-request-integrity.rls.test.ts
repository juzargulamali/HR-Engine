import { readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Checklist integrity (migration 20270124000600): a row is changed by its id and the revision the person saw, and one document name exists once per enquiry whatever its capitalisation.
// Fictional data. Every refusal and success is observed as the signed-in person under the normal app role; a privileged connection only builds fixtures and reads the result.
// "Two screens" are separate database sessions; where the overlap matters it is made deterministic: one session holds its transaction open, the other is observed WAITING on the lock
// (pg_stat_activity) before the first commits.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const id = () => randomUUID();
const CO = id();
const U = { rf: id(), sara: id(), omar: id(), eve: id() };
const M3 = "20270124000300_proj_file_reference_guard.sql";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const REMOVED = /removed from the list by someone else/;
const CHANGED = /changed by someone else/;
const DUPLICATE = /This document is already on the list/;

describe("Checklist integrity: stale screens and simultaneous names", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = unknown>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  let OPP = "", OPP2 = "";
  type Row = { id: string; label: string; kind: string; state: string; file_id: string | null; owner_id: string | null; next_action: string | null; revision: string };
  const rowOf = async (label: string, opp = OPP) => (await admin<Row>(`select id, label, kind, state, file_id, owner_id, next_action, revision from crm_file_requests where opportunity_id = '${opp}' and label = '${label}'`))[0];
  const rowsLike = async (key: string, opp = OPP) => admin<Row>(`select id, label, kind, state, file_id, owner_id, next_action, revision from crm_file_requests where opportunity_id = '${opp}' and crm_file_request_label_key(label) = '${key}'`);
  const add = (u: string, label: string, kind = "technical_drawing", owner: string | null = null, opp = OPP) => call<string>(u, `crm_file_request_add('${opp}', '${label}', '${kind}', ${owner ? `'${owner}'` : "null"})`);
  const q = (v: string | null) => (v === null ? "null" : `'${v}'`);
  const save = (u: string, rid: string, rev: string | number, state: string, f: string | null = null, next: string | null = null) => call<string>(u, `crm_file_request_save('${rid}', ${rev}, '${state}', ${q(next)}, ${q(f)})`);
  const setOwner = (u: string, rid: string, owner: string | null) => call<string>(u, `crm_file_request_set_owner('${rid}', ${q(owner)})`);
  const remove = (u: string, rid: string, rev: string | number) => call<void>(u, `crm_file_request_remove('${rid}', ${rev})`);
  const file = async (name: string, purpose = "other", opp = OPP) => (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${opp}', '${CO}', 'file', '${name}', '${name}', '${CO}/${opp}/${id()}-${name}', 'application/pdf', 2048, '${purpose}', '${U.sara}') returning id`))[0]!.id;
  /** Wait until at least n sessions are blocked on a lock: the overlap is real, not assumed. */
  const waitingOnLocks = async (n: number) => {
    for (let i = 0; i < 200; i++) { const r = await admin<{ c: string }>(`select count(*)::text c from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`); if (Number(r[0]!.c) >= n) return; await sleep(25); }
    throw new Error(`fewer than ${n} sessions were waiting on a lock`);
  };
  const outcome = (p: Promise<unknown>) => p.then(() => "ok", (e) => String(e));

  beforeAll(async () => {
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Integrity LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@integrity.test')`).join(", ")};`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M3).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.rf}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}'), ('${U.eve}', '${CO}', '{}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE') on conflict do nothing;`);
    for (const f of [M3, "20270124000400_handover_inputs.sql", "20270124000500_file_integration_foundation.sql", "20270124000600_enquiry_file_requests.sql"]) await db.applyMigration(f);
    const org = (await db.asUserCommit(U.rf, async (c) => (await c(`select crm_create_organisation_profile(p_name => 'Fictional Integrity Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    const opp = async (ref: string) => (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency) values ('${CO}', '${ref}', 'Fictional enquiry', 'qualified', 'direct_client', '${org}', '${U.sara}', '${U.sara}', 1000, 'AED') returning id`))[0]!.id;
    OPP = await opp("OPP-IN-0001"); OPP2 = await opp("OPP-IN-0002");
  });
  afterAll(async () => db.teardown());

  // ------------------------------------------------------------------------------------------------------------------------------------ finding 1: stale screens

  it("A. a stale 'Who chases' change cannot lose a file attached meanwhile: the owner changes, the state and file stay", async () => {
    await add(U.sara, "Drawing A");
    const seen = (await rowOf("Drawing A"))!;                                  // both screens loaded this Missing row
    const f = await file("a.pdf");
    await save(U.sara, seen.id, seen.revision, "received", f);                 // user A attaches: the row becomes Received
    await setOwner(U.rf, seen.id, U.omar);                                     // user B, from the stale screen, changes only the person
    expect(await rowOf("Drawing A")).toMatchObject({ state: "received", file_id: f, owner_id: U.omar });
    // and the stale screen's STATE change (it still believed Missing) is refused, not applied over the attachment
    await expect(save(U.rf, seen.id, seen.revision, "not_needed")).rejects.toThrow(CHANGED);
    expect(await rowOf("Drawing A")).toMatchObject({ state: "received", file_id: f });
  });

  it("A1. stale, removed and replaced refusals are 23514, never the 40001 that PostgREST retries without answering", async () => {
    await add(U.sara, "Code check");
    const seen = (await rowOf("Code check"))!; const f = await file("code.pdf");
    await save(U.sara, seen.id, seen.revision, "received", f);
    const codeOf = (p: Promise<unknown>) => p.then(() => "none", (e: { code?: string }) => e.code ?? "no code");
    expect(await codeOf(save(U.rf, seen.id, seen.revision, "not_needed"))).toBe("23514");                      // changed by someone else
    expect(await codeOf(remove(U.rf, seen.id, seen.revision))).toBe("23514");
    await remove(U.sara, seen.id, (await rowOf("Code check"))!.revision);
    expect(await codeOf(save(U.rf, seen.id, seen.revision, "not_needed"))).toBe("23514");                      // removed
    expect(await codeOf(setOwner(U.rf, seen.id, U.omar))).toBe("23514");
    // the Microsoft claim refusals (an older attempt waking late) too
    expect(await codeOf(admin(`select crm_file_cloud_note_path('${U.sara}', '${id()}', 'x', 'v', '${id()}', 'p')`))).toBe("23514");
  });

  it("A2. the owner change preserves the latest unrelated fields (next action, kind, name) and never writes them", async () => {
    await add(U.sara, "Drawing A2", "technical_drawing", U.sara);
    const r = (await rowOf("Drawing A2"))!;
    await save(U.sara, r.id, r.revision, "needs_revision", null, "Ask for DWG");
    const mid = (await rowOf("Drawing A2"))!;
    await setOwner(U.rf, r.id, U.eve);                                          // eve is on the Sales team
    const after = (await rowOf("Drawing A2"))!;
    expect(after).toMatchObject({ state: "needs_revision", next_action: "Ask for DWG", kind: "technical_drawing", label: "Drawing A2", owner_id: U.eve });
    expect(after.revision).toBe(mid.revision);                                  // an owner change does not move the revision of what the row says
    await expect(setOwner(U.rf, r.id, id())).rejects.toThrow(/Sales team/);   // still must be on the company's Sales team
    await expect(setOwner(U.omar, r.id, U.sara)).rejects.toThrow(/Only the owner of the enquiry or a founder/);   // a peer cannot
  });

  it("B. a stale edit after another user removed the row never recreates it", async () => {
    await add(U.sara, "Drawing B");
    const seen = (await rowOf("Drawing B"))!;
    await remove(U.sara, seen.id, seen.revision);
    await expect(save(U.rf, seen.id, seen.revision, "not_needed")).rejects.toThrow(REMOVED);
    await expect(setOwner(U.rf, seen.id, U.omar)).rejects.toThrow(REMOVED);
    expect(await rowOf("Drawing B")).toBeUndefined();
    await remove(U.rf, seen.id, seen.revision);                                 // removing what is already gone is not an error and changes nothing
    expect(await rowsLike("drawing b")).toHaveLength(0);
  });

  it("C. a stale edit after removal and recreation under the same name cannot touch the replacement", async () => {
    await add(U.sara, "Drawing C");
    const old = (await rowOf("Drawing C"))!;
    await remove(U.sara, old.id, old.revision);
    await add(U.sara, "Drawing C", "purchase_order", U.omar);                   // the replacement has a different id, kind and owner
    const repl = (await rowOf("Drawing C"))!;
    expect(repl.id).not.toBe(old.id);
    const po = await file("c-po.pdf", "purchase_order");
    await save(U.sara, repl.id, repl.revision, "received", po);
    const after = (await rowOf("Drawing C"))!;
    for (const attempt of [() => save(U.rf, old.id, old.revision, "not_needed"), () => setOwner(U.rf, old.id, U.eve), () => remove(U.rf, old.id, old.revision)]) {
      await attempt().then(() => undefined, (e) => expect(String(e)).toMatch(REMOVED));        // remove of the old id is a quiet no-op; the others say it was removed
    }
    expect(await rowOf("Drawing C")).toEqual(after);                            // the replacement is exactly as it was, revision included
  });

  it("D. a stale attachment after another user changed the row is refused; the same attachment repeated is safe", async () => {
    await add(U.sara, "Drawing D");
    const seen = (await rowOf("Drawing D"))!;
    await save(U.rf, seen.id, seen.revision, "not_needed");                     // user B: Not needed
    const f = await file("d.pdf");
    await expect(save(U.sara, seen.id, seen.revision, "received", f)).rejects.toThrow(CHANGED);   // user A's attach completes late
    expect(await rowOf("Drawing D")).toMatchObject({ state: "not_needed", file_id: null });
    // a second file attached after the first attach is not silently swapped in by a stale screen
    await add(U.sara, "Drawing D2");
    const s2 = (await rowOf("Drawing D2"))!; const f1 = await file("d2-1.pdf"); const f2 = await file("d2-2.pdf");
    await save(U.sara, s2.id, s2.revision, "received", f1);
    const afterFirst = (await rowOf("Drawing D2"))!;
    await expect(save(U.rf, s2.id, s2.revision, "received", f2)).rejects.toThrow(CHANGED);
    // retry after a lost reply: same row, same file, stale revision -> success, nothing changes
    await save(U.sara, s2.id, s2.revision, "received", f1);
    expect(await rowOf("Drawing D2")).toEqual(afterFirst);
    // a repeat is only a repeat for state Received with that exact file: a different state is not
    await expect(save(U.sara, s2.id, s2.revision, "needs_revision", f1)).rejects.toThrow(CHANGED);
  });

  it("E. two users making conflicting state changes: one wins, the other is refused, and nothing is half-applied", async () => {
    await add(U.sara, "Drawing E");
    const seen = (await rowOf("Drawing E"))!;
    const results = await Promise.all([outcome(save(U.sara, seen.id, seen.revision, "needs_revision", null, "Ask for a revised copy")), outcome(save(U.rf, seen.id, seen.revision, "not_needed"))]);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.find((r) => r !== "ok")).toMatch(CHANGED);
    const r = (await rowOf("Drawing E"))!;
    expect(Number(r.revision)).toBe(Number(seen.revision) + 1);
    expect(["needs_revision", "not_needed"]).toContain(r.state);
  });

  it("E2. deterministic overlap: a stale save waits for the row lock, then re-checks and is refused (compare and change are one step)", async () => {
    await add(U.sara, "Drawing E2");
    const seen = (await rowOf("Drawing E2"))!;
    let stale: Promise<string> = Promise.resolve("");
    await db.asUserCommit(U.sara, async (c) => {
      await c(`select crm_file_request_save('${seen.id}', ${seen.revision}, 'needs_revision', 'first writer', null)`);     // held open, uncommitted
      stale = outcome(save(U.rf, seen.id, seen.revision, "not_needed"));                                                      // a second session, the same stale revision
      await waitingOnLocks(1);                                                                                                // observed waiting, not assumed
    });                                                                                                                       // commit
    expect(await stale).toMatch(CHANGED);
    expect(await rowOf("Drawing E2")).toMatchObject({ state: "needs_revision", next_action: "first writer" });
    // the same overlap against REMOVE: the stale remove waits, then is refused, the row stays
    const mid = (await rowOf("Drawing E2"))!;
    let staleRemove: Promise<string> = Promise.resolve("");
    await db.asUserCommit(U.sara, async (c) => {
      await c(`select crm_file_request_save('${mid.id}', ${mid.revision}, 'awaiting_client', null, null)`);
      staleRemove = outcome(remove(U.rf, mid.id, mid.revision));
      await waitingOnLocks(1);
    });
    expect(await staleRemove).toMatch(CHANGED);
    expect(await rowOf("Drawing E2")).toMatchObject({ state: "awaiting_client" });
  });

  it("F. REMOVE from a stale screen is refused when the row has since changed (a file attached); a fresh remove works", async () => {
    await add(U.sara, "Drawing F");
    const seen = (await rowOf("Drawing F"))!; const f = await file("f.pdf");
    await save(U.sara, seen.id, seen.revision, "received", f);
    await expect(remove(U.rf, seen.id, seen.revision)).rejects.toThrow(CHANGED);
    expect(await rowOf("Drawing F")).toMatchObject({ state: "received", file_id: f });
    await remove(U.rf, seen.id, (await rowOf("Drawing F"))!.revision);
    expect(await rowOf("Drawing F")).toBeUndefined();
  });

  it("G. legitimate edits still work, in sequence, from fresh screens; the rules that were already there are unchanged", async () => {
    await add(U.sara, "Drawing G");
    let r = (await rowOf("Drawing G"))!; const f = await file("g.pdf", "brief");
    await expect(save(U.sara, r.id, r.revision, "received", null)).rejects.toThrow(/received_has_file/);            // Received still needs a file
    await expect(save(U.sara, r.id, r.revision, "received", id())).rejects.toThrow(/not on this enquiry/);           // and one that is on this enquiry
    await expect(save(U.sara, r.id, r.revision, "received", await file("other-opp.pdf", "other", OPP2))).rejects.toThrow(/not on this enquiry/);
    await expect(save(U.sara, r.id, r.revision, "bogus")).rejects.toThrow();
    await expect(save(U.omar, r.id, r.revision, "not_needed")).rejects.toThrow(/Only the owner of the enquiry or a founder/);   // a peer reads, never changes
    await save(U.sara, r.id, r.revision, "received", f); r = (await rowOf("Drawing G"))!;
    await save(U.rf, r.id, r.revision, "needs_revision", f, "Ask again"); r = (await rowOf("Drawing G"))!;    // a founder may
    await save(U.sara, r.id, r.revision, "awaiting_client"); r = (await rowOf("Drawing G"))!;
    expect(r).toMatchObject({ state: "awaiting_client", file_id: null });
    expect(Number(r.revision)).toBe(4);
    // a purchase order row still refuses a brief file (the earlier correction), identified by the ROW's kind
    await add(U.sara, "PO G", "purchase_order"); const po = (await rowOf("PO G"))!;
    await expect(save(U.sara, po.id, po.revision, "received", f)).rejects.toThrow(/cannot also be the purchase order/);
    // Missing and not signed in
    await expect(call(null as unknown as string, `crm_file_request_save('${r.id}', 1, 'received', null, null)`)).rejects.toThrow();
  });

  // ------------------------------------------------------------------------------------------------------------------------------------ finding 2: names

  it("H. simultaneous Client Brief / client brief / CLIENT BRIEF / padded names make exactly one row; every loser gets the friendly message; the winner is untouched", async () => {
    const losers: Promise<string>[] = [];
    await db.asUserCommit(U.sara, async (c) => {
      await c(`select crm_file_request_add('${OPP}', 'Client Brief', 'client_brief', null)`);                         // the winner, not yet committed
      for (const [u, name] of [[U.rf, "client brief"], [U.rf, "CLIENT BRIEF"], [U.sara, "  Client Brief  "], [U.rf, "Client   Brief"]] as const) losers.push(outcome(add(u, name, "purchase_order", U.omar)));
      await waitingOnLocks(4);                                                                                        // all four are blocked behind the first
    });
    for (const r of await Promise.all(losers)) expect(r).toMatch(DUPLICATE);
    const rows = await rowsLike("client brief");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: "Client Brief", kind: "client_brief", state: "awaiting_client", revision: "1" });   // the winner's own values: not the losers' kind or owner
    expect(rows[0]!.owner_id).toBe(U.sara);
  });

  it("H2. sequential variants are refused the same way, and the database enforces it with no function in the way", async () => {
    await add(U.sara, "Site Photos", "site_photos");
    const before = (await rowOf("Site Photos"))!;
    for (const v of ["site photos", "SITE PHOTOS", " Site Photos ", "Site  photos"]) await expect(add(U.rf, v)).rejects.toThrow(DUPLICATE);
    expect(await rowOf("Site Photos")).toEqual(before);
    await expect(admin(`insert into crm_file_requests (opportunity_id, company_id, label, kind, state, updated_by) values ('${OPP}', '${CO}', 'SITE PHOTOS', 'other', 'awaiting_client', '${U.sara}')`)).rejects.toThrow(/crm_file_requests_name_uq/);
    await expect(admin(`insert into crm_file_requests (opportunity_id, company_id, label, kind, state, updated_by) values ('${OPP}', '${CO}', 'site   photos ', 'other', 'awaiting_client', '${U.sara}')`)).rejects.toThrow(/crm_file_requests_name_uq/);
    expect(await rowsLike("site photos")).toHaveLength(1);
  });

  it("H3. the same name on a DIFFERENT enquiry is fine, and distinct names are not merged", async () => {
    await add(U.sara, "Shared Name", "other", null, OPP); await add(U.sara, "shared name", "other", null, OPP2);
    expect(await rowsLike("shared name", OPP)).toHaveLength(1); expect(await rowsLike("shared name", OPP2)).toHaveLength(1);
    await add(U.sara, "Shared Name 2"); await add(U.sara, "Shared-Name");
    expect(await rowsLike("shared name 2")).toHaveLength(1);
  });

  it("H4. names that already differ only by case in a database are never merged or deleted by the migration: the index refuses to build and says so", async () => {
    // rehearsal on a scratch table shaped like the old draft: the SAME index expression, over data that already holds case variants
    await admin(`drop table if exists zz_scratch_names; create table zz_scratch_names (opportunity_id uuid, label text); insert into zz_scratch_names values ('${OPP}', 'Client Brief'), ('${OPP}', 'client brief')`);
    await expect(admin(`create unique index zz_scratch_names_uq on zz_scratch_names (opportunity_id, crm_file_request_label_key(label))`)).rejects.toThrow(/could not create unique index/);
    expect(await admin(`select 1 from zz_scratch_names`)).toHaveLength(2);         // nothing was removed or consolidated
    await admin(`drop table zz_scratch_names`);
  });
});
