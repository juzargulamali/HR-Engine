vi.mock("server-only", () => ({}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDrive } from "@/lib/m365/fake";
import { IncompatibleScope } from "@/lib/m365/store";
import { SUBMIT_UNAVAILABLE } from "@/lib/m365/types";
import type { Runtime } from "@/lib/m365/runtime";

// Microsoft-managed Projects files: the metadata-evidence Protected submission, direct uploads and on-demand addresses, against the in-memory drive and an in-memory model of the database functions of
// migration 20270126000100. SIMULATED: no Microsoft service and no database is contacted. The Supabase Storage mock counts every call: it must stay at zero.
const state = vi.hoisted(() => ({ runtime: null as unknown, client: null as unknown, admin: null as unknown, storageCalls: 0 }));
vi.mock("@/lib/m365/storage-mode", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/storage-mode")>()), readStorageMode: async () => "legacy" as const }));   // the mode switch (row 102) is its own tested unit
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/m365/context", () => ({
  db: async () => state.client, adminClient: () => state.admin,
  scopeOf: async (_c: unknown, kind: string, id: string) => ({ kind, id, companyId: "co-1", ref: "UAE-P-1", segments: ["Projects", "2027", "UAE-P-1"] }),
  runtimeFor: async () => state.runtime,
}));
import { approveWithFreshCheck } from "@/lib/m365/approval";
import { checkCloudSubmission, getCloudFileAddress, getSubmittedCopyAddress, listTaskSubmissions, listTaskWorkingFiles, recordTaskFileSelection, registerTaskFileUpload, startTaskFileUpload, submitCloudExport } from "./fileWorkspace";

const P = "00000000-0000-4000-8000-000000000001", T = "00000000-0000-4000-8000-000000000002";
const SUBMITTER = "user-submitter", REVIEWER = "user-reviewer";
const MIN = 60_000;
const bytes = (n: number, seed = 1) => new Uint8Array(n).map((_, i) => (i * 7 + seed) & 255);

type Row = Record<string, any>;
/** An in-memory model of the metadata functions (claim, version, attempts, evidence, decision) with the same rules as the migration. */
function fakeDb(actor: () => string) {
  const t = { cloud: true, verification: "valid", now: Date.parse("2027-03-01T00:00:00Z"), seq: 0, calls: [] as string[], ws: "ws-1",
    files: [] as Row[], claims: [] as Row[], versions: [] as Row[], subs: [] as Row[], attempts: [] as Row[], copies: [] as Row[], rpcFail: new Set<string>(), tasks: [{ id: T, project_id: P, output_label: "Opening video" }] as Row[] };
  const id = (_p: string) => `00000000-0000-4000-8000-${String(100 + ++t.seq).padStart(12, "0")}`;
  const err = (message: string) => ({ data: null, error: { message } });
  const ok = (data: unknown) => ({ data, error: null });
  const maxNo = (v: string) => Math.max(0, ...t.attempts.filter((a) => a.version_id === v).map((a) => a.attempt_no));
  const current = (v: string, n: number) => n === maxNo(v);
  const same = (ra: string, ea: string | null, ca: string | null, rb: string, eb: string | null, cb: string | null) => ra === rb && ((ea != null && ea === eb && (!ca || !cb || ca === cb)) || (!!ca && ca === cb));
  const handlers: Record<string, (a: Row) => { data: unknown; error: { message: string } | null }> = {
    fm1_container_state: () => ok("legacy"),
    file_cloud_enabled: () => ok(t.cloud),
    file_protected_verification_state: () => ok(t.verification),
    proj_project_handover_id: () => ok(null),
    proj_pilot_submission_claim_meta: (a) => {
      if (t.verification !== "valid") return err("The Protected folder has not been verified by the owner");
      let c = t.claims.find((x) => x.key === a.p_client_key);
      if (!c) { c = { key: a.p_client_key, task: a.p_task, item: a.p_item, rev: a.p_revision, etag: a.p_etag, ctag: a.p_ctag || null, size: a.p_size, language: a.p_language, state: "open", version_id: null, at: t.now, by: actor() }; t.claims.push(c); return ok({ state: "claimed" }); }
      if (c.item !== a.p_item || c.rev !== a.p_revision || c.etag !== a.p_etag || c.ctag !== (a.p_ctag || null) || c.size !== a.p_size) return ok({ state: "mismatch" });
      if (c.state === "done") return ok({ state: "done", version_id: c.version_id });
      if (c.at < t.now - 5 * MIN) { c.at = t.now; return ok({ state: "claimed" }); }
      return ok({ state: "busy" });
    },
    proj_pilot_submission_release: (a) => { t.claims = t.claims.filter((c) => !(c.key === a.p_client_key && c.state === "open")); return ok(null); },
    proj_cloud_file_record: (a) => {
      const ex = t.files.find((f) => f.cloud_item_id === a.p_item && f.cloud_revision === a.p_revision); if (ex) return ok(ex.id);
      const f = { id: id("file"), project_id: P, kind: "cloud", uploaded_by: actor(), cloud_workspace_id: a.p_workspace, cloud_item_id: a.p_item, cloud_revision: a.p_revision, cloud_etag: a.p_etag, cloud_ctag: a.p_ctag ?? null, original_name: a.p_name, size_bytes: a.p_size, deleted_at: null, origin: a.p_origin };
      t.files.push(f); return ok(f.id);
    },
    proj_pilot_submit_task_output_meta: (a) => {
      const c = t.claims.find((x) => x.key === a.p_client_key); if (!c) return err("This submission was not started here");
      if (c.state === "done") return ok({ id: c.version_id, existing: true });
      const f = t.files.find((x) => x.id === a.p_file); if (!f || f.cloud_item_id !== c.item || f.cloud_revision !== c.rev || f.cloud_etag !== c.etag) return err("That file is not the exact revision this submission was started with");
      const v = { id: id("ver"), project_id: P, task_id: a.p_task, version_no: t.versions.length + 1, status: "awaiting", file_id: f.id, attached_at: "2027-03-01T00:00:00Z", note: a.p_note, submitted_by: actor() };
      t.versions.push(v); t.subs.push({ version_id: v.id, claim: c, visibility_incomplete: a.p_visibility_incomplete === true }); c.state = "done"; c.version_id = v.id; return ok({ id: v.id, version_no: v.version_no });
    },
    proj_copy_attempt_start: (a) => {
      const sub = t.subs.find((s) => s.version_id === a.p_version); if (!sub) return err("No pilot submission for this version");
      if (t.copies.some((c) => c.version_id === a.p_version)) return ok({ state: "done" });
      const last = t.attempts.filter((x) => x.version_id === a.p_version).sort((x, y) => y.attempt_no - x.attempt_no)[0];
      if (last) {
        if (last.state === "changed") return err("The source file changed after it was submitted. Submit it again as a new version");
        if (last.state === "completed") return ok({ state: "done" });
        if (last.state === "started") {
          if (last.started_at > t.now - 10 * MIN) return ok({ state: "in_progress", attempt_no: last.attempt_no, folder_name: last.folder, dest_name: last.dest_name, folder_item_id: last.folder_item, seconds_left: Math.ceil((last.started_at + 10 * MIN - t.now) / 1000) });
          last.state = "superseded";
        }
      }
      const n = (last?.attempt_no ?? 0) + 1; const folder = `c-${a.p_version.replace(/-/g, "")}-${n}`;
      t.attempts.push({ version_id: a.p_version, attempt_no: n, state: "started", started_at: t.now, folder, dest_name: a.p_dest_name, folder_item: null, parent: null, expected: null, claim: sub.claim });
      return ok({ state: "started", attempt_no: n, folder_name: folder, dest_name: a.p_dest_name });
    },
    proj_copy_attempt_note_folder: (a) => {
      const x = t.attempts.find((y) => y.version_id === a.p_version && y.attempt_no === a.p_attempt);
      if (!x || x.state !== "started" || !current(a.p_version, a.p_attempt)) return err("This copy was replaced by a newer attempt");
      x.folder_item = a.p_folder_item; x.parent = a.p_parent_item ?? null; return ok(null);
    },
    proj_copy_attempt_note_destination: (a) => {
      const x = t.attempts.find((y) => y.version_id === a.p_version && y.attempt_no === a.p_attempt);
      if (!x || x.state !== "started" || !current(a.p_version, a.p_attempt)) return err("This copy was replaced by a newer attempt");
      if (a.p_dest_item === x.claim.item) return err("The protected copy must be a different item from the source");
      if (x.expected && x.expected !== a.p_dest_item) { x.state = "ambiguous"; return ok(null); }
      x.expected = a.p_dest_item; return ok(null);
    },
    proj_copy_attempt_resume: (a) => {
      const done = t.copies.some((c) => c.version_id === a.p_version);
      const x = t.attempts.filter((y) => y.version_id === a.p_version).sort((p, q) => q.attempt_no - p.attempt_no)[0];
      if (!x) return ok({ state: "none", done });
      const left = x.state === "started" ? Math.max(0, Math.ceil((x.started_at + 10 * MIN - t.now) / 1000)) : null;
      return ok({ state: done ? "done" : x.state, attempt_no: x.attempt_no, started_at: new Date(x.started_at).toISOString(), folder_name: x.folder, dest_name: x.dest_name, folder_item_id: x.folder_item, folder_parent_id: x.parent, expected_dest_item_id: x.expected,
        source_item_id: x.claim.item, source_revision: x.claim.rev, source_etag: x.claim.etag, source_ctag: x.claim.ctag, source_size: x.claim.size, seconds_left: left,
        can_start_new: !done && x.state !== "changed" && x.state !== "completed" && (x.state !== "started" || x.started_at <= t.now - 10 * MIN) });
    },
    proj_copy_attempt_mark: (a) => {
      const x = t.attempts.find((y) => y.version_id === a.p_version && y.attempt_no === a.p_attempt); if (!x) return err("No such copy attempt");
      if (x.state === a.p_state) return ok(null);
      if (x.state !== "started" || !current(a.p_version, a.p_attempt)) return err("This copy was replaced by a newer attempt");
      x.state = a.p_state; return ok(null);
    },
    proj_cloud_copy_register: (a) => {
      const x = t.attempts.find((y) => y.version_id === a.p_version && y.attempt_no === a.p_attempt); if (!x) return err("No such copy attempt");
      const ex = t.copies.find((c) => c.version_id === a.p_version);
      if (ex) { if (ex.attempt_no === a.p_attempt && ex.protected_item_id === a.p_dest_item) return ok(ex.id); return err("This version already has a protected copy"); }
      if (x.state !== "started" || !current(a.p_version, a.p_attempt)) return err("This copy was replaced by a newer attempt, so it cannot be recorded");
      const c = x.claim;
      if (a.p_source_item !== c.item || a.p_source_size !== c.size || !same(c.rev, c.etag, c.ctag, a.p_source_revision, a.p_source_etag, a.p_source_ctag || null)) return err("The source file is not the revision that was submitted");
      if (!x.folder_item) return err("The folder of this copy was not recorded, so the copy cannot be accepted. Submit again");
      if (a.p_dest_parent !== x.folder_item) return err("The protected copy is not in the folder recorded for this attempt");
      if (x.expected && x.expected !== a.p_dest_item) return err("The protected copy is not the item the copy reported");
      if (a.p_dest_created) { const m = Date.parse(a.p_dest_created); if (m < x.started_at - 2 * MIN || m > t.now + 60 * MIN) return err("The protected copy was not created during this attempt"); }
      if (a.p_dest_item === c.item) return err("must be a different item"); if (a.p_dest_size !== c.size) return err("not the same size");
      const row = { id: id("copy"), version_id: a.p_version, attempt_no: a.p_attempt, state: "verified", evidence_kind: "metadata", sha256: null, protected_item_id: a.p_dest_item, protected_version_id: a.p_dest_revision, protected_etag: a.p_dest_etag, protected_ctag: a.p_dest_ctag || null, size_bytes: a.p_dest_size };
      t.copies.push(row); x.state = "completed"; return ok(row.id);
    },
    proj_copy_attempt_state: (a) => {
      if (t.copies.some((c) => c.version_id === a.p_version)) return ok({ state: "done", can_start_new: false });
      const x = t.attempts.filter((y) => y.version_id === a.p_version).sort((p, q) => q.attempt_no - p.attempt_no)[0];
      if (!x) return ok({ state: "none", can_start_new: true });
      return ok({ state: x.state, attempt_no: x.attempt_no, started_at: new Date(x.started_at).toISOString(), seconds_left: x.state === "started" ? Math.max(0, Math.ceil((x.started_at + 10 * MIN - t.now) / 1000)) : null,
        can_start_new: x.state !== "changed" && x.state !== "completed" && (x.state !== "started" || x.started_at <= t.now - 10 * MIN) });
    },
    proj_pilot_evidence_state: (a) => ok(!t.subs.some((s) => s.version_id === a.p_version) ? "none" : (t.copies.find((c) => c.version_id === a.p_version)?.state ?? "pending")),
    proj_protected_copy_get: (a) => { const c = t.copies.find((x) => x.version_id === a.p_version); return ok(c ? { ...c, project_id: P } : null); },
    proj_pilot_decide_approved_meta: (a) => {
      const v = t.versions.find((x) => x.id === a.p_version); const c = t.copies.find((x) => x.version_id === a.p_version);
      if (t.verification !== "valid") return err("The Protected folder has not been verified by the owner");
      if (!v || !c) return err("The protected copy is not verified");
      if (c.protected_item_id !== a.p_protected_item || !same(c.protected_version_id, c.protected_etag, c.protected_ctag, a.p_protected_revision, a.p_etag, a.p_ctag || null) || c.size_bytes !== a.p_size) return err("The fresh check does not match the recorded copy");
      if (a.p_actor === v.submitted_by) return err("You cannot approve your own submission");
      v.status = "approved"; return ok({ id: v.id, status: "approved" });
    },
    proj_cloud_approval_precheck: (a) => {
      const v = t.versions.find((x) => x.id === a.p_version); if (!v) return ok("version_not_found");
      if (!t.subs.some((x) => x.version_id === a.p_version)) return ok("not_a_pilot_submission");
      if (!t.cloud) return ok("cloud_off");
      if (a.p_tenant !== "t-1" || a.p_site !== "s-1" || a.p_drive !== "drive-test" || a.p_working_root !== "root" || a.p_protected_root !== "protected-root") return ok("config_mismatch");
      const vm: Record<string, string> = { not_verified: "not_verified", expired: "verification_expired", changed: "verification_changed", invalid: "verification_invalid" };
      if (t.verification !== "valid") return ok(vm[t.verification] ?? "not_verified");
      if (a.p_actor === v.submitted_by) return ok("own_work");
      if (v.status !== "awaiting") return ok("not_awaiting");
      if (!t.copies.some((c) => c.version_id === a.p_version)) return ok("no_evidence");
      return ok("ok");
    },
    proj_task_latest_output: (a) => {
      const vs = t.versions.filter((x) => x.task_id === a.p_task); if (!vs.length) return ok({ version_count: 0, latest_version_no: null, latest_version_id: null, latest_status: null, latest_language: null });
      const m = vs.reduce((p, q) => (q.version_no > p.version_no ? q : p)); return ok({ version_count: vs.length, latest_version_no: m.version_no, latest_version_id: m.id, latest_status: m.status, latest_language: m.language ?? "en" });
    },
    proj_output_versions_summary: (a) => ok((a.p_versions as string[]).map((id) => {
      const ev = handlers.proj_pilot_evidence_state!({ p_version: id }).data; const at = handlers.proj_copy_attempt_state!({ p_version: id }).data;
      return { version_id: id, evidence_state: ev, copy: null, attempt: at, evidence_kind: "metadata", language: t.versions.find((x) => x.id === id)?.language ?? "en", visibility_incomplete: false };
    })),
    proj_cloud_file_open: (a) => { const f = t.files.find((x) => x.id === a.p_file); return f ? ok({ project_id: P, drive_ref: "drive-test", item_id: f.cloud_item_id, revision: f.cloud_revision, name: f.original_name, size: f.size_bytes }) : err("Not allowed"); },
  };
  const table = (name: string): Row[] => name === "proj_files" ? t.files : name === "proj_task_output_versions" ? t.versions : name === "proj_tasks" ? t.tasks
    : name === "proj_output_protected_copies" ? t.copies.map((c) => ({ version_id: c.version_id, state: c.state ?? "verified" }))
    : name === "proj_output_copy_attempts" ? t.attempts.map((x) => ({ version_id: x.version_id, attempt_no: x.attempt_no, state: x.state, dest_folder_item_id: x.folder_item ?? null, dest_folder_parent_id: x.parent ?? null, dest_folder_name: x.folder })) : [];
  const from = (name: string) => {
    let rows = table(name); const b: any = {
      select: () => b, eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return b; }, in: (c: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[c])); return b; },
      is: (c: string, v: unknown) => { rows = rows.filter((r) => (r[c] ?? null) === v); return b; }, order: (c: string, o: { ascending: boolean }) => { rows = [...rows].sort((x, y) => (o.ascending ? 1 : -1) * (x[c] - y[c])); return b; }, limit: () => b,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }), then: (res: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(res),
    };
    return b;
  };
  const rpc = async (fn: string, a: Row = {}) => { t.calls.push(fn); if (t.rpcFail.has(fn)) return err("unavailable"); const h = handlers[fn]; return h ? h(a) : err(`unexpected ${fn}`); };
  return { t, call: (fn: string, a: Row) => handlers[fn]!(a), client: { rpc, from, auth: { getUser: async () => ({ data: { user: { id: actor() } } }) } } };
}

