import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDrive } from "@/lib/m365/fake";
import { IncompatibleScope } from "@/lib/m365/store";
import type { Runtime } from "@/lib/m365/runtime";

// Sales Microsoft files against the in-memory drive and a stubbed database. SIMULATED: no Microsoft service and no database is contacted.
const state = vi.hoisted(() => ({ runtime: null as unknown, client: null as unknown, admin: null as unknown, rtCalls: 0 }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/m365/context", () => ({
  db: async () => state.client, adminClient: () => state.admin,
  scopeOf: async (_c: unknown, kind: string, id: string) => ({ kind, id, companyId: "co", ref: "UAE-1", segments: ["Sales", "2027", "UAE-1"] }),
  runtimeFor: async () => state.runtime,
}));
vi.mock("@/lib/m365/runtime", () => ({ getRuntime: async () => { state.rtCalls++; return state.runtime; } }));
import { getEnquiryCloudMode, listEnquiryMicrosoftFiles, openEnquiryMicrosoftFile, registerEnquiryUpload, selectEnquiryMicrosoftFile, startEnquiryUpload, openHandoverMicrosoftInput } from "./crmCloudFiles";

const OPP = "00000000-0000-4000-8000-000000000011", REQ = "00000000-0000-4000-8000-000000000012", FILE = "00000000-0000-4000-8000-000000000013", INP = "00000000-0000-4000-8000-000000000014";
type W = Awaited<ReturnType<typeof world>>;
async function world(o: { enabled?: boolean; cloudOn?: boolean | "error"; authority?: "provision" | "read" | null; wsThrows?: boolean; reqKind?: string; reqRevision?: number; reqFileId?: string | null; configOk?: boolean } = {}) {
  const drive = new FakeDrive();
  let p = "root"; for (const seg of ["Sales", "2027", "UAE-1"]) p = (await drive.ensureFolder(p, seg)).id;
  drive.requests.length = 0;
  const ws = { id: "ws-1", driveRef: drive.driveId, rootItemId: p, pathKey: "Sales/2027/UAE-1" };
  const store = {
    isEnabled: async () => o.enabled ?? true, authority: async () => (o.authority === undefined ? "provision" : o.authority),
    getWorkspace: async () => { if (o.wsThrows) throw new IncompatibleScope(); return ws; }, recordItem: async () => undefined,
  };
  const rpcs: { fn: string; args: Record<string, unknown> }[] = []; const records = new Map<string, string>(); const saves: Record<string, unknown>[] = [];
  const recordedBy = new Map<string, string>(); const storageCalls: string[] = []; const pinned: { item: { id: string; name: string; versionId: string | null } | null } = { item: null };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-1" } } }) },
    from: (t: string) => ({ select: () => ({ eq: (c: string, v: string) => {
      const base = { maybeSingle: async () => ({ data: t === "crm_file_requests" ? { id: REQ, opportunity_id: OPP, label: "Client brief", kind: o.reqKind ?? "client_brief", state: "awaiting_client", file_id: o.reqFileId ?? null, revision: o.reqRevision ?? 1 } : null, error: null }),
        eq: () => ({ is: async () => ({ data: [...records].map(([k, name]) => ({ id: `f-${k}`, original_name: name, size_bytes: 5, purpose: "brief", label: null, uploaded_by: recordedBy.get(k) ?? "u-1" })), error: null }) }) };
      void c; void v; return base;
    } }) }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "file_cloud_enabled") return o.cloudOn === "error" ? { data: null, error: { message: "x" } } : { data: o.cloudOn ?? true, error: null };
      if (fn === "file_integration_config_ok") return { data: o.configOk ?? true, error: null };
      if (fn === "crm_file_request_save") { saves.push(args); return { data: REQ, error: null }; }
      if (fn === "crm_cloud_file_open") { const it = pinned.item; return { data: { opportunity_id: OPP, name: it?.name, drive_ref: drive.driveId, item_id: it?.id, revision: it?.versionId }, error: null }; }
      return { data: null, error: null };
    },
  };
  const adm = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "crm_cloud_file_record") { const k = `${args.p_item}/${args.p_revision}`; records.set(k, String(args.p_name)); return { data: k, error: null }; }
      return { data: null, error: null };
    },
    storage: { from: () => { storageCalls.push("storage.from"); return { upload: async () => { storageCalls.push("upload"); return { error: null }; } }; } },
  };
  const rt: Runtime = { deps: { enabled: true, port: drive, store: store as never, rootFolderId: "root", driveId: drive.driveId, protectedRootId: drive.protectedRootId }, label: "Test", test: true, maxBytes: 1000, rootFolderId: "root", refs: { tenant: "t-1", site: "s-1", drive: drive.driveId, workingRoot: "root", protectedRoot: drive.protectedRootId } };
  state.runtime = rt; state.client = client; state.admin = adm;
  return { drive, ws, store, pinned, rpcs, records, recordedBy, saves, storageCalls, client, adm };
}
beforeEach(() => { state.runtime = null; state.client = null; state.admin = null; state.rtCalls = 0; });
const BYTES = new Uint8Array([1, 2, 3, 4, 5]);

