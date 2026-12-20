import type { SupabaseClient } from "@supabase/supabase-js";
import type { ProtectedCopy, RecordedItem, Workspace, WorkspaceStore } from "./service";

// The OS side of the file workspace: every read goes through the database functions of migration 20270124000500 as the signed-in person. The service-role calls are the
// writes of cloud identity and evidence (bind a folder, record an observed item, begin a pilot submission, attest a verified copy, mark evidence, record or discard an approval check): each
// takes the verified actor and the database decides what that person may do; a signed-in client cannot call any of them, so it cannot name a folder, an item or evidence for itself.
type Raw = Record<string, any>;
const fail = (what: string, e: { message: string } | null) => { throw new Error(`${what}: ${e?.message ?? "no answer"}`); };

export type StoreEnv = { db: SupabaseClient; admin: SupabaseClient | null; companyId: string; scope: { kind: "enquiry" | "project"; id: string }; tenantRef: string; siteRef: string; driveRef?: string; actorId: string };

/** The permission read itself failed (not "off"): the screen says it could not load, and nothing is done. */
export class PermissionUnreadable extends Error { constructor() { super("Microsoft availability could not be checked. Nothing was changed. Try again."); } }

/** The recorded workspace is in a different tenant, site or library than the configured one. It is never used. */
export class IncompatibleScope extends Error { constructor() { super("This working folder belongs to a different Microsoft site or library than the one configured, so it is not used."); } }

