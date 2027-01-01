// D10: the PRODUCTION-CAPABLE adapters of the migration tool, built from the same parts the app uses (the approved-library resolution of row 102, the Microsoft Graph adapter, the service-role reference
// functions, a read-only Supabase source) and nothing new. They are never built by a test against a real service and never built unless ALL of the owner's gates hold (liveGate): the owner has set the
// run switch, named the reviewed manifest by its fingerprint, and supplied the server credentials. In this repository they are exercised ONLY with local fakes at the transport boundary.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createGraphAdapter } from "../graph";
import { resolveApprovedLibrary } from "../approved-library";
import { createRpcRefStore } from "../rpc-refs";
import { supabaseReadOnlySource, type StorageReader } from "./source";
import { supabaseLister, type ObjectLister, type StorageListClient } from "./listing";
import type { CliTarget } from "./cli";
import type { SourcePort } from "./migrate";

export type LiveDeps = {
  admin: Pick<SupabaseClient, "rpc"> & StorageReader & StorageListClient;
  tenantId: string; clientId: string; getToken: () => Promise<string>;
  /** The transport for Microsoft calls. Tests pass a recorded fake; the real run passes nothing (global fetch). */
  fetchImpl?: typeof fetch;
};
export type LiveTarget = { target: CliTarget; source: SourcePort; lister: ObjectLister };

export function liveTarget(d: LiveDeps): LiveTarget {
  const target: CliTarget = {
    refs: createRpcRefStore(d.admin as unknown as SupabaseClient),
    library: (group, companyId) => resolveApprovedLibrary(d.admin, { tenantId: d.tenantId }, group, companyId, (lib) => ({ port: createGraphAdapter({ driveId: lib.driveId, getToken: d.getToken, clientId: d.clientId, ...(d.fetchImpl ? { fetchImpl: d.fetchImpl } : {}) }) })),
    fetchImpl: d.fetchImpl ?? fetch,
  };
  return { target, source: supabaseReadOnlySource(d.admin), lister: supabaseLister(d.admin) };
}

export type GateInput = { env: Record<string, string | undefined>; phase: "inventory" | "transfer" | "transition" | "verify"; manifestHash?: string };
/**
 * ALL of these must hold before a live adapter is built. The check is a pure function of the environment and the owner's named manifest; it reaches nothing. A refusal names WHICH gate is open, never a value.
 *   1. M365_MIGRATE_LIVE=1                         the owner's run switch
 *   2. M365_MIGRATE_LIVE_ACK                       the first 16 characters of the reviewed manifest's fingerprint (or "read-only-inventory" for the first, read-only pass)
 *   3. server credentials present                  tenant, app, storage address and service key
 */
export function liveGate(i: GateInput): { ok: true } | { ok: false; open: string } {
  const e = i.env;
  if (e.M365_MIGRATE_LIVE !== "1") return { ok: false, open: "run_switch_off" };
  const ack = e.M365_MIGRATE_LIVE_ACK ?? "";
  if (i.phase === "inventory" || i.phase === "verify") { if (ack !== "read-only-inventory" && !(i.manifestHash && ack === i.manifestHash.slice(0, 16))) return { ok: false, open: "acknowledgement_missing" }; }
  else if (!i.manifestHash || ack !== i.manifestHash.slice(0, 16)) return { ok: false, open: "acknowledgement_missing" };
  for (const k of ["M365_TENANT_ID", "M365_CLIENT_ID", "M365_MIGRATE_SUPABASE_URL", "M365_MIGRATE_SUPABASE_SERVICE_KEY"]) if (!e[k]) return { ok: false, open: "credentials_missing" };
  return { ok: true };
}

/** The real construction, reached only through liveGate. Lazily imports the client libraries so a refused run loads nothing and contacts nothing. */
export async function liveTargetFromEnv(env: Record<string, string | undefined>): Promise<LiveTarget> {
  const { createClient } = await import("@supabase/supabase-js");
  const { createGraphTokenProvider } = await import("../token");
  const admin = createClient(env.M365_MIGRATE_SUPABASE_URL!, env.M365_MIGRATE_SUPABASE_SERVICE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  return liveTarget({ admin: admin as never, tenantId: env.M365_TENANT_ID!, clientId: env.M365_CLIENT_ID!, getToken: createGraphTokenProvider({ tenantId: env.M365_TENANT_ID!, clientId: env.M365_CLIENT_ID! }) });
}