describe("gates: nothing touches the cloud until environment, pilot, company cloud switch, rights and workspace agree", () => {
  const runs: [string, () => Promise<unknown>][] = [
    ["start upload", () => startEnquiryUpload({ opportunityId: OPP, name: "a.pdf", purpose: "brief" })],
    ["register", () => registerEnquiryUpload({ opportunityId: OPP, name: "a.pdf", purpose: "brief" })],
    ["list", () => listEnquiryMicrosoftFiles(OPP)],
    ["select", () => selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: "i", versionId: "v" })],
  ];
  it.each(runs)("%s: environment OFF", async (_n, run) => { await world(); state.runtime = { off: true, reason: "off" }; expect(await run()).toMatchObject({ ok: false, off: true }); });
  it.each(runs)("%s: not enrolled (pilot answer off): zero cloud operations", async (_n, run) => { const w = await world({ enabled: false }); expect(await run()).toMatchObject({ ok: false, off: true }); expect(w.drive.requests).toEqual([]); });
  it.each(runs)("%s: company cloud switch OFF: refused with no silent fallback, zero cloud operations", async (_n, run) => { const w = await world({ cloudOn: false }); const r = await run() as { ok: boolean; message: string; off?: boolean }; expect(r).toMatchObject({ ok: false, off: true }); expect(r.message).toMatch(/not switched on/); expect(w.drive.requests).toEqual([]); expect(w.storageCalls).toEqual([]); });
  it.each(runs)("%s: a failed read of the cloud switch is 'could not be checked', never off", async (_n, run) => { const w = await world({ cloudOn: "error" }); const r = await run() as { ok: boolean; message: string; off?: boolean }; expect(r.ok).toBe(false); expect(r.off).toBeUndefined(); expect(r.message).toMatch(/could not be checked/); expect(w.drive.requests).toEqual([]); });
  it.each(runs)("%s: wrong company / other site (workspace belongs elsewhere): refused, zero cloud operations", async (_n, run) => { const w = await world({ wsThrows: true }); expect(await run()).toMatchObject({ ok: false }); expect(w.drive.requests).toEqual([]); });
  it.each(runs.filter(([n]) => n !== "list"))("%s: a reader without management rights is refused before any cloud call", async (_n, run) => { const w = await world({ authority: "read" }); expect(await run()).toMatchObject({ ok: false }); expect(w.drive.requests).toEqual([]); });
  it("mode: off keeps the existing Supabase path; on gives 'reference'; a failed read is 'failed'", async () => {
    await world({ cloudOn: false }); expect(await getEnquiryCloudMode(OPP)).toMatchObject({ mode: "off" });
    await world({ enabled: false }); expect(await getEnquiryCloudMode(OPP)).toMatchObject({ mode: "off" });
    await world({ cloudOn: "error" }); expect(await getEnquiryCloudMode(OPP)).toMatchObject({ mode: "failed" });
    await world(); expect(await getEnquiryCloudMode(OPP)).toEqual({ mode: "reference", canAdd: true });
  });
});

