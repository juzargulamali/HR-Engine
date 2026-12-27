import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDrive } from "../fake";
import { GROUP_OF, type AccessGroup, type PrivateLibrary } from "../private-store";
import { runCli, fixtureTarget, type CliTarget } from "./cli";
import { FileCheckpoints, rowId } from "./checkpoints";
import { InventoryError, parseInventory } from "./inventory";
import { migrate, type MigrationRow } from "./migrate";
import { directorySource, guardSupabase, readOnlySource, SourceWriteDenied, supabaseReadOnlySource, type StorageReader } from "./source";

// REHEARSAL of the owner-operated wrapper on SYNTHETIC fixtures only: fictional names, an in-memory stand-in for Microsoft, a temp directory for the "old store". Nothing here is evidence about a real tenant.
const C = "11111111-1111-4111-8111-111111111111";
const pdf = (s: string, n = 600) => { const b = new Uint8Array(n).fill(0x20); b.set(new TextEncoder().encode(`%PDF-1.4 ${s}`)); return Buffer.from(b); };
const mk = (i: number, over: Partial<MigrationRow> = {}): MigrationRow => ({ key: `employee-documents/${C}/emp${i}/visa/Fictional-Person-${i}-passport.pdf`, module: "People & HR", family: "hr_employee_document", companyId: C, recordId: `00000000-0000-4000-8000-00000000000${i}`, purpose: "visa", mime: "application/pdf", bucket: "employee-documents", path: `${C}/emp${i}/visa/Fictional-Person-${i}-passport.pdf`, state: "live", ...over });

let dir: string, objects: string, invFile: string, cpFile: string, evFile: string, out: string[];
let drives: Record<AccessGroup, FakeDrive>; let target: CliTarget;
const buildTarget = (): CliTarget => {
  const base = fixtureTarget();   // for refs + fetch plumbing shape; libraries replaced below so the test can reach the drives
  drives = { hr: new FakeDrive("d-hr", "root-hr"), commercial: new FakeDrive("d-com", "root-com"), shared: new FakeDrive("d-sh", "root-sh") };
  for (const d of Object.values(drives)) d.setPermissions(d.rootId, { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
  return { ...base, accessPolicy: () => ({ readers: ["grp-1"] }), library: async (g) => ({ ok: true, lib: { group: g, tenantRef: "t", siteRef: `s-${g}`, driveId: drives[g].driveId, rootItemId: drives[g].rootId } as PrivateLibrary, port: drives[g] }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
      const r = await drives.hr.handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body);
      return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
    }) as typeof fetch };
};
const seed = (rows: MigrationRow[]) => {
  writeFileSync(invFile, JSON.stringify({ version: 1, rows })); writeFileSync(join(dir, "listing.json"), JSON.stringify({ version: 1, keys: rows.map((r) => r.key) }));
  // the owner's independent record export: each record's company and the parent (employee) its old path names
  writeFileSync(join(dir, "facts.json"), JSON.stringify({ version: 1, records: rows.map((r) => ({ family: r.family, recordId: r.recordId, companyId: r.companyId, parentId: r.path.split("/")[1], sourceKey: r.key, purpose: r.purpose, slot: r.slot ?? "file", ...(r.bucket === "proj-files" || r.bucket === "crm-files" ? { restricted: GROUP_OF[r.family] !== "shared" } : {}) })) }));
  for (const r of rows) if (r.state === "live" || r.state === "removed") { const f = join(objects, r.bucket, r.path); mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, pdf(r.recordId)); }
};
const snapshot = () => { const all: Record<string, string> = {}; const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else all[p] = readFileSync(p).toString("base64"); } }; walk(objects); return all; };
const cli = (extra: string[] = [], hooks: Parameters<typeof runCli>[1] = {}) => runCli(["--target", "fixture", "--inventory", invFile, "--objects", objects, "--checkpoint", cpFile, "--evidence", evFile, "--source-listing", join(dir, "listing.json"), "--record-facts", join(dir, "facts.json"), ...extra], { makeFixtureTarget: () => target, log: (l) => out.push(l), ...hooks });

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "m365-rehearsal-")); objects = join(dir, "objects"); mkdirSync(objects); invFile = join(dir, "inv.json"); cpFile = join(dir, "cp.json"); evFile = join(dir, "ev.json"); out = []; target = buildTarget(); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("inventory export is strict", () => {
  const doc = (rows: unknown[]) => JSON.stringify({ version: 1, rows });
  it("accepts a clean export and refuses unknown fields, signed addresses, climbing paths, a wrong key and duplicates", () => {
    expect(parseInventory(doc([mk(1)]))).toHaveLength(1);
    expect(() => parseInventory(doc([{ ...mk(1), signedUrl: "https://x.example/?token=abc" }]))).toThrow(InventoryError);
    expect(() => parseInventory(doc([mk(1, { path: "a/../../b.pdf", key: "employee-documents/a/../../b.pdf" })]))).toThrow(/plain object path/);
    expect(() => parseInventory(doc([mk(1, { path: "a/b.pdf?token=1", key: "employee-documents/a/b.pdf?token=1" })]))).toThrow(/plain object path/);
    expect(() => parseInventory(doc([mk(1, { key: "wrong" })]))).toThrow(/key must be/);
    expect(() => parseInventory(doc([mk(1), mk(1)]))).toThrow(/duplicate/);
    expect(() => parseInventory(doc([mk(1, { family: "nope" as never })]))).toThrow(/family/);
    expect(() => parseInventory("{")).toThrow(/valid JSON/);
  });
});

