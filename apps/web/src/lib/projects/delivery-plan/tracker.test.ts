import { describe, expect, it } from "vitest";
import { activationReadiness, planAttention, planSummary } from "./insights";
import type { DeliveryPlan, DpItem, DpLine } from "./model";
import { closedOverview, filterTrackerRows, parseTrackerFilter, progressText, trackerCell, trackerColumns, trackerCounts, trackerRow, trackerRows, trackerZones, type TrackerOptions } from "./tracker";
import { isFulfilled, itemProgress, lineProgress } from "./model";

// Fictional data only.
const TODAY = "2027-04-01";
const line = (o: Partial<DpLine> = {}): DpLine => ({
  id: "l1", key: "L0001", section: "content", description: "Storyboard", qty: null, inv_item_id: null, assignee_id: null, assignee_name: null, needed_by: null, notes: null,
  released_at: null, version: 1, task: null, equipment: null, ...o,
});
const hw = (o: Partial<DpLine> = {}) => line({ id: "h1", key: "L0010", section: "hardware", description: "Display", inv_item_id: "inv", notes: "55 in", ...o });
const item = (o: Partial<DpItem> = {}): DpItem => ({ id: "i1", key: "D001", zone: "", title: "Photobooth", specs: null, owner_id: "u-eng", owner_name: "Eli", needed_by: "2027-04-28", image_file_id: null, released_at: null, version: 1, sort_order: 10, lines: [], qty: null, ...o });
const task = (o: Partial<NonNullable<DpLine["task"]>> = {}) => ({ id: "t1", title: "x", status: "in_progress", due_date: "2027-04-20", blocked: false, assignee_name: "Cara", assignee_id: "u-cara", ...o });
const opts = (o: Partial<TrackerOptions> = {}): TrackerOptions => ({ userId: "u-pm", today: TODAY, readOnly: false, canAdd: true, canRelease: true, ...o });
const plan = (items: DpItem[]): DeliveryPlan => ({ rev: 1, can_manage: true, my_sections: [], delegations: [], items, corrections: [], changes: [] });

const eq = (qty: number, reserved: number, dispatched: number, returned: number, status = "submitted"): DpLine["equipment"] => ({ request_status: status, request_code: "R1", qty, reserved, dispatched, returned });
const sent = (key: string, e: DpLine["equipment"]) => hw({ id: key, key, released_at: "x", equipment: e });

describe("trackerCell: real counts in words, never a percentage", () => {
  it("keeps a draft, a draft request, a reservation and a dispatch apart", () => {
    const lines = [
      hw({ id: "a", key: "L1" }),                                                                                                   // draft, matched to stock
      sent("L2", { request_status: "draft", request_code: "R1", qty: 2, reserved: 0, dispatched: 0, returned: 0 }),
      sent("L3", eq(2, 2, 0, 0)),
      sent("L4", eq(2, 2, 2, 0)),
    ];
    const c = trackerCell(item(), lines)!;
    expect(c.detail).toBe("1 of 4 finished · 1 draft · 1 on a draft request · 1 reserved · 1 sent");
    expect(c.text).toBe("1 draft · 1 draft request · +1 more");
    expect(`${c.text}${c.detail}`).not.toMatch(/%/);
    expect(c.tone).toBe("amber");           // a draft request is not a reservation, a reservation is not a dispatch
    expect(c.fraction).toBeCloseTo(0.25);   // only the fully sent requirement is progress
  });
  it("names what is missing apart from a plain draft, and is red for a blocked or unreadable line", () => {
    expect(trackerCell(item({ owner_name: null }), [line({ key: "L1" })])!.detail).toBe("0 of 1 finished · 1 missing information · 1 draft");      // nobody to do it: not complete
    expect(trackerCell(item(), [line({ key: "L1", released_at: "x", task: task({ blocked: true }) })])!).toMatchObject({ tone: "red", text: "1 blocked", detail: "0 of 1 finished · 1 blocked" });
    expect(trackerCell(item(), [line({ key: "L1", released_at: "x", task: null })])!).toMatchObject({ tone: "red", text: "1 unreadable" });
    expect(trackerCell(item(), [line({ key: "L1", released_at: "x", task: task({ status: "done" }) })])!).toMatchObject({ tone: "green", text: "All done", detail: "1 of 1 finished", fraction: 1 });
    expect(trackerCell(item(), [])).toBeNull();
  });
});