type Actor = typeof SUBMITTER | typeof REVIEWER;
async function world(o: { cloud?: boolean; enabled?: boolean; hasWs?: boolean; wsThrows?: boolean } = {}) {
  let actor: Actor = SUBMITTER;
  const drive = new FakeDrive("drive-test");
  drive.copyPollsUntilDone = 1;
  const db = fakeDb(() => actor);
  drive.clock = () => db.t.now;
  db.t.cloud = o.cloud ?? true;
  let p = "root"; for (const seg of ["Projects", "2027", "UAE-P-1"]) p = (await drive.ensureFolder(p, seg)).id;
  const ws = { id: "ws-1", driveRef: drive.driveId, rootItemId: p, pathKey: "Projects/2027/UAE-P-1" };
  const store = { isEnabled: async () => o.enabled ?? true, authority: async () => "task" as const, getWorkspace: async () => { if (o.wsThrows) throw new IncompatibleScope(); return o.hasWs === false ? null : ws; },
    lastChecked: async () => null, listRecorded: async () => [], recordItem: async () => undefined, bindWorkspace: async () => ws, getProtectedCopy: async () => null };
  const rt: Runtime = { deps: { enabled: true, port: drive, store: store as never, rootFolderId: "root", driveId: drive.driveId, protectedRootId: drive.protectedRootId, protectedOwnerIds: ["owner-1"], appId: "app-1", maxPolls: 3, pollIntervalMs: 0, now: () => new Date(db.t.now + 5 * MIN) }, label: "Test adapter (not Microsoft)", test: true, maxBytes: 1000, rootFolderId: "root", refs: { tenant: "t-1", site: "s-1", drive: drive.driveId, workingRoot: "root", protectedRoot: drive.protectedRootId } };
  state.runtime = rt; state.client = db.client;
  state.admin = { rpc: db.client.rpc, from: db.client.from, storage: { from: () => { state.storageCalls++; throw new Error("Supabase Storage must not be used for Microsoft-managed files"); } } };
  const lf = await drive.ensureFolder((await drive.ensureFolder((await drive.ensureFolder(p, "Work")).id, T)).id, "en");
  const src = drive.put(lf.id, "opening.mp4", bytes(2000));
  drive.requests.length = 0;
  return { drive, db, ws, lf, src, as: (a: Actor) => { actor = a; }, rt };
}
type W = Awaited<ReturnType<typeof world>>;
const submit = (w: W, over: Record<string, unknown> = {}) => submitCloudExport({ projectId: P, taskId: T, language: "en", itemId: w.src.id, versionId: w.src.versionId!, ...over });
const check = (w: W, outputVersionId: string) => checkCloudSubmission({ projectId: P, taskId: T, language: "en", itemId: w.src.id, versionId: w.src.versionId!, outputVersionId });
beforeEach(() => { state.runtime = null; state.client = null; state.admin = null; state.storageCalls = 0; });
const noBytesRelayed = (w: W) => { expect(w.drive.bytesRelayedThroughServer).toBe(0); expect(w.drive.stop("readVersion")).toBe(0); expect(state.storageCalls).toBe(0); };

describe("gates: nothing is contacted unless Microsoft management is on for this person, record and company", () => {
  it("environment switch OFF: no database claim and no cloud call", async () => {
    const w = await world(); state.runtime = { off: true, reason: "The Microsoft file integration is switched off." };
    expect(await submit(w)).toMatchObject({ ok: false, state: "off" }); expect(w.drive.requests).toEqual([]); expect(w.db.t.calls).toEqual([]);
  });
  it("not enrolled (listed person or record): refused, zero cloud, no claim", async () => {
    const w = await world({ enabled: false });
    expect(await submit(w)).toMatchObject({ ok: false, state: "off" }); expect(w.drive.requests).toEqual([]); expect(w.db.t.calls).not.toContain("proj_pilot_submission_claim_meta");
    for (const r of [await startTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "a.mp4", sizeBytes: 10 }), await registerTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "a.mp4", sizeBytes: 10 })]) expect(r.ok).toBe(false);
    expect(w.drive.requests).toEqual([]);
  });
  it("wrong company / site: a workspace of another library and a company whose cloud switch is OFF never reach Microsoft", async () => {
    const other = await world({ wsThrows: true });
    expect(await submit(other)).toMatchObject({ ok: false }); expect(other.drive.requests).toEqual([]);
    const off = await world({ cloud: false });
    expect(await startTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "a.mp4", sizeBytes: 10 })).toMatchObject({ ok: false, state: "off", code: "cloud_off" });
    expect(await registerTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "a.mp4", sizeBytes: 10 })).toMatchObject({ ok: false, state: "off" });
    expect(off.drive.requests).toEqual([]);
  });
  it("cloud OFF keeps the old path exactly: the live adapter still refuses with the old sentence and no Microsoft claim is made", async () => {
    const w = await world({ cloud: false }); w.drive.provesProtection = false;
    expect(await submit(w)).toMatchObject({ ok: false, state: "unavailable", message: SUBMIT_UNAVAILABLE });
    expect(w.db.t.calls).not.toContain("proj_pilot_submission_claim_meta");
  });
  it("a FAILED read of the cloud switch says it could not be checked, never off and never on", async () => {
    const w = await world(); w.db.t.rpcFail.add("file_cloud_enabled");
    expect(await submit(w)).toMatchObject({ ok: false, state: "retry", message: expect.stringMatching(/could not be checked/) }); expect(w.drive.stop("startCopy")).toBe(0);
  });
});

