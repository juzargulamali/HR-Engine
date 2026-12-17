"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { fail, firstIssue, refreshProjects, uuid, type ProjectActionState } from "@/lib/projects/action-utils";

/**
 * Confirm how the accepted handover's technologies are grouped into activations (Tracker 2A, migration 20270120000400: proj_dp_confirm_scope_links). Thin wrapper: the database function
 * decides who may (the Project Manager, a temporary leader or a founder), refuses the whole batch if the plan moved on since the person opened it, refuses a technology that is
 * already grouped elsewhere, and is retry-safe (a technology already grouped under the same activation is left as it is, so pressing Confirm twice, or reopening the plan, adds nothing).
 * One group per call: several technologies under ONE activation, either an existing one or a new one named here.
 */
type S = ProjectActionState & { notice?: string | null };
const rev = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int().min(0).optional());
const noun = (n: number) => `${n} technolog${n === 1 ? "y" : "ies"}`;

export async function confirmScopeLinks(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({
    projectId: uuid, mode: z.enum(["existing", "new"], { message: "Choose an existing activation, or name a new one." }), expectedRev: rev,
    itemId: z.preprocess((v) => (v === "" || v == null ? undefined : v), uuid.optional()),
    title: z.string().trim().max(200, "The activation name is at most 200 characters").optional(),
  }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  const technologies = [...new Set(fd.getAll("technology").map((x) => String(x).trim()).filter(Boolean))];
  if (technologies.length === 0) return { error: "Choose at least one technology to group." };
  if (technologies.length > 30) return { error: "Group at most 30 technologies at a time." };
  if (p.data.mode === "existing" && !p.data.itemId) return { error: "Choose the activation to group them under." };
  if (p.data.mode === "new" && !p.data.title) return { error: "Name the new activation." };
  const group = p.data.mode === "existing" ? { item_id: p.data.itemId, title: "", technologies } : { item_id: null, title: p.data.title, technologies };
  const { data, error } = await (await createClient()).rpc("proj_dp_confirm_scope_links" as never, { p_project_id: p.data.projectId, p_groups: [group], p_expected_rev: p.data.expectedRev ?? null } as never);
  if (error) return fail(error.message);
  refreshProjects(p.data.projectId);
  const r = (data ?? {}) as { linked?: number; existing?: number; created_items?: number; items?: { title?: string }[] };
  const linked = Number(r.linked ?? 0), existing = Number(r.existing ?? 0), created = Number(r.created_items ?? 0);
  const where = r.items?.[0]?.title ? ` under “${r.items[0].title}”` : "";
  const parts = [
    linked > 0 ? `${noun(linked)} grouped${where}${created > 0 ? `; a new activation was created` : ""}.` : "",
    existing > 0 ? `${linked > 0 ? `${noun(existing)} ${existing === 1 ? "was" : "were"} already grouped there` : `${noun(existing)} grouped${where}`}, nothing added twice.` : "",
  ].filter(Boolean);
  return { error: null, notice: parts.join(" ") || "Nothing changed." };
}