describe("commercial originals are never Microsoft-managed", () => {
  it.each(["purchase_order", "proposal", "authorised_email", "quotation", "pricing"])("%s upload is refused before anything else", async (purpose) => {
    const w = await world(); const r = await startEnquiryUpload({ opportunityId: OPP, name: "a.pdf", purpose: purpose as never });
    expect(r).toMatchObject({ ok: false, code: "commercial" }); expect(w.drive.requests).toEqual([]); expect(w.rpcs).toEqual([]);
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "a.pdf", purpose: purpose as never })).toMatchObject({ ok: false, code: "commercial" });
  });
  it("a purchase-order checklist row cannot take a Microsoft file; nothing is recorded", async () => {
    const w = await world({ reqKind: "purchase_order" }); const it = w.drive.put(w.ws.rootItemId, "po.pdf", BYTES);
    expect(await selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: it.id, versionId: it.versionId! })).toMatchObject({ ok: false, code: "commercial" });
    expect(w.records.size).toBe(0);
  });
  it("unknown purpose and refused file types are refused", async () => {
    const w = await world();
    expect(await startEnquiryUpload({ opportunityId: OPP, name: "a.pdf", purpose: "whatever" as never })).toMatchObject({ ok: false });
    expect(await startEnquiryUpload({ opportunityId: OPP, name: "run.exe", purpose: "other" })).toMatchObject({ ok: false, code: "name" });
    expect(w.drive.requests).toEqual([]);
  });
});

describe("direct upload then register: no bytes through the server, no Supabase storage", () => {
  it("start returns a direct session, the browser PUTs, register records the exact revision", async () => {
    const w = await world();
    const s = await startEnquiryUpload({ opportunityId: OPP, name: "site plan.pdf", purpose: "brief" });
    expect(s).toMatchObject({ ok: true }); const sess = (s as { session: { address: string } }).session;
    const put = await w.drive.handleUploadRequest("PUT", sess.address, { "Content-Range": "bytes 0-4/5" }, BYTES);
    expect(put.status).toBe(201);
    const r = await registerEnquiryUpload({ opportunityId: OPP, name: "site plan.pdf", sizeBytes: 5, itemId: String(put.json!.id), startedAt: (s as { startedAt: string }).startedAt, purpose: "brief", label: "Client brief" });
    expect(r).toMatchObject({ ok: true, name: "site plan.pdf", sizeBytes: 5 });
    const rec = w.rpcs.find((x) => x.fn === "crm_cloud_file_record")!.args;
    expect(rec).toMatchObject({ p_purpose: "brief", p_origin: "uploaded", p_workspace: "ws-1", p_actor: "u-1" });
    expect(w.drive.bytesRelayedThroughServer).toBe(0); expect(w.drive.directUploadBytes).toBe(5);
    expect(w.storageCalls).toEqual([]);
    expect(w.drive.requests).not.toContain("readVersion");
    expect(JSON.stringify(w.rpcs)).not.toContain("fake-upload");                       // the address is never sent to the database
  });
  it("a duplicate name is refused with a suggested alternative; nothing is overwritten", async () => {
    const w = await world(); w.drive.put(w.ws.rootItemId, "a.pdf", BYTES);
    const r = await startEnquiryUpload({ opportunityId: OPP, name: "A.pdf", purpose: "other" }) as { ok: boolean; code?: string; suggestedName?: string };
    expect(r).toMatchObject({ ok: false, code: "name_conflict", suggestedName: "A (2).pdf" }); expect(w.drive.stop("createUploadSession")).toBe(0);
  });
  it("register refuses a missing file, an ambiguous name, and never trusts a client item id", async () => {
    const w = await world();
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "none.pdf", sizeBytes: 5, purpose: "brief" })).toMatchObject({ ok: false, code: "unconfirmed" });
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "none.pdf", sizeBytes: 5, itemId: "ghost", purpose: "brief" })).toMatchObject({ ok: false, code: "not_found" });
    w.drive.put(w.ws.rootItemId, "dup.pdf", BYTES); w.drive.put(w.ws.rootItemId, "dup.pdf", BYTES, { id: "second" });
    const dups = await registerEnquiryUpload({ opportunityId: OPP, name: "dup.pdf", sizeBytes: 5, purpose: "brief" }) as { ok: boolean; code?: string; candidates?: unknown[] };
    expect(dups).toMatchObject({ ok: false, code: "unconfirmed" }); expect(dups.candidates).toHaveLength(2);
    expect(w.records.size).toBe(0);
  });
});

