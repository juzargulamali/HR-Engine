// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { DpItem, DpLine } from "@/lib/projects/delivery-plan/model";
import { trackerRow } from "@/lib/projects/delivery-plan/tracker";
import { TrackerList } from "./tracker-list";

// Fictional data only. The Tracker's table keeps a directly linked row visible until it is closed or the search or filter is changed on purpose, and follows a link to another row while on screen.
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });
const line = (o: Partial<DpLine>): DpLine => ({ id: "l1", key: "L0001", section: "content", description: "Storyboard", qty: null, inv_item_id: null, assignee_id: "u-cara", assignee_name: "Cara", needed_by: null, notes: null, released_at: "x", version: 1, task: { id: "t1", title: "x", status: "in_progress", due_date: "2027-04-20", blocked: false, assignee_name: "Cara", assignee_id: "u-cara" }, equipment: null, ...o });
const item = (key: string, title: string, owner: string, lines: DpLine[] = [line({ id: `l-${key}`, key: `L${key}` })]): DpItem => ({ id: `i-${key}`, key, zone: "", title, specs: null, owner_id: owner, owner_name: owner, needed_by: "2027-04-28", image_file_id: null, released_at: "x", version: 1, sort_order: 10, lines, qty: null });
const items = [item("D001", "Photobooth", "u-me"), item("D002", "Welcome wall", "u-other"), item("D003", "Kiosk", "u-other"), item("D004", "Gallery", "u-other")];
const opts = { userId: "u-me", today: "2027-04-01", readOnly: false, canAdd: true, canRelease: true };
const entries = items.map((i) => ({ row: trackerRow(i, opts), detail: <p id={`dp-L${i.key}`}>detail of {i.key}</p> }));
const open = (k: string) => screen.getByTestId(`dp-activation-${k}`).getAttribute("data-open");
const shown = () => screen.queryAllByTestId(/^dp-activation-/).map((e) => e.getAttribute("data-testid")!.replace("dp-activation-", ""));

describe("a directly linked activation", () => {
  it("stays visible when the filter would hide it, then disappears once it is closed", () => {
    window.history.replaceState(null, "", "/projects/p1/delivery?show=mine&open=D003");
    render(<TrackerList projectId="p1" entries={entries} initialFilter="mine" openKey="D003" />);
    expect(shown()).toEqual(["D001", "D003"]);                         // Mine (D001) and the row the address names
    expect(open("D003")).toBe("true");
    fireEvent.click(screen.getByTestId("tracker-toggle-D003"));         // closed on purpose
    expect(shown()).toEqual(["D001"]);                                  // no longer pinned
    expect(window.location.search).not.toMatch(/open=D003/);
  });

  it("is released as soon as the search or the filter is changed on purpose, and stays out of unrelated results", () => {
    window.history.replaceState(null, "", "/projects/p1/delivery?open=D003");
    render(<TrackerList projectId="p1" entries={entries} openKey="D003" />);
    fireEvent.click(screen.getByTestId("tracker-filter-mine"));
    expect(shown()).toEqual(["D001"]);
    expect(window.location.search).not.toMatch(/open=D003/);            // a refresh would not pin it again
    fireEvent.click(screen.getByTestId("tracker-filter-all"));
    fireEvent.change(screen.getByTestId("tracker-search"), { target: { value: "gallery" } });
    expect(shown()).toEqual(["D004"]);                                  // D003 is open but is not in this result, so it is not drawn
  });

  it("a search change releases the pin too", () => {
    window.history.replaceState(null, "", "/projects/p1/delivery?show=mine&open=D003");
    render(<TrackerList projectId="p1" entries={entries} openKey="D003" initialFilter="mine" />);
    expect(shown()).toEqual(["D001", "D003"]);
    fireEvent.change(screen.getByTestId("tracker-search"), { target: { value: "photo" } });
    expect(shown()).toEqual(["D001"]);
    fireEvent.click(screen.getByTestId("tracker-clear"));
    expect(shown()).toEqual(["D001", "D002", "D003", "D004"]);
  });
});

describe("a link followed while the Tracker is already on screen", () => {
  it("opens the row it names, pins it past the filter, and moves to the requirement", async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function scroll(this: Element) { scrolled.push(this.id); };
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { cb(0); return 0; });
    window.history.replaceState(null, "", "/projects/p1/delivery?show=mine");
    const { rerender } = render(<TrackerList projectId="p1" entries={entries} initialFilter="mine" openKey={null} />);
    expect(shown()).toEqual(["D001"]);
    window.history.pushState(null, "", "/projects/p1/delivery?open=D003#dp-LD003");        // what following a summary item does
    rerender(<TrackerList projectId="p1" entries={entries} initialFilter="all" openKey="D003" />);
    expect(shown()).toEqual(["D001", "D003"]);
    expect(open("D003")).toBe("true");
    expect(scrolled).toContain("dp-LD003");                                                  // the exact requirement, not just the row
    expect(window.location.search).toMatch(/show=mine/);                                     // the filter on screen is back in the address
    expect(window.location.search).toMatch(/open=D003/);
    vi.restoreAllMocks();
  });

  it("a link to a row that is already open still moves to it", () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function scroll(this: Element) { scrolled.push(this.id); };
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { cb(0); return 0; });
    window.history.replaceState(null, "", "/projects/p1/delivery?open=D002");
    const { rerender } = render(<TrackerList projectId="p1" entries={entries} openKey="D002" />);
    window.history.pushState(null, "", "/projects/p1/delivery?open=D004#dp-LD004");
    rerender(<TrackerList projectId="p1" entries={entries} openKey="D004" />);
    expect(open("D004")).toBe("true");
    expect(open("D002")).toBe("true");                                                       // nothing the person had open is closed behind them
    expect(scrolled).toContain("dp-LD004");
    vi.restoreAllMocks();
  });
});

describe("the filter chips", () => {
  it("shows Arabic and Client inputs only when there is something to show or one is chosen, so the toolbar stays on one line", () => {
    render(<TrackerList projectId="p1" entries={entries} />);
    expect(screen.queryByTestId("tracker-filter-arabic")).toBeNull();
    expect(screen.queryByTestId("tracker-filter-inputs")).toBeNull();
    expect(screen.getByTestId("tracker-filter-hardware")).toBeTruthy();
    cleanup();
    window.history.replaceState(null, "", "/projects/p1/delivery?show=arabic");
    render(<TrackerList projectId="p1" entries={entries} initialFilter="arabic" />);
    expect(screen.getByTestId("tracker-filter-arabic").getAttribute("aria-pressed")).toBe("true");   // chosen from an address: shown, with its 0
  });
});
