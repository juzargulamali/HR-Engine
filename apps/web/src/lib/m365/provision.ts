import { openWorkspace } from "@/lib/actions/fileWorkspace";

/**
 * When the Microsoft integration is on, prepare the working folder as soon as an enquiry is created or a project is accepted, with the SAME authorisation as the Open working
 * folder button (the database decides; nothing is created for a person who may not). It never changes the business action: a failure is swallowed here, logged without detail,
 * and the person who manages the record sees "Open working folder" to retry. Idempotent: the same record never gets a second folder.
 */
export async function prepareWorkspaceQuietly(kind: "enquiry" | "project", id: string): Promise<void> {
  try { const r = await openWorkspace(kind, id); if (!r.ok && !/switched off|not switched on|off outside|off because|not fully configured|could not be checked|Only the person/.test(r.message)) console.warn(`[files] ${kind} workspace not prepared at creation`); }
  catch { console.warn(`[files] ${kind} workspace not prepared at creation`); }
}
