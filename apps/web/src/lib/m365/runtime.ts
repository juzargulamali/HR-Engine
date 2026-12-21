import type { SupabaseClient } from "@supabase/supabase-js";
import { readM365Config } from "./config";
import { createGraphAdapter } from "./graph";
import { FakeDrive } from "./fake";
import { createDbStore } from "./store";
import { createGraphTokenProvider } from "./token";
import type { Deps } from "./service";
import type { CloudFilePort } from "./types";

// One place that decides whether the cloud adapter exists at all. OFF is the default: with no switch, or an incomplete configuration, no adapter object is created and no
// network call can happen. Two switches are needed (M365_FILES_ENABLED, and for a non-production host also M365_FILES_ENABLED_NONPROD) AND the database switch, which the
// service asks before every call.
//
// LOCAL TEST ADAPTER: with M365_LOCAL_TEST_ADAPTER=1 on a machine that is not on Vercel, the in-memory FakeDrive replaces Microsoft so a browser can prove the screens. It is
// refused when VERCEL is set, it is labelled "Test adapter (not Microsoft)" on screen, and it makes no network call. It is never a production path.
declare global { var __localFakeDrive: FakeDrive | undefined }

export type Runtime = { deps: Deps; label: string; test: boolean; maxBytes: number; rootFolderId: string; /** The configured tenant, site, library and roots exactly as the database compares them with the owner-approved ones (file_integration_config_ok). */ refs?: { tenant: string; site: string; drive: string; workingRoot: string; protectedRoot: string }; /** M365_DIAGNOSTIC=1 in Production only (config.ts). Absent or false means off. */ diagnostic?: boolean } | { off: true; reason: string };

export function localTestCloud(driveId = "drive-local"): FakeDrive {
  if (!globalThis.__localFakeDrive) { globalThis.__localFakeDrive = new FakeDrive(driveId); globalThis.__localFakeDrive.useWallClock(); }   // the application checks creation times against its own clock: the stand-in must not report a fixed future date
  return globalThis.__localFakeDrive;
}

const providers = new Map<string, () => Promise<string>>();
function tokenProvider(tenantId: string, clientId: string) {                              // one provider per app registration, so the token is reused across calls
  const k = `${tenantId}/${clientId}`;
  if (!providers.has(k)) providers.set(k, createGraphTokenProvider({ tenantId, clientId }));
  return providers.get(k)!;
}

export async function getRuntime(o: { db: SupabaseClient; admin: SupabaseClient | null; companyId: string; actorId: string; scope: { kind: "enquiry" | "project"; id: string }; env?: Record<string, string | undefined> }): Promise<Runtime> {
  const env = o.env ?? process.env;
  const hosted = !!env.VERCEL || !!env.VERCEL_ENV;
  const wantsTest = env.M365_LOCAL_TEST_ADAPTER === "1";
  // The test adapter is local only: asking for it on a hosted environment turns the integration OFF (it never falls through to the real adapter).
  if (wantsTest && hosted) return { off: true, reason: "The Microsoft file integration is off: the local test adapter is not allowed on a hosted environment." };
  // Local simulation needs only the master switch and complete settings; it never reads VERCEL_ENV. Without it, the real adapter needs a named hosted environment (config.ts).
  const cfg = wantsTest ? readM365Config({ ...env, VERCEL_ENV: "development", M365_FILES_ENABLED_NONPROD: "1" }) : readM365Config(env);
  const localTest = wantsTest && cfg.enabled;
  if (!cfg.enabled) return { off: true, reason: cfg.reason };
  let port: CloudFilePort; let rootFolderId: string; let label: string; let protectedRootId: string | null;
  if (localTest) { const c = localTestCloud(cfg.driveId); port = c; rootFolderId = c.rootId; label = "Test adapter (not Microsoft)"; protectedRootId = c.protectedRootId; }
  else {
    port = createGraphAdapter({ driveId: cfg.driveId, getToken: tokenProvider(cfg.tenantId, cfg.clientId), protectedRootId: env.M365_PROTECTED_ROOT_ITEM_ID, clientId: cfg.clientId, readerIds: (env.M365_PROTECTED_READER_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean) });
    if (!env.M365_ROOT_ITEM_ID) return { off: true, reason: "The Microsoft file integration is not fully configured (missing M365_ROOT_ITEM_ID: the pilot folder must be named, never the whole library)." };
    rootFolderId = env.M365_ROOT_ITEM_ID;
    label = "Microsoft 365"; protectedRootId = env.M365_PROTECTED_ROOT_ITEM_ID || null;
  }
  const store = createDbStore({ db: o.db, admin: o.admin, companyId: o.companyId, scope: o.scope, tenantRef: cfg.tenantId, siteRef: cfg.siteId, driveRef: cfg.driveId, actorId: o.actorId, workingRoot: rootFolderId, protectedRoot: protectedRootId });
  return { deps: { enabled: true, port, store, rootFolderId, driveId: cfg.driveId, protectedRootId, protectedOwnerIds: cfg.protectedOwnerIds, appId: cfg.clientId }, label, test: localTest, maxBytes: cfg.maxProtectedCopyBytes, rootFolderId, diagnostic: cfg.diagnostic && !localTest, refs: { tenant: cfg.tenantId, site: cfg.siteId, drive: cfg.driveId, workingRoot: rootFolderId, protectedRoot: protectedRootId ?? "" } };
}