describe("select by reference: checklist integrity, no copy", () => {
  it("records the exact revision and marks the row Received; no byte is read and no storage object made", async () => {
    const w = await world(); const it = w.drive.put(w.ws.rootItemId, "brief.pdf", BYTES);
    const r = await selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: it.id, versionId: it.versionId! });
    expect(r).toMatchObject({ ok: true });
    expect(w.rpcs.find((x) => x.fn === "crm_cloud_file_record")!.args).toMatchObject({ p_origin: "selected", p_purpose: "brief", p_revision: it.versionId, p_label: "Client brief" });
    expect(w.saves).toEqual([expect.objectContaining({ p_state: "received", p_expected_revision: 1 })]);
    expect(w.drive.bytesRelayedThroughServer).toBe(0); expect(w.drive.stop("readVersion")).toBe(0); expect(w.storageCalls).toEqual([]);
    expect(w.rpcs.map((x) => x.fn)).not.toContain("crm_create_upload_intent");
  });
  it("a drawing row records purpose 'other'", async () => {
    const w = await world({ reqKind: "technical_drawing" }); const it = w.drive.put(w.ws.rootItemId, "d.dwg", BYTES);
    expect(await selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: it.id, versionId: it.versionId! })).toMatchObject({ ok: true });
    expect(w.rpcs.find((x) => x.fn === "crm_cloud_file_record")!.args.p_purpose).toBe("other");
  });
  it("a stale screen (row revision moved), a changed file, a moved-out file and a foreign-drive file record nothing", async () => {
    const w = await world({ reqRevision: 2 }); const it = w.drive.put(w.ws.rootItemId, "brief.pdf", BYTES);
    expect(await selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: it.id, versionId: it.versionId! })).toMatchObject({ ok: false, message: expect.stringContaining("changed by someone else") });
    const w2 = await world(); const it2 = w2.drive.put(w2.ws.rootItemId, "b.pdf", BYTES); w2.drive.edit(it2.id, new Uint8Array([9, 9]));
    expect(await selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: it2.id, versionId: it2.versionId! })).toMatchObject({ ok: false, message: expect.stringContaining("changed") });
    const w3 = await world(); const out = w3.drive.put("root", "elsewhere.pdf", BYTES);
    expect(await selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: out.id, versionId: out.versionId! })).toMatchObject({ ok: false, message: expect.stringContaining("not in this enquiry's folder") });
    const w4 = await world(); const f = w4.drive.put(w4.ws.rootItemId, "f.pdf", BYTES, { foreignDrive: true });
    expect(await selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: f.id, versionId: f.versionId! })).toMatchObject({ ok: false });
    for (const x of [w, w2, w3, w4]) expect(x.records.size).toBe(0);
  });
  it("a refused file type cannot be attached", async () => {
    const w = await world(); const it = w.drive.put(w.ws.rootItemId, "x.exe", BYTES);
    expect(await selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: it.id, versionId: it.versionId! })).toMatchObject({ ok: false });
    expect(w.records.size).toBe(0);
  });
  it("list shows what is recorded and what is selectable, read-only", async () => {
    const w = await world(); w.drive.put(w.ws.rootItemId, "a.pdf", BYTES); w.drive.put(w.ws.rootItemId, "bad.exe", BYTES);
    const r = await listEnquiryMicrosoftFiles(OPP) as { ok: boolean; available: { name: string }[] };
    expect(r.ok).toBe(true); expect(r.available.map((a) => a.name)).toEqual(["a.pdf"]); expect(w.drive.stop("createUploadSession")).toBe(0);
  });
});

