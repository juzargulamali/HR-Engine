import { activationReadiness, hardwareState, lineSchedule, type Tone } from "./insights";
import { inputIsOpen, type OsExtras } from "./os";
import { byZone, isClosed, isFulfilled, lineProgress, type DeliveryPlan, type DpItem, type DpLine, type DpSection } from "./model";

/**
 * The Tracker: one row per activation, worked out from the plan the database returned and nothing else (no new data, no stored progress, no invented percentages). It reads the
 * same rules as the breakdown (lineProgress, hardwareState, activationReadiness), so a row can never disagree with the requirement it opens. Pure: no database, no React, no
 * clock (the caller passes today as YYYY-MM-DD). Which controls to draw is the caller's decision from the plan's own permission fields; the database decides again on every action.
 *
 * Four things are kept apart everywhere here: RESERVED (stock held), SENT (dispatched), FULFILLED (every required unit sent, or the work done) and RETURNED. Sending 1 of 5 is not
 * fulfilment; returning that 1 does not make the other 4 delivered. A requirement that was cancelled or deferred ended without being finished and is never counted as done.
 */
export type TrackerGroup = "hardware" | "content" | "other";
export const TRACKER_GROUPS: readonly TrackerGroup[] = ["hardware", "content", "other"];
export const TRACKER_GROUP_LABELS: Record<TrackerGroup, string> = { hardware: "Hardware", content: "Content", other: "Other work" };

/** Hardware and Content stand alone; Apps, Engineering, Site work and the earlier-plan sections (programming, installation, testing) share one column. */
export const trackerGroupOf = (s: DpSection): TrackerGroup => (s === "hardware" ? "hardware" : s === "content" ? "content" : "other");

/** The counts behind one cell. `text` is short (the one or two states that matter most), `detail` names every state; the numbers are real counts, never a percentage. */
export interface TrackerCell {
  /** Requirements that are still live (cancelled and deferred ones are left out and named in `detail`). */
  total: number;
  /** Fulfilled: work done, or every required unit sent. */
  finished: number;
  closed: number;
  text: string;
  detail: string;
  tone: Tone;
  /** 0 to 1 over the live requirements: each fulfilled one counts 1, a part-sent one counts the share of its quantity that was sent, everything else 0. null when none is live. */
  fraction: number | null;
}

const WORDS: Record<string, [string, string]> = {
  blocked: ["blocked", "blocked"], unknown: ["unreadable", "could not be read"], missing: ["missing info", "missing information"], draft: ["draft", "draft"], requested: ["draft request", "on a draft request"],
  with_warehouse: ["with Warehouse", "with Warehouse"], reserved: ["reserved", "reserved"], part_dispatched: ["part sent", "part sent"], todo: ["not started", "not started"],
  in_progress: ["in progress", "in progress"], review: ["in review", "in review"], dispatched: ["sent", "sent"], returned: ["returned", "returned"],
};
/** Most urgent first, so a cell leads with what is wrong or what is next. Done is not listed: it is the quantity. */
const ORDER = ["blocked", "unknown", "missing", "draft", "requested", "with_warehouse", "reserved", "part_dispatched", "todo", "in_progress", "review", "dispatched", "returned"];

const num = (n: number | undefined) => (n === undefined ? 0 : Number.isInteger(n) ? n : Math.round(n * 1000) / 1000);
const sentShare = (l: DpLine) => { const e = l.equipment; return e && !e.missing && (e.qty ?? 0) > 0 ? Math.min(1, (e.dispatched ?? 0) / (e.qty ?? 1)) : 0; };

