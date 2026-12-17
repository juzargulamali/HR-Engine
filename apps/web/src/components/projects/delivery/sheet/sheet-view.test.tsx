// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const apply = vi.fn();
vi.mock("@/lib/actions/projectsSheet", () => ({ applySheetEdits: (...a: unknown[]) => apply(...a) }));
import { SheetView } from "./sheet-view";
import { extras, ids, line, people, plan, stock } from "@/lib/projects/delivery-plan/sheet/sheet-fixtures";
import type { DeliveryPlan } from "@/lib/projects/delivery-plan/model";

// Fictional data only. `wide` switches the media query that picks the grid (768px and wider) or the phone list.
const setWide = (wide: boolean) => {
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: (q: string) => ({ matches: wide && q.includes("768"), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }) });
};
const view = (p: DeliveryPlan = plan(), o: Partial<React.ComponentProps<typeof SheetView>> = {}) =>
  render(<SheetView projectId={ids.p} plan={p} extras={extras()} userId={ids.eli} readOnly={false} members={people} stock={stock} today="2027-03-01" filter="all" query="" nameOfUser={(id) => id} {...o} />);
const cell = (r: number, c: number) => document.querySelector<HTMLElement>(`[data-cell="${r}-${c}"]`)!;
const col = (id: string) => Array.from(document.querySelectorAll("thead th")).findIndex((th) => th.textContent?.startsWith(id));

beforeEach(() => { apply.mockReset(); setWide(true); });
afterEach(cleanup);

