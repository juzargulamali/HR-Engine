import type { SupabaseClient } from "@supabase/supabase-js";
import type { ProtectedCopy, RecordedItem, Workspace, WorkspaceStore } from "./service";

// The OS side of the file workspace: every read and write goes through the database functions of migration 20270124000500, as the signed-in person, so the database makes
// each permission decision. The ONLY service-role use is the evidence path (begin a pilot submission, attest a verified copy, mark evidence changed or withdrawn): those
// functions are not callable by an ordinary user, so a client cannot attest anything for itself.
type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const fail = (what: string, e: { message: string } | null) => { throw new Error(`${what}: ${e?.message ?? "no answer"}`); };

export type StoreEnv = { db: SupabaseClient; admin: SupabaseClient | null; companyId: string; tenantRef: string; siteRef: string; actorId: string };

export function createDbStore(env: StoreEnv): WorkspaceStore {
  const toWs = (j: Raw): Workspace => ({ id: String(j.id), driveRef: String(j.drive_ref), rootItemId: String(j.root_item_id), pathKey: String(j.path_key) });
  return {
    async isEnabled() {
      const { data, error } = await env.db.rpc("file_integration_enabled", { p_company_id: env.companyId });
      if (error) return false;                                                               // a failed switch read means OFF, never "on"
      return data === true;
    },
    async getWorkspace(kind, scopeId) {
      const { data, error } = await env.db.rpc("file_workspace_get", { p_kind: kind, p_scope: scopeId });
      if (error) return fail("could not read the workspace", error);
      return data ? toWs(data as Raw) : null;
    },
    async bindWorkspace(kind, scopeId, loc) {
      const { data, error } = await env.db.rpc("file_workspace_bind", { p_kind: kind, p_scope: scopeId, p_tenant: env.tenantRef, p_site: env.siteRef, p_drive: loc.driveRef, p_root_item: loc.rootItemId, p_path_key: loc.pathKey });
      if (error || !data) return fail("could not bind the workspace", error);
      return { id: String(data), driveRef: loc.driveRef, rootItemId: loc.rootItemId, pathKey: loc.pathKey };
    },
    async listRecorded(workspaceId): Promise<RecordedItem[]> {
      const { data, error } = await env.db.rpc("file_item_refs_list", { p_workspace: workspaceId });
      if (error) return fail("could not read the recorded items", error);
      return ((data ?? []) as Raw[]).filter((r) => r.state === "matched").map((r) => ({ driveItemId: String(r.drive_item_id), name: String(r.name), purpose: String(r.purpose), taskId: r.task_id ?? null, language: r.language ?? null }));
    },
    async recordItem(workspaceId, i) {
      const { error } = await env.db.rpc("file_item_ref_record", { p_workspace: workspaceId, p_item: i.driveItemId, p_purpose: i.purpose, p_task: i.taskId, p_language: i.language, p_name: i.name, p_etag: i.etag, p_version: i.versionId, p_size: i.size, p_state: i.state });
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
