import "server-only";
import { createClient } from "@/lib/supabase/server";
import { isNotInstalled } from "@/lib/projects/errors";
import type { Register, SiteSchedule, WorkOverview } from "./model";

/** Four separate answers, as everywhere in Projects: the data, the migration is not applied here, the database refused this person, or the read failed. */
export type Phase2Result<T> = { state: "ok"; data: T } | { state: "not_installed" } | { state: "denied" } | { state: "error" };

async function read<T>(fn: string, args: Record<string, unknown>): Promise<Phase2Result<T>> {
  const { data, error } = await (await createClient()).rpc(fn as never, args as never);
  if (error) {
    if (isNotInstalled(error)) return { state: "not_installed" };
    if (error.code === "P0002" || error.code === "42501") return { state: "denied" };
    console.error(`[projects] ${fn} failed`, error.message);
    return { state: "error" };
  }
  return data && typeof data === "object" ? { state: "ok", data: data as T } : { state: "error" };
}

/** The deliverables register (every task with an expected output, grouped by the caller), or one task's row. One call, scoped to the reader by the database. */
export const loadRegister = (projectId: string, taskId?: string) => read<Register>("proj_deliverables_register", { p_project_id: projectId, p_task_id: taskId ?? null });
export const loadSiteSchedule = (projectId: string) => read<SiteSchedule>("proj_site_schedule", { p_project_id: projectId });
export const loadWorkOverview = (projectId: string) => read<WorkOverview>("proj_work_overview", { p_project_id: projectId });

export type PlanFileChoice = { id: string; name: string; kind: "file" | "link" | "cloud" };
const CHOICE_KINDS = new Set(["file", "link", "cloud"]);

/**
 * The files the plan will accept for THIS reader, for "choose an existing file". The database decides (proj_plan_file_choices, run as the signed-in person: a restricted file, a protected or submitted
 * Microsoft file, and a Microsoft file for someone not on the pilot are not returned), so nothing unsupported is offered. null = could not load (never an empty list). An empty array is a real "none".
 * A database without the function (older schema) falls back to the ordinary files and links only (never a Microsoft row).
 */
export async function loadProjectFileChoices(projectId: string): Promise<PlanFileChoice[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("proj_plan_file_choices" as never, { p_project_id: projectId } as never);
  if (error) {
    if (!isNotInstalled(error)) return null;
    const old = await supabase.from("proj_files").select("id, kind, label, original_name, url").eq("project_id", projectId).is("deleted_at", null).order("created_at", { ascending: false }).limit(200);
    if (old.error) return null;
    return (old.data ?? []).filter((f) => f.kind === "file" || f.kind === "link").map((f) => ({ id: f.id, kind: f.kind as "file" | "link", name: f.label ?? f.original_name ?? f.url ?? "File" }));
  }
  if (!Array.isArray(data)) return null;
  const out: PlanFileChoice[] = [];
  for (const c of data as unknown[]) {
    const o = c as { id?: unknown; kind?: unknown; name?: unknown } | null;
    if (o && typeof o.id === "string" && o.id && typeof o.kind === "string" && CHOICE_KINDS.has(o.kind) && typeof o.name === "string" && o.name) out.push({ id: o.id, kind: o.kind as PlanFileChoice["kind"], name: o.name });
  }
  return out;
}

/** The same database-scoped list without Microsoft rows: for the task's expected-output attach, which has its own Microsoft route (submit from the task's folder) and never takes a plan reference. */
export async function loadOutputFileChoices(projectId: string): Promise<{ id: string; name: string; kind: "file" | "link" }[] | null> {
  const all = await loadProjectFileChoices(projectId);
  return all === null ? null : all.filter((f): f is { id: string; name: string; kind: "file" | "link" } => f.kind !== "cloud");
}
