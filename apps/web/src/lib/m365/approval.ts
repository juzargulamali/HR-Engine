import { CRM_MAX_FILE_BYTES } from "@enginious-hr/domain";
import { db, scopeOf, runtimeFor } from "./context";
import { verifyEvidence } from "./service";

/** The exact folder name of a project in the Protected area. */
export const safeFolderName = (ref: string) => ref.replace(/[^A-Za-z0-9._-]+/g, "_");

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
  const owned = (own.data ?? null) as { project_id?: string } | null;
  if (!owned) return { kind: "blocked", message: "This file was submitted from Microsoft. Microsoft is not available to you on this record, so it cannot be approved here." };
  if (owned.project_id !== projectId) return { kind: "blocked", message: "This version does not belong to this project, so it cannot be approved here." };
  const scope = await scopeOf(client, "project", projectId);
  if (!scope) return { kind: "blocked", message: "The project could not be loaded, so this cannot be approved yet." };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { kind: "blocked", message: "This file was submitted from Microsoft. It cannot be approved while the Microsoft check is switched off, because its copy cannot be checked." };
  const r = await verifyEvidence(rt.deps, versionId, Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES), safeFolderName(scope.ref));
  if (r.status === "off") return { kind: "blocked", message: "The Microsoft file integration is switched off, so this cannot be approved yet." };
  if (r.status !== "ok") return { kind: "blocked", message: `The submitted file could not be verified just now: ${r.message} It cannot be approved until it is.` };
  try { return { kind: "done", data: (await rt.deps.store.decideApproved?.(versionId, { protectedVersionId: r.copy.protectedVersionId, sha256: r.copy.sha256 }, note)) ?? {} }; }
  catch (e) { return { kind: "blocked", message: (e instanceof Error ? e.message : "The approval was refused.").replace(/^.*?:\s*/, "") }; }
}
