import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The mode switch (row 102) is its own tested unit (m365/storage-mode.test.ts, the rls file): here it answers "legacy" unless a test sets it, so the rest of this file exercises the unchanged old path.
const msMode = vi.hoisted(() => ({ value: "legacy" as "legacy" | "microsoft_only" | "unreadable" }));
vi.mock("@/lib/m365/storage-mode", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/storage-mode")>()), legacyWriteRefusal: async () => (msMode.value === "legacy" ? null : msMode.value === "microsoft_only" ? "MS_ONLY" : "UNKNOWN"), readStorageMode: async () => msMode.value }));
const ms = vi.hoisted(() => ({ crmPrepare: vi.fn(), crmFinalise: vi.fn(), projPrepare: vi.fn(), projFinalise: vi.fn(), lookup: vi.fn(), open: vi.fn(), end: vi.fn() }));
vi.mock("@/lib/m365/commercial-private", () => ({ crmMsPrepare: ms.crmPrepare, crmMsFinalise: ms.crmFinalise, projMsPrepare: ms.projPrepare, projMsFinalise: ms.projFinalise, storedLookup: ms.lookup, storedOpen: ms.open, storedEnd: ms.end }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const OPP = "22222222-2222-4222-8222-222222222222";
const COMPANY = "11111111-1111-4111-8111-111111111111";
const INTENT = "33333333-3333-4333-8333-333333333333";
const QPATH = `${COMPANY}/${OPP}/${INTENT}-po.pdf`;
const FPATH = `${COMPANY}/${OPP}/44444444-4444-4444-8444-444444444444-po.pdf`;

type AnyFn = (...a: unknown[]) => unknown;
const calls: string[] = [];
const storage: Record<string, Record<string, ReturnType<typeof vi.fn<AnyFn>>>> = {};
const bucket = (name: string) => (storage[name] ??= { createSignedUploadUrl: vi.fn<AnyFn>(), download: vi.fn<AnyFn>(), upload: vi.fn<AnyFn>(), remove: vi.fn<AnyFn>(), createSignedUrl: vi.fn<AnyFn>() });
const adminRpc = vi.fn<AnyFn>();
const userRpc = vi.fn<AnyFn>();
const fromImpl = vi.fn<AnyFn>(() => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (...a: unknown[]) => { calls.push(`admin.rpc:${String(a[0])}:${(a[1] as { p_status?: string })?.p_status ?? ""}`); return adminRpc(...a); },
    storage: { from: (b: string) => {
      const x = bucket(b);
      return {
        createSignedUploadUrl: x.createSignedUploadUrl!,
        download: x.download!,
        upload: (...a: unknown[]) => { calls.push(`upload:${b}`); return x.upload!(...a); },
        remove: (...a: unknown[]) => { calls.push(`remove:${b}`); return x.remove!(...a); },
        createSignedUrl: x.createSignedUrl!,
      };
    } },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc: (...a: unknown[]) => { calls.push(`user.rpc:${String(a[0])}`); return userRpc(...a); }, from: (...a: unknown[]) => fromImpl(...a) }),
}));

import { finalizeCrmUpload, getCrmFileUrl, getEnquiryUploadRoute, prepareCrmUpload, removeCrmFile } from "./crmFiles";

const bytes = (...parts: (number[] | string)[]) => Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...new TextEncoder().encode(p)] : p)));
const PDF = bytes("%PDF-1.7 test");
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const intent = (over: Record<string, unknown> = {}) => ({
  id: INTENT, opportunity_id: OPP, company_id: COMPANY, original_name: "po.pdf", mime_type: "application/pdf", size_bytes: PDF.length, purpose: "purchase_order",
  label: "PO", quarantine_path: QPATH, final_path: FPATH, status: "pending", expires_at: new Date(Date.now() + 3600_000).toISOString(), ...over,
});
const blobOf = (b: Uint8Array) => new Blob([b.slice().buffer as ArrayBuffer]);

beforeEach(() => {
  msMode.value = "legacy"; for (const m of Object.values(ms)) m.mockReset(); ms.lookup.mockResolvedValue("none");
  calls.length = 0;
  for (const k of Object.keys(storage)) delete storage[k];
  adminRpc.mockReset().mockResolvedValue({ data: null, error: null });
  userRpc.mockReset();
});