describe("REGRESSION: partial dispatch is not fulfilment, and a return does not deliver the rest", () => {
  it("required 5, sent 1, returned 0: 1 of 5 sent, 4 outstanding, not finished", () => {
    const l = sent("L1", eq(5, 5, 1, 0));
    expect(lineProgress(l)).toMatchObject({ state: "part_dispatched", text: "Sent 1 of 5, 4 outstanding, 1 still out" });
    expect(isFulfilled(lineProgress(l))).toBe(false);
    const c = trackerCell(item(), [l])!;
    expect(c).toMatchObject({ total: 1, finished: 0, text: "sent 1 of 5", detail: "0 of 1 finished · sent 1 of 5", tone: "blue" });
    expect(c.fraction).toBeCloseTo(0.2);                                                    // the bar is the sent share, not a completed requirement
    expect(itemProgress(item({ lines: [l] }))).toMatchObject({ finished: 0, released: 1 });
    expect(progressText(item({ lines: [l] }))).toBe("0 of 1 released requirement finished");
    expect(trackerRow(item({ lines: [l] }), opts()).next).toMatchObject({ kind: "waiting", text: "L1 Display: Sent 1 of 5, 4 outstanding, 1 still out (Eli)" });
  });
  it("returning the one unit that was sent does not make all five delivered", () => {
    const l = sent("L1", eq(5, 5, 1, 1));
    expect(lineProgress(l)).toMatchObject({ state: "part_dispatched", text: "Sent 1 of 5, 4 outstanding, 1 returned" });
    expect(lineProgress(l).state).not.toBe("returned");
    expect(trackerCell(item(), [l])!.finished).toBe(0);
    expect(trackerRow(item({ lines: [l] }), opts()).next.kind).toBe("waiting");              // still 4 to send, nothing "still out"
  });
  it("reserved, fully sent and fully returned stay distinct; only the last two are fulfilment", () => {
    expect(lineProgress(sent("L1", eq(5, 3, 0, 0)))).toMatchObject({ state: "reserved", text: "Reserved 3 of 5" });
    expect(lineProgress(sent("L2", eq(5, 5, 5, 0)))).toMatchObject({ state: "dispatched", text: "Sent 5 of 5, 5 still out" });
    expect(lineProgress(sent("L3", eq(5, 5, 5, 2)))).toMatchObject({ state: "dispatched", text: "Sent 5 of 5, 2 returned, 3 still out" });
    expect(lineProgress(sent("L4", eq(5, 5, 5, 5)))).toMatchObject({ state: "returned", text: "Returned 5 of 5 sent" });
    expect([eq(5, 3, 0, 0), eq(5, 5, 5, 0), eq(5, 5, 5, 5)].map((e) => isFulfilled(lineProgress(sent("L", e))))).toEqual([false, true, true]);
  });
  it("sent but not yet returned is finished delivery and a return still to chase, so a live activation is not 'finished' while units are out", () => {
    const l = sent("L1", eq(2, 2, 2, 0));
    expect(trackerRow(item({ lines: [l] }), opts()).next).toMatchObject({ kind: "still_out", text: "2 units are still out: confirm the return on Equipment" });
    expect(trackerRow(item({ lines: [l] }), opts()).next.kind).not.toBe("finished");
  });
  it("with other work still open, units out are not the first prompt on a live project", () => {
    const out = sent("L1", eq(2, 2, 2, 0));
    expect(trackerRow(item({ lines: [out, line({ key: "L2", released_at: "x", task: task() })] }), opts()).next).toMatchObject({ kind: "waiting" });
  });
});

