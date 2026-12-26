// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// INT-5 (D). The real local quotation ISSUE (pinAssets through the Microsoft-only commercial library, a SIMULATED Microsoft drive) and the application RE-EXPORT (the real PDF renderer and the real workbook builder): both the logo and a line picture pinned at issue stay in the rendered files after both sources are replaced. Fictional data. // (header reused from commercial-private.test.ts)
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
import { loadExportAssets, normaliseImage, readFromStorage } from "@/lib/crm/quotations/export/images";
import { createElement } from "react";
import { renderToBuffer } from "@react-pdf/renderer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { QuotationDocument } from "@/lib/pdf/quotation-document";
import { buildQuotationWorkbook } from "@/lib/crm/quotations/export/xlsx";
import { modelFromSnapshot } from "@/lib/crm/quotations/export/doc-model";
import { png, sha256, snapshotFixture } from "@/lib/crm/quotations/export/test-fixtures";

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


const logoPath = (rec: string) => `${C}/${rec}-logo.png`;
const hasPdfimages = spawnSync("pdfimages", ["-v"]).error === undefined;
const pdfImages = (b: Buffer) => { const dir = mkdtempSync(path.join(os.tmpdir(), "reexp-")); const f = path.join(dir, "q.pdf"); writeFileSync(f, b); return spawnSync("pdfimages", ["-list", f], { encoding: "utf8" }).stdout.split("\n").filter((l) => /^\s*\d+\s+\d+\s+image/.test(l)).length; };

describe("INT-5 D: issue, change the sources, re-export", () => {
  it("both originally pinned assets (company logo and a line picture) are in the rendered PDF and workbook after BOTH sources were replaced; the changed sources are never embedded; no Supabase Storage request", async () => {
    const logo1 = await png("#118833", 120, 80), pic1 = await png("#cc3322", 90, 60); const logo2 = await png("#000000", 120, 80), pic2 = await png("#ffffff", 90, 60);
    const rec1 = "55555555-5555-4555-8555-555555555555", rec2 = "66666666-6666-4666-8666-666666666666";
    await msPutLogo(C, rec1, logo1, "image/png");
    // the line picture lives in Microsoft too (a Sales file kept there); the issue reads both sources through the real reader
    const srcPath = `${C}/${OPP}/${"77777777-7777-4777-8777-777777777777"}-photo.png`; const src = await msCopyIn({ kind: "crm", scopeId: OPP, purpose: "other", name: "photo.png", mime: "image/png", bytes: pic1, submission: "77777777-7777-4777-8777-777777777777" });
    if (src.error !== null) throw new Error(src.error);
    // ISSUE: the real pinning step
    const pinned = await pinAssets({ proposalId: PROP, opportunityId: OPP, logo: { bucket: "company-logos", path: logoPath(rec1) }, lines: [{ lineId: "1.1", position: "1.1", bucket: "crm-files", path: srcPath }] }, adminPinStorage);
    if ("error" in pinned) throw new Error(pinned.error);
    const lg = pinned.assets.logo!, ln = pinned.assets.lines["1.1"]!;
    expect([lg.sha256, ln.sha256]).toEqual([sha256(logo1), sha256(pic1)]);
    const snap = snapshotFixture({ withImages: [{ lineNumber: "1.1", sha: ln.sha256 }], logoSha: lg.sha256 });
    snap.issuer.logo!.storage_path = lg.path; snap.sections[0]!.lines[0]!.image!.storage_path = ln.path;
    const model = modelFromSnapshot(snap);
    const render = async () => { const a = await loadExportAssets(model, readFromStorage); return { a, pdf: Buffer.from(await renderToBuffer(createElement(QuotationDocument, { model, assets: a }) as Parameters<typeof renderToBuffer>[0])), xlsx: Buffer.from(await buildQuotationWorkbook(model, a)) }; };
    const before = await render();
    expect(before.a.missing).toBe(0); expect(before.a.logo).not.toBeNull(); expect(before.a.images.size).toBe(1);
    // CHANGE BOTH SOURCES: the company replaces its logo (and the old one is edited in Microsoft); the source photo is edited in Microsoft
    await msPutLogo(C, rec2, logo2, "image/png"); drives.shared.edit(refs.rows.find((r) => r.family === "company_logo" && r.record_id === rec1)!.item_id, logo2);
    drives.commercial.edit(refs.rows.find((r) => r.family === "commercial_original")!.item_id, pic2);
    const after = await render();
    // the rendered files still carry the two ORIGINAL assets
    expect(after.a.missing).toBe(0); expect(after.a.logo!.data.equals(before.a.logo!.data)).toBe(true); expect(after.a.images.get("file-1.1")!.data.equals(before.a.images.get("file-1.1")!.data)).toBe(true);
    expect(after.a.logo!.data.equals((await normaliseImage(logo2))!.data)).toBe(false);                                // the replaced logo is NOT what was embedded
    if (hasPdfimages) { expect(pdfImages(before.pdf)).toBeGreaterThanOrEqual(2); expect(pdfImages(after.pdf)).toBe(pdfImages(before.pdf)); }
    const imgs = async (b: Buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(b as never); return wb.worksheets[0]!.getImages().length; };
    expect(await imgs(before.xlsx)).toBe(2); expect(await imgs(after.xlsx)).toBe(2);
    expect(w.storage).toEqual([]);                                                                                  // Microsoft-only mode: zero Supabase Storage requests, on the issue and on both exports
    expect(refs.rows.filter((r) => r.family === "quotation_asset")).toHaveLength(2);                                // one pinned reference per asset, no duplicate
  });
});
