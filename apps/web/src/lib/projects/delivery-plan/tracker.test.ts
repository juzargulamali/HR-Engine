import { describe, expect, it } from "vitest";
import { planSummary } from "./insights";
import type { DeliveryPlan, DpItem, DpLine } from "./model";
import { filterTrackerRows, parseTrackerFilter, progressText, trackerCell, trackerColumns, trackerCounts, trackerRow, trackerRows, trackerZones, type TrackerOptions } from "./tracker";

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

describe("trackerCell: real counts in words, never a percentage", () => {
  it("keeps a draft, a draft request, a reservation and a dispatch apart", () => {
    const lines = [
      hw({ id: "a", key: "L1" }),                                                                                                   // draft, matched to stock
      hw({ id: "b", key: "L2", released_at: "x", equipment: { request_status: "draft", request_code: "R1", qty: 2, reserved: 0, dispatched: 0, returned: 0 } }),
      hw({ id: "c", key: "L3", released_at: "x", equipment: { request_status: "submitted", qty: 2, reserved: 2, dispatched: 0, returned: 0 } }),
      hw({ id: "d", key: "L4", released_at: "x", equipment: { request_status: "submitted", qty: 2, reserved: 2, dispatched: 2, returned: 0 } }),
    ];
    const c = trackerCell(item(), lines)!;
    expect(c.text).toBe("1 of 4 finished · 1 draft · 1 on a draft request · 1 reserved · 1 sent");
    expect(c.text).not.toMatch(/%/);
    expect(c.tone).toBe("amber");           // a draft request is not a reservation, a reservation is not a dispatch
  });
  it("names what is missing apart from a plain draft, and is red for a blocked or unreadable line", () => {
    expect(trackerCell(item({ owner_name: null }), [line({ key: "L1" })])!.text).toBe("0 of 1 finished · 1 draft · 1 missing information");      // nobody to do it: not complete
    expect(trackerCell(item(), [line({ key: "L1", released_at: "x", task: task({ blocked: true }) })])!).toMatchObject({ tone: "red", text: "0 of 1 finished · 1 blocked" });
    expect(trackerCell(item(), [line({ key: "L1", released_at: "x", task: null })])!).toMatchObject({ tone: "red", text: "0 of 1 finished · 1 could not be read" });
    expect(trackerCell(item(), [line({ key: "L1", released_at: "x", task: task({ status: "done" }) })])!).toMatchObject({ tone: "green", text: "1 of 1 finished" });
    expect(trackerCell(item(), [])).toBeNull();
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
    expect(trackerRow(item({ lines: [out] }), opts()).next).toMatchObject({ kind: "still_out", text: "2 items are still out: confirm the return on Equipment" });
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
    expect(trackerCounts(rows)).toEqual({ all: 3, mine: 1, attention: 1 });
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
