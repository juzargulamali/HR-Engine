import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// REAL-DATABASE INTEGRATION. The server actions (openDocumentLink, deleteLetter, ...) run unchanged with the REAL runtime (private-runtime.ts: mode, approved library, references, legacy-read switch) over a
// DISPOSABLE local Postgres that has every migration installed including row 102. Only three things are doubled: the signed-in Supabase client for ordinary tables (in-memory kit), Microsoft (the in-memory
// FakeDrive, via the runtime's local-simulation adapter) and the Supabase Storage client (a tripwire). Skipped unless RLS_TEST_ADMIN_URL points at a disposable local database. Nothing here is evidence
// about a hosted project or a real Microsoft tenant. Fictional data only.
const RUN = !!process.env.RLS_TEST_ADMIN_URL;
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("./approvals", () => ({ resolveInitialApprover: vi.fn(async () => null) }));
vi.mock("./polandTermination", () => ({ applyPolandTerminationLeaveTrueUp: vi.fn() }));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined), set: (n: string, v: string) => { jar.set(n, v); }, delete: (n: string) => { jar.delete(n); } }) }));
const live = vi.hoisted(() => ({ rpc: null as null | ((fn: string, args?: Record<string, unknown>) => Promise<unknown>), storage: [] as string[] }));
vi.mock("@/lib/supabase/server", async () => { const k = await import("./hrUploadTestKit"); return { createClient: async () => k.serverClient }; });
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (fn: string, args?: Record<string, unknown>) => live.rpc!(fn, args),
    storage: new Proxy({}, { get: (_t, p) => { live.storage.push(String(p)); throw new Error("Supabase Storage was used"); } }),
  }),
}));
vi.mock("@/lib/auth/session", async () => { const k = await import("./hrUploadTestKit"); return { getCurrentSession: async () => k.session() }; });

import { RlsTestDatabase } from "../../../../../packages/rls-tests/src/harness";
import { pgRpc } from "../m365/migration/pgRefs";
import { PgRefs, MIGRATION_ACTOR } from "../m365/migration/pgRefs";
import { migrate, MemoryCheckpoints, type MigrationRow } from "../m365/migration/migrate";
import { resolveApprovedLibrary } from "../m365/approved-library";
import { FakeDrive } from "../m365/fake";
import { sha256Hex } from "../m365/hash";
import { readStoredBytes, storedLookup, storedOpen } from "../m365/commercial-private";
import { deleteLetter } from "./letters";
import { addDocument, prepareDocumentUpload as prepareDocumentUploadRaw } from "./employeeDocuments";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { openDocumentLink } from "./documentLinks";
import { factOf } from "../m365/migration/record-facts.fixture";
import { resetWorld, world } from "./hrUploadTestKit";

const C = "11111111-1111-4111-8111-111111111111", E = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", OPP = "22222222-2222-4222-8222-222222222222", U = "99999999-9999-4999-8999-999999999999";
const LETTER = "1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a", LREC = "1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b", CREC = "2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b";
const LPATH = `${C}/${E}/letters/1766000000000-template.pdf`, CPATH = `${C}/${OPP}/1700000000-brief.pdf`;
const letterBytes = new TextEncoder().encode("%PDF-1.4\nfictional migrated letter\n%%EOF");
const crmBytes = (() => { const b = new Uint8Array(700).fill(0x20); b.set(new TextEncoder().encode("%PDF-1.4 fictional migrated brief")); return b; })();

