import { CRM_MAX_FILE_BYTES } from "@enginious-hr/domain";
import { db, scopeOf, runtimeFor } from "./context";
import { verifyEvidence } from "./service";

/** The exact folder name of a project in the Protected area. */
export const safeFolderName = (ref: string) => ref.replace(/[^A-Za-z0-9._-]+/g, "_");

/**
 * The server-side gate in front of an approval. For a version that was submitted from a cloud working file it re-reads the protected copy NOW, proves it is still the recorded
 * version with the recorded bytes in a folder still proven restricted, and records ONE short-lived check bound to the person deciding and to that exact copy. The database refuses
 * the approval without that check, whatever path the request took. A version that was never a cloud submission passes straight through (the ordinary approval). Returns a
 * plain sentence when the approval must not go ahead, or null when it may be attempted.
 */
export async function freshApprovalCheck(projectId: string, versionId: string): Promise<string | null> {
  const client = await db();
  const st = await client.rpc("proj_pilot_evidence_state", { p_version: versionId });
  if (st.error) return "The file evidence could not be loaded, so this cannot be approved yet. Try again.";
  if (st.data === "none") return null;                                                        // not a cloud submission: the ordinary approval applies
  const scope = await scopeOf(client, "project", projectId);
  if (!scope) return "The project could not be loaded, so this cannot be approved yet.";
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return "This file was submitted from Microsoft. It cannot be approved while the Microsoft check is switched off, because its copy cannot be checked.";
  const r = await verifyEvidence(rt.deps, versionId, Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES), safeFolderName(scope.ref));
  if (r.status === "off") return "The Microsoft file integration is switched off, so this cannot be approved yet.";
  if (r.status !== "ok") return `The submitted file could not be verified just now: ${r.message} It cannot be approved until it is.`;
  try { await rt.deps.store.recordApprovalCheck?.(versionId, { protectedVersionId: r.copy.protectedVersionId, sha256: r.copy.sha256 }); }
  catch { return "The check could not be recorded, so this cannot be approved yet. Try again."; }
  return null;
}

/** A refused or interrupted decision leaves no usable check behind (the database also expires a check after 30 seconds and refuses it once the switch is off). */
export async function discardApprovalCheck(projectId: string, versionId: string): Promise<void> {
  try {
    const client = await db(); const scope = await scopeOf(client, "project", projectId); if (!scope) return;
    const rt = await runtimeFor(client, scope); if ("off" in rt) return;
    await rt.deps.store.discardApprovalChecks?.(versionId);
  } catch { /* nothing more can be done here */ }
}
