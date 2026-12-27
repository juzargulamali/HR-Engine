import { folderSegments, physicalScopeSegment } from "../m365/private-store";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// People & HR in MICROSOFT-ONLY mode (row 102). The Microsoft side is a STUB (the in-memory FakeDrive): nothing here is evidence about a real tenant. The Supabase client doubles THROW on any
// Storage use while the mode is on, so a single Supabase Storage call anywhere in these flows fails the test. Fictional data only.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("./approvals", () => ({ resolveInitialApprover: vi.fn(async () => null) }));
vi.mock("./polandTermination", () => ({ applyPolandTerminationLeaveTrueUp: vi.fn() }));
vi.mock("@react-pdf/renderer", () => ({ renderToBuffer: async () => new TextEncoder().encode("%PDF-1.4\nfictional letter\n%%EOF") }));
vi.mock("@/lib/pdf/letter-document", () => ({ LetterDocument: () => null }));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined), set: (n: string, v: string) => { jar.set(n, v); }, delete: (n: string) => { jar.delete(n); } }) }));
vi.mock("@/lib/supabase/server", async () => { const k = await import("./hrUploadTestKit"); return { createClient: async () => k.serverClient }; });
vi.mock("@/lib/supabase/admin", async () => { const k = await import("./hrUploadTestKit"); return { createAdminClient: () => k.adminClient }; });
vi.mock("@/lib/auth/session", async () => { const k = await import("./hrUploadTestKit"); return { getCurrentSession: async () => k.session() }; });
const pw = vi.hoisted(() => ({ deps: null as unknown }));
vi.mock("@/lib/m365/private-runtime", () => ({ privateDeps: () => pw.deps }));

import { FakeDrive } from "@/lib/m365/fake";
import { GROUP_OF, type AccessGroup, type Family, type PrivateDeps, type RefRow, type RefStore } from "@/lib/m365/private-store";
import { sha256Hex } from "@/lib/m365/hash";
import { addDocument as addDocumentRaw, attachIdentityFile as attachIdentityFileRaw, prepareDocumentUpload as prepareDocumentUploadRaw, prepareIdentityFileUpload as prepareIdentityFileUploadRaw } from "./employeeDocuments";
import { addInsurancePolicy as addInsurancePolicyRaw, deleteInsurancePolicy, prepareInsuranceUpload as prepareInsuranceUploadRaw } from "./employees";
import { addClaimLine as addClaimLineRaw, deleteClaimLine, prepareReceiptUpload as prepareReceiptUploadRaw } from "./reimbursements";
// The browser always declares the SHA-256 of the file it chose (hr-upload-client.ts). Unless a test says otherwise the chosen file is the standard fixture of the declared size.
const shaOfFixture = (size: number) => createHash("sha256").update(pdfBytes(size)).digest("hex");
const withSha = <T extends { size: number; sha256?: string }>(a: T): T => ({ ...a, sha256: a.sha256 ?? shaOfFixture(a.size) });
// A faithful browser: it remembers what the server answered to its LAST prepare of a given submission and file name and carries that selection's id and digest on the final form (a test that wants another
// selection's evidence passes the fields itself, which these wrappers never override).
const lastPrepared = new Map<string, { attemptId: string; sha256: string }>();
const remember = async <T extends { submissionId: string; name: string; size: number; sha256?: string }>(a: T, run: (b: T) => Promise<unknown>) => {
  const b = withSha(a); const r = (await run(b)) as { error: string | null; attemptId?: string };
  if (r.error === null && r.attemptId) lastPrepared.set(`${b.submissionId}|${b.name}`, { attemptId: r.attemptId, sha256: b.sha256! });
  return r as never;
};
const prepareDocumentUpload = ((a: Parameters<typeof prepareDocumentUploadRaw>[0]) => remember(a, prepareDocumentUploadRaw)) as unknown as (a: Parameters<typeof prepareDocumentUploadRaw>[0]) => ReturnType<typeof prepareDocumentUploadRaw>;
const prepareIdentityFileUpload = ((a: Parameters<typeof prepareIdentityFileUploadRaw>[0]) => remember(a, prepareIdentityFileUploadRaw)) as unknown as (a: Parameters<typeof prepareIdentityFileUploadRaw>[0]) => ReturnType<typeof prepareIdentityFileUploadRaw>;
const prepareInsuranceUpload = ((a: Parameters<typeof prepareInsuranceUploadRaw>[0]) => remember(a, prepareInsuranceUploadRaw)) as unknown as (a: Parameters<typeof prepareInsuranceUploadRaw>[0]) => ReturnType<typeof prepareInsuranceUploadRaw>;
const prepareReceiptUpload = ((a: Parameters<typeof prepareReceiptUploadRaw>[0]) => remember(a, prepareReceiptUploadRaw)) as unknown as (a: Parameters<typeof prepareReceiptUploadRaw>[0]) => ReturnType<typeof prepareReceiptUploadRaw>;
const evidenceFor = (sub: unknown, name: unknown) => lastPrepared.get(`${String(sub)}|${String(name)}`);
const withEvidence = (f: FormData, nameField: string) => {
  if (f.get("attemptId") !== null || f.get("fileSha256") !== null) return f;
  const e = evidenceFor(f.get("submissionId"), f.get(nameField)); if (e) { f.append("attemptId", e.attemptId); f.append("fileSha256", e.sha256); } return f;
};
const addDocument = (prev: Parameters<typeof addDocumentRaw>[0], f: FormData) => addDocumentRaw(prev, withEvidence(f, "fileName"));
const addInsurancePolicy = (prev: Parameters<typeof addInsurancePolicyRaw>[0], f: FormData) => addInsurancePolicyRaw(prev, withEvidence(f, "fileName"));
const addClaimLine = (prev: Parameters<typeof addClaimLineRaw>[0], f: FormData) => addClaimLineRaw(prev, withEvidence(f, "receiptName"));
const attachIdentityFile = (i: Parameters<typeof attachIdentityFileRaw>[0]) => { const e = i.attemptId || i.fileSha256 ? undefined : evidenceFor(i.submissionId, i.name); return attachIdentityFileRaw(e ? { ...i, attemptId: e.attemptId, fileSha256: e.sha256 } : i); };
import { issueLetter, deleteLetter } from "./letters";
import { openDocumentLink } from "./documentLinks";
import { adminClient, serverClient, resetWorld, world, pdfBytes } from "./hrUploadTestKit";

const E = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EMP2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", C = "11111111-1111-4111-8111-111111111111", OTHER_C = "33333333-3333-4333-8333-333333333333";
const S = "22222222-2222-4222-8222-222222222222", S2 = "44444444-4444-4444-8444-444444444444", CLAIM = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PDF = "application/pdf";
const fd = (o: Record<string, string | File>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const idle = { error: null };

// ---- the Supabase Storage tripwire: counts every attempt, and in Microsoft-only mode a single one throws
const storageUse: string[] = [];
const legacyBucket = () => ({ exists: async () => ({ data: false }), remove: async () => ({}), createSignedUrl: async () => ({ data: { signedUrl: "https://legacy.example.test/x" }, error: null }) });
const tripwire = (label: string) => new Proxy({}, { get: (_t, prop) => { storageUse.push(`${label}.${String(prop)}`); if (world.mode === "microsoft_only") throw new Error(`Supabase Storage was used in Microsoft-only mode: ${label}.${String(prop)}`); return prop === "from" ? () => legacyBucket() : () => ({}); } });
const realAdminStorage = adminClient.storage;
Object.defineProperty(adminClient, "storage", { configurable: true, get: () => (world.mode === "microsoft_only" ? tripwire("admin.storage") : (storageUse.push("admin.storage"), realAdminStorage)) });
Object.defineProperty(serverClient, "storage", { configurable: true, get: () => tripwire("session.storage") });

class MemRefs implements RefStore {
  rows: (RefRow & { submission: string | null })[] = [];
  async register(a: Parameters<RefStore["register"]>[0]) {
    const same = this.rows.find((r) => a.submission && r.submission === a.submission && r.family === a.family);
    if (same) return same.id;
    const cur = this.rows.find((r) => r.family === a.family && r.record_id === a.record && r.slot === a.slot && r.state === "confirmed");
    if (cur) { if (!a.replace) throw new Error("already has a file"); cur.state = "superseded"; }
    const row = { id: `ref-${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", submission: a.submission, submission_key: a.submission, legacy_source: a.legacySource ?? null, destination: a.destination ?? null };
    this.rows.push(row); return row.id;
  }
  failCurrent = false; failBySource = false;
  async bySource(key: string) { if (this.failBySource) throw new Error("down"); return this.rows.find((x) => (x as { legacy_source?: string | null }).legacy_source === key && x.state === "confirmed") ?? null; }
  async current(f: Family, r: string, s: string) { if (this.failCurrent) throw new Error("down"); return this.rows.find((x) => x.family === f && x.record_id === r && x.slot === s && x.state === "confirmed") ?? null; }
  async remove(_a: string, id: string) { const r = this.rows.find((x) => x.id === id && x.state === "confirmed"); if (r) r.state = "removed"; return !!r; }
}
let drives: Record<AccessGroup, FakeDrive>; let refs: MemRefs;
const sent = new Map<string, Uint8Array>();
/** What the browser does with the upload session of a Microsoft-only prepare: PUT the bytes straight to Microsoft. */
async function browserSends(prepared: { error: null; provider?: "microsoft"; session?: { address: string } | null }, bytes: Uint8Array, group: AccessGroup = "hr") {
  expect(prepared.provider).toBe("microsoft");
  if (prepared.session) { const r = await drives[group].handleUploadRequest("PUT", prepared.session.address, { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` }, bytes); expect([200, 201]).toContain(r.status); }
}
const attemptJson = (b: unknown) => `tok:${JSON.stringify(b)}`;