describe.skipIf(!RUN)("real runtime + real SQL: migrated old files resolve through the normal actions", () => {
  const db = new RlsTestDatabase();
  type Pool = { connect(): Promise<{ query(s: string, p?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; release(): void }>; query(s: string, p?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
  let pool: Pool; let rpc: ReturnType<typeof pgRpc>["rpc"];
  const owner = async (sql: string) => (await pool.query(sql)).rows;
  const driveFor = (id: string, root: string) => { globalThis.__localPrivateDrives ??= new Map(); let d = globalThis.__localPrivateDrives.get(id); if (!d) { d = new FakeDrive(id, root); d.useWallClock(); globalThis.__localPrivateDrives.set(id, d); } return d; };

  beforeAll(async () => {
    vi.stubEnv("M365_FILES_ENABLED", "1"); vi.stubEnv("M365_LOCAL_TEST_ADAPTER", "1"); vi.stubEnv("M365_TENANT_ID", "tenant-t"); vi.stubEnv("M365_CLIENT_ID", "client-c");
    await db.setup();
    pool = (db as unknown as { requirePool(): Pool }).requirePool();
    rpc = pgRpc({ query: (s, p) => pool.query(s, p) }).rpc;
    live.rpc = rpc as never;
    await owner(`grant usage on schema storage to service_role; grant all on storage.objects, storage.buckets to service_role;
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${C}', 'Fictional Integration LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U}', 'mig@integration.test');
      insert into file_private_libraries (company_id, access_group, tenant_ref, site_ref, drive_ref, root_item_id) values ('${C}', 'hr', 'tenant-t', 's-hr', 'drive-hr', 'root-hr'), ('${C}', 'commercial', 'tenant-t', 's-com', 'drive-com', 'root-com'), ('${C}', 'shared', 'tenant-t', 's-sh', 'drive-sh', 'root-sh');`);
  }, 120000);
  afterAll(async () => { vi.unstubAllEnvs(); await db.teardown(); });

  // the service-role connection of the real database as the runtime sees it: every call goes through SQL as service_role
  /** The migration dependencies over the REAL database and the simulated Microsoft; `facts` is the stand-in for the owner's independent record export. */
  function migrationDeps(old: Map<string, Uint8Array>, rows: MigrationRow[], extra: Partial<Parameters<typeof migrate>[0]> = {}) {
    driveFor("drive-hr", "root-hr").setPermissions("root-hr", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
    driveFor("drive-com", "root-com").setPermissions("root-com", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
    driveFor("drive-sh", "root-sh").setPermissions("root-sh", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
    const drives = () => [globalThis.__localPrivateDrives!.get("drive-hr")!, globalThis.__localPrivateDrives!.get("drive-com")!, globalThis.__localPrivateDrives!.get("drive-sh")!];
    return {
      source: { read: async (b: string, p: string) => old.get(`${b}/${p}`) ?? null },
      refs: new PgRefs({ query: (s, p) => pool.query(s, p) }), checkpoints: new MemoryCheckpoints(), actorId: MIGRATION_ACTOR,
      library: (g: "hr" | "commercial" | "shared", companyId: string) => resolveApprovedLibrary({ rpc } as never, { tenantId: "tenant-t" }, g, companyId, (lib) => { const d = driveFor(lib.driveId, lib.rootItemId); return { port: d, rootItemId: d.rootId } as never; }),
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
        let r = { status: 404 } as Awaited<ReturnType<FakeDrive["handleUploadRequest"]>>;
        for (const d of drives()) { r = await d.handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body); if (r.status !== 404) break; }
        return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
      }) as typeof fetch,
      accessPolicy: () => ({ readers: ["grp-1"] }),
      recordFacts: async (family: string, id: string) => { const r = rows.find((x) => x.family === family && x.recordId === id); return r ? factOf(r) : null; },
      ...extra,
    };
  }
  async function runMigration() {
    const old = new Map<string, Uint8Array>([[`letters/${LPATH}`, letterBytes], [`crm-files/${CPATH}`, crmBytes]]);
    const rows: MigrationRow[] = [
      { key: `letters/${LPATH}`, module: "People & HR", family: "hr_letter", companyId: C, recordId: LREC, purpose: "letters", mime: "application/pdf", bucket: "letters", path: LPATH, state: "live" },
      { key: `crm-files/${CPATH}`, module: "Sales & CRM", family: "commercial_original", companyId: C, recordId: CREC, purpose: "proposal", mime: "application/pdf", bucket: "crm-files", path: CPATH, state: "live" },
    ];
    return migrate(migrationDeps(old, rows) as never, rows, { apply: true, listing: rows.map((r) => r.key) });
  }

  beforeEach(() => { resetWorld(); world.userId = U; live.storage.length = 0; jar.clear(); world.grants = [{ role: "hr_admin", companyId: C, countryCode: null }]; });

  it("I1. migrate an OLD letter and an OLD Sales file into the approved libraries with the engine, then every normal path reads them: letter by openDocumentLink, Sales file by the stored-file readers; fully-migrated state; zero Supabase Storage", async () => {
    const rep = await runMigration();
    expect(rep.totals).toEqual({ migrated: 2 });
    const refs = await owner("select family, legacy_source, destination, drive_ref from file_private_refs order by family");
    expect(refs).toEqual([
      { family: "commercial_original", legacy_source: `crm-files/${CPATH}`, destination: `opportunity:${OPP}`, drive_ref: "drive-com" },
      { family: "hr_letter", legacy_source: `letters/${LPATH}`, destination: `${C}/${E}/letters`, drive_ref: "drive-hr" },
    ]);                                                                                          // migrated references carry the destination the app requires
    await owner("select file_storage_set_microsoft_only(true, 'integration rehearsal on')"); await owner("select file_storage_set_legacy_reads(false, 'integration fully migrated')");

    world.tables = { employees: [{ id: E, company_id: C, user_id: "me", deleted_at: null }], generated_letters: [{ id: LETTER, employee_id: E, status: "issued", file_path: LPATH, template_id: null }] };
    const o = await openDocumentLink("letter", LETTER);
    expect(o.error).toBeNull();
    const d = globalThis.__localPrivateDrives!.get("drive-hr")!;
    expect(sha256Hex(d.handleDownloadRequest(o.url!).bytes!)).toBe(sha256Hex(letterBytes));      // identical bytes through the real runtime

    expect(await storedLookup("crm-files", CPATH)).toBe("commercial_original");
    const open = await storedOpen("commercial_original", CPATH); expect(open.error).toBeNull();
    const got = await readStoredBytes("crm-files", CPATH, async () => { throw new Error("old store"); });
    expect(sha256Hex(got!)).toBe(sha256Hex(crmBytes));
    expect(live.storage).toEqual([]);
  }, 60000);

  it("I2. fully migrated: a key with NO reference is refused by the real switch (never the old store); with legacy reads allowed again it is 'none'; a changed file is refused", async () => {
    const other = `${C}/${OPP}/1700000000-other.pdf`;
    expect(await storedLookup("crm-files", other)).toBe("unreadable");               // legacy reads are switched off (I1)
    await owner("select file_storage_set_legacy_reads(true, 'integration reopened')");
    expect(await storedLookup("crm-files", other)).toBe("none");
    await owner("select file_storage_set_legacy_reads(false, 'integration fully migrated')");
    const com = globalThis.__localPrivateDrives!.get("drive-com")!;
    const it = (await owner("select item_id from file_private_refs where family = 'commercial_original'"))[0]!.item_id as string;
    com.edit(it, new Uint8Array(700).fill(0x41));
    expect(await readStoredBytes("crm-files", CPATH, async () => new Uint8Array(1))).toBeNull();      // changed in Microsoft: refused, never the "current" bytes and never the old copy
    expect(live.storage).toEqual([]);
  }, 60000);

  it("I3. an outage of the database answers refuses everywhere and never reads the old store", async () => {
    const real = live.rpc; live.rpc = async () => ({ data: null, error: { message: "down" } });
    try {
      world.tables = { employees: [{ id: E, company_id: C, user_id: "me", deleted_at: null }], generated_letters: [{ id: LETTER, employee_id: E, status: "issued", file_path: LPATH, template_id: null }] };
      expect((await openDocumentLink("letter", LETTER)).url).toBeNull();
      expect(await storedLookup("crm-files", CPATH)).toBe("unreadable");
    } finally { live.rpc = real; }
    expect(live.storage).toEqual([]);
  }, 60000);

  it("I4. deleting the old letter ends its migrated reference in the real database (found by the mapping); nothing else changes and no Storage is called", async () => {
    world.tables = { employees: [{ id: E, company_id: C, user_id: "me", deleted_at: null }], generated_letters: [{ id: LETTER, employee_id: E, status: "issued", file_path: LPATH, template_id: null }] };
    expect(await deleteLetter(LETTER)).toEqual({ error: null });
    expect((await owner("select state from file_private_refs where family = 'hr_letter'"))[0]!.state).not.toBe("confirmed");
    expect((await owner("select state from file_private_refs where family = 'commercial_original'"))[0]!.state).toBe("confirmed");
    expect(live.storage).toEqual([]);
  }, 60000);

  // QA1-A on the REAL database: the real HR actions, the real runtime and row 102's functions; only Microsoft (FakeDrive) and the ordinary tables are doubles.
  it("I5. (QA1-A) overlapping prepares in both orders, a changed actor, an exact retry, a lost reply, a removed reference and simultaneous finishes record ONE correct reference and never the wrong file", async () => {
    vi.stubEnv("JARVIS_CONFIRMATION_SECRET", "integration-only-secret-value-0123456789");
    await owner("select file_storage_set_microsoft_only(true, 'integration rehearsal on')");
    const PDF = "application/pdf"; const SUB1 = "51515151-5151-4151-8151-515151515151", SUB2 = "52525252-5252-4252-8252-525252525252", SUB3 = "53535353-5353-4353-8353-535353535353";
    const mk = (tag: string) => { const b = new Uint8Array(4096).fill(0x20); b.set(new TextEncoder().encode("%PDF-1.7\n")); b[100] = tag.charCodeAt(0); return { bytes: b, sha256: createHash("sha256").update(b).digest("hex") }; };
    const OTHER = "98989898-9898-4898-8898-989898989898"; await owner(`insert into auth.users (id, email) values ('${OTHER}', 'other@integration.test') on conflict do nothing`);
    const a = mk("A"), b = mk("B");
    world.tables = { employees: [{ id: E, company_id: C, user_id: "me", deleted_at: null, first_name: "Jane", last_name: "Fictional", job_title: "T", hire_date: "2026-01-01", employee_number: "F-1" }] };
    world.grants = [{ role: "hr_admin", companyId: C, countryCode: null }];
    const drive = () => globalThis.__localPrivateDrives!.get("drive-hr")!;
    const send = async (r: unknown, bytes: Uint8Array) => { const sess = (r as { session?: { address: string } | null }).session; if (sess) expect([200, 201]).toContain((await drive().handleUploadRequest("PUT", sess.address, { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` }, bytes)).status); };
    const declared = (sha256: string, sub: string) => ({ employeeId: E, typeKey: "employee:visa", submissionId: sub, name: "my visa.pdf", size: 4096, type: PDF, sha256 });
    const evidence = new Map<string, { attemptId: string; sha256: string }>();                              // a faithful browser carries the id and digest of its LAST prepared selection on the final form
    const prepareDocumentUpload = async (d: ReturnType<typeof declared>) => { const r = (await prepareDocumentUploadRaw(d as never)) as { attemptId?: string }; if (r.attemptId) evidence.set(d.submissionId, { attemptId: r.attemptId, sha256: d.sha256 }); return r; };
    const form = (sub: string) => { const f = new FormData(); for (const [k, v] of Object.entries({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: sub, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" })) f.append(k, v); const e = evidence.get(sub); if (e) { f.append("attemptId", e.attemptId); f.append("fileSha256", e.sha256); } return f; };
    const confirmed = async (sub: string) => owner(`select sha256, destination, state from file_private_refs where record_id = '${sub}' and family = 'hr_employee_document' and state = 'confirmed'`);

    // order 1: a then b prepared, ONLY a's bytes sent, the finish uses the latest attempt (b's): refused, nothing recorded
    await prepareDocumentUpload(declared(a.sha256, SUB1) as never); await send(await prepareDocumentUpload(declared(b.sha256, SUB1) as never), a.bytes);
    expect((await addDocument({ error: null }, form(SUB1))).error).toBeTruthy();
    expect(await confirmed(SUB1)).toEqual([]); expect(world.tables.employee_documents ?? []).toHaveLength(0);
    // order 2: b then a prepared, a sent: a is recorded, and its bytes read back are a's
    await prepareDocumentUpload(declared(b.sha256, SUB2) as never); await send(await prepareDocumentUpload(declared(a.sha256, SUB2) as never), a.bytes);
    expect((await addDocument({ error: null }, form(SUB2))).error).toBeNull();
    const one = await confirmed(SUB2); expect(one).toHaveLength(1); expect(one[0]!.sha256).toBe(a.sha256);
    expect(world.tables.employee_documents).toHaveLength(1);
    const o = await openDocumentLink("employee", world.tables.employee_documents![0]!.id as string); expect(o.error).toBeNull();
    expect(sha256Hex(drive().handleDownloadRequest(o.url!).bytes!)).toBe(a.sha256);
    // exact retry / lost reply: the same record, nothing added
    expect((await addDocument({ error: null }, form(SUB2))).saved?.existing).toBe(true);
    expect(world.tables.employee_documents).toHaveLength(1); expect(await confirmed(SUB2)).toHaveLength(1);
    // changed actor: another admin prepares b for the same submission, only a's bytes arrive; the finish cannot record them
    await prepareDocumentUpload(declared(a.sha256, SUB3) as never); (world as { userId: string }).userId = OTHER;
    await send(await prepareDocumentUpload(declared(b.sha256, SUB3) as never), a.bytes);
    expect((await addDocument({ error: null }, form(SUB3))).error).toBeTruthy(); expect(await confirmed(SUB3)).toEqual([]);
    (world as { userId: string }).userId = U;
    // a removed reference is never a successful retry of its own submission (the database refuses the replay)
    await owner(`update file_private_refs set state = 'removed' where record_id = '${SUB2}' and family = 'hr_employee_document'`);
    expect((await addDocument({ error: null }, form(SUB2))).error).toBeTruthy(); expect(await confirmed(SUB2)).toEqual([]);
    expect(world.tables.employee_documents).toHaveLength(1);                                              // no extra business row
    // simultaneous finishes on a clean submission record exactly one reference
    const SUB4 = "54545454-5454-4454-8454-545454545454"; await send(await prepareDocumentUpload(declared(b.sha256, SUB4) as never), b.bytes);
    await Promise.all([addDocument({ error: null }, form(SUB4)), addDocument({ error: null }, form(SUB4))]);
    const four = await confirmed(SUB4); expect(four).toHaveLength(1); expect(four[0]!.sha256).toBe(b.sha256);
    expect(live.storage).toEqual([]);
  }, 120000);

  // QA1-C on the REAL database: refusal before any transfer, exact replay, restart after the copy and after the registration, a changed target refused by the runner and by the database.
  it("I6. (QA1-C) invalid rows are refused before any transfer; exact replay adds nothing; a restart after the copy and after the registration finishes once; a changed target is refused", async () => {
    const REC6 = "63636363-6363-4363-8363-636363636363", REC7 = "64646464-6464-4464-8464-646464646464";
    const path = `${C}/${E}/first.pdf`; const key = `letters/${path}`; const bytes6 = new TextEncoder().encode("%PDF-1.4\nfictional I6 letter\n%%EOF");
    const good: MigrationRow = { key, module: "People & HR", family: "hr_letter", companyId: C, recordId: REC6, purpose: "letter", mime: "application/pdf", bucket: "letters", path, state: "live" };
    const old = new Map([[key, bytes6]]); const count = async (k: string) => Number((await owner(`select count(*)::int n from file_private_refs where legacy_source = '${k}'`))[0]!.n);
    const hrDrive = () => globalThis.__localPrivateDrives!.get("drive-hr")!; const puts = () => hrDrive().requests.filter((r) => r.startsWith("upload.PUT")).length;
    // refused BEFORE any transfer: the same private letter declared as a company logo (shared library) or as a Sales original, a letter that is not a PDF, an unknown record
    const base = puts();
    for (const bad of [{ ...good, family: "company_logo" as const }, { ...good, family: "commercial_original" as const }, { ...good, mime: "text/plain" }, { ...good, recordId: REC7 }]) {
      const rep = await migrate(migrationDeps(old, [good]) as never, [bad], { apply: true, listing: [bad.key] }); expect(rep.totals.migrated ?? 0).toBe(0); expect(rep.retirementBlocked).toBe(true);
    }
    expect(puts()).toBe(base); expect(await count(key)).toBe(0);
    // no independent listing: refused inside the engine
    expect((await migrate(migrationDeps(old, [good]) as never, [good], { apply: true })).totals).toEqual({ inventory_unreconciled: 1 }); expect(await count(key)).toBe(0);
    // restart after the COPY: the first run stops right after the copy, the second finishes with the same single item and one reference
    await expect(migrate(migrationDeps(old, [good], { onStage: (_k: string, st: string) => { if (st === "copied") throw new Error("power cut"); } }) as never, [good], { apply: true, listing: [key] })).rejects.toThrow();
    expect(await count(key)).toBe(0); const afterCopy = puts();
    expect((await migrate(migrationDeps(old, [good]) as never, [good], { apply: true, listing: [key] })).totals).toEqual({ migrated: 1 }); expect(puts()).toBe(afterCopy); expect(await count(key)).toBe(1);
    // exact replay, then a restart after REGISTRATION: nothing is added
    expect((await migrate(migrationDeps(old, [good]) as never, [good], { apply: true, listing: [key] })).totals).toEqual({ already_migrated: 1 }); expect(puts()).toBe(afterCopy); expect(await count(key)).toBe(1);
    // the migrated reference belongs to exactly this record, destination, item, revision and bytes, and the ordinary lookup finds it
    const ref = (await owner(`select * from file_private_refs where legacy_source = '${key}'`))[0]!;
    expect(ref).toMatchObject({ family: "hr_letter", record_id: REC6, slot: "file", destination: `${C}/${E}`, drive_ref: "drive-hr", state: "confirmed", sha256: sha256Hex(bytes6) });
    const it6 = await hrDrive().getItem(String(ref.item_id)); expect(it6?.versionId).toBe(ref.version_id); expect(sha256Hex(await hrDrive().readVersion(it6!.id, it6!.versionId!, 1e6))).toBe(sha256Hex(bytes6));
    expect(await new PgRefs({ query: (s, p) => pool.query(s, p) }).current("hr_letter", REC6, "file")).toMatchObject({ id: ref.id });
    // a CHANGED target for the same source key: the runner refuses before any copy, and the database refuses the same replay if it is attempted directly
    const moved = { ...good, recordId: REC7 }; const rep7 = await migrate(migrationDeps(old, [moved]) as never, [moved], { apply: true, listing: [key] });
    expect(rep7.totals).toEqual({ mapping_conflict: 1 }); expect(puts()).toBe(afterCopy); expect(await count(key)).toBe(1);
    await expect(owner(`select file_private_ref_register('${MIGRATION_ACTOR}', '${C}', 'hr_letter', '${REC7}', 'file', 'letter', 'tenant-t', 's-hr', 'drive-hr', 'root-hr', '${ref.item_id}', '${ref.version_id}', ${ref.size_bytes}, '${ref.sha256}', 'application/pdf', '${ref.opaque_name}', null, '${key}', false, '${C}/${E}')`)).rejects.toThrow(/different item, place or purpose/);
  }, 120000);

  // QA2-C on the REAL database: the independent record export names each record's OWN original key; a swapped inventory is refused before any transfer, and the valid control routes each file to its own library.
  it("I7. (QA2-C) a private and a working Project file with swapped paths in the inventory are refused (dry run and apply, zero transfers, zero reference rows); the correct run puts each in its own library and the readback matches", async () => {
    const PRJ = "75757575-7575-4575-8575-757575757575", PR = "76767676-7676-4676-8676-767676767676", WK = "77777777-7777-4777-8777-777777777777";
    const mkRow = (rec: string, family: "proj_private_media" | "proj_working_file", name: string): MigrationRow => ({ key: `proj-files/${C}/${PRJ}/${name}`, module: "Projects", family, companyId: C, recordId: rec, purpose: "document", mime: "application/pdf", bucket: "proj-files", path: `${C}/${PRJ}/${name}`, state: "live" });
    const priv = mkRow(PR, "proj_private_media", "78787878-7878-4878-8878-787878787878-private.pdf"), work = mkRow(WK, "proj_working_file", "79797979-7979-4979-8979-797979797979-working.pdf");
    const old = new Map([[priv.key, new TextEncoder().encode("%PDF-1.4\nfictional PRIVATE plan\n%%EOF")], [work.key, new TextEncoder().encode("%PDF-1.4\nfictional WORKING note\n%%EOF")]]);
    const truth = [priv, work];                                                                            // the owner's export of the old tables: each record's own original key
    const swapped = [{ ...priv, key: work.key, path: work.path }, { ...work, key: priv.key, path: priv.path }];
    const drv = (id: string) => globalThis.__localPrivateDrives!.get(id); const puts = () => ["drive-com", "drive-sh"].reduce((n, d) => n + (drv(d)?.requests.filter((r) => r.startsWith("upload.PUT")).length ?? 0), 0);
    const before = puts(); const listing = [priv.key, work.key];
    const deps = () => migrationDeps(old, truth, { recordFacts: async (f: string, id: string) => { const r = truth.find((x) => x.family === f && x.recordId === id); return r ? factOf({ ...r }) : null; } });
    const dry = await migrate(deps() as never, swapped, { apply: false, listing }); expect(dry.totals).toEqual({ record_mismatch: 2 });
    const rep = await migrate(deps() as never, swapped, { apply: true, listing }); expect(rep.totals).toEqual({ record_mismatch: 2 }); expect(rep.retirementBlocked).toBe(true);
    expect(puts()).toBe(before); expect(Number((await owner(`select count(*)::int n from file_private_refs where legacy_source = any('{${listing.join(",")}}')`))[0]!.n)).toBe(0);
    const ok = await migrate(deps() as never, truth, { apply: true, listing }); expect(ok.totals).toEqual({ migrated: 2 });
    const refs = await owner(`select family, drive_ref, item_id, version_id, sha256 from file_private_refs where legacy_source = any('{${listing.join(",")}}') order by family`);
    expect(refs.map((r) => [r.family, r.drive_ref])).toEqual([["proj_private_media", "drive-com"], ["proj_working_file", "drive-sh"]]);
    for (const r of refs) { const d = drv(String(r.drive_ref))!; const it = await d.getItem(String(r.item_id)); expect(it?.versionId).toBe(r.version_id); expect(sha256Hex(await d.readVersion(it!.id, it!.versionId!, 1e6))).toBe(r.sha256); }
    expect((await migrate(deps() as never, truth, { apply: true, listing })).totals).toEqual({ already_migrated: 2 });
  }, 120000);

  // QA2-A on the REAL database. The server action runs unchanged against REAL employee rows (employee_documents in the disposable database, primary key and all), the real reference functions, ONE shared cookie jar and
  // controlled timing. A "faithful browser" carries, on the final form, the id and digest of the selection it prepared; a form from before the contract carries none.
  describe("QA2-A. an HR save belongs to the file ITS form selected", () => {
    const PDF = "application/pdf"; const EMPR = "e1e1e1e1-e1e1-41e1-81e1-e1e1e1e1e1e1";
    const mk = (tag: string) => { const b = new Uint8Array(4096).fill(0x20); b.set(new TextEncoder().encode("%PDF-1.7\n")); b[100] = tag.charCodeAt(0); return { bytes: b, sha256: createHash("sha256").update(b).digest("hex") }; };
    const drive = () => globalThis.__localPrivateDrives!.get("drive-hr")!;
    const send = async (r: unknown, bytes: Uint8Array) => { const sess = (r as { session?: { address: string } | null }).session; if (sess) expect([200, 201]).toContain((await drive().handleUploadRequest("PUT", sess.address, { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}`, "Content-Length": String(bytes.length) }, bytes)).status); };
    const prep = (sub: string, sha256: string) => prepareDocumentUploadRaw({ employeeId: EMPR, typeKey: "employee:visa", submissionId: sub, name: "my visa.pdf", size: 4096, type: PDF, sha256 } as never) as Promise<{ error: string | null; attemptId?: string; session?: { address: string } | null }>;
    const fin = (sub: string, expiry: string, p?: { attemptId?: string }, sha256?: string) => { const f = new FormData(); for (const [k, v] of Object.entries({ employeeId: EMPR, expiryDate: expiry, typeKey: "employee:visa", submissionId: sub, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" })) f.append(k, v); if (p?.attemptId) { f.append("attemptId", p.attemptId); f.append("fileSha256", sha256!); } return f; };
    const rows = async (sub: string) => owner(`select id, expiry_date::text as expiry from employee_documents where employee_id = '${EMPR}' and file_path like '%${sub}%' order by id`);
    const refsOf = async (sub: string) => owner(`select sha256, state from file_private_refs where record_id = '${sub}' and family = 'hr_employee_document' and state = 'confirmed'`);
    beforeAll(async () => {
      await owner(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${EMPR}', 'QA2-1', '${C}', 'AE', 'Real', 'Row', '2024-01-01') on conflict do nothing`);
    });
    beforeEach(async () => {
      world.sql = { query: (t, p) => pool.query(t, p) }; world.sqlTables = ["employee_documents"];
      world.tables = { employees: [{ id: EMPR, company_id: C, user_id: "me", deleted_at: null, first_name: "Real", last_name: "Row", job_title: "T", hire_date: "2024-01-01", employee_number: "QA2-1" }] };
      world.grants = [{ role: "hr_admin", companyId: C, countryCode: null }];
      await owner("select file_storage_set_microsoft_only(true, 'integration rehearsal on')");
      vi.stubEnv("JARVIS_CONFIRMATION_SECRET", "integration-only-secret-value-0123456789");
    });

    it("A-1. two selections prepared under ONE submission (same person, employee, type, name and size): B lands and is saved; A's delayed final form, with its own details, records NOTHING and tells the person to start again", async () => {
      const SUB = "a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1"; const a = mk("A"), b = mk("B");
      const pa = await prep(SUB, a.sha256); const pb = await prep(SUB, b.sha256);                       // both prepared before either lands; the cookie jar is shared
      await send(pb, b.bytes);                                                                           // only B's session is used
      const rb = await addDocument({ error: null }, fin(SUB, "2030-01-01", pb, b.sha256)); expect(rb.error).toBeNull();
      const ra = await addDocument({ error: null }, fin(SUB, "2031-05-05", pa, a.sha256));                // A's final form arrives late
      expect(ra.saved ?? null, "A's form must not report a different file as saved").toBeNull(); expect(ra.error).toBeTruthy(); expect(ra.startAgain).toBe(true);
      const r = await rows(SUB); expect(r).toHaveLength(1); expect(r[0]!.expiry).toBe("2030-01-01");   // B's record carries B's details only
      const c = await refsOf(SUB); expect(c).toHaveLength(1); expect(c[0]!.sha256).toBe(b.sha256);
      // an exact retry of B still works and adds nothing
      const again = await addDocument({ error: null }, fin(SUB, "2030-01-01", pb, b.sha256)); expect(again.saved?.existing).toBe(true); expect(await rows(SUB)).toHaveLength(1);
    });
    it("A-2. A's final form delivered BEFORE B is saved cannot adopt B's bytes or B's proof: no row, no reference", async () => {
      const SUB = "a2a2a2a2-a2a2-42a2-82a2-a2a2a2a2a2a2"; const a = mk("C"), b = mk("D");
      const pa = await prep(SUB, a.sha256); const pb = await prep(SUB, b.sha256); await send(pb, b.bytes);
      const ra = await addDocument({ error: null }, fin(SUB, "2031-05-05", pa, a.sha256));
      expect(ra.saved ?? null).toBeNull(); expect(ra.error).toBeTruthy();
      expect(await rows(SUB)).toHaveLength(0); expect(await refsOf(SUB)).toHaveLength(0);
      const rb = await addDocument({ error: null }, fin(SUB, "2030-01-01", pb, b.sha256)); expect(rb.error).toBeNull(); expect((await refsOf(SUB))[0]!.sha256).toBe(b.sha256);
    });
    it("A-3. a final form with NO evidence of its own selection (a page from before the contract, or a replayed form) is refused in Microsoft-only mode and never reported as saved", async () => {
      const SUB = "a3a3a3a3-a3a3-43a3-83a3-a3a3a3a3a3a3"; const a = mk("E"); const pa = await prep(SUB, a.sha256); await send(pa, a.bytes);
      const r = await addDocument({ error: null }, fin(SUB, "2030-01-01")); expect(r.saved ?? null).toBeNull(); expect(r.error).toBeTruthy(); expect(await rows(SUB)).toHaveLength(0);
      const ok = await addDocument({ error: null }, fin(SUB, "2030-01-01", pa, a.sha256)); expect(ok.error).toBeNull(); expect(await rows(SUB)).toHaveLength(1);
    });
    it("A-4. a mode that cannot be read never implies success, even for a row that already exists", async () => {
      const SUB = "a4a4a4a4-a4a4-44a4-84a4-a4a4a4a4a4a4"; const a = mk("F"); const pa = await prep(SUB, a.sha256); await send(pa, a.bytes);
      expect((await addDocument({ error: null }, fin(SUB, "2030-01-01", pa, a.sha256))).error).toBeNull();
      const saved = live.rpc!; live.rpc = async (fn, args) => (fn === "file_storage_microsoft_only" ? { data: null, error: { message: "down" } } : saved(fn, args));
      try { const r = await addDocument({ error: null }, fin(SUB, "2030-01-01", pa, a.sha256)); expect(r.saved ?? null).toBeNull(); expect(r.error).toBeTruthy(); } finally { live.rpc = saved; }
    });
    it("A-5. two simultaneous finishes that both pass the first lookup, with the HIGHER id finishing its duplicate check before the LOWER id inserts, leave exactly ONE employee row and ONE reference", async () => {
      const SUB = "a5a5a5a5-a5a5-45a5-85a5-a5a5a5a5a5a5"; const a = mk("G"); const pa = await prep(SUB, a.sha256); await send(pa, a.bytes);
      const who = new AsyncLocalStorage<"one" | "two">();                                                                // tags each finish so the hooks know whose step they are
      let seen = 0; let release!: () => void; const bothLooked = new Promise<void>((r) => { release = r; });
      world.sqlHooks.lookup = async (n) => { if (n <= 2) { seen++; if (seen === 2) release(); await bothLooked; } };     // both finishes pass the repeat check before either inserts
      let oneDone!: Promise<unknown>;
      world.sqlHooks.beforeInsert = async () => { if (who.getStore() === "two") await oneDone; };                         // the second finish inserts only after the first has completed entirely (duplicate check included)
      world.sqlHooks.idFor = () => (who.getStore() === "one" ? "ffffffff-ffff-4fff-8fff-ffffffffffff" : "00000000-0000-4000-8000-000000000001");   // stand-in for the database default: the first is the HIGHER id
      const one = who.run("one", () => addDocument({ error: null }, fin(SUB, "2030-01-01", pa, a.sha256))); oneDone = one;
      const two = who.run("two", () => addDocument({ error: null }, fin(SUB, "2030-01-01", pa, a.sha256)));
      const [r1, r2] = await Promise.all([one, two]); expect(r1.error).toBeNull(); expect(r2.error).toBeNull();
      expect(await rows(SUB), "one employee row for one stored file").toHaveLength(1); expect(await refsOf(SUB)).toHaveLength(1);
    });
  });
});