describe("the grid and its keyboard", () => {
  it("is one table of the hardware tab with named columns, grouped by activation, and read-only columns labelled", () => {
    view();
    const grid = screen.getByRole("grid", { name: "Sheet: Hardware" });
    expect(within(grid).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(expect.arrayContaining(["Qty", "Supply", "Stock item"]));
    expect(screen.getByTestId("sheet-group-D001")).toBeTruthy();
    expect(within(grid).getAllByRole("columnheader").some((h) => h.textContent === "Progress (read only)")).toBe(true);
    expect(screen.getByTestId("sheet-live").getAttribute("aria-live")).toBe("polite");
  });
  it("moves with arrows and Tab, and keeps one cell in the tab order", () => {
    view();
    const d = col("Requirement");
    fireEvent.keyDown(cell(0, d), { key: "ArrowDown" });
    expect(document.activeElement).toBe(cell(1, d));
    fireEvent.keyDown(cell(1, d), { key: "ArrowRight" });
    expect(document.activeElement).toBe(cell(1, d + 1));
    fireEvent.keyDown(cell(1, d + 1), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cell(1, d));
    expect(document.querySelectorAll('[role="gridcell"][tabindex="0"]')).toHaveLength(1);
  });
  it("Enter edits, Enter again commits and moves down; Escape cancels; typing starts an edit", () => {
    view();
    const q = col("Qty");
    fireEvent.mouseDown(cell(0, q)); fireEvent.keyDown(cell(0, q), { key: "Enter" });
    const input = screen.getByLabelText("Qty of L0001") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByLabelText("Qty of L0001")).toBeNull();
    expect(cell(0, q).textContent).toContain("2");
    fireEvent.keyDown(cell(0, q), { key: "5" });                        // typing replaces
    const typed = screen.getByLabelText("Qty of L0001") as HTMLInputElement;
    expect(typed.value).toBe("5");
    fireEvent.keyDown(typed, { key: "Enter" });
    expect(cell(0, q).getAttribute("data-status")).toBe("staged");
    expect(cell(0, q).textContent).toContain("5");
    expect(screen.getByTestId("sheet-save").textContent).toContain("(1)");
    expect(screen.getByTestId("sheet-status").textContent).toContain("1 waiting to be saved");
  });
  it("F2 edits, and a read-only (released) row announces why instead of opening", () => {
    view();
    const q = col("Qty");
    fireEvent.keyDown(cell(1, q), { key: "F2" });
    expect(screen.queryByLabelText("Qty of L0002")).toBeNull();
    expect(screen.getByTestId("sheet-live").textContent).toMatch(/Released/);
    fireEvent.keyDown(cell(0, q), { key: "F2" });
    expect(screen.getByLabelText("Qty of L0001")).toBeTruthy();
  });
  it("Delete is an explicit, undoable Clear; Ctrl+Z and Ctrl+Y undo and redo staged edits", () => {
    view(plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l1, notes: "old note" })] }] }));
    const n = col("Notes");
    fireEvent.keyDown(cell(0, n), { key: "Delete" });
    expect(cell(0, n).getAttribute("data-status")).toBe("staged");
    expect(cell(0, n).textContent).toContain("Cleared");
    fireEvent.keyDown(cell(0, n), { key: "z", ctrlKey: true });
    expect(cell(0, n).getAttribute("data-status")).toBeNull();
    expect(cell(0, n).textContent).toContain("old note");
    fireEvent.keyDown(cell(0, n), { key: "y", ctrlKey: true });
    expect(cell(0, n).getAttribute("data-status")).toBe("staged");
  });
  it("Ctrl+D fills the value from the cell above", () => {
    const two = plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l1, key: "L1", notes: "Pack flat" }), line({ id: ids.l5, key: "L5", description: "Second" })] }] });
    view(two);
    const n = col("Notes");
    fireEvent.mouseDown(cell(1, n));
    fireEvent.keyDown(cell(1, n), { key: "d", ctrlKey: true });
    expect(cell(1, n).textContent).toContain("Pack flat");
    expect(cell(1, n).getAttribute("data-status")).toBe("staged");
  });
  it("the fill handle drags a value down", () => {
    const three = plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l1, key: "L1", notes: "Pack flat" }), line({ id: ids.l5, key: "L5", description: "Second" }), line({ id: ids.l3, key: "L3", description: "Third" })] }] });
    view(three);
    const n = col("Notes");
    fireEvent.mouseDown(cell(0, n));
    fireEvent.mouseDown(screen.getByTestId("sheet-fill-handle"));
    fireEvent.mouseEnter(cell(1, n)); fireEvent.mouseEnter(cell(2, n));
    fireEvent.mouseUp(window);
    expect(cell(1, n).textContent).toContain("Pack flat"); expect(cell(2, n).textContent).toContain("Pack flat");
  });
  it("pastes a block: existing rows in place, extra lines as new rows; a bad cell stays with its message", () => {
    view();
    const d = col("Requirement");
    fireEvent.mouseDown(cell(0, d));
    fireEvent.paste(cell(0, d), { clipboardData: { getData: () => "Panel A\t4\nIgnored\t1\nPanel C\tabc" } });
    expect(cell(0, d).textContent).toContain("Panel A");
    expect(document.querySelectorAll('tr[data-testid^="sheet-row-new:"]')).toHaveLength(1);
    expect(screen.getByTestId("sheet-live").textContent).toMatch(/Pasted \d+ cells?, 1 new row/);
    const bad = Array.from(document.querySelectorAll('[data-status="failed"]'));
    expect(bad).toHaveLength(1);
    expect(bad[0]!.getAttribute("title")).toMatch(/not a quantity/);
  });
  it("released and earlier-plan rows are read only; the earlier plan is its own labelled tab", () => {
    view();
    expect(cell(1, col("Requirement")).getAttribute("aria-readonly")).toBe("true");
    fireEvent.click(screen.getByTestId("sheet-tab-earlier"));
    expect(screen.getByText(/read only here/)).toBeTruthy();
    expect(cell(0, col("Requirement")).getAttribute("aria-readonly")).toBe("true");
    expect(cell(0, col("Section")).textContent).toContain("Programming (earlier plan)");
  });
  it("Arabic text is rendered with dir=auto", () => {
    view(plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l1, description: "شاشة الاستقبال" })] }] }));
    expect(cell(0, col("Requirement")).querySelector("[dir=auto]")!.textContent).toBe("شاشة الاستقبال");
  });
});