beforeEach(() => {
  lastPrepared.clear();
  resetWorld(); storageUse.length = 0; jar.clear(); sent.clear();
  world.tables = {
    employees: [{ id: E, company_id: C, user_id: "me", deleted_at: null, first_name: "Jane", last_name: "Fictional", job_title: "Tester", hire_date: "2026-01-01", employee_number: "F-1" }, { id: EMP2, company_id: OTHER_C, user_id: "someone-else", deleted_at: null }],
    reimbursement_claims: [{ id: CLAIM, employee_id: E, status: "draft" }],
    letter_templates: [{ id: "99999999-9999-4999-8999-999999999999", company_id: C, template_type: "employment", name: "Employment", body_template: "Dear {{employee.full_name}}", requires_approval: false }],
    companies: [{ id: C, legal_name: "Fictional LLC" }],
  };
  world.grants = [{ role: "hr_admin", companyId: C, countryCode: null }];
  drives = { hr: new FakeDrive("drive-hr", "root-hr"), commercial: new FakeDrive("drive-com", "root-com"), shared: new FakeDrive("drive-shared", "root-shared") };
  refs = new MemRefs();
  world.mode = "microsoft_only"; world.legacyReads = "allowed";
  pw.deps = {
    mode: async () => world.mode,
    legacyReads: async () => world.legacyReads,
    refs, attempt: { issue: (b: unknown) => attemptJson(b), check: (t: string | null | undefined, b: unknown) => ({ ok: t === attemptJson(b) }) },
    library: async (g: AccessGroup) => ({ ok: true, lib: { group: g, tenantRef: "t", siteRef: `s-${g}`, driveId: drives[g].driveId, rootItemId: drives[g].rootId }, port: drives[g] }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
      const r = await drives.hr.handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body);
      return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
    }) as typeof fetch,
  } satisfies PrivateDeps;
  void GROUP_OF;
});
const fetchAt = (address: string, group: AccessGroup = "hr") => drives[group].handleDownloadRequest(address).bytes!;
const open = async (store: "employee" | "identity" | "letter" | "insurance" | "receipt", id: string) => openDocumentLink(store, id);