describe("open / download on demand", () => {
  it("returns a short-lived address once and relays no bytes; a changed revision is refused", async () => {
    const w = await world(); const it = w.drive.put(w.ws.rootItemId, "a.pdf", BYTES); w.pinned.item = { ...it };
    const r = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; address: string };
    expect(r.ok).toBe(true); expect(r.address).toMatch(/^https:\/\//); expect(w.drive.bytesRelayedThroughServer).toBe(0);
    expect(w.rpcs.some((x) => JSON.stringify(x).includes(r.address))).toBe(false);          // never persisted
    w.drive.edit(it.id, new Uint8Array([7]));
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false });
  });
  it("cloud switched off at open time is refused without any cloud call", async () => {
    const w = await world({ cloudOn: false }); w.pinned.item = { ...w.drive.put(w.ws.rootItemId, "a.pdf", BYTES) }; w.drive.requests.length = 0;
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false, off: true }); expect(w.drive.requests).toEqual([]);
  });
});

describe("handover: a cleared Microsoft input opens only as the exact cleared revision", () => {
  async function handover(access: Record<string, unknown> | { error: string }) {
    const w = await world();
    const it = w.drive.put(w.ws.rootItemId, "brief.pdf", BYTES);
    const c = w.client as unknown as { rpc: (fn: string, a: Record<string, unknown>) => Promise<unknown> }; const rpc = c.rpc;
    c.rpc = async (fn: string, a: Record<string, unknown>) => fn === "proj_handover_input_access" ? ("error" in access ? { data: null, error: { message: access.error } } : { data: { kind: "cloud", name: "brief.pdf", drive_ref: w.drive.driveId, item_id: it.id, revision: it.versionId, ...access }, error: null }) : rpc(fn, a);
    const rows: Record<string, unknown> = { crm_handover_inputs: { opportunity_id: OPP, company_id: "co", file_id: "f-1" }, crm_files: { cloud_workspace_id: "ws-1" },
      file_workspaces: { id: "ws-1", root_item_id: w.ws.rootItemId, drive_ref: w.drive.driveId, tenant_ref: "t-1", site_ref: "s-1", path_key: "Sales/2027/UAE-1", scope_kind: "enquiry", scope_id: OPP } };
    (w.adm as unknown as { from: unknown }).from = (t: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: rows[t] ?? null, error: null }) }) }) });
    return { w, it };
  }
  it("opens through the app: an address for that revision, no relay", async () => {
    const { w } = await handover({}); const r = await openHandoverMicrosoftInput(INP, true);
    expect(r.error).toBeNull(); expect(r.url).toMatch(/^https:\/\//); expect(w.drive.bytesRelayedThroughServer).toBe(0); expect(w.storageCalls).toEqual([]);
  });
  it("a changed revision needs new clearance: refused at open", async () => {
    const { w, it } = await handover({}); w.drive.edit(it.id, new Uint8Array([1, 1]));
    expect(await openHandoverMicrosoftInput(INP, true)).toMatchObject({ url: null, error: expect.stringContaining("Ask Sales to clear") }); expect(w.drive.stop("downloadAddress")).toBe(0);
  });
  it("the database refusing (clearance revoked, cloud off, not a listed person) stops everything before any cloud call", async () => {
    const { w } = await handover({ error: "23514: This file is no longer available to the project" }); w.drive.requests.length = 0;
    expect(await openHandoverMicrosoftInput(INP, true)).toMatchObject({ url: null, error: "This file is no longer available to the project" }); expect(w.drive.requests).toEqual([]);
  });
  it("a file moved out of the Sales working area, or in another library, is not opened", async () => {
    const { w, it } = await handover({});
    expect(await openHandoverMicrosoftInput(INP, true)).toMatchObject({ url: expect.stringMatching(/^https/) });
    w.drive.move(it.id, w.drive.protectedRootId);
    expect(await openHandoverMicrosoftInput(INP, true)).toMatchObject({ url: null });
    const h2 = await handover({ drive_ref: "other-drive" }); expect(await openHandoverMicrosoftInput(INP, true)).toMatchObject({ url: null, error: expect.stringMatching(/configured Microsoft library|not recorded against/) }); expect(h2.w.drive.stop("downloadAddress")).toBe(0);
  });
});

