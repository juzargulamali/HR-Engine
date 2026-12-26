vi.mock("server-only", () => ({}));
import { attentionLine, fileUseOf, workingFileStatus } from "@/lib/crm/working-file-status";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDrive } from "@/lib/m365/fake";
import { CloudError } from "@/lib/m365/types";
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
import { getEnquiryCloudMode, listEnquiryMicrosoftFiles, openEnquiryMicrosoftFile, registerEnquiryUpload, selectEnquiryMicrosoftFile, selectEnquiryFileReference, startEnquiryUpload, openHandoverMicrosoftInput } from "./crmCloudFiles";

const OPP = "00000000-0000-4000-8000-000000000011", REQ = "00000000-0000-4000-8000-000000000012", FILE = "00000000-0000-4000-8000-000000000013", INP = "00000000-0000-4000-8000-000000000014";
type W = Awaited<ReturnType<typeof world>>;
async function world(o: { /** INT-4: the purpose crm_cloud_file_open reports; the checklist rows linking the file; false = the trusted classifier connection cannot read */ filePurpose?: string; linkedRows?: number | "unreadable"; classify?: boolean; enabled?: boolean; cloudOn?: boolean | "error"; authority?: "provision" | "read" | null; wsThrows?: boolean; reqKind?: string; reqRevision?: number; reqFileId?: string | null; recordPurpose?: string | "error"; reqState?: string; configOk?: boolean } = {}) {
  const drive = new FakeDrive();
  let p = "root"; for (const seg of ["Sales", "2027", "UAE-1"]) p = (await drive.ensureFolder(p, seg)).id;
  drive.requests.length = 0;
  const ws = { id: "ws-1", driveRef: drive.driveId, rootItemId: p, pathKey: "Sales/2027/UAE-1" };
  const store = {
    isEnabled: async () => o.enabled ?? true, authority: async () => (o.authority === undefined ? "provision" : o.authority),
    getWorkspace: async () => { if (o.wsThrows) throw new IncompatibleScope(); return ws; }, recordItem: async () => undefined,
  };
  const rpcs: { fn: string; args: Record<string, unknown> }[] = []; const records = new Map<string, string>(); const saves: Record<string, unknown>[] = [];
  const recordedBy = new Map<string, string>(); const origins = new Map<string, string>(); const purposes = new Map<string, string>(); const labels = new Map<string, string | null>(); const storageCalls: string[] = []; const pinned: { item: { id: string; name: string; versionId: string | null } | null } = { item: null };
  let actorId = "u-1"; let slot: string | null = o.reqFileId ?? null; let rev = o.reqRevision ?? 1;   // the checklist row, as the database holds it (compare-and-swap on the revision)
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: actorId } } }) },
    from: (t: string) => ({ select: () => ({ eq: (c: string, v: string) => {
      const base = { maybeSingle: async () => ({ data: t === "crm_file_requests" ? { id: REQ, opportunity_id: OPP, label: "Client brief", kind: o.reqKind ?? "client_brief", state: o.reqState ?? "awaiting_client", file_id: slot, revision: rev } : t === "crm_files" ? (o.recordPurpose === "error" ? null : { purpose: o.recordPurpose ?? purposes.get(String(v)) ?? "brief", cloud_origin: origins.get(String(v)) ?? null }) : null, error: null }),
        eq: () => ({ is: async () => ({ data: [...records].map(([k, name]) => ({ id: `f-${k}`, original_name: name, size_bytes: 5, purpose: "brief", label: null, uploaded_by: recordedBy.get(k) ?? "u-1" })), error: null }) }) };
      void c; void v; return base;
    } }) }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "fm1_container_state") return { data: "legacy", error: null };   // a genuine legacy workspace (an unanswered question is "unavailable", never legacy)
      if (fn === "file_cloud_enabled") return o.cloudOn === "error" ? { data: null, error: { message: "x" } } : { data: o.cloudOn ?? true, error: null };
      if (fn === "file_integration_config_ok") return { data: o.configOk ?? true, error: null };
      if (fn === "crm_file_request_save") { if (Number(args.p_expected_revision) !== rev) return { data: null, error: { message: "23514: This document was changed by someone else. The latest version is shown; check it and try again." } }; rev += 1; slot = String(args.p_file_id ?? "") || null; saves.push(args); return { data: REQ, error: null }; }
      if (fn === "crm_cloud_file_open") { const it = pinned.item; return { data: { opportunity_id: OPP, name: it?.name, drive_ref: drive.driveId, item_id: it?.id, revision: it?.versionId, purpose: o.filePurpose }, error: null }; }
      return { data: null, error: null };
    },
  };
  const adm = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "crm_cloud_file_record") { const k = `${args.p_item}/${args.p_revision}`; if (!records.has(k)) { origins.set(k, String(args.p_origin)); purposes.set(k, String(args.p_purpose)); labels.set(k, (args.p_label as string | null) ?? null); } records.set(k, String(args.p_name)); return { data: k, error: null }; }
      return { data: null, error: null };
    },
    ...(o.classify ? { from: (t: string) => ({ select: () => ({ eq: async () => (t === "crm_file_requests" ? (o.linkedRows === "unreadable" ? { data: null, error: { message: "x" } } : { data: Array.from({ length: Number(o.linkedRows ?? 0) }, () => ({ id: "r" })), error: null }) : { data: [], error: null }) }) }) } : {}),
    storage: { from: () => { storageCalls.push("storage.from"); return { upload: async () => { storageCalls.push("upload"); return { error: null }; } }; } },
  };
  const rt: Runtime = { deps: { enabled: true, port: drive, store: store as never, rootFolderId: "root", driveId: drive.driveId, protectedRootId: drive.protectedRootId }, label: "Test", test: true, maxBytes: 1000, rootFolderId: "root", refs: { tenant: "t-1", site: "s-1", drive: drive.driveId, workingRoot: "root", protectedRoot: drive.protectedRootId } };
  state.runtime = rt; state.client = client; state.admin = adm;
  return { as: (a: string) => { actorId = a; }, origins, purposes, labels, drive, ws, store, pinned, rpcs, records, recordedBy, saves, storageCalls, client, adm };
}
beforeEach(() => { state.runtime = null; state.client = null; state.admin = null; state.rtCalls = 0; });
const BYTES = new Uint8Array([1, 2, 3, 4, 5]);