describe("direct upload of a working file (no byte through the server)", () => {
  const start = (name: string, sizeBytes: number) => startTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: name, sizeBytes });
  it("creates a session, the browser PUTs straight to it, and the server records the exact revision it finds in the folder", async () => {
    const w = await world();
    const s = await start("brief.pdf", 1000);
    expect(s).toMatchObject({ ok: true, state: "ready" }); if (!s.ok) throw new Error("x");
    expect(await registerTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "brief.pdf", sizeBytes: 1000 })).toMatchObject({ ok: false, state: "unconfirmed", candidates: [] });   // nothing uploaded yet, no receipt
    const put = await w.drive.handleUploadRequest("PUT", s.address, { "Content-Range": "bytes 0-999/1000" }, bytes(1000, 5));
    expect(put.status).toBe(201);
    const r = await registerTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "brief.pdf", sizeBytes: 1000, itemId: String(put.json!.id), etag: String(put.json!.eTag), ctag: String(put.json!.cTag), attempt: s.attempt ?? undefined });
    expect(r).toMatchObject({ ok: true, state: "recorded", item: { name: "brief.pdf", sizeBytes: 1000 } });
    expect(w.db.t.files.at(-1)).toMatchObject({ original_name: "brief.pdf", origin: "uploaded", size_bytes: 1000 });
    expect(w.drive.directUploadBytes).toBe(1000); noBytesRelayed(w);
    expect(JSON.stringify(w.db.t)).not.toContain("fake-upload");                              // the upload address is never persisted
  });
  it("a different size than the one uploaded is not recorded (a half-finished or replaced file)", async () => {
    const w = await world(); const s = await start("x.pdf", 1000); if (!s.ok) throw new Error("x");
    const put = await w.drive.handleUploadRequest("PUT", s.address, { "Content-Range": "bytes 0-999/1000" }, bytes(1000));
    w.drive.edit(String(put.json!.id), bytes(900));                                            // the item in the folder is no longer the size that was uploaded
    expect(await registerTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "x.pdf", sizeBytes: 1000, itemId: String(put.json!.id), etag: String(put.json!.eTag), ctag: String(put.json!.cTag), attempt: s.attempt ?? undefined })).toMatchObject({ ok: false, code: "size_differs" });
    expect(w.db.t.files).toHaveLength(0);
  });
  it("a name already in the folder is refused with a free alternative and the existing file; nothing is replaced", async () => {
    const w = await world();
    const r = await start("OPENING.mp4", 100);
    expect(r).toMatchObject({ ok: false, state: "exists", suggestedName: "OPENING (2).mp4", existingItemId: w.src.id }); expect(w.drive.stop("createUploadSession")).toBe(0);
  });
  it("a refused or unknown type, an empty file and a path in the name never get a session", async () => {
    const w = await world();
    for (const [n, s] of [["run.exe", 10], ["a.pdf.exe", 10], ["../x.pdf", 10], ["noextension", 10], ["a.pdf", 0], ["a.weird", 10]] as const) expect((await start(n, s)).ok).toBe(false);
    expect(w.drive.stop("createUploadSession")).toBe(0);
  });
  it("a session that conflicts at creation, or a Microsoft failure, is a plain refusal, never an address", async () => {
    const w = await world(); w.drive.failNext({ op: "createUploadSession", kind: "unavailable", times: 1 });
    expect(await start("a.mp4", 10)).toMatchObject({ ok: false, state: "retry" });
  });
});

