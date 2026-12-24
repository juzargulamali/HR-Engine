"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { friendlyCrmError } from "@/lib/crm/errors";
import { normalizeNotice } from "@/lib/fm2/model";
import { seedPayload } from "@/lib/fm2/templates";
import type { Fm2ActionResult, Fm2List, Fm2NoticeResult } from "@/lib/fm2/types";
import { loadFm2Items } from "@/lib/fm2/data";

// FM2 file accountability actions. Every action only carries ids, the revision the screen showed and the person's choice; the database decides who may do it (assigner, assignee while still
// eligible, manager who is not the requester or the owner) and writes the audit row in the same transaction. No action here reads email, WhatsApp or Microsoft, sends a notice or changes an approval.
const uuid = z.string().uuid();
const scope = z.enum(["enquiry", "project"]);
const revision = z.number().int().min(1);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid date.").refine((s) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; }, "Choose a valid date.");
const reason = z.string().trim().min(1, "Say why.").max(300, "Keep the reason under 300 characters.");
const db = async () => (await createClient()) as unknown as SupabaseClient;
const isConflict = (e: { code?: string; message: string }) => /changed by someone else|removed from the list by someone else/i.test(e.message);
const stripCode = (m: string) => m.replace(/^\d{5}:\s*/, "");
const refresh = (s: "enquiry" | "project", id: string) => (s === "enquiry" ? revalidatePath(`/sales/opportunities/${id}`) : revalidatePath(`/projects/${id}`, "layout"));
const requestKind = (category: string) => (category === "brief" ? "client_brief" : category === "technical_file" ? "technical_drawing" : "other");
const bad = (p: { error: { issues: { message: string }[] } }): Fm2ActionResult => ({ error: p.error.issues[0]?.message ?? "Check the details." });

async function run(s: "enquiry" | "project", id: string, fn: string, args: Record<string, unknown>): Promise<Fm2ActionResult> {
  const { error } = await (await db()).rpc(fn, args);
  if (error) { if (isConflict(error)) refresh(s, id); return { error: friendlyCrmError(stripCode(error.message)) }; }
  refresh(s, id);
  return { error: null };
}

/** Add the missing template items for an enquiry or project. Existing items are never changed or removed, so evidence and manual edits survive a template change. */
export async function seedRequirements(input: { scope: "enquiry" | "project"; scopeId: string; activations?: { itemId: string; sections: string[]; languages: ("en" | "ar")[] }[] }): Promise<Fm2ActionResult & { seeded?: number }> {
  const p = z.object({ scope, scopeId: uuid, activations: z.array(z.object({ itemId: uuid, sections: z.array(z.string().max(40)).max(20), languages: z.array(z.enum(["en", "ar"])).max(2) })).max(100).optional() }).safeParse(input);
  if (!p.success) return bad(p);
  const sb = await db();
  // The company switch, the pilot boundary and the person's right come FIRST (one cheap read): a disabled or out-of-pilot call writes nothing at all, not even a checklist row.
  const fl = await sb.rpc("fm2_flags");
  if (fl.error) return { error: "File accountability could not be checked. Nothing was changed. Try again." };
  if ((fl.data as { fm2?: boolean } | null)?.fm2 !== true) return { error: "File accountability is not switched on here. Nothing was changed." };
  let activations = p.data.activations;
  if (p.data.scope === "project" && !activations) {
    // the confirmed activations of this project, read as the signed-in person: only released, not removed ones have requirements, and only the languages that really apply
    const [items, lines, langs] = await Promise.all([
      sb.from("proj_dp_items").select("id").eq("project_id", p.data.scopeId).is("removed_at", null).not("released_at", "is", null),
      sb.from("proj_dp_lines").select("item_id, section").eq("project_id", p.data.scopeId).is("removed_at", null),
      sb.from("proj_trk_item_langs").select("item_id, language, applicable").eq("project_id", p.data.scopeId),
    ]);
    if (items.error || lines.error || langs.error) return { error: "The activations could not be loaded. Nothing was changed. Try again." };
    activations = ((items.data ?? []) as { id: string }[]).map((a) => ({
      itemId: a.id,
      sections: [...new Set(((lines.data ?? []) as { item_id: string; section: string }[]).filter((l) => l.item_id === a.id).map((l) => l.section))],
      languages: (["en", "ar"] as const).filter((lg) => ((langs.data ?? []) as { item_id: string; language: string; applicable: boolean }[]).some((x) => x.item_id === a.id && x.language === lg && x.applicable)),
    }));
  }
  const payload = seedPayload(p.data.scope, activations);
  if (p.data.scope === "enquiry") {
    // A Sales item is backed by the enquiry's own checklist row (crm_file_requests). The rows and the items are written by ONE atomic database call (fm2_enquiry_seed), which checks the switch, the pilot boundary and the
    // manage right before anything is written: a stale, partial or refused call leaves no stray row. An existing row is kept as it is.
    const items = payload.filter((t) => t.backing === "crm_request").map((t) => ({ template_key: t.templateKey, category: t.category, label: t.label, stage: t.stage, next_action: t.nextAction ?? null, external: t.awaitingClient === true, crm_kind: requestKind(t.category) }));
    const { data, error } = await sb.rpc("fm2_enquiry_seed", { p_opportunity: p.data.scopeId, p_items: items });
    if (error) return { error: friendlyCrmError(stripCode(error.message)) };
    refresh(p.data.scope, p.data.scopeId);
    return { error: null, seeded: Number((data as { items_added?: number } | null)?.items_added ?? 0) || 0 };
  }
  const items: Record<string, unknown>[] = payload.map((t) => ({ template_key: t.templateKey, category: t.category, label: t.label, stage: t.stage, language: t.language, source_kind: "template", source_id: null, activation_item_id: t.activationItemId, external: t.awaitingClient === true, next_action: t.nextAction ?? null }));
  const { data, error } = await sb.rpc("fm2_item_seed", { p_scope_kind: p.data.scope, p_scope: p.data.scopeId, p_items: items });
  if (error) return { error: friendlyCrmError(stripCode(error.message)) };
  refresh(p.data.scope, p.data.scopeId);
  return { error: null, seeded: Number(data ?? 0) || 0 };
}