describe("save, statuses and conflict resolution", () => {
  const edit = (qty: string) => {
    const q = col("Qty");
    fireEvent.mouseDown(cell(0, q)); fireEvent.keyDown(cell(0, q), { key: "Enter" });
    const input = screen.getByLabelText("Qty of L0001");
    fireEvent.change(input, { target: { value: qty } }); fireEvent.keyDown(input, { key: "Enter" });
  };
  it("sends the staged edit with the row's own id and version, shows saving then saved, and announces it", async () => {
    apply.mockResolvedValue({ error: null, results: [{ id: `l:${ids.l1}|qty`, status: "saved", version: 3 }] });
    view(); edit("6");
    fireEvent.click(screen.getByTestId("sheet-save"));
    expect(cell(0, col("Qty")).getAttribute("data-status")).toBe("saving");
    await waitFor(() => expect(cell(0, col("Qty")).getAttribute("data-status")).toBe("saved"));
    expect(apply).toHaveBeenCalledWith({ projectId: ids.p, edits: [{ id: `l:${ids.l1}|qty`, kind: "update", target: "line", targetId: ids.l1, field: "qty", value: 6, expectedVersion: 2 }] });
    expect(screen.getByTestId("sheet-live").textContent).toBe("Saved 1 change");
  });
  it("keeps an edit after a refusal, says why, and can send it again", async () => {
    apply.mockResolvedValueOnce({ error: null, results: [{ id: `l:${ids.l1}|qty`, status: "invalid", message: "The quantity must be more than zero" }] });
    view(); edit("6");
    fireEvent.click(screen.getByTestId("sheet-save"));
    await waitFor(() => expect(cell(0, col("Qty")).getAttribute("data-status")).toBe("failed"));
    expect(cell(0, col("Qty")).textContent).toContain("6");
    expect(screen.getByTestId("sheet-problems").textContent).toMatch(/must be more than zero/);
    apply.mockResolvedValueOnce({ error: null, results: [{ id: `l:${ids.l1}|qty`, status: "saved", version: 3 }] });
    await waitFor(() => expect((screen.getByTestId("sheet-save") as HTMLButtonElement).disabled).toBe(false));   // Save is disabled while the first call settles
    fireEvent.click(screen.getByTestId("sheet-save"));
    await waitFor(() => expect(cell(0, col("Qty")).getAttribute("data-status")).toBe("saved"));
  });
  it("a row saved without its language is never reported as complete success, and its warning outlives the refresh", async () => {
    const msg = '"Arabic trailer" was saved in Screens (content) WITHOUT its language (Arabic was not set). Do not add it again: find the saved row and set its Language there';
    apply.mockResolvedValue({ error: null, results: [{ id: `l:${ids.l1}|qty`, status: "partial", lineId: ids.l1, message: msg }] });
    const r = view(); edit("6");
    fireEvent.click(screen.getByTestId("sheet-save"));
    await waitFor(() => expect(screen.getByTestId("sheet-notices").textContent).toMatch(/WITHOUT its language.*Do not add it again/s));
    expect(screen.getByTestId("sheet-live").textContent).toBe("0 saved, 1 need attention");
    expect(screen.getByTestId("sheet-live").textContent).not.toMatch(/^Saved/);
    expect(screen.getByTestId("sheet-status").textContent).toMatch(/saved but need a fix/);
    // The automatic refresh with a newer plan removes the saved edit, never the warning.
    r.rerender(<SheetView projectId={ids.p} plan={plan({ project_rev: 99 } as never)} extras={extras()} userId={ids.eli} readOnly={false} members={people} stock={stock} today="2027-03-01" filter="all" query="" nameOfUser={(id) => id} />);
    expect(screen.getByTestId("sheet-notices").textContent).toMatch(/Do not add it again/);
    fireEvent.click(screen.getByTestId(`notice-dismiss-${ids.l1}`));
    expect(screen.queryByTestId("sheet-notices")).toBeNull();
  });
  it("a network failure keeps the edit as not saved", async () => {
    apply.mockRejectedValueOnce(new Error("offline"));
    view(); edit("6");
    fireEvent.click(screen.getByTestId("sheet-save"));
    await waitFor(() => expect(cell(0, col("Qty")).getAttribute("data-status")).toBe("failed"));
    expect(screen.getByTestId("sheet-live").textContent).toMatch(/Your changes are kept/);
  });
  it("shows their value against mine; Keep mine stages it again, Use theirs drops it; nothing is overwritten on its own", async () => {
    apply.mockResolvedValueOnce({ error: null, results: [{ id: `l:${ids.l1}|qty`, status: "conflict", message: "changed", current: { value: 9, label: "9" }, currentVersion: 4 }] });
    view(); edit("6");
    fireEvent.click(screen.getByTestId("sheet-save"));
    const panel = await screen.findByTestId("sheet-conflicts");
    expect(within(panel).getByTestId("conflict-theirs").textContent).toBe("9");
    expect(within(panel).getByTestId("conflict-mine").textContent).toBe("6");
    expect(screen.getByTestId("sheet-save").hasAttribute("disabled")).toBe(true);     // not sent again until resolved
    fireEvent.click(within(panel).getByRole("button", { name: /Keep mine/ }));
    expect(screen.queryByTestId("sheet-conflicts")).toBeNull();
    apply.mockResolvedValueOnce({ error: null, results: [{ id: `l:${ids.l1}|qty`, status: "saved", version: 5 }] });
    fireEvent.click(screen.getByTestId("sheet-save"));
    await waitFor(() => expect(apply).toHaveBeenLastCalledWith({ projectId: ids.p, edits: [expect.objectContaining({ value: 6, expectedVersion: 4 })] }));
  });
  it("Use theirs drops my edit", async () => {
    apply.mockResolvedValueOnce({ error: null, results: [{ id: `l:${ids.l1}|qty`, status: "conflict", message: "changed", current: { value: 9, label: "9" }, currentVersion: 4 }] });
    view(); edit("6");
    fireEvent.click(screen.getByTestId("sheet-save"));
    fireEvent.click(await screen.findByRole("button", { name: /Use theirs/ }));
    expect(cell(0, col("Qty")).getAttribute("data-status")).toBeNull();
    expect(screen.getByTestId("sheet-status").textContent).toContain("No changes waiting");
  });
  it("a newer plan that changed my cell raises the conflict by itself", () => {
    const r = view(); edit("6");
    const newer = plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l1, qty: 8, version: 3 })] }] });
    r.rerender(<SheetView projectId={ids.p} plan={newer} extras={extras()} userId={ids.eli} readOnly={false} members={people} stock={stock} today="2027-03-01" filter="all" query="" nameOfUser={(i) => i} />);
    expect(screen.getByTestId("conflict-theirs").textContent).toBe("8");
  });
  it("a read-only project offers no editing and no save", () => {
    view(plan(), { readOnly: true });
    expect(screen.getByTestId("sheet-status").textContent).toMatch(/look at the Sheet but not change it/);
    const q = col("Qty");
    fireEvent.keyDown(cell(0, q), { key: "Enter" });
    expect(screen.queryByLabelText("Qty of L0001")).toBeNull();
  });
  it("points to the Tracker for release, and goes there", () => {
    const sw = vi.fn();
    view(plan(), { onSwitchView: sw });
    fireEvent.click(screen.getByRole("button", { name: "use the Tracker" }));
    expect(sw).toHaveBeenCalled();
  });
  it("adds a row to an activation with the button; the new row needs a name before it can be saved", () => {
    view();
    fireEvent.click(screen.getByTestId("sheet-add-D002"));
    expect(document.querySelectorAll('tr[data-testid^="sheet-row-new:"]')).toHaveLength(1);
    const d = col("Qty");
    const r = document.querySelector<HTMLElement>('tr[data-testid^="sheet-row-new:"]')!;
    const idx = Array.from(document.querySelectorAll("tbody tr")).filter((t) => t.querySelector("[data-cell]")).indexOf(r);
    fireEvent.mouseDown(cell(idx, d)); fireEvent.keyDown(cell(idx, d), { key: "3" });
    fireEvent.keyDown(screen.getByLabelText(/Qty of New/), { key: "Enter" });
    fireEvent.click(screen.getByTestId("sheet-save"));
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByTestId("sheet-problems").textContent).toMatch(/Name the requirement/);
  });
});