describe("protected submission with metadata evidence", () => {
  it("happy path: claim, permission gate, version, attempt, claim-unique folder, server-side copy, exact destination, evidence; zero bytes through the server and zero Storage calls", async () => {
    const w = await world();
    const r = await submit(w);
    expect(r).toMatchObject({ ok: true, state: "verified", cloud: { state: "ready", code: "ready", versionNo: 1 } });
    expect(w.db.t.calls.filter((c) => c === "proj_pilot_submission_claim_meta")).toHaveLength(1);
    expect(w.db.t.calls.indexOf("proj_pilot_submission_claim_meta")).toBeLessThan(w.db.t.calls.indexOf("proj_copy_attempt_start"));
    expect(w.drive.stop("permissionsView")).toBeGreaterThanOrEqual(1);
    expect(w.drive.requests.indexOf("permissionsView")).toBeLessThan(w.drive.requests.indexOf("startCopy"));
    expect(w.db.t.copies).toHaveLength(1);
    expect(w.db.t.copies[0]!).toMatchObject({ evidence_kind: "metadata", sha256: null, size_bytes: 2000, attempt_no: 1 });
    const dest = await w.drive.getItem(w.db.t.copies[0]!.protected_item_id);
    expect(dest).toMatchObject({ name: "opening.mp4", size: 2000 }); expect((await w.drive.getItem(dest!.parentId!))!.name).toMatch(/^c-[0-9a-f]{32}-1$/);
    expect(await w.drive.listChildren(w.src.parentId!, null)).toBeTruthy();                   // the working file is untouched
    expect((await w.drive.getItem(w.src.id))!.etag).toBe(w.src.etag); noBytesRelayed(w);
  });
  it("a second click after success finds the same version and starts no second copy", async () => {
    const w = await world(); await submit(w); const copies = w.drive.stop("startCopy");
    expect(await submit(w)).toMatchObject({ ok: true, cloud: { state: "ready" } }); expect(w.drive.stop("startCopy")).toBe(copies); expect(w.db.t.versions).toHaveLength(1);
  });
  it("two simultaneous clicks: one version, one attempt, one copy", async () => {
    const w = await world();
    const [a, b] = await Promise.all([submit(w), submit(w)]);
    expect(w.db.t.versions).toHaveLength(1); expect(w.db.t.attempts).toHaveLength(1); expect(w.drive.stop("startCopy")).toBe(1);
    expect([a.cloud?.state, b.cloud?.state].some((s) => s === "ready")).toBe(true);
  });
  it("an UNREADABLE permission view refuses with a retryable message before anything is written, releases the claim, and the retry works", async () => {
    const w = await world(); w.drive.setPermissions(w.drive.protectedRootId, { readable: false });
    const r = await submit(w);
    expect(r.cloud).toMatchObject({ ok: false, state: "retry", code: "permissions_unreadable" }); expect(w.drive.stop("ensureFolder")).toBe(0); expect(w.drive.stop("startCopy")).toBe(0); expect(w.db.t.versions).toHaveLength(0);
    w.drive.setPermissions(w.drive.protectedRootId, { readable: true, complete: true, entries: [] });
    expect(await submit(w)).toMatchObject({ ok: true, cloud: { state: "ready" } });           // not stuck "busy"
  });
  it("a visible conflict (sharing link, foreign person, foreign inheritance) refuses and names the reason", async () => {
    for (const entries of [[{ kind: "link", roles: ["read"] }], [{ kind: "user", id: "stranger", roles: ["read"] }], [{ kind: "user", id: "owner-1", roles: ["owner"], inheritedFromId: "library" }]] as const) {
      const w = await world(); w.drive.setPermissions(w.drive.protectedRootId, { readable: true, complete: true, entries: entries as never });
      const r = await submit(w);
      expect(r.cloud).toMatchObject({ ok: false, state: "refused", code: "permissions_conflict" }); expect(w.drive.stop("startCopy")).toBe(0); expect(w.db.t.copies).toHaveLength(0);
    }
  });
  it("a successful but incomplete listing proceeds under a valid owner verification and is reported as incomplete, never as proof", async () => {
    const w = await world(); w.drive.setPermissions(w.drive.protectedRootId, { readable: true, complete: false, entries: [{ kind: "user", id: "owner-1", roles: ["owner"] }] });
    const r = await submit(w);
    expect(r.cloud).toMatchObject({ ok: true, state: "ready", visibilityIncomplete: true }); expect(r.message).toMatch(/not proof/);
  });
  it("a destination folder that Microsoft shows as shared stops the copy before it starts, and 'Submit again' is allowed at once", async () => {
    const w = await world(); const pf = await w.drive.ensureFolder(w.drive.protectedRootId, "UAE-P-1"); w.drive.setPermissions(pf.id, { readable: true, complete: true, entries: [{ kind: "link", roles: ["read"] }] });
    const r = await submit(w);
    expect(r.cloud).toMatchObject({ ok: false, code: "permissions_conflict" }); expect(w.drive.stop("startCopy")).toBe(0);
    expect(w.db.t.attempts[0]!).toMatchObject({ state: "abandoned" });
  });
  it("an EXPIRED, changed or missing owner verification refuses before any claim, write or copy", async () => {
    for (const [v, code] of [["expired", "verification_expired"], ["changed", "verification_changed"], ["not_verified", "not_verified"]] as const) {
      const w = await world(); w.db.t.verification = v;
      expect((await submit(w)).cloud).toMatchObject({ ok: false, state: "refused", code }); expect(w.drive.stop("ensureFolder") + w.drive.stop("permissionsView") + w.drive.stop("startCopy") + w.drive.stop("createUploadSession")).toBe(0); expect(w.db.t.calls).not.toContain("proj_pilot_submission_claim_meta");
    }
  });
  it("owners not configured on the server: refused (nothing can be judged), nothing copied", async () => {
    const w = await world(); (w.rt as { deps: { protectedOwnerIds: string[] } }).deps.protectedOwnerIds = [];
    expect((await submit(w)).cloud).toMatchObject({ ok: false, code: "owners_not_configured" }); expect(w.drive.stop("startCopy")).toBe(0);
  });
  it("a file that changed since it was listed, a folder, an unsupported name and an empty file are refused before a claim", async () => {
    const w = await world();
    expect(await submit(w, { versionId: "old-version" })).toMatchObject({ ok: false, cloud: { code: "source_changed" } });
    const exe = w.drive.put(w.lf.id, "tool.exe", bytes(10)); expect((await submit(w, { itemId: exe.id, versionId: exe.versionId })).cloud).toMatchObject({ ok: false, code: "source_unsupported" });
    const outside = w.drive.put(w.ws.rootItemId, "elsewhere.mp4", bytes(10)); expect((await submit(w, { itemId: outside.id, versionId: outside.versionId })).cloud).toMatchObject({ ok: false, code: "source_missing" });
    expect(w.db.t.calls).not.toContain("proj_pilot_submission_claim_meta");
  });

  describe("an unfinished copy", () => {
    async function slow() { const w = await world(); w.drive.copyMaterialisesAtCompletion = true; w.drive.copyPollsUntilDone = 1000; return w; }
    it("returns 'copying' within the bounded polling and does not hold the request for the whole copy; Check again after the copy lands registers the evidence", async () => {
      const w = await slow();
      const r = await submit(w);
      expect(r).toMatchObject({ ok: true, state: "pending", cloud: { state: "copying", code: "copying", canCheckAgain: true } }); expect(w.drive.stop("getCopyStatus")).toBeLessThanOrEqual(3);
      expect(w.db.t.copies).toHaveLength(0);
      expect(await approveFor(w, r.cloud!.outputVersionId!)).toMatchObject({ kind: "blocked" });   // pending evidence is never approvable
      expect(await check(w, r.cloud!.outputVersionId!)).toMatchObject({ ok: true, cloud: { state: "copying" } }); expect(w.drive.stop("startCopy")).toBe(1);   // still running: no second copy
      w.drive.settleCopies();                                                                   // the copy lands late
      expect(await check(w, r.cloud!.outputVersionId!)).toMatchObject({ ok: true, state: "verified", cloud: { state: "ready" } });
      expect(w.db.t.copies).toHaveLength(1); expect(w.drive.stop("startCopy")).toBe(1); noBytesRelayed(w);
    });
    it("a lost reply to the copy request (it started, the answer was lost) is found by Check again, with no second copy", async () => {
      const w = await world(); w.drive.failNext({ op: "startCopy", kind: "timeout", times: 1, lostSuccess: true });
      const r = await submit(w);
      expect(r.cloud).toMatchObject({ ok: true, state: "copying", canCheckAgain: true });
      expect(await check(w, r.cloud!.outputVersionId!)).toMatchObject({ ok: true, cloud: { state: "ready" } }); expect(w.drive.stop("startCopy")).toBe(1);
    });
    it("the source edited DURING the copy: nothing is registered, the attempt is 'changed', and the version can never be approved", async () => {
      const w = await slow();
      const r = await submit(w); const vid = r.cloud!.outputVersionId!;
      w.drive.edit(w.src.id, bytes(2000, 99)); w.drive.settleCopies();                          // someone saves the working file, then the (old) copy lands
      const c = await check(w, vid);
      expect(c).toMatchObject({ ok: false, cloud: { state: "changed", code: "source_changed" } });
      expect(w.db.t.copies).toHaveLength(0); expect(w.db.t.attempts[0]!).toMatchObject({ state: "changed" });
      expect(await check(w, vid)).toMatchObject({ cloud: { state: "changed" } });                // stays changed
      expect(await approveFor(w, vid)).toMatchObject({ kind: "blocked" });
    });
    it("the source edited while polling and the copy completed in the same request: not registered either", async () => {
      const w = await world(); const orig = w.drive.getCopyStatus.bind(w.drive);
      w.drive.getCopyStatus = async (h) => { const s = await orig(h); w.drive.edit(w.src.id, bytes(2000, 7)); return s; };
      const r = await submit(w);
      expect(r.cloud).toMatchObject({ ok: false, state: "changed" }); expect(w.db.t.copies).toHaveLength(0);
    });
    it("an abandoned copy (10-minute grace passed) is never used: Submit again makes a NEW attempt and the old attempt can no longer register", async () => {
      const w = await slow();
      const r1 = await submit(w); const vid = r1.cloud!.outputVersionId!;
      w.db.t.now += 11 * MIN;
      expect(await check(w, vid)).toMatchObject({ ok: false, cloud: { state: "stale", code: "copy_stale", canSubmitAgain: true } });   // nothing in the folder after the grace
      w.db.t.now += 0;
      const r2 = await submit(w);
      expect(r2.cloud).toMatchObject({ state: "copying" }); expect(w.db.t.attempts.map((a) => [a.attempt_no, a.state])).toEqual([[1, "ambiguous"], [2, "started"]]);
      w.drive.settleCopies();                                                                   // BOTH copies land, in their own folders
      expect(await check(w, vid)).toMatchObject({ ok: true, cloud: { state: "ready" } });
      expect(w.db.t.copies).toHaveLength(1); expect(w.db.t.copies[0]!.attempt_no).toBe(2);
      const dest = await w.drive.getItem(w.db.t.copies[0]!.protected_item_id); expect((await w.drive.getItem(dest!.parentId!))!.name).toMatch(/-2$/);
      expect(w.db.call("proj_cloud_copy_register", { p_version: vid, p_attempt: 1, p_dest_item: "late-copy" }).error).toBeTruthy();   // the old attempt cannot register a second candidate
      expect(w.db.t.versions).toHaveLength(1);
    });
    it("Submit again after the grace even while the first copy is still unknown supersedes it (one version, one evidence)", async () => {
      const w = await slow(); const r1 = await submit(w); w.db.t.now += 11 * MIN;
      const r2 = await submit(w); expect(r2.cloud!.outputVersionId).toBe(r1.cloud!.outputVersionId); expect(w.db.t.versions).toHaveLength(1); expect(w.db.t.attempts[0]!).toMatchObject({ state: "superseded" });
    });
    it("two files in the claim-unique folder, or a mismatching size, are ambiguous: refused, nothing registered, nothing deleted", async () => {
      const w = await world(); w.drive.copyMaterialisesAtCompletion = true; w.drive.copyPollsUntilDone = 1000;
      const r = await submit(w); const folder = [...(await w.drive.listChildren((await w.drive.listChildren(w.drive.protectedRootId, null)).items[0]!.id, null)).items][0]!;
      w.drive.settleCopies(); w.drive.put(folder.id, "intruder.mp4", bytes(5));
      expect(await check(w, r.cloud!.outputVersionId!)).toMatchObject({ ok: false, cloud: { state: "stale", code: "copy_ambiguous", canSubmitAgain: true } });
      expect(w.db.t.copies).toHaveLength(0); expect(w.drive.stop("listChildren")).toBeGreaterThan(0);
    });
    it("a refused copy request (conflict) frees the attempt so Submit again works at once", async () => {
      const w = await world(); const orig = w.drive.startCopy.bind(w.drive); let n = 0;
      w.drive.startCopy = async (...a) => { if (n++ === 0) { const { CloudError } = await import("@/lib/m365/types"); throw new CloudError("throttled", "slow down"); } return orig(...a); };
      expect((await submit(w)).cloud).toMatchObject({ ok: false, state: "retry", canSubmitAgain: true });
      expect(await submit(w)).toMatchObject({ ok: true, cloud: { state: "ready" } });
      expect(w.db.t.attempts.map((a) => a.state)).toEqual(["abandoned", "completed"]);
    });
  });
});

async function approveFor(w: W, versionId: string) { w.as(REVIEWER); try { return await approveWithFreshCheck(P, versionId, null); } finally { w.as(SUBMITTER); } }

describe("approval: a fresh verification of the exact destination revision before the decision", () => {
  it("exact revision approves (reviewer), once; no bytes are read", async () => {
    const w = await world(); const r = await submit(w);
    expect(await approveFor(w, r.cloud!.outputVersionId!)).toMatchObject({ kind: "done", data: { status: "approved" } });
    expect(w.drive.stop("getItem")).toBeGreaterThan(0); noBytesRelayed(w);
  });
  it("anti-self-approval is preserved: the submitter cannot approve their own submission", async () => {
    const w = await world(); const r = await submit(w);
    const x = await approveWithFreshCheck(P, r.cloud!.outputVersionId!, null);                // acting as the submitter
    expect(x).toMatchObject({ kind: "blocked", message: expect.stringMatching(/own submission/) }); expect(w.db.t.versions[0]!.status).toBe("awaiting");
  });
  it("a destination edited, replaced or moved after it was recorded is refused: nothing is approved", async () => {
    for (const mutate of ["edit", "remove", "move"] as const) {
      const w = await world(); const r = await submit(w); const id = w.db.t.copies[0]!.protected_item_id;
      if (mutate === "edit") w.drive.edit(id, bytes(2000, 3)); else if (mutate === "remove") w.drive.remove(id); else w.drive.move(id, w.lf.id);
      expect(await approveFor(w, r.cloud!.outputVersionId!)).toMatchObject({ kind: "blocked" }); expect(w.db.t.versions[0]!.status).toBe("awaiting");
    }
  });
  it("an unreadable or conflicting permission view at the decision, or an expired verification, refuses (retryable where it is only unreadable)", async () => {
    const a = await world(); const ra = await submit(a); a.drive.setPermissions(a.db.t.copies[0]!.protected_item_id, { readable: false });
    expect(await approveFor(a, ra.cloud!.outputVersionId!)).toMatchObject({ kind: "blocked", message: expect.stringMatching(/try again/i) });
    const b = await world(); const rb = await submit(b); b.drive.setPermissions(b.db.t.copies[0]!.protected_item_id, { readable: true, complete: true, entries: [{ kind: "link", roles: ["read"] }] });
    expect(await approveFor(b, rb.cloud!.outputVersionId!)).toMatchObject({ kind: "blocked", message: expect.stringMatching(/sharing link/) });
    const c = await world(); const rc = await submit(c); c.db.t.verification = "expired";
    expect(await approveFor(c, rc.cloud!.outputVersionId!)).toMatchObject({ kind: "blocked", message: expect.stringMatching(/verification/) });
    for (const x of [a, b, c]) expect(x.db.t.versions[0]!.status).toBe("awaiting");
  });
});

