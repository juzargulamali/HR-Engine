import { activationReadiness, hardwareState, lineSchedule, type Tone } from "./insights";
import { byZone, itemProgress, lineProgress, type DeliveryPlan, type DpItem, type DpLine, type DpSection } from "./model";

/**
 * The Tracker: one row per activation, worked out from the plan the database returned and nothing else (no new data, no stored progress, no percentages). It reads the same
 * rules as the Breakdown (lineProgress, hardwareState, activationReadiness), so a row can never disagree with the requirement it opens. Pure: no database, no React, no clock
 * (the caller passes today as YYYY-MM-DD). Which controls to draw is the caller's decision from the plan's own permission fields; the database decides again on every action.
 */
export type TrackerGroup = "hardware" | "content" | "other";
export const TRACKER_GROUPS: readonly TrackerGroup[] = ["hardware", "content", "other"];
export const TRACKER_GROUP_LABELS: Record<TrackerGroup, string> = { hardware: "Hardware", content: "Content", other: "Other work" };

/** Hardware and Content stand alone; Apps, Engineering, Site work and the earlier-plan sections (programming, installation, testing) share one column. */
export const trackerGroupOf = (s: DpSection): TrackerGroup => (s === "hardware" ? "hardware" : s === "content" ? "content" : "other");

/** The counts behind one cell, in words. Never a percentage: a draft is not released, a draft request is not a reservation, a reservation is not a dispatch, missing information is not completion. */
export interface TrackerCell { total: number; finished: number; text: string; tone: Tone }

const STATE_WORDS: Record<string, string> = {
  draft: "draft", requested: "on a draft request", with_warehouse: "with Warehouse", reserved: "reserved", dispatched: "sent", returned: "returned",
  todo: "not started", in_progress: "in progress", review: "in review", blocked: "blocked", unknown: "could not be read", closed: "closed",
};
/** Most urgent first, so the cell leads with what is wrong. `done` is counted as finished, not listed. */
const STATE_ORDER = ["blocked", "unknown", "draft", "requested", "with_warehouse", "reserved", "todo", "in_progress", "review", "dispatched", "returned", "closed"];
const FINISHED = new Set(["done", "dispatched", "returned"]);

export function trackerCell(item: Pick<DpItem, "owner_name" | "needed_by">, lines: readonly DpLine[]): TrackerCell | null {
  if (lines.length === 0) return null;
  const counts = new Map<string, number>();
  let missing = 0;
  for (const l of lines) {
    const p = lineProgress(l);
    counts.set(p.state, (counts.get(p.state) ?? 0) + 1);
    const hs = hardwareState(l);
    // A line still missing something it needs (a stock match, an owner, a supplier date) is named apart from a plain draft.
    if (!l.released_at && (hs ? hs.needsAction : !lineSchedule(item, l).owner)) missing += 1;
  }
  const n = (s: string) => counts.get(s) ?? 0;
  const finished = lines.filter((l) => FINISHED.has(lineProgress(l).state)).length;
  const parts = STATE_ORDER.filter((s) => n(s) > 0).map((s) => `${n(s)} ${STATE_WORDS[s]}`);
  if (missing > 0) parts.push(`${missing} missing information`);
  const text = [`${finished} of ${lines.length} finished`, ...parts].join(" · ");
  const tone: Tone = n("blocked") + n("unknown") > 0 ? "red" : n("draft") + n("requested") + missing > 0 ? "amber" : finished === lines.length ? "green" : "blue";
  return { total: lines.length, finished, text, tone };
}

/** What this activation needs next, as one sentence and (when there is one) the requirement to open. */
export type TrackerNextKind = "add_requirements" | "ask_requirements" | "attention" | "still_out" | "release" | "waiting" | "finished" | "none";
export interface TrackerNext { kind: TrackerNextKind; text: string; lineKey: string | null; tone: Tone }

export interface TrackerRow {
  id: string; key: string; zone: string; title: string; qty: number | null; released: boolean;
  ownerName: string | null; neededBy: string | null; overdue: boolean; hasImage: boolean;
  cells: Record<TrackerGroup, TrackerCell | null>;
  /** "3 of 5 released requirements finished · 2 drafts", or that there is no breakdown yet. */
  progress: string;
  next: TrackerNext;
  attentionCount: number; needsRequirements: boolean; mine: boolean; needsAttention: boolean; searchText: string;
}

export interface TrackerOptions {
  userId: string; today: string;
  /** The project is completed or archived: nothing is offered to set up or edit. */
  readOnly: boolean;
  /** This viewer may add a requirement to an activation (the manager, or someone delegated at least one section). */
  canAdd: boolean;
  /** This viewer manages the project and may release it (the database still decides). */
  canRelease: boolean;
}

const stillOut = (lines: readonly DpLine[]) => lines.reduce((n, l) => (l.section === "hardware" && l.equipment && !l.equipment.missing ? n + Math.max(0, (l.equipment.dispatched ?? 0) - (l.equipment.returned ?? 0)) : n), 0);

export function progressText(item: Pick<DpItem, "lines">): string {
  const p = itemProgress(item);
  if (p.total === 0) return "No requirements yet";
  const drafts = p.drafts > 0 ? ` · ${p.drafts} ${p.drafts === 1 ? "draft" : "drafts"}` : "";
  if (p.released === 0) return `${p.total} ${p.total === 1 ? "draft requirement" : "draft requirements"}, none released`;
  return `${p.finished} of ${p.released} released ${p.released === 1 ? "requirement" : "requirements"} finished${drafts}`;
}