/** Who is responsible, by when, at which stage, and the next action. Unset fields stay as they are. The database checks the person is active with access, and who may assign. */
export async function assignItem(input: { scope: "enquiry" | "project"; scopeId: string; itemId: string; expectedRevision: number; ownerId?: string | null; due?: string | null; stage?: string; nextAction?: string | null }): Promise<Fm2ActionResult> {
  const p = z.object({ scope, scopeId: uuid, itemId: uuid, expectedRevision: revision, ownerId: uuid.nullish(), due: day.nullish(), stage: z.enum(["collect", "design", "review", "delivery", "completion"]).optional(), nextAction: z.string().trim().max(300).nullish() }).safeParse(input);
  if (!p.success) return bad(p);
  return run(p.data.scope, p.data.scopeId, "fm2_item_assign", { p_item: p.data.itemId, p_owner: p.data.ownerId ?? null, p_due: p.data.due ?? null, p_stage: p.data.stage ?? null, p_next_action: p.data.nextAction ?? null, p_expected_revision: p.data.expectedRevision });
}

/** Mark an item not applicable or missing (each needs a reason), or reopen it. Never inferred from a deadline: a person decides. */
export async function setItemOutcome(input: { scope: "enquiry" | "project"; scopeId: string; itemId: string; expectedRevision: number; outcome: "open" | "not_applicable" | "missing_confirmed"; reason?: string }): Promise<Fm2ActionResult> {
  const p = z.object({ scope, scopeId: uuid, itemId: uuid, expectedRevision: revision, outcome: z.enum(["open", "not_applicable", "missing_confirmed"]), reason: z.string().trim().max(300).optional() }).safeParse(input);
  if (!p.success) return bad(p);
  if (p.data.outcome !== "open" && !p.data.reason) return { error: "Say why." };
  return run(p.data.scope, p.data.scopeId, "fm2_item_set_status", { p_item: p.data.itemId, p_outcome: p.data.outcome, p_reason: p.data.reason ?? null, p_expected_revision: p.data.expectedRevision });
}

/** Attach one file the app already holds to this one slot (several files = several slots). The database checks the file is usable and the person may attach. */
export async function attachItemFile(input: { scope: "enquiry" | "project"; scopeId: string; itemId: string; expectedRevision: number; fileId: string }): Promise<Fm2ActionResult> {
  const p = z.object({ scope, scopeId: uuid, itemId: uuid, expectedRevision: revision, fileId: uuid }).safeParse(input);
  if (!p.success) return bad(p);
  return run(p.data.scope, p.data.scopeId, "fm2_item_attach_file", { p_item: p.data.itemId, p_file: p.data.fileId, p_expected_revision: p.data.expectedRevision });
}