describe("CLI safety", () => {
  it("refuses any target but the explicit fixture, before anything is read", async () => {
    seed([mk(1)]);
    const read = vi.fn(async () => null);
    for (const t of [[], ["--target", "production"], ["--target", "https://tenant.example"], ["--target", "local"]]) {
      out = [];
      expect(await runCli([...t, "--inventory", invFile, "--objects", objects, "--apply", "--checkpoint", cpFile], { source: { read }, makeFixtureTarget: () => target, log: (l) => out.push(l) })).toBe(2);
      expect(out.join(" ")).toMatch(/only runs against an explicit local simulated target/);
    }
    expect(read).not.toHaveBeenCalled(); expect(existsSync(cpFile)).toBe(false);
  });
  it("DRY RUN is the default: reads, writes nothing to Microsoft, the checkpoint file or the references, and exits 1 because rows would still be copied", async () => {
    seed([mk(1), mk(2)]); const before = snapshot();
    expect(await cli()).toBe(1);
    expect(JSON.parse(readFileSync(evFile, "utf8")).totals).toEqual({ would_copy: 2 });
    expect(existsSync(cpFile)).toBe(false); expect(drives.hr.requests.filter((r) => /upload|folder/i.test(r))).toEqual([]);
    expect(snapshot()).toEqual(before); expect(out.join(" ")).toMatch(/DRY RUN/);
  });
  it("--apply without a checkpoint file is refused, and nothing is changed", async () => {
    seed([mk(1)]);
    expect(await runCli(["--target", "fixture", "--inventory", invFile, "--objects", objects, "--apply"], { makeFixtureTarget: () => target, log: (l) => out.push(l) })).toBe(2);
    expect(drives.hr.requests).toEqual([]);
  });
  it("an unknown option or a missing value is refused", async () => {
    expect(await runCli(["--target", "fixture", "--delete"], { log: (l) => out.push(l) })).toBe(2);
    expect(await runCli(["--target"], { log: (l) => out.push(l) })).toBe(2);
  });
});

