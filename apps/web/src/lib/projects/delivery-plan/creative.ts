import type { DpItem, DpLine } from "./model";
import { LANGUAGES, LANGUAGE_LABELS, languageStates, type Language, type LanguageState, type OsExtras, type OsInput } from "./os";
import type { RegisterRow } from "@/lib/projects/phase2/model";

/**
 * Creative production (Moodboard to device test) on the EXISTING output, review and sequence flow: no parallel records. English and Arabic are separate requirements, each with
 * its own task, output versions and decisions, so one language can be reopened without touching the other. Pure rules: no database, no React.
 */

/** The standard stages of a creative sequence, in order. Used as the step names of `addPlanSequence` / `proj_dp_add_sequence`. */
export const CREATIVE_STAGES = ["Moodboard", "Storyboard", "Review", "First draft", "Revisions", "Final file", "Device test"] as const;
export type CreativeStage = (typeof CREATIVE_STAGES)[number];

/** A step's name in one language. The language is part of the name because "the same name in the same section is the same line": without it the English and Arabic chains would merge into one. */
export const creativeStepName = (stage: string, language: Language): string => `${stage.trim()} (${LANGUAGE_LABELS[language]})`;

/** Which standard stage a requirement's description names (ignoring a trailing "(English)" / "(Arabic)"), or null. */
export function creativeStageOf(description: string): CreativeStage | null {
  const base = description.replace(/\s*\((english|arabic)\)\s*$/i, "").trim().toLowerCase();
  return CREATIVE_STAGES.find((s) => s.toLowerCase() === base) ?? null;
}

export interface SequenceChain { language: Language; steps: { description: string }[] }
/** The chains a bilingual (or single-language) creative sequence creates: one chain per language, each step named for its language. */
export function creativeChains(languages: readonly Language[], stages: readonly string[] = CREATIVE_STAGES): SequenceChain[] {
  const wanted = LANGUAGES.filter((l) => languages.includes(l));
  const names = stages.map((s) => s.trim()).filter(Boolean);
  return wanted.map((language) => ({ language, steps: names.map((s) => ({ description: creativeStepName(s, language) })) }));
}

/** yes / none are answers; unknown = the record could not be read. Unknown is never drawn as none. */
export type FactState = "none" | "yes" | "unknown";
export interface Fact { state: FactState; /** One short phrase saying why, for the chip and for screen readers. */ text: string; at?: string | null; by?: string | null }
export type FactKey = "received" | "produced" | "submitted" | "approved" | "verified";
export const FACT_LABELS: Record<FactKey, string> = { received: "Received", produced: "Produced", submitted: "Submitted", approved: "Approved", verified: "Verified" };
export const FACT_KEYS: readonly FactKey[] = ["received", "produced", "submitted", "approved", "verified"];

export interface CreativeRequirement {
  line: DpLine; language: Language | null; stage: CreativeStage | null;
  facts: Record<FactKey, Fact>;
  /** The register row of this requirement's own task (null: no output expected, or the register could not be read: see `facts.submitted`). */
  row: RegisterRow | null;
}

/**
 * The five facts of one requirement. They are five different questions and never fold into one:
 * RECEIVED  an input arrived (from the inputs linked to this requirement: received version / status);
 * PRODUCED  the task is in progress, in review or done;
 * SUBMITTED the CURRENT output version is awaiting review;
 * APPROVED  the CURRENT output version is approved (its own approved_at);
 * VERIFIED  the requirement was verified (for example the device test): `proj_trk_line_ext.verified_at`.
 * `extras` null = the extras could not be read; `register` null = the register could not be read: the facts that depend on them are "unknown", not "none".
 */