export function trackerCell(item: Pick<DpItem, "owner_name" | "needed_by">, lines: readonly DpLine[]): TrackerCell | null {
  if (lines.length === 0) return null;
  const counts = new Map<string, number>();
  let missing = 0, cancelled = 0, deferred = 0, finished = 0, share = 0;
  let partial: DpLine | null = null;
  for (const l of lines) {
    const p = lineProgress(l);
    if (isClosed(p)) { if (p.closedAs === "deferred") deferred += 1; else cancelled += 1; continue; }
    counts.set(p.state, (counts.get(p.state) ?? 0) + 1);
    if (isFulfilled(p)) { finished += 1; share += 1; }
    else if (p.state === "part_dispatched") { share += sentShare(l); partial = partial ?? l; }
    const hs = hardwareState(l);
    // A requirement still missing a stock match, an owner or a supplier date is named apart from a plain draft, and is never complete.
    if (!l.released_at && (hs ? hs.needsAction : !lineSchedule(item, l).owner)) missing += 1;
  }
  const closed = cancelled + deferred;
  const total = lines.length - closed;
  const n = (s: string) => (s === "missing" ? missing : counts.get(s) ?? 0);
  const part = (s: string, long: boolean): string => {
    if (s === "part_dispatched" && n(s) === 1 && partial?.equipment) return `sent ${num(partial.equipment.dispatched)} of ${num(partial.equipment.qty)}`;
    return `${n(s)} ${WORDS[s]![long ? 1 : 0]}`;
  };
  const present = ORDER.filter((s) => n(s) > 0);
  const ended = [cancelled > 0 ? `${cancelled} cancelled` : "", deferred > 0 ? `${deferred} deferred` : ""].filter(Boolean);
  const detail = [total === 0 ? "none live" : `${finished} of ${total} finished`, ...present.map((s) => part(s, true)), ...ended].join(" · ");
  let text: string;
  if (total === 0) text = cancelled > 0 && deferred > 0 ? "All cancelled or deferred" : cancelled > 0 ? "All cancelled" : "All deferred";
  else if (finished === total) text = counts.get("dispatched") || counts.get("returned") ? (counts.get("dispatched") ? "All sent" : "All returned") : "All done";
  else {
    const shown = present.filter((s) => s !== "dispatched" && s !== "returned");
    const head = shown.slice(0, 2).map((s) => part(s, false));
    text = head.join(" · ") + (shown.length > 2 ? ` · +${shown.length - 2} more` : "");
    if (!text) text = "Sent, not all returned";
  }
  const tone: Tone = total === 0 ? "quiet" : n("blocked") + n("unknown") > 0 ? "red" : n("draft") + n("requested") + missing > 0 ? "amber" : finished === total ? "green" : "blue";
  return { total, finished, closed, text, detail, tone, fraction: total === 0 ? null : Math.min(1, share / total) };
}

/** What this activation needs next, as one sentence and (when there is one) the requirement to open. */
export type TrackerNextKind = "add_requirements" | "ask_requirements" | "attention" | "still_out" | "release" | "waiting" | "finished" | "closed_out" | "history" | "none";
export interface TrackerNext { kind: TrackerNextKind; text: string; lineKey: string | null; tone: Tone }

export interface TrackerRow {
  id: string; key: string; zone: string; title: string; qty: number | null; released: boolean;
  ownerName: string | null; neededBy: string | null; overdue: boolean; hasImage: boolean;
  cells: Record<TrackerGroup, TrackerCell | null>;
  /** "3 of 5 released requirements finished · 2 drafts · 1 cancelled", or that there is no breakdown yet. */
  progress: string;
  next: TrackerNext;
  /** Units sent and not yet returned, over all the hardware requirements (the genuine outstanding returns of a finished project). */
  stillOut: number;
  attentionCount: number; needsRequirements: boolean; mine: boolean; needsAttention: boolean; searchText: string;
  /** Enginious OS 2A + 2B. `hasHardware`: any live hardware requirement. `hasArabic`: any Arabic requirement. `openInputs`: inputs still waiting (not accepted, not marked not needed). All three are false, never "unknown", when the extras were not read. */
  hasHardware: boolean; hasArabic: boolean; openInputs: number;
}