describe("the phone", () => {
  beforeEach(() => setWide(false));
  it("is a list, not a grid, with the row that needs something first, and 44px touch targets", () => {
    const p = plan({ items: [{ ...plan().items[0]!, lines: [
      line({ id: ids.l1, key: "L1", description: "Easy one", section: "content", assignee_id: ids.cara, assignee_name: "Cara", released_at: "x", supply_route: null, task: { id: "t", title: "t", status: "in_progress", due_date: null, blocked: false, assignee_name: "Cara" } }),
      line({ id: ids.l3, key: "L3", description: "Blocked one", section: "content", assignee_id: ids.cara, assignee_name: "Cara", released_at: "x", supply_route: null, task: { id: "t3", title: "t3", status: "in_progress", due_date: null, blocked: true, blocked_reason: "waiting for client", assignee_name: "Cara" } }),
    ] }] });
    view(p);
    fireEvent.click(screen.getByTestId("sheet-tab-content"));
    expect(screen.queryByRole("grid")).toBeNull();
    const cards = screen.getAllByTestId(/^sheet-card-/);
    expect(cards.map((c) => c.getAttribute("data-testid"))).toEqual([`sheet-card-${ids.l3}`, `sheet-card-${ids.l1}`]);
    expect(within(cards[0]!).getByRole("button").className).toMatch(/min-h-11/);
    expect(within(cards[0]!).getByText(/waiting for client/)).toBeTruthy();
  });
  it("taps a row to edit its cells in a form, stages them with the same Save, and shows why a cell is locked", async () => {
    apply.mockResolvedValue({ error: null, results: [{ id: `l:${ids.l1}|qty`, status: "saved", version: 3 }] });
    view();
    fireEvent.click(screen.getByRole("button", { name: /Edit L0001/ }));
    const ed = screen.getByTestId(`sheet-editor-${ids.l1}`);
    fireEvent.change(within(ed).getByLabelText("Qty"), { target: { value: "7" } });
    fireEvent.click(within(ed).getByRole("button", { name: "Done" }));
    expect(screen.getByTestId(`sheet-card-edits-${ids.l1}`).textContent).toContain("1 change");
    fireEvent.click(screen.getByTestId("sheet-save"));
    await waitFor(() => expect(apply).toHaveBeenCalledWith({ projectId: ids.p, edits: [expect.objectContaining({ field: "qty", value: 7, expectedVersion: 2 })] }));
    fireEvent.click(screen.getByRole("button", { name: /Edit L0002/ }));
    expect(within(screen.getByTestId(`sheet-editor-${ids.l2}`)).getAllByText(/Released/).length).toBeGreaterThan(0);
  });
  it("clearing on the phone is an explicit Clear button", () => {
    view(plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l1, notes: "old" })] }] }));
    fireEvent.click(screen.getByRole("button", { name: /Edit L0001/ }));
    fireEvent.click(screen.getByRole("button", { name: "Clear Notes" }));
    expect(screen.getByTestId("sheet-status").textContent).toContain("1 waiting to be saved");
  });
});