describe("R2: Sales and handover addresses are bound to the recorded revision", () => {
  it("edit during issuance is refused for a Sales open", async () => {
    const w = await world(); const it = w.drive.put(w.ws.rootItemId, "a.pdf", BYTES); w.pinned.item = { ...it };
    w.drive.duringIssue = (id) => { w.drive.duringIssue = null; w.drive.edit(id, new Uint8Array([9, 9])); };
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false });
  });
  it("a Sales open carries the temporary-address notice", async () => {
    const w = await world(); const it = w.drive.put(w.ws.rootItemId, "a.pdf", BYTES); w.pinned.item = { ...it };
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: true, notice: expect.stringMatching(/temporary address/) });
  });
});

describe("R2: Sales upload registration needs the receipt; one file per checklist slot", () => {
  it("B finishes first with the same name and size, A is interrupted: A never registers B's file", async () => {
    const w = await world();
    const a = await startEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", purpose: "brief" }) as { ok: true; session: { address: string } };
    const b = await startEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", purpose: "brief" }) as { ok: true; session: { address: string } };
    expect((await w.drive.handleUploadRequest("PUT", b.session.address, { "Content-Range": "bytes 0-4/5" }, BYTES)).status).toBe(201);
    expect((await w.drive.handleUploadRequest("PUT", a.session.address, { "Content-Range": "bytes 0-4/5" }, new Uint8Array([9, 9, 9, 9, 9]))).status).toBe(409);
    const r = await registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief" });
    expect(r).toMatchObject({ ok: false, code: "unconfirmed" }); expect(w.records.size).toBe(0); expect(w.rpcs.some((x) => x.fn === "crm_cloud_file_record")).toBe(false);
    expect(w.saves).toEqual([]);                                                                // no checklist row was completed
    expect(w.drive.stop("createUploadSession")).toBe(2);                                        // nothing was re-sent
  });
  it("an item another person already recorded is refused even with its id", async () => {
    const w = await world(); const it = w.drive.put(w.ws.rootItemId, "p.pdf", BYTES);
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "p.pdf", sizeBytes: 5, itemId: it.id, purpose: "brief" })).toMatchObject({ ok: true });
    w.recordedBy.set(`${it.id}/${it.versionId}`, "u-2");
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "p.pdf", sizeBytes: 5, itemId: it.id, purpose: "brief" })).toMatchObject({ ok: false, code: "recorded_by_other" });
  });
  it("receipt checks: wrong size, wrong folder and an older file are refused", async () => {
    const w = await world(); const it = w.drive.put(w.ws.rootItemId, "p.pdf", BYTES); const other = w.drive.put(w.drive.protectedRootId, "p.pdf", BYTES);
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "p.pdf", sizeBytes: 6, itemId: it.id, purpose: "brief" })).toMatchObject({ ok: false, code: "size_differs" });
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "p.pdf", sizeBytes: 5, itemId: other.id, purpose: "brief" })).toMatchObject({ ok: false, code: "refused" });
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "p.pdf", sizeBytes: 5, itemId: it.id, startedAt: "2027-06-01T00:00:00Z", purpose: "brief" })).toMatchObject({ ok: false, code: "stale" });
    expect(w.records.size).toBe(0);
  });
  it("a checklist row that already holds a file cannot take a second one", async () => {
    const w = await world({ reqFileId: "11111111-1111-4111-8111-111111111111" }); const it = w.drive.put(w.ws.rootItemId, "b.pdf", BYTES);
    const r = await selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: it.id, versionId: it.versionId! });
    expect(r).toMatchObject({ ok: false, code: "slot_full" }); expect(w.saves).toEqual([]); expect(w.records.size).toBe(0);
  });
});