describe("rehearsals through the CLI", () => {
  it("APPLY succeeds, and running it AGAIN is a success that adds no row and no copy; the old store is byte-identical", async () => {
    seed([mk(1), mk(2)]); const before = snapshot();
    expect(await cli(["--apply"])).toBe(0);
    expect(JSON.parse(readFileSync(evFile, "utf8")).totals).toEqual({ migrated: 2 });
    const refs = (target.refs as unknown as { rows: unknown[] }).rows; const puts = drives.hr.requests.filter((r) => r.startsWith("upload.PUT")).length;
    expect(await cli(["--apply"])).toBe(0);
    expect(JSON.parse(readFileSync(evFile, "utf8")).totals).toEqual({ already_migrated: 2 });
    expect(refs).toHaveLength(2); expect(drives.hr.requests.filter((r) => r.startsWith("upload.PUT")).length).toBe(puts);
    expect(snapshot()).toEqual(before);
  });
  it("INTERRUPTED after the copy, then RESUMED from the checkpoint file: one copy, one reference", async () => {
    seed([mk(1)]);
    expect(await cli(["--apply"], { onStage: (_k, s) => { if (s === "copied") throw new Error("power cut"); } })).toBe(3);
    expect(out.join(" ")).toMatch(/Re-run the same command to resume/);
    expect(new FileCheckpoints(cpFile).get(mk(1).key)?.stage).toBe("copied");
    expect((target.refs as unknown as { rows: unknown[] }).rows).toHaveLength(0);
    expect(await cli(["--apply"])).toBe(0);
    const refs = (target.refs as unknown as { rows: { item_id: string }[] }).rows; expect(refs).toHaveLength(1);
    const it = await drives.hr.getItem(refs[0]!.item_id); expect((await drives.hr.listChildren(it!.parentId!, null)).items).toHaveLength(1);
    expect(new FileCheckpoints(cpFile).get(mk(1).key)?.stage).toBe("registered");
  });
  it("a corrupt checkpoint file is refused, not overwritten", async () => {
    seed([mk(1)]); writeFileSync(cpFile, "{not json");
    expect(await cli(["--apply"])).toBe(2); expect(readFileSync(cpFile, "utf8")).toBe("{not json"); expect(drives.hr.requests).toEqual([]);
  });
  it("DIGEST MISMATCH blocks retirement, creates no reference, and leaves the source and its reference state unchanged", async () => {
    seed([mk(1)]); await cli(["--apply"]);
    const refs = target.refs as unknown as { rows: { item_id: string }[] }; const it0 = await drives.hr.getItem(refs.rows[0]!.item_id);
    refs.rows = []; rmSync(cpFile);                                                              // the reference was never made; the copy is then altered in Microsoft
    drives.hr.edit(it0!.id, pdf("TAMPERED"));
    const before = snapshot();
    expect(await cli(["--apply"])).toBe(1);
    const ev = JSON.parse(readFileSync(evFile, "utf8")); expect(ev.totals).toEqual({ mismatch: 1 }); expect(ev.retirementBlocked).toBe(true); expect(ev.blockers).toContain("mismatch");
    expect(refs.rows).toHaveLength(0); expect(snapshot()).toEqual(before);
    expect(new FileCheckpoints(cpFile).get(mk(1).key)?.stage).toBe("blocked");
  });
  it("a MISSING destination (library not configured) blocks with a fixed word and writes nothing", async () => {
    seed([mk(1)]); target = { ...target, library: async () => ({ ok: false, message: "not configured" }) };
    expect(await cli(["--apply"])).toBe(1);
    expect(JSON.parse(readFileSync(evFile, "utf8")).totals).toEqual({ library_unready: 1 }); expect((target.refs as unknown as { rows: unknown[] }).rows).toHaveLength(0);
  });
  it("a STALE upload session is a fixed-word retry that works on the next run", async () => {
    seed([mk(1)]); drives.hr.failNextUpload({ method: "PUT", kind: "status", status: 404, times: 1 });
    expect(await cli(["--apply"])).toBe(1);
    const ev = JSON.parse(readFileSync(evFile, "utf8")); expect(ev.rows[0].detail).toBe("upload_expired"); expect(ev.totals).toEqual({ retry: 1 });
    expect(await cli(["--apply"])).toBe(0); expect(JSON.parse(readFileSync(evFile, "utf8")).totals).toEqual({ migrated: 1 });
  });
  it("a LOST REPLY on the upload leaves no duplicate after the re-run", async () => {
    seed([mk(1)]); drives.hr.failNextUpload({ method: "PUT", kind: "network", times: 3, lostReply: true });
    await cli(["--apply"]); await cli(["--apply"]);
    const refs = (target.refs as unknown as { rows: { item_id: string }[] }).rows; expect(refs).toHaveLength(1);
    const it = await drives.hr.getItem(refs[0]!.item_id); expect((await drives.hr.listChildren(it!.parentId!, null)).items).toHaveLength(1);
  });
  it("the inventory classes are reported, never copied, and block retirement (exit 1)", async () => {
    seed([mk(1), mk(2, { state: "orphan" }), mk(3, { state: "removed" }), mk(4, { state: "in_progress" }), mk(5)]);
    rmSync(join(objects, mk(5).bucket, mk(5).path));                                             // recorded original absent from the old store
    expect(await cli(["--apply"])).toBe(1);
    expect(JSON.parse(readFileSync(evFile, "utf8")).totals).toEqual({ migrated: 1, skipped_orphan: 1, skipped_removed: 1, skipped_in_progress: 1, absent: 1 });
  });
});