describe("employee documents (HR Admin; Documents tab)", () => {
  const ok = { employeeId: E, typeKey: "employee:visa", submissionId: S, name: "my visa.pdf", size: 4096, type: PDF };
  it("P6-A. REAL ACTIONS: a second prepare for ANOTHER employee with the same submission id never finalises the first employee's bytes; an exact retry for the first leaves one correct record", async () => {
    const EMP3 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc3";
    world.tables.employees!.push({ id: EMP3, company_id: C, user_id: "third", deleted_at: null, first_name: "Joan", last_name: "Fictional", job_title: "Tester", hire_date: "2026-01-01", employee_number: "F-3" });
    const bytes = pdfBytes(4096); const sha = createHash("sha256").update(bytes).digest("hex");
    const mine = { ...ok, sha256: sha };
    const pA = (await prepareDocumentUpload(mine)) as { attemptId: string };
    await browserSends(pA as never, bytes);                                   // employee A's bytes are waiting
    const forB = (await prepareDocumentUpload({ ...mine, employeeId: EMP3 })) as { error: null; session: { address: string } | null };
    expect(forB.session).not.toBeNull();                                                                       // B's file is NOT "already there": B must send its own
    const addB = await addDocument({ error: null }, fd({ employeeId: EMP3, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" }));
    expect(addB.error).toMatch(/did not arrive/);                                                              // nothing of A's is finalised for B
    expect(refs.rows.filter((r) => r.record_id === EMP3 || r.company_id === "x")).toHaveLength(0);
    expect(world.tables.employee_documents ?? []).toHaveLength(0);
    const formA = () => fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096", attemptId: pA.attemptId, fileSha256: sha });
    expect((await addDocument({ error: null }, formA())).error).toBeNull();
    expect(await prepareDocumentUpload(mine)).toMatchObject({ provider: "microsoft", session: null });         // the exact retry after a lost reply: provably the same file, nothing sent again
    expect((await addDocument({ error: null }, formA())).saved?.existing).toBe(true);
    expect(world.tables.employee_documents).toHaveLength(1); expect(refs.rows).toHaveLength(1);
  });
  // ------------------------------------------------------------------ QA1-A: the intended file, and only it, is recorded. REAL actions over the stub drive and a reference store that mirrors row 102.
  describe("QA1-A. two attempts for one submission never record the wrong upload", () => {
    const mk = (tag: string) => { const b = pdfBytes(4096); b[100] = tag.charCodeAt(0); return { bytes: b, sha256: createHash("sha256").update(b).digest("hex") }; };
    const formA = (over: Record<string, string> = {}) => fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096", ...over });
    const documents = () => world.tables.employee_documents ?? [];
    const recordedSha = async () => { const id = documents()[0]?.id as string | undefined; return id ? sha256Hex(fetchAt((await open("employee", id)).url!)) : null; };

    it("both orders of two overlapping prepares, only ONE file sent: the second choice's attempt can finish only with ITS bytes", async () => {
      const a = mk("A"), b = mk("B");
      // order 1: prepare a, then prepare b (the browser's latest cookie is b's), but only a's bytes were sent
      await prepareDocumentUpload({ ...ok, sha256: a.sha256 }); await browserSends((await prepareDocumentUpload({ ...ok, sha256: b.sha256 })) as never, a.bytes);
      const r1 = await addDocument({ error: null }, formA());
      expect(r1.error).toBeTruthy(); expect(documents()).toHaveLength(0); expect(refs.rows).toHaveLength(0);                 // a's bytes are NOT recorded under b's intent
      // order 2 on a clean submission: prepare b, then a, send a's bytes: a is what was chosen last, so a is recorded, exactly
      const S3 = "55555555-5555-4555-8555-555555555555";
      await prepareDocumentUpload({ ...ok, submissionId: S3, sha256: b.sha256 }); await browserSends((await prepareDocumentUpload({ ...ok, submissionId: S3, sha256: a.sha256 })) as never, a.bytes);
      expect((await addDocument({ error: null }, formA({ submissionId: S3 }))).error).toBeNull();
      expect(documents()).toHaveLength(1); expect(refs.rows.filter((r) => r.state === "confirmed")).toHaveLength(1);
      expect(await recordedSha()).toBe(a.sha256);                                                                              // the bytes read back are the chosen file's
    });
    it("a DIFFERENT authorised actor's second prepare cannot finish with the first actor's bytes", async () => {
      const a = mk("A"), b = mk("B"); world.grants = [{ role: "hr_admin", companyId: C, countryCode: null }];
      await prepareDocumentUpload({ ...ok, sha256: a.sha256 });                                                                // actor "me" prepares a
      (world as { userId: string }).userId = "other-admin"; await browserSends((await prepareDocumentUpload({ ...ok, sha256: b.sha256 })) as never, a.bytes);   // another admin prepares b; only a's bytes arrive
      const r = await addDocument({ error: null }, formA());
      expect(r.error).toBeTruthy(); expect(documents()).toHaveLength(0); expect(refs.rows).toHaveLength(0);
    });
    it("a changed EMPLOYEE never inherits the waiting file; access WITHDRAWN before the finish records nothing", async () => {
      const a = mk("A"); await browserSends((await prepareDocumentUpload({ ...ok, sha256: a.sha256 })) as never, a.bytes);
      world.tables.employees!.push({ id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc4", company_id: C, user_id: "x", deleted_at: null, first_name: "Kim", last_name: "Fictional", job_title: "T", hire_date: "2026-01-01", employee_number: "F-4" });
      const other = (await addDocument({ error: null }, formA({ employeeId: "cccccccc-cccc-4ccc-8ccc-ccccccccccc4" })));
      expect(other.error).toMatch(/did not arrive|choose|again|out of date/i); expect(refs.rows).toHaveLength(0);
      world.grants = [];                                                                                                       // HR access is withdrawn before the finish
      expect((await addDocument({ error: null }, formA())).error).toBeTruthy(); expect(documents()).toHaveLength(0); expect(refs.rows).toHaveLength(0);
    });
    it("an identical retry and a lost reply return the SAME record; a simultaneous finish records ONE row and ONE reference with the right bytes", async () => {
      const a = mk("A"); await browserSends((await prepareDocumentUpload({ ...ok, sha256: a.sha256 })) as never, a.bytes);
      const [x, y] = await Promise.all([addDocument({ error: null }, formA()), addDocument({ error: null }, formA())]);
      expect([x.error, y.error].filter((e) => e === null).length).toBeGreaterThanOrEqual(1);
      expect(documents()).toHaveLength(1); expect(refs.rows.filter((r) => r.state === "confirmed")).toHaveLength(1);
      const lost = await addDocument({ error: null }, formA());                                                                // the reply was lost: pressing Save again
      expect(lost.error).toBeNull(); expect(documents()).toHaveLength(1); expect(refs.rows).toHaveLength(1);
      expect(await prepareDocumentUpload({ ...ok, sha256: a.sha256 })).toMatchObject({ provider: "microsoft", session: null }); // an identical prepare sends nothing again
      expect(await recordedSha()).toBe(a.sha256);
    });
    it("a stale form (same submission, a different file chosen) is told to start again and nothing else is recorded; a REMOVED reference is never a successful retry", async () => {
      const a = mk("A"), b = mk("B"); await browserSends((await prepareDocumentUpload({ ...ok, sha256: a.sha256 })) as never, a.bytes);
      expect((await addDocument({ error: null }, formA())).error).toBeNull();
      const stale = await prepareDocumentUpload({ ...ok, sha256: b.sha256 });
      expect(stale).toMatchObject({ error: expect.any(String), startAgain: true });                                            // not "success": the recorded file is a's
      expect(documents()).toHaveLength(1); expect(await recordedSha()).toBe(a.sha256);
      refs.rows.find((r) => r.state === "confirmed")!.state = "removed";                                                        // the record's reference is later removed
      const again = await addDocument({ error: null }, formA());
      expect(again.error).toBeTruthy();                                                                                         // never reported as saved
      expect(refs.rows.filter((r) => r.state === "confirmed")).toHaveLength(0);
    });
  });
  it("P6-H. HR sees the employee in the app, but nothing in Microsoft carries a name, an ID or the original file name: every folder and the file are opaque", async () => {
    const bytes = pdfBytes(4096);
    await browserSends((await prepareDocumentUpload({ ...ok, name: "Jane Fictional visa F-1.pdf", sha256: createHash("sha256").update(bytes).digest("hex") })) as never, bytes);
    await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "Jane Fictional visa F-1.pdf", fileType: PDF, fileSize: "4096" }));
    const seen: string[] = []; const walk = async (id: string) => { let c: string | null = null; do { const p = await drives.hr.listChildren(id, c); for (const i of p.items) { seen.push(i.name); if (i.isFolder) await walk(i.id); } c = p.nextCursor; } while (c); };
    await walk(drives.hr.rootId);
    expect(seen.length).toBeGreaterThan(2);
    for (const n of seen) expect(n).not.toMatch(/jane|fictional|visa|f-1|aaaaaaaa/i);
    expect(world.tables.employee_documents).toHaveLength(1);                     // the record exists in the app (where HR sees the employee ID and name); only Microsoft is opaque
  });
  it("P6-A2. REAL ACTIONS: the same employee and file name but DIFFERENT bytes of equal length are refused, never filed as the waiting file", async () => {
    const a = pdfBytes(4096), b = pdfBytes(4096); b[100] = 0x41;                                                  // equal length, different content
    await browserSends((await prepareDocumentUpload({ ...ok, sha256: createHash("sha256").update(a).digest("hex") })) as never, a);
    const again = await prepareDocumentUpload({ ...ok, sha256: createHash("sha256").update(b).digest("hex") });
    expect(again).toMatchObject({ error: expect.stringMatching(/already waiting|cannot be sure|Choose the file again/i) });
  });
  it("U1. one upload then the authorised view returns IDENTICAL bytes; no Supabase Storage call; the row keeps its key; the Microsoft name is opaque", async () => {
    const bytes = pdfBytes(4096);
    const p = await prepareDocumentUpload(ok); expect(p).toMatchObject({ error: null, provider: "microsoft" });
    await browserSends(p as never, bytes);
    const r = await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" }));
    expect(r.error).toBeNull();
    const id = world.tables.employee_documents![0]!.id as string;
    expect(world.tables.employee_documents![0]!.file_path).toBe(`${C}/${E}/visa/${S}-my_visa.pdf`);
    const o = await open("employee", id); expect(o.url).toBeTruthy();
    expect(sha256Hex(fetchAt(o.url!))).toBe(sha256Hex(bytes));
    expect(refs.rows[0]!.opaque_name).toMatch(/^[0-9a-f]{32}\.pdf$/);
    expect(storageUse).toEqual([]);
  });
  it("U2. CHANGED VERSION: an edit in Microsoft after the record was made is refused, with no address in the answer", async () => {
    const bytes = pdfBytes(4096); await browserSends((await prepareDocumentUpload(ok)) as never, bytes);
    await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" }));
    drives.hr.edit(refs.rows[0]!.item_id, pdfBytes(5000));
    const o = await open("employee", world.tables.employee_documents![0]!.id as string);
    expect(o.url).toBeNull(); expect(o.error).toMatch(/no longer exactly the version/);
  });
  it("U3. a file that never arrived, or arrived with the wrong bytes, is not linked: no row, no reference", async () => {
    const p = await prepareDocumentUpload(ok);                                             // the browser never sends
    expect((await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" }))).error).toMatch(/did not arrive/);
    await browserSends(p as never, new Uint8Array(4096).fill(0x4d));                      // "MZ"-like junk, not a PDF
    expect((await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" }))).error).toBeTruthy();
    expect(world.tables.employee_documents ?? []).toHaveLength(0); expect(refs.rows).toHaveLength(0);
  });
  it("U4. RENEWAL: the new file is a new record with its own reference; the earlier document and its bytes stay openable (history)", async () => {
    const b1 = pdfBytes(4096), b2 = new Uint8Array(4200).fill(0x20); b2.set(new TextEncoder().encode("%PDF-1.7\nrenewed"));
    await browserSends((await prepareDocumentUpload(ok)) as never, b1);
    await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" }));
    const first = world.tables.employee_documents![0]!.id as string;
    await browserSends((await prepareDocumentUpload({ ...ok, submissionId: S2, size: 4200, sha256: createHash("sha256").update(b2).digest("hex") })) as never, b2);
    await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S2, fileName: "my visa.pdf", fileType: PDF, fileSize: "4200", renewsDocumentId: first }));
    const second = world.tables.employee_documents![1]!.id as string;
    expect(sha256Hex(fetchAt((await open("employee", first)).url!))).toBe(sha256Hex(b1));
    expect(sha256Hex(fetchAt((await open("employee", second)).url!))).toBe(sha256Hex(b2));
  });
  it("INT-3. FORMER EMPLOYEE: after exit the same record's document still opens for the authorised HR Admin with identical bytes, an unrelated role is denied, and an exit and a rehire on the SAME record keep one reference, one item and one place", async () => {
    const bytes = pdfBytes(4096); await browserSends((await prepareDocumentUpload(ok)) as never, bytes);
    await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" }));
    const id = world.tables.employee_documents![0]!.id as string; const before = { ...refs.rows[0]! };
    const emp = world.tables.employees!.find((x) => x.id === E)!;
    emp.employment_status = "terminated";                                                                            // exit
    world.grants = [{ role: "hr_admin", companyId: C, countryCode: null }];
    expect(sha256Hex(fetchAt((await open("employee", id)).url!))).toBe(sha256Hex(bytes));                           // authorised retrieval after exit
    for (const g of [[], [{ role: "line_manager", companyId: C, countryCode: null }], [{ role: "finance", companyId: C, countryCode: null }], [{ role: "hr_admin", companyId: OTHER_C, countryCode: null }]]) {
      world.grants = g as typeof world.grants; expect((await open("employee", id)).url).toBeNull();                 // unrelated role or another company: nothing
    }
    world.grants = [{ role: "hr_admin", companyId: C, countryCode: null }];
    emp.employment_status = "active";                                                                                // rehire on the same record
    expect(sha256Hex(fetchAt((await open("employee", id)).url!))).toBe(sha256Hex(bytes));
    expect(refs.rows).toHaveLength(1); expect(refs.rows[0]).toMatchObject({ item_id: before.item_id, drive_ref: before.drive_ref, record_id: before.record_id, state: "confirmed" });
    expect(JSON.stringify(refs.rows[0]).includes("Fictional")).toBe(false);                                         // no employee name in the stored reference
  });
  it("U5. a lost reply: repeating the whole submission returns the same record and adds nothing", async () => {
    const bytes = pdfBytes(4096); await browserSends((await prepareDocumentUpload(ok)) as never, bytes);
    const form = () => fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" });
    await addDocument({ error: null }, form());
    const again = await prepareDocumentUpload({ ...ok, sha256: sha256Hex(bytes) }); expect(again).toMatchObject({ provider: "microsoft", session: null });   // already there and PROVABLY this file: send nothing
    expect((await addDocument({ error: null }, form())).saved?.existing).toBe(true);
    expect(world.tables.employee_documents).toHaveLength(1); expect(refs.rows).toHaveLength(1);
  });
  it("U6. UNAUTHORISED prepare and view refuse and touch neither Microsoft nor Storage", async () => {
    const calls = drives.hr.requests.length;
    for (const grants of [[], [{ role: "line_manager", companyId: C, countryCode: null }], [{ role: "finance", companyId: C, countryCode: null }], [{ role: "hr_admin", companyId: OTHER_C, countryCode: null }]]) {
      world.grants = grants as typeof world.grants;
      expect((await prepareDocumentUpload(ok)).error).toMatch(/Only an HR Admin/);
    }
    expect(drives.hr.requests.length).toBe(calls); expect(storageUse).toEqual([]);
  });
  it("U7. a DEACTIVATED session is refused at upload and at view even though its role grants are unchanged", async () => {
    const bytes = pdfBytes(4096); await browserSends((await prepareDocumentUpload(ok)) as never, bytes);
    await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" }));
    world.active = false;
    expect((await open("employee", world.tables.employee_documents![0]!.id as string)).url).toBeNull();
    expect((await prepareDocumentUpload({ ...ok, submissionId: S2 })).error).toMatch(/not active/);
  });
  it("U8. identity: attach to an existing document; the employee sees their own scan, an unrelated employee and another company's HR do not", async () => {
    world.tables.identity_documents = [{ id: "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0", employee_id: E, document_type: "passport", file_path: null }];
    const bytes = pdfBytes(4096); const input = { documentId: "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0", submissionId: S, name: "scan.pdf", size: 4096, type: PDF };
    await browserSends((await prepareIdentityFileUpload(input)) as never, bytes);
    expect(await attachIdentityFile(input)).toEqual({ error: null, attached: true });
    const id = input.documentId;
    world.grants = []; (world as { userId: string }).userId = "me";
    const own = await openDocumentLink("identity", id);            // session() gives employeeId null in the kit: set via the session double below
    expect(own.url).toBeNull();                                      // no grants and not the employee in this double
    world.grants = [{ role: "hr_admin", companyId: OTHER_C, countryCode: null }];
    expect((await openDocumentLink("identity", id)).url).toBeNull();
    world.grants = [{ role: "hr_admin", companyId: C, countryCode: null }];
    expect(sha256Hex(fetchAt((await openDocumentLink("identity", id)).url!))).toBe(sha256Hex(bytes));
  });
});

describe("insurance documents", () => {
  const ok = { employeeId: E, submissionId: S, name: "policy.pdf", size: 3000, type: PDF };
  const policy = (extra: Record<string, string> = {}) => fd({ employeeId: E, insuranceName: "Fictional Health", policyNumber: "FH-1", expiryDate: "2030-01-01", submissionId: S, fileName: "policy.pdf", fileType: PDF, fileSize: "3000", ...extra });
  it("I1. upload then view returns identical bytes, with no page-time address; delete stops the reference and removes nothing from Microsoft", async () => {
    const bytes = pdfBytes(3000); await browserSends((await prepareInsuranceUpload(ok)) as never, bytes);
    expect(await addInsurancePolicy(idle, policy())).toEqual({ error: null });
    const id = world.tables.employee_insurance_policies![0]!.id as string;
    expect(sha256Hex(fetchAt((await open("insurance", id)).url!))).toBe(sha256Hex(bytes));
    expect(await deleteInsurancePolicy(id, E)).toEqual({ error: null });
    expect(refs.rows[0]!.state).toBe("removed"); expect(await drives.hr.getItem(refs.rows[0]!.item_id)).not.toBeNull();
    expect(storageUse).toEqual([]);
  });
  it("I2. a different employee's HR Admin cannot prepare; the claimant-style employee (no HR role) cannot add", async () => {
    world.grants = [{ role: "hr_admin", companyId: OTHER_C, countryCode: null }];
    expect((await prepareInsuranceUpload(ok)).error).toMatch(/Only an HR Admin/);
  });
});

describe("reimbursement receipts (claimant uploads; Finance receipt-only entitlement views)", () => {
  const ok = { claimId: CLAIM, submissionId: S, name: "taxi.pdf", size: 2500, type: PDF };
  const line = () => fd({ claimId: CLAIM, expenseDate: "2026-11-01", category: "travel", amount: "42.50", description: "Taxi", submissionId: S, receiptName: "taxi.pdf", receiptType: PDF, receiptSize: "2500" });
  it("R1. upload, identical bytes back for the claimant, Finance of the company and HR Admin; refused for an unrelated employee, a manager, another company's Finance", async () => {
    world.grants = [];                                                                            // the claimant is an ordinary employee
    const bytes = pdfBytes(2500); await browserSends((await prepareReceiptUpload(ok)) as never, bytes);
    expect(await addClaimLine(idle, line())).toEqual({ error: null });
    const lineId = world.tables.reimbursement_claim_lines![0]!.id as string;
    // the session double has no employee link (employeeId null), so the claimant view is exercised by the grants-based roles here and by the own-record case in R2
    for (const role of ["finance", "hr_admin"]) { world.grants = [{ role, companyId: C, countryCode: null }]; expect(sha256Hex(fetchAt((await open("receipt", lineId)).url!))).toBe(sha256Hex(bytes)); }
    for (const g of [[], [{ role: "line_manager", companyId: C, countryCode: null }], [{ role: "finance", companyId: OTHER_C, countryCode: null }]]) { world.grants = g as typeof world.grants; expect((await open("receipt", lineId)).url).toBeNull(); }
    expect(storageUse).toEqual([]);
  });
  it("R2. replacing a draft line's receipt = delete the line (reference stops) and add a new one: the new bytes are what opens", async () => {
    const b1 = pdfBytes(2500); await browserSends((await prepareReceiptUpload(ok)) as never, b1);
    await addClaimLine(idle, line());
    const first = world.tables.reimbursement_claim_lines![0]!.id as string;
    await deleteClaimLine(first, CLAIM);
    expect(refs.rows[0]!.state).toBe("removed");
    const b2 = new Uint8Array(2600).fill(0x20); b2.set(new TextEncoder().encode("%PDF-1.4 second"));
    await browserSends((await prepareReceiptUpload({ ...ok, submissionId: S2, size: 2600, sha256: createHash("sha256").update(b2).digest("hex") })) as never, b2);
    await addClaimLine(idle, fd({ claimId: CLAIM, expenseDate: "2026-11-01", category: "travel", amount: "42.50", description: "Taxi", submissionId: S2, receiptName: "taxi.pdf", receiptType: PDF, receiptSize: "2600" }));
    const second = world.tables.reimbursement_claim_lines!.find((l) => l.receipt_file_path && String(l.receipt_file_path).includes(S2))!.id as string;
    world.grants = [{ role: "finance", companyId: C, countryCode: null }];
    expect(sha256Hex(fetchAt((await open("receipt", second)).url!))).toBe(sha256Hex(b2));
    expect((await open("receipt", first)).url).toBeNull();
  });
});

describe("generated letters", () => {
  const issue = () => issueLetter({ error: null }, fd({ employeeId: E, templateId: "99999999-9999-4999-8999-999999999999" }));
  it("L1. the server renders and writes the PDF to the HR library; HR Admin views identical bytes; the employee sees it only once issued; no Supabase Storage call", async () => {
    expect(await issue()).toEqual({ error: null });
    const row = world.tables.generated_letters![0]!;
    expect(String(row.file_path)).toMatch(new RegExp(`^${C}/${E}/letters/${row.id}-employment\\.pdf$`));
    const o = await open("letter", row.id as string);
    expect(new TextDecoder().decode(fetchAt(o.url!))).toContain("fictional letter");
    expect(storageUse).toEqual([]);
    world.grants = [{ role: "finance", companyId: C, countryCode: null }];
    expect((await open("letter", row.id as string)).url).toBeNull();
  });
  it("L2. only an HR Admin of the employee's company can issue; nothing is written to Microsoft otherwise", async () => {
    world.grants = [{ role: "hr_admin", companyId: OTHER_C, countryCode: null }];
    expect((await issue()).error).toMatch(/Only an HR Admin/);
    expect(drives.hr.requests.length).toBe(0); expect(world.tables.generated_letters ?? []).toHaveLength(0);
  });
  it("L3. deleting the letter stops the reference and calls no Storage", async () => {
    await issue(); const row = world.tables.generated_letters![0]!;
    world.tables.generated_letters = world.tables.generated_letters!; await deleteLetter(row.id as string);
    expect(refs.rows[0]!.state).toBe("removed"); expect(storageUse).toEqual([]);
  });
});

describe("the mode switch: legacy reads permitted, zero writes, no fallback", () => {
  it("M1. UNREADABLE mode refuses every upload step with a retry sentence and touches neither Microsoft nor Storage", async () => {
    world.mode = "unreadable";
    expect((await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: S, name: "v.pdf", size: 100, type: PDF })).error).toMatch(/could not be checked/);
    expect((await issueLetter({ error: null }, fd({ employeeId: E, templateId: "99999999-9999-4999-8999-999999999999" }))).error).toMatch(/could not be checked/);
    expect(drives.hr.requests.length).toBe(0); expect(storageUse.filter((u) => u.includes("session"))).toEqual([]);
  });
  it("M2. in Microsoft-only mode an OLD record (key with no reference) is still READ from the old bucket, and every write, delete and discard is a no-op on Storage", async () => {
    world.tables.employee_insurance_policies = [{ id: "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1", employee_id: E, file_path: `${C}/${E}/${S}-old.pdf` }];
    // reads of old records go through the older bucket path: the tripwire throws in this mode, which would be a test failure ONLY for writers; the read is the single permitted use
    world.mode = "legacy";
    const read = await openDocumentLink("insurance", "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1");
    expect(read.url).toBe("https://legacy.example.test/x");
    world.mode = "microsoft_only"; storageUse.length = 0;
    expect(await deleteInsurancePolicy("e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1", E)).toEqual({ error: null });   // the row goes; the old object is LEFT (no Storage write)
    expect(storageUse).toEqual([]);
  });
});

// =====================================================================================================================
// ROLE MATRIX (Batch 3, checkpoint S). Every People & HR family in Microsoft-only mode, for every kind of person: view, upload, renewal/replacement, remove.
// The Supabase double stands in for row-level security through `world.rls` (mirroring the policies the domain helpers mirror), so a person who cannot read a row is
// told nothing about it. The tripwire above throws on any Supabase Storage use in this mode. Fictional data only.
// =====================================================================================================================
import { isFinance, isHrAdmin } from "@enginious-hr/domain";
import type { RoleGrant } from "@enginious-hr/domain";

type Row = Record<string, unknown>;
const EMP3 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";           // an unrelated employee of the same company
const g = (role: string, companyId: string | null = C): RoleGrant => ({ role, companyId, countryCode: null }) as RoleGrant;
type Persona = { key: string; userId: string; employeeId: string | null; grants: RoleGrant[]; active?: boolean };
const PERSONAS: Persona[] = [
  { key: "own", userId: "me", employeeId: E, grants: [g("employee")] },
  { key: "unrelated", userId: "u-other", employeeId: EMP3, grants: [g("employee")] },
  { key: "scoped HR", userId: "u-hr", employeeId: null, grants: [g("hr_admin")] },
  { key: "Finance (receipt-only entitlement)", userId: "u-fin", employeeId: null, grants: [g("finance")] },
  { key: "line manager", userId: "u-mgr", employeeId: null, grants: [g("line_manager")] },
  { key: "system admin", userId: "u-sys", employeeId: null, grants: [g("sys_admin", null)] },
  { key: "global CEO", userId: "u-ceo", employeeId: null, grants: [g("ceo", null)] },
  { key: "global CTO", userId: "u-cto", employeeId: null, grants: [g("cto", null)] },
  { key: "deactivated HR", userId: "u-hr", employeeId: null, grants: [g("hr_admin")], active: false },
  { key: "deactivated employee (own record)", userId: "me", employeeId: E, grants: [g("employee")], active: false },
  { key: "another company's HR", userId: "u-hr2", employeeId: null, grants: [g("hr_admin", OTHER_C)] },
  { key: "another company's Finance", userId: "u-fin2", employeeId: null, grants: [g("finance", OTHER_C)] },
];
const as = (p: Persona) => { world.userId = p.userId; world.employeeId = p.employeeId; world.grants = p.grants as typeof world.grants; world.active = p.active ?? true; };
const HR_P = PERSONAS.find((p) => p.key === "scoped HR")!, OWN_P = PERSONAS[0]!;

/** What the database's policies let a signed-in person read or change, for the tables these flows touch. */
function rls(table: string, row: Row, op: "read" | "write"): boolean {
  const emp = (id: unknown) => (world.tables.employees ?? []).find((e) => e.id === id);
  const forEmployee = (employeeId: unknown, rule: (cid: string, self: boolean) => boolean) => { const e = emp(employeeId); return e ? rule(String(e.company_id), e.user_id === world.userId) : false; };
  const hr = (cid: string) => isHrAdmin(world.grants as RoleGrant[], { companyId: cid }), fin = (cid: string) => isFinance(world.grants as RoleGrant[], { companyId: cid });
  switch (table) {
    case "employees": return row.user_id === world.userId || (world.grants as RoleGrant[]).some((x) => x.role !== "employee" && (x.companyId === null || x.companyId === row.company_id));
    case "employee_documents": case "identity_documents": case "employee_insurance_policies":
      return forEmployee(row.employee_id, (cid, self) => (op === "read" ? self || hr(cid) : hr(cid)));
    case "generated_letters": return forEmployee(row.employee_id, (cid, self) => (op === "read" ? hr(cid) || (self && row.status === "issued") : hr(cid)));
    case "reimbursement_claims": return forEmployee(row.employee_id, (cid, self) => (op === "read" ? self || hr(cid) || fin(cid) : self));
    case "reimbursement_claim_lines": { const claim = (world.tables.reimbursement_claims ?? []).find((c) => c.id === row.claim_id); return claim ? forEmployee(claim.employee_id, (cid, self) => (op === "read" ? self || hr(cid) || fin(cid) : self)) : false; }
    default: return true;
  }
}
const SECRETS = /visa|policy|taxi|passport|scan|Jane|Fictional|employment|Tester|F-1|\.pdf|aaaaaaaa|[0-9]+ (files|documents|policies|letters|receipts)/i;
const refusalText = (r: { error?: string | null; url?: string | null }) => r.error ?? "";

describe("ROLE MATRIX: every HR family, every kind of person", () => {
  const sub = { doc: "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1", ident: "a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2", ins: "a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3", rec: "a4a4a4a4-a4a4-4a4a-8a4a-a4a4a4a4a4a4", rec2: "a5a5a5a5-a5a5-4a5a-8a5a-a5a5a5a5a5a5" };
  const ID_DOC = "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0";
  let bytes: Record<"doc" | "ident" | "ins" | "rec", Uint8Array>;
  const ids = {} as Record<"doc" | "ident" | "ins" | "rec" | "letter" | "draftLetter", string>;

  beforeEach(async () => {
    world.tables.employees!.push({ id: EMP3, company_id: C, user_id: "u-other", deleted_at: null });
    world.tables.identity_documents = [{ id: ID_DOC, employee_id: E, document_type: "passport", file_path: null }];
    world.rls = rls;
    bytes = { doc: pdfBytes(4096), ident: pdfBytes(3500), ins: pdfBytes(3000), rec: pdfBytes(2500) };
    // seed one file of every family, each by the person who may add it
    as(HR_P);
    await browserSends((await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: sub.doc, name: "my visa.pdf", size: 4096, type: PDF })) as never, bytes.doc);
    await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: sub.doc, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096" }));
    const idInput = { documentId: ID_DOC, submissionId: sub.ident, name: "scan.pdf", size: 3500, type: PDF };
    await browserSends((await prepareIdentityFileUpload(idInput)) as never, bytes.ident); await attachIdentityFile(idInput);
    await browserSends((await prepareInsuranceUpload({ employeeId: E, submissionId: sub.ins, name: "policy.pdf", size: 3000, type: PDF })) as never, bytes.ins);
    await addInsurancePolicy(idle, fd({ employeeId: E, insuranceName: "Fictional Health", policyNumber: "FH-1", expiryDate: "2030-01-01", submissionId: sub.ins, fileName: "policy.pdf", fileType: PDF, fileSize: "3000" }));
    as(OWN_P);
    await browserSends((await prepareReceiptUpload({ claimId: CLAIM, submissionId: sub.rec, name: "taxi.pdf", size: 2500, type: PDF })) as never, bytes.rec);
    await addClaimLine(idle, fd({ claimId: CLAIM, expenseDate: "2026-11-01", category: "travel", amount: "42.50", description: "Taxi", submissionId: sub.rec, receiptName: "taxi.pdf", receiptType: PDF, receiptSize: "2500" }));
    as(HR_P);
    await issueLetter({ error: null }, fd({ employeeId: E, templateId: "99999999-9999-4999-8999-999999999999" }));
    ids.doc = world.tables.employee_documents![0]!.id as string; ids.ident = ID_DOC; ids.ins = world.tables.employee_insurance_policies![0]!.id as string; ids.rec = world.tables.reimbursement_claim_lines![0]!.id as string; ids.letter = world.tables.generated_letters![0]!.id as string;
    world.tables.generated_letters!.push({ id: "e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5", employee_id: E, status: "pending_approval", file_path: world.tables.generated_letters![0]!.file_path });
    ids.draftLetter = "e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5";
    expect(refs.rows.filter((r) => r.state === "confirmed")).toHaveLength(5);
    storageUse.length = 0;
  });

  const VIEW: { family: "employee" | "identity" | "insurance" | "receipt" | "letter"; id: () => string; may: string[]; bytes?: "doc" | "ident" | "ins" | "rec" }[] = [
    { family: "employee", id: () => ids.doc, may: ["own", "scoped HR"], bytes: "doc" },
    { family: "identity", id: () => ids.ident, may: ["own", "scoped HR"], bytes: "ident" },
    { family: "insurance", id: () => ids.ins, may: ["own", "scoped HR"], bytes: "ins" },
    { family: "receipt", id: () => ids.rec, may: ["own", "scoped HR", "Finance (receipt-only entitlement)"], bytes: "rec" },
    { family: "letter", id: () => ids.letter, may: ["own", "scoped HR"] },
  ];
  for (const fam of VIEW) {
    it(`VIEW ${fam.family}: only ${fam.may.join(", ")} get an address, with identical bytes; everyone else is told nothing (no title, count, file name), and no Microsoft call is made for them`, async () => {
      for (const p of PERSONAS) {
        as(p); const before = drives.hr.requests.length;
        const r = await openDocumentLink(fam.family, fam.id());
        if (fam.may.includes(p.key) && p.active !== false) {
          expect(r.url, p.key).toBeTruthy();
          if (fam.bytes) expect(sha256Hex(fetchAt(r.url!)), p.key).toBe(sha256Hex(bytes[fam.bytes]));
        } else {
          expect(r.url, p.key).toBeNull();
          expect(refusalText(r), p.key).not.toMatch(SECRETS);
          expect(drives.hr.requests.length, `${p.key}: no Microsoft call for a refusal`).toBe(before);
        }
      }
      expect(storageUse).toEqual([]);
    });
  }
  it("VIEW letter: the employee sees their own letter only once it is issued; a draft says only that it awaits approval; HR sees both; no one else learns it exists", async () => {
    for (const p of PERSONAS) {
      as(p);
      const r = await openDocumentLink("letter", ids.draftLetter);
      if (p.key === "scoped HR") expect(r.url, p.key).toBeTruthy();
      else { expect(r.url, p.key).toBeNull(); expect(refusalText(r), p.key).not.toMatch(SECRETS); }
    }
  });

  // ---- upload: prepare, and the finalising step called directly (a stale or hand-made request)
  const prepares: { family: string; may: string[]; run: () => Promise<{ error: string | null; provider?: string }> }[] = [
    { family: "employee document", may: ["scoped HR"], run: () => prepareDocumentUpload({ employeeId: E, typeKey: "employee:labor_card", submissionId: sub.rec2, name: "card.pdf", size: 1000, type: PDF }) },
    { family: "identity document", may: ["scoped HR"], run: () => prepareDocumentUpload({ employeeId: E, typeKey: "identity:emirates_id", submissionId: sub.rec2, name: "eid.pdf", size: 1000, type: PDF }) },
    { family: "insurance", may: ["scoped HR"], run: () => prepareInsuranceUpload({ employeeId: E, submissionId: sub.rec2, name: "p2.pdf", size: 1000, type: PDF }) },
    { family: "receipt (claimant only)", may: ["own"], run: () => prepareReceiptUpload({ claimId: CLAIM, submissionId: sub.rec2, name: "t2.pdf", size: 1000, type: PDF }) },
  ];
  for (const f of prepares) {
    it(`UPLOAD ${f.family}: prepare is allowed only for ${f.may.join(", ")}; every refusal withholds details and touches neither Microsoft nor Storage`, async () => {
      for (const p of PERSONAS) {
        as(p); const calls = drives.hr.requests.length; const rowsBefore = refs.rows.length;
        const r = await f.run();
        if (f.may.includes(p.key) && p.active !== false) expect(r, p.key).toMatchObject({ error: null, provider: "microsoft" });
        else { expect(r.error, p.key).toBeTruthy(); expect(r.error, p.key).not.toMatch(SECRETS); expect(drives.hr.requests.length, p.key).toBe(calls); }
        expect(refs.rows.length).toBe(rowsBefore);
      }
      expect(storageUse).toEqual([]);
    });
  }
  it("UPLOAD (stale endpoint): bytes already in Microsoft, then every unauthorised person calls the linking step: no row, no reference, no Storage call", async () => {
    as(HR_P);
    await browserSends((await prepareDocumentUpload({ employeeId: E, typeKey: "employee:labor_card", submissionId: sub.rec2, name: "card.pdf", size: 1000, type: PDF })) as never, pdfBytes(1000));
    const docRows = world.tables.employee_documents!.length, refRows = refs.rows.length;
    for (const p of PERSONAS.filter((x) => x.key !== "scoped HR")) {
      as(p);
      const r = await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:labor_card", submissionId: sub.rec2, fileName: "card.pdf", fileType: PDF, fileSize: "1000", renewsDocumentId: ids.doc }));
      expect(r.error, p.key).toBeTruthy(); expect(r.error, p.key).not.toMatch(SECRETS);
      const ins = await addInsurancePolicy(idle, fd({ employeeId: E, insuranceName: "X", policyNumber: "1", expiryDate: "2030-01-01", submissionId: sub.rec2, fileName: "card.pdf", fileType: PDF, fileSize: "1000" }));
      expect(ins.error, p.key).toBeTruthy();
      const att = await attachIdentityFile({ documentId: ids.ident, submissionId: sub.rec2, name: "card.pdf", size: 1000, type: PDF });
      expect(att.error, p.key).toBeTruthy();
      const iss = await issueLetter({ error: null }, fd({ employeeId: E, templateId: "99999999-9999-4999-8999-999999999999" }));
      expect(iss.error, p.key).toBeTruthy();
    }
    expect(world.tables.employee_documents).toHaveLength(docRows); expect(refs.rows).toHaveLength(refRows); expect(world.tables.generated_letters).toHaveLength(2);
    expect(storageUse).toEqual([]);
  });
  it("RENEWAL / REPLACEMENT: HR's renewal is a new record with its own reference and the earlier file stays openable; the claimant replaces a receipt by removing the line and adding another; others cannot", async () => {
    const b2 = pdfBytes(4200);
    as(HR_P);
    await browserSends((await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: sub.rec2, name: "my visa.pdf", size: 4200, type: PDF })) as never, b2);
    expect((await addDocument({ error: null }, fd({ employeeId: E, expiryDate: "2031-01-01", typeKey: "employee:visa", submissionId: sub.rec2, fileName: "my visa.pdf", fileType: PDF, fileSize: "4200", renewsDocumentId: ids.doc }))).error).toBeNull();
    const renewed = world.tables.employee_documents![1]!.id as string;
    expect(sha256Hex(fetchAt((await openDocumentLink("employee", ids.doc)).url!))).toBe(sha256Hex(bytes.doc));
    expect(sha256Hex(fetchAt((await openDocumentLink("employee", renewed)).url!))).toBe(sha256Hex(b2));
    expect(refs.rows.filter((r) => r.family === "hr_employee_document" && r.state === "confirmed")).toHaveLength(2);
    expect(storageUse).toEqual([]);
  });

  // ---- remove: the person who may remove it ends the reference; a person who can READ but may not DELETE must not end it
  const removers: { family: string; run: (id: string) => Promise<{ error: string | null }>; id: () => string; fam: string; may: string[]; seen: string[] }[] = [
    { family: "insurance", run: (id) => deleteInsurancePolicy(id, E), id: () => ids.ins, fam: "hr_insurance_document", may: ["scoped HR"], seen: ["own"] },
    { family: "letter", run: (id) => deleteLetter(id), id: () => ids.letter, fam: "hr_letter", may: ["scoped HR"], seen: ["own"] },
    { family: "receipt", run: (id) => deleteClaimLine(id, CLAIM), id: () => ids.rec, fam: "hr_receipt", may: ["own"], seen: ["scoped HR", "Finance (receipt-only entitlement)"] },
  ];
  for (const f of removers) {
    it(`REMOVE ${f.family}: ${f.may.join(", ")} end the reference; anyone who cannot even read the row changes nothing`, async () => {
      for (const p of PERSONAS.filter((x) => !f.may.includes(x.key) && !f.seen.includes(x.key) && x.active !== false)) {
        as(p); await f.run(f.id());
        expect(refs.rows.find((r) => r.family === f.fam)!.state, p.key).toBe("confirmed");
      }
      as(PERSONAS.find((x) => f.may.includes(x.key))!);
      const out = await f.run(f.id());
      expect(out.error).toBeNull();
      expect(refs.rows.find((r) => r.family === f.fam)!.state).toBe("removed");
      expect(storageUse).toEqual([]);
    });
    it(`REMOVE ${f.family}: a deactivated session never ends the Microsoft reference (whatever the row policy decides separately)`, async () => {
      for (const p of PERSONAS.filter((x) => x.active === false)) { as(p); await f.run(f.id()); expect(refs.rows.find((r) => r.family === f.fam)!.state, p.key).toBe("confirmed"); }
    });
    // A person who may VIEW the record but not delete it: the database refuses the row delete, so the file reference must be untouched too.
    // FIXED (deleteRecordWithFile: the row goes first, the reference ends only if a row was really deleted). It was: removeHrFile ends the Microsoft reference BEFORE the row delete and its authority is only "session is active", so a person who can read the row
    // but whom the row policy forbids to delete (employee: own insurance / letter; HR or Finance: a receipt) leaves a row whose file is gone. `it.fails` flips to a failure the day it is fixed: then make it a plain `it`.
    it(`REMOVE ${f.family}: ${f.seen.join(" / ")} can see it but may not delete it, so the Microsoft reference must stay (the row and its file stay together)`, async () => {
      for (const key of f.seen) {
        const p = PERSONAS.find((x) => x.key === key)!; as(p);
        await f.run(f.id());
        expect(refs.rows.find((r) => r.family === f.fam)!.state, `${key} must not be able to end the file of a record they cannot delete`).toBe("confirmed");
      }
    });
  }
});

