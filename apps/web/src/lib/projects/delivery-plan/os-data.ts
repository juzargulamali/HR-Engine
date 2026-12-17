import "server-only";
import { createClient } from "@/lib/supabase/server";
import { isNotInstalled } from "@/lib/projects/errors";
import type { OsExtras } from "./os";

/** Four answers, as everywhere in Projects. `not_installed` is a database that has not applied migration 20270120000400: the Tracker then draws as before. A failed read is never an empty list. */
export type OsExtrasResult = { state: "ok"; extras: OsExtras } | { state: "not_installed" } | { state: "denied" } | { state: "error" };

export async function loadOsExtras(projectId: string): Promise<OsExtrasResult> {
  const { data, error } = await (await createClient()).rpc("proj_dp_os_extras" as never, { p_project_id: projectId } as never);
  if (error) {
    if (isNotInstalled(error)) return { state: "not_installed" };
    if (error.code === "P0002" || error.code === "42501") return { state: "denied" };
    console.error("[projects] os extras load failed", error.message);
    return { state: "error" };
  }
  return data && typeof data === "object" ? { state: "ok", extras: data as unknown as OsExtras } : { state: "error" };
}