describe("REGRESSION: cancelled and deferred requirements are never reported as finished", () => {
  const cancelled = (key: string) => line({ id: key, key, released_at: "x", task: task({ status: "cancelled" }) });
  const deferred = (key: string) => line({ id: key, key, released_at: "x", task: task({ status: "deferred" }) });
  const done = (key: string) => line({ id: key, key, released_at: "x", task: task({ status: "done" }) });
  it("only cancelled: 'Nothing was finished', never 'All requirements finished'", () => {
    const it = item({ lines: [cancelled("L1"), cancelled("L2")] });
    const r = trackerRow(it, opts());
    expect(r.next).toMatchObject({ kind: "closed_out", text: "Nothing was finished: 2 requirements were cancelled or deferred", tone: "amber" });
    expect(r.next.text).not.toMatch(/All requirements finished/);
    expect(r.progress).toBe("0 released requirements · 2 cancelled");
    expect(r.cells.content).toMatchObject({ total: 0, finished: 0, closed: 2, text: "All cancelled", fraction: null });
    expect(itemProgress(it)).toMatchObject({ finished: 0, closed: 2 });
    expect(activationReadiness(it, TODAY).text).toBe("Nothing left to do · 2 cancelled or deferred");
  });
  it("done plus cancelled or deferred: the done ones are counted, the ended ones named, and it is not 'All requirements finished'", () => {
    const it = item({ lines: [done("L1"), cancelled("L2"), deferred("L3")] });
    const r = trackerRow(it, opts());
    expect(r.next).toMatchObject({ kind: "closed_out", text: "1 finished · 2 cancelled or deferred", tone: "quiet" });
    expect(r.progress).toBe("1 of 1 released requirement finished · 1 cancelled · 1 deferred");
    expect(r.cells.content!.detail).toBe("1 of 1 finished · 1 cancelled · 1 deferred");
    expect(activationReadiness(it, TODAY).text).toBe("1 of 1 lines done · 2 cancelled or deferred");
  });
  it("a cancelled equipment line is closed, not sent", () => {
    const l = sent("L1", eq(2, 0, 0, 0, "cancelled"));
    expect(lineProgress(l)).toMatchObject({ state: "closed", closedAs: "cancelled" });
    expect(trackerRow(item({ lines: [l] }), opts()).next.kind).toBe("closed_out");
  });
  it("all fulfilled still reads 'All requirements finished'", () => {
    expect(trackerRow(item({ lines: [done("L1"), done("L2")] }), opts()).next).toMatchObject({ kind: "finished", text: "All requirements finished" });
  });
});

describe("REGRESSION: an overdue activation is under Needs attention even when no line is overdue", () => {
  const late = item({ id: "late", key: "D009", title: "Late wall", needed_by: "2027-03-20", lines: [line({ key: "L1", released_at: "x", task: task({ due_date: "2027-04-20" }) })] });     // the task is not due until later
  it("the activation's own ready-by date counts, in the row, the filter, the summary and the next action alike", () => {
    const r = trackerRow(late, opts());
    expect(r).toMatchObject({ overdue: true, needsAttention: true, attentionCount: 1, next: { kind: "attention", text: "D009 Late wall was due 20 Mar 2027", lineKey: "D009", tone: "red" } });
    const rows = trackerRows(plan([late, item({ id: "ok", key: "D010", needed_by: "2027-06-01", lines: [line({ key: "L2", released_at: "x", task: task() })] })]), opts());
    expect(filterTrackerRows(rows, "attention", "", null).map((x) => x.key)).toEqual(["D009"]);
    expect(trackerCounts(rows).attention).toBe(1);
    const s = planSummary(plan([late]), TODAY);
    expect(s.counts.item_overdue).toBe(1);
    expect(s.attention.map((a) => a.kind)).toEqual(["item_overdue"]);
    expect(s.next?.text).toBe("D009 Late wall was due 20 Mar 2027");
    expect(planAttention(plan([late]), TODAY)).toHaveLength(1);
    expect(activationReadiness(late, TODAY).blockers).toBe(1);
  });
  it("a settled activation is never overdue, and one with no requirement and a passed date is", () => {
    const settled = item({ needed_by: "2027-03-20", lines: [line({ key: "L1", released_at: "x", task: task({ status: "done" }) }), line({ id: "c", key: "L2", released_at: "x", task: task({ status: "cancelled" }) })] });
    expect(trackerRow(settled, opts()).overdue).toBe(false);
    expect(trackerRow(item({ needed_by: "2027-03-20" }), opts())).toMatchObject({ overdue: true, needsAttention: true });
    expect(trackerRow(item({ needed_by: "2027-04-02" }), opts()).overdue).toBe(false);          // the day after "today" is not late
  });
});