describe("gates: nothing touches the cloud until environment, pilot, company cloud switch, rights and workspace agree", () => {
  const runs: [string, () => Promise<unknown>][] = [
    ["start upload", () => startEnquiryUpload({ opportunityId: OPP, name: "a.pdf", sizeBytes: 5, purpose: "brief" })],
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
    const w = await world(); const r = await startEnquiryUpload({ opportunityId: OPP, name: "a.pdf", sizeBytes: 5, purpose: purpose as never });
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
    expect(await startEnquiryUpload({ opportunityId: OPP, name: "a.pdf", sizeBytes: 5, purpose: "whatever" as never })).toMatchObject({ ok: false });
    expect(await startEnquiryUpload({ opportunityId: OPP, name: "run.exe", sizeBytes: 5, purpose: "other" })).toMatchObject({ ok: false, code: "name" });
    expect(w.drive.requests).toEqual([]);
  });
});

describe("direct upload then register: no bytes through the server, no Supabase storage", () => {
  it("start returns a direct session, the browser PUTs, register records the exact revision", async () => {
    const w = await world();
    const s = await startEnquiryUpload({ opportunityId: OPP, name: "site plan.pdf", sizeBytes: 5, purpose: "brief" });
    expect(s).toMatchObject({ ok: true }); const sess = (s as { session: { address: string } }).session;
    const put = await w.drive.handleUploadRequest("PUT", sess.address, { "Content-Range": "bytes 0-4/5" }, BYTES);
    expect(put.status).toBe(201);
    const r = await registerEnquiryUpload({ opportunityId: OPP, name: "site plan.pdf", sizeBytes: 5, itemId: String(put.json!.id), etag: String(put.json!.eTag), ctag: String(put.json!.cTag), attempt: (s as { attempt: string }).attempt, purpose: "brief", label: "Client brief" });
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
    const r = await startEnquiryUpload({ opportunityId: OPP, name: "A.pdf", sizeBytes: 5, purpose: "other" }) as { ok: boolean; code?: string; suggestedName?: string };
    expect(r).toMatchObject({ ok: false, code: "name_conflict", suggestedName: "A (2).pdf" }); expect(w.drive.stop("createUploadSession")).toBe(0);
  });
  it("register refuses a missing file, an ambiguous name, and never trusts a client item id", async () => {
    const w = await world();
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "none.pdf", sizeBytes: 5, purpose: "brief" })).toMatchObject({ ok: false, code: "unconfirmed" });
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "none.pdf", sizeBytes: 5, itemId: "ghost", purpose: "brief" })).toMatchObject({ ok: false, code: "unconfirmed" });   // a client-made id with no attempt proves nothing
    const g = await up(w, "ghost.pdf"); w.drive.remove(g.rc.itemId);
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "ghost.pdf", sizeBytes: 5, purpose: "brief", ...g.rc })).toMatchObject({ ok: false, code: "not_found" });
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