describe("restricted evidence", () => {
  it("evidence, checkpoint file and log carry no file name, path, address or person", async () => {
    seed([mk(1), mk(2)]); await cli(["--apply"]);
    const all = [readFileSync(evFile, "utf8"), readFileSync(cpFile, "utf8"), out.join("\n")].join("\n");
    expect(all).not.toMatch(/Fictional-Person|passport|emp1|visa|\.pdf|https?:|token/i);
    const ev = JSON.parse(readFileSync(evFile, "utf8")); expect(ev.rows[0].id).toBe(rowId(mk(1).key)); expect(ev.byModule["People & HR"]).toEqual({ migrated: 2 }); expect(ev.byCompany[C]).toEqual({ migrated: 2 });
  });
});

describe("DENIED direct writes: the old store is read only by construction", () => {
  it("the source port refuses every property but `read`, whatever is behind it", async () => {
    const inner = { read: async () => new Uint8Array([1]), remove: vi.fn(), write: vi.fn(), upload: vi.fn() };
    const src = readOnlySource(inner) as unknown as Record<string, (...a: unknown[]) => unknown>;
    expect(await (src as never as { read(b: string, p: string): Promise<Uint8Array> }).read("b", "p")).toEqual(new Uint8Array([1]));
    for (const k of ["remove", "write", "upload", "move", "delete", "createSignedUrl"]) expect(() => src[k]!("b", "p")).toThrow(SourceWriteDenied);
    expect(() => { src.remove = (() => undefined) as never; }).toThrow(SourceWriteDenied);
    expect(() => { delete src.read; }).toThrow(SourceWriteDenied);
    expect(inner.remove).not.toHaveBeenCalled(); expect(inner.write).not.toHaveBeenCalled(); expect(inner.upload).not.toHaveBeenCalled();
  });
  it("the directory source never leaves its root and only reads", async () => {
    mkdirSync(join(objects, "b")); writeFileSync(join(objects, "b", "x.pdf"), "x"); writeFileSync(join(dir, "secret.txt"), "s");
    const s = directorySource(objects);
    expect(Buffer.from((await s.read("b", "x.pdf"))!).toString()).toBe("x");
    expect(await s.read("b", "../../secret.txt")).toBeNull(); expect(await s.read("b", "missing.pdf")).toBeNull();
    expect(() => (s as never as { write(): void }).write()).toThrow(SourceWriteDenied);
  });
  const fakeClient = () => {
    const calls: string[] = [];
    const bucket = (b: string) => new Proxy({}, { get: (_t, k) => (...a: unknown[]) => { calls.push(`${b}.${String(k)}`); if (k === "download") return Promise.resolve(a[0] === "gone" ? { data: null, error: { statusCode: "404", message: "Object not found" } } : String(a[0]).endsWith("/boom") ? { data: null, error: { statusCode: "500", message: "SECRET db.example.test" } } : { data: new Blob([pdf("ok")]), error: null }); return Promise.resolve({ data: null, error: null }); } });
    const client = { storage: { from: bucket, createBucket: () => { calls.push("createBucket"); } }, rpc: () => calls.push("rpc") } as unknown as StorageReader;
    return { client, calls };
  };
  it("the Supabase adapter can only `download`: upload, remove, move, copy, sign, list, bucket admin, rpc and tables are rejected and never reach the client", async () => {
    const { client, calls } = fakeClient(); const g = guardSupabase(client) as unknown as { storage: Record<string, (b: string) => Record<string, (...a: unknown[]) => unknown>>; rpc: () => void; from: () => void };
    for (const op of ["upload", "remove", "move", "copy", "update", "createSignedUrl", "createSignedUrls", "list", "getPublicUrl"]) expect(() => g.storage.from!("employee-documents")![op]!("p"), op).toThrow(SourceWriteDenied);
    expect(() => g.storage.createBucket!("x")).toThrow(SourceWriteDenied); expect(() => g.rpc()).toThrow(SourceWriteDenied); expect(() => g.from()).toThrow(SourceWriteDenied);
    expect(calls).toEqual([]);
    const src = supabaseReadOnlySource(client);
    expect((await src.read("employee-documents", "p"))!.length).toBeGreaterThan(0); expect(await src.read("employee-documents", "gone")).toBeNull();
    expect(calls.every((c) => c.endsWith(".download"))).toBe(true);
  });
  it("a failing source read is a fixed-word retry with no exception text, and nothing is registered", async () => {
    const { client } = fakeClient(); const row = mk(1, { path: `${C}/emp1/visa/boom`, key: `employee-documents/${C}/emp1/visa/boom` });
    const refs = (target.refs as unknown as { rows: unknown[] });
    const rep = await migrate({ source: supabaseReadOnlySource(client), refs: target.refs, checkpoints: new FileCheckpoints(cpFile), library: target.library, fetchImpl: target.fetchImpl, actorId: "a", recordFacts: async () => ({ companyId: C, parentId: "emp1", sourceKey: row.key, purpose: row.purpose, slot: "file" }) }, [row], { apply: true, listing: [row.key] });
    expect(rep.rows[0]).toMatchObject({ outcome: "retry", detail: "unexpected" }); expect(JSON.stringify(rep)).not.toMatch(/SECRET|example\.test/); expect(refs.rows).toHaveLength(0);
  });
});

