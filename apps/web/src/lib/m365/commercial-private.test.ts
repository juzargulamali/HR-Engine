import { beforeEach, describe, expect, it, vi } from "vitest";

// Sales commercial originals, restricted project files, company logos and pinned quotation pictures in MICROSOFT-ONLY mode. Microsoft is the in-memory FakeDrive stub (nothing here is evidence about a real
// tenant); the Supabase clients THROW on any Storage use while the mode is on. Fictional data only.
vi.mock("server-only", () => ({}));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined), set: (n: string, v: string) => { jar.set(n, v); }, delete: (n: string) => { jar.delete(n); } }) }));
const w = vi.hoisted(() => ({ legacyReads: "allowed" as "allowed" | "blocked" | "unreadable", mode: "microsoft_only" as "legacy" | "microsoft_only" | "unreadable", deny: null as null | string, rpcs: [] as { fn: string; args: Record<string, unknown> }[], storage: [] as string[], deps: null as unknown, legacyBytes: new Map<string, Uint8Array>() }));
// THE REAL CONTRACT: PostgREST resolves an rpc by its NAMED arguments, so a call whose argument names are not exactly the function's parameter names does not find the function (PGRST202). The names
// come from the row 102 migration itself, never from this test.
const SQL_PARAMS = vi.hoisted(() => {
  const fs = require("node:fs") as typeof import("node:fs"), path = require("node:path") as typeof import("node:path");
  const sql = fs.readFileSync(path.resolve(__dirname, "../../../../../supabase/migrations/20270126001400_microsoft_only_file_storage.sql"), "utf8");
  const out = new Map<string, string[]>();
  for (const m of sql.matchAll(/create or replace function (crm_ms_upload_check|proj_ms_upload_check|crm_register_microsoft_file|proj_register_microsoft_file)\(([^)]*)\)/g)) out.set(m[1]!, m[2]!.split(",").map((x) => x.trim().split(/\s+/)[0]!));
  return out;
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
  rpc: async (fn: string, args: Record<string, unknown>) => {
    w.rpcs.push({ fn, args });
    const want = SQL_PARAMS.get(fn);
    if (want && [...Object.keys(args)].sort().join() !== [...want].sort().join()) return { data: null, error: { code: "PGRST202", message: `Could not find the function ${fn}(${Object.keys(args).sort().join(", ")}) in the schema cache` } };
    if (fn === "crm_ms_upload_check" || fn === "proj_ms_upload_check") return w.deny ? { data: null, error: { code: w.deny } } : { data: C, error: null };
    if (fn === "crm_register_microsoft_file" || fn === "proj_register_microsoft_file") return (w as { failRegister?: boolean }).failRegister ? { data: null, error: { code: "08006" } } : { data: `file-${w.rpcs.length}`, error: null };
    return { data: null, error: { code: "x" } };
  },
}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: async (fn: string) => (fn === "file_storage_microsoft_only" ? { data: w.mode === "microsoft_only", error: null } : { data: null, error: null }),
  storage: { from: (b: string) => { w.storage.push(b); if (w.mode === "microsoft_only") throw new Error(`Supabase Storage used in Microsoft-only mode: ${b}`); return { download: async (p: string) => { const x = w.legacyBytes.get(`${b}/${p}`); return x ? { data: new Blob([x.slice().buffer as ArrayBuffer]), error: null } : { data: null, error: { message: "nope" } }; }, upload: async () => ({ error: null }) }; } },
}) }));
vi.mock("./private-runtime", () => ({ privateDeps: () => w.deps }));

import { FakeDrive } from "./fake";
import { sha256Hex } from "./hash";
import { folderSegments, physicalScopeSegment, type AccessGroup, type Family, type PrivateDeps, type RefRow, type RefStore } from "./private-store";
import { msCopyIn, submissionFromClaim, crmMsFinalise, crmMsPrepare, msPutLogo, msPutPin, pinRecordId, projMsFinalise, projMsPrepare, readStoredBytes, storedEnd, storedLookup, storedOpen, storedPictureAddress, submissionOf } from "./commercial-private";
import { adminPinStorage, pinAssets } from "@/lib/crm/quotations/pin-assets";
import { loadExportAssets } from "@/lib/crm/quotations/export/images";

