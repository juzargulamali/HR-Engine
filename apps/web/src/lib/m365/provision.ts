import { openWorkspace } from "@/lib/actions/fileWorkspace";
import { db } from "@/lib/m365/context";
import { linkProject, planWinTransition, prepareEnquiryContainer } from "@/lib/m365/fm1/actionsCore";

/**
 * When the Microsoft integration is on, prepare the working folder as soon as an enquiry is created or a project is accepted, with the SAME authorisation as the Open working
 * folder button (the database decides; nothing is created for a person who may not). It never changes the business action: a failure is swallowed here, logged without detail,
 * and the person who manages the record sees "Open working folder" to retry. Idempotent: the same record never gets a second folder.
 */
export async function prepareWorkspaceQuietly(kind: "enquiry" | "project", id: string): Promise<void> {
  try { const r = await openWorkspace(kind, id); if (!r.ok && !/switched off|not switched on|off outside|off because|not fully configured|could not be checked|Only the person/.test(r.message)) console.warn(`[files] ${kind} workspace not prepared at creation`); }
  catch { console.warn(`[files] ${kind} workspace not prepared at creation`); }
}

// FM1 (job folder). When FM1 applies to the record the database says so and the legacy route is NOT used, whatever the outcome (no silent fallback from a failed Microsoft route). When it does not apply
// (FM1 off, not installed, not this company, a record that already has a legacy workspace) these return `false` and the caller does exactly what it always did.
/** New enquiry: one job folder, prepared once, saved first (the enquiry exists either way). True = FM1 handled it (pending or ready). */
export async function fm1PrepareContainerQuietly(opportunityId: string): Promise<boolean> {
  try { const r = await prepareEnquiryContainer(await db(), opportunityId); if (r.handled && !r.result.ok) console.warn("[files] job folder pending"); return r.handled; }
  catch { console.warn("[files] job folder not prepared at creation"); return false; }
}
/** PM acceptance: link the project to the enquiry's job folder (never a second workspace). True = FM1 handled it. */
export async function fm1LinkProjectQuietly(projectId: string): Promise<boolean> {
  try { const r = await linkProject(await db(), projectId); if (r.handled && !r.result.ok) console.warn("[files] project folder pending"); return r.handled; }
  catch { console.warn("[files] project folder not linked at acceptance"); return false; }
}
/** Confirmed win: record the planned move to Projects in Progress (no cloud call, no move). Never affects the win. */
export async function fm1PlanWinQuietly(opportunityId: string): Promise<void> {
  try { await planWinTransition(await db(), opportunityId); } catch { /* the plan is offered again on the record */ }
}