describe("INT-4: standalone working files open the latest saved content; recorded documents keep their exact revision", () => {
  const bytes2 = new Uint8Array([9, 9, 9, 9, 9, 9]);
  const setup = async (o: Parameters<typeof world>[0] = {}) => { const w = await world({ classify: true, filePurpose: "other", ...o }); const it = w.drive.put(w.ws.rootItemId, "site plan.pdf", BYTES); w.pinned.item = { ...it }; return { w, it }; };
  const get = async (w: W, r: { address?: string }) => w.drive.handleDownloadRequest(r.address!).bytes;
  it("same-item edit: opens the NEW content, same item id, nothing relinked, nothing written, no bytes relayed; Download is the same rule", async () => {
    const { w, it } = await setup(); w.drive.edit(it.id, bytes2); w.rpcs.length = 0;
    const r = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; address: string; version: string; notice: string; newerThanRecorded: boolean };
    expect(r).toMatchObject({ ok: true, version: "latest", newerThanRecorded: true }); expect(r.notice).toMatch(/latest saved version/);
    expect(await get(w, r)).toEqual(bytes2); expect(w.drive.bytesRelayedThroughServer).toBe(0);
    expect(w.rpcs.every((x) => x.fn === "crm_cloud_file_open" || x.fn === "file_cloud_enabled" || x.fn === "file_integration_config_ok" || x.fn === "fm1_container_state")).toBe(true);   // no record, no save, no relink
    expect(w.records.size).toBe(0); expect(w.saves).toEqual([]); expect(w.storageCalls).toEqual([]);          // zero Supabase Storage requests
  });
  it("an unchanged file opens too (no 'newer' note)", async () => { const { w } = await setup(); const r = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; notice: string; newerThanRecorded: boolean }; expect(r).toMatchObject({ ok: true, newerThanRecorded: false }); expect(r.notice).not.toMatch(/latest saved/); void w; });
  it("rename: the same item opens under its new name", async () => { const { w, it } = await setup(); w.drive.rename(it.id, "renamed plan.pdf"); expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: true, name: "renamed plan.pdf" }); });
  it("a DIFFERENT item with the same name is never used: the recorded item is gone, so the file is missing (identity, not name)", async () => {
    const { w, it } = await setup(); w.drive.remove(it.id); const copy = w.drive.put(w.ws.rootItemId, "site plan.pdf", bytes2); const issued = w.drive.requests.length;
    const r = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; message: string };
    expect(r.ok).toBe(false); expect(r.message).toMatch(/missing in Microsoft/); expect(r.message).toMatch(/never by name/);
    expect(w.drive.requests.slice(issued)).not.toContain("issueBoundAddress"); void copy;
  });
  it("moved inside the enquiry's folder: still the same item, opens; moved OUT of the folder: refused", async () => {
    const { w, it } = await setup(); const sub = await w.drive.ensureFolder(w.ws.rootItemId, "Drawings"); await w.drive.moveItem(it.id, sub.id);
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: true });
    const out = await w.drive.ensureFolder("root", "Elsewhere"); await w.drive.moveItem(it.id, out.id);
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false, message: expect.stringMatching(/no longer in the enquiry's folder/) });
  });
  it("lost access or a failed read at the folder check: nothing is opened and no address is issued (the item-level wording is proved in boundOpen.latest.test.ts)", async () => {
    const { w } = await setup(); const real = w.drive.getItem.bind(w.drive); w.drive.getItem = async () => { throw new CloudError("forbidden", "getItem"); };
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false }); expect(w.drive.requests).not.toContain("issueBoundAddress");
    w.drive.getItem = real; w.drive.failNext({ op: "getItem", kind: "unavailable", times: 3 });
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false }); expect(w.drive.requests).not.toContain("issueBoundAddress"); expect(w.storageCalls).toEqual([]);   // failures use no Storage either
  });
  it("another library or company: refused before an address is issued", async () => {
    const { w } = await setup(); ((state.runtime as { deps: { driveId: string } }).deps).driveId = "another-drive";
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false }); expect(w.drive.requests).not.toContain("issueBoundAddress");
  });
  it("edited DURING the address issue: looked at again and opens the newest; edited every time: refused as busy", async () => {
    const { w } = await setup(); w.drive.duringIssue = (id) => { w.drive.duringIssue = null; w.drive.edit(id, bytes2); };
    const r = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; address: string }; expect(r.ok).toBe(true); expect(await get(w, r)).toEqual(bytes2);
    let n = 0; w.drive.duringIssue = (id) => { w.drive.edit(id, new Uint8Array([n++, 1])); };
    expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false, message: expect.stringMatching(/kept changing/) });
  });
  describe("FC-1: the whole canonical workspace is proved at the point of use, before AND after the address is issued (same rule as Projects)", () => {
    const moveFolder = async (w: W) => { const other = await w.drive.ensureFolder("root", "Archive"); await w.drive.moveItem(w.ws.rootItemId, other.id); };
    it.each([["ordinary file (latest content)", {}], ["checklist document (recorded revision)", { linkedRows: 1 }]] as const)("%s: the enquiry folder is moved WHILE the address is issued (the file keeps the same parent folder id): nothing is returned", async (_n, o) => {
      const { w } = await setup(o as never); w.drive.duringIssue = () => { w.drive.duringIssue = null; void moveFolder(w); };
      const r = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; message: string; address?: string };
      expect(r.ok).toBe(false); expect(r.address).toBeUndefined(); expect(r.message).toMatch(/not where it was prepared/); expect(w.records.size).toBe(0); expect(w.saves).toEqual([]); expect(w.storageCalls).toEqual([]);
    });
    it("the folder was already moved before the first look: refused, no address issued", async () => {
      const { w } = await setup(); await moveFolder(w); const issued = w.drive.requests.filter((x) => x === "issueBoundAddress").length;
      expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false, message: expect.stringMatching(/not where it was prepared/) }); expect(w.drive.requests.filter((x) => x === "issueBoundAddress").length).toBe(issued);
    });
    it("a parent of the enquiry folder is renamed during the issue: refused (the recorded canonical path no longer holds)", async () => {
      const { w } = await setup(); const yr = (await w.drive.getItem(w.ws.rootItemId))!.parentId!; w.drive.duringIssue = () => { w.drive.duringIssue = null; w.drive.rename(yr, "2099"); };
      expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: false, message: expect.stringMatching(/not where it was prepared/) });
    });
    it("unreadable ancestry after the address was issued: refused as a retry, never returned, nothing written", async () => {
      const { w } = await setup(); w.drive.duringIssue = () => { w.drive.duringIssue = null; w.drive.failNext({ op: "getItem", kind: "unavailable", times: 20 }); };
      const r = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; message: string; address?: string }; expect(r.ok).toBe(false); expect(r.address).toBeUndefined(); expect(r.message).toMatch(/could not be checked just now|could not be checked/); expect(w.records.size).toBe(0); expect(w.saves).toEqual([]);
    });
    it("stable success: an unmoved enquiry folder still opens (latest content and recorded revision), with no write", async () => {
      const a = await setup(); expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: true, version: "latest" }); expect(a.w.records.size).toBe(0);
      const b = await setup({ linkedRows: 1 } as never); expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: true, version: "recorded" }); expect(b.w.saves).toEqual([]);
    });
  });
  it("a checklist document, a client brief, an unknown purpose, an unreadable classification and no trusted connection ALL keep the exact recorded revision (changed = refused, with the right next step)", async () => {
    for (const [o, msg] of [[{ linkedRows: 1 }, /only the recorded version can be opened.*Nothing was opened.*note beside the file/], [{ filePurpose: "brief" }, /only the recorded version can be opened.*Nothing was opened.*note beside the file/], [{ filePurpose: "something" }, /no longer exactly the version/], [{ linkedRows: "unreadable" as const }, /no longer exactly the version/], [{ classify: false }, /no longer exactly the version/]] as const) {
      const { w, it } = await setup(o as never); w.drive.edit(it.id, bytes2); const before = w.drive.requests.length;
      const r = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; message: string }; expect(r.ok).toBe(false); expect(r.message).toMatch(msg); expect(r.message).not.toMatch(/Add latest file|on its row|checklist row/); expect(w.drive.requests.slice(before)).not.toContain("issueBoundAddress");
    }
  });
  it("INT-4 version guidance: when only the PAGE could not classify an ordinary Other file, the server (which reads independently) still delivers the latest version, and the guidance the page shows for that state makes no claim about the version; a genuine server classification failure keeps the strict rule", async () => {
    const { w, it } = await setup(); w.drive.edit(it.id, bytes2);                                          // ordinary Other file, changed to v2 in Microsoft
    const r = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; address: string; version: string; newerThanRecorded: boolean; notice: string }; expect(r.ok).toBe(true); expect(r.version).toBe("latest"); expect(r.newerThanRecorded).toBe(true); expect(await get(w, r)).toEqual(bytes2);
    const page = workingFileStatus("changed", fileUseOf("other", "unconfirmed"), "edit")!.text, check = attentionLine("changed", fileUseOf("other", "unconfirmed"))!;   // what the page and Check now say when the PAGE lookup failed
    for (const t of [page, check]) { expect(t).toMatch(/Changed in Microsoft|changed in Microsoft/); expect(t).not.toMatch(/only as (it was )?recorded|recorded version|opens only/i); expect(t).toMatch(/Reload the page to try again/); }
    const strict = await setup({ classify: false }); strict.w.drive.edit(strict.it.id, bytes2);          // the server itself could not classify: strict, recorded version only, nothing opened
    const s = await openEnquiryMicrosoftFile(FILE) as { ok: boolean; message: string }; expect(s.ok).toBe(false); expect(s.message).toMatch(/Nothing was opened|only the recorded version/); expect(s.message).not.toMatch(/Add latest file|on its row|checklist row/);
  });
  it("a recorded document that has NOT changed still opens through the strict route", async () => { const { w } = await setup({ linkedRows: 1 }); expect(await openEnquiryMicrosoftFile(FILE)).toMatchObject({ ok: true, version: "recorded" }); void w; });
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