export function creativeFacts(line: DpLine, extras: Pick<OsExtras, "inputs" | "line_ext"> | null, register: readonly RegisterRow[] | null): { facts: Record<FactKey, Fact>; row: RegisterRow | null } {
  // RECEIVED
  let received: Fact;
  if (!extras) received = { state: "unknown", text: "Inputs could not be read" };
  else {
    const mine = extras.inputs.filter((i) => i.line_id === line.id);
    if (mine.length === 0) received = { state: "none", text: "No input linked" };
    else {
      const arrived = mine.filter((i) => i.received_version > 0);
      received = arrived.length > 0
        ? { state: "yes", text: arrived.length === mine.length ? `Received (${arrived.map(versionWord).join(", ")})` : `${arrived.length} of ${mine.length} inputs received`, at: latest(arrived) }
        : { state: "none", text: `Waiting for ${mine.length === 1 ? "the input" : `${mine.length} inputs`}` };
    }
  }
  // PRODUCED
  const t = line.task;
  let produced: Fact;
  if (!line.released_at) produced = { state: "none", text: "Draft: not released" };
  else if (!t) produced = { state: "unknown", text: "Task could not be read" };
  else if (t.status === "in_progress") produced = { state: "yes", text: "In progress" };
  else if (t.status === "ready_for_review") produced = { state: "yes", text: "In review" };
  else if (t.status === "done") produced = { state: "yes", text: "Done" };
  else produced = { state: "none", text: t.status === "todo" ? "Not started" : t.status === "cancelled" ? "Task cancelled" : "Task deferred" };
  // SUBMITTED / APPROVED
  let row: RegisterRow | null = null;
  let submitted: Fact, approved: Fact;
  if (!line.released_at || !line.task) {
    const why = !line.released_at ? "Draft: not released" : "Task could not be read";
    const state: FactState = !line.released_at ? "none" : "unknown";
    submitted = { state, text: why }; approved = { state, text: why };
  } else if (register === null) {
    submitted = { state: "unknown", text: "Outputs could not be read" }; approved = { state: "unknown", text: "Outputs could not be read" };
  } else {
    row = register.find((r) => r.task_id === line.task!.id) ?? null;
    if (!row) { submitted = { state: "none", text: "No output expected" }; approved = { state: "none", text: "No output expected" }; }
    else {
      const cur = row.current ?? row.versions[0] ?? null;
      if (!cur) { submitted = { state: "none", text: "No version submitted" }; approved = { state: "none", text: "No version submitted" }; }
      else {
        submitted = cur.status === "awaiting" ? { state: "yes", text: `Version ${cur.version_no} awaiting review`, at: cur.attached_at, by: cur.submitted_by_name }
          : { state: "none", text: cur.status === "changes_requested" ? `Version ${cur.version_no}: changes requested` : `Version ${cur.version_no} already decided` };
        const earlier = row.versions.filter((v) => v.status === "approved" && v.id !== cur.id);
        approved = cur.status === "approved" ? { state: "yes", text: `Version ${cur.version_no} approved`, at: cur.approved_at, by: cur.approved_by_name }
          : { state: "none", text: earlier.length > 0 ? `Version ${earlier[earlier.length - 1]!.version_no} was approved earlier; version ${cur.version_no} is not` : `Version ${cur.version_no} not approved` };
      }
    }
  }
  // VERIFIED
  let verified: Fact;
  if (!extras) verified = { state: "unknown", text: "Verification could not be read" };
  else {
    const x = extras.line_ext.find((e) => e.line_id === line.id);
    verified = x?.verified_at && x.verified_stale ? { state: "none", text: `Not verified: the earlier verification${x.verified_note ? ` (${x.verified_note})` : ""} was for a previous version`, at: x.verified_at, by: x.verified_by_name }
      : x?.verified_at ? { state: "yes", text: x.verified_note ? `Verified: ${x.verified_note}` : "Verified", at: x.verified_at, by: x.verified_by_name } : { state: "none", text: "Not verified" };
  }
  return { facts: { received, produced, submitted, approved, verified }, row };
}
const versionWord = (i: Pick<OsInput, "received_version">) => `version ${i.received_version}`;
const latest = (xs: Pick<OsInput, "received_at">[]) => xs.map((x) => x.received_at ?? "").sort().pop() || null;