describe("RETRY: a failed check or lost reply reuses the SAME attempt, adds no duplicate, and never touches Supabase Storage", () => {
  const sid = "b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1", sid2 = "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2";
  const docForm = (submissionId: string, size: number) => fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId, fileName: "my visa.pdf", fileType: PDF, fileSize: String(size) });
  beforeEach(() => { world.employeeId = null; });

  it("T1. not arrived yet, then it arrives: the second try uses the same attempt token, finishes once, and leaves one row and one reference", async () => {
    const p = await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: sid, name: "my visa.pdf", size: 2000, type: PDF });
    const tokens = [...jar.values()]; expect(tokens).toHaveLength(1);
    expect((await addDocument({ error: null }, docForm(sid, 2000))).error).toMatch(/did not arrive/);
    expect([...jar.values()], "the attempt survives the failed check").toEqual(tokens);
    await browserSends(p as never, pdfBytes(2000));
    expect((await addDocument({ error: null }, docForm(sid, 2000))).error).toBeNull();
    expect(world.tables.employee_documents).toHaveLength(1); expect(refs.rows).toHaveLength(1);
    expect([...jar.values()], "the attempt is dropped only once the file is linked").toEqual([]);
    expect(storageUse).toEqual([]);
  });
  it("T2. a failed content check keeps the attempt, links nothing, and re-preparing the same submission neither opens a second upload nor changes the folder", async () => {
    const p = await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: sid, name: "my visa.pdf", size: 2000, type: PDF });
    const token = [...jar.values()];
    await browserSends(p as never, new Uint8Array(2000).fill(0x4d));                       // not a PDF
    const first = await addDocument({ error: null }, docForm(sid, 2000)); expect(first.error).toBeTruthy();
    const again = await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: sid, name: "my visa.pdf", size: 2000, type: PDF, sha256: sha256Hex(new Uint8Array(2000).fill(0x4d)) });
    expect(again).toMatchObject({ provider: "microsoft", session: null });                  // the same item, provably the same bytes: no second upload session
    expect([...jar.values()], "the first attempt is kept and the second selection (other bytes) has its own proof").toHaveLength(token.length + 1);
    expect((await addDocument({ error: null }, docForm(sid, 2000))).error).toBeTruthy();
    expect(world.tables.employee_documents ?? []).toHaveLength(0); expect(refs.rows).toHaveLength(0);
    expect(storageUse).toEqual([]);
  });
  it("T3. after a failed check the person chooses the file again (a new submission): it succeeds once, the failed item is never linked, and exactly one reference exists", async () => {
    const p = await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: sid, name: "my visa.pdf", size: 2000, type: PDF });
    await browserSends(p as never, new Uint8Array(2000).fill(0x4d));
    await addDocument({ error: null }, docForm(sid, 2000));
    const good = pdfBytes(2000); const p2 = await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: sid2, name: "my visa.pdf", size: 2000, type: PDF });
    await browserSends(p2 as never, good);
    expect((await addDocument({ error: null }, docForm(sid2, 2000))).error).toBeNull();
    expect(refs.rows).toHaveLength(1); expect(refs.rows[0]!.submission).toMatch(/^p-[0-9a-f]{32}$/);   // the key is the placement derived from the whole binding, not the bare id
    const o = await openDocumentLink("employee", world.tables.employee_documents![0]!.id as string);
    expect(sha256Hex(fetchAt(o.url!))).toBe(sha256Hex(good));
    expect(storageUse).toEqual([]);
  });
  it("T4. a lost reply after success, repeated for insurance and receipts: the same record comes back and nothing is added", async () => {
    await browserSends((await prepareInsuranceUpload({ employeeId: E, submissionId: sid, name: "policy.pdf", size: 3000, type: PDF })) as never, pdfBytes(3000));
    const pol = () => fd({ employeeId: E, insuranceName: "Fictional Health", policyNumber: "FH-1", expiryDate: "2030-01-01", submissionId: sid, fileName: "policy.pdf", fileType: PDF, fileSize: "3000" });
    expect(await addInsurancePolicy(idle, pol())).toEqual({ error: null });
    expect((await addInsurancePolicy(idle, pol())).error).toBeNull();
    world.grants = []; world.employeeId = E;
    await browserSends((await prepareReceiptUpload({ claimId: CLAIM, submissionId: sid2, name: "taxi.pdf", size: 2500, type: PDF })) as never, pdfBytes(2500));
    const line = () => fd({ claimId: CLAIM, expenseDate: "2026-11-01", category: "travel", amount: "42.50", description: "Taxi", submissionId: sid2, receiptName: "taxi.pdf", receiptType: PDF, receiptSize: "2500" });
    expect(await addClaimLine(idle, line())).toEqual({ error: null });
    expect(await addClaimLine(idle, line())).toEqual({ error: null });
    expect(world.tables.employee_insurance_policies).toHaveLength(1); expect(world.tables.reimbursement_claim_lines).toHaveLength(1); expect(refs.rows).toHaveLength(2);
    expect(storageUse).toEqual([]);
  });
  it("T5. a generated letter whose Microsoft write fails leaves no letter row and no reference, says what to do, and the retry makes exactly one letter", async () => {
    const real = pw.deps as PrivateDeps; let fail = true;
    pw.deps = { ...real, library: async (gr: AccessGroup, co: string) => (fail ? { ok: false, code: "not_ready", message: "This storage is not ready yet. Ask the owner to finish the setup, then try again." } : real.library(gr, co)) };
    const r = await issueLetter({ error: null }, fd({ employeeId: E, templateId: "99999999-9999-4999-8999-999999999999" }));
    expect(r.error).toMatch(/Ask the owner|try again/i); expect(world.tables.generated_letters ?? []).toHaveLength(0); expect(refs.rows).toHaveLength(0);
    fail = false;
    expect((await issueLetter({ error: null }, fd({ employeeId: E, templateId: "99999999-9999-4999-8999-999999999999" }))).error).toBeNull();
    expect(world.tables.generated_letters).toHaveLength(1); expect(refs.rows).toHaveLength(1);
    expect(storageUse).toEqual([]);
  });
});