describe("reviewer addresses, listings and previous submissions", () => {
  it("a recorded working file gets a temporary address on demand: nothing is stored, no byte relayed, and a missing/other-project file is refused", async () => {
    const w = await world();
    const fileId = w.db.call("proj_cloud_file_record", { p_item: w.src.id, p_revision: w.src.versionId, p_etag: w.src.etag, p_name: "opening.mp4", p_size: 2000, p_origin: "selected" }).data as string;
    const a = await getCloudFileAddress(P, fileId);
    expect(a).toMatchObject({ ok: true, name: "opening.mp4" }); if (!a.ok) throw new Error("x");
    expect(w.drive.handleDownloadRequest(a.address).status).toBe(200); expect(JSON.stringify(w.db.t)).not.toContain("fake-download"); noBytesRelayed(w);
    expect(await getCloudFileAddress(P, "00000000-0000-4000-8000-0000000000ff")).toMatchObject({ ok: false });
    w.drive.move(w.src.id, w.drive.protectedRootId);
    expect(await getCloudFileAddress(P, fileId)).toMatchObject({ ok: false, state: "refused" });   // moved out of the working folder
  });
  it("the Protected copy opens only while it is still exactly the recorded revision", async () => {
    const w = await world(); const r = await submit(w); const vid = r.cloud!.outputVersionId!;
    expect(await getSubmittedCopyAddress(P, vid)).toMatchObject({ ok: true, name: "opening.mp4" });
    w.drive.edit(w.db.t.copies[0]!.protected_item_id, bytes(2000, 3));
    expect(await getSubmittedCopyAddress(P, vid)).toMatchObject({ ok: false, state: "changed" });
    expect(await getSubmittedCopyAddress(P, "00000000-0000-4000-8000-0000000000fe")).toMatchObject({ ok: false });
  });
  it("the working files list says which revision is already submitted, earlier submissions of the same file, and says so when the flags cannot be read", async () => {
    const w = await world(); await submit(w);
    let l = await listTaskWorkingFiles(P, T, "en");
    expect(l.files![0]).toMatchObject({ name: "opening.mp4", submitted: { versionNo: 1, status: "awaiting" }, earlierSubmissions: 0 }); expect(l.latestVersionNo).toBe(1);
    w.drive.edit(w.src.id, bytes(2100, 4));                                                   // a new revision: not yet submitted, one earlier submission
    l = await listTaskWorkingFiles(P, T, "en");
    expect(l.files![0]).toMatchObject({ submitted: null, earlierSubmissions: 1 });            // the new revision is not submitted; one earlier revision was
    const w2 = await world(); w2.db.t.rpcFail.add("file_cloud_enabled");
    expect((await listTaskWorkingFiles(P, T, "en")).flagsUnavailable).toBe(true);
  });
  it("a revised submission is a NEW version: the new revision is claimed and copied under its own key, and the first stays as it was", async () => {
    const w = await world(); const r1 = await submit(w);
    const rev = w.drive.edit(w.src.id, bytes(2100, 4));
    const r2 = await submit(w, { versionId: rev.versionId, expectedCurrent: 1 });
    expect(r2).toMatchObject({ ok: true, cloud: { state: "ready", versionNo: 2 } }); expect(r2.cloud!.outputVersionId).not.toBe(r1.cloud!.outputVersionId);
    expect(w.db.t.copies.map((c) => c.size_bytes)).toEqual([2000, 2100]); noBytesRelayed(w);
    const list = await listTaskSubmissions(P, T);
    expect(list.versions!.map((v) => [v.versionNo, v.evidence, v.fileName])).toEqual([[2, "verified", "opening.mp4"], [1, "verified", "opening.mp4"]]);
  });
});

describe("the whole flow moves no bytes through the server and touches no Supabase Storage", () => {
  it("upload + submit + approve + open: bytesRelayedThroughServer 0, zero readVersion, zero storage calls", async () => {
    const w = await world();
    const s = await startTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "grade.mov", sizeBytes: 3000 }); if (!s.ok) throw new Error("x");
    const up = await w.drive.handleUploadRequest("PUT", s.address, { "Content-Range": "bytes 0-2999/3000" }, bytes(3000, 8));
    const reg = await registerTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "grade.mov", sizeBytes: 3000, itemId: String(up.json!.id), etag: String(up.json!.eTag), ctag: String(up.json!.cTag), attempt: s.attempt ?? undefined }); if (!reg.ok) throw new Error("x");
    const sub = await submitCloudExport({ projectId: P, taskId: T, language: "en", itemId: reg.item.id, versionId: reg.item.versionId });
    expect(sub.cloud).toMatchObject({ state: "ready" });
    expect(await approveFor(w, sub.cloud!.outputVersionId!)).toMatchObject({ kind: "done" });
    const open = await getSubmittedCopyAddress(P, sub.cloud!.outputVersionId!); expect(open.ok).toBe(true);
    expect(w.drive.directUploadBytes).toBe(3000); noBytesRelayed(w);
    expect(w.drive.requests.filter((r) => r === "readVersion")).toEqual([]);
  });
});

// ROUND 2 (QA section 3): an address opens EXACTLY the recorded revision, bound to the metadata that was compared.
describe("R2: temporary addresses are bound to the recorded revision", () => {
  const record = (w: W) => w.db.call("proj_cloud_file_record", { p_item: w.src.id, p_revision: w.src.versionId, p_etag: w.src.etag, p_name: "opening.mp4", p_size: 2000, p_origin: "selected" }).data as string;
  // Owner decision, 26 December (INT-4): an ordinary working file opens the LATEST saved content of the same authorised item; a file used formally keeps the exact recorded revision.
  const usedFormally = (table: string) => { const adm = state.admin as { from: (t: string) => unknown }; const orig = adm.from; adm.from = (t: string) => (t === table ? { select: () => ({ eq: () => ({ is: async () => ({ data: [{ id: "x" }], error: null }), then: (r: (v: unknown) => unknown) => r({ data: [{ id: "x" }], error: null }) }) }) } : orig(t)); };
  it("INT-4. an ordinary working file edited after it was recorded opens the LATEST saved content (same item, no relink), and says so", async () => {
    const w = await world(); const fileId = record(w);
    w.drive.edit(w.src.id, bytes(2100, 9));
    const a = await getCloudFileAddress(P, fileId) as { ok: boolean; address: string; notice: string; sizeBytes: number };
    expect(a.ok).toBe(true); expect(a.notice).toMatch(/latest saved version/); expect(a.sizeBytes).toBe(2100);
    expect(w.drive.handleDownloadRequest(a.address).bytes).toEqual(bytes(2100, 9));
    expect(w.db.t.files.filter((x: { cloud_item_id?: string }) => x.cloud_item_id === w.src.id)).toHaveLength(1);               // nothing was relinked or duplicated
  });
  it.each(["proj_completions", "proj_dp_items", "proj_trk_inputs", "proj_trk_file_links", "proj_task_output_versions"])("INT-4. a file used formally (%s) keeps the exact recorded revision: edited = refused, no address", async (table) => {
    const w = await world(); const fileId = record(w); usedFormally(table);
    w.drive.edit(w.src.id, bytes(2100, 9));
    expect(await getCloudFileAddress(P, fileId)).toMatchObject({ ok: false, state: "changed" }); expect(w.drive.stop("issueBoundAddress")).toBe(0);
  });
  it("INT-4. an unreadable classification keeps the strict rule (an unknown file never gains latest-content access)", async () => {
    const w = await world(); const fileId = record(w); (state.admin as { from: unknown }).from = () => { throw new Error("down"); };
    w.drive.edit(w.src.id, bytes(2100, 9));
    expect(await getCloudFileAddress(P, fileId)).toMatchObject({ ok: false, state: "changed" });
  });
  it("INT-4. an ordinary file edited DURING the issuance is looked at again and opens the newest content; edited every time it is refused as busy", async () => {
    const w = await world(); const fileId = record(w);
    w.drive.duringIssue = (id) => { w.drive.duringIssue = null; w.drive.edit(id, bytes(2000, 77)); };
    const a = await getCloudFileAddress(P, fileId) as { ok: boolean; address: string };
    expect(a.ok).toBe(true); expect(w.drive.handleDownloadRequest(a.address).bytes).toEqual(bytes(2000, 77));
    const w2 = await world(); const f2 = record(w2); let n = 0;
    w2.drive.duringIssue = (id) => { w2.drive.edit(id, bytes(2000, 100 + n++)); };
    expect(await getCloudFileAddress(P, f2)).toMatchObject({ ok: false, state: "retry", message: expect.stringMatching(/kept changing/) });
  });
  it("INT-4. SIDE BY SIDE: the working source is edited to v2 after it was submitted. Ordinary Open returns v2; the submitted (formal) copy still retrieves v1; nothing is approved, relinked or duplicated", async () => {
    const w = await world(); const v1 = bytes(2000, 1); const r = await submit(w); expect(r.ok).toBe(true);
    const vid = r.cloud!.outputVersionId!; const fileId = record(w); const copiesBefore = w.db.t.copies.length;
    const v2 = bytes(2300, 2); w.drive.edit(w.src.id, v2);
    const working = await getCloudFileAddress(P, fileId) as { ok: boolean; address: string };
    const formal = await getSubmittedCopyAddress(P, vid) as { ok: boolean; address: string };
    expect(working, JSON.stringify(working)).toMatchObject({ ok: true }); expect(w.drive.handleDownloadRequest(working.address).bytes).toEqual(v2);
    expect(formal.ok).toBe(true); expect(w.drive.handleDownloadRequest(formal.address).bytes).toEqual(v1);
    expect(w.db.t.copies).toHaveLength(copiesBefore);                                                    // no new copy, no approval carried forward
    expect(w.db.t.copies[0]).toMatchObject({ protected_version_id: expect.any(String) });
  });
  it("INT-4. a submission whose Protected copy is not verified (withdrawn) leaves its source on the strict rule: the recorded revision is the formal record", async () => {
    const w = await world(); const r = await submit(w); const fileId = record(w); w.db.t.copies[0]!.state = "withdrawn"; void r;
    w.drive.edit(w.src.id, bytes(2300, 2));
    expect(await getCloudFileAddress(P, fileId)).toMatchObject({ ok: false, state: "changed" });
  });
  it("a service that gives no address together with the metadata cannot be bound: refused, never an unbound address", async () => {
    const w = await world(); const fileId = record(w); w.drive.omitAddressWithMetadata = true;
    expect(await getCloudFileAddress(P, fileId)).toMatchObject({ ok: false, state: "retry" });
  });
  it("a rename (eTag changes, cTag and bytes do not) still opens the same revision, with the temporary-address notice", async () => {
    const w = await world(); const fileId = record(w); w.drive.rename(w.src.id, "opening-v2.mp4");
    const a = await getCloudFileAddress(P, fileId);
    expect(a).toMatchObject({ ok: true, name: "opening-v2.mp4", notice: expect.stringMatching(/may keep working until it expires/) });
  });
  it("the Protected copy of a submission is opened with the same binding: edited during issuance is refused", async () => {
    const w = await world(); const r = await submit(w); const vid = r.cloud!.outputVersionId!; const dest = w.db.t.copies[0]!.protected_item_id;
    w.drive.duringIssue = (id) => { w.drive.duringIssue = null; w.drive.edit(id, bytes(2000, 5)); };
    expect(await getSubmittedCopyAddress(P, vid)).toMatchObject({ ok: false, state: "changed" });
    expect(dest).toBeTruthy();
  });
});