const C = "11111111-1111-4111-8111-111111111111", OPP = "22222222-2222-4222-8222-222222222222", PROJ = "33333333-3333-4333-8333-333333333333", PROP = "44444444-4444-4444-8444-444444444444";
const PNG = (tag: string) => { const b = new Uint8Array(400).fill(0x20); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); b.set(new TextEncoder().encode(tag), 16); return b; };
const PDF = (tag: string, n = 700) => { const b = new Uint8Array(n).fill(0x20); b.set(new TextEncoder().encode(`%PDF-1.4 ${tag}`)); return b; };

class Refs implements RefStore {
  rows: (RefRow & { sub: string | null })[] = [];
  async register(a: Parameters<RefStore["register"]>[0]) {
    const same = this.rows.find((r) => a.submission && r.sub === a.submission && r.family === a.family); if (same) return same.id;
    const cur = this.rows.find((r) => r.family === a.family && r.record_id === a.record && r.slot === a.slot && r.state === "confirmed"); if (cur) { if (!a.replace) throw new Error("has a file"); cur.state = "superseded"; }
    const row = { id: `r${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", sub: a.submission, submission_key: a.submission, legacy_source: a.legacySource ?? null, destination: a.destination ?? null } as unknown as RefRow & { sub: string | null };
    this.rows.push(row); return row.id;
  }
  async bySource(key: string) { return this.rows.find((x) => (x as unknown as { legacy_source: string | null }).legacy_source === key && x.state === "confirmed") ?? null; }
  async current(f: Family, r: string, s: string) { return this.rows.find((x) => x.family === f && x.record_id === r && x.slot === s && x.state === "confirmed") ?? null; }
  async remove(_a: string, id: string) { const r = this.rows.find((x) => x.id === id && x.state === "confirmed"); if (r) r.state = "removed"; return !!r; }
}
let drives: Record<AccessGroup, FakeDrive>; let refs: Refs;
const send = async (session: { address: string } | null, bytes: Uint8Array, group: AccessGroup = "commercial") => { if (session) expect([200, 201]).toContain((await drives[group].handleUploadRequest("PUT", session.address, { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` }, bytes)).status); };

beforeEach(() => {
  jar.clear(); w.legacyReads = "allowed"; w.mode = "microsoft_only"; w.deny = null; w.rpcs = []; w.storage = []; w.legacyBytes.clear();
  drives = { hr: new FakeDrive("d-hr", "r-hr"), commercial: new FakeDrive("d-com", "r-com"), shared: new FakeDrive("d-sh", "r-sh") }; refs = new Refs();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
    const url = String(input); let r = { status: 404 } as Awaited<ReturnType<FakeDrive["handleUploadRequest"]>>;
    for (const g of ["commercial", "shared", "hr"] as AccessGroup[]) { r = await drives[g].handleUploadRequest(String(init?.method ?? "GET"), url, headers, body); if (r.status !== 404) break; }   // the session belongs to exactly one drive
    return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
  }) as typeof fetch;
  w.deps = {
    mode: async () => w.mode, refs,
    legacyReads: async () => w.legacyReads,
    attempt: { issue: (b: unknown) => `tok:${JSON.stringify(b)}`, check: (t: string | null | undefined, b: unknown) => ({ ok: t === `tok:${JSON.stringify(b)}` }) },
    library: async (g: AccessGroup) => ({ ok: true, lib: { group: g, tenantRef: "t", siteRef: `s-${g}`, driveId: drives[g].driveId, rootItemId: drives[g].rootId }, port: drives[g] }),
    fetchImpl,
  } satisfies PrivateDeps;
});
const decl = (name = "po.pdf", size = 700) => ({ name, size, type: "application/pdf" });
const bytesAt = (group: AccessGroup, url: string) => drives[group].handleDownloadRequest(url).bytes!;