describe("REGRESSION: a finished project leads with history and keeps only genuine returns as a prompt", () => {
  const ro = opts({ readOnly: true });
  it("no setup or operational prompt: not Add requirements, not release, not an overdue or blocked item", () => {
    const blocked = line({ key: "L1", released_at: "x", task: task({ blocked: true }) });
    const r = trackerRow(item({ needed_by: "2027-03-01", lines: [blocked, line({ id: "d", key: "L2" })] }), ro);
    expect(r).toMatchObject({ overdue: false, attentionCount: 0, needsAttention: false, next: { kind: "history", text: "0 finished · 2 not finished", tone: "quiet" } });
    expect(trackerRow(item(), ro)).toMatchObject({ needsRequirements: false, next: { kind: "none" } });
  });
  it("recorded blockers and drafts keep their words and counts but are not drawn as alarms", () => {
    const r = trackerRow(item({ lines: [line({ key: "L1", released_at: "x", task: task({ blocked: true }) }), line({ id: "d", key: "L2" })] }), ro);
    expect(r.cells.content).toMatchObject({ text: "1 blocked · 1 draft", tone: "quiet" });
    expect(trackerRow(item({ lines: [line({ key: "L1", released_at: "x", task: task({ blocked: true }) })] }), opts()).cells.content!.tone).toBe("red");     // the same line on a live project is red
  });
  it("equipment still out is kept: it is the row's next action and puts it under Needs attention", () => {
    const out = sent("L1", eq(3, 3, 3, 1));
    const r = trackerRow(item({ lines: [out, line({ id: "d", key: "L2" })] }), ro);
    expect(r).toMatchObject({ stillOut: 2, needsAttention: true, next: { kind: "still_out", text: "2 units are still out: confirm the return on Equipment" } });
  });
  it("the closed-project overview counts finished, ended and unfinished requirements and the units still out", () => {
    const p = plan([item({ id: "a", key: "D001", title: "Wall", lines: [sent("L1", eq(3, 3, 3, 1)), line({ id: "b", key: "L2", released_at: "x", task: task({ status: "done" }) }), line({ id: "c", key: "L3", released_at: "x", task: task({ status: "cancelled" }) }), line({ id: "d", key: "L4" })] })]);
    expect(closedOverview(p)).toEqual({ requirements: 4, finished: 2, ended: 1, unfinished: 1, stillOut: 2, stillOutActivations: [{ key: "D001", title: "Wall", units: 2 }] });
  });
});

describe("progressText", () => {
  it("states released and draft requirements, and the absence of a breakdown", () => {
    expect(progressText(item())).toBe("No requirements yet");
    expect(progressText(item({ lines: [line({ key: "L1" }), line({ id: "l2", key: "L2" })] }))).toBe("2 draft requirements, none released");
    const rel = (id: string, st: string) => line({ id, key: id, released_at: "x", task: task({ status: st }) });
    expect(progressText(item({ lines: [rel("a", "done"), rel("b", "in_progress"), rel("c", "todo"), line({ id: "d", key: "d" }), line({ id: "e", key: "e" })] }))).toBe("1 of 3 released requirements finished · 2 drafts");
  });
});