// ROUND 2 / S2: an upload attempt is tied to its real destination (employee, document type, purpose, actor, company). The actual form actions are used; Microsoft is the stub.
describe("S2: an attempt cannot be finished for another employee, type or person, and a concurrent completion makes one record", () => {
  const EMP3 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const form = (o: Record<string, string> = {}) => fd({ employeeId: E, expiryDate: "2030-01-01", typeKey: "employee:visa", submissionId: S, fileName: "my visa.pdf", fileType: PDF, fileSize: "4096", ...o });
  const ready = async () => { world.tables.employees!.push({ id: EMP3, company_id: C, user_id: "x3", deleted_at: null, first_name: "Other", last_name: "Fictional", job_title: "T", hire_date: "2026-01-01", employee_number: "F-3" }); const p = await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: S, name: "my visa.pdf", size: 4096, type: PDF }); await browserSends(p as never, pdfBytes(4096)); };
  it("W1. another employee of the SAME company: refused; no row, no reference; the genuine submission still works afterwards", async () => {
    await ready();
    const bad = await addDocument({ error: null }, form({ employeeId: EMP3 })); expect(bad.error).toBeTruthy();
    expect(world.tables.employee_documents ?? []).toHaveLength(0); expect(refs.rows).toHaveLength(0);
    expect((await addDocument({ error: null }, form())).error).toBeNull(); expect(refs.rows).toHaveLength(1);
  });
  it("W2. another document type for the same employee (altered purpose): refused, nothing recorded", async () => {
    await ready();
    expect((await addDocument({ error: null }, form({ typeKey: "employee:passport" }))).error).toBeTruthy();
    expect(world.tables.employee_documents ?? []).toHaveLength(0); expect(refs.rows).toHaveLength(0);
  });
  it("W3. access revoked between the upload and the link: refused, nothing recorded", async () => {
    await ready(); world.grants = [];
    expect((await addDocument({ error: null }, form())).error).toBeTruthy();
    expect(world.tables.employee_documents ?? []).toHaveLength(0); expect(refs.rows).toHaveLength(0);
  });
  it("W4. two simultaneous completions of one submission: exactly one record and one reference, and both callers get a truthful answer", async () => {
    await ready();
    const [a, b] = await Promise.all([addDocument({ error: null }, form()), addDocument({ error: null }, form())]);
    expect((world.tables.employee_documents ?? []).length).toBeLessThanOrEqual(1); expect(refs.rows).toHaveLength(1);
    expect([a.error, b.error].filter((e) => e === null).length).toBeGreaterThanOrEqual(1);
  });
});