describe("Sales commercial originals", () => {
  it("S1. prepare, the browser sends to Microsoft, finalise records the file with the logical key; the view returns IDENTICAL bytes; no Supabase Storage call", async () => {
    const bytes = PDF("purchase order");
    const p = await crmMsPrepare({ opportunityId: OPP, purpose: "purchase_order", declared: decl() });
    expect(p).toMatchObject({ error: null, provider: "microsoft" }); if (p.error !== null) throw new Error();
    await send(p.session, bytes);
    const f = await crmMsFinalise(p.intentId, { opportunityId: OPP, purpose: "purchase_order", label: "PO", declared: decl() });
    expect(f.error).toBeNull();
    const reg = w.rpcs.find((r) => r.fn === "crm_register_microsoft_file")!.args;
    expect(reg).toMatchObject({ p_submission: p.intentId, p_opportunity: OPP, p_size: 700, p_mime: "application/pdf", p_purpose: "purchase_order", p_safe_name: "po.pdf" });
    const key = `${C}/${OPP}/${p.intentId}-po.pdf`;
    expect(submissionOf(key)).toBe(p.intentId);
    expect(await storedLookup("crm-files", key)).toBe("commercial_original");
    const o = await storedOpen("commercial_original", key); expect(o.url).toBeTruthy();
    expect(sha256Hex(bytesAt("commercial", o.url!))).toBe(sha256Hex(bytes));
    expect(refs.rows[0]!.opaque_name).toMatch(/^[0-9a-f]{32}\.pdf$/);
    expect(w.storage).toEqual([]);
  });
  it("S2. CHANGED VERSION: an edit in Microsoft after recording is refused, no address", async () => {
    const p = await crmMsPrepare({ opportunityId: OPP, purpose: "proposal", declared: decl() }); if (p.error !== null) throw new Error();
    await send(p.session, PDF("v1")); await crmMsFinalise(p.intentId, { opportunityId: OPP, purpose: "proposal", declared: decl() });
    drives.commercial.edit(refs.rows[0]!.item_id, PDF("v2", 900));
    const o = await storedOpen("commercial_original", `${C}/${OPP}/${p.intentId}-po.pdf`);
    expect(o.url).toBeNull(); expect(o.error).toMatch(/no longer exactly the version|not in its approved place/);
  });
  it("S3. UNAUTHORISED: the database's start-of-upload answer (no access / not allowed / unreadable) refuses and touches Microsoft not at all", async () => {
    for (const code of ["P0002", "42501", "XX000"]) {
      w.deny = code; const calls = drives.commercial.requests.length;
      const p = await crmMsPrepare({ opportunityId: OPP, purpose: "purchase_order", declared: decl() });
      expect(p.error).toBeTruthy(); expect(drives.commercial.requests.length).toBe(calls);
    }
    expect(refs.rows).toHaveLength(0);
  });
  it("S4. a file that never arrived, or the wrong bytes, is not recorded: no register call", async () => {
    const p = await crmMsPrepare({ opportunityId: OPP, purpose: "purchase_order", declared: decl() }); if (p.error !== null) throw new Error();
    expect((await crmMsFinalise(p.intentId, { opportunityId: OPP, purpose: "purchase_order", declared: decl() })).error).toBeTruthy();
    const mz = new Uint8Array(700).fill(0x4d); await send(p.session, mz);
    expect((await crmMsFinalise(p.intentId, { opportunityId: OPP, purpose: "purchase_order", declared: decl() })).error).toBeTruthy();
    expect(w.rpcs.some((r) => r.fn === "crm_register_microsoft_file")).toBe(false);
  });
  it("S5. a lost reply: finalising again returns the same file and adds no second reference", async () => {
    const p = await crmMsPrepare({ opportunityId: OPP, purpose: "purchase_order", declared: decl() }); if (p.error !== null) throw new Error();
    await send(p.session, PDF("x"));
    const input = { opportunityId: OPP, purpose: "purchase_order", declared: decl() };
    const cookies = new Map(jar); await crmMsFinalise(p.intentId, input);
    for (const [k, v] of cookies) jar.set(k, v);                                                    // the first reply (which also cleared the attempt cookie) never reached the browser
    const again = await crmMsFinalise(p.intentId, input);
    expect(again.error).toBeNull(); expect(refs.rows).toHaveLength(1);
  });
  it("S6. removal ends the reference after the row is gone; an older file (no reference) is 'none' and an unreadable lookup is never 'none'", async () => {
    const p = await crmMsPrepare({ opportunityId: OPP, purpose: "purchase_order", declared: decl() }); if (p.error !== null) throw new Error();
    await send(p.session, PDF("x")); await crmMsFinalise(p.intentId, { opportunityId: OPP, purpose: "purchase_order", declared: decl() });
    const key = `${C}/${OPP}/${p.intentId}-po.pdf`;
    expect(await storedEnd("commercial_original", key)).toBe(true); expect(refs.rows[0]!.state).toBe("removed");
    expect(await storedLookup("crm-files", `${C}/${OPP}/${"9".repeat(8)}-9999-4999-8999-${"9".repeat(12)}-old.pdf`)).toBe("none");
    refs.current = async () => { throw new Error("down"); };
    expect(await storedLookup("crm-files", key)).toBe("unreadable");
  });
});

