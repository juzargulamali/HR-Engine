import type { SupabaseClient } from "@supabase/supabase-js";
import { readM365Config } from "./config";
import { createGraphAdapter } from "./graph";
import { FakeDrive } from "./fake";
import { createDbStore } from "./store";
import type { Deps } from "./service";
import type { CloudFilePort } from "./types";

// One place that decides whether the cloud adapter exists at all. OFF is the default: with no switch, or an incomplete configuration, no adapter object is created and no
// network call can happen. Two switches are needed (M365_FILES_ENABLED, and for a non-production host also M365_FILES_ENABLED_NONPROD) AND the database switch, which the
// service asks before every call.
//
// LOCAL TEST ADAPTER: with M365_LOCAL_TEST_ADAPTER=1 on a machine that is not on Vercel, the in-memory FakeDrive replaces Microsoft so a browser can prove the screens. It is
// refused when VERCEL is set, it is labelled "Test adapter (not Microsoft)" on screen, and it makes no network call. It is never a production path.
declare global { var __localFakeDrive: FakeDrive | undefined } // eslint-disable-line no-var

export type Runtime = { deps: Deps; label: string; test: boolean; maxBytes: number; rootFolderId: string } | { off: true; reason: string };

export function localTestCloud(driveId = "drive-local"): FakeDrive {
  if (!globalThis.__localFakeDrive) globalThis.__localFakeDrive = new FakeDrive(driveId);
  return globalThis.__localFakeDrive;
}

async function tokenFrom(env: Record<string, string | undefined>, tenant: string, clientId: string): Promise<string> {
  const secret = env.M365_CLIENT_SECRET;
  if (!secret) throw new Error("the app credential is not configured");
  const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
  });
  if (!res.ok) throw new Error("could not sign the app in");
  return String(((await res.json()) as { access_token?: string }).access_token ?? "");
}

export async function getRuntime(o: { db: SupabaseClient; admin: SupabaseClient | null; companyId: string; actorId: string; env?: Record<string, string | undefined> }): Promise<Runtime> {
  const env = o.env ?? process.env;
  const cfg = readM365Config(env);
  const localTest = env.M365_LOCAL_TEST_ADAPTER === "1" && !env.VERCEL && cfg.enabled;
  if (!cfg.enabled) return { off: true, reason: cfg.reason };
  let port: CloudFilePort; let rootFolderId: string; let label: string;
  if (localTest) { const c = localTestCloud(cfg.driveId); port = c; rootFolderId = c.rootId; label = "Test adapter (not Microsoft)"; }
  else {
    port = createGraphAdapter({ driveId: cfg.driveId, getToken: () => tokenFrom(env, cfg.tenantId, cfg.clientId) });
    rootFolderId = env.M365_ROOT_ITEM_ID ?? "root";
    label = "Microsoft 365";
  }
  const store = createDbStore({ db: o.db, admin: o.admin, companyId: o.companyId, tenantRef: cfg.tenantId, siteRef: cfg.siteId, actorId: o.actorId });
  return { deps: { enabled: true, port, store, rootFolderId, driveId: cfg.driveId }, label, test: localTest, maxBytes: cfg.maxProtectedCopyBytes, rootFolderId };
}
