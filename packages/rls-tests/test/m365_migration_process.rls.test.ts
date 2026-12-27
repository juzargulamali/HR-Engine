import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Round 2 S2.3 (d)+(e): the owner-operated CLI run as SEPARATE PROCESSES against a DISPOSABLE local Postgres (the row 102 objects) and a SIMULATED Microsoft whose state is a file.
// Fictional data only. Nothing here is evidence about a real tenant or database: it proves restart, repeat and refusal behaviour of the tool.
const ROOT = path.resolve(import.meta.dirname, "../../..");
const CO = randomUUID();
const SECRET_NAME = "Fictional-Person-Passport-Secret";
const pdf = (s: string) => { const b = Buffer.alloc(600, 0x20); b.write(`%PDF-1.4 ${s}`); return b; };
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe("owner CLI across separate processes (simulated Microsoft, disposable Postgres)", () => {
  const db = new RlsTestDatabase();
  let url = "";
  const dirs: string[] = [];
  const owner = async <R = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as R[];

  type Run = { code: number | null; signal: NodeJS.Signals | null; out: string };
  type Env = { dir: string; objects: string; inv: string; cp: string; ev: string; pol: string; lst: string; facts: string; sim: string; keys: string[] };
  const mk = (n: number): Env => {
    const dir = mkdtempSync(path.join(tmpdir(), "m365-proc-")); dirs.push(dir);
    const objects = path.join(dir, "objects"); const rows = []; const keys: string[] = []; const facts: Record<string, string>[] = [];
    for (let i = 1; i <= n; i++) {
      const rec = randomUUID(); const emp = randomUUID(); const rel = `${CO}/${emp}/${SECRET_NAME}-${rec.slice(0, 8)}-${i}.pdf`; mkdirSync(path.join(objects, "employee-documents", CO, emp), { recursive: true }); facts.push({ family: "hr_employee_document", recordId: rec, companyId: CO, parentId: emp, sourceKey: `employee-documents/${rel}`, purpose: "visa", slot: "file" });
      writeFileSync(path.join(objects, "employee-documents", rel), pdf(rec));
      keys.push(`employee-documents/${rel}`);
      rows.push({ key: `employee-documents/${rel}`, module: "People & HR", family: "hr_employee_document", companyId: CO, recordId: rec, purpose: "visa", mime: "application/pdf", bucket: "employee-documents", path: rel, state: "live" });
    }
    const e: Env = { dir, objects, inv: path.join(dir, "inv.json"), cp: path.join(dir, "cp.json"), ev: path.join(dir, "ev.json"), pol: path.join(dir, "pol.json"), lst: path.join(dir, "lst.json"), facts: path.join(dir, "facts.json"), sim: path.join(dir, "sim.json"), keys };
    writeFileSync(e.inv, JSON.stringify({ version: 1, rows })); writeFileSync(e.lst, JSON.stringify({ version: 1, keys })); writeFileSync(e.facts, JSON.stringify({ version: 1, records: facts }));
    writeFileSync(e.pol, JSON.stringify({ version: 1, companies: { [CO]: { hr: ["grp-hr-readers"] } } }));
    return e;
  };
  const run = (e: Env, extra: string[] = [], env: Record<string, string> = {}, o: { apply?: boolean; db?: string } = {}): Run => {
    const args = ["scripts/m365-migrate.ts", "--target", "simulated", "--inventory", e.inv, "--objects", e.objects, "--checkpoint", e.cp, "--evidence", e.ev, "--access-policy", e.pol, "--source-listing", e.lst, "--record-facts", e.facts, "--sim-state", e.sim, ...(o.apply === false ? [] : ["--apply"]), ...extra];
    const r = spawnSync(path.join(ROOT, "node_modules/.bin/tsx"), args, { cwd: ROOT, encoding: "utf8", env: { ...process.env, M365_MIGRATE_DATABASE_URL: o.db ?? url, ...env }, timeout: 120_000 });
    if (process.env.M365_DEBUG) console.log(r.stdout, r.stderr);
    return { code: r.status, signal: r.signal, out: `${r.stdout}${r.stderr}` };
  };
  const killed = (r: Run) => r.signal === "SIGKILL" || r.code === 137;                                  // the launcher may relay the kill as exit status 137
  const refs = async (e: Env) => owner<{ item_id: string; sha256: string; legacy_source: string; record_id: string }>("select item_id, sha256, legacy_source, record_id from file_private_refs where legacy_source = any(array[" + e.keys.map((k) => `'${k}'`).join(",") + "]::text[]) order by legacy_source");
  // The simulated Microsoft is a JSON state file (drives.<group>.items / permissions); the tests read and tamper with it as the "outside world" between two processes.
  type Item = { id: string; name: string; parentId: string | null; isFolder: boolean; [k: string]: unknown };
  type State = { drives: { hr: { items: [string, { item: Item; versions: { v: unknown; bytes: string }[] }][]; permissions: [string, unknown][] } } };
  const readState = (e: Env): State => JSON.parse(readFileSync(e.sim, "utf8"));
  const edit = (e: Env, fn: (s: State) => void) => { const s = readState(e); fn(s); writeFileSync(e.sim, JSON.stringify(s)); };
  const files = (e: Env) => readState(e).drives.hr.items.filter(([, x]) => !x.item.isFolder);
  const fileCount = async (e: Env) => files(e).length;
  const tree = (dir: string): Record<string, string> => { const out: Record<string, string> = {}; const w = (d: string): void => { for (const x of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, x.name); if (x.isDirectory()) w(p); else out[p] = sha(readFileSync(p)); } }; w(dir); return out; };
  const evidence = (e: Env) => JSON.parse(readFileSync(e.ev, "utf8"));

  beforeAll(async () => {
    await db.setup();
    url = new URL(process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres").toString().replace(/\/[^/]*$/, `/${db.dbName}`);
    await owner(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Process LLC', 'AE', 'AED');
      insert into file_private_libraries (company_id, access_group, tenant_ref, site_ref, drive_ref, root_item_id) values ('${CO}', 'hr', 'sim-tenant', 'sim-site-hr', 'd-hr', 'root-hr');`);
  });
  afterAll(async () => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); await db.teardown(); });

  it("P1. the default is a DRY RUN: validated and reported, nothing written to Microsoft, the references or the checkpoint file; it does not clear retirement", async () => {
    const e = mk(2); const before = tree(e.objects);
    const r = run(e, [], {}, { apply: false });
    expect(r.code).toBe(1); expect(r.out).toMatch(/DRY RUN/); expect(evidence(e).totals).toEqual({ would_copy: 2 });
    expect(await refs(e)).toHaveLength(0); expect(await fileCount(e)).toBe(0); expect(evidence(e).simulated).toBe(true); expect(evidence(e).retirementBlocked).toBe(true);
    expect(tree(e.objects)).toEqual(before);
  });
  it("P2. KILLED after the copy (SIGKILL): no reference exists; a NEW process resumes, reuses the copy and registers once; the source is untouched", async () => {
    const e = mk(1); const before = tree(e.objects);
    const a = run(e, [], { M365_MIGRATE_SIM_CRASH_AT: "copied" });
    expect(killed(a)).toBe(true); expect(await refs(e)).toHaveLength(0); expect(await fileCount(e)).toBe(1);
    expect(Object.values(JSON.parse(readFileSync(e.cp, "utf8")).entries).map((x) => (x as { stage: string }).stage)).toEqual(["copied"]);
    const b = run(e); expect(b.code).toBe(0); expect(evidence(e).totals).toEqual({ migrated: 1 });
    expect(await refs(e)).toHaveLength(1); expect(await fileCount(e)).toBe(1);
    const c = run(e); expect(evidence(e).totals).toEqual({ already_migrated: 1 }); expect(await refs(e)).toHaveLength(1); expect(await fileCount(e)).toBe(1);
    expect(tree(e.objects)).toEqual(before);
  });
  it("P3. KILLED right after the reference was registered: the next process finds it, verifies it again, and adds nothing", async () => {
    const e = mk(1);
    const a = run(e, [], { M365_MIGRATE_SIM_CRASH_AT: "registered" });
    expect(killed(a)).toBe(true); expect(await refs(e)).toHaveLength(1);
    const b = run(e); expect(b.code).toBe(0); expect(evidence(e).totals).toEqual({ already_migrated: 1 }); expect(await refs(e)).toHaveLength(1); expect(await fileCount(e)).toBe(1);
  });
  it("P4. KILLED after verify but before register: nothing is referenced; the next process registers exactly once", async () => {
    const e = mk(1);
    expect(killed(run(e, [], { M365_MIGRATE_SIM_CRASH_AT: "verified" }))).toBe(true); expect(await refs(e)).toHaveLength(0);
    expect(run(e).code).toBe(0); expect(await refs(e)).toHaveLength(1); expect(await fileCount(e)).toBe(1);
  });
  it("P5. FAILED VERIFICATION: a copy altered in Microsoft while the tool was down is a mismatch, gets no reference and is never replaced", async () => {
    const e = mk(1);
    run(e, [], { M365_MIGRATE_SIM_CRASH_AT: "copied" });
    edit(e, (st) => { const f = files(e)[0]![1]; const live = st.drives.hr.items.find(([, x]) => x.item.id === f.item.id)![1]; live.versions[0]!.bytes = pdf("tampered").toString("base64"); });
    const r = run(e); expect(r.code).toBe(1); expect(evidence(e).totals).toEqual({ mismatch: 1 }); expect(await refs(e)).toHaveLength(0);
    expect(run(e).code).toBe(1); expect(await fileCount(e)).toBe(1);                                  // a re-run does not "fix" it by replacing
  });
  it("P6. WRONG FOLDER: a migrated file moved to another folder of the same drive is not 'already_migrated' in a later process, and no duplicate is made", async () => {
    const e = mk(1); expect(run(e).code).toBe(0);
    const ref = (await refs(e))[0]!;
    edit(e, (st) => { const t = st.drives.hr.items.find(([id]) => id === ref.item_id)![1].item; st.drives.hr.items.push(["elsewhere-folder", { item: { ...t, id: "elsewhere-folder", name: "elsewhere", parentId: "root-hr", isFolder: true }, versions: [] }]); t.parentId = "elsewhere-folder"; });
    const r = run(e); expect(r.code).toBe(1); expect(evidence(e).totals).toEqual({ destination_wrong: 1 }); expect(await refs(e)).toHaveLength(1); expect(await fileCount(e)).toBe(1);
    expect(run(e, [], {}, { apply: false }).code).toBe(1);
  });
  it("P7. a WIDENED access list (an anonymous link) after migration is reported by the next process", async () => {
    const e = mk(1); expect(run(e).code).toBe(0);
    edit(e, (st) => { st.drives.hr.permissions = [["root-hr", { readable: true, complete: true, entries: [{ kind: "group", id: "grp-hr-readers", roles: ["read"] }, { kind: "link", roles: ["read"], linkScope: "anonymous" }] }]]; });
    expect(run(e).code).toBe(1); expect(evidence(e).totals).toEqual({ access_unproven: 1 });
  });
  it("P8. evidence, checkpoint file and output carry no file name, path, address or person", async () => {
    const e = mk(2); const r = run(e); expect(r.code).toBe(0);
    for (const text of [r.out, readFileSync(e.ev, "utf8"), readFileSync(e.cp, "utf8")]) { expect(text).not.toContain(SECRET_NAME); expect(text).not.toMatch(/https?:|employee-documents|\.pdf|postgres/i); }
    expect(evidence(e).retirementBlocked).toBe(true);                                                  // simulated: never clears retirement, even when every row migrated
    expect(r.out).toMatch(/does not clear retirement/);
  });
  it("P9. an EMPTY inventory is not 'no blocker': without an independent listing it blocks, and even with one the simulated run does not clear retirement", async () => {
    const e = mk(0); writeFileSync(e.lst, JSON.stringify({ version: 1, keys: [] }));
    const a = run(e, [], {}, { apply: false }); expect(a.code).toBe(0); expect(evidence(e).retirementBlocked).toBe(true); expect(evidence(e).engineBlocked).toBe(false);
    const noList = run(e, ["--source-listing", path.join(e.dir, "missing.json")], {}, { apply: false }); expect(noList.code).toBe(2);
    const f = mk(0); const b = spawnSync(path.join(ROOT, "node_modules/.bin/tsx"), ["scripts/m365-migrate.ts", "--target", "simulated", "--inventory", f.inv, "--objects", f.objects, "--evidence", f.ev, "--sim-state", f.sim], { cwd: ROOT, encoding: "utf8", env: { ...process.env, M365_MIGRATE_DATABASE_URL: url } });
    expect(b.status).toBe(1); expect(JSON.parse(readFileSync(f.ev, "utf8")).blockers).toContain("empty_inventory_unreconciled"); expect(b.stdout).not.toMatch(/No blocker/);
  });
  it("P10. only a disposable local database is accepted; a hosted-looking address is refused before any connection and never echoed", async () => {
    const e = mk(1); const hosted = "postgres://svc:hunter2@db.example-hosted.test:5432/postgres";
    const r = run(e, [], {}, { db: hosted }); expect(r.code).toBe(2); expect(r.out).not.toMatch(/hunter2|example-hosted/); expect(existsSync(e.sim)).toBe(false);
    const r2 = run(e, [], {}, { db: url.replace(/\/[^/]*$/, "/postgres") }); expect(r2.code).toBe(2);
  });
  it("P11. legacy resolution: the durable mapping finds the record for an old path that does not contain the record id", async () => {
    const e = mk(1); expect(run(e).code).toBe(0);
    const row = (await refs(e))[0]!;
    const byKey = await owner<{ record_id: string }>(`select record_id from file_private_refs where legacy_source = '${row.legacy_source}' and state = 'confirmed'`);
    expect(byKey[0]!.record_id).toBe(row.record_id); expect(row.legacy_source).not.toContain(row.record_id);
  });
});