describe("Projects restricted files and evidence", () => {
  it("J1. a restricted file goes to the restricted commercial library and is recorded with the logical key; the view returns identical bytes", async () => {
    const bytes = PDF("evidence");
    const p = await projMsPrepare({ projectId: PROJ, purpose: "completion_evidence", restricted: false, declared: decl("photo.pdf") }); if (p.error !== null) throw new Error();
    await send(p.session, bytes);
    const f = await projMsFinalise(p.intentId, { projectId: PROJ, purpose: "completion_evidence", restricted: false, declared: decl("photo.pdf") }); expect(f.error).toBeNull();
    expect(w.rpcs.find((r) => r.fn === "proj_register_microsoft_file")!.args).toMatchObject({ p_project: PROJ, p_restricted: false, p_purpose: "completion_evidence" });
    const key = `${C}/${PROJ}/${p.intentId}-photo.pdf`;
    expect(await storedLookup("proj-files", key)).toBe("proj_private_media");
    expect(sha256Hex(bytesAt("commercial", (await storedOpen("proj_private_media", key)).url!))).toBe(sha256Hex(bytes));
    expect(w.storage).toEqual([]);
  });
  it("J2. refused when the database says this person may not add it", async () => {
    w.deny = "42501";
    expect((await projMsPrepare({ projectId: PROJ, purpose: "completion_evidence", restricted: true, declared: decl() })).error).toBeTruthy();
  });
});

