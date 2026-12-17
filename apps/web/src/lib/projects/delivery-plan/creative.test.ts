import { describe, expect, it } from "vitest";
import { CREATIVE_STAGES, creativeChains, creativeFacts, creativeStageOf, creativeStepName, languageTracks, revisionPlan } from "./creative";
import type { DpItem, DpLine } from "./model";
import type { OsExtras } from "./os";
import type { OutputVersion, RegisterRow } from "@/lib/projects/phase2/model";

const ver = (o: Partial<OutputVersion>): OutputVersion => ({ id: "v", version_no: 1, status: "awaiting", item_count: 1, mutable_link: false, note: null, submitted_by: "u", submitted_by_name: "Fictional Sam", attached_at: "2027-02-01T08:00:00Z", decided_at: null, decided_by_name: null, decision_note: null, approved_at: null, approved_by_name: null, file: null, snapshot: null, feedback: [], ...o });
const row = (taskId: string, versions: OutputVersion[], current = versions[versions.length - 1] ?? null): RegisterRow => ({ task_id: taskId, task_title: "t", task_status: "done", task_due: null, blocked: false, requires_review: true, team_id: null, assignee_id: "u", assignee_name: "A", output_label: "File", output_qty: 1, output_required: true, activation: null, milestone: null, state: "missing", versions_count: versions.length, current, versions });
const line = (id: string, description: string, status: string | null, released = true): DpLine => ({ id, key: id, section: "content", description, qty: null, inv_item_id: null, assignee_id: null, assignee_name: null, needed_by: null, notes: null, released_at: released ? "2027-01-01" : null, version: 1, task: status ? { id: `t-${id}`, title: description, status, due_date: null, blocked: false, assignee_name: "A" } : null, equipment: null });
const extras = (o: Partial<OsExtras> = {}): OsExtras => ({ rev: 1, scope: [], item_langs: [], line_ext: [], inputs: [], file_links: [], ...o });
const input = (line_id: string, received_version: number) => ({ id: `i-${line_id}`, item_id: "it", line_id, title: "Logo", destination: null, format: null, responsible_kind: "client" as const, responsible_org: null, follow_up_owner_id: null, follow_up_owner_name: null, deadline: null, status: received_version ? ("received" as const) : ("requested" as const), received_version, received_at: received_version ? "2027-02-02T00:00:00Z" : null, outstanding_question: null, decided_at: null, decision_note: null, assigned_task_id: null, version: 1, received_file_id: null, received_file_hidden: false, events: [] });

describe("creative sequence names", () => {
  it("standard stages, language in the step name so the two chains are separate lines", () => {
    expect(CREATIVE_STAGES).toEqual(["Moodboard", "Storyboard", "Review", "First draft", "Revisions", "Final file", "Device test"]);
    expect(creativeStepName("Moodboard", "ar")).toBe("Moodboard (Arabic)");
    const c = creativeChains(["ar", "en"]);
    expect(c.map((x) => x.language)).toEqual(["en", "ar"]);
    expect(c[0]!.steps).toHaveLength(7);
    expect(new Set(c.flatMap((x) => x.steps.map((s) => s.description))).size).toBe(14);
    expect(creativeStageOf("Device test (Arabic)")).toBe("Device test");
    expect(creativeStageOf("Something else")).toBeNull();
  });
});