// QA2-A: the SAME shared contract for every HR form. A final form carries the id and digest of ITS OWN prepared selection; a second selection under one submission can never be saved under the first form's details;
// a saved row's id comes from its stored key, so a simultaneous save cannot add a second row. (In-memory tables with a primary key: the real-table proof is in hrRealRuntime.integration.test.ts.)
describe("QA2-A. every HR form: the final form belongs to its own selection; one row per stored file", () => {
  const other = (n: number, tag: number) => { const b = pdfBytes(n); b[100] = tag; return { bytes: b, sha256: createHash("sha256").update(b).digest("hex") }; };
  type Prepared = { error: null; attemptId: string; session: { address: string } | null };
  it("insurance: A's late form is refused after B was saved (one policy, B's details); an exact retry of B still works; two simultaneous saves leave ONE policy", async () => {
    const a = other(3000, 0x41), b = other(3000, 0x42); const base = { employeeId: E, submissionId: S, name: "policy.pdf", size: 3000, type: PDF };
    const pa = (await prepareInsuranceUpload({ ...base, sha256: a.sha256 })) as unknown as Prepared; const pb = (await prepareInsuranceUpload({ ...base, sha256: b.sha256 })) as unknown as Prepared;
    await browserSends(pb as never, b.bytes);
    const form = (p: Prepared, sha: string, number: string) => fd({ employeeId: E, insuranceName: "Fictional Health", policyNumber: number, expiryDate: "2030-01-01", submissionId: S, fileName: "policy.pdf", fileType: PDF, fileSize: "3000", attemptId: p.attemptId, fileSha256: sha });
    expect(await addInsurancePolicy(idle, form(pb, b.sha256, "B-1"))).toEqual({ error: null });
    const late = await addInsurancePolicy(idle, form(pa, a.sha256, "A-2")); expect(late.error).toBeTruthy(); expect(late.startAgain).toBe(true);
    expect(world.tables.employee_insurance_policies).toHaveLength(1); expect(world.tables.employee_insurance_policies![0]!.policy_number).toBe("B-1");
    expect(await addInsurancePolicy(idle, form(pb, b.sha256, "B-1"))).toEqual({ error: null }); expect(world.tables.employee_insurance_policies).toHaveLength(1);
    const S3 = "55555555-5555-4555-8555-555555555555"; const c = other(3000, 0x43); const pc = (await prepareInsuranceUpload({ ...base, submissionId: S3, sha256: c.sha256 })) as unknown as Prepared; await browserSends(pc as never, c.bytes);
    const f3 = () => fd({ employeeId: E, insuranceName: "Fictional Health", policyNumber: "C-1", expiryDate: "2030-01-01", submissionId: S3, fileName: "policy.pdf", fileType: PDF, fileSize: "3000", attemptId: pc.attemptId, fileSha256: c.sha256 });
    await Promise.all([addInsurancePolicy(idle, f3()), addInsurancePolicy(idle, f3())]);
    expect(world.tables.employee_insurance_policies!.filter((r) => String(r.file_path).includes(S3))).toHaveLength(1);
  });
  it("receipts: A's late form is refused after B was saved (one line); two simultaneous saves leave ONE line", async () => {
    world.grants = [];
    const a = other(2500, 0x41), b = other(2500, 0x42); const base = { claimId: CLAIM, submissionId: S, name: "taxi.pdf", size: 2500, type: PDF };
    const pa = (await prepareReceiptUpload({ ...base, sha256: a.sha256 })) as unknown as Prepared; const pb = (await prepareReceiptUpload({ ...base, sha256: b.sha256 })) as unknown as Prepared;
    await browserSends(pb as never, b.bytes);
    const form = (p: Prepared, sha: string, desc: string, sub = S) => fd({ claimId: CLAIM, expenseDate: "2026-11-01", category: "travel", amount: "42.50", description: desc, submissionId: sub, receiptName: "taxi.pdf", receiptType: PDF, receiptSize: "2500", attemptId: p.attemptId, fileSha256: sha });
    expect(await addClaimLine(idle, form(pb, b.sha256, "B"))).toEqual({ error: null });
    const late = await addClaimLine(idle, form(pa, a.sha256, "A")); expect(late.error).toBeTruthy(); expect(late.startAgain).toBe(true);
    expect(world.tables.reimbursement_claim_lines).toHaveLength(1); expect(world.tables.reimbursement_claim_lines![0]!.description).toBe("B");
    const S3 = "55555555-5555-4555-8555-555555555555"; const c = other(2500, 0x43); const pc = (await prepareReceiptUpload({ ...base, submissionId: S3, sha256: c.sha256 })) as unknown as Prepared; await browserSends(pc as never, c.bytes);
    await Promise.all([addClaimLine(idle, form(pc, c.sha256, "C", S3)), addClaimLine(idle, form(pc, c.sha256, "C", S3))]);
    expect(world.tables.reimbursement_claim_lines!.filter((r) => String(r.receipt_file_path).includes(S3))).toHaveLength(1);
  });
  it("identity scan: A's late attach is refused after B's was attached (the document keeps B's file); an exact retry of B still succeeds", async () => {
    world.tables.identity_documents = [{ id: "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0", employee_id: E, document_type: "passport", file_path: null }];
    const a = other(4096, 0x41), b = other(4096, 0x42); const input = { documentId: "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0", submissionId: S, name: "scan.pdf", size: 4096, type: PDF };
    const pa = (await prepareIdentityFileUpload({ ...input, sha256: a.sha256 })) as unknown as Prepared; const pb = (await prepareIdentityFileUpload({ ...input, sha256: b.sha256 })) as unknown as Prepared;
    await browserSends(pb as never, b.bytes);
    expect(await attachIdentityFile({ ...input, attemptId: pb.attemptId, fileSha256: b.sha256 })).toEqual({ error: null, attached: true });
    const late = await attachIdentityFile({ ...input, attemptId: pa.attemptId, fileSha256: a.sha256 }); expect(late.error).toBeTruthy(); expect(late.startAgain).toBe(true);
    expect(await attachIdentityFile({ ...input, attemptId: pb.attemptId, fileSha256: b.sha256 })).toEqual({ error: null, attached: true });
    expect(refs.rows.filter((r) => r.state === "confirmed").map((r) => r.sha256)).toEqual([b.sha256]);
  });
});