describe("company logo and pinned quotation pictures", () => {
  const logoPath = (rec: string) => `${C}/${rec}-logo.png`;
  it("Q1. a logo is stored in the shared library; a pin is stored under the commercial library; both read back at their exact revision and hash", async () => {
    const rec = "55555555-5555-4555-8555-555555555555"; const logo = PNG("logo-1");
    expect((await msPutLogo(C, rec, logo, "image/png")).error).toBeNull();
    expect(sha256Hex((await readStoredBytes("company-logos", logoPath(rec), async () => null))!)).toBe(sha256Hex(logo));
    const sha = sha256Hex(logo); const path = `${PROP}/logo-${sha}.png`;
    expect(await msPutPin({ opportunityId: OPP, path, bytes: logo, mime: "image/png" })).toBe(true);
    expect(sha256Hex((await readStoredBytes("quotation-assets", path, async () => null))!)).toBe(sha);
    expect(refs.rows.find((r) => r.family === "quotation_asset")!.record_id).toBe(pinRecordId(path));
    expect(await msPutPin({ opportunityId: OPP, path, bytes: logo, mime: "image/png" })).toBe(true);          // the same pin again: a success, no second reference
    expect(refs.rows.filter((r) => r.family === "quotation_asset")).toHaveLength(1);
    expect(w.storage).toEqual([]);
  });
  it("Q2. ISSUED DOCUMENT: replacing the company logo (or its source) afterwards does not change what the issued quotation reads: the pinned copy, by its recorded hash", async () => {
    const rec1 = "55555555-5555-4555-8555-555555555555", rec2 = "66666666-6666-4666-8666-666666666666"; const logo1 = PNG("logo-ONE"), logo2 = PNG("logo-TWO");
    await msPutLogo(C, rec1, logo1, "image/png");
    const pinned = await pinAssets({ proposalId: PROP, opportunityId: OPP, logo: { bucket: "company-logos", path: logoPath(rec1) }, lines: [] }, adminPinStorage);
    if ("error" in pinned) throw new Error(pinned.error);
    const a = pinned.assets.logo!; expect(a.sha256).toBe(sha256Hex(logo1)); expect(a.path).toBe(`${PROP}/logo-${a.sha256}.png`);
    // the company changes its logo, and the old logo item is even edited in Microsoft
    await msPutLogo(C, rec2, logo2, "image/png"); drives.shared.edit(refs.rows.find((r) => r.family === "company_logo" && r.record_id === rec1)!.item_id, PNG("TAMPERED"));
    // the issued document still embeds the ORIGINAL logo, verified against the recorded hash
    const model = { sections: [], format: "legacy", issuer: { logo: { bucket: "quotation-assets", storagePath: a.path, sha256: a.sha256, mime: a.mime_type } } } as never;
    const { readFromStorage } = await import("@/lib/crm/quotations/export/images");
    const out = await loadExportAssets(model, readFromStorage);
    expect(out.logo).not.toBeNull(); expect(sha256Hex(out.logo!.data)).toBe(a.sha256);
    // a NEW issue would pin the new logo under a different content-addressed path; the first path is untouched
    const again = await pinAssets({ proposalId: PROP, opportunityId: OPP, logo: { bucket: "company-logos", path: logoPath(rec2) }, lines: [] }, adminPinStorage);
    if ("error" in again) throw new Error(again.error);
    expect(again.assets.logo!.path).not.toBe(a.path);
    expect(sha256Hex((await readStoredBytes("quotation-assets", a.path, async () => null))!)).toBe(a.sha256);
  });
  it("Q3. a pinned copy that was altered in Microsoft is NOT embedded (the export leaves it out and counts it missing), never the 'current' bytes", async () => {
    const logo = PNG("pinned"); const sha = sha256Hex(logo); const path = `${PROP}/logo-${sha}.png`;
    await msPutPin({ opportunityId: OPP, path, bytes: logo, mime: "image/png" });
    drives.commercial.edit(refs.rows[0]!.item_id, PNG("different"));
    expect(await readStoredBytes("quotation-assets", path, async () => null)).toBeNull();
  });
  it("Q4. a picture with NO reference is an older file: the old store is read (legacy reads of recorded originals); an UNREADABLE reference answer is null and the old store is not asked", async () => {
    const calls: string[] = [];
    const legacy = async () => { calls.push("legacy"); return PNG("old"); };
    expect(await readStoredBytes("quotation-assets", `${PROP}/logo-${"a".repeat(64)}.png`, legacy)).not.toBeNull(); expect(calls).toEqual(["legacy"]);
    refs.current = async () => { throw new Error("down"); }; calls.length = 0;
    expect(await readStoredBytes("quotation-assets", `${PROP}/logo-${"b".repeat(64)}.png`, legacy)).toBeNull(); expect(calls).toEqual([]);
  });
  it("Q5. a picture address is issued for a Microsoft copy and 'none' for an older one", async () => {
    const rec = "55555555-5555-4555-8555-555555555555"; await msPutLogo(C, rec, PNG("l"), "image/png");
    const a = await storedPictureAddress("company-logos", logoPath(rec)); expect(a.state).toBe("ok"); expect(a.url).toBeTruthy();
    expect((await storedPictureAddress("company-logos", `${C}/77777777-7777-4777-8777-777777777777-logo.png`)).state).toBe("none");
  });
});

describe("server-side copy into the private store (attach as a commercial original, project review snapshot)", () => {
  const SUB = submissionFromClaim("ws:item:v1");
  const args = (bytes: Uint8Array, over: Record<string, unknown> = {}) => ({ kind: "crm" as const, scopeId: OPP, purpose: "purchase_order", label: "PO", name: "po.pdf", mime: "application/pdf", bytes, submission: SUB, ...over });
  it("X1. copies to the commercial library, verifies, records ONE row; the view returns identical bytes; Supabase Storage is never touched (the client throws if it is)", async () => {
    const bytes = PDF("copied");
    const r = await msCopyIn(args(bytes)); expect(r.error).toBeNull();
    expect(w.rpcs.filter((x) => x.fn === "crm_register_microsoft_file")).toHaveLength(1);
    expect(w.rpcs.find((x) => x.fn === "crm_register_microsoft_file")!.args).toMatchObject({ p_submission: SUB, p_opportunity: OPP, p_size: 700 });
    const o = await storedOpen("commercial_original", `${C}/${OPP}/${SUB}-po.pdf`); expect(sha256Hex(bytesAt("commercial", o.url!))).toBe(sha256Hex(bytes));
    expect(w.storage).toEqual([]);
  });
  it("X2. UNAUTHORISED: refused before anything is written to Microsoft; no reference, no record", async () => {
    w.deny = "42501"; const calls = drives.commercial.requests.length;
    expect((await msCopyIn(args(PDF("x")))).error).toBeTruthy();
    expect(drives.commercial.requests.length).toBe(calls); expect(refs.rows).toHaveLength(0); expect(w.rpcs.some((x) => x.fn === "crm_register_microsoft_file")).toBe(false);
  });
  it("X3. LOST REPLY / PARTIAL FAILURE: copy done but the record call failed -> an honest message; the retry reuses the SAME copy (one reference, one drive item) and records once", async () => {
    const bytes = PDF("retry");
    (w as { failRegister?: boolean }).failRegister = true;
    const first = await msCopyIn(args(bytes)); expect(first.error).toMatch(/copied to Microsoft but could not be recorded/);
    expect(refs.rows).toHaveLength(1); const sessions = drives.commercial.activeUploadSessions;
    (w as { failRegister?: boolean }).failRegister = false;
    const second = await msCopyIn(args(bytes)); expect(second.error).toBeNull();
    expect(refs.rows).toHaveLength(1); expect(drives.commercial.activeUploadSessions).toBe(sessions);       // no second upload was started
  });
  it("X4. a retry whose bytes differ from the earlier copy is refused and records nothing", async () => {
    (w as { failRegister?: boolean }).failRegister = true; await msCopyIn(args(PDF("one"))); (w as { failRegister?: boolean }).failRegister = false;
    const r = await msCopyIn(args(PDF("two"))); expect(r.error).toMatch(/not the same file/);
    expect(w.rpcs.filter((x) => x.fn === "crm_register_microsoft_file")).toHaveLength(1);          // only the first (failed) call: the refused retry never reached the record step
  });
});


