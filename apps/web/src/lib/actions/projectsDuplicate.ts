"use server";

import { z } from "zod";
import { isFinishedProject } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import { getProjectsContext } from "@/lib/projects/context";
import { loadProjectView } from "@/lib/projects/data";
import { loadDeliveryPlan } from "@/lib/projects/delivery-plan/data";
import { loadOsExtras } from "@/lib/projects/delivery-plan/os-data";
import type { DpLine } from "@/lib/projects/delivery-plan/model";
import { fail, firstIssue, refreshProjects, uuid, type ProjectActionState } from "@/lib/projects/action-utils";

/**
 * Copy an activation's STRUCTURE (Tracker 2A), as drafts. What is copied: the zone, specifications and quantity of the activation, and for each requirement that is not removed its
 * section, description, quantity, supply route, notes and language tag. What is NEVER copied, because none of it is sent: approvals and proposals, holds and reservations, the equipment
 * request line and any stock item link, files and the reference image, task links and tasks, the released state, client inputs, output versions and decisions, verification, dates,
 * milestones, "waits for" links, and change and correction history. A name (the accountable owner, or the person a requirement is assigned to) is copied only when the person ticks it.
 *
 * It uses the same functions as the screen: `proj_dp_save_item` (a new activation; the same zone and name is the same activation), `proj_dp_add_lines` (the same name in the same section is
 * the same requirement) and `proj_dp_set_line_language`. There is no database column for a copy key, so a retry is recognised by name and by `attempt`: the first attempt refuses a name that
 * is already taken (it would be a different activation), a later attempt of the same dialog (a double press, or a dropped connection) accepts it and tops up what is missing, so the
 * copy is created once. The database function repeats every permission check; creating an activation is the Project Manager's (`proj_dp_save_item`).
 */
type S = ProjectActionState & { notice?: string | null };
const ROW_KEYS = ["description", "qty", "notes", "supply_route", "assignee_id"] as const;

