"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/m365/context";
import { activationFolders, confirmAndRunMoveCore, jobFolderView, openFolderCore, parseConfirmation, planMoveCore, prepareEnquiryContainer, prepareProjectJob, reconcileContainerCore, retryMoveCore } from "@/lib/m365/fm1/actionsCore";
import type { ActivationFoldersResult, Fm1Result, JobFolderView, MovePlanResult, MoveRunResult, TransitionKind } from "@/lib/m365/fm1/types";
import { openWorkspaceFolder } from "@/lib/actions/fileWorkspace";

// FM1 job-folder server actions: validation, then the testable core (lib/m365/fm1/actionsCore.ts). A "use server" file exports async functions only; the types live in lib/m365/fm1/types.ts.
// Every action validates the ids it is given, then asks (in this order, with no cloud contact): environment, pilot and approved configuration, the company cloud switch, the FM1 switch,
// this person's rights on this record. No action returns a token or a temporary address, and none stores one.
const uuid = z.string().uuid();
const KINDS = ["to_in_progress", "to_completed", "return_to_in_progress", "return_to_enquiries"] as const;
const BAD: Fm1Result = { ok: false, message: "Missing record.", code: "not_allowed" };
const paths = (kind: "enquiry" | "project", id: string) => kind === "enquiry" ? `/sales/opportunities/${id}` : `/projects/${id}`;

export async function getJobFolderView(kind: "enquiry" | "project", scopeId: string): Promise<JobFolderView> {
  if ((kind !== "enquiry" && kind !== "project") || !uuid.safeParse(scopeId).success) return { mode: "failed", message: "Missing record." };
  return jobFolderView(await db(), kind, scopeId);
}

export async function retryJobContainer(opportunityId: string): Promise<Fm1Result> {
  if (!uuid.safeParse(opportunityId).success) return BAD;
  const r = await prepareEnquiryContainer(await db(), opportunityId);
  revalidatePath(paths("enquiry", opportunityId));
  return r.result;
}

/** Prepare job folder / retry for a project: joins the enquiry's job folder and, when the enquiry has none yet and this person may start it, makes that ONE container first (never a second one). The handover itself is never affected. */
export async function retryProjectFolder(projectId: string): Promise<Fm1Result> {
  if (!uuid.safeParse(projectId).success) return BAD;
  const r = await prepareProjectJob(await db(), projectId);
  revalidatePath(paths("project", projectId));
  return r.result;
}

export async function prepareActivationFolders(projectId: string, itemId: string): Promise<ActivationFoldersResult> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(itemId).success) return { ...BAD, created: [], kept: [], flagged: [] };
  const r = await activationFolders(await db(), projectId, itemId);
  revalidatePath(paths("project", projectId));
  return r;
}

export async function planMove(containerId: string, kind: TransitionKind): Promise<MovePlanResult> {
  if (!uuid.safeParse(containerId).success || !(KINDS as readonly string[]).includes(kind)) return BAD;
  return planMoveCore(await db(), containerId, kind);
}

export async function confirmAndRunMove(transitionId: string, confirmation: { activeEditing: boolean; linkedMedia: boolean; accessBoundary: boolean; documents: boolean; note?: string }): Promise<MoveRunResult> {
  const c = parseConfirmation(confirmation);
  if (!uuid.safeParse(transitionId).success || !c) return { ...BAD, state: "refused" };
  return confirmAndRunMoveCore(await db(), transitionId, c);
}

export async function retryMove(transitionId: string): Promise<MoveRunResult> {
  if (!uuid.safeParse(transitionId).success) return { ...BAD, state: "refused" };
  return retryMoveCore(await db(), transitionId);
}

export async function reconcileContainer(containerId: string, confirmation: { activeEditing: boolean; linkedMedia: boolean; accessBoundary: boolean; documents: boolean; note?: string }): Promise<Fm1Result> {
  const c = parseConfirmation(confirmation);
  if (!uuid.safeParse(containerId).success || !c) return BAD;
  return reconcileContainerCore(await db(), containerId, c);
}

export async function openJobFolder(kind: "enquiry" | "project", scopeId: string): Promise<Fm1Result & { webUrl?: string | null }> {
  if ((kind !== "enquiry" && kind !== "project") || !uuid.safeParse(scopeId).success) return BAD;
  const r = await openFolderCore(await db(), kind, scopeId);
  if (r.legacy) return openWorkspaceFolder(kind, scopeId);                                 // no job folder for this record: the normal Open folder, unchanged
  return { ok: r.ok, message: r.message, code: r.code, webUrl: r.webUrl };
}