// =====================================================================================================================
// ROUND 2: MIGRATED OLD FILES (old paths with no submission id) resolve through the durable source mapping; transition rules.
// =====================================================================================================================
describe("MIGRATED OLD FILES: Sales, Projects, logos and pinned pictures found by legacy_source", () => {
  const RECORD = "99999999-9999-4999-8999-999999999999";
  type Mig = { bucket: "crm-files" | "proj-files" | "company-logos" | "quotation-assets"; path: string; family: Family; group: AccessGroup; bytes: Uint8Array; mime: string; dest: string | null; company?: string };
  async function migrate(m: Mig) {
    const d = drives[m.group]; const recordId = RECORD.replace(/9/g, String(refs.rows.length + 1));
    let parent = d.rootId; for (const seg of folderSegments(m.family, m.company ?? C, physicalScopeSegment({ family: m.family, companyId: m.company ?? C, recordId, slot: "file" }))) parent = (await d.ensureFolder(parent, seg)).id;   // the exact place the migration puts a record's file
    const it = d.put(parent, `opaque-${refs.rows.length}`, m.bytes);
    await refs.register({ actor: "mig", company: m.company ?? C, family: m.family, record: recordId, slot: "file", purpose: "migrated", lib: { group: m.group, tenantRef: "t", siteRef: `s-${m.group}`, driveId: d.driveId, rootItemId: d.rootId }, itemId: it.id, versionId: it.versionId!, size: m.bytes.length, sha256: sha256Hex(m.bytes), mime: m.mime, opaque: `opaque-${refs.rows.length}`, submission: null, replace: false, legacySource: `${m.bucket}/${m.path}`, destination: m.dest });
    return it;
  }
  const crm: Mig = { bucket: "crm-files", path: `${C}/${OPP}/1700000000-brief.pdf`, family: "commercial_original", group: "commercial", bytes: PDF("old crm"), mime: "application/pdf", dest: `opportunity:${OPP}` };
  const proj: Mig = { bucket: "proj-files", path: `${C}/${PROJ}/1700000000-plan.pdf`, family: "proj_private_media", group: "commercial", bytes: PDF("old proj"), mime: "application/pdf", dest: `project:${PROJ}|restricted=1` };

  it("QA1-B. the internal read checks the expected destination from the STORED KEY (never from the reference): extra path parts, another enquiry, a missing destination and a project restriction mismatch all refuse; the valid forms read", async () => {
    w.legacyReads = "blocked"; const old = async () => { throw new Error("old store"); };
    for (const dest of [`opportunity:${OPP}/extra/deep`, `opportunity:${OPP}|x`, `opportunity:${PROP}`, `project:${PROJ}`, ""]) {
      refs.rows.length = 0; await migrate({ ...crm, dest });
      expect(await readStoredBytes("crm-files", crm.path, old), `crm ${dest}`).toBeNull();
      expect((await storedOpen("commercial_original", crm.path)).url ?? null, `open ${dest}`).toBeNull();
    }
    refs.rows.length = 0; await migrate(crm); expect(await readStoredBytes("crm-files", crm.path, old)).not.toBeNull();
    for (const dest of [`project:${PROJ}|restricted=1`, `project:${PROJ}|restricted=0`, `project:${PROJ}`]) {
      refs.rows.length = 0; await migrate({ ...proj, dest }); expect(await readStoredBytes("proj-files", proj.path, old), `proj ${dest}`).not.toBeNull();
    }
    for (const dest of [`project:${PROJ}|restricted=1/extra`, `project:${PROJ}|restricted=2`, `opportunity:${PROJ}`]) {
      refs.rows.length = 0; await migrate({ ...proj, dest }); expect(await readStoredBytes("proj-files", proj.path, old), `proj ${dest}`).toBeNull();
    }
  });
  it("A1. an old Sales file (no id in its path) is found, opens at its exact revision with identical bytes, and the server reads it for export; no Storage call", async () => {
    await migrate(crm); w.legacyReads = "blocked";
    const fam = await storedLookup("crm-files", crm.path); expect(fam).toBe("commercial_original");
    const o = await storedOpen(fam as Family, crm.path); expect(o.error).toBeNull(); expect(Array.from(bytesAt("commercial", o.url!))).toEqual(Array.from(crm.bytes));
    expect(Array.from((await readStoredBytes("crm-files", crm.path, async () => { throw new Error("old store"); }))!)).toEqual(Array.from(crm.bytes));
    expect(w.storage).toEqual([]);
  });
  it("A2. an old Projects restricted file likewise; ending the record ends the migrated reference", async () => {
    await migrate(proj); w.legacyReads = "blocked";
    const fam = await storedLookup("proj-files", proj.path); expect(fam).toBe("proj_private_media");
    expect((await storedOpen(fam as Family, proj.path)).error).toBeNull();
    expect(await storedEnd(fam as Family, proj.path)).toBe(true); expect(refs.rows[0]!.state).toBe("removed"); expect(w.storage).toEqual([]);
  });
  it("A3. an old logo and an old pinned picture (paths with no id) are found by the mapping: address, bytes for export, no Storage", async () => {
    await migrate({ bucket: "company-logos", path: `${C}/logo.png`, family: "company_logo", group: "shared", bytes: PNG("old logo"), mime: "image/png", dest: `company:${C}` });
    await migrate({ bucket: "quotation-assets", path: `${PROP}/logo-${"c".repeat(64)}.png`, family: "quotation_asset", group: "commercial", bytes: PNG("old pin"), mime: "image/png", dest: `quotation-asset:${PROP}/logo-${"c".repeat(64)}.png` });
    w.legacyReads = "blocked";
    expect((await storedPictureAddress("company-logos", `${C}/logo.png`)).state).toBe("ok");
    expect(Array.from((await readStoredBytes("company-logos", `${C}/logo.png`, async () => { throw new Error("old store"); }))!)).toEqual(Array.from(PNG("old logo")));
    expect(Array.from((await readStoredBytes("quotation-assets", `${PROP}/logo-${"c".repeat(64)}.png`, async () => { throw new Error("old store"); }))!)).toEqual(Array.from(PNG("old pin")));
    expect(w.storage).toEqual([]);
  });
  it("A4. QUOTATION RE-EXPORT after the source logo changed: the pinned copy (its own reference) is what is read; the changed source is never embedded", async () => {
    const pinPath = `${PROP}/logo-${"d".repeat(64)}.png`;
    await migrate({ bucket: "company-logos", path: `${C}/logo.png`, family: "company_logo", group: "shared", bytes: PNG("logo v1"), mime: "image/png", dest: `company:${C}` });
    const pin = await migrate({ bucket: "quotation-assets", path: pinPath, family: "quotation_asset", group: "commercial", bytes: PNG("logo v1"), mime: "image/png", dest: `quotation-asset:${pinPath}` });
    drives.shared.put(drives.shared.rootId, "opaque-0", PNG("logo v2 CHANGED"), { id: refs.rows[0]!.item_id });       // the logo's file is edited afterwards
    w.legacyReads = "blocked";
    expect(await readStoredBytes("company-logos", `${C}/logo.png`, async () => PNG("never"))).toBeNull();                                        // the changed logo is refused
    expect(Array.from((await readStoredBytes("quotation-assets", pinPath, async () => PNG("never")))!)).toEqual(Array.from(PNG("logo v1")));    // the issued quotation still reads its own pinned copy
    void pin;
  });
  it("A5. TRANSITION: unmigrated original + legacy reads allowed -> old store; fully migrated -> refused (never read); mode off -> unchanged", async () => {
    const calls: string[] = []; const legacy = async () => { calls.push("old"); return PDF("o"); };
    w.legacyReads = "allowed";
    expect(await storedLookup("crm-files", crm.path)).toBe("none"); expect(await readStoredBytes("crm-files", crm.path, legacy)).not.toBeNull(); expect(calls).toEqual(["old"]);
    w.legacyReads = "blocked"; calls.length = 0;
    expect(await storedLookup("crm-files", crm.path)).toBe("unreadable"); expect(await readStoredBytes("crm-files", crm.path, legacy)).toBeNull();
    expect((await storedPictureAddress("company-logos", `${C}/logo.png`)).state).toBe("failed");
    w.legacyReads = "unreadable"; expect(await readStoredBytes("crm-files", crm.path, legacy)).toBeNull(); expect(calls).toEqual([]);
    w.mode = "legacy"; w.legacyReads = "blocked"; expect(await storedLookup("crm-files", crm.path)).toBe("none");          // Microsoft-only mode off: nothing changes for the current installation
    w.mode = "unreadable"; expect(await storedLookup("crm-files", crm.path)).toBe("unreadable");
    expect(w.storage).toEqual([]);
  });
  it("A6. a changed migrated file, a mapping outage and a moved destination each refuse; none reads the old store", async () => {
    const it = await migrate(crm); w.legacyReads = "allowed";
    drives.commercial.edit(it.id, PDF("EDITED"));
    expect(await readStoredBytes("crm-files", crm.path, async () => { throw new Error("old store"); })).toBeNull();
    expect((await storedOpen("commercial_original", crm.path)).error).toBeTruthy();
    const refs2 = refs as unknown as { bySource: unknown }; const keep = refs.bySource.bind(refs); refs2.bySource = async () => { throw new Error("down"); };
    expect(await storedLookup("crm-files", `${C}/${OPP}/1700000000-other.pdf`)).toBe("unreadable"); refs2.bySource = keep;
    (refs.rows[0] as unknown as { destination: string }).destination = `opportunity:${PROJ}`;
    expect((await storedOpen("commercial_original", crm.path)).error).toBeTruthy();
    expect(w.storage).toEqual([]);
  });
});