// ROUND 2 (QA section 2): a failed upload must never receive somebody else's file.
describe("R2: upload registration needs the completion receipt and an independent check", () => {
  const reg = (over: Record<string, unknown>) => registerTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: "same.mp4", sizeBytes: 1000, ...over } as never);
  const sess = async (name = "same.mp4") => { const s = await startTaskFileUpload({ projectId: P, taskId: T, language: "en", fileName: name, sizeBytes: 1000 }); if (!s.ok) throw new Error("start"); return s; };
  it("two people upload the same name AND size: B finishes first, A is interrupted: A can never register B's file", async () => {
    const w = await world();
    const a = await sess(); const b = await sess();
    const done = await w.drive.handleUploadRequest("PUT", b.address, { "Content-Range": "bytes 0-999/1000" }, bytes(1000, 2)); expect(done.status).toBe(201);
    const refused = await w.drive.handleUploadRequest("PUT", a.address, { "Content-Range": "bytes 0-999/1000" }, bytes(1000, 3)); expect(refused.status).toBe(409);   // A's final slice: name taken
    const r = await reg({});                                                                   // A has no receipt
    expect(r).toMatchObject({ ok: false, state: "unconfirmed" }); expect(w.db.t.files).toHaveLength(0);
    expect(r.ok === false && r.state === "unconfirmed" && r.candidates?.map((c) => c.sizeBytes)).toEqual([1000]);   // offered for an EXPLICIT choice only
    expect(w.drive.stop("createUploadSession")).toBe(2);                                       // and nothing was ever re-sent automatically
  });
  /** Start, PUT straight to the session, and return the receipt the browser would hold (id + content tags + the server-issued attempt). */
  const upload = async (w: W, name = "same.mp4", seed = 2) => {
    const s = await sess(name); const put = await w.drive.handleUploadRequest("PUT", s.address, { "Content-Range": "bytes 0-999/1000" }, bytes(1000, seed));
    return { s, rc: { fileName: name, itemId: String(put.json!.id), etag: String(put.json!.eTag), ctag: String(put.json!.cTag), attempt: s.attempt ?? undefined } };
  };
  it("with B's receipt id, an item recorded by someone else is refused", async () => {
    const w = await world(); const u = await upload(w);
    expect(await reg(u.rc)).toMatchObject({ ok: true, state: "recorded" });          // B registers with B's receipt
    w.db.t.files[0]!.uploaded_by = "someone-else";
    expect(await reg(u.rc)).toMatchObject({ ok: false, state: "refused", code: "recorded_by_other" });
  });
  it("the receipt id is only a hint: wrong name, size or folder are each refused", async () => {
    const w = await world(); const u = await upload(w);
    expect(await reg({ ...u.rc, sizeBytes: 999 })).toMatchObject({ ok: false, state: "unconfirmed" });   // the attempt is scoped to the size that was started
    expect(await reg({ ...u.rc, fileName: "other.mp4" })).toMatchObject({ ok: false, state: "unconfirmed" });
    const elsewhere = w.drive.put(w.drive.protectedRootId, "same.mp4", bytes(1000)); expect(await reg({ ...u.rc, itemId: elsewhere.id })).toMatchObject({ ok: false, state: "refused" });
    expect(w.db.t.files).toHaveLength(0);
  });
  it("the receipt id of the real upload registers, once; an explicit selection of an existing file does a fresh check", async () => {
    const w = await world(); const u = await upload(w, "same.mp4", 4);
    const r = await reg(u.rc); expect(r).toMatchObject({ ok: true, state: "recorded", item: { id: u.rc.itemId } });
    const sel = await recordTaskFileSelection({ projectId: P, taskId: T, language: "en", itemId: w.src.id, versionId: w.src.versionId! });
    expect(sel).toMatchObject({ ok: true, state: "recorded" });
    w.drive.edit(w.src.id, bytes(10)); expect(await recordTaskFileSelection({ projectId: P, taskId: T, language: "en", itemId: w.src.id, versionId: w.src.versionId! })).toMatchObject({ ok: false, state: "refused", code: "changed" });
  });
  // ---- Round 3, finding 1: the completion revision, and who started the upload
  it("R3: completion at v1 then a SAME-SIZE edit to v2 is NOT recorded as the upload (and Check again with the same receipt still refuses)", async () => {
    const w = await world(); const u = await upload(w, "same.mp4", 2);
    w.drive.edit(u.rc.itemId, bytes(1000, 9));                                                // same size, new content: v2
    for (let i = 0; i < 2; i++) expect(await reg(u.rc)).toMatchObject({ ok: false, state: "refused", code: "changed" });   // Check again keeps the receipt and still refuses
    expect(w.db.t.files).toHaveLength(0);
  });
  it("R3: unchanged content registers; a repeat confirmation records the same revision (no second version, no second file for the same revision)", async () => {
    const w = await world(); const u = await upload(w);
    expect(await reg(u.rc)).toMatchObject({ ok: true, state: "recorded" });
    expect(await reg(u.rc)).toMatchObject({ ok: true, state: "recorded" });
    const revs = w.db.t.files.map((f) => `${f.cloud_item_id}/${f.cloud_revision}`);
    expect(new Set(revs).size).toBe(1);                                                        // every call named the same item revision (the RPC is idempotent on it)
  });
  it("R3: a rename after completion moves the eTag but not the cTag: still the same content, still recorded", async () => {
    const w = await world(); const u = await upload(w); w.drive.rename(u.rc.itemId, "same.mp4");
    expect(await reg(u.rc)).toMatchObject({ ok: true, state: "recorded" });
  });
  it("R3: missing receipt tags, a missing/forged/expired attempt, or another person's attempt never auto-record and offer explicit selection", async () => {
    const w = await world(); const u = await upload(w);
    for (const over of [{ ctag: undefined, etag: undefined }, { attempt: undefined }, { attempt: u.rc.attempt!.replace(/.$/, (c) => (c === "0" ? "1" : "0")) }, { attempt: "1.2.abc" }] as Record<string, unknown>[])
      expect(await reg({ ...u.rc, ...over })).toMatchObject({ ok: false, state: "unconfirmed" });
    expect(w.db.t.files).toHaveLength(0);
    w.as(REVIEWER);                                                                            // B uses A's receipt AND A's attempt
    expect(await reg(u.rc)).toMatchObject({ ok: false, state: "unconfirmed" });
    expect(w.db.t.files).toHaveLength(0);
    w.as(SUBMITTER); expect(await reg(u.rc)).toMatchObject({ ok: true, state: "recorded" });     // and A still can
  });
  it("R3: a lost reply (no receipt) records nothing; explicit selection of an existing file stays separate from upload attribution", async () => {
    const w = await world(); const u = await upload(w);
    expect(await reg({ fileName: "same.mp4" })).toMatchObject({ ok: false, state: "unconfirmed", candidates: [{ id: u.rc.itemId }] });
    expect(w.db.t.files).toHaveLength(0);
    expect(await recordTaskFileSelection({ projectId: P, taskId: T, language: "en", itemId: u.rc.itemId, versionId: (await w.drive.getItem(u.rc.itemId))!.versionId! })).toMatchObject({ ok: true, state: "recorded" });
    expect(w.db.t.files[0]).toMatchObject({ origin: "selected" });
  });
  // ---- Round 4 FM1
  const selectOf = async (w: W, c: { id: string }) => recordTaskFileSelection({ projectId: P, taskId: T, language: "en", itemId: c.id, versionId: (await w.drive.getItem(c.id))!.versionId! });
  it("R4: completed upload with a missing signed attempt or missing cTag: unconfirmed WITH the candidate (initial registration and the recovery listing), then explicit selection records it once as 'selected'", async () => {
    const w = await world(); const u = await upload(w);
    for (const over of [{ attempt: undefined }, { ctag: undefined }]) {
      const r = await reg({ ...u.rc, ...over }); expect(r).toMatchObject({ ok: false, state: "unconfirmed", candidates: [{ id: u.rc.itemId }] });
      expect(await reg({ fileName: "same.mp4" })).toMatchObject({ ok: false, state: "unconfirmed", candidates: [{ id: u.rc.itemId }] });   // Check again = listing (no item id)
    }
    expect(w.db.t.files).toHaveLength(0);
    expect(await selectOf(w, { id: u.rc.itemId })).toMatchObject({ ok: true, state: "recorded" });
    expect(await selectOf(w, { id: u.rc.itemId })).toMatchObject({ ok: true, state: "recorded" });          // double click / stale screen: same record
    expect(w.db.t.files).toHaveLength(1); expect(w.db.t.files[0]).toMatchObject({ origin: "selected" });
    expect(w.drive.stop("createUploadSession")).toBe(1);                                                    // never uploaded again
  });
  it("R4: two people, identical name and size, one completes: the winner stays 'uploaded' by its person; the other can only select, which replaces nothing", async () => {
    const w = await world();
    w.as(SUBMITTER); const a = await sess();                                                               // A starts first (own attempt)
    w.as(REVIEWER); const b = await upload(w, "same.mp4", 2);                                              // B starts and completes
    w.as(SUBMITTER);
    expect((await w.drive.handleUploadRequest("PUT", a.address, { "Content-Range": "bytes 0-999/1000" }, bytes(1000, 3))).status).toBe(409);
    expect(await reg({ ...b.rc, attempt: undefined })).toMatchObject({ ok: false, state: "unconfirmed" });            // no attempt of A's own: nothing recorded automatically
    expect(await reg({ ...b.rc, attempt: b.s.attempt ?? undefined })).toMatchObject({ ok: false, state: "unconfirmed" });   // B's attempt is bound to B: A cannot use it
    // KNOWN LIMIT (documented, not closed): an attempt binds person + folder + name + size, not the item, so a hand-made client holding A's attempt AND B's completion tags (never shown by the app) is not told apart from B's own.
    expect(w.db.t.files).toHaveLength(0);
    w.as(REVIEWER); expect(await reg(b.rc)).toMatchObject({ ok: true, state: "recorded" });
    const winner = { ...w.db.t.files[0]! };
    w.as(SUBMITTER);
    const cands = await reg({ fileName: "same.mp4" }); expect(cands).toMatchObject({ ok: false, state: "unconfirmed" });
    expect(await selectOf(w, { id: b.rc.itemId })).toMatchObject({ ok: true, state: "recorded" });
    expect(w.db.t.files).toHaveLength(1); expect(w.db.t.files[0]).toMatchObject({ origin: winner.origin, uploaded_by: winner.uploaded_by, cloud_revision: winner.cloud_revision });
    w.drive.edit(b.rc.itemId, bytes(1000, 9));                                                              // B's file is edited; A's stale screen
    expect(await recordTaskFileSelection({ projectId: P, taskId: T, language: "en", itemId: b.rc.itemId, versionId: winner.cloud_revision as string })).toMatchObject({ ok: false, code: "changed" });
    expect(w.db.t.files).toHaveLength(1);
  });
  it("R4: an incomplete folder read never reports candidates (nor an empty list) after an unproven completion", async () => {
    const w = await world(); const u = await upload(w);
    const real = w.drive.listChildren.bind(w.drive); let n = 0; w.drive.listChildren = async (id: string, cur: string | null) => ({ ...(await real(id, cur)), nextCursor: `c${n++}` });
    for (const over of [{ ctag: undefined }, { itemId: undefined, ctag: undefined, etag: undefined }]) {
      const r = await reg({ ...u.rc, ...over }); expect(r).toMatchObject({ ok: false, code: "incomplete" }); expect(r).not.toHaveProperty("candidates");
    }
  });
});