export interface TrackerOptions {
  userId: string; today: string;
  /** The project is completed or archived: nothing is offered to set up or edit. */
  readOnly: boolean;
  /** This viewer may add a requirement to an activation (the manager, or someone delegated at least one section). */
  canAdd: boolean;
  /** This viewer manages the project and may release it (the database still decides). */
  canRelease: boolean;
  /** What migration 20270120000400 adds (language tags, inputs). Absent = not read: the Arabic and client-input filters then match nothing and say so, they never guess. */
  extras?: Pick<OsExtras, "line_ext" | "inputs">;
}

export const stillOutUnits = (lines: readonly DpLine[]) => lines.reduce((n, l) => (l.section === "hardware" && l.equipment && !l.equipment.missing ? n + Math.max(0, (l.equipment.dispatched ?? 0) - (l.equipment.returned ?? 0)) : n), 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Requirements in the words used by rows, the closed-project summary and the browser checks. Drafts, cancelled and deferred ones are named apart so the finished count is never inflated. */
export function progressText(item: Pick<DpItem, "lines">): string {
  const p = item.lines.map(lineProgress);
  const total = p.length;
  if (total === 0) return "No requirements yet";
  const drafts = p.filter((x) => x.state === "draft").length;
  const cancelled = p.filter((x) => isClosed(x) && x.closedAs !== "deferred").length;
  const deferred = p.filter((x) => isClosed(x) && x.closedAs === "deferred").length;
  const finished = p.filter(isFulfilled).length;
  const released = total - drafts - cancelled - deferred;
  const tail = [drafts > 0 ? (drafts === 1 ? "1 draft" : `${drafts} drafts`) : "", cancelled > 0 ? `${cancelled} cancelled` : "", deferred > 0 ? `${deferred} deferred` : ""].filter(Boolean).join(" · ");
  if (released === 0) return [drafts === total ? `${plural(total, "draft requirement", "draft requirements")}, none released` : `0 released requirements`, ...(drafts === total ? [] : [tail])].filter(Boolean).join(" · ");
  return [`${finished} of ${released} released ${released === 1 ? "requirement" : "requirements"} finished`, tail].filter(Boolean).join(" · ");
}

function nextAction(item: DpItem, o: TrackerOptions, attention: ReturnType<typeof activationReadiness>["attention"], out: number): TrackerNext {
  const p = item.lines.map(lineProgress);
  if (item.lines.length === 0) {
    if (o.readOnly) return { kind: "none", text: "No requirements were recorded", lineKey: null, tone: "quiet" };
    return o.canAdd ? { kind: "add_requirements", text: "Add requirements", lineKey: null, tone: "amber" }
      : { kind: "ask_requirements", text: "Waiting for the Project Manager to add requirements", lineKey: null, tone: "quiet" };
  }
  const firstOut = item.lines.find((l) => l.section === "hardware" && (l.equipment?.dispatched ?? 0) > (l.equipment?.returned ?? 0))?.key ?? null;
  const stillOut = { kind: "still_out" as const, text: `${plural(out, "unit is", "units are")} still out: confirm the return on Equipment`, lineKey: firstOut, tone: "amber" as const };
  if (o.readOnly) {
    // A finished project leads with what happened. Only a genuine outstanding return is a prompt.
    if (out > 0) return stillOut;
    const finished = p.filter(isFulfilled).length, closed = p.filter(isClosed).length, rest = p.length - finished - closed;
    return { kind: "history", text: [`${finished} finished`, closed > 0 ? `${closed} cancelled or deferred` : "", rest > 0 ? `${rest} not finished` : ""].filter(Boolean).join(" · "), lineKey: null, tone: "quiet" };
  }
  const top = attention[0];
  if (top) return { kind: "attention", text: top.text, lineKey: top.lineKey, tone: top.kind === "blocker" || top.kind === "late_dependency" || top.kind === "overdue" || top.kind === "item_overdue" || top.kind === "unread" ? "red" : "amber" };
  const drafts = item.lines.filter((l) => !l.released_at);
  if (drafts.length > 0) {
    return o.canRelease ? { kind: "release", text: `Review and release ${plural(drafts.length, "draft requirement", "draft requirements")}`, lineKey: drafts[0]!.key, tone: "amber" }
      : { kind: "waiting", text: `${plural(drafts.length, "draft requirement is", "draft requirements are")} waiting for the Project Manager to release`, lineKey: drafts[0]!.key, tone: "quiet" };
  }
  const open = item.lines.find((l) => { const x = lineProgress(l); return !isFulfilled(x) && !isClosed(x); });
  if (open) {
    const who = lineSchedule(item, open).owner;
    return { kind: "waiting", text: `${open.key} ${open.description}: ${lineProgress(open).text}${who ? ` (${who})` : ""}`, lineKey: open.key, tone: "quiet" };
  }
  // Nothing left to do on the requirements themselves. Units still out are an outstanding return, not a finished job.
  if (out > 0) return stillOut;
  const closed = p.filter(isClosed).length;
  if (closed === 0) return { kind: "finished", text: "All requirements finished", lineKey: null, tone: "green" };
  const finished = p.filter(isFulfilled).length;
  // Cancelled or deferred work is never reported as finished.
  return finished === 0
    ? { kind: "closed_out", text: `Nothing was finished: ${plural(closed, "requirement was", "requirements were")} cancelled or deferred`, lineKey: null, tone: "amber" }
    : { kind: "closed_out", text: `${finished} finished · ${closed} cancelled or deferred`, lineKey: null, tone: "quiet" };
}

export function trackerRow(item: DpItem, o: TrackerOptions, imageName?: string): TrackerRow {
  const ready = activationReadiness(item, o.today);
  const attention = o.readOnly ? [] : ready.attention;
  // On a finished project a cell is a record of what happened: the same words and counts, but no alarm colour (a blocked or draft line is history there, not a task).
  const cells = Object.fromEntries(TRACKER_GROUPS.map((g) => { const c = trackerCell(item, item.lines.filter((l) => trackerGroupOf(l.section) === g)); return [g, c && o.readOnly ? { ...c, tone: "quiet" as const } : c]; })) as Record<TrackerGroup, TrackerCell | null>;
  const mine = item.owner_id === o.userId || item.lines.some((l) => l.assignee_id === o.userId || l.task?.assignee_id === o.userId);
  const needsRequirements = item.lines.length === 0 && !o.readOnly;
  const out = stillOutUnits(item.lines);
  const zone = item.zone.trim() || "No zone";
  const arabicLines = new Set((o.extras?.line_ext ?? []).filter((x) => x.language === "ar").map((x) => x.line_id));
  const hasArabic = item.lines.some((l) => arabicLines.has(l.id));
  const openInputs = (o.extras?.inputs ?? []).filter((i) => i.item_id === item.id && inputIsOpen(i)).length;
  const hasHardware = item.lines.some((l) => l.section === "hardware");
  const searchText = [item.key, item.title, zone, item.owner_name, imageName, ...item.lines.flatMap((l) => [l.key, l.description, l.task?.assignee_name, l.inv_item_name]), ...(hasArabic ? ["arabic"] : []), ...(o.extras?.inputs ?? []).filter((i) => i.item_id === item.id).map((i) => i.title)].filter(Boolean).join(" ").toLowerCase();
  return {
    id: item.id, key: item.key, zone, title: item.title, qty: item.qty ?? null, released: !!item.released_at, ownerName: item.owner_name,
    neededBy: item.needed_by, overdue: attention.some((a) => a.kind === "item_overdue"), hasImage: !!item.image_file_id,
    cells, progress: progressText(item), next: nextAction(item, o, attention, out), stillOut: out, attentionCount: attention.length, needsRequirements, mine,
    // One definition for the filter, the count and the summary: an open issue (including an activation past its own ready-by date), no requirements, or a finished project's equipment still out.
    needsAttention: attention.length > 0 || needsRequirements || (o.readOnly && out > 0), searchText,
    hasHardware, hasArabic, openInputs,
  };
}

export const trackerRows = (plan: Pick<DeliveryPlan, "items">, o: TrackerOptions, imageNames: ReadonlyMap<string, string> = new Map()): TrackerRow[] =>
  plan.items.map((i) => trackerRow(i, o, i.image_file_id ? imageNames.get(i.image_file_id) : undefined));

/** What a finished project's plan came to: requirements finished, ended without being finished, never finished, and equipment still out (the one thing that is still a prompt). */
export function closedOverview(plan: Pick<DeliveryPlan, "items">): { requirements: number; finished: number; ended: number; unfinished: number; stillOut: number; stillOutActivations: { key: string; title: string; units: number }[] } {
  let requirements = 0, finished = 0, ended = 0;
  const outs: { key: string; title: string; units: number }[] = [];
  for (const i of plan.items) {
    for (const l of i.lines) { const p = lineProgress(l); requirements += 1; if (isFulfilled(p)) finished += 1; else if (isClosed(p)) ended += 1; }
    const u = stillOutUnits(i.lines);
    if (u > 0) outs.push({ key: i.key, title: i.title, units: u });
  }
  return { requirements, finished, ended, unfinished: requirements - finished - ended, stillOut: outs.reduce((n, x) => n + x.units, 0), stillOutActivations: outs };
}

/** The columns worth drawing: a small job with no content requirements has no Content column. */
export const trackerColumns = (rows: readonly TrackerRow[]): TrackerGroup[] => TRACKER_GROUPS.filter((g) => rows.some((r) => r.cells[g] !== null));

export type TrackerFilter = "all" | "mine" | "attention" | "hardware" | "arabic" | "inputs";
export const TRACKER_FILTERS: readonly TrackerFilter[] = ["all", "mine", "attention", "hardware", "arabic", "inputs"];
export const TRACKER_FILTER_LABELS: Record<TrackerFilter, string> = { all: "All", mine: "Mine", attention: "Needs attention", hardware: "Hardware", arabic: "Arabic", inputs: "Client inputs" };
/** The three filters an older address may carry keep their meaning; an unknown word is "all". */
export const parseTrackerFilter = (v: string | string[] | undefined): TrackerFilter => {
  const x = Array.isArray(v) ? v[0] : v;
  return x === "mine" || x === "attention" || x === "hardware" || x === "arabic" || x === "inputs" ? x : "all";
};

export function trackerCounts(rows: readonly TrackerRow[]): Record<TrackerFilter, number> {
  return {
    all: rows.length, mine: rows.filter((r) => r.mine).length, attention: rows.filter((r) => r.needsAttention).length,
    hardware: rows.filter((r) => r.hasHardware).length, arabic: rows.filter((r) => r.hasArabic).length, inputs: rows.filter((r) => r.openInputs > 0).length,
  };
}

/** Search and filter the rows already loaded. The row named in the address always stays (a link to an activation must show it), so a filter never hides the place you were sent to. */
export function filterTrackerRows(rows: readonly TrackerRow[], filter: TrackerFilter, query: string, openKey: string | null): TrackerRow[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (openKey && r.key === openKey) return true;
    if (filter === "mine" && !r.mine) return false;
    if (filter === "attention" && !r.needsAttention) return false;
    if (filter === "hardware" && !r.hasHardware) return false;
    if (filter === "arabic" && !r.hasArabic) return false;
    if (filter === "inputs" && r.openInputs === 0) return false;
    return words.every((w) => r.searchText.includes(w));
  });
}

/** The rows grouped by zone in plan order, for drawing zone headings only when the project has zones. */
export function trackerZones(rows: readonly TrackerRow[]): { zone: string; rows: TrackerRow[] }[] {
  return byZone(rows).map((g) => ({ zone: g.zone, rows: g.items }));
}