describe("P6-D. the quotation issue path speaks the database's own contract", () => {
  it("D1. the contract is really read from the migration (the four commercial functions are found, with their named parameters)", () => {
    expect(SQL_PARAMS.get("crm_ms_upload_check")).toEqual(["p_opportunity", "p_purpose"]);
    expect(SQL_PARAMS.size).toBe(4);
  });
  it("D2. pinning the logo and a line picture for an issued quotation uses p_opportunity and p_purpose: both are stored in the commercial library and read back byte-identical", async () => {
    const logo = PNG("logo"), line = PNG("line image");
    const paths = [`${PROP}/logo-${sha256Hex(logo)}.png`, `${PROP}/line-1-${sha256Hex(line)}.png`];
    expect(await msPutPin({ opportunityId: OPP, path: paths[0]!, bytes: logo, mime: "image/png" })).toBe(true);
    expect(await msPutPin({ opportunityId: OPP, path: paths[1]!, bytes: line, mime: "image/png" })).toBe(true);
    expect(w.rpcs.filter((r) => r.fn === "crm_ms_upload_check").every((r) => Object.keys(r.args).sort().join() === "p_opportunity,p_purpose")).toBe(true);
    expect(refs.rows.filter((r) => r.family === "quotation_asset")).toHaveLength(2);
    expect(w.storage).toEqual([]);
  });
  it("D3. a person the database refuses cannot pin anything: no bytes are sent, no reference is made", async () => {
    w.deny = "42501";
    expect(await msPutPin({ opportunityId: OPP, path: `${PROP}/logo-${"a".repeat(64)}.png`, bytes: PNG("denied"), mime: "image/png" })).toBe(false);
    expect(refs.rows).toHaveLength(0); expect(drives.commercial.requests.filter((r) => /upload/i.test(r))).toEqual([]);
  });
});