/** Ask for an exception (not applicable, accept as missing, extend the deadline). It stays "requested" until an authorised manager other than the requester and the owner decides. */
export async function requestException(input: { scope: "enquiry" | "project"; scopeId: string; itemId: string; expectedRevision: number; kind: "not_applicable" | "missing_accepted" | "deadline_extended"; reason: string }): Promise<Fm2ActionResult> {
  const p = z.object({ scope, scopeId: uuid, itemId: uuid, expectedRevision: revision, kind: z.enum(["not_applicable", "missing_accepted", "deadline_extended"]), reason }).safeParse(input);
  if (!p.success) return bad(p);
  return run(p.data.scope, p.data.scopeId, "fm2_exception_request", { p_item: p.data.itemId, p_kind: p.data.kind, p_reason: p.data.reason, p_expected_revision: p.data.expectedRevision });
}

/** Approve or decline a requested exception. Self-decision is refused by the database; with no eligible decider the request stays pending review. */
export async function decideException(input: { scope: "enquiry" | "project"; scopeId: string; itemId: string; approve: boolean; reason?: string }): Promise<Fm2ActionResult> {
  const p = z.object({ scope, scopeId: uuid, itemId: uuid, approve: z.boolean(), reason: z.string().trim().max(300).optional() }).safeParse(input);
  if (!p.success) return bad(p);
  if (!p.data.approve && !p.data.reason) return { error: "Say why it is declined." };
  return run(p.data.scope, p.data.scopeId, "fm2_exception_decide", { p_item: p.data.itemId, p_approve: p.data.approve, p_reason: p.data.reason ?? null });
}

/** A PM names a member and the project files to look at; only files the project may use are accepted by the database. No new role or permission is created. */
export async function openMarketingHandoff(input: { projectId: string; fileIds: string[]; ownerId: string }): Promise<Fm2ActionResult> {
  const p = z.object({ projectId: uuid, fileIds: z.array(uuid).min(1, "Choose at least one file.").max(50), ownerId: uuid }).safeParse(input);
  if (!p.success) return bad(p);
  return run("project", p.data.projectId, "fm2_marketing_handoff_open", { p_project: p.data.projectId, p_files: [...new Set(p.data.fileIds)], p_owner: p.data.ownerId });
}

/** One more bounded page of a record's required files (the page after `offset`). Read as the signed-in person; the database decides what they may see. */
export async function loadMoreFm2Items(scope: "enquiry" | "project", scopeId: string, offset: number): Promise<Fm2List> {
  const ok = z.object({ scope: z.enum(["enquiry", "project"]), scopeId: z.string().uuid(), offset: z.number().int().min(0).max(10_000) }).safeParse({ scope, scopeId, offset });
  if (!ok.success) return { kind: "failed" };
  return loadFm2Items(scope, scopeId, { limit: 50, offset });
}

/** The database's plain words for what an exception means, shown BEFORE a person decides it (an accepted-as-missing item stays Missing and still blocks completion; owner policy is pending). A failed read is "unavailable": the decision is not offered without it. */
export async function explainException(kind: "not_applicable" | "missing_accepted" | "deadline_extended"): Promise<{ text: string | null }> {
  if (!z.enum(["not_applicable", "missing_accepted", "deadline_extended"]).safeParse(kind).success) return { text: null };
  try { const { data, error } = await (await db()).rpc("fm2_exception_explain", { p_kind: kind }); return error || typeof data !== "string" ? { text: null } : { text: data }; } catch { return { text: null }; }
}

/** Read-only: has the working file been seen at a newer revision than the copy submitted for review? Never changes the snapshot or the decision path; a check that cannot be made is said so. */
export async function getReviewerNotice(versionId: string): Promise<Fm2NoticeResult> {
  if (!uuid.safeParse(versionId).success) return { kind: "failed" };
  try {
    const { data, error } = await (await db()).rpc("fm2_review_revision_notice", { p_version: versionId });
    if (error) return /PGRST202|42883|could not find the function/i.test(`${error.code ?? ""} ${error.message}`) ? { kind: "off" } : { kind: "failed" };
    if (data === null || data === undefined) return { kind: "off" };
    if ((data as { off?: boolean }).off === true) return { kind: "off" };
    return { kind: "ok", notice: normalizeNotice(data as Record<string, unknown>) };
  } catch { return { kind: "failed" }; }
}
