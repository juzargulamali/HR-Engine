import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createGraphAdapter } from "./graph";
import { FakeDrive } from "./fake";
import { createGraphTokenProvider } from "./token";
import { adminClient } from "./context";
import { readStorageMode } from "./storage-mode";
import { issueUploadAttempt, checkUploadAttempt } from "./uploadAttempt";
import { resolveApprovedLibrary } from "./approved-library";
import { MSG, RefConflict, type AccessGroup, type PrivateDeps, type PrivateLibrary, type RefRow, type RefStore } from "./private-store";

// The server wiring of private-store.ts: the mode from the database, the approved library of an access group from the environment (and checked by the database when a reference is
// recorded), the Microsoft adapter, the reference store over the service-role functions of row 102, and the server-issued upload attempt. NOT a server action file.
//
// Environment (all server-only, none NEXT_PUBLIC; names only, no value is ever logged):
//   M365_FILES_ENABLED=1 (+ M365_FILES_ENABLED_NONPROD=1 outside production), M365_TENANT_ID, M365_CLIENT_ID   the same app registration as the pilot (no new tenant-wide permission)
//   The DESTINATION (site, library, root folder) is NOT configuration: it is the owner-approved row of file_private_libraries for the company and access group of the record (a dedicated library per
//   company and group; HR in a restricted site). No row, a retired row or another tenant: that file operation is refused with a safe next step before anything is contacted. Nothing falls back to Supabase.
declare global { var __localPrivateDrives: Map<string, FakeDrive> | undefined }

/**
 * The registered Microsoft APP (tenant and client) comes from the environment; the DESTINATION (site, library, root folder) never does. It comes from the owner-approved record for THIS company and
 * access group (file_private_libraries, row 102), read through the service-role function, so two companies can never share one library by configuration and nothing is contacted until the row is known.
 */
export type RegisteredApp = { ok: true; tenantId: string; clientId: string; local: boolean } | { ok: false; reason: string };
export function readRegisteredApp(env: Record<string, string | undefined>): RegisteredApp {
  if (env.M365_FILES_ENABLED !== "1") return { ok: false, reason: "off" };
  const local = env.M365_LOCAL_TEST_ADAPTER === "1" && !env.VERCEL && !env.VERCEL_ENV;
  const known = env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview" || env.VERCEL_ENV === "development";
  if (!local && !known) return { ok: false, reason: "environment" };
  if (!local && env.VERCEL_ENV !== "production" && env.M365_FILES_ENABLED_NONPROD !== "1") return { ok: false, reason: "environment" };
  const tenantId = env.M365_TENANT_ID, clientId = env.M365_CLIENT_ID;
  if (!tenantId || !clientId) return { ok: false, reason: "incomplete" };
  return { ok: true, tenantId, clientId, local };
}
const providers = new Map<string, () => Promise<string>>();
const token = (tenantId: string, clientId: string) => { const k = `${tenantId}/${clientId}`; if (!providers.has(k)) providers.set(k, createGraphTokenProvider({ tenantId, clientId })); return providers.get(k)!; };

export function createRpcRefStore(admin: SupabaseClient): RefStore {
  return {
    async register(a) {
      const r = await admin.rpc("file_private_ref_register", { p_actor: a.actor, p_company: a.company, p_family: a.family, p_record: a.record, p_slot: a.slot, p_purpose: a.purpose, p_tenant: a.lib.tenantRef, p_site: a.lib.siteRef, p_drive: a.lib.driveId, p_root: a.lib.rootItemId, p_item: a.itemId, p_version: a.versionId, p_size: a.size, p_sha256: a.sha256, p_mime: a.mime, p_opaque: a.opaque, p_submission: a.submission, p_legacy_source: a.legacySource ?? null, p_replace: a.replace, p_destination: a.destination ?? null });
      if (r.error?.code === "23505") throw new RefConflict(r.error.message);
      if (r.error || typeof r.data !== "string") throw new Error("reference not recorded");
      return r.data;
    },
    async current(family, record, slot) {
      const r = await admin.rpc("file_private_ref_current", { p_family: family, p_record: record, p_slot: slot });
      if (r.error) throw new Error("reference unreadable");
      const rows = (r.data ?? []) as RefRow[];
      return rows[0] ?? null;
    },
    async bySource(legacyKey) {
      const r = await admin.rpc("file_private_ref_by_source", { p_source: legacyKey });
      if (r.error) throw new Error("reference unreadable");
      return (((r.data ?? []) as RefRow[])[0]) ?? null;
    },
    async remove(actor, refId) { const r = await admin.rpc("file_private_ref_remove", { p_actor: actor, p_ref: refId }); if (r.error) throw new Error("reference not removed"); return r.data === true; },
  };
}

const localUploadFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const drive = [...(globalThis.__localPrivateDrives?.values() ?? [])].find((d) => d.hasUploadSession(url));
  if (!drive) return new Response(null, { status: 404 });
  const h: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { h[k] = v; });
  const b = init?.body; const body = b == null ? null : b instanceof Uint8Array ? b : new Uint8Array(await new Response(b as BodyInit).arrayBuffer());
  const r = await drive.handleUploadRequest(init?.method ?? "GET", url, h, body);
  return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: { ...(r.json ? { "content-type": "application/json" } : {}), ...(r.headers ?? {}) } });
};

/** The dependencies for the signed-in request. `null` when the trusted server connection is not configured: the caller refuses the file operation (never falls back). */
export function privateDeps(env: Record<string, string | undefined> = process.env): PrivateDeps | null {
  const admin = adminClient(); if (!admin) return null;
  const localApp = readRegisteredApp(env);
  return {
    // Server-side uploads (a generated letter) in the LOCAL simulation go to the stand-in drive that owns the session: the fictional upload address cannot be reached by a real network call. Never set outside the local adapter.
    ...(localApp.ok && localApp.local ? { fetchImpl: localUploadFetch } : {}),
    mode: () => readStorageMode(admin),
    async legacyReads() {
      try { const r = await admin.rpc("file_storage_legacy_reads_allowed"); if (r.error) return "unreadable"; return r.data === true ? "allowed" : r.data === false ? "blocked" : "unreadable"; } catch { return "unreadable"; }
    },
    refs: createRpcRefStore(admin),
    attempt: { issue: (b) => issueUploadAttempt(b), check: (t, b) => checkUploadAttempt(t, b) },
    async library(group, companyId) {
      const app = readRegisteredApp(env);
      if (!app.ok) return { ok: false, message: MSG.notReady(group) };
      return resolveApprovedLibrary(admin, app, group, companyId, (lib) => {
        if (app.local) {                                                  // simulation on a developer machine only: never Microsoft, never hosted
          globalThis.__localPrivateDrives ??= new Map();
          let d = globalThis.__localPrivateDrives.get(lib.driveId); if (!d) { d = new FakeDrive(lib.driveId, lib.rootItemId); d.useWallClock(); globalThis.__localPrivateDrives.set(lib.driveId, d); }
          return { port: d, rootItemId: d.rootId };
        }
        return { port: createGraphAdapter({ driveId: lib.driveId, getToken: token(app.tenantId, app.clientId), clientId: app.clientId }) };
      });
    },
  };
}