describe("the five facts are never conflated", () => {
  const L = line("a", "First draft (Arabic)", "done");
  it("produced and approved are different from submitted and verified", () => {
    const r = row("t-a", [ver({ id: "v1", status: "approved", approved_at: "2027-02-03T00:00:00Z", approved_by_name: "Fictional Lee" })]);
    const { facts } = creativeFacts(L, extras(), [r]);
    expect(facts.produced.state).toBe("yes");
    expect(facts.submitted.state).toBe("none");       // approved is not "awaiting review"
    expect(facts.approved).toMatchObject({ state: "yes", at: "2027-02-03T00:00:00Z" });
    expect(facts.verified.state).toBe("none");        // approved is not verified
    expect(facts.received.state).toBe("none");
  });
  it("unknown is not none: unreadable extras, register or task", () => {
    const a = creativeFacts(L, null, null).facts;
    expect([a.received.state, a.submitted.state, a.approved.state, a.verified.state]).toEqual(["unknown", "unknown", "unknown", "unknown"]);
    expect(a.produced.state).toBe("yes");
    expect(creativeFacts(line("b", "x", null), extras(), []).facts.produced.state).toBe("unknown");   // released, task missing
    expect(creativeFacts(line("c", "x", null, false), extras(), []).facts.produced.state).toBe("none");  // draft
    expect(creativeFacts(L, extras(), []).facts.submitted).toMatchObject({ state: "none", text: "No output expected" });
  });
  it("received comes from linked inputs; verified from line_ext", () => {
    const e = extras({ inputs: [input("a", 2)], line_ext: [{ line_id: "a", language: "ar", verified_at: "2027-03-01T00:00:00Z", verified_by_name: "Fictional Lee", verified_note: "Phone ok" }] });
    const f = creativeFacts(L, e, []).facts;
    expect(f.received).toMatchObject({ state: "yes", text: "Received (version 2)" });
    expect(f.verified).toMatchObject({ state: "yes", by: "Fictional Lee" });
    expect(creativeFacts(L, extras({ inputs: [input("a", 0)] }), []).facts.received.state).toBe("none");
  });
  it("a new version after an earlier approval: submitted yes, approved none and says why", () => {
    const r = row("t-a", [ver({ id: "v1", version_no: 1, status: "approved", approved_at: "x" }), ver({ id: "v2", version_no: 2, status: "awaiting" })]);
    const f = creativeFacts(line("a", "x", "in_progress"), extras(), [r]).facts;
    expect(f.submitted.state).toBe("yes");
    expect(f.approved).toMatchObject({ state: "none" });
    expect(f.approved.text).toMatch(/Version 1 was approved earlier/);
  });
});

describe("language tracks", () => {
  const item: Pick<DpItem, "id" | "lines"> = { id: "it", lines: [line("en1", "Final file (English)", "done"), line("ar1", "Final file (Arabic)", "done"), line("x", "Untagged", "todo")] };
  it("work / not applicable (with who and when) / not decided", () => {
    const e = extras({ line_ext: [{ line_id: "en1", language: "en", verified_at: null, verified_by_name: null, verified_note: null }], item_langs: [{ item_id: "it", language: "ar", applicable: false, set_by_name: "Fictional Lee", set_at: "2027-02-01" } as never] });
    const t = languageTracks({ id: "it", lines: item.lines.slice(0, 1).concat(item.lines[2]!) }, e, []);
    expect(t.tracks.map((x) => x.state)).toEqual(["work", "na"]);
    expect(t.tracks[1]!.na).toEqual({ by: "Fictional Lee", at: "2027-02-01" });
    expect(t.untagged).toHaveLength(1);
    const none = languageTracks(item, extras(), []);
    expect(none.tracks.map((x) => x.state)).toEqual(["unset", "unset"]);
    expect(languageTracks(item, null, []).unreadable).toBe(true);
  });
});

describe("Arabic revision after English approval touches only Arabic", () => {
  const en = line("en1", "Final file (English)", "done"), ar = line("ar1", "Final file (Arabic)", "done");
  const enRow = row("t-en1", [ver({ id: "ven", status: "approved", approved_at: "2027-02-01T00:00:00Z" })]);
  const arRow = row("t-ar1", [ver({ id: "var", status: "approved", approved_at: "2027-02-02T00:00:00Z" })]);
  it("an approved Arabic requirement is reopened through ITS task only; ids of English never appear", () => {
    const plan = revisionPlan({ line: ar, row: arRow });
    expect(plan).toMatchObject({ kind: "reopen", taskId: "t-ar1" });
    expect(JSON.stringify(plan)).not.toMatch(/en1|ven/);
    // English facts are computed from English records alone and do not change
    const before = creativeFacts(en, extras(), [enRow, arRow]).facts.approved;
    const afterReopen = row("t-ar1", [ver({ id: "var", status: "approved", approved_at: "2027-02-02T00:00:00Z" }), ver({ id: "var2", version_no: 2, status: "awaiting" })]);
    expect(creativeFacts(en, extras(), [enRow, afterReopen]).facts.approved).toEqual(before);
    expect(before.state).toBe("yes");
  });
  it("an awaiting Arabic version is sent back with the decide path; changes already requested waits", () => {
    expect(revisionPlan({ line: line("ar1", "x", "ready_for_review"), row: row("t-ar1", [ver({ id: "var", status: "awaiting" })]) })).toMatchObject({ kind: "decide", versionId: "var", taskId: "t-ar1" });
    expect(revisionPlan({ line: line("ar1", "x", "in_progress"), row: row("t-ar1", [ver({ status: "changes_requested" })]) }).kind).toBe("waiting");
    expect(revisionPlan({ line: line("ar1", "x", null, false), row: null }).kind).toBe("unavailable");
  });
});