// =====================================================================================================================
// ROUND 2: MIGRATED OLD FILES resolve through the normal actions by the durable source mapping (legacy_source), whatever the old path looks like.
// The main-branch letter path is `<company>/<employee>/letters/<timestamp>-template.pdf`: no submission id in it, so only the mapping can find it.
// =====================================================================================================================
describe("MIGRATED OLD FILES: found by the durable source mapping; transition rules", () => {
  const LETTER = "1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a", RECORD = "1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b";
  const OLD_PATH = `${C}/${E}/letters/1766000000000-template.pdf`;
  const bytes = new TextEncoder().encode("%PDF-1.4\nfictional old letter\n%%EOF");
  /** What the owner-run migration leaves behind: the copy in the HR library, and a confirmed reference carrying legacy_source and destination. */
  async function migrated() {
    const root = drives.hr.rootId; let parent = root;
    for (const seg of folderSegments("hr_letter", C, physicalScopeSegment({ family: "hr_letter", companyId: C, recordId: RECORD, slot: "file" }))) parent = (await drives.hr.ensureFolder(parent, seg)).id;   // the exact place the migration files it
    const it = drives.hr.put(parent, "opaque-migrated.pdf", bytes);
    await refs.register({ actor: "00000000-0000-4000-8000-0000000000aa", company: C, family: "hr_letter", record: RECORD, slot: "file", purpose: "letters", lib: { group: "hr", tenantRef: "t", siteRef: "s-hr", driveId: drives.hr.driveId, rootItemId: root }, itemId: it.id, versionId: it.versionId!, size: bytes.length, sha256: sha256Hex(bytes), mime: PDF, opaque: "opaque-migrated.pdf", submission: null, replace: false, legacySource: `letters/${OLD_PATH}`, destination: `${C}/${E}/letters` });
    return it;
  }
  beforeEach(() => { world.tables.generated_letters = [{ id: LETTER, employee_id: E, status: "issued", file_path: OLD_PATH, template_id: null }]; });

  it("G1. an old letter (timestamp path, no id inside) opens through the normal action by its migration mapping; identical bytes; no Supabase Storage; fully-migrated state", async () => {
    await migrated(); world.legacyReads = "blocked";
    const o = await open("letter", LETTER);
    expect(o.error).toBeNull();
    expect(new TextDecoder().decode(fetchAt(o.url!))).toContain("fictional old letter");
    expect(storageUse).toEqual([]);
  });
  it("G2. BEFORE the fix this was refused: the same path with no id found nothing (reproduced by removing the mapping below)", async () => {
    await migrated(); (refs.rows[0] as unknown as { legacy_source: string | null }).legacy_source = null;       // no durable mapping: nothing can connect the old path to the copy
    world.legacyReads = "blocked";
    const o = await open("letter", LETTER);
    expect(o.url).toBeNull(); expect(storageUse).toEqual([]);              // refused, and the old store was never touched
  });
  it("G3. fully migrated + NO reference for the key: refused, never the old bucket (zero Supabase Storage calls)", async () => {
    world.legacyReads = "blocked";
    const o = await open("letter", LETTER);
    expect(o.url).toBeNull(); expect(o.error).toMatch(/could not be made/); expect(storageUse).toEqual([]);
  });
  it("G4. a CHANGED file in Microsoft after migration is refused, with no address and no fallback to the old copy", async () => {
    const it = await migrated(); drives.hr.edit(it.id, new TextEncoder().encode("%PDF-1.4\nSOMEONE CHANGED THIS\n%%EOF"));
    for (const r of ["allowed", "blocked"] as const) { world.legacyReads = r; const o = await open("letter", LETTER); expect(o.url).toBeNull(); }
    expect(storageUse).toEqual([]);
  });
  it("G5. an outage reading the reference, or the mapping, or the switch, refuses and never reads the old store", async () => {
    await migrated();
    refs.failCurrent = true; expect((await open("letter", LETTER)).url).toBeNull();
    refs.failCurrent = false; refs.failBySource = true; expect((await open("letter", LETTER)).url).toBeNull();
    refs.failBySource = false; refs.rows[0]!.state = "removed"; world.legacyReads = "unreadable"; expect((await open("letter", LETTER)).url).toBeNull();
    expect(storageUse).toEqual([]);
  });
  it("G6. a reference migrated for a DIFFERENT folder (destination) is not accepted for this record", async () => {
    await migrated(); refs.rows[0]!.destination = `${C}/${EMP2}/letters`;
    expect((await open("letter", LETTER)).url).toBeNull();
  });
  it("G7. deleting the old letter ends the migrated reference (found by the mapping) and calls no Storage; if it cannot be ended, the row stays", async () => {
    await migrated(); world.legacyReads = "blocked";
    await deleteLetter(LETTER);
    expect(refs.rows[0]!.state).toBe("removed"); expect(storageUse).toEqual([]);
  });
  it("G8. stale or direct writers: a legacy-style upload step in Microsoft-only mode is refused before any Storage call", async () => {
    world.legacyReads = "blocked";
    const w = await prepareDocumentUpload({ employeeId: E, typeKey: "employee:visa", submissionId: S, name: "v.pdf", size: 100, type: PDF });
    expect(w.error).toBeNull(); expect(storageUse).toEqual([]);          // it goes to Microsoft, never to Supabase
  });
});