export function createDbStore(env: StoreEnv): WorkspaceStore {
  const toWs = (j: Raw): Workspace => ({ id: String(j.id), driveRef: String(j.drive_ref), rootItemId: String(j.root_item_id), pathKey: String(j.path_key) });
  return {
    async isEnabled() {
      // Company switch AND this signed-in person listed AND this enquiry or project listed (migration ...0700). A failed read throws: callers say "could not load", never "off" or "on".
      const { data, error } = await env.db.rpc("file_pilot_enabled", { p_kind: env.scope.kind, p_scope: env.scope.id });
      if (error) throw new PermissionUnreadable();
      return data === true;
    },
    async getWorkspace(kind, scopeId) {
      const { data, error } = await env.db.rpc("file_workspace_get", { p_kind: kind, p_scope: scopeId });
      if (error) return fail("could not read the workspace", error);
      if (!data) return null;
      const j = data as Raw;
      if (String(j.tenant_ref) !== env.tenantRef || String(j.site_ref) !== env.siteRef || (env.driveRef && String(j.drive_ref) !== env.driveRef)) throw new IncompatibleScope();
      return toWs(j);
    },
    async authority(kind, scopeId, taskId) {
      const { data, error } = await env.db.rpc("file_folder_authority", { p_kind: kind, p_scope: scopeId, p_task: taskId ?? null });
      if (error) throw new PermissionUnreadable();                                           // a failed read is "could not load", never "no access" or "allowed"
      return data === "provision" || data === "task" || data === "read" ? data : null;
    },
    async lastChecked(workspaceId) {
      const { data, error } = await env.db.rpc("file_item_refs_list", { p_workspace: workspaceId });
      if (error) return null;
      const times = ((data ?? []) as Raw[]).map((r) => String(r.observed_at ?? "")).filter(Boolean).sort();
      return times.length ? times[times.length - 1]! : null;
    },
    async decideApproved(versionId, c, note) {
      if (!env.admin) throw new Error("the trusted server connection is not configured");
      const { data, error } = await env.admin.rpc("proj_pilot_decide_approved", { p_actor: env.actorId, p_version: versionId, p_protected_version: c.protectedVersionId, p_sha256: c.sha256, p_note: note });
      if (error) throw Object.assign(new Error(error.message), { decisionRefused: true });
      return (data ?? {}) as Record<string, unknown>;
    },
    async preflightBind(kind, scopeId, loc) {
      if (!env.admin) throw new Error("the trusted server connection is not configured");
      const { error } = await env.admin.rpc("file_workspace_bind_check", { p_actor: env.actorId, p_kind: kind, p_scope: scopeId, p_tenant: env.tenantRef, p_site: env.siteRef, p_drive: loc.driveRef, p_path_key: loc.pathKey });
      if (error) fail("the folder may not be prepared", error);
    },
    async bindWorkspace(kind, scopeId, loc) {
      if (!env.admin) throw new Error("the trusted server connection is not configured");     // the folder identity is written by the trusted server only, for the verified person
      const { data, error } = await env.admin.rpc("file_workspace_bind", { p_actor: env.actorId, p_kind: kind, p_scope: scopeId, p_tenant: env.tenantRef, p_site: env.siteRef, p_drive: loc.driveRef, p_root_item: loc.rootItemId, p_path_key: loc.pathKey });
      if (error || !data) return fail("could not bind the workspace", error);
      return { id: String(data), driveRef: loc.driveRef, rootItemId: loc.rootItemId, pathKey: loc.pathKey };
    },
    async listRecorded(workspaceId): Promise<RecordedItem[]> {
      const { data, error } = await env.db.rpc("file_item_refs_list", { p_workspace: workspaceId });
      if (error) return fail("could not read the recorded items", error);
      return ((data ?? []) as Raw[]).filter((r) => r.state === "matched").map((r) => ({ driveItemId: String(r.drive_item_id), name: String(r.name), purpose: String(r.purpose), taskId: r.task_id ?? null, language: r.language ?? null }));
    },
    async recordItem(workspaceId, i) {
      if (!env.admin) throw new Error("the trusted server connection is not configured");
      const { error } = await env.admin.rpc("file_item_ref_record", { p_actor: env.actorId, p_workspace: workspaceId, p_item: i.driveItemId, p_purpose: i.purpose, p_task: i.taskId, p_language: i.language, p_name: i.name, p_etag: i.etag, p_version: i.versionId, p_size: i.size, p_state: i.state });
      if (error) fail("could not record the item", error);
    },
    async getProtectedCopy(versionId): Promise<ProtectedCopy | null> {
      const { data, error } = await env.db.rpc("proj_protected_copy_get", { p_version: versionId });
      if (error) return fail("could not read the evidence", error);
      const j = data as Raw | null;
      if (!j || j.state !== "verified") return null;                                         // a changed or withdrawn copy is not evidence
      return { versionId, protectedItemId: String(j.protected_item_id), protectedVersionId: String(j.protected_version_id), sha256: String(j.sha256), sizeBytes: Number(j.size_bytes), verifiedAt: String(j.verified_at) };
    },
    async beginSubmission(versionId, workspaceId) {
      if (!env.admin) throw new Error("the trusted server connection is not configured");
      const begin = await env.admin.rpc("proj_pilot_submission_begin", { p_version: versionId, p_workspace: workspaceId, p_actor: env.actorId });
      if (begin.error) fail("could not begin the submission", begin.error);
    },
    async recordProtectedCopy(workspaceId, c) {
      if (!env.admin) throw new Error("the trusted server connection is not configured");
      await this.beginSubmission!(c.versionId, workspaceId);
      const done = await env.admin.rpc("proj_protected_copy_attest", { p_version: c.versionId, p_source_item: c.sourceItemId, p_source_version: c.sourceVersionId, p_protected_item: c.protectedItemId, p_protected_version: c.protectedVersionId, p_sha256: c.sha256, p_size: c.sizeBytes });
      if (done.error) fail("could not record the evidence", done.error);
    },
    async markEvidence(versionId, state) {
      if (!env.admin) throw new Error("the trusted server connection is not configured");
      const { error } = await env.admin.rpc("proj_protected_copy_mark", { p_version: versionId, p_state: state });
      if (error) fail("could not mark the evidence", error);
    },
  };
}