export async function duplicateActivationStructure(_prev: S, fd: FormData): Promise<S> {
  const p = z.object({
    projectId: uuid, itemId: uuid, clientKey: uuid, attempt: z.coerce.number().int().min(1).max(50).default(1),
    title: z.string().trim().min(1, "Name the copy").max(200, "The name is at most 200 characters"),
  }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: firstIssue(p.error) };
  const keepNames = new Set(fd.getAll("keepName").map(String).filter(Boolean));
  if (![...keepNames].every((x) => uuid.safeParse(x).success)) return { error: "Choose the names to keep from the list." };

  const ctx = await getProjectsContext();
  if (!ctx) return { error: "Sign in to copy an activation." };
  if (ctx.loadFailed) return { error: "Could not load your Projects access. Nothing was copied; try again." };
  let view;
  try { view = await loadProjectView(ctx, p.data.projectId); } catch { return { error: "Could not load the project. Nothing was copied; try again." }; }
  if (!view) return { error: "Project not found." };
  if (view.level !== "details") return { error: "The Delivery plan is for the people working on this project." };
  if (isFinishedProject(view.project.status)) return { error: "This project is finished, so its Delivery plan is read-only. Nothing was copied." };
  const read = await loadDeliveryPlan(p.data.projectId);
  if (read.state === "not_installed") return { error: "The Delivery plan is not installed in this environment yet." };
  if (read.state === "denied") return { error: "You cannot open this project's Delivery plan." };
  if (read.state === "error") return { error: "Could not load the Delivery plan. Nothing was copied; try again." };
  const plan = read.plan;
  if (!plan.can_manage) return { error: "Only the Project Manager can create an activation, so only they can copy one. A section lead can add requirements to an existing activation with Quick add." };
  const src = plan.items.find((i) => i.id === p.data.itemId);
  if (!src) return { error: "That activation is no longer in the plan. Reload the page." };

  // The language tags travel with the requirements. A failed read says so: the copy is not made without them.
  const ext = await loadOsExtras(p.data.projectId);
  if (ext.state === "error" || ext.state === "denied") return { error: "Could not load the language tags of this activation. Nothing was copied; try again." };
  const lang = new Map(ext.state === "ok" ? ext.extras.line_ext.filter((x) => x.language).map((x) => [x.line_id, x.language as "en" | "ar"]) : []);

  const taken = plan.items.find((i) => i.zone.trim().toLowerCase() === src.zone.trim().toLowerCase() && i.title.trim().toLowerCase() === p.data.title.toLowerCase());
  if (taken?.id === src.id) return { error: "Give the copy a different name from the original." };
  if (taken && p.data.attempt === 1) return { error: `An activation called “${taken.title}” already exists${src.zone ? ` in ${src.zone}` : ""}. Choose another name for the copy.` };

  const ownerOk = src.owner_id && keepNames.has(src.owner_id) ? src.owner_id : null;
  const fields: Record<string, unknown> = { zone: src.zone, title: p.data.title };
  if (src.specs) fields.specs = src.specs;
  if (src.qty != null) fields.qty = Number(src.qty);
  if (ownerOk) fields.owner_id = ownerOk;
  const db = await createClient();
  const made = await db.rpc("proj_dp_save_item", { p_project_id: p.data.projectId, p_item_id: null as never, p_fields: fields as never, p_expected_version: null as never, p_source: "screen" });
  if (made.error) return fail(made.error.message);
  const newId = String((made.data as { id?: string } | null)?.id ?? "");
  if (!newId) return { error: "The copy could not be created. Nothing was copied." };

  const lines: DpLine[] = src.lines;
  const sections = [...new Set(lines.map((l) => l.section))];
  let created = 0, existing = 0;
  for (const section of sections) {
    const of = lines.filter((l) => l.section === section);
    for (let from = 0; from < of.length; from += 50) {
      const chunk = of.slice(from, from + 50);
      const rows = chunk.map((l) => {
        const row: Record<(typeof ROW_KEYS)[number], unknown> = { description: l.description, qty: l.qty != null ? Number(l.qty) : undefined, notes: l.notes ?? undefined, supply_route: l.section === "hardware" ? l.supply_route ?? undefined : undefined, assignee_id: l.assignee_id && keepNames.has(l.assignee_id) ? l.assignee_id : undefined };
        return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined));
      });
      const r = await db.rpc("proj_dp_add_lines", { p_item_id: newId, p_section: section, p_rows: rows as never, p_chain: false });
      if (r.error) { refreshProjects(p.data.projectId); return { error: `${created > 0 ? "The activation was created and some requirements were copied before this refusal; press Copy again to finish. " : "The activation was created but its requirements were not copied; press Copy again to finish. "}${fail(r.error.message).error}` }; }
      const res = (r.data ?? {}) as { lines?: string[]; created?: number; existing?: number };
      created += Number(res.created ?? 0); existing += Number(res.existing ?? 0);
      const ids = res.lines ?? [];
      for (let n = 0; n < chunk.length; n++) {
        const tag = lang.get(chunk[n]!.id); const id = ids[n];
        if (!tag || !id) continue;
        const t = await db.rpc("proj_dp_set_line_language" as never, { p_line_id: id, p_language: tag } as never);
        if (t.error) { refreshProjects(p.data.projectId); return { error: `The requirements were copied, but the language of “${chunk[n]!.description}” was not set: ${fail(t.error.message).error}. Press Copy again to finish.` }; }
      }
    }
  }
  refreshProjects(p.data.projectId);
  const total = lines.length;
  const same = existing > 0 && created === 0;
  return {
    error: null, id: newId,
    notice: `${same ? "That copy already existed, so nothing was added twice." : `Copied “${src.title}” as “${p.data.title}”: ${created} of ${total} requirement${total === 1 ? "" : "s"} added as drafts${existing > 0 ? `, ${existing} already there` : ""}.`} Nothing was released. Approvals, reservations, equipment, files, tasks, inputs, verification and history were not copied.`,
  };
}
