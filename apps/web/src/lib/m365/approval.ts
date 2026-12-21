import { CRM_MAX_FILE_BYTES } from "@enginious-hr/domain";
import { db, adminClient, scopeOf, runtimeFor } from "./context";
import { verifyEvidence } from "./service";
import { freshMetadataCheck, safeFolderName } from "./metaSubmission";

/** The exact folder name of a project in the Protected area. */
export { safeFolderName };

export type ApprovalOutcome = { kind: "ordinary" } | { kind: "blocked"; message: string } | { kind: "done"; data: Record<string, unknown> };

/**
 * Approving a version that was submitted from a cloud working file. The server re-reads the protected copy NOW, proves it is still the recorded version with the recorded bytes in a
 * folder still proven restricted, and then hands what it saw to ONE database transaction that acts for the reviewer, re-checks authority, evidence and the switch, records the check,
 * decides and consumes the check (`proj_pilot_decide_approved`). Nothing is recorded before that call, so an interruption after the verification leaves no usable approval, and a later
 * attempt is verified again. A version that was never a cloud submission is "ordinary": the caller uses the normal decision.
 */
export async function approveWithFreshCheck(projectId: string, versionId: string, note: string | null): Promise<ApprovalOutcome> {
  const client = await db();
  const st = await client.rpc("proj_pilot_evidence_state", { p_version: versionId });
  if (st.error) return { kind: "blocked", message: "The file evidence could not be loaded, so this cannot be approved yet. Try again." };
  if (st.data === "none") return { kind: "ordinary" };                                        // not a cloud submission: the ordinary approval applies
  // The version names its own project and answers only inside the pilot; the project the screen sent must be that one. Checked BEFORE any cloud contact.
  const own = await client.rpc("proj_protected_copy_get", { p_version: versionId });
  if (own.error) return { kind: "blocked", message: "The file evidence could not be loaded, so this cannot be approved yet. Try again." };
  const owned = (own.data ?? null) as { project_id?: string; evidence_kind?: string; protected_item_id?: string; protected_version_id?: string; protected_etag?: string; protected_ctag?: string | null; size_bytes?: number; state?: string } | null;
  if (!owned) return { kind: "blocked", message: "This file was submitted from Microsoft. Microsoft is not available to you on this record, so it cannot be approved here." };
  if (owned.project_id !== projectId) return { kind: "blocked", message: "This version does not belong to this project, so it cannot be approved here." };
  const scope = await scopeOf(client, "project", projectId);
  if (!scope) return { kind: "blocked", message: "The project could not be loaded, so this cannot be approved yet." };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { kind: "blocked", message: "This file was submitted from Microsoft. It cannot be approved while the Microsoft check is switched off, because its copy cannot be checked." };
  if (owned.evidence_kind === "metadata") return approveMetadata(client, rt, scope.companyId, versionId, owned, note);
  const r = await verifyEvidence(rt.deps, versionId, Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES), safeFolderName(scope.ref));
  if (r.status === "off") return { kind: "blocked", message: "The Microsoft file integration is switched off, so this cannot be approved yet." };
  if (r.status !== "ok") return { kind: "blocked", message: `The submitted file could not be verified just now: ${r.message} It cannot be approved until it is.` };
  try { return { kind: "done", data: (await rt.deps.store.decideApproved?.(versionId, { protectedVersionId: r.copy.protectedVersionId, sha256: r.copy.sha256 }, note)) ?? {} }; }
  catch (e) { return { kind: "blocked", message: (e instanceof Error ? e.message : "The approval was refused.").replace(/^.*?:\s*/, "") }; }
}

/**
 * A metadata-evidence version (Microsoft-managed file; no digest, no bytes read here). The fresh verification re-reads the destination item by its recorded id (revision, eTag, cTag, size, still under the
 * Protected folder, permissions still closed) and only a match is passed to ONE database transaction (`proj_pilot_decide_approved_meta`) that re-checks everything, records the one-time check and runs the
 * ordinary decision (anti-self-approval, reviewer eligibility and the current-version rule live there). Any mismatch: nothing is approved.
 */
async function approveMetadata(client: Awaited<ReturnType<typeof db>>, rt: Exclude<Awaited<ReturnType<typeof runtimeFor>>, { off: true }>, companyId: string, versionId: string,
  c: { protected_item_id?: string; protected_version_id?: string; protected_etag?: string; protected_ctag?: string | null; size_bytes?: number; state?: string }, note: string | null): Promise<ApprovalOutcome> {
  if (c.state !== "verified" || !c.protected_item_id || !c.protected_version_id || !c.protected_etag || c.size_bytes == null) return { kind: "blocked", message: "The protected copy is not verified yet, so this cannot be approved." };
  const v = await client.rpc("file_protected_verification_state", { p_company: companyId });
  if (v.error) return { kind: "blocked", message: "The owner's verification of the Protected folder could not be checked, so this cannot be approved yet. Try again." };
  if (v.data !== "valid") return { kind: "blocked", message: "The owner's verification of the Protected folder is missing, expired or no longer matches, so this cannot be approved. Ask the owner." };
  const f = await freshMetadataCheck({ port: rt.deps.port, driveId: rt.deps.driveId, protectedRootId: rt.deps.protectedRootId ?? null, protectedOwnerIds: rt.deps.protectedOwnerIds ?? [], appId: rt.deps.appId ?? "" },
    { itemId: c.protected_item_id, revision: c.protected_version_id, etag: c.protected_etag, ctag: c.protected_ctag ?? null, size: Number(c.size_bytes) });
  if (!f.ok) return { kind: "blocked", message: f.message };
  const adm = adminClient(); const { data: auth } = await client.auth.getUser();
  if (!adm || !auth.user) return { kind: "blocked", message: "The trusted server connection is not configured, so this cannot be approved." };
  const r = await adm.rpc("proj_pilot_decide_approved_meta", { p_actor: auth.user.id, p_version: versionId, p_protected_item: c.protected_item_id, p_protected_revision: c.protected_version_id, p_etag: c.protected_etag, p_ctag: c.protected_ctag ?? "", p_size: Number(c.size_bytes), p_note: note });
  if (r.error) return { kind: "blocked", message: (r.error.message || "The approval was refused.").replace(/^.*?:\s*/, "") };
  return { kind: "done", data: (r.data ?? {}) as Record<string, unknown> };
}