// ROUND 2 (QA section 4): authority is decided by the database BEFORE any Microsoft access.
describe("R2: approval asks the database first; zero Graph calls when it refuses", () => {
  const graphCalls = (w: W) => w.drive.requests.length;
  it("pilot ON, cloud files OFF: approving a cloud submission makes ZERO Microsoft calls and approves nothing", async () => {
    const w = await world(); const r = await submit(w); w.db.t.cloud = false; w.drive.requests.length = 0;
    expect(await approveFor(w, r.cloud!.outputVersionId!)).toMatchObject({ kind: "blocked" });
    expect(graphCalls(w)).toBe(0); expect(w.db.t.versions[0]!.status).toBe("awaiting");
  });
  it("approved configuration differs from the configured one (site changed), or the owner verification is expired / changed: zero Microsoft calls", async () => {
    const a = await world(); const ra = await submit(a); (a.rt as { refs: { site: string } }).refs.site = "another-site"; a.drive.requests.length = 0;
    expect(await approveFor(a, ra.cloud!.outputVersionId!)).toMatchObject({ kind: "blocked", message: expect.stringMatching(/approved/i) }); expect(graphCalls(a)).toBe(0);
    for (const v of ["expired", "changed", "not_verified"]) { const b = await world(); const rb = await submit(b); b.db.t.verification = v; b.drive.requests.length = 0;
      expect(await approveFor(b, rb.cloud!.outputVersionId!)).toMatchObject({ kind: "blocked", message: expect.stringMatching(/verif/i) }); expect(graphCalls(b)).toBe(0); }
  });
  it("anti-self-approval is refused before any Microsoft call, and a legitimate reviewer still approves with the fresh check", async () => {
    const w = await world(); const r = await submit(w); w.drive.requests.length = 0;
    expect(await approveWithFreshCheck(P, r.cloud!.outputVersionId!, null)).toMatchObject({ kind: "blocked", message: expect.stringMatching(/own submission/) }); expect(graphCalls(w)).toBe(0);
    expect(await approveFor(w, r.cloud!.outputVersionId!)).toMatchObject({ kind: "done" }); expect(w.db.t.calls.indexOf("proj_cloud_approval_precheck")).toBeLessThan(w.db.t.calls.indexOf("proj_pilot_decide_approved_meta"));
    expect(w.drive.stop("getItem")).toBeGreaterThan(0);
  });
  it("a rename of the Protected copy (eTag moves, content does not) is still approved; a content change is not", async () => {
    const w = await world(); const r = await submit(w); const id = w.db.t.copies[0]!.protected_item_id;
    w.drive.rename(id, "renamed-by-owner.mp4");
    expect(await approveFor(w, r.cloud!.outputVersionId!)).toMatchObject({ kind: "done" });
  });
});

describe("R2: project working-file addresses prove the workspace is still where it was prepared", () => {
  it("a workspace folder moved outside Working is refused before any address is issued", async () => {
    const w = await world();
    const fileId = w.db.call("proj_cloud_file_record", { p_item: w.src.id, p_revision: w.src.versionId, p_etag: w.src.etag, p_name: "opening.mp4", p_size: 2000, p_origin: "selected" }).data as string;
    expect(await getCloudFileAddress(P, fileId)).toMatchObject({ ok: true });
    w.drive.move(w.ws.rootItemId, w.drive.protectedRootId);
    expect(await getCloudFileAddress(P, fileId)).toMatchObject({ ok: false, state: "refused" }); expect(w.drive.stop("issueBoundAddress")).toBe(1);
  });
});

// ROUND 2 (QA section 5): the same copy is recovered from the database's record, never from the browser or a name.
describe("R2: delayed copy recovery uses the server-recorded attempt", () => {
  async function delayed() { const w = await world(); w.drive.copyMaterialisesAtCompletion = true; w.drive.copyPollsUntilDone = 99; const r = await submit(w); return { w, vid: r.cloud!.outputVersionId!, r }; }
  const checkWith = (w: W, vid: string, over: Record<string, unknown> = {}) => checkCloudSubmission({ projectId: P, taskId: T, language: "en", itemId: w.src.id, versionId: w.src.versionId!, outputVersionId: vid, ...over } as never);
  it("reload, delayed completion and Check again with stale browser values: one copy, one version, one evidence", async () => {
    const { w, vid, r } = await delayed(); expect(r.cloud).toMatchObject({ state: "copying" });
    expect((await checkWith(w, vid)).cloud).toMatchObject({ state: "copying" }); expect(w.db.t.copies).toHaveLength(0);
    w.drive.settleCopies();
    expect(await checkWith(w, vid)).toMatchObject({ ok: true, state: "verified" });
    expect(await checkWith(w, vid)).toMatchObject({ ok: true, state: "verified" });             // pressing it again changes nothing
    expect(w.db.t.copies).toHaveLength(1); expect(w.db.t.versions).toHaveLength(1); expect(w.drive.stop("startCopy")).toBe(1);
    expect(w.db.t.calls).toContain("proj_copy_attempt_resume");
  });
  it("a replaced same-name claim folder (new id) is refused even with an equal-size file in it; nothing registers, nothing is deleted", async () => {
    const { w, vid } = await delayed(); const att = w.db.t.attempts[0]!;
    const old = (await w.drive.getItem(att.folder_item))!; const parent = old.parentId!;
    w.drive.remove(old.id); const fake = await w.drive.ensureFolder(parent, att.folder); w.drive.put(fake.id, "opening.mp4", bytes(2000, 1));
    const c = await checkWith(w, vid);
    expect(c.cloud).toMatchObject({ ok: false, state: "stale", code: "copy_ambiguous" }); expect(w.db.t.copies).toHaveLength(0);
  });
  it("a conflicting monitor result (the database recorded another destination) is refused", async () => {
    const { w, vid } = await delayed(); w.drive.settleCopies();
    w.db.t.attempts[0]!.expected = "some-other-item";
    expect((await checkWith(w, vid)).cloud).toMatchObject({ ok: false, code: "copy_ambiguous" }); expect(w.db.t.copies).toHaveLength(0);
  });
  it("a file in the folder that is older than the attempt (not credibly this copy) is refused", async () => {
    const { w, vid } = await delayed(); const att = w.db.t.attempts[0]!;
    const was = w.drive.clock; w.drive.clock = () => w.db.t.now - 60 * MIN; w.drive.put(att.folder_item, "opening.mp4", bytes(2000, 1)); w.drive.clock = was;
    expect((await checkWith(w, vid)).cloud).toMatchObject({ ok: false, code: "copy_ambiguous" }); expect(w.db.t.copies).toHaveLength(0);
  });
  it("a copy without a reported revision is not indefinitely 'copying': within the grace it waits, after it Submit again is offered", async () => {
    const { w, vid } = await delayed(); w.drive.settleCopies();
    const real = w.drive.getItem.bind(w.drive); const att = w.db.t.attempts[0]!;
    w.drive.getItem = async (id: string) => { const it = await real(id); return it && it.parentId === att.folder_item ? { ...it, versionId: null } : it; };
    expect((await checkWith(w, vid)).cloud).toMatchObject({ state: "copying" });
    w.db.t.now += 11 * MIN;
    expect((await checkWith(w, vid)).cloud).toMatchObject({ ok: false, state: "stale", canSubmitAgain: true });
  });
  it("a transient read failure is a retry, never Submitted and never lost; the next Check again completes", async () => {
    const { w, vid } = await delayed(); w.drive.settleCopies();
    w.drive.failNext({ op: "listChildren", kind: "unavailable", times: 1 });
    expect((await checkWith(w, vid)).cloud).toMatchObject({ ok: false, state: "retry" }); expect(w.db.t.copies).toHaveLength(0);
    expect(await checkWith(w, vid)).toMatchObject({ ok: true, state: "verified" }); expect(w.db.t.copies).toHaveLength(1);
  });
  it("a late result of a superseded attempt can never register: Submit again after the grace starts a new attempt and only that one counts", async () => {
    const { w, vid } = await delayed();
    w.db.t.now += 11 * MIN;
    const again = await submit(w); expect(again.cloud).toMatchObject({ state: "copying" }); expect(w.db.t.attempts).toHaveLength(2);
    w.drive.settleCopies();                                                                     // BOTH copies land
    expect(await checkWith(w, vid)).toMatchObject({ ok: true, state: "verified" });
    expect(w.db.t.copies).toHaveLength(1); expect(w.db.t.copies[0]!.attempt_no).toBe(2); expect(w.db.t.versions).toHaveLength(1);
  });
  it("the source edited after the claim ends the attempt as changed even when the copy is complete", async () => {
    const { w, vid } = await delayed(); w.drive.settleCopies(); w.drive.edit(w.src.id, bytes(2100, 6));
    expect((await checkWith(w, vid)).cloud).toMatchObject({ ok: false, state: "changed", code: "source_changed" }); expect(w.db.t.copies).toHaveLength(0);
    expect((await checkWith(w, vid)).cloud).toMatchObject({ state: "changed" });
  });
});

describe("R2: cost and truth of the version listing", () => {
  it("50 versions on a bilingual task cost two table reads and ONE batch rpc, not two calls per version; the latest number is task-wide", async () => {
    const w = await world();
    for (let n = 1; n <= 50; n++) w.db.t.versions.push({ id: `00000000-0000-4000-8000-${String(900 + n).padStart(12, "0")}`, project_id: P, task_id: T, version_no: n, status: "awaiting", file_id: "f", attached_at: "2027-03-01T00:00:00Z", note: null, language: n % 2 ? "en" : "ar" });
    w.db.t.calls.length = 0;
    const r = await listTaskSubmissions(P, T);
    expect(r.ok && r.versions!.length).toBe(50);
    expect(w.db.t.calls.filter((c) => c === "proj_output_versions_summary")).toHaveLength(1);
    expect(w.db.t.calls.length).toBe(1);                                                        // the app made exactly ONE rpc request for 50 versions (before: 100, two per version)
    const l = await listTaskWorkingFiles(P, T, "en"); expect(l.latestVersionNo).toBe(50);     // the other language's versions count: the real latest, even for an empty folder
  });
  it("a failed latest-version read is 'unknown', never zero; an empty task is a real zero (null)", async () => {
    const w = await world(); let l = await listTaskWorkingFiles(P, T, "en"); expect(l).toMatchObject({ ok: true, latestVersionNo: null }); expect(l.latestUnknown).toBeFalsy();
    w.db.t.rpcFail.add("proj_task_latest_output"); l = await listTaskWorkingFiles(P, T, "en"); expect(l.latestUnknown).toBe(true); expect(l.latestVersionNo).toBeUndefined();
    const s = await world(); s.db.t.rpcFail.add("proj_output_versions_summary"); await submit(s); s.db.t.rpcFail.add("proj_output_versions_summary");
    expect((await listTaskSubmissions(P, T)).versions![0]).toMatchObject({ evidence: "unknown", copy: null });
  });
});

