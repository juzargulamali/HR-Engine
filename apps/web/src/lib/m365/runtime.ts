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

export type Runtime = { deps: Deps; label: string; test: boolean; maxBytes: number; rootFolderId: string } | { off: true; reason: string };

export function localTestCloud(driveId = "drive-local"): FakeDrive {
  if (!globalThis.__localFakeDrive) globalThis.__localFakeDrive = new FakeDrive(driveId);
  return globalThis.__localFakeDrive;
}

const providers = new Map<string, () => Promise<string>>();
function tokenProvider(tenantId: string, clientId: string) {                              // one provider per app registration, so the token is reused across calls
  const k = `${tenantId}/${clientId}`;
  if (!providers.has(k)) providers.set(k, createGraphTokenProvider({ tenantId, clientId }));
  return providers.get(k)!;
}

export async function getRuntime(o: { db: SupabaseClient; admin: SupabaseClient | null; companyId: string; actorId: string; env?: Record<string, string | undefined> }): Promise<Runtime> {
  const env = o.env ?? process.env;
  const cfg = readM365Config(env);
  const localTest = env.M365_LOCAL_TEST_ADAPTER === "1" && !env.VERCEL && cfg.enabled;
  if (!cfg.enabled) return { off: true, reason: cfg.reason };
  let port: CloudFilePort; let rootFolderId: string; let label: string; let protectedRootId: string | null;
  if (localTest) { const c = localTestCloud(cfg.driveId); port = c; rootFolderId = c.rootId; label = "Test adapter (not Microsoft)"; protectedRootId = c.protectedRootId; }
  else {
    port = createGraphAdapter({ driveId: cfg.driveId, getToken: tokenProvider(cfg.tenantId, cfg.clientId), protectedRootId: env.M365_PROTECTED_ROOT_ITEM_ID, clientId: cfg.clientId, readerIds: (env.M365_PROTECTED_READER_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean) });
    rootFolderId = env.M365_ROOT_ITEM_ID ?? "root";
    label = "Microsoft 365"; protectedRootId = env.M365_PROTECTED_ROOT_ITEM_ID || null;
  }
  const store = createDbStore({ db: o.db, admin: o.admin, companyId: o.companyId, tenantRef: cfg.tenantId, siteRef: cfg.siteId, driveRef: cfg.driveId, actorId: o.actorId });
  return { deps: { enabled: true, port, store, rootFolderId, driveId: cfg.driveId, protectedRootId }, label, test: localTest, maxBytes: cfg.maxProtectedCopyBytes, rootFolderId };
}