export interface LanguageTrack {
  language: Language; state: LanguageState; requirements: CreativeRequirement[];
  /** Who marked it not applicable, and when (only when the database gave it). */
  na: { by: string | null; at: string | null } | null;
}
/** One activation, per language: the requirements tagged with it, and whether the language has work, is marked not applicable, or nobody has said. Requirements with no language are returned apart (`untagged`). */
export function languageTracks(item: Pick<DpItem, "id" | "lines">, extras: OsExtras | null, register: readonly RegisterRow[] | null): { tracks: LanguageTrack[]; untagged: CreativeRequirement[]; unreadable: boolean } {
  if (!extras) return { tracks: [], untagged: [], unreadable: true };
  const states = languageStates(item, extras);
  const lang = new Map(extras.line_ext.map((x) => [x.line_id, x.language]));
  const build = (line: DpLine): CreativeRequirement => ({ line, language: lang.get(line.id) ?? null, stage: creativeStageOf(line.description), ...creativeFacts(line, extras, register) });
  const all = item.lines.map(build);
  const tracks = LANGUAGES.map((language): LanguageTrack => {
    const rec = extras.item_langs.find((x) => x.item_id === item.id && x.language === language && !x.applicable) as (typeof extras.item_langs[number] & { set_by_name?: string | null; set_at?: string | null }) | undefined;
    return { language, state: states[language], requirements: all.filter((r) => r.language === language), na: states[language] === "na" ? { by: rec?.set_by_name ?? null, at: rec?.set_at ?? null } : null };
  });
  return { tracks, untagged: all.filter((r) => r.language === null), unreadable: false };
}

/**
 * "Request <language> revision" reopens ONLY that language's requirement, by the existing path, using that requirement's own ids:
 *  - the current version of ITS task is awaiting review: decide it "changes_requested" (proj_decide_task_output; the task goes back to In progress);
 *  - ITS task is done / the version approved: reopen ITS task to In progress with a reason (proj_set_task_status), after which a new version is submitted and reviewed;
 *  - changes are already requested: nothing to do, the assignee submits a new version.
 * No step names, reads or sends the other language's task or versions.
 */
export type RevisionPlan =
  | { kind: "decide"; taskId: string; versionId: string; versionNo: number; text: string }
  | { kind: "reopen"; taskId: string; text: string }
  | { kind: "waiting"; text: string }
  | { kind: "unavailable"; text: string };
export function revisionPlan(req: Pick<CreativeRequirement, "line" | "row">): RevisionPlan {
  const t = req.line.task;
  if (!t || !req.line.released_at) return { kind: "unavailable", text: "This requirement has no task yet. Release the plan first." };
  const cur = req.row ? (req.row.current ?? req.row.versions[0] ?? null) : null;
  if (cur && cur.status === "awaiting" && cur.can_decide !== false) return { kind: "decide", taskId: t.id, versionId: cur.id, versionNo: cur.version_no, text: `Ask for changes on version ${cur.version_no}. The task goes back to In progress.` };
  if (t.status === "done" || cur?.status === "approved") return t.status === "done" ? { kind: "reopen", taskId: t.id, text: "Reopen this task to In progress. Its approved version stays on record; a new version is submitted and reviewed." } : { kind: "unavailable", text: "The version is approved but the task is not done; finish or reopen the task from Work." };
  if (cur?.status === "changes_requested") return { kind: "waiting", text: "Changes are already requested. The assignee submits a new version." };
  if (t.status === "cancelled" || t.status === "deferred") return { kind: "reopen", taskId: t.id, text: `Reopen this ${t.status} task to In progress.` };
  return { kind: "unavailable", text: "There is nothing submitted to send back yet." };
}