describe("prepareCrmUpload (nothing is uploaded or recorded unless the declared file is acceptable)", () => {
  const ok = { opportunityId: OPP, name: "po.pdf", size: 1000, type: "application/pdf", purpose: "purchase_order", label: "PO" };
  it("records an intent with a server-side safe name and returns a one-time upload token for the QUARANTINE bucket", async () => {
    userRpc.mockResolvedValue({ data: [{ intent_id: INTENT, quarantine_path: QPATH }], error: null });
    bucket("crm-quarantine").createSignedUploadUrl!.mockResolvedValue({ data: { token: "tok", signedUrl: "https://x", path: QPATH }, error: null });
    const r = await prepareCrmUpload({ ...ok, name: "My PO (final).pdf" });
    expect(r).toEqual({ error: null, intentId: INTENT, path: QPATH, token: "tok" });
    expect(userRpc).toHaveBeenCalledWith("crm_create_upload_intent", expect.objectContaining({ p_original_name: "My PO (final).pdf", p_safe_name: "My_PO_final_.pdf", p_size_bytes: 1000, p_mime_type: "application/pdf" }));
    expect(storage["crm-files"]).toBeUndefined(); // nothing touches the real bucket
  });
  it.each([
    ["an executable", { name: "setup.exe", type: "application/x-msdownload" }],
    ["a macro-enabled workbook", { name: "b.xlsm", type: "application/vnd.ms-excel.sheet.macroEnabled.12" }],
    ["a double extension", { name: "invoice.exe.pdf", type: "application/pdf" }],
    ["a wrong content type", { name: "a.pdf", type: "image/png" }],
    ["an empty file", { size: 0 }],
    ["an oversize file", { size: 20 * 1024 * 1024 + 1 }],
  ])("refuses %s before anything is recorded or signed", async (_l, over) => {
    const r = await prepareCrmUpload({ ...ok, ...over });
    expect(r.error).toBeTruthy();
    expect(userRpc).not.toHaveBeenCalled();
    expect(storage["crm-quarantine"]).toBeUndefined();
  });
  it("accepts a full 20 MB file (well above the 4.5 MB a Vercel function can receive)", async () => {
    userRpc.mockResolvedValue({ data: [{ intent_id: INTENT, quarantine_path: QPATH }], error: null });
    bucket("crm-quarantine").createSignedUploadUrl!.mockResolvedValue({ data: { token: "tok", signedUrl: "https://x", path: QPATH }, error: null });
    expect((await prepareCrmUpload({ ...ok, size: 20 * 1024 * 1024, name: "deck.pptx", type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" })).error).toBeNull();
  });
  it("turns the database's refusal (no access, lost opportunity…) into a plain sentence", async () => {
    userRpc.mockResolvedValue({ data: null, error: { message: "Opportunity not found" } });
    expect(await prepareCrmUpload(ok)).toEqual({ error: "Opportunity not found" });
    expect(storage["crm-quarantine"]).toBeUndefined();
  });
  it("releases the intent if the upload URL cannot be created", async () => {
    userRpc.mockResolvedValue({ data: [{ intent_id: INTENT, quarantine_path: QPATH }], error: null });
    bucket("crm-quarantine").createSignedUploadUrl!.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect((await prepareCrmUpload(ok)).error).toMatch(/could not be started/);
    expect(adminRpc).toHaveBeenCalledWith("crm_mark_upload_intent", expect.objectContaining({ p_intent_id: INTENT, p_status: "rejected" }));
  });
});

describe("prepareCrmUpload routing guard (a Microsoft-managed enquiry never gets Supabase upload authority for an eligible file)", () => {
  const base = { opportunityId: OPP, name: "brief.pdf", size: 1000, type: "application/pdf", label: "Brief" };
  const route = (cloud: unknown) => userRpc.mockImplementation(async (fn: unknown) => (fn === "file_cloud_enabled" ? cloud : { data: [{ intent_id: INTENT, quarantine_path: QPATH }], error: null }));
  const signed = () => bucket("crm-quarantine").createSignedUploadUrl!.mockResolvedValue({ data: { token: "tok", signedUrl: "https://x", path: QPATH }, error: null });
  it.each(["brief", "other"])("a stale form for %s on a cloud-ON enquiry is refused BEFORE an intent exists or an upload URL is signed", async (purpose) => {
    route({ data: true, error: null }); signed();
    const r = await prepareCrmUpload({ ...base, purpose });
    expect(r.error).toMatch(/kept in Microsoft/);
    expect(userRpc).not.toHaveBeenCalledWith("crm_create_upload_intent", expect.anything());
    expect(bucket("crm-quarantine").createSignedUploadUrl).not.toHaveBeenCalled();
  });
  it("cloud OFF or out of the pilot keeps the existing private path unchanged", async () => {
    route({ data: false, error: null }); signed();
    expect((await prepareCrmUpload({ ...base, purpose: "brief" })).error).toBeNull();
    expect(userRpc).toHaveBeenCalledWith("crm_create_upload_intent", expect.anything());
  });
  it("an unreadable routing answer is a retry message, never a silent Supabase write and never 'off'", async () => {
    route({ data: null, error: { message: "timeout" } }); signed();
    const r = await prepareCrmUpload({ ...base, purpose: "other" });
    expect(r.error).toMatch(/Try again/); expect(userRpc).not.toHaveBeenCalledWith("crm_create_upload_intent", expect.anything());
    expect(bucket("crm-quarantine").createSignedUploadUrl).not.toHaveBeenCalled();
  });
  it.each([[null], [undefined], ["false"], ["true"], [1], [0], [[]], [{}]])("R3 #4: a no-error answer that is not an explicit boolean (%j) is a retry message and neither upload starts", async (data) => {
    route({ data, error: null }); signed();
    const r = await prepareCrmUpload({ ...base, purpose: "brief" });
    expect(r.error).toMatch(/Try again/); expect(userRpc).not.toHaveBeenCalledWith("crm_create_upload_intent", expect.anything());
    expect(bucket("crm-quarantine").createSignedUploadUrl).not.toHaveBeenCalled();
    expect(await getEnquiryUploadRoute(OPP)).toEqual({ route: "unknown" });
  });
  it("R3 #4: a thrown routing read is a retry message", async () => {
    userRpc.mockImplementation(async () => { throw new Error("boom"); }); signed();
    expect((await prepareCrmUpload({ ...base, purpose: "brief" })).error).toMatch(/Try again/);
    expect(bucket("crm-quarantine").createSignedUploadUrl).not.toHaveBeenCalled();
  });
  it.each(["proposal", "purchase_order", "authorised_email"])("commercial %s keeps the private path even on a cloud-ON enquiry (and the route is not even asked)", async (purpose) => {
    route({ data: true, error: null }); signed();
    expect((await prepareCrmUpload({ ...base, purpose })).error).toBeNull();
    expect(userRpc).not.toHaveBeenCalledWith("file_cloud_enabled", expect.anything());
    expect(userRpc).toHaveBeenCalledWith("crm_create_upload_intent", expect.anything());
  });
});

describe("finalizeCrmUpload (a file becomes available only after the server has checked it)", () => {
  function arrives(b: Uint8Array, over: Record<string, unknown> = {}) {
    userRpc.mockImplementation(async (fn: unknown) => (fn === "crm_get_upload_intent" ? { data: [intent(over)], error: null } : { data: "file-id", error: null }));
    bucket("crm-quarantine").download!.mockResolvedValue({ data: blobOf(b), error: null });
    bucket("crm-files").upload!.mockResolvedValue({ error: null });
    bucket("crm-quarantine").remove!.mockResolvedValue({ error: null });
    bucket("crm-files").remove!.mockResolvedValue({ error: null });
  }

  it("validates, then moves into the real bucket, marks validated, clears quarantine, and only then registers", async () => {
    arrives(PDF);
    expect(await finalizeCrmUpload(INTENT)).toEqual({ error: null, fileId: "file-id" });
    expect(bucket("crm-files").upload).toHaveBeenCalledWith(FPATH, expect.any(Uint8Array), { contentType: "application/pdf", upsert: false });
    expect(calls.filter((c) => /^(upload|remove|admin\.rpc|user\.rpc:crm_register)/.test(c))).toEqual([
      "upload:crm-files", "admin.rpc:crm_mark_upload_intent:validated", "remove:crm-quarantine", "user.rpc:crm_register_uploaded_file",
    ]);
  });
  it("rejects a file whose real size differs from what was declared, deleting it from quarantine", async () => {
    arrives(PDF, { size_bytes: PDF.length + 5 });
    expect((await finalizeCrmUpload(INTENT)).error).toMatch(/not the size/);
    expect(storage["crm-files"]?.upload).not.toHaveBeenCalled();
    expect(bucket("crm-quarantine").remove).toHaveBeenCalledWith([QPATH]);
    expect(adminRpc).toHaveBeenCalledWith("crm_mark_upload_intent", expect.objectContaining({ p_status: "rejected" }));
    expect(calls).not.toContain("user.rpc:crm_register_uploaded_file");
  });
  it("rejects an executable disguised as a PDF by its own bytes; it never reaches the real bucket", async () => {
    const exe = bytes("MZ\x90\x00 not a pdf");
    arrives(exe, { size_bytes: exe.length });
    expect((await finalizeCrmUpload(INTENT)).error).toMatch(/Executable/);
    expect(storage["crm-files"]?.upload).not.toHaveBeenCalled();
    expect(bucket("crm-quarantine").remove).toHaveBeenCalled();
  });
  it("rejects an Office file that carries a macro project", async () => {
    const macro = bytes("PK\x03\x04", "[Content_Types].xml", "word/document.xml", "word/vbaProject.bin");
    arrives(macro, { original_name: "brief.docx", mime_type: DOCX, size_bytes: macro.length });
    expect((await finalizeCrmUpload(INTENT)).error).toMatch(/macros/);
    expect(storage["crm-files"]?.upload).not.toHaveBeenCalled();
  });
  it("rejects when the stored name or type would not pass the rules even if the database somehow held them", async () => {
    arrives(PDF, { original_name: "invoice.exe.pdf" });
    expect((await finalizeCrmUpload(INTENT)).error).toMatch(/Executable/);
    expect(storage["crm-files"]?.upload).not.toHaveBeenCalled();
  });
  it.each(["rejected", "registered", "expired", "validated"])("does not touch storage for an intent that is already %s", async (status) => {
    userRpc.mockResolvedValue({ data: [intent({ status })], error: null });
    expect((await finalizeCrmUpload(INTENT)).error).toBeTruthy();
    expect(storage["crm-quarantine"]?.download).toBeUndefined();
  });
  it("refuses an expired intent and an unknown intent", async () => {
    userRpc.mockResolvedValue({ data: [intent({ expires_at: new Date(Date.now() - 1000).toISOString() })], error: null });
    expect((await finalizeCrmUpload(INTENT)).error).toMatch(/expired/);
    userRpc.mockResolvedValue({ data: [], error: null });
    expect((await finalizeCrmUpload(INTENT)).error).toMatch(/not found/i);
    expect((await finalizeCrmUpload("nope")).error).toBeTruthy();
  });
  it("asks the person to retry if nothing arrived in quarantine", async () => {
    userRpc.mockResolvedValue({ data: [intent()], error: null });
    bucket("crm-quarantine").download!.mockResolvedValue({ data: null, error: { message: "not found" } });
    expect((await finalizeCrmUpload(INTENT)).error).toMatch(/did not arrive/);
  });
  it("leaves nothing behind when registration is refused after validation", async () => {
    arrives(PDF);
    userRpc.mockImplementation(async (fn: unknown) => (fn === "crm_get_upload_intent" ? { data: [intent()], error: null } : { data: null, error: { message: "A lost opportunity can no longer be updated" } }));
    expect((await finalizeCrmUpload(INTENT)).error).toMatch(/lost opportunity/);
    expect(bucket("crm-files").remove).toHaveBeenCalledWith([FPATH]);
  });
  it("removes both copies if the intent expired while it was being checked", async () => {
    arrives(PDF);
    adminRpc.mockResolvedValue({ data: null, error: { message: "Upload not found, already decided, or expired" } });
    expect((await finalizeCrmUpload(INTENT)).error).toMatch(/expired/);
    expect(bucket("crm-files").remove).toHaveBeenCalledWith([FPATH]);
    expect(bucket("crm-quarantine").remove).toHaveBeenCalledWith([QPATH]);
  });
});

describe("Microsoft-only mode (row 102): the old private store takes no write", () => {
  it.each(["microsoft_only", "unreadable"] as const)("prepare (%s) is refused before an intent or an upload address exists; finalise and remove write nothing to Storage", async (mode) => {
    msMode.value = mode;
    ms.crmPrepare.mockResolvedValue({ error: "MS_PREPARED_NOT_OLD_PATH" });   // microsoft_only: a commercial purpose is handled by the Microsoft service, never the old intent
    const r = await prepareCrmUpload({ opportunityId: OPP, name: "po.pdf", size: 1000, type: "application/pdf", purpose: "purchase_order", label: "PO" });
    expect(r.error).toBe(mode === "microsoft_only" ? "MS_PREPARED_NOT_OLD_PATH" : "UNKNOWN");
    expect(userRpc).not.toHaveBeenCalledWith("crm_create_upload_intent", expect.anything());
    expect((await finalizeCrmUpload(INTENT)).error).toBe(mode === "microsoft_only" ? "MS_ONLY" : "UNKNOWN");
    expect(calls.filter((c) => c.startsWith("upload:") || c.startsWith("remove:"))).toEqual([]);
    expect(Object.keys(storage)).toEqual([]);
  });
});

describe("Microsoft-only mode (row 102): commercial originals go to Microsoft through the shared service", () => {
  const input = { opportunityId: OPP, name: "po.pdf", size: 1000, type: "application/pdf", purpose: "purchase_order", label: "PO" };
  it("a commercial purpose is prepared in Microsoft: no intent, no Storage, no upload address from Supabase", async () => {
    msMode.value = "microsoft_only"; ms.crmPrepare.mockResolvedValue({ error: null, provider: "microsoft", intentId: INTENT, session: null });
    expect(await prepareCrmUpload(input)).toEqual({ error: null, provider: "microsoft", intentId: INTENT, session: null });
    expect(ms.crmPrepare).toHaveBeenCalledWith({ opportunityId: OPP, purpose: "purchase_order", declared: { name: "po.pdf", size: 1000, type: "application/pdf" } });
    expect(userRpc).not.toHaveBeenCalledWith("crm_create_upload_intent", expect.anything()); expect(Object.keys(storage)).toEqual([]);
  });
  it("a working purpose (brief, other) has no old-store path: a plain sentence, nothing prepared", async () => {
    msMode.value = "microsoft_only";
    userRpc.mockResolvedValue({ data: false, error: null });
    const r = await prepareCrmUpload({ ...input, purpose: "other" });
    expect(r.error).toMatch(/Microsoft folder/); expect(ms.crmPrepare).not.toHaveBeenCalled(); expect(Object.keys(storage)).toEqual([]);
  });
  it("finalise with the declared details records through Microsoft; without them (a stale old-path client) it is refused", async () => {
    msMode.value = "microsoft_only"; ms.crmFinalise.mockResolvedValue({ error: null, fileId: "f1" });
    expect(await finalizeCrmUpload(INTENT, { opportunityId: OPP, name: "po.pdf", size: 1000, type: "application/pdf", purpose: "purchase_order" })).toEqual({ error: null, fileId: "f1" });
    expect(ms.crmFinalise).toHaveBeenCalledWith(INTENT, expect.objectContaining({ opportunityId: OPP, purpose: "purchase_order" }));
    expect((await finalizeCrmUpload(INTENT)).error).toBe("MS_ONLY"); expect(Object.keys(storage)).toEqual([]);
  });
  it("a refused Microsoft finalise passes its sentence through and registers nothing", async () => {
    msMode.value = "microsoft_only"; ms.crmFinalise.mockResolvedValue({ error: "The file did not arrive." });
    expect((await finalizeCrmUpload(INTENT, { opportunityId: OPP, name: "po.pdf", size: 1000, type: "application/pdf", purpose: "purchase_order" })).error).toBe("The file did not arrive.");
  });
  const fileRow = (path: string) => () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { storage_path: path, original_name: "a.pdf", deleted_at: null, opportunity_id: OPP } }) }) }) });
  it("viewing: a Microsoft copy is opened at its recorded revision (no Storage call); unreadable refuses; an older file is read from the old store", async () => {
    fromImpl.mockImplementation(fileRow(FPATH));
    ms.lookup.mockResolvedValueOnce("commercial_original"); ms.open.mockResolvedValueOnce({ url: "https://ms.example.test/x", error: null });
    expect(await getCrmFileUrl("11111111-1111-4111-8111-111111111111")).toEqual({ url: "https://ms.example.test/x", error: null });
    expect(ms.open).toHaveBeenCalledWith("commercial_original", FPATH); expect(Object.keys(storage)).toEqual([]);
    ms.lookup.mockResolvedValueOnce("unreadable");
    expect((await getCrmFileUrl("11111111-1111-4111-8111-111111111111")).url).toBeNull(); expect(Object.keys(storage)).toEqual([]);
    ms.lookup.mockResolvedValueOnce("none"); bucket("crm-files").createSignedUrl!.mockResolvedValue({ data: { signedUrl: "https://old.example.test/x" }, error: null });
    expect((await getCrmFileUrl("11111111-1111-4111-8111-111111111111")).url).toBe("https://old.example.test/x");
  });
  it("removing: the reference ends only after the database removed the record; a failed end is reported, not hidden; the old object is never touched", async () => {
    fromImpl.mockImplementation(fileRow(FPATH)); msMode.value = "microsoft_only";
    userRpc.mockResolvedValue({ data: FPATH, error: null }); ms.lookup.mockResolvedValue("commercial_original");
    ms.end.mockResolvedValueOnce(true);
    expect(await removeCrmFile("11111111-1111-4111-8111-111111111111")).toEqual({ error: null }); expect(ms.end).toHaveBeenCalledWith("commercial_original", FPATH);
    ms.end.mockResolvedValueOnce(false);
    expect((await removeCrmFile("11111111-1111-4111-8111-111111111111")).error).toMatch(/closed out/);
    expect(calls.filter((c) => c.startsWith("remove:"))).toEqual([]);
  });
});