describe("R3: the actual task and project are verified at registration, approval, open and download", () => {
  async function slow() { const w = await world(); w.drive.copyMaterialisesAtCompletion = true; w.drive.copyPollsUntilDone = 1000; return w; }
  const registered = (w: W) => w.db.t.calls.includes("proj_cloud_copy_register");
  const otherProject = async (w: W) => (await w.drive.ensureFolder(w.drive.protectedRootId, "OTHER-P-9")).id;
  it("unchanged: a copy in its recorded folder under this project's Protected folder registers, opens, downloads and approves", async () => {
    const w = await world(); const r = await submit(w); const vid = r.cloud!.outputVersionId!;
    expect(r.cloud).toMatchObject({ ok: true, state: "ready" });
    w.as(REVIEWER); try { expect(await getSubmittedCopyAddress(P, vid)).toMatchObject({ ok: true }); } finally { w.as(SUBMITTER); }
    expect(await approveFor(w, vid)).toMatchObject({ kind: "done" });
  });
  it("wrong task: moving the source into ANOTHER task's folder while the copy is pending never reaches the registration RPC; putting it back lets Check again finish", async () => {
    const w = await slow(); const r = await submit(w); const vid = r.cloud!.outputVersionId!;
    expect(r.cloud).toMatchObject({ state: "copying" });
    const otherTask = (await w.drive.ensureFolder((await w.drive.ensureFolder((await w.drive.ensureFolder(w.ws.rootItemId, "Work")).id, "00000000-0000-4000-8000-0000000000ff")).id, "en")).id;
    w.drive.move(w.src.id, otherTask); w.drive.settleCopies();
    expect(await check(w, vid)).toMatchObject({ ok: false, cloud: { state: "refused", code: "source_moved", canCheckAgain: true } });
    expect(registered(w)).toBe(false); expect(w.db.t.copies).toHaveLength(0); expect(w.db.t.attempts[0]!.state).toBe("started");   // reversible: the attempt is not marked
    w.drive.move(w.src.id, w.lf.id);
    expect(await check(w, vid)).toMatchObject({ ok: true, cloud: { state: "ready" } }); expect(w.db.t.copies).toHaveLength(1); expect(w.drive.stop("startCopy")).toBe(1);
  });
  it("moved ancestor: the whole project folder moved outside Protected while the copy is pending never reaches the registration RPC", async () => {
    const w = await slow(); const r = await submit(w); const vid = r.cloud!.outputVersionId!;
    const projectFolder = w.db.t.attempts[0]!.parent as string;
    w.drive.move(projectFolder, w.ws.rootItemId); w.drive.settleCopies();
    expect(await check(w, vid)).toMatchObject({ ok: false, cloud: { code: "copy_misplaced" } });
    expect(registered(w)).toBe(false); expect(w.db.t.copies).toHaveLength(0);
  });
  it("wrong project in the same root: the attempt folder moved under ANOTHER project's Protected folder is refused at registration", async () => {
    const w = await slow(); const r = await submit(w); const vid = r.cloud!.outputVersionId!;
    w.drive.move(w.db.t.attempts[0]!.folder_item as string, await otherProject(w)); w.drive.settleCopies();
    const c = await check(w, vid);
    expect(c.ok).toBe(false); expect(registered(w)).toBe(false); expect(w.db.t.copies).toHaveLength(0);
  });
  it("delayed results: the source moved (or the project folder replaced) in the instant between the status answer and the registration is still refused", async () => {
    const a = await world(); const orig = a.drive.getCopyStatus.bind(a.drive);
    a.drive.getCopyStatus = async (h) => { const s = await orig(h); a.drive.move(a.src.id, a.ws.rootItemId); return s; };
    expect((await submit(a)).cloud).toMatchObject({ ok: false, code: "source_moved" }); expect(registered(a)).toBe(false);
    const b = await world(); const gi = b.drive.getItem.bind(b.drive); let n = 0;
    b.drive.getItem = async (id) => { const x = await gi(id); if (x && !x.isFolder && x.name === "opening.mp4" && x.id !== b.src.id && ++n === 1) b.drive.move(b.db.t.attempts[0]!.folder_item as string, await otherProject(b)); return x; };   // the destination is read, then the folder moves
    const rb = await submit(b); expect(rb.cloud?.ok).toBe(false); expect(registered(b)).toBe(false); expect(b.db.t.copies).toHaveLength(0);
  });
  it("approval, open and download refuse the same copy once it sits under a DIFFERENT project (moved file, moved folder, moved project folder) and never approve", async () => {
    for (const mutate of ["file", "folder", "projectFolder"] as const) {
      const w = await world(); const r = await submit(w); const vid = r.cloud!.outputVersionId!; const at = w.db.t.attempts[0]!;
      if (mutate === "file") w.drive.move(w.db.t.copies[0]!.protected_item_id, await otherProject(w)); else if (mutate === "folder") w.drive.move(at.folder_item as string, await otherProject(w)); else w.drive.move(at.parent as string, w.ws.rootItemId);
      expect(await approveFor(w, vid), mutate).toMatchObject({ kind: "blocked" }); expect(w.db.t.versions[0]!.status).toBe("awaiting");
      w.as(REVIEWER); try { expect(await getSubmittedCopyAddress(P, vid), mutate).toMatchObject({ ok: false }); } finally { w.as(SUBMITTER); }
    }
  });
  it("working edit after a verified submission (rule b): the Protected copy is the immutable snapshot, so approval and open still work; a changed Protected revision is never accepted (rule a is the 'source edited DURING the copy' test)", async () => {
    const w = await world(); const r = await submit(w); const vid = r.cloud!.outputVersionId!;
    w.drive.edit(w.src.id, bytes(2000, 42));                                                    // the Working file is edited after the evidence was recorded
    expect(await check(w, vid)).toMatchObject({ ok: true, cloud: { state: "ready" } });
    w.as(REVIEWER); try { expect(await getSubmittedCopyAddress(P, vid)).toMatchObject({ ok: true }); } finally { w.as(SUBMITTER); }
    expect(await approveFor(w, vid)).toMatchObject({ kind: "done" });
    const w2 = await world(); const r2 = await submit(w2); w2.drive.edit(w2.db.t.copies[0]!.protected_item_id, bytes(2000, 43));   // a CHANGED Protected revision
    expect(await approveFor(w2, r2.cloud!.outputVersionId!)).toMatchObject({ kind: "blocked" }); expect(w2.db.t.versions[0]!.status).toBe("awaiting");
  });
  it("an unreadable or missing recorded folder is a retry, never a pass (approval and open)", async () => {
    const w = await world(); const r = await submit(w); const vid = r.cloud!.outputVersionId!;
    (state.admin as { from: unknown }).from = () => { throw new Error("down"); };
    expect(await approveFor(w, vid)).toMatchObject({ kind: "blocked", message: expect.stringMatching(/try again/i) });
    w.as(REVIEWER); try { expect(await getSubmittedCopyAddress(P, vid)).toMatchObject({ ok: false }); } finally { w.as(SUBMITTER); }
    expect(w.db.t.versions[0]!.status).toBe("awaiting");
  });
  it("a placement read that fails is a retry with no registration; the same copy registers once Microsoft answers", async () => {
    const w = await slow(); const r = await submit(w); const vid = r.cloud!.outputVersionId!; w.drive.settleCopies();
    const gi = w.drive.getItem.bind(w.drive); let fail = true;
    w.drive.getItem = async (id) => { if (fail && id === w.db.t.attempts[0]!.parent) { throw new (await import("@/lib/m365/types")).CloudError("unavailable", "x"); } return gi(id); };
    expect(await check(w, vid)).toMatchObject({ ok: false, cloud: { state: "retry" } }); expect(registered(w)).toBe(false);
    fail = false; expect(await check(w, vid)).toMatchObject({ ok: true, cloud: { state: "ready" } }); expect(w.db.t.copies).toHaveLength(1);
  });
});

describe("R3: an uncertain copy stays recoverable (a failed status READ is not a failed copy)", () => {
  async function slow() { const w = await world(); w.drive.copyMaterialisesAtCompletion = true; w.drive.copyPollsUntilDone = 0; return w; }
  it("status reads fail (500/502/504 at the adapter, errors here) then the copy lands: pending, one copy request, one evidence record, no duplicate version", async () => {
    const w = await slow(); w.drive.failNext({ op: "getCopyStatus", kind: "unavailable", times: 3 });
    const r = await submit(w); const vid = r.cloud!.outputVersionId!;
    expect(r.cloud).toMatchObject({ ok: true, state: "copying", canCheckAgain: true }); expect(w.db.t.attempts[0]!.state).toBe("started");
    w.drive.settleCopies();
    expect(await check(w, vid)).toMatchObject({ ok: true, cloud: { state: "ready" } });
    expect(await submit(w)).toMatchObject({ ok: true, cloud: { state: "ready" } });           // clicking Submit again later finds the same record
    expect(w.drive.stop("startCopy")).toBe(1); expect(w.db.t.copies).toHaveLength(1); expect(w.db.t.versions).toHaveLength(1); expect(w.db.t.attempts).toHaveLength(1);
  });
  it("an explicit terminal failure from Microsoft ends the attempt at once and Submit again starts a new one", async () => {
    const w = await slow(); w.drive.getCopyStatus = async () => ({ state: "failed" });
    const r = await submit(w);
    expect(r.cloud).toMatchObject({ ok: false, state: "stale", code: "copy_failed", canSubmitAgain: true }); expect(w.db.t.attempts[0]!.state).toBe("abandoned");
    w.drive.getCopyStatus = FakeDriveStatus(w);
    expect(await submit(w)).toMatchObject({ cloud: { ok: true, state: "ready" } }); expect(w.db.t.attempts.map((a) => a.attempt_no)).toEqual([1, 2]); expect(w.db.t.versions).toHaveLength(1);
  });
  it("transient failures that outlast the 10-minute grace: Check again says stale, Submit again starts attempt 2, and only attempt 2 can register", async () => {
    const w = await slow(); w.drive.copyPollsUntilDone = 1000; w.drive.failNext({ op: "getCopyStatus", kind: "unavailable", times: 3 });
    const r1 = await submit(w); const vid = r1.cloud!.outputVersionId!; expect(r1.cloud).toMatchObject({ state: "copying" });
    w.db.t.now += 11 * MIN;
    expect(await check(w, vid)).toMatchObject({ ok: false, cloud: { state: "stale", canSubmitAgain: true } });
    const r2 = await submit(w); expect(r2.cloud).toMatchObject({ state: "copying" });
    w.drive.settleCopies();                                                                     // the stale attempt's copy and the new one both land
    expect(await check(w, vid)).toMatchObject({ ok: true, cloud: { state: "ready" } });
    expect(w.db.t.copies).toHaveLength(1); expect(w.db.t.copies[0]!.attempt_no).toBe(2); expect(w.db.t.versions).toHaveLength(1); expect(w.drive.stop("startCopy")).toBe(2);
  });
});
function FakeDriveStatus(w: W) { return FakeDriveProto.getCopyStatus.bind(w.drive); }
const FakeDriveProto = FakeDrive.prototype;
