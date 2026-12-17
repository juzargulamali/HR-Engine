import type { DeliveryPlan } from "./model";
import type { OsExtras } from "./os";

/**
 * Does the Tracker page need the deliverables register to draw what is on it? The English / Arabic tracks (and so the Submitted and Approved indicators of a requirement) are drawn
 * for every activation that has a Content requirement or a language-tagged one, tagged or NOT: an untagged released task needs the register to say "awaiting review" or "approved".
 * Only the Tracker (breakdown) draws them: the other views, and the Deliverables view (which reads the register itself), must not read it a second time. One read for the page,
 * never one per row. `extras` null = the language data could not be read, so the tracks are not drawn at all.
 */
export function trackerNeedsRegister(view: "breakdown" | "timeline" | "deliverables" | "sheet" | "inputs", plan: Pick<DeliveryPlan, "items">, extras: OsExtras | null): boolean {
  if (!extras || view !== "breakdown") return false;
  const tagged = new Set(extras.line_ext.filter((x) => x.language).map((x) => x.line_id));
  return plan.items.some((i) => i.lines.some((l) => !!l.released_at && !!l.task && (l.section === "content" || tagged.has(l.id))));
}
