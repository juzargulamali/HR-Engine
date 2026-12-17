"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { fail, firstIssue, optionalText, optionalUuid, refreshProjects, uuid, type ProjectActionState } from "@/lib/projects/action-utils";
import { friendlyDpError } from "@/lib/projects/delivery-plan/inputs";
import { creativeChains } from "@/lib/projects/delivery-plan/creative";
import { LANGUAGE_LABELS, type Language } from "@/lib/projects/delivery-plan/os";
import { decideTaskOutput } from "./projectsPhase2";
import { setProjectTaskStatus } from "./projectsDelivery";

/**
 * Languages and verification (migration 20270120000400) and the creative sequence: thin wrappers over proj_dp_set_line_language, proj_dp_set_item_language, proj_dp_verify_line and the
 * EXISTING sequence, output-decision and task-status functions. The database decides who may do what, and refuses "not applicable" while work in that language exists.
 */
type S = ProjectActionState & { notice?: string | null };
const lang = z.enum(["en", "ar"]);
const failed = (e: { code?: string; message: string }): S => ({ error: friendlyDpError(e, (m) => fail(m).error ?? m) });
const flag = z.enum(["true", "false"]).transform((v) => v === "true");
const fdOf = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };

/** Tag a requirement English or Arabic (empty language clears the tag). */
export async function setLineLanguage(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({ projectId: uuid, lineId: uuid, language: z.union([lang, z.literal("")]), was: z.union([lang, z.literal("")]).optional() }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  // The database refuses a stale language with 40001, which PostgREST can retry for a long time: compare first so the person is answered at once (the database stays the last word).
  if (p.data.was !== undefined) {
    const cur = await supabase.from("proj_trk_line_ext" as never).select("language").eq("line_id", p.data.lineId).maybeSingle() as unknown as { data: { language: string | null } | null; error: unknown };
    if (!cur.error && (cur.data?.language ?? "") !== p.data.was && (cur.data?.language ?? "") !== p.data.language) return { error: "The language of this requirement was changed by someone else. Reload the page and try again." };
  }
  const { data, error } = await supabase.rpc("proj_dp_set_line_language" as never, { p_line_id: p.data.lineId, p_language: p.data.language || null, p_expected: p.data.was === undefined ? "*" : p.data.was } as never);
  if (error) return failed(error);
  refreshProjects(p.data.projectId);
  return { error: null, notice: (data as unknown as { unchanged?: boolean } | null)?.unchanged ? "It already had that language." : p.data.language ? `Marked ${LANGUAGE_LABELS[p.data.language]}.` : "Language cleared." };
}

/** Say a language does not apply to an activation, or applies again. The database refuses while work in that language exists and says so. */
export async function setItemLanguage(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({ projectId: uuid, itemId: uuid, language: lang, applicable: flag }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  const { data, error } = await (await createClient()).rpc("proj_dp_set_item_language" as never, { p_item_id: p.data.itemId, p_language: p.data.language, p_applicable: p.data.applicable } as never);
  if (error) return failed(error);
  refreshProjects(p.data.projectId);
  const L = LANGUAGE_LABELS[p.data.language];
  return { error: null, notice: (data as unknown as { unchanged?: boolean } | null)?.unchanged ? `${L} already had that setting.` : p.data.applicable ? `${L} applies to this activation again.` : `${L} marked not applicable.` };
}

/** Verification (for example the device test) is its own fact, apart from approval. */
export async function verifyLine(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({ projectId: uuid, lineId: uuid, verified: flag, note: optionalText }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  const { data, error } = await (await createClient()).rpc("proj_dp_verify_line" as never, { p_line_id: p.data.lineId, p_verified: p.data.verified, p_note: p.data.note ?? null } as never);
  if (error) return failed(error);
  refreshProjects(p.data.projectId);
  return { error: null, notice: (data as unknown as { unchanged?: boolean } | null)?.unchanged ? "Nothing changed." : p.data.verified ? "Marked verified." : "Verification withdrawn." };
}

/**
 * Request a revision of ONE language's requirement, by the existing path:
 *  path "decide": the existing decide action (proj_decide_task_output) on that requirement's current awaiting version, "changes_requested";
 *  path "reopen": the existing task status action (proj_set_task_status) reopening that requirement's task to In progress, with a reason.
 * Before anything is sent it checks, from the database, that the line is tagged with the language asked for, that the task is that line's own task and (decide) that the version belongs
 * to that task. If it cannot confirm, nothing is sent. The other language's task and versions are never named.
 */
export async function requestLanguageRevision(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({ projectId: uuid, lineId: uuid, language: lang, path: z.enum(["decide", "reopen"]), taskId: uuid, versionId: optionalUuid, note: z.string().trim().min(1, "Say what needs changing, so the assignee knows.").max(2000) }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  const d = p.data;
  if (d.path === "decide" && !d.versionId) return { error: "There is no version to send back." };
  const supabase = await createClient();
  const L = LANGUAGE_LABELS[d.language];
  const [line, ext, ver] = await Promise.all([
    supabase.from("proj_dp_lines" as never).select("task_id, project_id").eq("id", d.lineId).maybeSingle() as unknown as Promise<{ data: { task_id: string | null; project_id: string } | null; error?: unknown }>,
    supabase.from("proj_trk_line_ext" as never).select("language").eq("line_id", d.lineId).maybeSingle() as unknown as Promise<{ data: { language: string | null } | null; error?: unknown }>,
    d.path === "decide" ? (supabase.from("proj_task_output_versions" as never).select("task_id").eq("id", d.versionId!).maybeSingle() as unknown as Promise<{ data: { task_id: string } | null; error?: unknown }>) : Promise.resolve(null),
  ]);
  if (!line.data || !ext.data || (ver && !ver.data)) return { error: `Could not confirm that this is the ${L} requirement, so nothing was changed. Reload the page and try again.` };
  if (line.data.project_id !== d.projectId || ext.data.language !== d.language || line.data.task_id !== d.taskId || (ver && ver.data!.task_id !== d.taskId)) return { error: `That is not the ${L} requirement's own task or version, so nothing was changed. Reload the page and try again.` };
  const r = d.path === "decide"
    ? await decideTaskOutput({ error: null }, fdOf({ projectId: d.projectId, versionId: d.versionId!, decision: "changes_requested", note: d.note }))
    : await setProjectTaskStatus({ error: null }, fdOf({ projectId: d.projectId, taskId: d.taskId, to: "in_progress", note: d.note }));
  if (r.error) return { error: r.error };
  return { error: null, notice: d.path === "decide" ? `${L} revision requested. Only the ${L} requirement was sent back; the other language is untouched.` : `${L} task reopened. Only the ${L} requirement was reopened; the other language is untouched.` };
}

/**
 * Create the creative chains for an activation: one chain per language (English, Arabic or both), each step named for its language so the two chains are separate requirements, each
 * tagged with its language. Retrying creates nothing twice (same names = same lines; tagging again changes nothing). A language marked not applicable is refused before anything is created.
 */
export async function addCreativeSequence(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({ projectId: uuid, itemId: uuid, ownerId: optionalUuid, milestoneId: optionalUuid }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  const languages = fd.getAll("language").map(String).filter((x): x is Language => x === "en" || x === "ar");
  const stages = fd.getAll("stage").map((x) => String(x).trim()).filter(Boolean);
  if (languages.length === 0) return { error: "Choose English, Arabic or both." };
  if (stages.length === 0) return { error: "Choose at least one stage." };
  if (stages.length > 12) return { error: "A sequence has at most 12 steps." };
  const supabase = await createClient();
  const na = await (supabase.from("proj_trk_item_langs" as never).select("language, applicable").eq("item_id", p.data.itemId) as unknown as Promise<{ data: { language: string; applicable: boolean }[] | null; error?: unknown }>);
  if (!na.data) return { error: "Could not check which languages apply to this activation, so nothing was added. Reload the page and try again." };
  const blocked = languages.filter((l) => na.data!.some((x) => x.language === l && !x.applicable));
  if (blocked.length > 0) return { error: `${blocked.map((l) => LANGUAGE_LABELS[l]).join(" and ")} is marked not applicable for this activation. Mark it applicable first; nothing was added.` };
  let created = 0, existing = 0;
  for (const chain of creativeChains(languages, stages)) {
    const steps = chain.steps.map((s) => ({ ...s, assignee_id: p.data.ownerId ?? null, ...(p.data.milestoneId ? { milestone_id: p.data.milestoneId } : {}) }));
    const seq = await supabase.rpc("proj_dp_add_sequence" as never, { p_item_id: p.data.itemId, p_section: "content", p_steps: steps } as never);
    if (seq.error) return { error: `${failed(seq.error).error} (${LANGUAGE_LABELS[chain.language]} chain; ${created} new step${created === 1 ? "" : "s"} were added before this. Retrying is safe.)` };
    const r = (seq.data ?? {}) as unknown as { lines?: string[]; created?: number };
    created += Number(r.created ?? 0); existing += (r.lines?.length ?? 0) - Number(r.created ?? 0);
    for (const lineId of r.lines ?? []) {
      const tag = await supabase.rpc("proj_dp_set_line_language" as never, { p_line_id: lineId, p_language: chain.language } as never);
      if (tag.error) return { error: `${failed(tag.error).error} (The ${LANGUAGE_LABELS[chain.language]} steps exist but are not all tagged. Retrying is safe.)` };
    }
  }
  refreshProjects(p.data.projectId);
  return { error: null, notice: existing === 0 ? `${created} step${created === 1 ? "" : "s"} added, tagged by language.` : `${created} new step${created === 1 ? "" : "s"} added; ${existing} already existed and were left as they are. Tags are in place.` };
}