function nextAction(item: DpItem, o: TrackerOptions, attention: ReturnType<typeof activationReadiness>["attention"]): TrackerNext {
  if (item.lines.length === 0) {
    if (o.readOnly) return { kind: "none", text: "No requirements were recorded", lineKey: null, tone: "quiet" };
    return o.canAdd ? { kind: "add_requirements", text: "Add requirements", lineKey: null, tone: "amber" }
      : { kind: "ask_requirements", text: "Waiting for the Project Manager to add requirements", lineKey: null, tone: "quiet" };
  }
  const top = attention[0];
  if (top && !o.readOnly) return { kind: "attention", text: top.text, lineKey: top.lineKey, tone: top.kind === "blocker" || top.kind === "late_dependency" || top.kind === "overdue" || top.kind === "unread" ? "red" : "amber" };
  const out = stillOut(item.lines);
  if (out > 0) return { kind: "still_out", text: `${out} ${out === 1 ? "item is" : "items are"} still out: confirm the return on Equipment`, lineKey: item.lines.find((l) => l.section === "hardware" && (l.equipment?.dispatched ?? 0) > (l.equipment?.returned ?? 0))?.key ?? null, tone: "amber" };
  const drafts = item.lines.filter((l) => !l.released_at);
  if (drafts.length > 0 && !o.readOnly) {
    return o.canRelease ? { kind: "release", text: `Review and release ${drafts.length} draft ${drafts.length === 1 ? "requirement" : "requirements"}`, lineKey: drafts[0]!.key, tone: "amber" }
      : { kind: "waiting", text: `${drafts.length} draft ${drafts.length === 1 ? "requirement is" : "requirements are"} waiting for the Project Manager to release`, lineKey: drafts[0]!.key, tone: "quiet" };
  }
  const open = item.lines.find((l) => !FINISHED.has(lineProgress(l).state) && lineProgress(l).state !== "closed");
  if (open) {
    const who = lineSchedule(item, open).owner;
    return { kind: "waiting", text: `${open.key} ${open.description}: ${lineProgress(open).text}${who ? ` (${who})` : ""}`, lineKey: open.key, tone: "quiet" };
  }
  return { kind: "finished", text: "All requirements finished", lineKey: null, tone: "green" };
}

export function trackerRow(item: DpItem, o: TrackerOptions, imageName?: string): TrackerRow {
  const ready = activationReadiness(item, o.today);
  const attention = o.readOnly ? [] : ready.attention;
  const cells = Object.fromEntries(TRACKER_GROUPS.map((g) => [g, trackerCell(item, item.lines.filter((l) => trackerGroupOf(l.section) === g))])) as Record<TrackerGroup, TrackerCell | null>;
  const finishedAll = item.lines.length > 0 && item.lines.every((l) => FINISHED.has(lineProgress(l).state) || lineProgress(l).state === "closed");
  const mine = item.owner_id === o.userId || item.lines.some((l) => l.assignee_id === o.userId || l.task?.assignee_id === o.userId);
  const needsRequirements = item.lines.length === 0 && !o.readOnly;
  const zone = item.zone.trim() || "No zone";
  const searchText = [item.key, item.title, zone, item.owner_name, imageName, ...item.lines.flatMap((l) => [l.key, l.description, l.task?.assignee_name, l.inv_item_name])].filter(Boolean).join(" ").toLowerCase();
  return {
    id: item.id, key: item.key, zone, title: item.title, qty: item.qty ?? null, released: !!item.released_at, ownerName: item.owner_name,
    neededBy: item.needed_by, overdue: !!item.needed_by && item.needed_by < o.today && !finishedAll && !o.readOnly, hasImage: !!item.image_file_id,
    cells, progress: progressText(item), next: nextAction(item, o, attention), attentionCount: attention.length, needsRequirements, mine,
    needsAttention: attention.length > 0 || needsRequirements, searchText,
  };
}

export const trackerRows = (plan: Pick<DeliveryPlan, "items">, o: TrackerOptions, imageNames: ReadonlyMap<string, string> = new Map()): TrackerRow[] =>
  plan.items.map((i) => trackerRow(i, o, i.image_file_id ? imageNames.get(i.image_file_id) : undefined));

/** The columns worth drawing: a small job with no content requirements has no Content column. */
export const trackerColumns = (rows: readonly TrackerRow[]): TrackerGroup[] => TRACKER_GROUPS.filter((g) => rows.some((r) => r.cells[g] !== null));

export type TrackerFilter = "all" | "mine" | "attention";
export const TRACKER_FILTERS: readonly TrackerFilter[] = ["all", "mine", "attention"];
export const TRACKER_FILTER_LABELS: Record<TrackerFilter, string> = { all: "All", mine: "Mine", attention: "Needs attention" };
export const parseTrackerFilter = (v: string | string[] | undefined): TrackerFilter => {
  const x = Array.isArray(v) ? v[0] : v;
  return x === "mine" || x === "attention" ? x : "all";
};

export function trackerCounts(rows: readonly TrackerRow[]): Record<TrackerFilter, number> {
  return { all: rows.length, mine: rows.filter((r) => r.mine).length, attention: rows.filter((r) => r.needsAttention).length };
}

/** Search and filter the rows already loaded. The row named in the address always stays (a link to an activation must show it), so a filter never hides the place you were sent to. */
export function filterTrackerRows(rows: readonly TrackerRow[], filter: TrackerFilter, query: string, openKey: string | null): TrackerRow[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (openKey && r.key === openKey) return true;
    if (filter === "mine" && !r.mine) return false;
    if (filter === "attention" && !r.needsAttention) return false;
    return words.every((w) => r.searchText.includes(w));
  });
}

/** The rows grouped by zone in plan order, for drawing zone headings only when the project has zones. */
export function trackerZones(rows: readonly TrackerRow[]): { zone: string; rows: TrackerRow[] }[] {
  return byZone(rows).map((g) => ({ zone: g.zone, rows: g.items }));
}