describe("next action", () => {
  it("an activation with no requirement asks the person who may add one to add them, and tells everyone else who is awaited", () => {
    expect(trackerRow(item(), opts()).next).toMatchObject({ kind: "add_requirements", text: "Add requirements", lineKey: null });
    expect(trackerRow(item(), opts({ canAdd: false })).next).toMatchObject({ kind: "ask_requirements", text: "Waiting for the Project Manager to add requirements" });
    expect(trackerRow(item(), opts({ readOnly: true })).next).toMatchObject({ kind: "none", text: "No requirements were recorded" });        // a closed project offers no set-up
    expect(trackerRow(item(), opts()).needsRequirements).toBe(true);
    expect(trackerRow(item(), opts({ readOnly: true })).needsRequirements).toBe(false);
  });
  it("urgent existing issues come first, then returns still out, then release; a plain waiting line names its state and owner", () => {
    const blocked = line({ key: "L2", released_at: "x", task: task({ blocked: true, blocked_reason: "No script" }) });
    expect(trackerRow(item({ lines: [blocked, line({ id: "d", key: "L3" })] }), opts()).next).toMatchObject({ kind: "attention", lineKey: "L2", tone: "red" });
    const out = hw({ released_at: "x", equipment: { request_status: "submitted", qty: 3, reserved: 3, dispatched: 3, returned: 1 } });
    expect(trackerRow(item({ lines: [out] }), opts()).next).toMatchObject({ kind: "still_out", text: "2 units are still out: confirm the return on Equipment" });
    expect(trackerRow(item({ lines: [line({ key: "L5" })] }), opts()).next).toMatchObject({ kind: "release", text: "Review and release 1 draft requirement" });
    expect(trackerRow(item({ lines: [line({ key: "L5" })] }), opts({ canRelease: false })).next).toMatchObject({ kind: "waiting", text: "1 draft requirement is waiting for the Project Manager to release" });
    expect(trackerRow(item({ lines: [line({ key: "L6", released_at: "x", task: task() })] }), opts()).next).toMatchObject({ kind: "waiting", text: "L6 Storyboard: Task in progress (Cara)" });
    expect(trackerRow(item({ lines: [line({ key: "L7", released_at: "x", task: task({ status: "done" }) })] }), opts()).next).toMatchObject({ kind: "finished", tone: "green" });
  });
  it("a closed project still shows equipment that has not come back, and sets up nothing", () => {
    const out = hw({ released_at: "x", equipment: { request_status: "submitted", qty: 3, reserved: 3, dispatched: 3, returned: 0 } });
    expect(trackerRow(item({ lines: [out, line({ key: "L9" })] }), opts({ readOnly: true })).next.kind).toBe("still_out");
    expect(trackerRow(item({ lines: [line({ key: "L9" })] }), opts({ readOnly: true })).next.kind).not.toBe("release");
  });
});

describe("rows, columns, filters and search", () => {
  const rows = trackerRows(plan([
    item({ id: "a", key: "D001", title: "Smart Licensing", zone: "Entrance", lines: [hw({ id: "h", key: "L1", released_at: "x", equipment: { request_status: "submitted", qty: 2, reserved: 2, dispatched: 0, returned: 0 } })] }),
    item({ id: "b", key: "D002", title: "Mobility Labs", zone: "Lounge", owner_id: "u-pm", owner_name: "Dina", lines: [line({ id: "c", key: "L2", released_at: "x", task: task({ assignee_id: "u-cara" }) })] }),
    item({ id: "c", key: "D003", title: "AI Platforms", zone: "Entrance", lines: [] }),
  ]), opts());

  it("hides a column no row uses, and groups by zone in plan order", () => {
    expect(trackerColumns(rows)).toEqual(["hardware", "content"]);
    expect(trackerColumns(trackerRows(plan([item({ lines: [line({ key: "L1", section: "apps" })] })]), opts()))).toEqual(["other"]);
    expect(trackerZones(rows).map((z) => [z.zone, z.rows.map((r) => r.key)])).toEqual([["Entrance", ["D001", "D003"]], ["Lounge", ["D002"]]]);
  });
  it("Mine follows the activation owner, a requirement's assignee or its task's assignee; Needs attention includes an activation with no requirements", () => {
    expect(filterTrackerRows(rows, "mine", "", null).map((r) => r.key)).toEqual(["D002"]);                    // owner of D002 is the viewer (u-pm)
    const viaTask = trackerRows(plan([item({ id: "z", key: "D009", owner_id: "u-x", lines: [line({ key: "L9", released_at: "x", task: task({ assignee_id: "u-pm" }) })] })]), opts());
    expect(filterTrackerRows(viaTask, "mine", "", null).map((r) => r.key)).toEqual(["D009"]);
    expect(filterTrackerRows(rows, "attention", "", null).map((r) => r.key)).toEqual(["D003"]);
    expect(trackerCounts(rows)).toMatchObject({ all: 3, mine: 1, attention: 1 });
  });
  it("search reads titles, keys, zones, owners and requirement names; every word must match", () => {
    expect(filterTrackerRows(rows, "all", "lounge", null).map((r) => r.key)).toEqual(["D002"]);
    expect(filterTrackerRows(rows, "all", "d003", null).map((r) => r.key)).toEqual(["D003"]);
    expect(filterTrackerRows(rows, "all", "storyboard dina", null).map((r) => r.key)).toEqual(["D002"]);
    expect(filterTrackerRows(rows, "all", "nothing like this", null)).toEqual([]);
  });
  it("a link to an activation still shows it when a filter or a search would hide it", () => {
    expect(filterTrackerRows(rows, "mine", "mobility", "D001").map((r) => r.key)).toEqual(["D001", "D002"]);
    expect(filterTrackerRows(rows, "attention", "zzz", "D002").map((r) => r.key)).toEqual(["D002"]);
  });
  it("parses the filter from the address and falls back to All", () => {
    expect(parseTrackerFilter("mine")).toBe("mine");
    expect(parseTrackerFilter(["attention"])).toBe("attention");
    expect(parseTrackerFilter("bogus")).toBe("all");
    expect(parseTrackerFilter(undefined)).toBe("all");
  });
});

