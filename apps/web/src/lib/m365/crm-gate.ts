import type { SupabaseClient } from "@supabase/supabase-js";
import { scopeOf, runtimeFor, type Scope } from "./context";
import type { Runtime } from "./runtime";
import { IncompatibleScope, PermissionUnreadable } from "./store";
import { verifyWorkspaceRoot, type Workspace } from "./service";
import { containerBlock } from "./fm1/actionsCore";

// The gate for the Sales (enquiry) Microsoft-file actions. ORDER IS THE SAFETY RULE, as in fileWorkspace.ts, with one more database answer:
//  (1) environment switches, (2) pilot answer (company switch, listed person, listed enquiry), (3) cloud_files_enabled for the company (file_cloud_enabled), (4) this person's rights,
//  (5) the recorded workspace is the configured one and still where it was prepared. Nothing touches the cloud before all five. A failed read is "could not load", never off and never allowed.
export type Live = Exclude<Runtime, { off: true }>;
export type CrmGate = { stop: { ok: false; message: string; off?: boolean } } | { rt: Live; ws: Workspace; authority: "provision" | "task" | "read"; scope: Scope };
const rank = { read: 1, task: 2, provision: 3 } as const;

export async function crmCloudGate(client: SupabaseClient, opportunityId: string, need: "read" | "provision"): Promise<CrmGate> {
  const scope = await scopeOf(client, "enquiry", opportunityId);
  if (!scope) return { stop: { ok: false, message: "The enquiry could not be loaded." } };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { stop: { ok: false, message: rt.reason, off: true } };
  let authority: "provision" | "task" | "read" | null;
  try {
    if (!(await rt.deps.store.isEnabled())) return { stop: { ok: false, message: "The Microsoft file integration is not switched on for you on this enquiry.", off: true } };
    const on = await client.rpc("file_cloud_enabled", { p_kind: "enquiry", p_scope: opportunityId });
    if (on.error) return { stop: { ok: false, message: "Microsoft file management could not be checked. Nothing was changed. Try again." } };
    if (on.data !== true && on.data !== false) return { stop: { ok: false, message: "Microsoft file management could not be checked. Nothing was changed. Try again." } };
    if (on.data !== true) return { stop: { ok: false, message: "Microsoft file management is not switched on for this company yet. Files are stored in the normal way.", off: true } };
    authority = (await rt.deps.store.authority?.("enquiry", opportunityId, null)) ?? null;
  } catch (e) { return { stop: { ok: false, message: e instanceof PermissionUnreadable ? e.message : "Microsoft availability could not be checked. Nothing was changed. Try again." } }; }
  if (!authority || rank[authority] < rank[need]) return { stop: { ok: false, message: need === "provision" ? "Only the owner of the enquiry or a founder can add files to its Microsoft folder." : "You do not have access to this working folder." } };
  let ws: Workspace | null = null;
  try { ws = await rt.deps.store.getWorkspace("enquiry", opportunityId); }
  catch (e) { return { stop: { ok: false, message: e instanceof IncompatibleScope ? e.message : "The working folder could not be read. Nothing was changed." } }; }
  if (!ws) return { stop: { ok: false, message: "There is no working folder yet. The person who manages this prepares it first." } };
  const paused = await containerBlock(client, ws.id); if (paused) return { stop: { ok: false, message: paused } };   // a job folder being moved or under review pauses file actions (fail closed)
  const moved = await verifyWorkspaceRoot(rt.deps, ws); if (moved) return { stop: { ok: false, message: moved } };
  return { rt, ws, authority, scope };
}
