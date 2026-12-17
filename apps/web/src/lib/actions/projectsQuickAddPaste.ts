"use server";

import { z } from "zod";
import { isFinishedProject } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import { getProjectsContext } from "@/lib/projects/context";
import { loadProjectView, memberOptions } from "@/lib/projects/data";
import { loadDeliveryPlan } from "@/lib/projects/delivery-plan/data";
import { DP_SECTIONS } from "@/lib/projects/delivery-plan/model";
import { PASTE_COLUMNS, planPaste, type PastePlan } from "@/lib/projects/delivery-plan/excel/paste-plan";
import { friendlyProjectError } from "@/lib/projects/errors";
import { refreshProjects, uuid } from "@/lib/projects/action-utils";

/**
 * Quick add, paste mode (Tracker 2A). Two server calls, both of which re-read everything on the server and never trust what the screen computed:
 *  - previewPastedLines: reads the plan and the person's rights NOW, checks every cell with the Sheet's rules, and says what a confirm would add, match, skip or refuse. Writes nothing.
 *  - confirmPastedLines: does the same again on the plan as it is at that moment; refuses the whole paste if the plan moved on since the preview (`rev`), if any row is invalid or in a
 *    section the person cannot edit, or if the project is finished. It then sends ONLY the true additions to `proj_dp_add_lines`, which treats the same name in the same section as
 *    the same line, so pressing Confirm twice, or retrying after a dropped connection, adds nothing the second time. The database repeats every permission check.
 */
const request = z.object({
  projectId: uuid, itemId: uuid, text: z.string().max(200_000),
  columns: z.array(z.enum([...PASTE_COLUMNS, "ignore"] as unknown as [string, ...string[]])).min(1).max(16),
  firstRowIsHeader: z.boolean().nullable(), defaultSection: z.enum(DP_SECTIONS),
  milestoneId: z.preprocess((v) => (v === "" || v == null ? undefined : v), uuid.optional()),
});
export type PasteRequest = z.input<typeof request>;
export type PastePreviewResult = { ok: true; rev: number; plan: PastePlan; itemLabel: string } | { ok: false; error: string };
export type PasteConfirmResult = { ok: true; added: number; existing: number; notice: string } | { ok: false; error: string; stale?: boolean };

async function evaluate(raw: PasteRequest): Promise<(PastePreviewResult & { ok: true; milestoneId?: string; itemId: string; projectId: string }) | { ok: false; error: string }> {
  const p = request.safeParse(raw);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "That paste could not be read." };
  const ctx = await getProjectsContext();
  if (!ctx) return { ok: false, error: "Sign in to add requirements." };
  if (ctx.loadFailed) return { ok: false, error: "Could not load your Projects access. Nothing was added; try again." };
  let view;
  try { view = await loadProjectView(ctx, p.data.projectId); } catch { return { ok: false, error: "Could not load the project. Nothing was added; try again." }; }
  if (!view) return { ok: false, error: "Project not found." };
  if (view.level !== "details") return { ok: false, error: "The Delivery plan is for the people working on this project." };
  if (isFinishedProject(view.project.status)) return { ok: false, error: "This project is finished, so its Delivery plan is read-only. Nothing was added." };
  const read = await loadDeliveryPlan(p.data.projectId);
  if (read.state === "not_installed") return { ok: false, error: "The Delivery plan is not installed in this environment yet." };
  if (read.state === "denied") return { ok: false, error: "You cannot open this project's Delivery plan." };
  if (read.state === "error") return { ok: false, error: "Could not load the Delivery plan. Nothing was added; try again." };
  const plan = read.plan;
  const item = plan.items.find((i) => i.id === p.data.itemId);
  if (!item) return { ok: false, error: "That activation is no longer in the plan. Reload the page." };
  const planned = planPaste({ text: p.data.text, order: p.data.columns as never, firstRowIsHeader: p.data.firstRowIsHeader, defaultSection: p.data.defaultSection, item, plan, people: memberOptions(view) });
  return { ok: true, rev: plan.rev, plan: planned, itemLabel: item.title, milestoneId: p.data.milestoneId, itemId: item.id, projectId: p.data.projectId };
}

export async function previewPastedLines(raw: PasteRequest): Promise<PastePreviewResult> {
  const r = await evaluate(raw);
  return r.ok ? { ok: true, rev: r.rev, plan: r.plan, itemLabel: r.itemLabel } : r;
}

export async function confirmPastedLines(raw: PasteRequest & { rev: number }): Promise<PasteConfirmResult> {
  if (typeof raw.rev !== "number" || !Number.isInteger(raw.rev)) return { ok: false, error: "Preview the paste first. Nothing was added." };
  const r = await evaluate(raw);
  if (!r.ok) return r;
  if (r.rev !== raw.rev) return { ok: false, stale: true, error: "The plan changed after this preview. Nothing was added. Preview the paste again." };
  const { plan } = r;
  if (plan.blocking > 0) return { ok: false, error: `${plan.blocking === 1 ? "One problem stops" : `${plan.blocking} problems stop`} this paste, so nothing was added. Fix ${plan.blocking === 1 ? "it" : "them"} in the preview first.` };
  if (plan.groups.length === 0) return { ok: true, added: 0, existing: plan.counts.matches + plan.counts.protected, notice: "Nothing to add: every row is already in the plan or was skipped. Nothing was changed." };

  const db = await createClient();
  let added = 0, existing = 0;
  for (const g of plan.groups) {
    const rows = g.rows.map((x) => ({ ...x, ...(r.milestoneId ? { milestone_id: r.milestoneId } : {}) }));
    const { data, error } = await db.rpc("proj_dp_add_lines", { p_item_id: r.itemId, p_section: g.section, p_rows: rows as never, p_chain: false });
    if (error) {
      refreshProjects(r.projectId);
      return { ok: false, error: `${added > 0 ? "Some rows were added before this refusal; preview again to see what is left. " : "Nothing was added. "}${friendlyProjectError(error.message)}` };
    }
    const res = (data ?? {}) as { lines?: string[]; created?: number; existing?: number };
    added += Number(res.created ?? 0); existing += Number(res.existing ?? 0);
    // The language tag goes on the lines this call returned, in the order sent. Tagging is idempotent, so a retry changes nothing.
    const ids = res.lines ?? [];
    for (let n = 0; n < g.languages.length; n++) {
      const lang = g.languages[n]; const id = ids[n];
      if (!lang || !id) continue;
      const tagged = await db.rpc("proj_dp_set_line_language" as never, { p_line_id: id, p_language: lang, p_expected: "" } as never);
      if (tagged.error) { refreshProjects(r.projectId); return { ok: false, error: `The rows were added, but the language of "${g.rows[n]!.description}" was not set: ${friendlyProjectError(tagged.error.message)}` }; }
    }
  }
  refreshProjects(r.projectId);
  const skipped = plan.counts.matches + plan.counts.duplicates + plan.counts.protected + existing;
  return {
    ok: true, added, existing,
    notice: skipped === 0 ? `${added} requirement${added === 1 ? "" : "s"} added.` : `${added} new requirement${added === 1 ? "" : "s"} added; ${skipped} ${skipped === 1 ? "was" : "were"} already in the plan or repeated, so nothing was added twice.`,
  };
}
