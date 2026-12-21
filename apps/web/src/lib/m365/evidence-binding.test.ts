import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeDrive } from "./fake";
import { createGraphAdapter } from "./graph";
import { createDbStore, EvidenceScopeMismatch } from "./store";
import { protectExport, verifyEvidence, type Deps, type ProtectedCopy, type WorkspaceStore } from "./service";

// Evidence belongs to ONE project, tenant, site and library. SIMULATED: in-memory drive and a scripted database; no Microsoft service, token or real storage. Fictional values only.
const enc = (s: string) => new TextEncoder().encode(s);
const row = (o: Record<string, unknown> = {}) => ({ version_id: "ver-1", project_id: "p1", state: "verified", tenant_ref: "t", site_ref: "s", drive_ref: "drive-test", protected_item_id: "X", protected_version_id: "Y", sha256: "a".repeat(64), size_bytes: 4, verified_at: "2027-03-01T00:00:00Z", ...o });
const dbOf = (get: unknown, calls: string[] = []) => ({ rpc: vi.fn(async (fn: string) => { calls.push(fn); return fn === "proj_protected_copy_get" ? { data: get, error: null } : { data: true, error: null }; }) }) as unknown as SupabaseClient;
const storeOf = (db: SupabaseClient, admin: SupabaseClient | null = null, driveRef = "drive-test") => createDbStore({ db, admin, companyId: "co", scope: { kind: "project", id: "p1" }, tenantRef: "t", siteRef: "s", driveRef, actorId: "u1", workingRoot: "root", protectedRoot: "protected-root" });

describe("stored evidence is read only for the project, tenant, site and library it was recorded in", () => {
  it("a version of ANOTHER project, a changed library, a changed site or tenant: nothing is used (EvidenceScopeMismatch), nothing is marked", async () => {
    for (const bad of [{ project_id: "p2" }, { drive_ref: "OTHER-LIBRARY" }, { site_ref: "other-site" }, { tenant_ref: "other-tenant" }]) {
      await expect(storeOf(dbOf(row(bad))).getProtectedCopy("ver-1")).rejects.toBeInstanceOf(EvidenceScopeMismatch);
    }
    expect(await storeOf(dbOf(row())).getProtectedCopy("ver-1")).toMatchObject({ protectedItemId: "X" });
    expect(await storeOf(dbOf(null)).getProtectedCopy("ver-1")).toBeNull();                      // outside the pilot the database returns nothing
  });
  it("service: a mismatch reads NOTHING from the cloud (zero requests) and requests no withdrawn or changed mark", async () => {
    const drive = new FakeDrive(); const marks: string[] = [];
    const store = { ...storeOf(dbOf(row({ drive_ref: "OTHER-LIBRARY" }))), isEnabled: async () => true, markEvidence: async (...a: unknown[]) => { marks.push(String(a[1])); } } as unknown as WorkspaceStore;
    const deps: Deps = { enabled: true, port: drive, store, rootFolderId: "root", protectedRootId: drive.protectedRootId, driveId: drive.driveId };
    const r = await verifyEvidence(deps, "ver-1", 1000);
    expect(r).toMatchObject({ status: "unavailable", message: expect.stringContaining("does not belong") });
    expect(drive.requests).toEqual([]); expect(marks).toEqual([]);
  });
  it("a mark is sent for the NAMED actor with the observed item and revision, and a refused mark (removed while the read was pending) leaves the evidence untouched and gives no stale result", async () => {
    const drive = new FakeDrive(); const item = drive.put("root", "a.mp4", enc("DATA")); const prot = await drive.ensureFolder(drive.protectedRootId, "Submitted");
    const calls: [string, Record<string, unknown>][] = [];
    const admin = { rpc: vi.fn(async (fn: string, a: Record<string, unknown>) => { calls.push([fn, a]); return { data: null, error: { message: "The Microsoft file integration is switched off for this person or this record" } }; }) } as unknown as SupabaseClient;
    const copy = await drive.startCopy(item.id, item.versionId!, prot.id, "c.mp4"); void copy;
    const protectedItem = (await drive.listChildren(prot.id, null)).items[0]!;
    drive.corrupt(protectedItem.id, protectedItem.versionId!);                                       // the read finds a difference, so the server asks to mark it changed
    const store = { ...storeOf(dbOf(row({ protected_item_id: protectedItem.id, protected_version_id: protectedItem.versionId, sha256: "b".repeat(64), drive_ref: drive.driveId })), admin, drive.driveId), isEnabled: async () => true } as unknown as WorkspaceStore;
    const deps: Deps = { enabled: true, port: drive, store, rootFolderId: "root", protectedRootId: drive.protectedRootId, driveId: drive.driveId };
    // the stub drive has the protected item directly under the Protected root's child; use the real recorded ids
    const r = await verifyEvidence(deps, "ver-1", 1000, "Submitted");
    expect(r.status).toBe("retry");                                                            // never "ok" when the mark was refused
    const mark = calls.find(([fn]) => fn === "proj_protected_copy_mark");
    expect(mark).toBeTruthy(); expect(mark![1]).toMatchObject({ p_actor: "u1", p_protected_item: protectedItem.id });
  });
});

describe("the live Graph adapter can refute but never prove protection, so real protected submission stays unavailable", () => {
  it("even a perfect-looking permission list (the app and every expected reader, complete paging) leaves protectExport unavailable and no copy is made", async () => {
    const drive = new FakeDrive();
    const list = { value: [{ grantedToV2: { application: { id: "app" } }, roles: ["write"] }, { grantedToV2: { user: { id: "rev" } }, roles: ["read"] }] };
    const graph = createGraphAdapter({ driveId: "drive-1", getToken: async () => "t", protectedRootId: "PROOT", clientId: "app", readerIds: ["rev"], fetchImpl: (async () => new Response(JSON.stringify(list), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch });
    drive.protectionOf = (id: string) => graph.protectionOf(id);                                       // the real adapter's answer inside the same service
    const item = drive.put("root", "a.mp4", enc("DATA")); const prot = await drive.ensureFolder(drive.protectedRootId, "Submitted");
    const copies: ProtectedCopy[] = [];
    const store = { isEnabled: async () => true, getProtectedCopy: async () => null, beginSubmission: async () => undefined, recordProtectedCopy: async () => { copies.push({} as ProtectedCopy); } } as unknown as WorkspaceStore;
    const deps: Deps = { enabled: true, port: drive, store, rootFolderId: "root", protectedRootId: drive.protectedRootId, driveId: drive.driveId };
    const r = await protectExport(deps, { id: "w", driveRef: drive.driveId, rootItemId: "root", pathKey: "x" }, { versionId: "ver-1", sourceItemId: item.id, protectedFolderId: prot.id, protectedFolderName: "Submitted", maxBytes: 1000 });
    expect(r).toMatchObject({ status: "unavailable", message: expect.stringContaining("could not be proven") });
    expect(copies).toHaveLength(0); expect(drive.stop("startCopy")).toBe(0);
  });
});