describe("QA2-C. the owner's record export binds each record to its own original key (no fixture hook)", () => {
  it("a swapped inventory (same records, families and parent; only two paths and keys exchanged) is refused in dry run and apply through the real command; nothing is written", async () => {
    const a = mk(1, { path: `${C}/emp1/visa/aaa.pdf`, key: `employee-documents/${C}/emp1/visa/aaa.pdf` }), b = mk(2, { path: `${C}/emp1/visa/bbb.pdf`, key: `employee-documents/${C}/emp1/visa/bbb.pdf` });
    seed([a, b]);                                                                                    // the export names each record's own original key
    const sa = { ...a, key: b.key, path: b.path }, sb = { ...b, key: a.key, path: a.path };
    writeFileSync(invFile, JSON.stringify({ version: 1, rows: [sa, sb] }));
    const before = snapshot();
    expect(await cli()).toBe(1); expect(out.join("\n")).toMatch(/record_mismatch/);
    expect(await cli(["--apply"])).toBe(1); expect(out.join("\n")).toMatch(/record_mismatch/);
    expect(snapshot()).toEqual(before); expect(existsSync(cpFile) ? readFileSync(cpFile, "utf8") : "").not.toMatch(/registered|copied/);
    expect(((target.refs as unknown as { rows: unknown[] }).rows)).toHaveLength(0);
    writeFileSync(invFile, JSON.stringify({ version: 1, rows: [a, b] }));                           // the valid control passes
    expect(await cli(["--apply"])).toBe(0);
  });
});