describe("planSummary counts activations and requirements apart", () => {
  it("four activations and no requirement is not an empty plan", () => {
    const four = plan(["D001", "D002", "D003", "D004"].map((k, n) => item({ id: `i${n}`, key: k, lines: [] })));
    expect(planSummary(four, TODAY)).toMatchObject({ lines: 0, activations: 4, needRequirements: 4, firstNeedingRequirements: "D001" });
  });
  it("a mixed plan reports only the bare ones, and an empty plan reports no activation", () => {
    const mixed = plan([item({ id: "a", key: "D001", lines: [line()] }), item({ id: "b", key: "D002", lines: [] })]);
    expect(planSummary(mixed, TODAY)).toMatchObject({ activations: 2, needRequirements: 1, firstNeedingRequirements: "D002" });
    expect(planSummary(plan([]), TODAY)).toMatchObject({ activations: 0, needRequirements: 0, firstNeedingRequirements: null });
  });
});

describe("Enginious OS 2A + 2B filters: Hardware, Arabic and Client inputs share the Tracker's rows", () => {
  const ext = (line_id: string, language: "en" | "ar" | null) => ({ line_id, language, verified_at: null, verified_by_name: null, verified_note: null });
  const inp = (id: string, item_id: string, status: "requested" | "accepted" | "not_needed") => ({ id, item_id, status } as never);
  const items = [
    item({ id: "i1", key: "D001", title: "Screen 1", lines: [line({ id: "c-en", key: "L1", description: "Intro (English)" }), line({ id: "c-ar", key: "L2", description: "Intro (Arabic)" })] }),
    item({ id: "i2", key: "D002", title: "Screen 2", lines: [hw({ id: "h-a", key: "L3" })] }),
    item({ id: "i3", key: "D003", title: "Kiosk", lines: [line({ id: "c-x", key: "L4", description: "Loop" })] }),
  ];
  const extras = { line_ext: [ext("c-en", "en"), ext("c-ar", "ar")], inputs: [inp("n1", "i1", "requested"), inp("n2", "i3", "accepted"), inp("n3", "i3", "not_needed")] };
  const rows = trackerRows(plan(items), opts({ extras }));
  it("Arabic, client inputs and hardware each show exactly the activations that have them, and the counts agree", () => {
    const keys = (f: "arabic" | "inputs" | "hardware") => filterTrackerRows(rows, f, "", null).map((r) => r.key);
    expect(keys("arabic")).toEqual(["D001"]);
    expect(keys("inputs")).toEqual(["D001"]);          // an accepted or not-needed input is not waiting on anyone
    expect(keys("hardware")).toEqual(["D002"]);
    expect(trackerCounts(rows)).toMatchObject({ arabic: 1, inputs: 1, hardware: 1, all: 3 });
  });
  it("without the extras the Arabic and inputs filters match nothing (they never guess), and the older three still work", () => {
    const bare = trackerRows(plan(items), opts());
    expect(filterTrackerRows(bare, "arabic", "", null)).toEqual([]);
    expect(filterTrackerRows(bare, "inputs", "", null)).toEqual([]);
    expect(filterTrackerRows(bare, "hardware", "", null).map((r) => r.key)).toEqual(["D002"]);
    expect(parseTrackerFilter("mine")).toBe("mine");
    expect(parseTrackerFilter("arabic")).toBe("arabic");
    expect(parseTrackerFilter("nonsense")).toBe("all");
  });
  it("the address keeps the row it names even when a filter would hide it", () => {
    expect(filterTrackerRows(rows, "arabic", "", "D003").map((r) => r.key)).toEqual(["D001", "D003"]);
  });
});
