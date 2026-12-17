"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { fail, firstIssue, optionalDate, optionalText, optionalUuid, refreshProjects, uuid, type ProjectActionState } from "@/lib/projects/action-utils";
import { friendlyDpError, parseNeededOn } from "@/lib/projects/delivery-plan/inputs";

/**
 * Client / agency / internal input tracking (migration 20270120000100): thin wrappers over proj_dp_save_input, proj_dp_receive_input, proj_dp_decide_input,
 * proj_dp_add_input_feedback and proj_dp_remove_input. The database function, not this file, decides who may do what. Every write that adds something carries a client key
 * (one per dialog open), so a double submit or a retry makes one record, one version or one feedback line. A stale edit (40001) is one fixed sentence.
 */
type S = ProjectActionState & { notice?: string | null };
const key = z.string().trim().min(8, "Reload the page and try again.").max(80);
const version = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int().optional());
const failed = (e: { code?: string; message: string }): S => ({ error: friendlyDpError(e, (m) => fail(m).error ?? m) });
const SAVED_ALREADY = "That input is already in the plan, so nothing was added twice.";

/** Request (no inputId) or edit (inputId + expectedVersion) an input. `neededOn` is `item:<id>`, `line:<id>` or empty. */
export async function saveInput(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({
    projectId: uuid, inputId: optionalUuid, title: optionalText, destination: z.string().optional(), format: z.string().optional(), responsibleKind: z.enum(["client", "agency", "internal"]).optional(),
    responsibleOrg: z.string().optional(), followUpOwnerId: z.string().optional(), deadline: z.string().optional(), neededOn: z.string().optional(), expectedVersion: version, clientKey: key.optional(),
  }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  const d = p.data;
  if (!d.inputId && !d.title) return { error: "Say what is needed (for example \"Arabic logo, vector\")." };
  if (!d.inputId && !d.clientKey) return { error: "Reload the page and try again." };
  if (d.inputId && d.expectedVersion === undefined) return { error: "Reload the page and try again." };
  if (d.followUpOwnerId && !uuid.safeParse(d.followUpOwnerId).success) return { error: "Choose the follow-up owner from the list." };
  if (d.deadline && !optionalDate.safeParse(d.deadline).success) return { error: "Check the deadline." };
  const fields: Record<string, unknown> = {};
  const text = (k: string, v: string | undefined) => { if (v !== undefined) fields[k] = v.trim() === "" ? null : v.trim(); };
  if (d.title) fields.title = d.title;
  text("destination", d.destination); text("format", d.format); text("responsible_org", d.responsibleOrg); text("deadline", d.deadline);
  if (d.responsibleKind) fields.responsible_kind = d.responsibleKind;
  if (d.followUpOwnerId !== undefined) fields.follow_up_owner_id = d.followUpOwnerId === "" ? null : d.followUpOwnerId;
  if (d.neededOn !== undefined) {
    const t = parseNeededOn(d.neededOn);
    if (!t) return { error: "Choose the activation or requirement from the list." };
    fields.item_id = t.itemId; fields.line_id = t.lineId;
  }
  const { data, error } = await (await createClient()).rpc("proj_dp_save_input" as never, { p_project_id: d.projectId, p_input_id: d.inputId ?? null, p_fields: fields, p_expected_version: d.expectedVersion ?? null, p_client_key: d.inputId ? null : d.clientKey ?? null } as never);
  if (error) return failed(error);
  refreshProjects(d.projectId);
  const r = (data ?? {}) as unknown as { id?: string; existing?: boolean };
  return r.existing ? { error: null, id: r.id, notice: SAVED_ALREADY } : { error: null, id: r.id, notice: d.inputId ? "Input saved." : "Input requested." };
}

/** Record what arrived: a new received version (the number is the database's). Retrying with the same key adds none. */
export async function receiveInput(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({ projectId: uuid, inputId: uuid, fileId: optionalUuid, note: optionalText, expectedVersion: version, clientKey: key }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  if (!p.data.fileId && !p.data.note) return { error: "Choose the file that arrived, or say what was received." };
  const { data, error } = await (await createClient()).rpc("proj_dp_receive_input" as never, { p_input_id: p.data.inputId, p_file_id: p.data.fileId ?? null, p_note: p.data.note ?? null, p_expected_version: p.data.expectedVersion ?? null, p_client_key: p.data.clientKey } as never);
  if (error) return failed(error);
  refreshProjects(p.data.projectId);
  const r = (data ?? {}) as unknown as { version_no?: number; existing?: boolean };
  return { error: null, notice: r.existing ? `Version ${r.version_no} was already recorded, so nothing was added twice.` : `Version ${r.version_no} recorded.` };
}

export async function decideInput(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({ projectId: uuid, inputId: uuid, decision: z.enum(["accepted", "rejected", "clarification", "requested", "not_needed"]), note: optionalText, expectedVersion: version }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  if ((p.data.decision === "rejected" || p.data.decision === "clarification") && !p.data.note) return { error: p.data.decision === "rejected" ? "Say what is wrong with it." : "Write the question that needs an answer." };
  const { data, error } = await (await createClient()).rpc("proj_dp_decide_input" as never, { p_input_id: p.data.inputId, p_decision: p.data.decision, p_note: p.data.note ?? null, p_expected_version: p.data.expectedVersion ?? null } as never);
  if (error) return failed(error);
  refreshProjects(p.data.projectId);
  return { error: null, notice: (data as unknown as { unchanged?: boolean } | null)?.unchanged ? "It already had that decision." : "Decision recorded." };
}

/** Dated feedback, optionally with the existing task it led to. */
export async function addInputFeedback(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({ projectId: uuid, inputId: uuid, body: optionalText, taskId: optionalUuid, clientKey: key }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  if (!p.data.body && !p.data.taskId) return { error: "Write the feedback, or choose the task it led to." };
  const { data, error } = await (await createClient()).rpc("proj_dp_add_input_feedback" as never, { p_input_id: p.data.inputId, p_body: p.data.body ?? null, p_task_id: p.data.taskId ?? null, p_client_key: p.data.clientKey } as never);
  if (error) return failed(error);
  refreshProjects(p.data.projectId);
  return { error: null, notice: (data as unknown as { existing?: boolean } | null)?.existing ? "That feedback was already recorded, so nothing was added twice." : "Feedback recorded." };
}

/** Only while nothing was received (the database refuses otherwise and says to mark it not needed). */
export async function removeInput(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({ projectId: uuid, inputId: uuid }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  const { error } = await (await createClient()).rpc("proj_dp_remove_input" as never, { p_input_id: p.data.inputId } as never);
  if (error) return failed(error);
  refreshProjects(p.data.projectId);
  return { error: null, notice: "Input removed." };
}