/** Start, PUT straight to the session, and return the completion receipt exactly as the browser would hold it. */
async function up(w: W, name: string, bytes: Uint8Array = BYTES) {
  const s = await startEnquiryUpload({ opportunityId: OPP, name, sizeBytes: bytes.length, purpose: "brief" }) as { ok: true; session: { address: string }; attempt: string | null };
  const put = await w.drive.handleUploadRequest("PUT", s.session.address, { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` }, bytes);
  return { s, put, rc: { itemId: String(put.json!.id), etag: String(put.json!.eTag), ctag: String(put.json!.cTag), attempt: s.attempt ?? undefined } };
}

describe("R2: Sales upload registration needs the receipt; one file per checklist slot", () => {
  it("B finishes first with the same name and size, A is interrupted: A never registers B's file", async () => {
    const w = await world();
    const a = await startEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief" }) as { ok: true; session: { address: string } };
    const b = await startEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief" }) as { ok: true; session: { address: string } };
    expect((await w.drive.handleUploadRequest("PUT", b.session.address, { "Content-Range": "bytes 0-4/5" }, BYTES)).status).toBe(201);
    expect((await w.drive.handleUploadRequest("PUT", a.session.address, { "Content-Range": "bytes 0-4/5" }, new Uint8Array([9, 9, 9, 9, 9]))).status).toBe(409);
    const r = await registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief" });
    expect(r).toMatchObject({ ok: false, code: "unconfirmed" }); expect(w.records.size).toBe(0); expect(w.rpcs.some((x) => x.fn === "crm_cloud_file_record")).toBe(false);
    expect(w.saves).toEqual([]);                                                                // no checklist row was completed
    expect(w.drive.stop("createUploadSession")).toBe(2);                                        // nothing was re-sent
  });
  it("an item another person already recorded is refused even with its id", async () => {
    const w = await world(); const u = await up(w, "p.pdf");
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "p.pdf", sizeBytes: 5, purpose: "brief", ...u.rc })).toMatchObject({ ok: true });
    const first = w.rpcs.find((x) => x.fn === "crm_cloud_file_record")!.args; w.recordedBy.set(`${first.p_item}/${first.p_revision}`, "u-2");
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "p.pdf", sizeBytes: 5, purpose: "brief", ...u.rc })).toMatchObject({ ok: false, code: "recorded_by_other" });
  });
  it("receipt checks: wrong size, wrong folder and an older file are refused", async () => {
    const w = await world(); const u = await up(w, "p.pdf"); const other = w.drive.put(w.drive.protectedRootId, "p.pdf", BYTES);
    // size is part of the attempt: a different size is not the attempt's file (unconfirmed), and an item outside the folder is refused even with a valid attempt for the right size
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "p.pdf", sizeBytes: 6, purpose: "brief", ...u.rc })).toMatchObject({ ok: false, code: "unconfirmed" });
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "p.pdf", sizeBytes: 5, purpose: "brief", ...u.rc, itemId: other.id })).toMatchObject({ ok: false, code: "refused" });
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

describe("R3 finding 1: Sales upload registration is bound to the completion revision and to the person who started it", () => {
  const reg = (u: { rc: Record<string, unknown> }, over: Record<string, unknown> = {}) => registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief", ...u.rc, ...over } as never);
  it("completion at v1 then a same-size edit to v2 is not recorded; Check again with the same receipt still refuses", async () => {
    const w = await world(); const u = await up(w, "plan.pdf");
    w.drive.edit(u.rc.itemId, new Uint8Array([7, 7, 7, 7, 7]));                                // same size, new content
    for (let i = 0; i < 2; i++) expect(await reg(u)).toMatchObject({ ok: false, code: "changed" });
    expect(w.records.size).toBe(0); expect(w.rpcs.some((x) => x.fn === "crm_cloud_file_record")).toBe(false);
  });
  it("unchanged content registers, a repeat confirmation names the same revision, and a rename after completion still counts as the same content", async () => {
    const w = await world(); const u = await up(w, "plan.pdf");
    w.drive.rename(u.rc.itemId, "plan.pdf");
    expect(await reg(u)).toMatchObject({ ok: true }); expect(await reg(u)).toMatchObject({ ok: true });
    const recs = w.rpcs.filter((x) => x.fn === "crm_cloud_file_record");
    expect(new Set(recs.map((r) => `${r.args.p_item}/${r.args.p_revision}`)).size).toBe(1);
  });
  it("missing receipt tags, no/forged/expired attempt, another person's attempt or another name never auto-record (explicit selection only)", async () => {
    const w = await world(); const u = await up(w, "plan.pdf");
    for (const over of [{ ctag: undefined, etag: undefined }, { attempt: undefined }, { attempt: "1.2.abc" }, { attempt: String(u.rc.attempt).replace(/.$/, (c) => (c === "0" ? "1" : "0")) }] as Record<string, unknown>[])
      expect(await reg(u, over)).toMatchObject({ ok: false, code: "unconfirmed" });
    w.as("u-2"); expect(await reg(u)).toMatchObject({ ok: false, code: "unconfirmed" });        // two users: B cannot use A's receipt and attempt
    expect(w.records.size).toBe(0); expect(w.rpcs.some((x) => x.fn === "crm_cloud_file_record")).toBe(false);
    w.as("u-1"); expect(await reg(u)).toMatchObject({ ok: true });
  });
  it("a lost reply (no receipt) records nothing and sends nothing again; explicit selection is a separate, fresh check", async () => {
    const w = await world(); const u = await up(w, "plan.pdf");
    const r = await registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief" });
    expect(r).toMatchObject({ ok: false, code: "unconfirmed" }); expect(w.records.size).toBe(0);
    expect(w.drive.stop("createUploadSession")).toBe(1); void u;
  });
});

describe("R3 finding 5: one file per checklist row, and a brief row never shows Received for a file that cannot be handed over", () => {
  const sel = (it: { id: string; versionId: string | null }, over: Record<string, unknown> = {}) => selectEnquiryMicrosoftFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: it.id, versionId: it.versionId!, ...over } as never);
  it("two simultaneous saves on the same row: exactly one wins (the database compare-and-swap), the other is told the row changed, the row holds the winner's file", async () => {
    const w = await world(); const a = w.drive.put(w.ws.rootItemId, "a.pdf", BYTES); const b = w.drive.put(w.ws.rootItemId, "b.pdf", BYTES);
    const [ra, rb] = await Promise.all([sel(a), sel(b)]);
    expect([ra.ok, rb.ok].filter(Boolean)).toHaveLength(1);
    expect(w.saves).toHaveLength(1); expect([ra, rb].find((r) => !r.ok)).toMatchObject({ ok: false, message: expect.stringMatching(/changed by someone else/) });
  });
  it("R4 D5b: the race loser's file stays recorded (not deleted) and the message says it is in the enquiry's file list but not linked to this row", async () => {
    const w = await world(); const a = w.drive.put(w.ws.rootItemId, "a.pdf", BYTES); const b = w.drive.put(w.ws.rootItemId, "b.pdf", BYTES);
    const [ra, rb] = await Promise.all([sel(a), sel(b)]);
    const loser = [ra, rb].find((r) => !r.ok)!;
    expect(loser).toMatchObject({ ok: false, code: "row_changed", message: expect.stringMatching(/changed by someone else[\s\S]*recorded[\s\S]*file list[\s\S]*not deleted[\s\S]*not linked to this row/i) });
    expect(w.rpcs.filter((x) => x.fn === "crm_cloud_file_record")).toHaveLength(2);   // both records exist; nothing was removed
  });
  it("an occupied row refuses a second file; a deliberate replacement is allowed only on a RECEIVED row, and a stale replacement loses to the revision check", async () => {
    const w = await world({ reqFileId: "11111111-1111-4111-8111-111111111111", reqState: "received" }); const b = w.drive.put(w.ws.rootItemId, "b.pdf", BYTES);
    expect(await sel(b)).toMatchObject({ ok: false, code: "slot_full" }); expect(w.saves).toEqual([]);
    expect(await sel(b, { replace: true })).toMatchObject({ ok: true }); expect(w.saves).toHaveLength(1);
    const c = w.drive.put(w.ws.rootItemId, "c.pdf", BYTES);
    expect(await sel(c, { replace: true })).toMatchObject({ ok: false, message: expect.stringMatching(/changed by someone else/) });   // the row moved on (revision 2): the old screen cannot overwrite it
    const w2 = await world({ reqFileId: "11111111-1111-4111-8111-111111111111", reqState: "needs_revision" }); const d = w2.drive.put(w2.ws.rootItemId, "d.pdf", BYTES);
    expect(await sel(d, { replace: true })).toMatchObject({ ok: false, code: "slot_full" });  // replace never overrides a row that is not Received
  });
  it("a file already recorded as 'other' is NOT shown Received as the client brief and is not promoted; the message says how to resolve it", async () => {
    const w = await world({ recordPurpose: "other" }); const it = w.drive.put(w.ws.rootItemId, "drawing.pdf", BYTES);
    const r = await sel(it);
    expect(r).toMatchObject({ ok: false, code: "purpose_mismatch", message: expect.stringMatching(/not a client brief[\s\S]*Technical drawing[\s\S]*new name/) });
    expect(w.saves).toEqual([]);                                                                  // the row was not saved Received
    expect(w.rpcs.filter((x) => x.fn === "crm_cloud_file_record").every((x) => x.args.p_purpose === "brief")).toBe(true);   // the app never asked to change the recorded purpose
  });
  it("an unreadable purpose is a retry message; a non-brief row accepts a file recorded as a brief; a brief file attaches to a brief row", async () => {
    const w = await world({ recordPurpose: "error" }); const it = w.drive.put(w.ws.rootItemId, "x.pdf", BYTES);
    expect(await sel(it)).toMatchObject({ ok: false, message: expect.stringMatching(/could not be checked/) }); expect(w.saves).toEqual([]);
    const w2 = await world({ reqKind: "technical_drawing", recordPurpose: "brief" }); expect(await sel(w2.drive.put(w2.ws.rootItemId, "y.pdf", BYTES))).toMatchObject({ ok: true });
    const w3 = await world(); expect(await sel(w3.drive.put(w3.ws.rootItemId, "z.pdf", BYTES))).toMatchObject({ ok: true });
  });
});


describe("R4 FM1: explicit selection after an unconfirmed completed upload (Add a file or link: no checklist row)", () => {
  const sel = (w: W, itemId: string, versionId: string, over: Record<string, unknown> = {}) => selectEnquiryFileReference({ opportunityId: OPP, itemId, versionId, purpose: "brief", label: "Client brief", ...over } as never);
  const candidatesOf = async (name: string) => (await registerEnquiryUpload({ opportunityId: OPP, name, sizeBytes: 5, purpose: "brief" }) as { ok: false; code: string; candidates: { id: string; versionId: string | null }[] }).candidates;
  it.each([["missing signed attempt", { attempt: undefined }], ["missing completion cTag", { ctag: undefined }], ["forged attempt", { attempt: "1.2.abc" }]])("completed upload with a %s: unconfirmed WITH the candidate (the server side of the screen's two paths), then selection records it once as 'selected' with purpose and label, no checklist row, no second upload", async (_n, over) => {
    const w = await world(); const u = await up(w, "plan.pdf");
    const r = await registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief", ...u.rc, ...over } as never) as { ok: false; code: string; candidates: { id: string; versionId: string | null }[] };
    expect(r).toMatchObject({ ok: false, code: "unconfirmed" }); expect(r.candidates).toHaveLength(1); expect(w.records.size).toBe(0);
    // Check again = the recovery listing (no item id): the same candidate, still nothing recorded
    expect((await candidatesOf("plan.pdf"))).toHaveLength(1); expect(w.records.size).toBe(0);
    const c = r.candidates[0]!; const got = await sel(w, c.id, c.versionId!);
    expect(got).toMatchObject({ ok: true, origin: "selected", name: "plan.pdf" });
    const rec = w.rpcs.filter((x) => x.fn === "crm_cloud_file_record"); expect(rec).toHaveLength(1);
    expect(rec[0]!.args).toMatchObject({ p_origin: "selected", p_purpose: "brief", p_label: "Client brief", p_revision: c.versionId });
    expect(w.saves).toEqual([]); expect(w.rpcs.some((x) => x.fn === "crm_file_request_save")).toBe(false);   // no automatic Received
    expect(w.drive.stop("createUploadSession")).toBe(1); expect(w.drive.bytesRelayedThroughServer).toBe(0); expect(w.storageCalls).toEqual([]);
  });
  it("selecting twice (double click, stale screen) is idempotent: one record, same id", async () => {
    const w = await world(); const u = await up(w, "plan.pdf"); const [c] = await candidatesOf("plan.pdf"); void u;
    const a = await sel(w, c!.id, c!.versionId!) as { fileId: string }; const b = await sel(w, c!.id, c!.versionId!) as { fileId: string };
    expect(a.fileId).toBe(b.fileId); expect(w.records.size).toBe(1);
  });
  it("only brief or other: commercial purposes are refused before any cloud call; an unlisted purpose too", async () => {
    const w = await world(); const u = await up(w, "plan.pdf"); const [c] = await candidatesOf("plan.pdf"); void u; w.drive.requests.length = 0;
    for (const purpose of ["purchase_order", "proposal", "authorised_email", "quotation", "pricing"]) expect(await sel(w, c!.id, c!.versionId!, { purpose })).toMatchObject({ ok: false, code: "commercial" });
    expect(await sel(w, c!.id, c!.versionId!, { purpose: "anything" })).toMatchObject({ ok: false });
    expect(w.drive.requests).toEqual([]); expect(w.records.size).toBe(0);
  });
  it("the same gates as the checklist: a reader is refused before any cloud call, cloud OFF says so, a wrong folder or a changed file is refused", async () => {
    const r1 = await world({ authority: "read" }); expect(await sel(r1, "i", "v")).toMatchObject({ ok: false }); expect(r1.drive.requests).toEqual([]);
    const r2 = await world({ cloudOn: false }); expect(await sel(r2, "i", "v")).toMatchObject({ ok: false, off: true }); expect(r2.drive.requests).toEqual([]);
    const w = await world(); const u = await up(w, "plan.pdf"); const [c] = await candidatesOf("plan.pdf"); void u;
    const outside = w.drive.put(w.drive.protectedRootId, "p.pdf", BYTES);
    expect(await sel(w, outside.id, outside.versionId!)).toMatchObject({ ok: false, code: "not_in_folder" });
    w.drive.edit(c!.id, new Uint8Array([7, 7, 7, 7, 7]));
    expect(await sel(w, c!.id, c!.versionId!)).toMatchObject({ ok: false, code: "changed" });
    expect(w.records.size).toBe(0);
  });
  it("a failed read says so (retry), never 'not in the folder'", async () => {
    const w = await world(); const u = await up(w, "plan.pdf"); const [c] = await candidatesOf("plan.pdf"); void u;
    const realGet = w.drive.getItem.bind(w.drive); w.drive.getItem = async (id: string) => { if (id === c!.id) throw new CloudError("unavailable", "x"); return realGet(id); };
    const r = await sel(w, c!.id, c!.versionId!); expect(r).toMatchObject({ ok: false, code: "retry" }); expect((r as { message: string }).message).toMatch(/could not be checked/); expect(w.records.size).toBe(0);
  });
  it("a file already recorded under another purpose is NOT re-typed (no silent promotion of 'other' to 'brief')", async () => {
    const w = await world(); const u = await up(w, "plan.pdf"); const [c] = await candidatesOf("plan.pdf"); void u;
    expect(await sel(w, c!.id, c!.versionId!, { purpose: "other" })).toMatchObject({ ok: true });
    expect(await sel(w, c!.id, c!.versionId!, { purpose: "brief" })).toMatchObject({ ok: false, code: "purpose_mismatch" });
    expect([...w.purposes.values()]).toEqual(["other"]);
  });
  it("an incomplete folder read never reports candidates (nor an empty list) for the unproven path or the recovery listing", async () => {
    const w = await world(); const u = await up(w, "plan.pdf");
    let n = 0; const real = w.drive.listChildren.bind(w.drive); w.drive.listChildren = async (id: string, cur: string | null) => { const r = await real(id, cur); return { ...r, nextCursor: `c${n++}` }; };
    for (const over of [{ ctag: undefined }, { itemId: undefined }]) {
      const r = await registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief", ...u.rc, ...over } as never) as { ok: boolean; code?: string; message: string; candidates?: unknown };
      expect(r.ok).toBe(false); expect(r.code).toBe("incomplete"); expect(r.candidates).toBeUndefined(); expect(r.message).toMatch(/could not be read completely/);
    }
  });
});

describe("R4 FM1: two people start identical name and size in the same folder, one completes", () => {
  it("the signed attempt binds the person; the winner is recorded as uploaded and preserved; the loser can only select explicitly; a stale screen or a double save replaces nothing", async () => {
    const w = await world();
    w.as("u-1"); const a = await startEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief" }) as { ok: true; session: { address: string }; attempt: string };
    w.as("u-2"); const b = await startEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief" }) as { ok: true; session: { address: string }; attempt: string };
    expect(a.attempt).not.toBe(b.attempt);                                                       // each attempt is for one person
    const put = await w.drive.handleUploadRequest("PUT", b.session.address, { "Content-Range": "bytes 0-4/5" }, BYTES);   // B completes
    expect((await w.drive.handleUploadRequest("PUT", a.session.address, { "Content-Range": "bytes 0-4/5" }, BYTES)).status).toBe(409);   // A cannot: the name is taken, nothing replaced
    const rcB = { itemId: String(put.json!.id), etag: String(put.json!.eTag), ctag: String(put.json!.cTag) };
    // A holds only its own attempt. B's attempt does not work for A (bound to B), and A with no receipt of its own gets candidates, never a record.
    w.as("u-1");
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief", ...rcB, attempt: b.attempt })).toMatchObject({ ok: false, code: "unconfirmed" });
    const lost = await registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief", attempt: a.attempt }) as { ok: false; code: string; candidates: { id: string; versionId: string | null }[] };
    expect(lost).toMatchObject({ ok: false, code: "unconfirmed" }); expect(lost.candidates).toHaveLength(1); expect(w.records.size).toBe(0);
    // B registers: recorded as UPLOADED by B
    w.as("u-2");
    expect(await registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief", ...rcB, attempt: b.attempt })).toMatchObject({ ok: true });
    const key = [...w.records.keys()][0]!; w.recordedBy.set(key, "u-2");
    expect(w.origins.get(key)).toBe("uploaded");
    // A (who cannot know whether it is theirs) may choose it: explicit selection. The existing record is returned unchanged (still uploaded, still B's); A's selection created nothing and replaced nothing.
    w.as("u-1");
    const c = lost.candidates[0]!;
    const picked = await selectEnquiryFileReference({ opportunityId: OPP, itemId: c.id, versionId: c.versionId!, purpose: "brief" });
    expect(picked).toMatchObject({ ok: true, origin: "uploaded" });
    expect(w.records.size).toBe(1); expect(w.origins.get(key)).toBe("uploaded"); expect(w.recordedBy.get(key)).toBe("u-2");
    expect(w.saves).toEqual([]);
    // a stale screen after B edits the file (new revision): the old selection is refused, B's recorded revision is untouched
    w.drive.edit(c.id, new Uint8Array([7, 7, 7, 7, 7]));
    expect(await selectEnquiryFileReference({ opportunityId: OPP, itemId: c.id, versionId: c.versionId!, purpose: "brief" })).toMatchObject({ ok: false, code: "changed" });
    expect(w.records.size).toBe(1);
  });
  it("if nobody had recorded the winner, A's explicit selection is recorded as 'selected' (never 'uploaded'), once, even when two saves race", async () => {
    const w = await world();
    w.as("u-2"); const b = await startEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief" }) as { ok: true; session: { address: string } };
    await w.drive.handleUploadRequest("PUT", b.session.address, { "Content-Range": "bytes 0-4/5" }, BYTES);
    w.as("u-1");
    const [c] = (await registerEnquiryUpload({ opportunityId: OPP, name: "plan.pdf", sizeBytes: 5, purpose: "brief" }) as { candidates: { id: string; versionId: string }[] }).candidates;
    const both = await Promise.all([selectEnquiryFileReference({ opportunityId: OPP, itemId: c!.id, versionId: c!.versionId, purpose: "brief" }), selectEnquiryFileReference({ opportunityId: OPP, itemId: c!.id, versionId: c!.versionId, purpose: "brief" })]);
    expect(both.every((r) => r.ok)).toBe(true); expect(new Set(both.map((r) => (r as { fileId: string }).fileId)).size).toBe(1);
    expect(w.records.size).toBe(1); expect([...w.origins.values()]).toEqual(["selected"]);
  });
});