describe("R2: handover open proves the record binding and the approved configuration before any Microsoft read", () => {
  async function ho(access: Record<string, unknown> = {}, o: Parameters<typeof world>[0] = {}) {
    const w = await world(o); const it = w.drive.put(w.ws.rootItemId, "brief.pdf", BYTES);
    const c = w.client as unknown as { rpc: (fn: string, a: Record<string, unknown>) => Promise<unknown> }; const rpc = c.rpc;
    c.rpc = async (fn: string, a: Record<string, unknown>) => fn === "proj_handover_input_access" ? { data: { kind: "cloud", name: "brief.pdf", tenant_ref: "t-1", site_ref: "s-1", drive_ref: w.drive.driveId, item_id: it.id, revision: it.versionId, ...access }, error: null } : rpc(fn, a);
    const rows: Record<string, unknown> = { crm_handover_inputs: { opportunity_id: OPP, company_id: "co", file_id: "f-1" }, crm_files: { cloud_workspace_id: "ws-1" },
      file_workspaces: { id: "ws-1", root_item_id: w.ws.rootItemId, drive_ref: w.drive.driveId, tenant_ref: "t-1", site_ref: "s-1", path_key: "Sales/2027/UAE-1", scope_kind: "enquiry", scope_id: OPP } };
    (w.adm as unknown as { from: unknown }).from = (t: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: rows[t] ?? null, error: null }) }) }) });
    return { w, it, rows };
  }
  it("a handover file moved into ANOTHER enquiry's folder under Working is refused (the original record binding)", async () => {
    const { w, it } = await ho(); const other = await w.drive.ensureFolder((await w.drive.getItem(w.ws.rootItemId))!.parentId!, "UAE-2");
    w.drive.move(it.id, other.id);
    expect(await openHandoverMicrosoftInput(INP, true)).toMatchObject({ url: null, error: expect.stringMatching(/no longer in the Sales working folder|enquiry/) });
  });
  it("a workspace moved outside Working is refused even with the file still inside it", async () => {
    const { w } = await ho(); w.drive.move(w.ws.rootItemId, w.drive.protectedRootId);
    expect(await openHandoverMicrosoftInput(INP, true)).toMatchObject({ url: null });
    expect(w.drive.stop("issueBoundAddress")).toBe(0);
  });
  it("an approved configuration that differs from the configured one, or a record in another site, makes ZERO Microsoft calls", async () => {
    const a = await ho({}, { configOk: false }); a.w.drive.requests.length = 0;
    expect(await openHandoverMicrosoftInput(INP, true)).toMatchObject({ url: null, error: expect.stringMatching(/approved/i) }); expect(a.w.drive.requests).toEqual([]);
    const b = await ho({ site_ref: "another-site" }); b.w.drive.requests.length = 0;
    expect(await openHandoverMicrosoftInput(INP, true)).toMatchObject({ url: null }); expect(b.w.drive.requests).toEqual([]);
  });
  it("a project reviewer who is not on the enquiry's pilot list still opens the cleared file (the narrow handover access is kept)", async () => {
    const { w } = await ho({}, { enabled: false });
    const r = await openHandoverMicrosoftInput(INP, true); expect(r.error).toBeNull(); expect(r.url).toMatch(/^https:/); expect(w.drive.bytesRelayedThroughServer).toBe(0);
  });
});
